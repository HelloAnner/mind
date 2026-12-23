import React, { Fragment, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import cx from 'classnames';

const supportedFormats = ['i', 'b', 'sub', 'sup'];
const multiline = true;
const MENTION_REGEX = /@\[([^\]|\n]+)\|([A-Za-z0-9]{4,16})\]/g;
const MENTION_TRIGGER_REGEX = /(^|[\s([{"'（【，。；：、])@([^\s@\]|]{0,40})$/;

const DEFAULT_GRAPH_CATEGORIES = [
	{ id: 'references', label: '引用', color: '#4f46e5' },
	{ id: 'extends', label: '延伸', color: '#2563eb' },
	{ id: 'supports', label: '佐证', color: '#059669' },
	{ id: 'contradicts', label: '矛盾', color: '#dc2626' },
	{ id: 'prerequisite', label: '前置', color: '#d97706' },
	{ id: 'related', label: '相关', color: '#64748b' },
];

function sanitizeMentionTitle(title) {
	return String(title || '').replace(/[\[\]|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function createMentionPill(title, key) {
	let safeTitle = sanitizeMentionTitle(title) || key;
	let span = document.createElement('span');
	span.className = 'zmg-mention-pill';
	span.setAttribute('contenteditable', 'false');
	span.setAttribute('data-item-key', key);
	span.setAttribute('data-mention-raw', `@[${safeTitle}|${key}]`);
	span.setAttribute('title', `打开关联文档：${safeTitle} (${key})`);
	span.textContent = `@${safeTitle}`;
	return span;
}

function walkMentions(parent) {
	let child = parent.firstChild;
	while (child) {
		if (child.nodeType === 3) {
			let text = child.nodeValue;
			MENTION_REGEX.lastIndex = 0;
			let match = MENTION_REGEX.exec(text);
			if (match) {
				let nodes = [];
				let lastIdx = 0;
				while (match) {
					if (match.index > lastIdx) {
						nodes.push(document.createTextNode(text.slice(lastIdx, match.index)));
					}
					let pill = createMentionPill(match[1], match[2]);
					nodes.push(pill);
					lastIdx = match.index + match[0].length;
					match = MENTION_REGEX.exec(text);
				}
				if (lastIdx < text.length) {
					nodes.push(document.createTextNode(text.slice(lastIdx)));
				}
				let next = child.nextSibling;
				child.replaceWith(...nodes);
				child = next;
				continue;
			}
		}
		else if (child.nodeType === 1 && !child.classList?.contains('zmg-mention-pill')) {
			walkMentions(child);
		}
		child = child.nextSibling;
	}
}

function isMentionPill(node) {
	return node
		&& node.nodeType === 1
		&& node.nodeName.toLowerCase() === 'span'
		&& node.classList?.contains('zmg-mention-pill')
		&& node.getAttribute('data-mention-raw');
}

function getSelectionOffsets(root) {
	let selection = root.ownerDocument.defaultView.getSelection();
	if (!selection || selection.rangeCount === 0) {
		return null;
	}
	let range = selection.getRangeAt(0);
	if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
		return null;
	}
	let startRange = range.cloneRange();
	startRange.selectNodeContents(root);
	startRange.setEnd(range.startContainer, range.startOffset);
	let endRange = range.cloneRange();
	endRange.selectNodeContents(root);
	endRange.setEnd(range.endContainer, range.endOffset);
	return {
		start: startRange.toString().length,
		end: endRange.toString().length
	};
}

function getTextNodeAtOffset(root, offset) {
	let walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	let currentOffset = 0;
	let node;
	while ((node = walker.nextNode())) {
		let nextOffset = currentOffset + node.nodeValue.length;
		if (offset <= nextOffset) {
			return {
				node,
				offset: offset - currentOffset
			};
		}
		currentOffset = nextOffset;
	}
	return {
		node: root,
		offset: root.childNodes.length
	};
}

function restoreSelectionOffsets(root, savedSelection) {
	if (!savedSelection) {
		return;
	}
	let selection = root.ownerDocument.defaultView.getSelection();
	if (!selection) {
		return;
	}
	let start = getTextNodeAtOffset(root, savedSelection.start);
	let end = getTextNodeAtOffset(root, savedSelection.end);
	let range = root.ownerDocument.createRange();
	range.setStart(start.node, start.offset);
	range.setEnd(end.node, end.offset);
	selection.removeAllRanges();
	selection.addRange(range);
}

function getFormatter(str) {
	let results = supportedFormats.map(format => str.toLowerCase().indexOf('<' + format + '>'));
	results = results.map((offset, idx) => [supportedFormats[idx], offset]);
	results.sort((a, b) => a[1] - b[1]);
	for (let result of results) {
		let format = result[0];
		let offset = result[1];
		if (offset < 0) {
			continue;
		}
		let lastIndex = str.toLowerCase().indexOf('</' + format + '>', offset);
		if (lastIndex >= 0) {
			let parts = [];
			parts.push(str.slice(0, offset));
			parts.push(str.slice(offset + format.length + 2, lastIndex));
			parts.push(str.slice(lastIndex + format.length + 3));
			return {
				format,
				parts
			};
		}
	}
	return null;
}

function walkFormat(parent) {
	let child = parent.firstChild;
	while (child) {
		if (child.nodeType === 3) {
			let text = child.nodeValue;
			let formatter = getFormatter(text);
			if (formatter) {
				let nodes = [];
				nodes.push(document.createTextNode(formatter.parts[0]));
				let midNode = document.createElement(formatter.format);
				midNode.appendChild(document.createTextNode(formatter.parts[1]));
				nodes.push(midNode);
				nodes.push(document.createTextNode(formatter.parts[2]));
				child.replaceWith(...nodes);
				child = midNode;
			}
		}
		walkFormat(child);
		child = child.nextSibling;
	}
}

function walkUnformat(parent) {
	let child = parent.firstChild;
	while (child) {
		if (isMentionPill(child)) {
			let raw = child.getAttribute('data-mention-raw');
			let textNode = document.createTextNode(raw);
			child.replaceWith(textNode);
			child = textNode.nextSibling;
			continue;
		}
		let name = child.nodeName.toLowerCase();
		if (
			child.nodeType === 1
			&& supportedFormats.includes(name)
		) {
			if (child.innerText.trim().length) {
				let all = [];
				all.push(document.createTextNode('<' + name + '>'));
				all.push(...child.childNodes);
				all.push(document.createTextNode('</' + name + '>'));
				child.replaceWith(...all);
				child = all[0];
			}
		}

		walkUnformat(child);
		child = child.nextSibling;
	}
}

function clean(parent, enableRichText, enableMentions) {
	let map = {
		strong: 'b'
	};

	let child = parent.firstChild;
	while (child) {
		if (child.nodeType === 1) {
			if (enableMentions && isMentionPill(child)) {
				let raw = child.getAttribute('data-mention-raw');
				let key = child.getAttribute('data-item-key');
				let title = child.getAttribute('title') || '';
				let text = child.textContent;
				while (child.attributes.length > 0) {
					child.removeAttribute(child.attributes[0].name);
				}
				child.className = 'zmg-mention-pill';
				child.setAttribute('contenteditable', 'false');
				child.setAttribute('data-item-key', key);
				child.setAttribute('data-mention-raw', raw);
				if (title) child.setAttribute('title', title);
				child.textContent = text;
				child = child.nextSibling;
				continue;
			}
			for (let el in map) {
				if (child.nodeName.toLowerCase() === el) {
					let children = child.childNodes;
					let aa = document.createElement(map[el]);
					aa.append(...children);

					child.replaceWith(aa);
					child = aa;
				}
			}

			let multilineFormats = multiline ? ['br', 'div'] : [];
			if (!(enableRichText ? supportedFormats : []).concat(multilineFormats).includes(child.nodeName.toLowerCase())) {
				let first = child.firstChild;
				let next = child.nextSibling;

				child.replaceWith(...child.childNodes);
				if (first) {
					child = first;
				}
				else {
					child = next;
				}
				continue;
			}
			else {
				while (child.attributes.length > 0) {
					child.removeAttribute(child.attributes[0].name);
				}
			}
		}
		else if (child.nodeType === 3) {
			// Keep the text
		}
		else {
			parent.removeChild(child);
		}
		clean(child, enableRichText, enableMentions);
		child = child.nextSibling;
	}
}

var actions = [
	{
		icon: '<b>B</b>',
		title: 'Bold',
		command: 'bold'
	},
	{
		icon: '<i>I</i>',
		title: 'Italic',
		command: 'italic'
	},
	{
		icon: 'X<sub>2</sub>',
		title: 'Subscript',
		command: 'subscript'
	},
	{
		icon: 'X<sup>2</sup>',
		title: 'Superscript',
		command: 'superscript'
	},
	{
		icon: 'T<sub>x</sub>',
		title: 'Remove Format',
		command: 'removeformat'
	}
];

function ToolbarButton({ action, onCommand }) {
	function handleClick(event) {
		event.preventDefault();
		onCommand(action.command);
	}

	return (
		<button
			className={cx('button', 'icon-' + action.command)}
			dangerouslySetInnerHTML={{ __html: action.icon }}
			onPointerDown={handleClick}
		/>
	);
}

function Toolbar({ onCommand }) {
	let toolbarRef = useRef();
	let activeRef = useRef(false);

	useLayoutEffect(() => {
		update();
	}, []);

	useEffect(() => {
		document.addEventListener('keydown', handleKeyDown);
		document.addEventListener('selectionchange', handleSelectionChange);
		document.addEventListener('scroll', handleScroll, true);
		return () => {
			document.removeEventListener('keydown', handleKeyDown);
			document.removeEventListener('selectionchange', handleSelectionChange);
			document.removeEventListener('scroll', handleScroll, true);
		};
	});

	function handleKeyDown(event) {
		let editable = event.target.closest('.editor [contenteditable=true]');
		if (!editable || !toolbarRef.current.parentNode.contains(editable)) {
			return;
		}
		let { key } = event;
		let ctrl = event.ctrlKey;
		let cmd = event.metaKey;
		let shift = event.shiftKey;
		let alt = event.altKey;
		let mod = ctrl || cmd;
		if (!shift && !alt && mod) {
			if (key === 'b') {
				onCommand('bold');
				event.preventDefault();
			}
			else if (key === 'i') {
				onCommand('italic');
				event.preventDefault();
			}
		}
	}

	function handleSelectionChange() {
		update();
	}

	// For annotation in View
	function handleScroll() {
		update();
	}

	function update() {
		let selection = window.getSelection();
		if (!selection || selection.isCollapsed) {
			toolbarRef.current.style.display = 'none';
			activeRef.current = false;
			return;
		}
		let range = selection.getRangeAt(0);
		let selectionRect = range.getBoundingClientRect();
		let editorNode = range.startContainer.parentNode.closest('.editor');
		if (!editorNode || !editorNode.parentNode.contains(toolbarRef.current)) {
			toolbarRef.current.style.display = 'none';
			activeRef.current = false;
			return;
		}
		let editorRect = editorNode.getBoundingClientRect();
		let top = selectionRect.y - editorRect.y;
		if (top < -15) {
			toolbarRef.current.style.display = 'none';
			return;
		}
		toolbarRef.current.style.display = 'flex';
		toolbarRef.current.style.top = top + 'px';
		activeRef.current = true;
	}

	return (
		<div ref={toolbarRef} className="editor-toolbar">
			{actions.map((action, idx) => (
				<ToolbarButton key={idx} action={action} onCommand={onCommand}/>
			))}
		</div>
	);
}

let MentionDropdown = function ({ state, onSelectCategory, onPickCandidate }) {
	if (!state || !state.open) return null;
	let { left, top, flipUp, categories, selectedType, candidates, activeIndex, loading } = state;
	let cats = categories && categories.length ? categories : DEFAULT_GRAPH_CATEGORIES;
	let style = {
		left: `${Math.max(8, Math.min(left, (typeof window !== 'undefined' ? window.innerWidth : 800) - 312))}px`,
		...(flipUp
			? { bottom: `${Math.max(8, (typeof window !== 'undefined' ? window.innerHeight : 600) - top + 6)}px` }
			: { top: `${Math.max(8, top + 6)}px` }),
	};

	return createPortal(
		<div
			className="zmg-mention-dropdown"
			style={style}
			onMouseDown={(e) => {
				e.preventDefault();
				e.stopPropagation();
			}}
			onClick={(e) => e.stopPropagation()}
		>
			<div className="zmg-mention-cats">
				{cats.map((cat) => (
					<button
						key={cat.id}
						type="button"
						className={cx('zmg-mention-cat', { active: selectedType === cat.id })}
						style={{ '--cat-color': cat.color || '#4f46e5' }}
						onMouseDown={(e) => {
							e.preventDefault();
							e.stopPropagation();
							onSelectCategory(cat.id);
						}}
					>
						<span className="dot" style={{ backgroundColor: cat.color || '#4f46e5' }}/>
						<span>{cat.label}</span>
					</button>
				))}
			</div>
			<div className="zmg-mention-list">
				{loading && !candidates.length ? (
					<div className="zmg-mention-empty">搜索笔记与文档…</div>
				) : !candidates.length ? (
					<div className="zmg-mention-empty">未找到匹配的笔记或文档</div>
				) : (
					candidates.map((item, idx) => (
						<button
							key={item.key}
							type="button"
							className={cx('zmg-mention-item', { active: idx === activeIndex })}
							onMouseDown={(e) => {
								e.preventDefault();
								e.stopPropagation();
								onPickCandidate(item);
							}}
						>
							<div className="zmg-mention-title">{item.title || item.key}</div>
							<div className="zmg-mention-meta">
								{item.format && <span className="zmg-mention-badge">{item.format}</span>}
								<span className="zmg-mention-path">{item.path || '我的书库'}</span>
							</div>
						</button>
					))
				)}
			</div>
			<div className="zmg-mention-hint">
				<span>↑↓ 选择 · Enter 引用</span>
				<span>Esc 关闭</span>
			</div>
		</div>,
		document.body
	);
};

let Content = React.forwardRef((props, ref) => {
	// Store last value to prevent contenteditable content updating while typing, which reset cursor position
	let lastValueRef = useRef();
	let innerRef = useRef();
	let rendererRef = useRef();
	let mentionReqRef = useRef(0);
	let mentionRangeRef = useRef(null);
	let blurTimerRef = useRef(null);

	const [mentionState, setMentionState] = useState({
		open: false,
		query: '',
		left: 0,
		top: 0,
		flipUp: false,
		categories: DEFAULT_GRAPH_CATEGORIES,
		selectedType: 'references',
		candidates: [],
		activeIndex: 0,
		loading: false,
	});

	const closeMention = useCallback(() => {
		mentionRangeRef.current = null;
		setMentionState((prev) => (prev.open ? { ...prev, open: false, loading: false } : prev));
	}, []);

	const serializeAndEmit = useCallback(() => {
		clean(innerRef.current, props.enableRichText, props.enableMentions);
		rendererRef.current.innerHTML = innerRef.current.innerHTML;
		walkUnformat(rendererRef.current);
		let text = rendererRef.current.innerText;
		text = text.replace(/\n<\//g, '<\/');
		text = text.trim();
		lastValueRef.current = text;
		props.onChange(text);
		return text;
	}, [props.enableRichText, props.enableMentions, props.onChange]);

	const checkMentionTrigger = useCallback(() => {
		if (!props.enableMentions || props.readOnly) {
			closeMention();
			return;
		}
		let sel = window.getSelection();
		if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
			closeMention();
			return;
		}
		let range = sel.getRangeAt(0);
		if (!innerRef.current || !innerRef.current.contains(range.startContainer) || range.startContainer.nodeType !== 3) {
			closeMention();
			return;
		}
		let textBefore = range.startContainer.nodeValue.slice(0, range.startOffset);
		let match = MENTION_TRIGGER_REGEX.exec(textBefore);
		if (!match) {
			closeMention();
			return;
		}
		let query = match[2] || '';
		let triggerStart = match.index + match[1].length;
		let caretRange = range.cloneRange();
		let rect;
		try {
			rect = caretRange.getBoundingClientRect();
			if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0)) {
				rect = innerRef.current.getBoundingClientRect();
			}
		}
		catch (_) {
			rect = innerRef.current.getBoundingClientRect();
		}
		let flipUp = rect.bottom + 260 > window.innerHeight && rect.top > 220;
		mentionRangeRef.current = {
			node: range.startContainer,
			startOffset: triggerStart,
			endOffset: range.startOffset,
		};
		let reqId = ++mentionReqRef.current;
		setMentionState((prev) => ({
			...prev,
			open: true,
			query,
			left: rect.left,
			top: flipUp ? rect.top : rect.bottom,
			flipUp,
			loading: true,
			activeIndex: 0,
		}));
		window.dispatchEvent(new CustomEvent('zotero-mind-graph-candidates', {
			detail: { requestId: reqId, query },
		}));
	}, [props.enableMentions, props.readOnly, closeMention]);

	const pickMentionCandidate = useCallback((item) => {
		if (!item || !item.key || !mentionRangeRef.current || !innerRef.current) {
			closeMention();
			return;
		}
		let { node, startOffset, endOffset } = mentionRangeRef.current;
		if (!innerRef.current.contains(node)) {
			closeMention();
			return;
		}
		let selectedType = mentionState.selectedType || 'references';
		let range = document.createRange();
		range.setStart(node, Math.min(startOffset, node.nodeValue.length));
		range.setEnd(node, Math.min(endOffset, node.nodeValue.length));
		range.deleteContents();

		let pill = createMentionPill(item.title || item.key, item.key);
		let trailing = document.createTextNode(' ');
		range.insertNode(trailing);
		range.insertNode(pill);

		let sel = window.getSelection();
		let nextRange = document.createRange();
		nextRange.setStart(trailing, 1);
		nextRange.collapse(true);
		sel.removeAllRanges();
		sel.addRange(nextRange);

		closeMention();
		let fullText = serializeAndEmit();
		window.dispatchEvent(new CustomEvent('zotero-mind-graph-add-mention', {
			detail: {
				targetKey: item.key,
				type: selectedType,
				annotationKey: props.annotationKey || '',
				snippet: fullText.replace(MENTION_REGEX, '@$1').slice(0, 140),
			},
		}));
	}, [mentionState.selectedType, props.annotationKey, closeMention, serializeAndEmit]);

	useEffect(() => {
		if (!props.enableMentions) return undefined;
		const onResult = (event) => {
			let detail = event.detail || {};
			if (detail.requestId !== mentionReqRef.current) return;
			setMentionState((prev) => ({
				...prev,
				loading: false,
				candidates: Array.isArray(detail.candidates) ? detail.candidates : [],
				categories: Array.isArray(detail.categories) && detail.categories.length
					? detail.categories
					: prev.categories,
				activeIndex: 0,
			}));
		};
		window.addEventListener('zotero-mind-graph-candidates-result', onResult);
		return () => {
			window.removeEventListener('zotero-mind-graph-candidates-result', onResult);
			clearTimeout(blurTimerRef.current);
		};
	}, [props.enableMentions]);

	useEffect(() => {
		if (lastValueRef.current !== props.text) {
			lastValueRef.current = props.text;
			let savedSelection = getSelectionOffsets(innerRef.current);
			innerRef.current.innerText = props.text;
			if (props.enableRichText) {
				walkFormat(innerRef.current);
			}
			if (props.enableMentions) {
				walkMentions(innerRef.current);
			}
			restoreSelectionOffsets(innerRef.current, savedSelection);
		}
	});

	useEffect(() => {
		// By default, Firefox's implementation of contentEditable produces
		// <br><div>...</div> sequences for single line breaks, but its
		// implementation of innerText then renders that as two line breaks.
		// Tell Firefox to always use <br>. Other browsers will ignore this.
		document.execCommand('defaultParagraphSeparator', false, 'br');
	});

	useImperativeHandle(ref, () => ({
		focus: () => innerRef.current.focus()
	}));

	function handleInput() {
		serializeAndEmit();
		if (props.enableMentions) {
			checkMentionTrigger();
		}
	}

	function handleKeyDown(event) {
		if (!props.enableMentions || !mentionState.open) return;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			event.stopPropagation();
			setMentionState((prev) => ({
				...prev,
				activeIndex: prev.candidates.length ? (prev.activeIndex + 1) % prev.candidates.length : 0,
			}));
		}
		else if (event.key === 'ArrowUp') {
			event.preventDefault();
			event.stopPropagation();
			setMentionState((prev) => ({
				...prev,
				activeIndex: prev.candidates.length
					? (prev.activeIndex - 1 + prev.candidates.length) % prev.candidates.length
					: 0,
			}));
		}
		else if ((event.key === 'Enter' || event.key === 'Tab') && mentionState.candidates.length > 0) {
			event.preventDefault();
			event.stopPropagation();
			let target = mentionState.candidates[mentionState.activeIndex] || mentionState.candidates[0];
			pickMentionCandidate(target);
		}
		else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeMention();
		}
	}

	function handleKeyUp(event) {
		if (!props.enableMentions) return;
		if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key) && mentionState.open) {
			return;
		}
		if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
			checkMentionTrigger();
		}
	}

	function handleBlur() {
		if (!props.enableMentions) return;
		clearTimeout(blurTimerRef.current);
		blurTimerRef.current = setTimeout(() => closeMention(), 150);
	}

	function handleClick(event) {
		if (!props.enableMentions) return;
		let pill = event.target?.closest?.('.zmg-mention-pill');
		if (pill) {
			let key = pill.getAttribute('data-item-key');
			if (key) {
				event.preventDefault();
				event.stopPropagation();
				window.dispatchEvent(new CustomEvent('zotero-mind-graph-open-item', { detail: { key } }));
			}
		}
	}

	return (
		<Fragment>
			<div
				id={props.id}
				ref={innerRef}
				suppressContentEditableWarning={true}
				className="content"
				contentEditable={!props.readOnly}
				dir="auto"
				placeholder={props.placeholder}
				data-tabstop={!props.readOnly ? 1 : undefined}
				tabIndex={!props.readOnly ? -1 : undefined}
				onInput={handleInput}
				onKeyDown={handleKeyDown}
				onKeyUp={handleKeyUp}
				onBlur={handleBlur}
				onClick={handleClick}
				role="textbox"
				aria-label={props.ariaLabel}
				aria-readonly={props.readOnly}
			/>
			<div className="renderer" ref={rendererRef}></div>
			{props.enableMentions && !props.readOnly && (
				<MentionDropdown
					state={mentionState}
					onSelectCategory={(typeId) => setMentionState((prev) => ({ ...prev, selectedType: typeId }))}
					onPickCandidate={pickMentionCandidate}
				/>
			)}
		</Fragment>
	);
});

function Editor(props) {
	let contentRef = useRef();

	function handleBalloonCommand(command) {
		contentRef.current.focus();
		document.execCommand(command, false, null);
	}

	return (
		<div className={cx('editor', { 'read-only': props.readOnly })}>
			{!props.readOnly && props.enableRichText && <Toolbar onCommand={handleBalloonCommand}/>}
			<Content
				ref={contentRef}
				id={props.id}
				annotationKey={props.annotationKey}
				text={props.text}
				readOnly={props.readOnly}
				enableRichText={props.enableRichText}
				enableMentions={props.enableMentions}
				placeholder={props.placeholder}
				onChange={props.onChange}
				ariaLabel={props.ariaLabel}
			/>
		</div>
	);
}

export default Editor;
