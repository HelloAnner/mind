import React, { memo, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useLocalization } from '@fluent/react';
import cx from 'classnames';
import { SidebarPreview } from '../common/preview';
import { IconTagCircle, IconUser } from "../common/icons";
import { ANNOTATION_COLORS } from "../../defines";
import { pressedNextKey, pressedPreviousKey, setCaretToEnd } from '../../lib/utilities';
import { ReaderContext } from '../../reader';

const collator = new Intl.Collator();
const VIRTUALIZE_THRESHOLD = 40;
const ESTIMATED_CARD_HEIGHT = 110;
const CARD_GAP = 8;
const OVERSCAN = 10;

function findIndexAtOffset(offsets, target) {
	let lo = 0;
	let hi = offsets.length - 2;
	while (lo <= hi) {
		let mid = (lo + hi) >>> 1;
		if (offsets[mid + 1] <= target) {
			lo = mid + 1;
		}
		else if (offsets[mid] > target) {
			hi = mid - 1;
		}
		else {
			return mid;
		}
	}
	return Math.max(0, Math.min(lo, offsets.length - 2));
}

const Selector = memo(function Selector({ tags, colors, authors, onContextMenu, onClickTag, onClickColor, onClickAuthor, onChange }) {
	let { l10n } = useLocalization();

	function handleDragOver(event) {
		event.preventDefault();
		event.dataTransfer.dropEffect = "move";
		event.target.closest('button').classList.add('dragged-over');
	}

	function handleDragLeave(event) {
		event.target.closest('button').classList.remove('dragged-over');
	}

	function handleDrop(event, tag, color) {
		event.preventDefault();
		let remove = event.shiftKey || event.metaKey;
		onChange(remove, tag, color);
		event.target.closest('button').classList.remove('dragged-over');
	}

	return (
		<div id="selector" className="selector" data-tabstop={1} onContextMenu={onContextMenu}>
			{colors.length > 1 && <div className="colors">
				{colors.map((color, index) => (
					<button
						key={index}
						tabIndex={-1}
						className={cx('color', { selected: color.selected, inactive: color.inactive })}
						style={{ '--swatch-color': color.color }}
						title={color.name ? l10n.getString(color.name) : null}
						onClick={() => onClickColor(color.color)}
						onDragOver={handleDragOver}
						onDragLeave={handleDragLeave}
						onDrop={(event) => handleDrop(event, null, color.color)}
						role="checkbox"
						aria-checked={color.selected}
						aria-description={l10n.getString('reader-tag-selector-message')}
					><span className="color-dot" style={{ backgroundColor: color.color }}/></button>
				))}
			</div>}
			{!!tags.length && <div className="tags">
				{tags.map((tag, index) => (
					<button
						key={index}
						tabIndex={-1}
						className={cx('tag', { color: !!tag.color, selected: tag.selected, inactive: tag.inactive })}
						onClick={() => onClickTag(tag.name)}
						onDragOver={handleDragOver}
						onDragLeave={handleDragLeave}
						onDrop={(event) => handleDrop(event, { name: tag.name, color: tag.color })}
						role="checkbox"
						aria-checked={tag.selected}
						aria-description={l10n.getString('reader-tag-selector-message')}
					>{!!tag.color && <span className="icon"><IconTagCircle color={tag.color}/></span>}{tag.name}</button>
				))}
			</div>}
			{authors.length > 1 && <div className="authors">
				{authors.map((author, index) => (
					<button
						key={index}
						tabIndex={-1}
						className={cx('author', { selected: author.selected, inactive: author.inactive })}
						onClick={() => onClickAuthor(author.author)}
					><IconUser/>{author.author}</button>
				))}
			</div>}
		</div>
	);
});

