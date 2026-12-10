import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import cx from 'classnames';
import IconChevronDown8 from '../../../../res/icons/8/chevron-8.svg';

const VIRTUALIZE_THRESHOLD = 80;
const ESTIMATED_ROW_HEIGHT = 30;
const OVERSCAN = 15;

function isItemExpanded(item) {
	return item.expanded !== false;
}

function resolveVisiblePathKey(outline, path) {
	if (!outline || !path?.length) {
		return null;
	}
	let items = outline;
	let resolved = [];
	for (let i = 0; i < path.length; i++) {
		const index = path[i];
		const item = items[index];
		if (!item) {
			return null;
		}
		resolved.push(index);
		if (!isItemExpanded(item) || i === path.length - 1) {
			return resolved.join('-');
		}
		items = item.items || [];
	}
	return null;
}

function flattenVisibleOutline(outline) {
	if (!outline?.length) {
		return [];
	}
	let rows = [];
	function visit(items, depth, prefix) {
		for (let i = 0; i < items.length; i++) {
			let item = items[i];
			let hasChildren = !!item.items?.length;
			// Default to expanded on initial load (outside search mode)
			if (hasChildren && item.expanded === undefined && item.matched === undefined) {
				item.expanded = true;
			}
			let visible = (item.matched !== false) || (item.childMatched !== false);
			if (!visible) {
				continue;
			}
			let pathKey = prefix ? `${prefix}-${i}` : `${i}`;
			let expanded = hasChildren && isItemExpanded(item);
			rows.push({
				item,
				depth,
				pathKey,
				hasChildren,
				expanded,
				showToggle: hasChildren && item.childMatched !== false,
				unmatched: item.matched === false,
			});
			if (expanded && item.childMatched !== false) {
				visit(item.items, depth + 1, pathKey);
			}
		}
	}
	visit(outline, 0, '');
	return rows;
}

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

const OutlineItem = memo(function OutlineItem({
	item,
	depth,
	pathKey,
	id,
	active,
	expanded,
	hasChildren,
	showToggle,
	unmatched,
	onOpenLink,
	onToggle,
	onSelect,
	rowRef,
}) {
	function handleExpandToggleClick() {
		onToggle(item);
	}

	function handlePointerDown() {
		onSelect(item, pathKey);
	}

	function handleDoubleClick() {
		if (hasChildren) {
			onToggle(item);
		}
	}

	function handleURLClick(event) {
		event.preventDefault();
		onOpenLink(item.url);
	}

	return (
		<li
			ref={rowRef}
			id={`outline-${id}`}
			data-path-key={pathKey}
			aria-label={item.title}
			style={depth ? { paddingInlineStart: `${depth * 16}px` } : undefined}
		>
			<div
				className={cx('item', { expandable: hasChildren, unmatched, expanded, active })}
				data-id={id}
			>
				{showToggle
					? <div className="toggle" onClick={handleExpandToggleClick}><IconChevronDown8/></div>
					: <div className="toggle"></div>
				}
				<div
					className="title"
					onPointerDown={handlePointerDown}
					onDoubleClick={handleDoubleClick}
				>
					{item.title}
					{item.url && (<> [<a href={item.url} onClick={handleURLClick}>URL</a>]</>)}
				</div>
			</div>
		</li>
	);
});