// We get significant performance boost here because `props.annotation`
// reference is updated only when annotation data is updated
const Annotation = React.memo((props) => {
	return (
		<div
			ref={props.cardRef}
			tabIndex={-1}
			className={cx('annotation', { selected: props.isSelected })}
			data-sidebar-annotation-id={props.annotation.id}
			onMouseDown={(event) => event.stopPropagation()}
			onFocus={() => props.onFocus(props.annotation.id)}
			role="option"
			aria-labelledby={`page_${props.annotation.id}`}
			aria-describedby={props.annotation.id}
		>
			<SidebarPreview
				type={props.type}
				readOnly={props.readOnly}
				state={props.expansionState}
				annotation={props.annotation}
				selected={props.isSelected}
				onSetDataTransferAnnotations={props.onSetDataTransferAnnotations}
				onClickSection={props.onClickAnnotationSection}
				onDoubleClickText={props.onDoubleClickText}
				onOpenPageLabelPopup={props.onOpenPageLabelPopup}
				onOpenContextMenu={props.onOpenContextMenu}
				onChange={props.onChange}
			/>
		</div>
	);
});

const AnnotationsView = memo(React.forwardRef((props, ref) => {
	let { l10n } = useLocalization();
	// Expansion state:
	// 0 - None or multiple annotations are selected
	// 1 - Single annotation selected, comment expanded
	// 2 - Single annotation selected, comment expanded, text expanded
	// 3 - Single annotation selected, comment expanded, text expanded and editable
	const [expansionState, setExpansionState] = useState(0);
	const [viewport, setViewport] = useState({ scrollTop: 0, height: 600 });
	const [measureTick, setMeasureTick] = useState(0);

	const pointerDownRef = useRef(false);
	const selectionTimeRef = useRef(0);
	const listRef = useRef(null);
	const heightsRef = useRef(new Map());
	const observedNodesRef = useRef(new Map());
	const refCallbacksRef = useRef(new Map());
	const resizeObserverRef = useRef(null);
	const measureRafRef = useRef(null);

	const { platform } = useContext(ReaderContext);

	// Store the current state of selectedIDs and expansion state to avoid re-creating some functions below
	const expansionStateRef = useRef();
	const selectedIDsRef = useRef();
	const annotationsRef = useRef();
	expansionStateRef.current = expansionState;
	selectedIDsRef.current = props.selectedIDs;
	annotationsRef.current = props.annotations;

	const filteredAnnotations = useMemo(() => {
		let filtered = props.annotations.filter(x => !x._hidden);
		if (props.filter.query.length) {
			filtered.sort((a, b) => b._score - a._score);
		}
		return filtered;
	}, [props.annotations, props.filter.query]);

	const filteredAnnotationsRef = useRef(filteredAnnotations);
	filteredAnnotationsRef.current = filteredAnnotations;

	const selectedIDSet = useMemo(() => new Set(props.selectedIDs), [props.selectedIDs]);

	const isVirtualized = filteredAnnotations.length > VIRTUALIZE_THRESHOLD;

	const offsets = useMemo(() => {
		if (!isVirtualized) {
			return null;
		}
		let arr = new Float64Array(filteredAnnotations.length + 1);
		let acc = 0;
		let heights = heightsRef.current;
		for (let i = 0; i < filteredAnnotations.length; i++) {
			arr[i] = acc;
			let id = filteredAnnotations[i].id;
			acc += (heights.get(id) ?? ESTIMATED_CARD_HEIGHT) + CARD_GAP;
		}
		arr[filteredAnnotations.length] = acc;
		return arr;
	}, [isVirtualized, filteredAnnotations, measureTick]);

	const offsetsRef = useRef(offsets);
	offsetsRef.current = offsets;

	const ensureAnnotationMounted = useCallback((id, onReady) => {
		const findNode = () => (listRef.current || document).querySelector(`[data-sidebar-annotation-id="${id}"]`);
		let existing = findNode();
		if (existing) {
			onReady(existing);
			return;
		}
		let listEl = listRef.current;
		let curOffsets = offsetsRef.current;
		if (!listEl || !curOffsets) {
			return;
		}
		let idx = filteredAnnotationsRef.current.findIndex(x => x.id === id);
		if (idx === -1) {
			return;
		}
		let targetTop = Math.max(0, curOffsets[idx] - Math.floor((listEl.clientHeight || 400) / 3));
		listEl.scrollTop = targetTop;
		setViewport({ scrollTop: targetTop, height: listEl.clientHeight || 600 });

		let attempts = 0;
		const waitMount = () => {
			let node = findNode();
			if (node) {
				onReady(node);
			}
			else if (++attempts < 4) {
				requestAnimationFrame(waitMount);
			}
		};
		requestAnimationFrame(waitMount);
	}, []);

	function scrollAnnotationIntoView(id) {
		setTimeout(() => {
			ensureAnnotationMounted(id, (node) => {
				node?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
			});
		});
	}

	function editAnnotationText(id) {
		ensureAnnotationMounted(id, (node) => {
			node?.focus();
			setTimeout(() => {
				setExpansionState(3);
				focusSidebarAnnotationText(id);
			}, 50);
		});
	}

	useImperativeHandle(ref, () => ({
		scrollAnnotationIntoView,
		editAnnotationText
	}));

	useEffect(() => {
		const handlePointerDown = () => {
			pointerDownRef.current = true;
		};
		const handlePointerUp = () => {
			pointerDownRef.current = false;
		};
		window.addEventListener('pointerdown', handlePointerDown);
		window.addEventListener('pointerup', handlePointerUp);
		// Because after canceled drag event pointerup isn't triggered
		window.addEventListener('dragend', handlePointerUp);
		return () => {
			window.removeEventListener('pointerdown', handlePointerDown);
			window.removeEventListener('pointerup', handlePointerUp);
			window.removeEventListener('dragend', handlePointerUp);
		};
	}, []);

	useEffect(() => {
		if (props.selectedIDs.length === 1) {
			setExpansionState(1);
		}
		else {
			setExpansionState(0);
		}
		selectionTimeRef.current = Date.now();
	}, [props.selectedIDs]);

	// Track scroll & resize on #annotations when virtualized
	useEffect(() => {
		if (!isVirtualized) {
			return;
		}
		let listEl = listRef.current;
		if (!listEl) {
			return;
		}
		let rafId = null;
		const updateViewport = () => {
			rafId = null;
			let nextTop = listEl.scrollTop;
			let nextHeight = listEl.clientHeight || 600;
			setViewport(prev => (
				Math.abs(prev.scrollTop - nextTop) < 1 && Math.abs(prev.height - nextHeight) < 1
					? prev
					: { scrollTop: nextTop, height: nextHeight }
			));
		};
		const handleScroll = () => {
			if (rafId === null) {
				rafId = requestAnimationFrame(updateViewport);
			}
		};

		updateViewport();
		listEl.addEventListener('scroll', handleScroll, { passive: true });
		let ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleScroll) : null;
		ro?.observe(listEl);

		return () => {
			listEl.removeEventListener('scroll', handleScroll);
			ro?.disconnect();
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
			}
		};
	}, [isVirtualized]);

	// Observe rendered annotation card heights when virtualized
	useEffect(() => {
		if (!isVirtualized || typeof ResizeObserver === 'undefined') {
			return;
		}
		let ro = new ResizeObserver((entries) => {
			let changed = false;
			for (let entry of entries) {
				let id = entry.target.dataset.sidebarAnnotationId;
				if (!id) continue;
				let h = entry.target.getBoundingClientRect().height;
				if (h > 0) {
					let prev = heightsRef.current.get(id);
					if (prev === undefined || Math.abs(prev - h) > 0.5) {
						heightsRef.current.set(id, h);
						changed = true;
					}
				}
			}
			if (changed && measureRafRef.current === null) {
				measureRafRef.current = requestAnimationFrame(() => {
					measureRafRef.current = null;
					setMeasureTick(t => t + 1);
				});
			}
		});
		resizeObserverRef.current = ro;
		for (let node of observedNodesRef.current.values()) {
			ro.observe(node);
		}
		return () => {
			ro.disconnect();
			resizeObserverRef.current = null;
			if (measureRafRef.current !== null) {
				cancelAnimationFrame(measureRafRef.current);
				measureRafRef.current = null;
			}
		};
	}, [isVirtualized]);

	const getCardRef = useCallback((id) => {
		let cb = refCallbacksRef.current.get(id);
		if (!cb) {
			cb = (node) => {
				let prev = observedNodesRef.current.get(id);
				if (prev && prev !== node) {
					resizeObserverRef.current?.unobserve(prev);
					observedNodesRef.current.delete(id);
				}
				if (node) {
					observedNodesRef.current.set(id, node);
					resizeObserverRef.current?.observe(node);
				}
			};
			refCallbacksRef.current.set(id, cb);
		}
		return cb;
	}, []);

	let handleAnnotationChange = useCallback((annotation) => {
		props.onUpdateAnnotations([annotation]);
	}, []);

	// Don't select annotation if focus was triggered by pointerdown event
	let handleAnnotationFocus = useCallback((id) => {
		// Note: Mousedown and canceled dragstart will focus the annotation element but won't select the actual annotation,
		// because, wiht mouse, selection is only triggered by click event in handleSidebarAnnotationSectionClick
		if (!pointerDownRef.current && !(selectedIDsRef.current.length === 1 && selectedIDsRef.current[0] === id)) {
			props.onSelectAnnotations([id]);
		}
	}, []);

	// Allow navigating to next/previous annotation if inner annotation element like
	// more button, or tags are focused, but not comment/text
	function handleKeyDown(event) {
		let node = event.target;
		// Don't do anything if annotation element is focused, because focus-manager will do the navigation
		if (node.classList.contains('annotation')) {
			return;
		}
		let annotationNode = node.closest('.annotation');
		if (!annotationNode) {
			return;
		}
		if (!node.classList.contains('content')) {
			if (pressedPreviousKey(event)) {
				let prev = annotationNode.previousElementSibling;
				if (prev?.classList.contains('annotation')) {
					prev.focus();
				}
				event.preventDefault();
			}
			else if (pressedNextKey(event)) {
				let next = annotationNode.nextElementSibling;
				if (next?.classList.contains('annotation')) {
					next.focus();
				}
				event.preventDefault();
			}
		}
	}

	const handleColorClick = useCallback((color) => {
		let { colors } = props.filter;
		if (colors.includes(color)) {
			colors = colors.filter(x => x !== color);
		}
		else {
			colors = [...colors, color];
		}
		props.onChangeFilter({ ...props.filter, colors });
	}, [props.filter, props.onChangeFilter]);

	const handleTagClick = useCallback((tag) => {
		let { tags } = props.filter;
		if (tags.includes(tag)) {
			tags = tags.filter(x => x !== tag);
		}
		else {
			tags = [...tags, tag];
		}
		props.onChangeFilter({ ...props.filter, tags });
	}, [props.filter, props.onChangeFilter]);

	const handleAuthorClick = useCallback((author) => {
		let { authors } = props.filter;
		if (authors.includes(author)) {
			authors = authors.filter(x => x !== author);
		}
		else {
			authors = [...authors, author];
		}
		props.onChangeFilter({ ...props.filter, authors });
	}, [props.filter, props.onChangeFilter]);

	const handleSelectorChange = useCallback((remove, tag, color) => {
		let selectedAnnotations = annotationsRef.current.filter(x => window._draggingAnnotationIDs.includes(x.id));
		selectedAnnotations = selectedAnnotations.filter(x => !x.readOnly);
		let annotations = [];
		for (let annotation of selectedAnnotations) {
			let updatedAnnotation = { id: annotation.id };
			if (tag) {
				if (remove) {
					if (annotation.tags.find(x => x.name === tag.name)) {
						updatedAnnotation.tags = annotation.tags.filter(x => x.name !== tag.name);
						annotations.push(updatedAnnotation);
					}
				}
				else if (!annotation.tags.find(x => x.name === tag.name)) {
					updatedAnnotation.tags = [...annotation.tags, tag];
					annotations.push(updatedAnnotation);
				}
			}
			else if (color) {
				if (annotation.color !== color) {
					updatedAnnotation.color = color;
					annotations.push(updatedAnnotation);
				}
			}
		}
		props.onUpdateAnnotations(annotations);
	}, []);

	const handleSelectorContextMenu = useCallback((event) => {
		if (platform === 'web') {
			return;
		}
		event.preventDefault();
		props.onOpenSelectorContextMenu({
			x: event.clientX,
			y: event.clientY,
			enableClearSelection: props.filter.colors.length || props.filter.tags.length || props.filter.authors.length
		});
	}, [platform, props.filter.colors.length, props.filter.tags.length, props.filter.authors.length, props.onOpenSelectorContextMenu]);

	let handleSidebarAnnotationSectionClick = useCallback((id, section, event) => {
		let ctrl = event.ctrlKey || event.metaKey;
		let shift = event.shiftKey;
		let annotation = annotationsRef.current.find(x => x.id === id);
		if (section === 'tags' && !ctrl && !shift && !(props.readOnly || annotation.readOnly)) {
			let rect = event.target.closest('.tags').getBoundingClientRect();
			return props.onOpenTagsPopup(id, rect.left, rect.top);
		}
		if (section === 'text' && selectedIDsRef.current.length === 1
			&& selectedIDsRef.current[0] === id) {
			if (expansionStateRef.current >= 1 && expansionStateRef.current <= 2) {
				setExpansionState(2);
			}
		}
		else {
			if (section === 'comment' && expansionStateRef.current === 3) {
				setExpansionState(2);
			}
			if (
				!(selectedIDsRef.current.length === 1 && selectedIDsRef.current[0] === id)
				|| selectedIDsRef.current.length === 1 && section === 'header'
			) {
				props.onSelectAnnotations([id], false, event);
			}
		}
	}, []);

	function focusSidebarAnnotationText(annotationID) {
		setTimeout(function () {
			let content = document.querySelector(`[data-sidebar-annotation-id="${annotationID}"] .text .content`);
			if (content) {
				setCaretToEnd(content);
			}
		}, 100);
	}

	let handleSidebarAnnotationDoubleClick = useCallback((id) => {
		if (selectedIDsRef.current.length === 1
			&& selectedIDsRef.current[0] === id
			&& Date.now() - selectionTimeRef.current > 500) {
			if (expansionStateRef.current >= 1 && expansionStateRef.current <= 2) {
				setExpansionState(3);
				focusSidebarAnnotationText(id);
			}
		}
	}, []);

	let handleContextMenuOpen = useCallback((params) => {
		if (!params.button && selectedIDsRef.current.includes(params.ids[0])) {
			params.ids = selectedIDsRef.current.slice();
		}
		props.onOpenAnnotationContextMenu(params);
	}, []);

	const { tags, colors, authors } = useMemo(() => {
		let tagsMap = {};
		let colorsMap = {};
		let authorsMap = {};

		let filterTagSet = new Set(props.filter.tags);
		let filterColorSet = new Set(props.filter.colors);
		let filterAuthorSet = new Set(props.filter.authors);

		for (let annotation of props.annotations) {
			for (let tag of annotation.tags) {
				if (!tagsMap[tag.name]) {
					tagsMap[tag.name] = {
						...tag,
						selected: filterTagSet.has(tag.name),
						inactive: true
					};
				}
			}
			let color = annotation.color;
			if (!colorsMap[color]) {
				let predefinedColor = ANNOTATION_COLORS.find(x => x[1] === color);
				colorsMap[color] = {
					color,
					selected: filterColorSet.has(color),
					inactive: true,
					name: predefinedColor ? predefinedColor[0] : null
				};
			}
			let author = annotation.authorName;
			if (author && !authorsMap[author]) {
				authorsMap[author] = {
					author,
					selected: filterAuthorSet.has(author),
					inactive: true,
					current: author === props.authorName
				};
			}
		}

		// If filter has tags, colors or authors that no longer exist in any annotation,
		// add them directly from filter to selector to avoid state when selector doesn't show
		// anything and annotations list is empty
		for (let tag of props.filter.tags) {
			if (!tagsMap[tag]) {
				tagsMap[tag] = { name: tag, selected: true, inactive: false };
			}
		}

		for (let color of props.filter.colors) {
			if (!colorsMap[color]) {
				colorsMap[color] = { color, selected: true, inactive: false, name: null };
			}
		}

		for (let author of props.filter.authors) {
			if (!authorsMap[author]) {
				authorsMap[author] = { author, selected: true, inactive: false, current: author === props.authorName };
			}
		}

		for (let annotation of filteredAnnotations) {
			for (let tag of annotation.tags) {
				tagsMap[tag.name].inactive = false;
			}
			colorsMap[annotation.color].inactive = false;
			let author = annotation.authorName;
			if (author) {
				authorsMap[author].inactive = false;
			}
		}

		let coloredTags = [];
		for (let key in tagsMap) {
			let tag = tagsMap[key];
			if (tag.color) {
				coloredTags.push(tag);
				delete tagsMap[key];
			}
		}

		// Sort colored tags and place at beginning
		coloredTags.sort((a, b) => a.position - b.position);

		let primaryColors = [];
		for (let annotationColor of ANNOTATION_COLORS) {
			if (colorsMap[annotationColor[1]]) {
				primaryColors.push(colorsMap[annotationColor[1]]);
				delete colorsMap[annotationColor[1]];
			}
		}

		let sortedTags = Object.values(tagsMap);
		sortedTags.sort((a, b) => collator.compare(a.name, b.name));
		sortedTags = [...coloredTags, ...sortedTags];

		let sortedColors = [...primaryColors, ...Object.values(colorsMap)];

		let sortedAuthors = Object.values(authorsMap);
		sortedAuthors.sort((a, b) => {
			if (a.current) {
				return -1;
			}
			else if (b.current) {
				return 1;
			}
			return collator.compare(a.author, b.author);
		});

		return { tags: sortedTags, colors: sortedColors, authors: sortedAuthors };
	}, [props.annotations, filteredAnnotations, props.filter.tags, props.filter.colors, props.filter.authors, props.authorName]);

	let startIdx = 0;
	let endIdx = filteredAnnotations.length - 1;
	let topSpacerHeight = 0;
	let bottomSpacerHeight = 0;

	if (isVirtualized && offsets && filteredAnnotations.length > 0) {
		let firstVisible = findIndexAtOffset(offsets, viewport.scrollTop);
		let lastVisible = findIndexAtOffset(offsets, viewport.scrollTop + viewport.height);
		startIdx = Math.max(0, firstVisible - OVERSCAN);
		endIdx = Math.min(filteredAnnotations.length - 1, lastVisible + OVERSCAN);
		topSpacerHeight = offsets[startIdx];
		bottomSpacerHeight = Math.max(0, offsets[filteredAnnotations.length] - offsets[endIdx + 1]);
	}

	const visibleAnnotations = isVirtualized
		? filteredAnnotations.slice(startIdx, endIdx + 1)
		: filteredAnnotations;

	return (
		<React.Fragment>
			<div
				ref={listRef}
				id="annotations"
				role="listbox"
				className="annotations"
				data-tabstop={filteredAnnotations.length ? 1 : undefined}
				onKeyDownCapture={handleKeyDown}
			>
				{props.annotations.length
					? (
						<React.Fragment>
							{topSpacerHeight > 0 && (
								<div className="virtual-spacer" aria-hidden="true" style={{ height: `${topSpacerHeight}px` }} />
							)}
							{visibleAnnotations.map(annotation => {
								let isSelected = selectedIDSet.has(annotation.id);
								return (
									<Annotation
										type={props.type}
										key={annotation.id}
										cardRef={isVirtualized ? getCardRef(annotation.id) : undefined}
										readOnly={props.readOnly || annotation.readOnly}
										isSelected={isSelected}
										annotation={annotation}
										expansionState={isSelected ? expansionState : 0}
										onFocus={handleAnnotationFocus}
										onChange={handleAnnotationChange}
										onClickAnnotationSection={handleSidebarAnnotationSectionClick}
										onDoubleClickText={handleSidebarAnnotationDoubleClick}
										onOpenPageLabelPopup={props.onOpenPageLabelPopup}
										onOpenContextMenu={handleContextMenuOpen}
										onSetDataTransferAnnotations={props.onSetDataTransferAnnotations}
									/>
								);
							})}
							{bottomSpacerHeight > 0 && (
								<div className="virtual-spacer" aria-hidden="true" style={{ height: `${bottomSpacerHeight}px` }} />
							)}
						</React.Fragment>
					)
					: !props.filter.query.length && !props.readOnly && !window.isWeb && (
						<div className="annotations-empty-state">
							<div className="annotations-empty-title">{l10n.getString('reader-no-annotations')}</div>
							<div className="annotations-empty-hint">划词高亮或框选区域即可在此查看与批注</div>
						</div>
					)}
			</div>
			{(!!tags.length || colors.length > 1 || authors.length > 1) && (
				<Selector
					tags={tags}
					colors={colors}
					authors={authors}
					onContextMenu={handleSelectorContextMenu}
					onClickTag={handleTagClick}
					onClickColor={handleColorClick}
					onClickAuthor={handleAuthorClick}
					onChange={handleSelectorChange}
				/>
			)}
		</React.Fragment>);
}));

export default AnnotationsView;