const OutlineView = memo(function OutlineView({ outline, currentOutlinePath, onNavigate, onOpenLink, onUpdate }) {
	const containerRef = useRef(null);
	const scrollTimeoutRef = useRef(null);
	const heightsRef = useRef(new Map());
	const observedNodesRef = useRef(new Map());
	const refCallbacksRef = useRef(new Map());
	const resizeObserverRef = useRef(null);
	const measureRafRef = useRef(null);

	const [activeKey, setActiveKey] = useState(() => resolveVisiblePathKey(outline, currentOutlinePath));
	const [viewport, setViewport] = useState({ scrollTop: 0, height: 600 });
	const [measureTick, setMeasureTick] = useState(0);

	const rows = useMemo(() => flattenVisibleOutline(outline), [outline]);
	const isVirtualized = rows.length > VIRTUALIZE_THRESHOLD;

	const pathKeyToIndex = useMemo(() => {
		let map = new Map();
		for (let i = 0; i < rows.length; i++) {
			map.set(rows[i].pathKey, i);
		}
		return map;
	}, [rows]);

	const offsets = useMemo(() => {
		if (!isVirtualized) {
			return null;
		}
		let arr = new Float64Array(rows.length + 1);
		let acc = 0;
		let heights = heightsRef.current;
		for (let i = 0; i < rows.length; i++) {
			arr[i] = acc;
			acc += heights.get(rows[i].pathKey) ?? ESTIMATED_ROW_HEIGHT;
		}
		arr[rows.length] = acc;
		return arr;
	}, [isVirtualized, rows, measureTick]);

	const offsetsRef = useRef(offsets);
	offsetsRef.current = offsets;

	// Clean up height cache when outline document is replaced
	useEffect(() => {
		heightsRef.current.clear();
		refCallbacksRef.current.clear();
		if (outline && currentOutlinePath) {
			let nextKey = resolveVisiblePathKey(outline, currentOutlinePath);
			if (nextKey) {
				setActiveKey(prev => (prev === nextKey ? prev : nextKey));
			}
		}
	}, [outline]);

	// Sync active outline item from reading position without mutating outline or triggering parent re-render
	useEffect(() => {
		if (!outline || !currentOutlinePath) {
			return;
		}
		let nextKey = resolveVisiblePathKey(outline, currentOutlinePath);
		if (nextKey) {
			setActiveKey(prev => (prev === nextKey ? prev : nextKey));
		}
	}, [outline, currentOutlinePath]);

	// Scroll active outline item into view with proper timer cancellation
	useEffect(() => {
		if (!activeKey) {
			return;
		}
		clearTimeout(scrollTimeoutRef.current);
		scrollTimeoutRef.current = setTimeout(() => {
			let container = containerRef.current;
			if (!container) {
				return;
			}
			let activeEl = container.querySelector('.item.active');
			if (activeEl) {
				activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
				return;
			}
			// If active row is outside the virtualized window, jump scroll parent near it
			let idx = pathKeyToIndex.get(activeKey);
			let curOffsets = offsetsRef.current;
			let scrollEl = container.closest('.sidebar-content');
			if (idx !== undefined && curOffsets && scrollEl) {
				let itemTop = curOffsets[idx];
				let itemBottom = curOffsets[idx + 1];
				let viewTop = scrollEl.scrollTop;
				let viewBottom = viewTop + scrollEl.clientHeight;
				if (itemTop < viewTop || itemBottom > viewBottom) {
					let targetTop = Math.max(0, itemTop - scrollEl.clientHeight * 0.35);
					scrollEl.scrollTo({ top: targetTop, behavior: 'smooth' });
				}
			}
		}, 120);

		return () => {
			clearTimeout(scrollTimeoutRef.current);
		};
	}, [activeKey, pathKeyToIndex]);

	// Track scroll container position & size only when virtualized
	useEffect(() => {
		if (!isVirtualized) {
			return;
		}
		let scrollEl = containerRef.current?.closest('.sidebar-content');
		if (!scrollEl) {
			return;
		}

		let rafId = null;
		const updateViewport = () => {
			rafId = null;
			let nextTop = scrollEl.scrollTop;
			let nextHeight = scrollEl.clientHeight || 600;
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
		scrollEl.addEventListener('scroll', handleScroll, { passive: true });
		let ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleScroll) : null;
		ro?.observe(scrollEl);

		return () => {
			scrollEl.removeEventListener('scroll', handleScroll);
			ro?.disconnect();
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
			}
		};
	}, [isVirtualized]);

	// Observe rendered row heights when virtualized
	useEffect(() => {
		if (!isVirtualized || typeof ResizeObserver === 'undefined') {
			return;
		}
		let ro = new ResizeObserver((entries) => {
			let changed = false;
			for (let entry of entries) {
				let key = entry.target.dataset.pathKey;
				if (!key) continue;
				let h = entry.target.getBoundingClientRect().height;
				if (h > 0) {
					let prev = heightsRef.current.get(key);
					if (prev === undefined || Math.abs(prev - h) > 0.5) {
						heightsRef.current.set(key, h);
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

	const getRowRef = useCallback((pathKey) => {
		let cb = refCallbacksRef.current.get(pathKey);
		if (!cb) {
			cb = (node) => {
				let prev = observedNodesRef.current.get(pathKey);
				if (prev && prev !== node) {
					resizeObserverRef.current?.unobserve(prev);
					observedNodesRef.current.delete(pathKey);
				}
				if (node) {
					observedNodesRef.current.set(pathKey, node);
					resizeObserverRef.current?.observe(node);
				}
			};
			refCallbacksRef.current.set(pathKey, cb);
		}
		return cb;
	}, []);

	const handleToggle = useCallback((item) => {
		item.expanded = !isItemExpanded(item);
		onUpdate([...outline]);
	}, [outline, onUpdate]);

	const handleSelect = useCallback((item, pathKey) => {
		setActiveKey(pathKey);
		if (item.location) {
			onNavigate(item.location, { block: 'start' });
		}
	}, [onNavigate]);

	const handleKeyDown = useCallback((event) => {
		if (!outline?.length || !rows.length) {
			return;
		}
		let { key } = event;
		let currentIndex = activeKey ? (pathKeyToIndex.get(activeKey) ?? -1) : -1;
		let currentRow = rows[currentIndex];

		if (key === 'ArrowUp') {
			let prevRow = rows[currentIndex - 1];
			if (prevRow) {
				setActiveKey(prevRow.pathKey);
				if (prevRow.item.location) {
					onNavigate(prevRow.item.location, { block: 'start' });
				}
			}
		}
		else if (key === 'ArrowDown') {
			let nextRow = rows[currentIndex + 1];
			if (nextRow) {
				setActiveKey(nextRow.pathKey);
				if (nextRow.item.location) {
					onNavigate(nextRow.item.location, { block: 'start' });
				}
			}
		}
		else if (key === 'Enter') {
			if (!currentRow) return;
			if (currentRow.item.items?.length) {
				currentRow.item.expanded = !isItemExpanded(currentRow.item);
				onUpdate([...outline]);
			}
			else if (currentRow.item.url) {
				onOpenLink(currentRow.item.url);
			}
		}
		else if (!window.rtl && key === 'ArrowLeft' || window.rtl && key === 'ArrowRight') {
			if (currentRow?.item.items?.length) {
				currentRow.item.expanded = false;
				onUpdate([...outline]);
			}
		}
		else if (!window.rtl && key === 'ArrowRight' || window.rtl && key === 'ArrowLeft') {
			if (currentRow?.item.items?.length) {
				currentRow.item.expanded = true;
				onUpdate([...outline]);
			}
		}
	}, [outline, rows, activeKey, pathKeyToIndex, onNavigate, onOpenLink, onUpdate]);

	let startIdx = 0;
	let endIdx = rows.length - 1;
	let topSpacerHeight = 0;
	let bottomSpacerHeight = 0;

	if (isVirtualized && offsets && rows.length > 0) {
		let firstVisible = findIndexAtOffset(offsets, viewport.scrollTop);
		let lastVisible = findIndexAtOffset(offsets, viewport.scrollTop + viewport.height);
		startIdx = Math.max(0, firstVisible - OVERSCAN);
		endIdx = Math.min(rows.length - 1, lastVisible + OVERSCAN);
		topSpacerHeight = offsets[startIdx];
		bottomSpacerHeight = Math.max(0, offsets[rows.length] - offsets[endIdx + 1]);
	}

	let activeIndex = activeKey ? (pathKeyToIndex.get(activeKey) ?? -1) : -1;

	return (
		<div
			ref={containerRef}
			className={cx('outline-view', { loading: outline === null })}
			data-tabstop="1"
			tabIndex={-1}
			id="outlineView"
			role="listbox"
			aria-labelledby="viewOutline"
			onKeyDown={handleKeyDown}
			aria-activedescendant={activeIndex !== -1 ? `outline-${activeIndex}` : null}
		>
			{outline === null ? <div className="spinner"/> : (
				<ul>
					{topSpacerHeight > 0 && (
						<li className="virtual-spacer" aria-hidden="true" style={{ height: `${topSpacerHeight}px` }} />
					)}
					{rows.slice(startIdx, endIdx + 1).map((row, sliceOffset) => {
						let idx = startIdx + sliceOffset;
						return (
							<OutlineItem
								key={row.pathKey}
								item={row.item}
								depth={row.depth}
								pathKey={row.pathKey}
								id={idx}
								active={row.pathKey === activeKey}
								expanded={row.expanded}
								hasChildren={row.hasChildren}
								showToggle={row.showToggle}
								unmatched={row.unmatched}
								onOpenLink={onOpenLink}
								onToggle={handleToggle}
								onSelect={handleSelect}
								rowRef={isVirtualized ? getRowRef(row.pathKey) : undefined}
							/>
						);
					})}
					{bottomSpacerHeight > 0 && (
						<li className="virtual-spacer" aria-hidden="true" style={{ height: `${bottomSpacerHeight}px` }} />
					)}
				</ul>
			)}
		</div>
	);
});

export default OutlineView;
