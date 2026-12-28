/* global Zotero, ZoteroMindPlan */
'use strict';

/**
 * ZoteroMindPlanView — Minimalist Infinite-Canvas Mind-Map Plan Board (Cmd+P / Cmd+W)
 *
 * Pure DOM + SVG hybrid spatial canvas (zero innerHTML).
 * Design language:
 *   - Clean, restrained capsules on an infinite dot-grid (no heavy side drawers, no clunky left bars)
 *   - Seamless borderless inline title editing
 *   - Compact satellite micro-cards directly below each node displaying date/time range & linked Zotero docs
 *   - Instant 1-click document jump from any doc micro-card on the canvas
 *   - Sleek anchored floating popovers for setting date/time-range, linking docs, or switching status
 *   - Luminous breathing aura + hairline progress track for tasks within their current time range
 *   - Automatic overdue state detection with live 15s updates
 */
var ZoteroMindPlanView = window.ZoteroMindPlanView = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	const MIN_ZOOM = 0.25;
	const MAX_ZOOM = 2.4;
	const DEFAULT_CARD_W = 210;
	const DEFAULT_CARD_H = 42;
	const DEFAULT_WRAP_H = 74;

	let _rootEl = null;
	let _stageEl = null;
	let _worldEl = null;
	let _edgesSvgEl = null;
	let _nodesLayerEl = null;
	let _emptyEl = null;
	let _popoverLayerEl = null;
	let _statsWrapEl = null;
	let _filterWrapEl = null;
	let _searchInputEl = null;
	let _zoomLabelEl = null;
	let _focusLiveBtnEl = null;
	let _readingBtnEl = null;
	let _readingBadgeEl = null;
	let _readingFilterGate = 'all';
	let _archiveBtnEl = null;
	let _archiveBadgeEl = null;
	let _toastEl = null;
	let _toastTimer = null;

	let _isOpen = false;
	let _pendingRefresh = false;
	let _store = null;
	let _selectedId = null;
	let _editingId = null;
	let _editingSelectAll = false;
	let _editingIsNewDraft = false;
	let _activeEditor = null; // { nodeId, inputEl, originalTitle, isNewDraft, committed, undoRecorded }
	let _measureSpanEl = null;
	let _activeFilter = 'all'; // 'all' | 'active-now' | 'pending' | 'overdue' | 'done'
	let _searchQuery = '';
	let _focusLiveIdx = 0;

	// Anchored floating popover state: null | { type: 'time' | 'docs' | 'spec' | 'menu' | 'archive', nodeId?, anchorX, anchorY, showEndDate?: boolean }
	let _popover = null;
	let _docSearchTimer = null;
	let _archiveUiState = {
		index: null,
		loading: false,
		selectedYear: 'all',
		expandedDates: new Set(),
		dayCache: new Map(),
	};

	// Camera state
	let _camX = 0;
	let _camY = 0;
	let _zoom = 1;
	let _camAnimRaf = 0;

	// Pointer state
	let _isPanning = false;
	let _panStartClientX = 0;
	let _panStartClientY = 0;
	let _panMoved = false;
	let _spaceDown = false;
	let _dragState = null;

	// Cached node wrapper & capsule elements
	let _nodeWrapMap = new Map();
	let _nodeCardMap = new Map();
	let _tickTimer = null;

	// ---- Pure DOM Helpers ----

	function h(tag, attrs = null, ...children) {
		let el = document.createElementNS(HTML_NS, tag);
		if (attrs) {
			for (let [k, v] of Object.entries(attrs)) {
				if (v === null || v === undefined || v === false) continue;
				if (k === 'className') el.className = v;
				else if (k === 'style' && typeof v === 'object') {
					for (let [sk, sv] of Object.entries(v)) {
						if (sk.startsWith('--')) el.style.setProperty(sk, sv);
						else el.style[sk] = sv;
					}
				}
				else if (k === 'dataset' && typeof v === 'object') {
					for (let [dk, dv] of Object.entries(v)) el.dataset[dk] = String(dv);
				}
				else if (k === 'value') el.value = String(v);
				else if (v === true) el.setAttribute(k, k);
				else el.setAttribute(k, String(v));
			}
		}
		for (let c of children) {
			if (c === null || c === undefined || c === false) continue;
			if (Array.isArray(c)) {
				for (let sub of c) {
					if (sub !== null && sub !== undefined && sub !== false) {
						el.appendChild(typeof sub === 'string' || typeof sub === 'number'
							? document.createTextNode(String(sub))
							: sub);
					}
				}
			}
			else {
				el.appendChild(typeof c === 'string' || typeof c === 'number'
					? document.createTextNode(String(c))
					: c);
			}
		}
		return el;
	}

	function svgIcon(paths, viewBox = '0 0 16 16', sw = '1.6') {
		let svg = document.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('viewBox', viewBox);
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', sw);
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		for (let [tag, attrs] of paths) {
			let el = document.createElementNS(SVG_NS, tag);
			for (let [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
			svg.appendChild(el);
		}
		return svg;
	}

	function svgNode(tag, attrs = {}) {
		let el = document.createElementNS(SVG_NS, tag);
		for (let [k, v] of Object.entries(attrs)) {
			if (v !== null && v !== undefined) el.setAttribute(k, String(v));
		}
		return el;
	}

	function pad2(n) {
		return n < 10 ? `0${n}` : String(n);
	}

	function fmtLocalDate(d) {
		return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
	}

	function fmtLocalTime(d) {
		return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	}

	// ---- Camera Math ----

	function getStageSize() {
		let rect = _stageEl?.getBoundingClientRect();
		return {
			w: rect?.width || 1100,
			h: rect?.height || 720,
			left: rect?.left || 0,
			top: rect?.top || 0,
		};
	}

	function screenToWorld(clientX, clientY) {
		let st = getStageSize();
		let sx = clientX - st.left;
		let sy = clientY - st.top;
		return {
			x: (sx - st.w / 2) / _zoom - _camX,
			y: (sy - st.h / 2) / _zoom - _camY,
		};
	}

	function applyCameraTransform(save = false) {
		if (!_worldEl || !_stageEl) return;
		let st = getStageSize();
		let tx = st.w / 2 + _camX * _zoom;
		let ty = st.h / 2 + _camY * _zoom;
		_worldEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${_zoom.toFixed(4)})`;

		let gridStep = Math.max(12, 24 * _zoom);
		_stageEl.style.backgroundSize = `${gridStep.toFixed(2)}px ${gridStep.toFixed(2)}px`;
		_stageEl.style.backgroundPosition = `${tx.toFixed(2)}px ${ty.toFixed(2)}px`;

		if (_zoomLabelEl) {
			_zoomLabelEl.textContent = `${Math.round(_zoom * 100)}%`;
		}
		if (save && window.ZoteroMindPlan) {
			void ZoteroMindPlan.setViewport({ x: _camX, y: _camY, zoom: _zoom });
		}
	}

	function cancelCameraAnim() {
		if (_camAnimRaf) {
			cancelAnimationFrame(_camAnimRaf);
			_camAnimRaf = 0;
		}
	}

	function animateCameraTo(targetX, targetY, targetZoom, durationMs = 260) {
		cancelCameraAnim();
		let startX = _camX;
		let startY = _camY;
		let startZ = _zoom;
		let t0 = performance.now();
		const step = (now) => {
			let p = Math.min(1, (now - t0) / durationMs);
			let ease = 1 - Math.pow(1 - p, 3);
			_camX = startX + (targetX - startX) * ease;
			_camY = startY + (targetY - startY) * ease;
			_zoom = startZ + (targetZoom - startZ) * ease;
			applyCameraTransform(p >= 1);
			if (p < 1) {
				_camAnimRaf = requestAnimationFrame(step);
			}
			else {
				_camAnimRaf = 0;
			}
		};
		_camAnimRaf = requestAnimationFrame(step);
	}

	function zoomBy(factor, clientX = null, clientY = null) {
		cancelCameraAnim();
		closePopover();
		let st = getStageSize();
		let cx = clientX !== null ? clientX : (st.left + st.w / 2);
		let cy = clientY !== null ? clientY : (st.top + st.h / 2);
		let before = screenToWorld(cx, cy);
		_zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, _zoom * factor));
		let after = screenToWorld(cx, cy);
		_camX += after.x - before.x;
		_camY += after.y - before.y;
		applyCameraTransform(true);
	}

	function measureVisibleWrapBoxes() {
		let map = new Map();
		for (let [id, wrapEl] of _nodeWrapMap.entries()) {
			let cardEl = _nodeCardMap.get(id);
			let shelfEl = wrapEl.querySelector('.zmp-node-shelf');
			let cardW = cardEl?.offsetWidth || DEFAULT_CARD_W;
			let shelfW = shelfEl?.offsetWidth || 0;
			let w = Math.max(cardW, Math.min(500, Math.max(wrapEl.offsetWidth || cardW, shelfW)));
			let cardH = cardEl?.offsetHeight || DEFAULT_CARD_H;
			let shelfH = shelfEl?.offsetHeight || 0;
			let hVal = Math.max(wrapEl.offsetHeight || DEFAULT_WRAP_H, cardH + (shelfH ? shelfH + 8 : 0));
			map.set(id, { cardW, w, h: hVal });
		}
		return map;
	}

	function fitToAll(animate = true) {
		closePopover();
		if (!_store?.nodes?.length) {
			if (animate) animateCameraTo(0, 0, 1);
			else { _camX = 0; _camY = 0; _zoom = 1; applyCameraTransform(true); }
			return;
		}
		let visible = getVisibleNodes();
		if (!visible.length) return;
		let boxes = measureVisibleWrapBoxes();
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (let n of visible) {
			let b = boxes.get(n.id) || { w: DEFAULT_CARD_W, h: DEFAULT_WRAP_H };
			if (n.x < minX) minX = n.x;
			if (n.y < minY) minY = n.y;
			if (n.x + b.w > maxX) maxX = n.x + b.w;
			if (n.y + b.h > maxY) maxY = n.y + b.h;
		}
		let st = getStageSize();
		let pad = 110;
		let spanW = Math.max(220, maxX - minX);
		let spanH = Math.max(120, maxY - minY);
		let availW = Math.max(300, st.w - pad * 2);
		let availH = Math.max(220, st.h - pad * 2);
		let targetZ = Math.max(0.35, Math.min(1.12, Math.min(availW / spanW, availH / spanH)));
		let centerX = (minX + maxX) / 2;
		let centerY = (minY + maxY) / 2;
		if (animate) animateCameraTo(-centerX, -centerY, targetZ);
		else {
			_camX = -centerX;
			_camY = -centerY;
			_zoom = targetZ;
			applyCameraTransform(true);
		}
	}

	function focusNode(nodeId, targetZoom = null) {
		if (!_store) return;
		let node = _store.nodes.find(n => n.id === nodeId);
		if (!node) return;
		let cardEl = _nodeCardMap.get(nodeId);
		let w = cardEl?.offsetWidth || DEFAULT_CARD_W;
		let hVal = cardEl?.offsetHeight || DEFAULT_CARD_H;
		let z = targetZoom || Math.max(0.88, Math.min(1.12, _zoom));
		animateCameraTo(-(node.x + w / 2), -(node.y + hVal / 2), z);
	}

	// ---- Visibility & Filtering ----

	function getVisibleNodes() {
		if (!_store) return [];
		let nodeMap = new Map(_store.nodes.map(n => [n.id, n]));
		let collapsedMemo = new Map();
		const isHiddenByAncestor = (node) => {
			if (collapsedMemo.has(node.id)) return collapsedMemo.get(node.id);
			let cur = node.parentId ? nodeMap.get(node.parentId) : null;
			let guard = 0;
			while (cur && guard++ < 64) {
				if (cur.collapsed) {
					collapsedMemo.set(node.id, true);
					return true;
				}
				cur = cur.parentId ? nodeMap.get(cur.parentId) : null;
			}
			collapsedMemo.set(node.id, false);
			return false;
		};
		return _store.nodes.filter(n => !isHiddenByAncestor(n));
	}

	function matchesFilterAndSearch(node, ev, exec = null, childCount = 0) {
		let ex = exec || ZoteroMindPlan.evaluateNodeExecution(node, _store);
		if (_activeFilter === 'active-now' && !ev.isActiveNow) return false;
		if (_activeFilter === 'ready') {
			let actionable = childCount === 0 || (node.dependsOn?.length > 0) || !!node.worktree || !!node.parallelGroup;
			if (!ex.isReady || !actionable) return false;
		}
		if (_activeFilter === 'human' && !ex.needsHuman) return false;
		if (_activeFilter === 'blocked' && !ex.isBlocked) return false;
		if (_activeFilter === 'overdue' && !ev.isOverdue) return false;
		if (_activeFilter === 'done' && ev.effectiveState !== 'done') return false;
		if (_activeFilter === 'pending' && ev.effectiveState === 'done') return false;

		if (_searchQuery) {
			let q = _searchQuery;
			let inTitle = (node.title || '').toLowerCase().includes(q);
			let inNote = (node.note || '').toLowerCase().includes(q);
			let inDeliv = (node.deliverable || '').toLowerCase().includes(q);
			let inCrit = (node.criteria || '').toLowerCase().includes(q);
			let inWt = (node.worktree || '').toLowerCase().includes(q);
			let inGrp = (node.parallelGroup || '').toLowerCase().includes(q);
			let inDocs = (node.docs || []).some(d => (d.title || '').toLowerCase().includes(q));
			let inCard = (node.card?.title || '').toLowerCase().includes(q);
			if (!inTitle && !inNote && !inDeliv && !inCrit && !inWt && !inGrp && !inDocs && !inCard) return false;
		}
		return true;
	}

	// ---- DOM Construction ----

	function ensureDOM() {
		if (_rootEl) return;
		_rootEl = document.getElementById('zotero-mind-plan-root');
		if (!_rootEl) {
			_rootEl = h('div', { id: 'zotero-mind-plan-root', className: 'zmp-root', hidden: true });
			(document.body || document.documentElement).appendChild(_rootEl);
		}

		let brandIcon = svgIcon([
			['rect', { x: '2', y: '5.5', width: '4.5', height: '5', rx: '1.3' }],
			['rect', { x: '10', y: '2', width: '4.2', height: '4.2', rx: '1.2' }],
			['rect', { x: '10', y: '9.8', width: '4.2', height: '4.2', rx: '1.2' }],
			['path', { d: 'M6.5 8h1.7c.9 0 .9-3.9 1.8-3.9M6.5 8h1.7c.9 0 .9 3.9 1.8 3.9' }],
		], '0 0 16 16', '1.45');

		_statsWrapEl = h('div', { className: 'zmp-stats-wrap' });
		_filterWrapEl = h('div', { className: 'zmp-filter-wrap' });

		_searchInputEl = h('input', {
			className: 'zmp-search-input',
			type: 'text',
			placeholder: '搜索计划、文档、worktree…',
			spellcheck: 'false',
		});
		_searchInputEl.addEventListener('input', () => {
			_searchQuery = (_searchInputEl.value || '').trim().toLowerCase();
			renderCanvas();
		});

		_readingBadgeEl = h('span', { className: 'zmp-reading-badge', hidden: true });
		_readingBtnEl = h('button', {
			type: 'button',
			className: 'zmp-ghost-btn zmp-reading-btn',
			title: '快速查看当前待我阅读 / 待我批注的文档与 PDF',
		},
			svgIcon([
				['path', { d: 'M2.5 3.8A1.8 1.8 0 0 1 4.3 2H7.5v11.5H4.3a1.8 1.8 0 0 0-1.8 1.5V3.8z' }],
				['path', { d: 'M13.5 3.8A1.8 1.8 0 0 0 11.7 2H8.5v11.5h3.2a1.8 1.8 0 0 1 1.8 1.5V3.8z' }],
			], '0 0 16 16', '1.45'),
			h('span', null, '待阅读'),
			_readingBadgeEl,
		);
		_readingBtnEl.addEventListener('click', (e) => {
			e.stopPropagation();
			if (_popover?.type === 'reading') {
				closePopover();
				return;
			}
			let rect = _readingBtnEl.getBoundingClientRect();
			openReadingPopover(rect.right - 376, rect.bottom + 8);
		});

		_archiveBadgeEl = h('span', { className: 'zmp-archive-badge', hidden: true });
		_archiveBtnEl = h('button', {
			type: 'button',
			className: 'zmp-ghost-btn zmp-archive-btn',
			title: '归档过期/已完成计划（按 年/月/日 独立保存）',
		},
			svgIcon([
				['rect', { x: '2', y: '2.8', width: '12', height: '3.2', rx: '0.9' }],
				['path', { d: 'M3.2 6v6.4a1.2 1.2 0 0 0 1.2 1.2h7.2a1.2 1.2 0 0 0 1.2-1.2V6' }],
				['path', { d: 'M6.4 9.2h3.2' }],
			]),
			h('span', null, '归档'),
			_archiveBadgeEl,
		);
		_archiveBtnEl.addEventListener('click', (e) => {
			e.stopPropagation();
			if (_popover?.type === 'archive') {
				closePopover();
				return;
			}
			let rect = _archiveBtnEl.getBoundingClientRect();
			openArchivePopover(rect.right - 356, rect.bottom + 8);
		});

		let layoutBtn = h('button', {
			type: 'button',
			className: 'zmp-ghost-btn',
			title: '自动整齐排布思维导图',
		},
			svgIcon([
				['rect', { x: '2', y: '6', width: '3.8', height: '4', rx: '1' }],
				['rect', { x: '10', y: '2.5', width: '4', height: '3.2', rx: '1' }],
				['rect', { x: '10', y: '10.3', width: '4', height: '3.2', rx: '1' }],
				['path', { d: 'M5.8 8H8V4.1h2M8 8v3.9h2' }],
			]),
			h('span', null, '整理')
		);
		layoutBtn.addEventListener('click', async () => {
			closePopover();
			let boxes = measureVisibleWrapBoxes();
			await ZoteroMindPlan.autoLayout(boxes);
			requestAnimationFrame(() => fitToAll(true));
		});

		let newRootBtn = h('button', {
			type: 'button',
			className: 'zmp-primary-btn',
			title: '新建根计划（或双击画布空白处）',
		},
			svgIcon([['path', { d: 'M8 3.2v9.6M3.2 8h9.6' }]]),
			h('span', null, '新建')
		);
		newRootBtn.addEventListener('click', () => void createPlanAtCenter(null));

		let closeBtn = h('button', {
			type: 'button',
			className: 'zmp-icon-btn',
			title: '关闭我的计划 (⌘W)',
		}, svgIcon([['path', { d: 'M4 4l8 8M12 4l-8 8' }]]));
		closeBtn.addEventListener('click', () => close());

		let waveBtn = h('button', {
			type: 'button',
			className: 'zmp-ghost-btn',
			title: '按 DAG 依赖自动并行拉起当前波次所有无冲突就绪卡片（严守人工门禁）',
			style: { color: '#B85233', borderColor: 'rgba(217,119,87,0.35)' },
		},
			svgIcon([['path', { d: 'M9 1.8L3.8 9h4.4L7 14.2 12.2 7H7.8L9 1.8z' }]], '0 0 16 16', '1.45'),
			h('span', null, '拉起 Wave')
		);
		waveBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			let rect = waveBtn.getBoundingClientRect();
			void window.ZoteroMindHerdr?.launchCurrentWave({ anchorX: rect.left, anchorY: rect.bottom + 8 });
		});

		let topbar = h('header', { className: 'zmp-topbar' },
			h('div', { className: 'zmp-topbar-left' },
				h('span', { className: 'zmp-title-icon' }, brandIcon),
				h('span', { className: 'zmp-title' }, '我的计划'),
				_statsWrapEl,
			),
			h('div', { className: 'zmp-topbar-center' }, _filterWrapEl),
			h('div', { className: 'zmp-topbar-right' },
				h('div', { className: 'zmp-search-wrap' },
					svgIcon([['circle', { cx: '7.2', cy: '7.2', r: '4.6' }], ['path', { d: 'M10.8 10.8L14 14' }]]),
					_searchInputEl,
				),
				waveBtn,
				_readingBtnEl,
				_archiveBtnEl,
				layoutBtn,
				newRootBtn,
				closeBtn,
			),
		);

		_edgesSvgEl = svgNode('svg', { class: 'zmp-edges-svg' });
		_nodesLayerEl = h('div', { className: 'zmp-nodes-layer' });
		_worldEl = h('div', { className: 'zmp-world' }, _edgesSvgEl, _nodesLayerEl);

		let emptyCreateBtn = h('button', { type: 'button', className: 'zmp-primary-btn zmp-empty-btn' },
			svgIcon([['path', { d: 'M8 3.2v9.6M3.2 8h9.6' }]]),
			h('span', null, '新建第一个计划')
		);
		emptyCreateBtn.addEventListener('click', () => void createPlanAtCenter(null));

		_emptyEl = h('div', { className: 'zmp-empty', hidden: true },
			h('div', { className: 'zmp-empty-card' },
				h('div', { className: 'zmp-empty-title' }, '无限画布 · 计划空间'),
				h('div', { className: 'zmp-empty-sub' }, '双击空白处开始，按 Tab 裂变子计划，在节点下方直接挂载时间段与 Zotero 文档。'),
				emptyCreateBtn,
			),
		);

		let zoomOutBtn = h('button', { type: 'button', className: 'zmp-hud-btn', title: '缩小' },
			svgIcon([['path', { d: 'M3.5 8h9' }]])
		);
		zoomOutBtn.addEventListener('click', () => zoomBy(0.84));

		_zoomLabelEl = h('button', { type: 'button', className: 'zmp-hud-zoom', title: '重置 100%' }, '100%');
		_zoomLabelEl.addEventListener('click', () => animateCameraTo(_camX, _camY, 1));

		let zoomInBtn = h('button', { type: 'button', className: 'zmp-hud-btn', title: '放大' },
			svgIcon([['path', { d: 'M8 3.5v9M3.5 8h9' }]])
		);
		zoomInBtn.addEventListener('click', () => zoomBy(1.19));

		let fitBtn = h('button', { type: 'button', className: 'zmp-hud-btn', title: '适应全部计划' },
			svgIcon([
				['path', { d: 'M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10' }],
			])
		);
		fitBtn.addEventListener('click', () => fitToAll(true));

		_focusLiveBtnEl = h('button', {
			type: 'button',
			className: 'zmp-hud-live-btn',
			title: '聚焦当前时间段内的计划',
			hidden: true,
		},
			h('span', { className: 'zmp-live-dot' }),
			h('span', null, '当前时段')
		);
		_focusLiveBtnEl.addEventListener('click', () => focusNextActiveNow());

		let hud = h('div', { className: 'zmp-canvas-hud' },
			h('div', { className: 'zmp-hud-group' },
				zoomOutBtn,
				_zoomLabelEl,
				zoomInBtn,
				h('span', { className: 'zmp-hud-sep' }),
				fitBtn,
			),
			_focusLiveBtnEl,
		);

		let kbdHint = h('div', { className: 'zmp-kbd-hint' },
			'双击新建 · 方向键导航 · Tab 裂变 · 拖到其他节点换父级 · ⌘Z 撤销 · ⌘W 关闭'
		);

		_popoverLayerEl = h('div', { className: 'zmp-popover-layer' });

		_toastEl = h('div', { className: 'zmp-toast', hidden: true });

		_stageEl = h('div', { className: 'zmp-stage' },
			_worldEl,
			_emptyEl,
			hud,
			kbdHint,
			_toastEl,
			_popoverLayerEl,
		);

		_rootEl.replaceChildren(topbar, _stageEl);

		_stageEl.addEventListener('mousedown', onStageMouseDown);
		_stageEl.addEventListener('dblclick', onStageDblClick);
		_stageEl.addEventListener('wheel', onStageWheel, { passive: false });
		window.addEventListener('mousemove', onWindowMouseMove);
		window.addEventListener('mouseup', onWindowMouseUp);
		window.addEventListener('resize', () => {
			if (_isOpen) {
				closePopover();
				applyCameraTransform(false);
			}
		});
		window.addEventListener('keydown', onKeyDown, true);
		window.addEventListener('keyup', onKeyUp, true);
		const syncWindowActivity = () => {
			if (!_rootEl) return;
			let inactive = document.hidden || !document.hasFocus();
			_rootEl.classList.toggle('is-window-inactive', inactive);
		};
		window.addEventListener('blur', syncWindowActivity);
		window.addEventListener('focus', syncWindowActivity);
		document.addEventListener('visibilitychange', syncWindowActivity);
		syncWindowActivity();
		window.addEventListener('zotero-mind-plan-updated', () => {
			if (!_isOpen) return;
			if (_dragState || _activeEditor) {
				_pendingRefresh = true;
			}
			else {
				_pendingRefresh = false;
				void refreshAll();
			}
		});
		window.addEventListener('zotero-mind-card-changed', () => {
			if (!_isOpen) return;
			if (_dragState || _activeEditor) {
				_pendingRefresh = true;
			}
			else {
				_pendingRefresh = false;
				void refreshAll();
			}
		});
	}

	// ---- Synchronous Inline Editor Auto-Save & Exact Text Measurement ----

	function measureLineWidthPx(text, isRoot) {
		if (!_measureSpanEl) {
			_measureSpanEl = h('span', { className: 'zmp-measure-span', 'aria-hidden': 'true' });
			(_rootEl || document.body || document.documentElement).appendChild(_measureSpanEl);
		}
		_measureSpanEl.className = `zmp-measure-span${isRoot ? ' is-root' : ''}`;
		let lines = String(text || '').split('\n');
		let maxW = 0;
		for (let line of lines) {
			_measureSpanEl.textContent = line || ' ';
			let w = _measureSpanEl.getBoundingClientRect().width;
			if (w > maxW) maxW = w;
		}
		return maxW;
	}

	function syncTextareaSize(textareaEl, isRoot) {
		if (!textareaEl) return;
		let val = textareaEl.value || '';
		let contentW = measureLineWidthPx(val || textareaEl.placeholder || '', isRoot);
		let targetW = Math.ceil(Math.max(104, Math.min(440, contentW + 14)));
		textareaEl.style.width = `${targetW}px`;
		textareaEl.style.height = '0px';
		let lineH = isRoot ? 21 : 20;
		textareaEl.style.height = `${Math.max(lineH, textareaEl.scrollHeight)}px`;
	}

	function flushActiveEditor({ cancel = false, rerender = false } = {}) {
		if (!_activeEditor || _activeEditor.committed) return false;
		let ed = _activeEditor;
		// Force blur first so macOS IME commits any active composition buffer into inputEl.value
		if (document.activeElement === ed.inputEl) {
			ed.committed = true; // prevent re-entrant blur handler recursion
			try { ed.inputEl.blur(); } catch (_) {}
		}
		else {
			ed.committed = true;
		}
		_activeEditor = null;
		_editingId = null;

		if (cancel) {
			if (ed.isNewDraft && !ed.originalTitle) {
				let curNode = _store?.nodes?.find(n => n.id === ed.nodeId);
				if (curNode && !curNode.docs?.length && !curNode.schedule?.date && !ZoteroMindPlan.getChildren(ed.nodeId).length) {
					_selectedId = curNode.parentId || null;
					void ZoteroMindPlan.deleteNode(ed.nodeId, false);
					return true;
				}
			}
			ZoteroMindPlan.updateNodeSync(ed.nodeId, { title: ed.originalTitle || '未命名计划' }, { silent: true, immediatePersist: true });
		}
		else {
			let raw = ed.inputEl?.value ?? '';
			let next = String(raw).trim() || ed.originalTitle || '未命名计划';
			ZoteroMindPlan.updateNodeSync(ed.nodeId, { title: next }, { silent: true, immediatePersist: true });
		}
		if (_pendingRefresh) {
			_pendingRefresh = false;
			void refreshAll();
		}
		else if (rerender) {
			renderCanvas();
		}
		return true;
	}

	// ---- Actions ----

	async function createPlanAtCenter(parentId = null) {
		flushActiveEditor({ rerender: false });
		closePopover();
		let boxes = measureVisibleWrapBoxes();
		let pos = null;
		if (!parentId) {
			let st = getStageSize();
			let centerW = screenToWorld(st.left + st.w / 2, st.top + st.h / 2);
			let roots = ZoteroMindPlan.getChildren(null);
			if (!roots.length) {
				pos = { x: centerW.x - DEFAULT_CARD_W / 2, y: centerW.y - DEFAULT_CARD_H / 2 };
			}
		}
		let node = await ZoteroMindPlan.createNode({
			parentId,
			title: '',
			x: pos?.x ?? null,
			y: pos?.y ?? null,
			measuredSizes: boxes,
		});
		_store = await ZoteroMindPlan.getState();
		_selectedId = node.id;
		_editingId = node.id;
		_editingSelectAll = false;
		_editingIsNewDraft = true;
		renderAll();
		focusNode(node.id);
	}

	async function fissionChild(parentId, kind = 'plan') {
		flushActiveEditor({ rerender: false });
		closePopover();
		let boxes = measureVisibleWrapBoxes();
		let node = await ZoteroMindPlan.createNode({
			parentId,
			kind,
			title: '',
			measuredSizes: boxes,
		});
		_store = await ZoteroMindPlan.getState();
		_selectedId = node.id;
		_editingId = node.id;
		_editingSelectAll = false;
		_editingIsNewDraft = true;
		renderAll();
		focusNode(node.id);
	}

	async function createSibling(nodeId) {
		flushActiveEditor({ rerender: false });
		closePopover();
		if (!_store) return;
		let cur = _store.nodes.find(n => n.id === nodeId);
		if (!cur) return;
		let boxes = measureVisibleWrapBoxes();
		let node = await ZoteroMindPlan.createNode({
			parentId: cur.parentId || null,
			title: '',
			measuredSizes: boxes,
		});
		_store = await ZoteroMindPlan.getState();
		_selectedId = node.id;
		_editingId = node.id;
		_editingSelectAll = false;
		_editingIsNewDraft = true;
		renderAll();
		focusNode(node.id);
	}

	async function jumpToDoc(key) {
		if (!key) return;
		flushActiveEditor({ rerender: false });
		closePopover();
		await ZoteroMindPlan.persistNow(false);
		close();
		await ZoteroMindPlan.openDocument(key);
	}

	function focusNextActiveNow() {
		if (!_store) return;
		closePopover();
		let now = Date.now();
		let liveNodes = getVisibleNodes().filter(n => ZoteroMindPlan.evaluateNodeTime(n, now).isActiveNow);
		if (!liveNodes.length) return;
		let target = liveNodes[_focusLiveIdx % liveNodes.length];
		_focusLiveIdx = (_focusLiveIdx + 1) % liveNodes.length;
		_selectedId = target.id;
		renderAll();
		focusNode(target.id, Math.max(1, _zoom));
	}

	// ---- Rendering ----

	async function refreshAll() {
		_store = await ZoteroMindPlan.getState();
		if (_selectedId && !_store.nodes.some(n => n.id === _selectedId)) {
			_selectedId = null;
		}
		if (_popover && !_store.nodes.some(n => n.id === _popover.nodeId)) {
			_popover = null;
		}
		renderAll();
	}

	function renderAll() {
		renderTopbarMeta();
		renderCanvas();
		renderPopover();
		applyCameraTransform(false);
	}

	function renderTopbarMeta() {
		if (!_statsWrapEl || !_filterWrapEl) return;
		let now = Date.now();
		let sum = ZoteroMindPlan.getSummary(now);

		let pills = [];
		if (sum.activeNow > 0) {
			let livePill = h('button', {
				type: 'button',
				className: 'zmp-stat-pill is-live',
				title: '聚焦当前时段计划',
			},
				h('span', { className: 'zmp-live-dot' }),
				`进行中 ${sum.activeNow}`
			);
			livePill.addEventListener('click', () => focusNextActiveNow());
			pills.push(livePill);
		}
		if (sum.overdue > 0) {
			let overPill = h('button', {
				type: 'button',
				className: 'zmp-stat-pill is-overdue',
				title: '筛选已逾期计划',
			}, `逾期 ${sum.overdue}`);
			overPill.addEventListener('click', () => {
				_activeFilter = _activeFilter === 'overdue' ? 'all' : 'overdue';
				renderTopbarMeta();
				renderCanvas();
			});
			pills.push(overPill);
		}
		if (sum.total > 0) {
			pills.push(h('span', { className: 'zmp-stat-pill' }, `${sum.done}/${sum.total}`));
		}
		_statsWrapEl.replaceChildren(...pills);

		if (_focusLiveBtnEl) {
			_focusLiveBtnEl.hidden = sum.activeNow === 0;
		}
		if (_readingBtnEl && _readingBadgeEl) {
			let nowCount = sum.waitingHuman || 0;
			_readingBadgeEl.hidden = nowCount === 0;
			_readingBadgeEl.textContent = nowCount > 0 ? String(nowCount) : '';
			_readingBtnEl.classList.toggle('has-pending', nowCount > 0);
		}
		if (_archiveBadgeEl && ZoteroMindPlan.countArchiveEligible) {
			let { expiredCount } = ZoteroMindPlan.countArchiveEligible();
			_archiveBadgeEl.hidden = expiredCount === 0;
			_archiveBadgeEl.textContent = expiredCount > 0 ? String(expiredCount) : '';
		}

		const filters = [
			{ id: 'all', label: '全部', count: sum.total },
			...(sum.humanPending > 0 || _activeFilter === 'human' ? [{ id: 'human', label: '待我参与', count: sum.humanPending || 0 }] : []),
			{ id: 'active-now', label: '当前时段', count: sum.activeNow },
			{ id: 'ready', label: '可并行', count: sum.ready || 0 },
			...(sum.blocked > 0 || _activeFilter === 'blocked' ? [{ id: 'blocked', label: '待前置', count: sum.blocked || 0 }] : []),
			{ id: 'pending', label: '待办', count: sum.total - sum.done },
			{ id: 'overdue', label: '逾期', count: sum.overdue },
			{ id: 'done', label: '已完成', count: sum.done },
		];
		let chips = [];
		for (let f of filters) {
			let btn = h('button', {
				type: 'button',
				className: `zmp-filter-chip${_activeFilter === f.id ? ' is-active' : ''}`,
			},
				f.label,
				f.count > 0 ? h('span', { className: 'zmp-chip-count' }, String(f.count)) : null,
			);
			btn.addEventListener('click', () => {
				_activeFilter = f.id;
				renderTopbarMeta();
				renderCanvas();
			});
			chips.push(btn);
		}
		_filterWrapEl.replaceChildren(...chips);
	}

	function renderCanvas() {
		if (!_store || !_nodesLayerEl || !_edgesSvgEl) return;
		let visibleNodes = getVisibleNodes();
		if (_emptyEl) _emptyEl.hidden = _store.nodes.length > 0;

		let now = Date.now();
		let evalMap = new Map();
		let childrenCountMap = new Map();
		for (let n of _store.nodes) {
			if (n.parentId) {
				childrenCountMap.set(n.parentId, (childrenCountMap.get(n.parentId) || 0) + 1);
			}
		}

		let hasFilter = _activeFilter !== 'all' || !!_searchQuery;
		let frag = document.createDocumentFragment();
		_nodeWrapMap.clear();
		_nodeCardMap.clear();

		for (let node of visibleNodes) {
			let ev = ZoteroMindPlan.evaluateNodeTime(node, now);
			let exec = ZoteroMindPlan.evaluateNodeExecution(node, _store);
			evalMap.set(node.id, ev);
			let childCount = childrenCountMap.get(node.id) || 0;
			let matched = !hasFilter || matchesFilterAndSearch(node, ev, exec, childCount);
			let subProg = childCount > 0 ? ZoteroMindPlan.getSubtreeProgress(node.id) : { total: 0, done: 0 };
			let isSelected = node.id === _selectedId;
			let isEditing = node.id === _editingId;

			let { wrapEl, cardEl } = buildNodeElement(node, ev, {
				exec,
				isSelected,
				isEditing,
				isDimmed: hasFilter && !matched,
				childCount,
				subProg,
			});
			_nodeWrapMap.set(node.id, wrapEl);
			_nodeCardMap.set(node.id, cardEl);
			frag.appendChild(wrapEl);
		}

		_nodesLayerEl.replaceChildren(frag);
		renderEdges(visibleNodes, evalMap);

		if (_editingId) {
			let inp = _nodeCardMap.get(_editingId)?.querySelector('.zmp-node-title-input');
			let node = _store.nodes.find(n => n.id === _editingId);
			if (inp) {
				syncTextareaSize(inp, !node?.parentId);
				renderEdges();
				let selectAll = _editingSelectAll;
				_editingSelectAll = false;
				setTimeout(() => {
					syncTextareaSize(inp, !node?.parentId);
					inp.focus();
					if (selectAll) {
						inp.select();
					}
					else {
						let end = (inp.value || '').length;
						try { inp.setSelectionRange(end, end); } catch (_) {}
					}
					renderEdges();
				}, 0);
			}
		}
	}

	function buildNodeElement(node, ev, { exec, isSelected, isEditing, isDimmed, childCount, subProg }) {
		let state = ev.effectiveState;
		let kind = node.kind || 'plan';
		let isRoot = !node.parentId;
		let isDone = state === 'done';
		let ex = exec || ZoteroMindPlan.evaluateNodeExecution(node, _store);

		// 1. Minimalist Capsule Card
		let checkBtn = h('button', {
			type: 'button',
			className: `zmp-check is-${state} is-kind-${kind}${isDone ? ' is-checked' : ''}`,
			title: isDone ? '标记为未完成' : (kind === 'criterion' ? '点击标记已达标' : '点击完成'),
		},
			isDone
				? svgIcon([['path', { d: 'M3.5 8.2l3 3 6-6.2' }]], '0 0 16 16', '2.1')
				: (ev.isActiveNow ? h('span', { className: 'zmp-check-live-core' })
					: (state === 'in_progress' ? h('span', { className: 'zmp-check-prog-core' }) : null))
		);
		checkBtn.addEventListener('mousedown', (e) => e.stopPropagation());
		checkBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			flushActiveEditor({ rerender: false });
			void ZoteroMindPlan.toggleDone(node.id);
		});

		let kindBadgeEl = null;
		if (kind === 'deliverable') {
			kindBadgeEl = h('span', { className: 'zmp-kind-pill is-deliverable', title: '预期输出产物节点' }, '◆ 产物');
		}
		else if (kind === 'criterion') {
			kindBadgeEl = h('span', { className: 'zmp-kind-pill is-criterion', title: '完成标准 / 验收节点' }, '◎ 标准');
		}

		let humanBadgeEl = null;
		if (ex.humanGate) {
			const gateMeta = {
				reading: { active: '📖 待我阅读', done: '✓ 已读', title: '人工阅读节点：需要我阅读关联文档/PDF' },
				annotate: { active: '✍️ 待我批注', done: '✓ 已批注', title: '人工批注门禁：需在 Zotero 批注确认后再推进下游' },
				review: { active: '👤 待我确认', done: '✓ 已确认', title: '人工审阅确认节点' },
			}[ex.humanGate];
			if (gateMeta) {
				humanBadgeEl = h('button', {
					type: 'button',
					className: `zmp-human-pill is-${ex.humanGate}${isDone ? ' is-done' : (ex.isWaitingHuman ? ' is-now' : ' is-upcoming')}`,
					title: `${gateMeta.title}（点击修改）`,
				}, isDone ? gateMeta.done : gateMeta.active);
				humanBadgeEl.addEventListener('mousedown', (e) => e.stopPropagation());
				humanBadgeEl.addEventListener('click', (e) => {
					e.stopPropagation();
					_selectedId = node.id;
					let rect = humanBadgeEl.getBoundingClientRect();
					openPopover('spec', node.id, rect.left, rect.bottom + 6);
				});
			}
		}

		let titleEl;
		if (isEditing) {
			let placeholderText = kind === 'deliverable'
				? '输入预期输出产物…'
				: (kind === 'criterion' ? '输入完成标准 / 验收条件…' : (isRoot ? '输入计划内容…' : '输入子计划…'));
			let inputEl = h('textarea', {
				className: 'zmp-node-title-input',
				rows: '1',
				placeholder: placeholderText,
				spellcheck: 'false',
			});
			inputEl.value = node.title || '';

			let isNewDraft = _editingIsNewDraft;
			_editingIsNewDraft = false;
			_activeEditor = {
				nodeId: node.id,
				inputEl,
				originalTitle: node.title,
				isNewDraft,
				committed: false,
				undoRecorded: false,
			};
			const syncLiveTitle = () => {
				syncTextareaSize(inputEl, isRoot);
				let live = (inputEl.value || '').trim();
				if (live && live !== node.title) {
					if (_activeEditor && !_activeEditor.undoRecorded) {
						_activeEditor.undoRecorded = true;
						ZoteroMindPlan.recordUndoSnapshot();
					}
					ZoteroMindPlan.updateNodeSync(node.id, { title: live }, { silent: true });
				}
				renderEdges();
			};
			inputEl.addEventListener('mousedown', (e) => e.stopPropagation());
			inputEl.addEventListener('input', syncLiveTitle);
			inputEl.addEventListener('compositionupdate', () => {
				syncTextareaSize(inputEl, isRoot);
				renderEdges();
			});
			inputEl.addEventListener('compositionend', syncLiveTitle);
			inputEl.addEventListener('keyup', () => syncTextareaSize(inputEl, isRoot));
			inputEl.addEventListener('keydown', (e) => {
				let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;
				// Let Cmd+W bubble up to close the Plan board cleanly
				if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyW') return;
				// Stop propagation for all text editing keys (ArrowLeft/Right/Up/Down, Backspace, Cmd+A/Z/C/V/X)
				// so Zotero window/tree listeners never hijack caret movement!
				e.stopPropagation();
				if (e.isComposing) return;
				if (e.key === 'Enter' && !e.shiftKey) {
					e.preventDefault();
					flushActiveEditor({ rerender: true });
				}
				else if (e.key === 'Escape') {
					e.preventDefault();
					flushActiveEditor({ cancel: true, rerender: true });
				}
				else if (e.key === 'Tab') {
					e.preventDefault();
					flushActiveEditor({ rerender: false });
					void fissionChild(node.id);
				}
			});
			inputEl.addEventListener('blur', () => {
				flushActiveEditor({ rerender: true });
			});
			titleEl = inputEl;
		}
		else {
			titleEl = h('div', { className: `zmp-node-title${!node.title ? ' is-placeholder' : ''}` }, node.title || '未命名计划');
			titleEl.addEventListener('dblclick', (e) => {
				e.stopPropagation();
				flushActiveEditor({ rerender: false });
				closePopover();
				_selectedId = node.id;
				_editingId = node.id;
				_editingSelectAll = false;
				_editingIsNewDraft = false;
				renderCanvas();
			});
		}

		let metaEls = [];
		if (subProg.total > 0) {
			let allSubDone = subProg.done === subProg.total;
			metaEls.push(h('span', {
				className: `zmp-sub-prog${allSubDone ? ' is-complete' : ''}`,
				title: `子计划完成进度 ${subProg.done}/${subProg.total}`,
			}, `${subProg.done}/${subProg.total}`));
		}
		if (childCount > 0) {
			let colBtn = h('button', {
				type: 'button',
				className: `zmp-collapse-btn${node.collapsed ? ' is-collapsed' : ''}`,
				title: node.collapsed ? `展开 ${childCount} 个子计划` : '收起子计划',
			}, node.collapsed ? `+${childCount}` : svgIcon([['path', { d: 'M4.5 6.5L8 10l3.5-3.5' }]], '0 0 16 16', '1.8'));
			colBtn.addEventListener('mousedown', (e) => e.stopPropagation());
			colBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				void ZoteroMindPlan.updateNode(node.id, { collapsed: !node.collapsed });
			});
			metaEls.push(colBtn);
		}

		// Live active-now bottom hairline progress bar (clipped neatly inside capsule)
		let liveBar = null;
		if (ev.isActiveNow && typeof ev.progress === 'number') {
			liveBar = h('div', { className: 'zmp-card-progress', 'aria-hidden': 'true' },
				h('div', { className: 'zmp-card-progress-fill', style: { width: `${Math.max(4, Math.round(ev.progress * 100))}%` } })
			);
		}

		// Whisper-quiet right-edge fission '+' handle
		let fissionBtn = h('button', {
			type: 'button',
			className: 'zmp-fission-btn',
			title: '裂变子计划 (Tab)',
		}, svgIcon([['path', { d: 'M8 3.8v8.4M3.8 8h8.4' }]], '0 0 16 16', '1.9'));
		fissionBtn.addEventListener('mousedown', (e) => e.stopPropagation());
		fissionBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			void fissionChild(node.id);
		});

		let orcaRun = window.ZoteroMindHerdr?.getLatestRunFor?.({ planId: node.id }) || node.orcaRun || null;
		let orcaState = orcaRun?.state || 'idle';
		if (orcaState === 'done' && orcaRun?.updatedAt && (Date.now() - Date.parse(orcaRun.updatedAt)) > 24 * 60 * 60 * 1000) {
			orcaState = 'idle';
		}

		let cardEl = h('div', {
			className: `zmp-node-card is-${state} is-kind-${kind}${isRoot ? ' is-root' : ''}${ex.isWaitingHuman ? ' is-waiting-human' : ''}${ex.humanGate ? ` has-human-${ex.humanGate}` : ''}${ex.isBlocked ? ' is-blocked' : ''}${isSelected ? ' is-selected' : ''}${isEditing ? ' is-editing' : ''}`,
			style: orcaState === 'working' || orcaState === 'dispatching'
				? { borderLeft: '3.5px solid #D97757' }
				: (orcaState === 'waiting_input'
					? { borderLeft: '3.5px dashed #D97757' }
					: (orcaState === 'done'
						? { borderLeft: '3.5px solid #5E8A6A' }
						: (orcaState === 'error' ? { borderLeft: '3.5px solid #B85233' } : undefined))),
		},
			ev.isActiveNow ? h('div', { className: 'zmp-live-halo', 'aria-hidden': 'true' }) : null,
			h('div', { className: 'zmp-node-row' },
				checkBtn,
				kindBadgeEl,
				humanBadgeEl,
				titleEl,
				metaEls.length ? h('div', { className: 'zmp-node-meta' }, metaEls) : null,
			),
			liveBar,
			fissionBtn,
		);

		cardEl.addEventListener('mousedown', (e) => onNodeMouseDown(e, node));
		cardEl.addEventListener('contextmenu', (e) => {
			e.preventDefault();
			e.stopPropagation();
			_selectedId = node.id;
			openPopover('menu', node.id, e.clientX, e.clientY);
		});

		// 2. Under-Node Compact Satellite Micro-Cards Shelf (Time / Date / Docs)
		let shelfItems = [];

		// 2a. Time/Date micro-card (always shown when schedule exists)
		if (ev.hasSchedule) {
			let labelParts = [ev.rangeLabel];
			if (ev.isActiveNow && ev.badgeText) labelParts.push(ev.badgeText.replace(/^进行中\s*·\s*/, ''));
			else if (ev.isOverdue && ev.badgeText) labelParts.push(ev.badgeText);

			let timeChip = h('button', {
				type: 'button',
				className: `zmp-micro zmp-micro-time is-${state}`,
				title: '点击调整日期与时间段',
			},
				ev.isActiveNow
					? h('span', { className: 'zmp-live-dot' })
					: svgIcon([
						['circle', { cx: '8', cy: '8', r: '5.5' }],
						['path', { d: 'M8 5v3.2l2.1 1.3' }],
					], '0 0 16 16', '1.5'),
				h('span', { className: 'zmp-micro-text' }, labelParts.join(' · ')),
			);
			timeChip.addEventListener('mousedown', (e) => e.stopPropagation());
			timeChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = timeChip.getBoundingClientRect();
				openPopover('time', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(timeChip);
		}

		// 2a1. Parallel Worktree / Group / Dependency Readiness micro-chips
		if (node.worktree) {
			let wtChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-wt',
				title: `Worktree：${node.worktree}（点击编辑并行与依赖属性）`,
			},
				h('span', { className: 'zmp-micro-wt-icon' }, '⎇'),
				h('span', { className: 'zmp-micro-spec-text' }, node.worktree),
			);
			wtChip.addEventListener('mousedown', (e) => e.stopPropagation());
			wtChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = wtChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(wtChip);
		}
		if (node.parallelGroup) {
			let grpChip = h('button', {
				type: 'button',
				className: `zmp-micro zmp-micro-parallel${ex.isReady ? ' is-ready' : ''}`,
				title: `并行组：${node.parallelGroup}（同组且无未完成前置的节点可并行推进）`,
			},
				h('span', { className: 'zmp-micro-par-icon' }, '∥'),
				h('span', { className: 'zmp-micro-spec-text' }, node.parallelGroup),
			);
			grpChip.addEventListener('mousedown', (e) => e.stopPropagation());
			grpChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = grpChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(grpChip);
		}
		if (ex.dependsOn.length > 0) {
			let depText = ex.isBlocked
				? `⏳ 等前置 ${ex.blockedBy.length}`
				: (isDone ? `✓ 前置 ${ex.dependsOn.length}` : '⚡ 前置就绪');
			let depTitle = ex.isBlocked
				? `等待前置完成：${ex.blockedBy.map(d => d.title).join('、')}（点击编辑）`
				: `前置已满足：${ex.dependsOn.map(d => d.title).join('、')}（点击编辑）`;
			let depChip = h('button', {
				type: 'button',
				className: `zmp-micro zmp-micro-dep ${ex.isBlocked ? 'is-blocked' : (isDone ? 'is-done' : 'is-ready')}`,
				title: depTitle,
			}, h('span', null, depText));
			depChip.addEventListener('mousedown', (e) => e.stopPropagation());
			depChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = depChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(depChip);
		}
		if (ex.unblocks.length > 0 && !isDone) {
			let unbChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-unblocks',
				title: `完成后将解锁后续：${ex.unblocks.map(u => u.title).join('、')}`,
			}, h('span', null, `→ 解锁 ${ex.unblocks.length}`));
			unbChip.addEventListener('mousedown', (e) => e.stopPropagation());
			unbChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = unbChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(unbChip);
		}

		// 2a2. Inline Deliverable & Completion Criteria micro-cards (always visible when set!)
		if (node.deliverable) {
			let delivChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-deliverable',
				title: `预期输出产物：${node.deliverable}（点击编辑）`,
			},
				h('span', { className: 'zmp-micro-tag is-deliverable' }, '◆ 产物'),
				h('span', { className: 'zmp-micro-spec-text' }, node.deliverable),
			);
			delivChip.addEventListener('mousedown', (e) => e.stopPropagation());
			delivChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = delivChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(delivChip);
		}
		if (node.criteria) {
			let critChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-criterion',
				title: `完成标准：${node.criteria}（点击编辑）`,
			},
				h('span', { className: 'zmp-micro-tag is-criterion' }, '◎ 标准'),
				h('span', { className: 'zmp-micro-spec-text' }, node.criteria),
			);
			critChip.addEventListener('mousedown', (e) => e.stopPropagation());
			critChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = critChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(critChip);
		}

		// 2a-card. Linked Native Interactive Card micro-pill
		if (node.card?.id) {
			let cardMeta = ZoteroMindPlan.getCardKindMeta
				? ZoteroMindPlan.getCardKindMeta(node.card.kind)
				: { icon: '🧭', label: '交互卡片', kind: 'decision' };
			let cStatusMap = {
				pending: '待处理',
				running: '运行中',
				submitted: '已提交',
				approved: '已确认',
				done: '已完成',
				skipped: '已跳过',
				deferred: '已暂缓',
			};
			let cStatus = node.card.status || 'pending';
			let cStatusLabel = cStatusMap[cStatus] || cStatus;
			let cardChip = h('button', {
				type: 'button',
				className: `zmp-micro zmp-micro-card is-kind-${cardMeta.kind} is-status-${cStatus}`,
				title: `打开${cardMeta.label}：${node.card.title || node.title}（${cStatusLabel}）`,
			},
				h('span', { className: 'zmp-micro-card-label' }, `${cardMeta.icon} ${cardMeta.label}`),
				h('span', { className: 'zmp-micro-card-status' }, cStatusLabel),
			);
			cardChip.addEventListener('mousedown', (e) => e.stopPropagation());
			cardChip.addEventListener('click', (e) => {
				e.stopPropagation();
				void window.ZoteroMindCardView?.openCard?.(node.card.id);
			});
			shelfItems.push(cardChip);
		}

		// 2b. Linked Document micro-cards (always shown so user sees global plan + docs at a glance!)
		if (node.docs?.length) {
			for (let doc of node.docs) {
				let rmBtn = h('span', {
					className: 'zmp-micro-doc-rm',
					title: '取消关联',
					role: 'button',
				}, '×');
				rmBtn.addEventListener('mousedown', (e) => e.stopPropagation());
				rmBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					void ZoteroMindPlan.detachDoc(node.id, doc.key);
				});

				let docCard = h('button', {
					type: 'button',
					className: 'zmp-micro zmp-micro-doc',
					title: `点击快速打开：${doc.title}`,
				},
					h('span', { className: `zmp-micro-fmt is-${(doc.format || 'doc').toLowerCase()}` }, doc.format || 'DOC'),
					h('span', { className: 'zmp-micro-doc-title' }, doc.title),
					h('span', { className: 'zmp-micro-jump' }, '↗'),
					rmBtn,
				);
				docCard.addEventListener('mousedown', (e) => e.stopPropagation());
				docCard.addEventListener('click', (e) => {
					e.stopPropagation();
					void jumpToDoc(doc.key);
				});
				shelfItems.push(docCard);
			}
		}

		// 2c. Ghost micro-triggers (only revealed cleanly on hover or selection — zero idle clutter!)
		if (!ev.hasSchedule) {
			let addTimeChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-ghost',
				title: '设置日期与时间段',
			},
				svgIcon([
					['circle', { cx: '8', cy: '8', r: '5.5' }],
					['path', { d: 'M8 5v3.2l2.1 1.3' }],
				], '0 0 16 16', '1.5'),
				h('span', null, '时间'),
			);
			addTimeChip.addEventListener('mousedown', (e) => e.stopPropagation());
			addTimeChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = addTimeChip.getBoundingClientRect();
				openPopover('time', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(addTimeChip);
		}

		let addDocChip = h('button', {
			type: 'button',
			className: 'zmp-micro zmp-micro-ghost',
			title: '关联 Zotero 文档或笔记',
		},
			svgIcon([
				['path', { d: 'M5.5 2.5h4.5l3 3v8a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z' }],
				['path', { d: 'M9.8 2.5v3h3' }],
			], '0 0 16 16', '1.45'),
			h('span', null, '文档'),
		);
		addDocChip.addEventListener('mousedown', (e) => e.stopPropagation());
		addDocChip.addEventListener('click', (e) => {
			e.stopPropagation();
			_selectedId = node.id;
			let rect = addDocChip.getBoundingClientRect();
			openPopover('docs', node.id, rect.left, rect.bottom + 6);
		});
		shelfItems.push(addDocChip);

		if (!node.deliverable || !node.criteria || !node.worktree || !node.parallelGroup) {
			let addSpecChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-ghost',
				title: '设置并行组、Worktree、前置依赖、产物与完成标准',
			},
				h('span', null, '依赖/属性'),
			);
			addSpecChip.addEventListener('mousedown', (e) => e.stopPropagation());
			addSpecChip.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				let rect = addSpecChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(addSpecChip);
		}

		// 2c. Herdr Target Binding & Live Run / Quick-Trigger Chip
		if (node.orcaTarget?.env || node.orcaTarget?.repoName) {
			let bindChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-bind',
				title: `此节点及全部子孙节点继承 Herdr 目标：${node.orcaTarget.env || '1002'} / ${node.orcaTarget.repoName || node.orcaTarget.worktreePath || ''}${node.orcaTarget.model ? ` · ${node.orcaTarget.model}` : ''}`,
			}, `⚓ ${node.orcaTarget.env || '1002'}/${node.orcaTarget.repoName || '目录'}`);
			bindChip.addEventListener('mousedown', (e) => e.stopPropagation());
			bindChip.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = bindChip.getBoundingClientRect();
				void window.ZoteroMindHerdr?.openTriggerPopover({
					planId: node.id,
					docKey: node.docs?.[0]?.key || '',
					preset: node.humanGate ? 'pdf-revise' : 'plan-execute',
					anchorX: rect.left + 120,
					anchorY: rect.bottom + 8,
				});
			});
			shelfItems.push(bindChip);
		}

		if (node.docCollection) {
			let colChip = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-col',
				title: `此节点及子孙节点默认 PDF 归档目录：${node.docCollection}（点击修改）`,
			}, `📂 ${node.docCollection}`);
			colChip.addEventListener('mousedown', (e) => e.stopPropagation());
			colChip.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = colChip.getBoundingClientRect();
				openPopover('spec', node.id, rect.left, rect.bottom + 6);
			});
			shelfItems.push(colChip);
		}

		if (orcaState !== 'idle' && orcaRun?.runId) {
			let isActiveOrca = orcaState === 'working' || orcaState === 'dispatching';
			let isWaitingOrca = orcaState === 'waiting_input';
			let isDoneOrca = orcaState === 'done';
			let dotCls = isActiveOrca ? (orcaState === 'dispatching' ? 'zmo-dot-dispatching' : 'zmo-dot-working')
				: (isWaitingOrca ? 'zmo-dot-waiting' : '');
			let labelTxt = orcaState === 'dispatching' ? '派发中'
				: (orcaState === 'working' ? `${orcaRun.env || '1002'} 运行中`
					: (isWaitingOrca ? 'Agent 待回复'
						: (isDoneOrca ? '✓ 已回写' : '异常重试')));
			let orcaStatusChip = h('button', {
				type: 'button',
				className: `zmp-micro zmp-micro-herdr-status ${isDoneOrca ? 'is-done' : 'is-active'}`,
				title: orcaRun.lastMessage
					? `点击查看详情或追问 · 最新输出：${orcaRun.lastMessage.slice(0, 120)}`
					: '点击查看 Herdr 会话进度或追加指令',
			},
				dotCls ? h('span', {
					className: `zmp-micro-herdr-dot ${dotCls}`,
				}) : null,
				h('span', null, labelTxt)
			);
			orcaStatusChip.addEventListener('mousedown', (e) => e.stopPropagation());
			orcaStatusChip.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = orcaStatusChip.getBoundingClientRect();
				void window.ZoteroMindHerdr?.openRunInspector(orcaRun.runId, {
					anchorX: rect.left + 120,
					anchorY: rect.bottom + 8,
				});
			});
			shelfItems.push(orcaStatusChip);
		}
		else if (!isDone) {
			let runBtn = h('button', {
				type: 'button',
				className: 'zmp-micro zmp-micro-ghost zmp-micro-herdr-run',
				title: node.humanGate
					? '调用 Herdr 按批注修订挂载的 PDF（Shift+点击静默直发）'
					: '调用 Herdr 新开独立 Tab 执行此卡片（Shift+点击静默直发）',
			}, node.humanGate ? '▶ 修订' : '▶ Herdr');
			runBtn.addEventListener('mousedown', (e) => e.stopPropagation());
			runBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = runBtn.getBoundingClientRect();
				void window.ZoteroMindHerdr?.openTriggerPopover({
					planId: node.id,
					docKey: node.docs?.[0]?.key || '',
					preset: node.humanGate ? 'pdf-revise' : 'plan-execute',
					anchorX: rect.left + 120,
					anchorY: rect.bottom + 8,
					instant: !!e.shiftKey,
				});
			});
			shelfItems.push(runBtn);
		}

		let moreChip = h('button', {
			type: 'button',
			className: 'zmp-micro zmp-micro-ghost zmp-micro-more',
			title: '状态与更多操作',
		}, '···');
		moreChip.addEventListener('mousedown', (e) => e.stopPropagation());
		moreChip.addEventListener('click', (e) => {
			e.stopPropagation();
			_selectedId = node.id;
			let rect = moreChip.getBoundingClientRect();
			openPopover('menu', node.id, rect.left, rect.bottom + 6);
		});
		shelfItems.push(moreChip);

		let shelfEl = h('div', {
			className: `zmp-node-shelf${(ev.hasSchedule || node.card?.id || node.docs?.length || node.deliverable || node.criteria || node.worktree || node.parallelGroup || node.orcaTarget || node.docCollection || (orcaState !== 'idle') || ex.dependsOn.length || (ex.unblocks.length && !isDone)) ? ' has-pinned' : ''}`,
		}, shelfItems);

		let wrapCls = [
			'zmp-node-wrap',
			isSelected ? 'is-selected' : '',
			isDimmed ? 'is-dimmed' : '',
			_popover?.nodeId === node.id ? 'has-popover' : '',
		].filter(Boolean).join(' ');

		let wrapEl = h('div', {
			className: wrapCls,
			dataset: { nodeId: node.id, state },
			style: {
				left: `${node.x}px`,
				top: `${node.y}px`,
			},
		}, cardEl, shelfEl);

		return { wrapEl, cardEl };
	}

	function renderEdges(visibleNodes = null, evalMap = null) {
		if (!_edgesSvgEl || !_store) return;
		let nodes = visibleNodes || getVisibleNodes();
		let nodeMap = new Map(nodes.map(n => [n.id, n]));
		let now = Date.now();
		let frag = document.createDocumentFragment();

		const buildCurvePath = (parent, child) => {
			let pCard = _nodeCardMap.get(parent.id);
			let cCard = _nodeCardMap.get(child.id);
			let pw = pCard?.offsetWidth || DEFAULT_CARD_W;
			let ph = pCard?.offsetHeight || DEFAULT_CARD_H;
			let cw = cCard?.offsetWidth || DEFAULT_CARD_W;
			let ch = cCard?.offsetHeight || DEFAULT_CARD_H;

			let childIsLeft = (child.x + cw / 2) < (parent.x + pw / 2);
			let x1 = childIsLeft ? parent.x : (parent.x + pw);
			let y1 = parent.y + ph / 2;
			let x2 = childIsLeft ? (child.x + cw) : child.x;
			let y2 = child.y + ch / 2;

			let dx = Math.abs(x2 - x1);
			let bend = Math.max(42, Math.min(150, dx * 0.46));
			let cx1 = childIsLeft ? (x1 - bend) : (x1 + bend);
			let cx2 = childIsLeft ? (x2 + bend) : (x2 - bend);

			return { d: `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`, x2, y2 };
		};

		let detachingChildId = (_dragState?.moved && _dragState?.dropTargetId) ? _dragState.id : null;

		for (let child of nodes) {
			if (!child.parentId) continue;
			let parent = nodeMap.get(child.parentId);
			if (!parent) continue;

			let { d, x2, y2 } = buildCurvePath(parent, child);
			let ev = evalMap?.get(child.id) || ZoteroMindPlan.evaluateNodeTime(child, now);
			let isRelatedSel = _selectedId && (child.id === _selectedId || parent.id === _selectedId);
			let isDetaching = child.id === detachingChildId;
			let childKind = child.kind || 'plan';
			let edgeCls = `zmp-edge is-${ev.effectiveState} is-kind-${childKind}${isRelatedSel ? ' is-highlighted' : ''}${isDetaching ? ' is-detaching' : ''}`;

			frag.appendChild(svgNode('path', { class: edgeCls, d }));
			if (ev.isActiveNow && !isDetaching) {
				frag.appendChild(svgNode('path', { class: 'zmp-edge-flow', d }));
			}
			frag.appendChild(svgNode('circle', { class: `zmp-edge-dot is-${ev.effectiveState} is-kind-${childKind}${isDetaching ? ' is-detaching' : ''}`, cx: x2, cy: y2, r: 2.8 }));
		}

		// Static arrowhead markers for DAG prerequisite edges (zero animation)
		let defs = svgNode('defs');
		for (let [mId, color] of [
			['zmp-dep-arrow-blocked', '#c45746'],
			['zmp-dep-arrow-done', '#4b8b69'],
		]) {
			let marker = svgNode('marker', {
				id: mId,
				viewBox: '0 0 10 10',
				refX: '8.5',
				refY: '5',
				markerWidth: '6.5',
				markerHeight: '6.5',
				orient: 'auto-start-reverse',
			});
			marker.appendChild(svgNode('path', {
				d: 'M 1.5 1.8 L 8.8 5 L 1.5 8.2 z',
				fill: color,
			}));
			defs.appendChild(marker);
		}
		frag.appendChild(defs);

		const buildDepPath = (src, dst) => {
			let sCard = _nodeCardMap.get(src.id);
			let dCard = _nodeCardMap.get(dst.id);
			let sw = sCard?.offsetWidth || DEFAULT_CARD_W;
			let sh = sCard?.offsetHeight || DEFAULT_CARD_H;
			let dw = dCard?.offsetWidth || DEFAULT_CARD_W;
			let dh = dCard?.offsetHeight || DEFAULT_CARD_H;

			let scx = src.x + sw / 2;
			let scy = src.y + sh / 2;
			let dcx = dst.x + dw / 2;
			let dcy = dst.y + dh / 2;
			let dx = dcx - scx;
			let dy = dcy - scy;

			if (Math.abs(dx) >= Math.abs(dy) * 0.75) {
				let rightToLeft = dx < 0;
				let x1 = rightToLeft ? src.x : (src.x + sw);
				let y1 = scy + 7;
				let x2 = rightToLeft ? (dst.x + dw + 3) : (dst.x - 3);
				let y2 = dcy + 7;
				let bend = Math.max(44, Math.min(160, Math.abs(x2 - x1) * 0.45));
				let cx1 = rightToLeft ? (x1 - bend) : (x1 + bend);
				let cx2 = rightToLeft ? (x2 + bend) : (x2 - bend);
				let bow = Math.abs(y2 - y1) < 18 ? 22 : 0;
				return `M ${x1} ${y1} C ${cx1} ${y1 + bow}, ${cx2} ${y2 + bow}, ${x2} ${y2}`;
			}
			else {
				let bottomToTop = dy < 0;
				let x1 = scx;
				let y1 = bottomToTop ? src.y : (src.y + sh);
				let x2 = dcx;
				let y2 = bottomToTop ? (dst.y + dh + 3) : (dst.y - 3);
				let bend = Math.max(36, Math.min(120, Math.abs(y2 - y1) * 0.45));
				let cy1 = bottomToTop ? (y1 - bend) : (y1 + bend);
				let cy2 = bottomToTop ? (y2 + bend) : (y2 - bend);
				let bowX = Math.abs(x2 - x1) < 24 ? 26 : 0;
				return `M ${x1} ${y1} C ${x1 + bowX} ${cy1}, ${x2 + bowX} ${cy2}, ${x2} ${y2}`;
			}
		};

		// DAG Prerequisite -> Downstream dashed arrows
		for (let target of nodes) {
			if (!Array.isArray(target.dependsOn) || !target.dependsOn.length) continue;
			for (let depId of target.dependsOn) {
				let src = nodeMap.get(depId);
				if (!src) continue;
				let d = buildDepPath(src, target);
				let isSatisfied = src.status === 'done';
				let isRelated = _selectedId && (_selectedId === target.id || _selectedId === src.id);
				let cls = `zmp-dep-edge ${isSatisfied ? 'is-done' : 'is-blocked'}${isRelated ? ' is-highlighted' : ''}`;
				frag.appendChild(svgNode('path', {
					class: cls,
					d,
					'marker-end': `url(#${isSatisfied ? 'zmp-dep-arrow-done' : 'zmp-dep-arrow-blocked'})`,
				}));
			}
		}

		// Live magnetic preview connector when dragging onto a new parent node
		if (_dragState?.moved && _dragState?.dropTargetId) {
			let newParent = nodeMap.get(_dragState.dropTargetId);
			let dragged = nodeMap.get(_dragState.id);
			if (newParent && dragged) {
				let { d, x2, y2 } = buildCurvePath(newParent, dragged);
				frag.appendChild(svgNode('path', { class: 'zmp-edge-preview', d }));
				frag.appendChild(svgNode('circle', { class: 'zmp-edge-preview-dot', cx: x2, cy: y2, r: 3.4 }));
			}
		}

		_edgesSvgEl.replaceChildren(frag);
	}

	// ---- Compact Anchored Floating Popovers (Zero Sidebars!) ----

	function openPopover(type, nodeId, clientX, clientY) {
		flushActiveEditor({ rerender: false });
		let node = _store?.nodes?.find(n => n.id === nodeId);
		if (!node) return;
		_popover = {
			type,
			nodeId,
			anchorX: clientX,
			anchorY: clientY,
			showEndDate: !!(node.schedule?.endDate && node.schedule.endDate !== node.schedule.date),
		};
		renderCanvas();
		renderPopover();
	}

	function closePopover() {
		if (!_popover) return;
		_popover = null;
		if (_popoverLayerEl) _popoverLayerEl.textContent = '';
		for (let el of _nodeWrapMap.values()) el.classList.remove('has-popover');
	}

	function positionPopoverEl(popEl, anchorX, anchorY) {
		let st = getStageSize();
		let popW = popEl.offsetWidth || 270;
		let popH = popEl.offsetHeight || 220;
		let relX = anchorX - st.left;
		let relY = anchorY - st.top;
		let left = Math.max(12, Math.min(st.w - popW - 12, relX));
		let top = relY + popH > st.h - 14
			? Math.max(12, relY - popH - 36)
			: Math.max(12, relY);
		popEl.style.left = `${Math.round(left)}px`;
		popEl.style.top = `${Math.round(top)}px`;
	}

	function showToast(msg, durationMs = 3200) {
		if (!_toastEl || !msg) return;
		if (_toastTimer) {
			clearTimeout(_toastTimer);
			_toastTimer = null;
		}
		_toastEl.textContent = String(msg);
		_toastEl.hidden = false;
		_toastEl.classList.add('is-visible');
		_toastTimer = setTimeout(() => {
			_toastTimer = null;
			if (_toastEl) {
				_toastEl.classList.remove('is-visible');
				_toastEl.hidden = true;
			}
		}, durationMs);
	}

	function openReadingPopover(clientX, clientY) {
		flushActiveEditor({ rerender: false });
		_popover = {
			type: 'reading',
			nodeId: null,
			anchorX: clientX,
			anchorY: clientY,
		};
		renderPopover();
	}

	function openArchivePopover(clientX, clientY) {
		flushActiveEditor({ rerender: false });
		_popover = {
			type: 'archive',
			nodeId: null,
			anchorX: clientX,
			anchorY: clientY,
		};
		_archiveUiState.loading = true;
		renderPopover();
		void loadArchiveIndexIntoPopover();
	}

	async function loadArchiveIndexIntoPopover({ rebuild = false } = {}) {
		_archiveUiState.loading = true;
		try {
			let idx = await ZoteroMindPlan.getArchiveIndex({ rebuild });
			_archiveUiState.index = idx;
			_archiveUiState.dayCache.clear();
		}
		catch (e) {
			Zotero.logError(e);
		}
		finally {
			_archiveUiState.loading = false;
		}
		if (_popover?.type === 'archive') renderPopover();
	}

	function renderPopover() {
		if (!_popoverLayerEl) return;
		if (!_popover || !_store) {
			_popoverLayerEl.textContent = '';
			return;
		}
		if (_popover.type === 'reading') {
			let popEl = buildReadingPopover();
			popEl.addEventListener('mousedown', (e) => e.stopPropagation());
			_popoverLayerEl.replaceChildren(popEl);
			positionPopoverEl(popEl, _popover.anchorX, _popover.anchorY);
			return;
		}
		if (_popover.type === 'archive') {
			let popEl = buildArchivePopover();
			popEl.addEventListener('mousedown', (e) => e.stopPropagation());
			_popoverLayerEl.replaceChildren(popEl);
			positionPopoverEl(popEl, _popover.anchorX, _popover.anchorY);
			return;
		}
		let node = _store.nodes.find(n => n.id === _popover.nodeId);
		if (!node) {
			closePopover();
			return;
		}

		let popEl;
		if (_popover.type === 'time') popEl = buildTimePopover(node);
		else if (_popover.type === 'docs') popEl = buildDocsPopover(node);
		else if (_popover.type === 'spec') popEl = buildSpecPopover(node);
		else popEl = buildMenuPopover(node);

		popEl.addEventListener('mousedown', (e) => e.stopPropagation());
		_popoverLayerEl.replaceChildren(popEl);
		positionPopoverEl(popEl, _popover.anchorX, _popover.anchorY);
	}

	function buildArchivePopover() {
		let settings = _store?.settings || { autoArchiveEnabled: true, autoArchiveDays: 3 };
		let daysThreshold = settings.autoArchiveDays || 3;
		let eligible = ZoteroMindPlan.countArchiveEligible(daysThreshold);
		let idx = _archiveUiState.index;
		let allDays = Array.isArray(idx?.days) ? idx.days : [];
		let years = [...new Set(allDays.map(d => d.year))].sort((a, b) => b.localeCompare(a));
		if (_archiveUiState.selectedYear !== 'all' && !years.includes(_archiveUiState.selectedYear)) {
			_archiveUiState.selectedYear = 'all';
		}

		let openDirBtn = h('button', {
			type: 'button',
			className: 'zmp-pop-clear',
			title: '在访达中打开 archive 目录',
		}, '打开目录');
		openDirBtn.addEventListener('click', () => {
			void ZoteroMindPlan.revealArchiveDir();
		});

		let autoToggleBtn = h('button', {
			type: 'button',
			className: `zmp-switch${settings.autoArchiveEnabled ? ' is-on' : ''}`,
			'aria-pressed': settings.autoArchiveEnabled ? 'true' : 'false',
			title: `自动归档过期超过 ${daysThreshold} 天的计划`,
		}, h('span', { className: 'zmp-switch-thumb' }));
		autoToggleBtn.addEventListener('click', async () => {
			let res = await ZoteroMindPlan.updateSettings({ autoArchiveEnabled: !settings.autoArchiveEnabled });
			_store = await ZoteroMindPlan.getState();
			if (res?.autoResult?.count > 0) {
				showToast(`已自动归档 ${res.autoResult.count} 条过期超 ${daysThreshold} 天的计划`);
				await loadArchiveIndexIntoPopover();
			}
			else if (_popover?.type === 'archive') {
				renderPopover();
			}
		});

		let sweepExpiredBtn = h('button', {
			type: 'button',
			className: `zmp-pop-archive-act${eligible.expiredCount > 0 ? ' is-highlight' : ''}`,
			disabled: eligible.expiredCount === 0,
		}, `归档过期 ≥${daysThreshold}天 (${eligible.expiredCount})`);
		sweepExpiredBtn.addEventListener('click', async () => {
			let res = await ZoteroMindPlan.archiveExpired({ days: daysThreshold, reason: 'manual-expired' });
			if (res?.count > 0) {
				showToast(`已归档 ${res.count} 条过期计划 → archive/${res.files[0]}${res.files.length > 1 ? ` 等 ${res.files.length} 个文件` : ''}`);
				await loadArchiveIndexIntoPopover();
			}
		});

		let sweepDoneBtn = h('button', {
			type: 'button',
			className: 'zmp-pop-archive-act',
			disabled: eligible.doneCount === 0,
		}, `归档已完成 (${eligible.doneCount})`);
		sweepDoneBtn.addEventListener('click', async () => {
			let res = await ZoteroMindPlan.archiveCompleted();
			if (res?.count > 0) {
				showToast(`已归档 ${res.count} 条已完成计划 → archive/${res.files[0]}${res.files.length > 1 ? ` 等 ${res.files.length} 个文件` : ''}`);
				await loadArchiveIndexIntoPopover();
			}
		});

		let yearTabsEl = null;
		if (years.length > 1) {
			yearTabsEl = h('div', { className: 'zmp-archive-years' },
				h('button', {
					type: 'button',
					className: `zmp-archive-year-pill${_archiveUiState.selectedYear === 'all' ? ' is-active' : ''}`,
				}, '全部年份'),
				...years.map(y => h('button', {
					type: 'button',
					className: `zmp-archive-year-pill${_archiveUiState.selectedYear === y ? ' is-active' : ''}`,
					dataset: { year: y },
				}, `${y} 年`)),
			);
			yearTabsEl.addEventListener('click', (e) => {
				let btn = e.target.closest('.zmp-archive-year-pill');
				if (!btn) return;
				_archiveUiState.selectedYear = btn.dataset.year || 'all';
				renderPopover();
			});
		}

		let filteredDays = _archiveUiState.selectedYear === 'all'
			? allDays
			: allDays.filter(d => d.year === _archiveUiState.selectedYear);

		let listEl = h('div', { className: 'zmp-archive-list' });
		if (_archiveUiState.loading && !idx) {
			listEl.appendChild(h('div', { className: 'zmp-pop-empty' }, '加载归档记录…'));
		}
		else if (!filteredDays.length) {
			listEl.appendChild(h('div', { className: 'zmp-pop-empty' },
				`暂无归档记录。过期超 ${daysThreshold} 天或手动归档的计划将按 年/月/日 独立保存，不占用当前画布。`
			));
		}
		else {
			// Group by YYYY-MM
			let monthGroups = new Map();
			for (let d of filteredDays) {
				let ym = `${d.year}-${d.month}`;
				if (!monthGroups.has(ym)) monthGroups.set(ym, { year: d.year, month: d.month, total: 0, days: [] });
				let g = monthGroups.get(ym);
				g.total += d.count;
				g.days.push(d);
			}
			for (let g of monthGroups.values()) {
				listEl.appendChild(h('div', { className: 'zmp-archive-month-hdr' },
					h('span', null, `${g.year} 年 ${parseInt(g.month, 10)} 月`),
					h('span', { className: 'zmp-archive-month-meta' }, `${g.days.length} 天 · ${g.total} 条`),
				));
				for (let d of g.days) {
					let isExpanded = _archiveUiState.expandedDates.has(d.date);
					let dayRow = h('button', {
						type: 'button',
						className: `zmp-archive-day-row${isExpanded ? ' is-expanded' : ''}`,
					},
						h('span', { className: 'zmp-archive-day-caret' }, isExpanded ? '▾' : '▸'),
						h('span', { className: 'zmp-archive-day-date' }, d.date),
						h('span', { className: 'zmp-archive-day-counts' },
							`${d.count} 条`,
							d.doneCount > 0 ? ` · 完成 ${d.doneCount}` : '',
						),
					);
					dayRow.addEventListener('click', async () => {
						if (_archiveUiState.expandedDates.has(d.date)) {
							_archiveUiState.expandedDates.delete(d.date);
							renderPopover();
							return;
						}
						_archiveUiState.expandedDates.add(d.date);
						if (!_archiveUiState.dayCache.has(d.date)) {
							let dayData = await ZoteroMindPlan.getArchiveDay(d.date);
							_archiveUiState.dayCache.set(d.date, dayData?.nodes || []);
						}
						if (_popover?.type === 'archive') renderPopover();
					});
					listEl.appendChild(dayRow);

					if (isExpanded) {
						let items = _archiveUiState.dayCache.get(d.date);
						let box = h('div', { className: 'zmp-archive-day-items' });
						if (!items) {
							box.appendChild(h('div', { className: 'zmp-pop-empty' }, '读取中…'));
						}
						else {
							for (let item of items) {
								let kindTag = item.kind === 'deliverable'
									? h('span', { className: 'zmp-micro-tag is-deliverable' }, '◆ 产物')
									: (item.kind === 'criterion'
										? h('span', { className: 'zmp-micro-tag is-criterion' }, '◎ 标准')
										: null);
								let restoreBtn = h('button', {
									type: 'button',
									className: 'zmp-archive-restore-btn',
									title: '恢复到当前画布',
								}, '恢复');
								restoreBtn.addEventListener('click', async (e) => {
									e.stopPropagation();
									let boxes = measureVisibleWrapBoxes();
									let res = await ZoteroMindPlan.restoreArchived(d.date, item.id, boxes);
									if (res?.count > 0) {
										showToast(`已恢复「${item.title}」到当前画布`);
										await loadArchiveIndexIntoPopover();
									}
								});
								let subMeta = [];
								if (item.parentTitle) subMeta.push(`隶属：${item.parentTitle}`);
								if (item.schedule?.startTime || item.schedule?.endTime) {
									subMeta.push(`${item.schedule.startTime || ''}${item.schedule.endTime ? `–${item.schedule.endTime}` : ''}`);
								}
								let docChips = (item.docs || []).map(doc => {
									let db = h('button', {
										type: 'button',
										className: 'zmp-archive-doc-chip',
										title: `打开：${doc.title}`,
									}, doc.title);
									db.addEventListener('click', (e) => {
										e.stopPropagation();
										void ZoteroMindPlan.openDocument(doc.key);
									});
									return db;
								});
								box.appendChild(h('div', { className: `zmp-archive-item${item.status === 'done' ? ' is-done' : ''}` },
									h('div', { className: 'zmp-archive-item-top' },
										h('span', { className: `zmp-archive-dot is-${item.status || 'todo'}` }),
										kindTag,
										h('span', { className: 'zmp-archive-item-title', title: item.title }, item.title),
										restoreBtn,
									),
									subMeta.length ? h('div', { className: 'zmp-archive-item-sub' }, subMeta.join(' · ')) : null,
									item.deliverable ? h('div', { className: 'zmp-archive-item-spec' }, `◆ 产物：${item.deliverable}`) : null,
									item.criteria ? h('div', { className: 'zmp-archive-item-spec' }, `◎ 标准：${item.criteria}`) : null,
									docChips.length ? h('div', { className: 'zmp-archive-item-docs' }, docChips) : null,
								));
							}
						}
						listEl.appendChild(box);
					}
				}
			}
		}

		return h('div', { className: 'zmp-popover is-archive' },
			h('div', { className: 'zmp-pop-hdr' },
				h('span', null, `计划归档${idx?.totalNodes ? ` · 共 ${idx.totalNodes} 条` : ''}`),
				openDirBtn,
			),
			h('div', { className: 'zmp-archive-auto-row' },
				h('div', { className: 'zmp-archive-auto-copy' },
					h('div', { className: 'zmp-archive-auto-title' }, `自动清理过期超 ${daysThreshold} 天`),
					h('div', { className: 'zmp-archive-auto-sub' }, '按 年 / 月 / 每日 JSON 独立归档，画布自动清空'),
				),
				autoToggleBtn,
			),
			h('div', { className: 'zmp-archive-actions' }, sweepExpiredBtn, sweepDoneBtn),
			yearTabsEl,
			listEl,
		);
	}

	function buildTimePopover(node) {
		let sched = node.schedule || { date: '', startTime: '', endTime: '', endDate: '' };
		let dateInp = h('input', { type: 'date', className: 'zmp-pop-input', value: sched.date || '' });
		let endDateInp = h('input', { type: 'date', className: 'zmp-pop-input', value: sched.endDate || '' });
		let startInp = h('input', { type: 'time', className: 'zmp-pop-input', value: sched.startTime || '' });
		let endInp = h('input', { type: 'time', className: 'zmp-pop-input', value: sched.endTime || '' });

		const commit = () => {
			let next = {
				date: dateInp.value || '',
				endDate: _popover?.showEndDate ? (endDateInp.value || '') : '',
				startTime: startInp.value || '',
				endTime: endInp.value || '',
			};
			if (!next.date && (next.startTime || next.endTime)) {
				next.date = fmtLocalDate(new Date());
			}
			void ZoteroMindPlan.updateNode(node.id, { schedule: next });
		};
		dateInp.addEventListener('change', commit);
		dateInp.addEventListener('input', commit);
		endDateInp.addEventListener('change', commit);
		endDateInp.addEventListener('input', commit);
		startInp.addEventListener('change', commit);
		startInp.addEventListener('input', commit);
		endInp.addEventListener('change', commit);
		endInp.addEventListener('input', commit);

		const makePreset = (label, fn) => {
			let b = h('button', { type: 'button', className: 'zmp-pop-chip' }, label);
			b.addEventListener('click', () => {
				fn();
			});
			return b;
		};

		let pNow = makePreset('此刻 1h', () => {
			let s = new Date();
			let e = new Date(s.getTime() + 60 * 60 * 1000);
			let endD = fmtLocalDate(e) !== fmtLocalDate(s) ? fmtLocalDate(e) : '';
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: fmtLocalDate(s), endDate: endD, startTime: fmtLocalTime(s), endTime: fmtLocalTime(e) },
			});
		});
		let pToday = makePreset('今天', () => {
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: fmtLocalDate(new Date()), endDate: '', startTime: '', endTime: '' },
			});
		});
		let pTomorrow = makePreset('明天', () => {
			let d = new Date();
			d.setDate(d.getDate() + 1);
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: fmtLocalDate(d), endDate: '', startTime: '09:00', endTime: '18:00' },
			});
		});
		let pWeekend = makePreset('本周末', () => {
			let d = new Date();
			let day = d.getDay(); // 0=Sun..6=Sat
			let daysToSat = (6 - day + 7) % 7;
			let sat = new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysToSat);
			let sun = new Date(sat.getFullYear(), sat.getMonth(), sat.getDate() + 1);
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: fmtLocalDate(sat), endDate: fmtLocalDate(sun), startTime: '09:00', endTime: '21:00' },
			});
		});

		let toggleMultiBtn = h('button', {
			type: 'button',
			className: `zmp-pop-link${_popover.showEndDate ? ' is-active' : ''}`,
		}, _popover.showEndDate ? '单日' : '+ 跨日结束');
		toggleMultiBtn.addEventListener('click', () => {
			_popover.showEndDate = !_popover.showEndDate;
			if (!_popover.showEndDate && node.schedule?.endDate) {
				void ZoteroMindPlan.updateNode(node.id, { schedule: { ...node.schedule, endDate: '' } });
			}
			else {
				renderPopover();
			}
		});

		let clearBtn = sched.date
			? h('button', { type: 'button', className: 'zmp-pop-link is-danger' }, '清除')
			: null;
		if (clearBtn) {
			clearBtn.addEventListener('click', () => {
				void ZoteroMindPlan.updateNode(node.id, {
					schedule: { date: '', endDate: '', startTime: '', endTime: '' },
				});
				closePopover();
			});
		}

		return h('div', { className: 'zmp-popover is-time' },
			h('div', { className: 'zmp-pop-presets' }, pNow, pToday, pTomorrow, pWeekend),
			h('div', { className: 'zmp-pop-row' },
				h('span', { className: 'zmp-pop-lbl' }, '日期'),
				dateInp,
			),
			_popover.showEndDate
				? h('div', { className: 'zmp-pop-row' },
					h('span', { className: 'zmp-pop-lbl' }, '截至'),
					endDateInp,
				)
				: null,
			h('div', { className: 'zmp-pop-row' },
				h('span', { className: 'zmp-pop-lbl' }, '时段'),
				h('div', { className: 'zmp-pop-time-pair' },
					startInp,
					h('span', { className: 'zmp-pop-dash' }, '–'),
					endInp,
				),
			),
			h('div', { className: 'zmp-pop-foot' },
				toggleMultiBtn,
				clearBtn,
			),
		);
	}

	function buildDocsPopover(node) {
		let searchInp = h('input', {
			type: 'text',
			className: 'zmp-pop-search',
			placeholder: '搜索书库文档或笔记（↑↓ 选择，↵ 关联）…',
			spellcheck: 'false',
		});
		let listEl = h('div', { className: 'zmp-pop-doc-list' });
		let curResults = [];
		let activeIdx = 0;

		const renderDocRows = () => {
			let curNode = _store?.nodes?.find(n => n.id === node.id) || node;
			let linkedKeys = new Set((curNode.docs || []).map(d => d.key));
			if (!curResults.length) {
				listEl.replaceChildren(h('div', { className: 'zmp-pop-empty' }, '未找到匹配文档'));
				return;
			}
			activeIdx = Math.max(0, Math.min(curResults.length - 1, activeIdx));
			let rows = curResults.map((item, idx) => {
				let linked = linkedKeys.has(item.key);
				let isReading = item.path === '正在阅读';
				let row = h('button', {
					type: 'button',
					className: `zmp-pop-doc-row${linked ? ' is-linked' : ''}${idx === activeIdx ? ' is-kbd-active' : ''}`,
				},
					h('span', { className: `zmp-micro-fmt is-${(item.format || 'doc').toLowerCase()}` }, item.format || 'DOC'),
					h('div', { className: 'zmp-pop-doc-meta' },
						h('div', { className: 'zmp-pop-doc-title' }, item.title),
						item.path ? h('div', { className: `zmp-pop-doc-path${isReading ? ' is-reading' : ''}` }, item.path) : null,
					),
					h('span', { className: 'zmp-pop-doc-mark' }, linked ? '已关联' : '+'),
				);
				row.addEventListener('mouseenter', () => {
					activeIdx = idx;
				});
				row.addEventListener('click', async () => {
					if (linked) await ZoteroMindPlan.detachDoc(node.id, item.key);
					else await ZoteroMindPlan.attachDoc(node.id, item);
					renderDocRows();
				});
				return row;
			});
			listEl.replaceChildren(...rows);
			let activeRow = rows[activeIdx];
			if (activeRow) {
				try { activeRow.scrollIntoView({ block: 'nearest' }); } catch (_) {}
			}
		};

		const runSearch = async (q) => {
			curResults = await ZoteroMindPlan.searchDocuments(q, 14);
			activeIdx = 0;
			renderDocRows();
		};

		searchInp.addEventListener('keydown', (e) => {
			if (e.isComposing) return;
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				e.stopPropagation();
				if (curResults.length) {
					activeIdx = (activeIdx + 1) % curResults.length;
					renderDocRows();
				}
			}
			else if (e.key === 'ArrowUp') {
				e.preventDefault();
				e.stopPropagation();
				if (curResults.length) {
					activeIdx = (activeIdx - 1 + curResults.length) % curResults.length;
					renderDocRows();
				}
			}
			else if (e.key === 'Enter' && curResults[activeIdx]) {
				e.preventDefault();
				e.stopPropagation();
				let item = curResults[activeIdx];
				let curNode = _store?.nodes?.find(n => n.id === node.id) || node;
				let linked = (curNode.docs || []).some(d => d.key === item.key);
				void (linked ? ZoteroMindPlan.detachDoc(node.id, item.key) : ZoteroMindPlan.attachDoc(node.id, item))
					.then(() => renderDocRows());
			}
		});

		searchInp.addEventListener('input', () => {
			clearTimeout(_docSearchTimer);
			_docSearchTimer = setTimeout(() => void runSearch(searchInp.value || ''), 100);
		});

		void runSearch('');
		setTimeout(() => searchInp.focus(), 10);

		return h('div', { className: 'zmp-popover is-docs' },
			h('div', { className: 'zmp-pop-search-wrap' },
				svgIcon([['circle', { cx: '7.2', cy: '7.2', r: '4.6' }], ['path', { d: 'M10.8 10.8L14 14' }]]),
				searchInp,
			),
			listEl,
		);
	}

	function buildReadingPopover() {
		let gateParam = _readingFilterGate === 'all' ? '' : _readingFilterGate;
		let queue = ZoteroMindPlan.getReadingQueue({ gate: gateParam, includeUpcoming: false });
		let tabs = [
			{ id: 'all', label: '全部' },
			{ id: 'annotate', label: '✍️ 待批注' },
			{ id: 'reading', label: '📖 待阅读' },
			{ id: 'review', label: '👤 待确认' },
		];
		let tabRow = h('div', { className: 'zmp-reading-tabs' },
			tabs.map(t => {
				let btn = h('button', {
					type: 'button',
					className: `zmp-reading-tab${_readingFilterGate === t.id ? ' is-active' : ''}`,
				}, t.label);
				btn.addEventListener('click', () => {
					_readingFilterGate = t.id;
					renderPopover();
				});
				return btn;
			})
		);

		const buildQueueCard = (item, isNow) => {
			let doneBtn = h('button', {
				type: 'button',
				className: 'zmp-reading-done-btn',
				title: '标记已完成并解锁后续节点',
			}, '✓ 完成');
			doneBtn.addEventListener('click', async (e) => {
				e.stopPropagation();
				await ZoteroMindPlan.toggleDone(item.id);
				showToast(`已完成：${item.title}`);
			});

			let titleBtn = h('button', {
				type: 'button',
				className: 'zmp-reading-item-title',
				title: '定位到画布节点',
			}, item.title);
			titleBtn.addEventListener('click', () => {
				_selectedId = item.id;
				closePopover();
				renderAll();
				focusNode(item.id, Math.max(0.95, _zoom));
			});

			let metaParts = [];
			if (item.time?.hasSchedule) {
				let timeTxt = item.time.rangeLabel;
				if (item.time.isOverdue && item.time.badgeText) timeTxt += ` · ${item.time.badgeText}`;
				else if (item.time.isActiveNow && item.time.badgeText) timeTxt += ` · ${item.time.badgeText}`;
				metaParts.push(timeTxt);
			}
			if (item.parentTitle) metaParts.push(`隶属：${item.parentTitle}`);
			if (item.execution?.unblocks?.length) {
				metaParts.push(`完成后解锁 ${item.execution.unblocks.length} 项：${item.execution.unblocks.map(u => u.title).slice(0, 2).join('、')}`);
			}
			if (!isNow && item.execution?.blockedBy?.length) {
				metaParts.push(`等待前置：${item.execution.blockedBy.map(b => b.title).join('、')}`);
			}

			let docsWrap = (item.docs && item.docs.length)
				? h('div', { className: 'zmp-reading-docs' },
					item.docs.map(doc => {
						let btn = h('button', {
							type: 'button',
							className: 'zmp-reading-doc-btn',
							title: `在 Zotero 中打开：${doc.title} [${doc.key}]`,
						},
							h('span', { className: `zmp-micro-fmt is-${(doc.format || 'doc').toLowerCase()}` }, doc.format || 'DOC'),
							h('span', { className: 'zmp-reading-doc-name' }, doc.title),
							h('span', { className: 'zmp-micro-jump' }, '↗'),
						);
						btn.addEventListener('click', (e) => {
							e.stopPropagation();
							void jumpToDoc(doc.key);
						});
						return btn;
					})
				)
				: h('div', { className: 'zmp-reading-no-doc' }, '尚未挂载 PDF / 文档（可在节点下点击「文档」关联）');

			return h('div', { className: `zmp-reading-card is-${item.humanGate}${isNow ? ' is-now' : ' is-upcoming'}` },
				h('div', { className: 'zmp-reading-card-top' },
					h('span', { className: `zmp-human-pill is-${item.humanGate} is-compact` }, item.humanGateLabel),
					titleBtn,
					isNow ? doneBtn : null,
				),
				metaParts.length ? h('div', { className: 'zmp-reading-card-meta' }, metaParts.join(' · ')) : null,
				docsWrap,
			);
		};

		let bodyEls = [];
		if (queue.readyNow.length) {
			for (let item of queue.readyNow) bodyEls.push(buildQueueCard(item, true));
		}
		else {
			bodyEls.push(h('div', { className: 'zmp-reading-empty' }, '今天及已逾期且前置就绪的待阅读/批注项已全部处理完成。'));
		}

		return h('div', { className: 'zmp-popover is-reading' },
			h('div', { className: 'zmp-reading-hd' },
				h('span', { className: 'zmp-reading-title' }, '待我阅读与批注清单'),
				h('span', { className: 'zmp-reading-sub' }, `${queue.readyNowCount} 项 · ${queue.pdfCount} 份文档`),
			),
			tabRow,
			h('div', { className: 'zmp-reading-body' }, bodyEls),
		);
	}

	function buildSpecPopover(node) {
		const kinds = [
			{ id: 'plan', label: '计划节点' },
			{ id: 'deliverable', label: '◆ 预期产物' },
			{ id: 'criterion', label: '◎ 完成标准' },
		];
		let kindRow = h('div', { className: 'zmp-pop-kind-row' },
			kinds.map(k => {
				let btn = h('button', {
					type: 'button',
					className: `zmp-pop-kind is-${k.id}${(node.kind || 'plan') === k.id ? ' is-selected' : ''}`,
				}, k.label);
				btn.addEventListener('click', () => {
					ZoteroMindPlan.recordUndoSnapshot?.();
					void ZoteroMindPlan.updateNode(node.id, { kind: k.id }, { immediatePersist: true });
				});
				return btn;
			})
		);

		const humanGates = [
			{ id: '', label: '无需人工' },
			{ id: 'reading', label: '📖 待阅读' },
			{ id: 'annotate', label: '✍️ 待批注' },
			{ id: 'review', label: '👤 待确认' },
		];
		let curGate = ZoteroMindPlan.normalizeHumanGate(node.humanGate);
		let humanRow = h('div', { className: 'zmp-pop-human-row' },
			humanGates.map(g => {
				let btn = h('button', {
					type: 'button',
					className: `zmp-pop-human is-${g.id || 'none'}${curGate === g.id ? ' is-selected' : ''}`,
				}, g.label);
				btn.addEventListener('click', () => {
					ZoteroMindPlan.recordUndoSnapshot?.();
					void ZoteroMindPlan.updateNode(node.id, { humanGate: g.id }, { immediatePersist: true });
				});
				return btn;
			})
		);

		let wtInp = h('input', {
			type: 'text',
			className: 'zmp-pop-input',
			placeholder: '例：wt-backend',
			spellcheck: 'false',
		});
		wtInp.value = node.worktree || '';

		let parInp = h('input', {
			type: 'text',
			className: 'zmp-pop-input',
			placeholder: '例：wave-1',
			spellcheck: 'false',
		});
		parInp.value = node.parallelGroup || '';

		let resolvedCol = ZoteroMindPlan.resolveNodeDocCollection?.(node.id, _store);
		let colPlaceholder = (resolvedCol?.inherited && resolvedCol.docCollection)
			? `继承自「${resolvedCol.sourceTitle.slice(0, 12)}」：${resolvedCol.docCollection}`
			: '例：职场/副业/外贸获客（留空继承父计划）';
		let colInp = h('input', {
			type: 'text',
			className: 'zmp-pop-input',
			placeholder: colPlaceholder,
			spellcheck: 'false',
		});
		colInp.value = node.docCollection || '';

		let exec = ZoteroMindPlan.evaluateNodeExecution(node, _store);
		let depChipsWrap = h('div', { className: 'zmp-pop-dep-list' },
			exec.dependsOn.length
				? exec.dependsOn.map(dep => {
					let rmBtn = h('button', {
						type: 'button',
						className: 'zmp-pop-dep-rm',
						title: '移除前置依赖',
					}, '×');
					rmBtn.addEventListener('click', (e) => {
						e.stopPropagation();
						ZoteroMindPlan.recordUndoSnapshot?.();
						void ZoteroMindPlan.updateNode(node.id, { removeDependsOn: [dep.id] }, { immediatePersist: true });
					});
					return h('span', { className: `zmp-pop-dep-chip ${dep.status === 'done' ? 'is-done' : 'is-blocked'}` },
						h('span', { className: 'zmp-pop-dep-state' }, dep.status === 'done' ? '✓' : '⏳'),
						h('span', { className: 'zmp-pop-dep-title' }, dep.title),
						rmBtn,
					);
				})
				: h('span', { className: 'zmp-pop-dep-empty' }, '无前置依赖（可直接并行）')
		);

		let curDepSet = new Set(node.dependsOn || []);
		let candidateNodes = (_store?.nodes || [])
			.filter(cand => cand.id !== node.id && !curDepSet.has(cand.id))
			.sort((a, b) => {
				let aSameParent = (a.parentId || '') === (node.parentId || '') ? 0 : 1;
				let bSameParent = (b.parentId || '') === (node.parentId || '') ? 0 : 1;
				if (aSameParent !== bSameParent) return aSameParent - bSameParent;
				return (a.title || '').localeCompare(b.title || '', 'zh-CN');
			});

		let depSelect = h('select', { className: 'zmp-pop-select' },
			h('option', { value: '' }, '+ 添加前置节点（需先完成）…'),
			candidateNodes.map(cand => {
				let prefix = cand.status === 'done' ? '✓ ' : (cand.worktree ? `[${cand.worktree}] ` : '');
				let label = `${prefix}${cand.title || '未命名计划'}`;
				if (label.length > 38) label = `${label.slice(0, 37)}…`;
				return h('option', { value: cand.id }, label);
			})
		);
		depSelect.addEventListener('mousedown', (e) => e.stopPropagation());
		depSelect.addEventListener('change', async () => {
			let depId = depSelect.value;
			if (!depId) return;
			depSelect.value = '';
			try {
				ZoteroMindPlan.recordUndoSnapshot?.();
				await ZoteroMindPlan.updateNode(node.id, { addDependsOn: [depId] }, { immediatePersist: true });
			}
			catch (err) {
				showToast(err?.message || '无法添加循环依赖');
			}
		});

		let delivInp = h('textarea', {
			className: 'zmp-pop-textarea',
			rows: '2',
			placeholder: '例：飞书年度复盘总纲文档 + 5 篇精选专题…',
			spellcheck: 'false',
		});
		delivInp.value = node.deliverable || '';

		let critInp = h('textarea', {
			className: 'zmp-pop-textarea',
			rows: '2',
			placeholder: '例：数据经代码仓核验、脱敏无敏感信息、挂齐链接…',
			spellcheck: 'false',
		});
		critInp.value = node.criteria || '';

		let saveTimer = null;
		const saveFields = (immediate = false) => {
			clearTimeout(saveTimer);
			const run = () => {
				ZoteroMindPlan.updateNodeSync(node.id, {
					worktree: wtInp.value,
					parallelGroup: parInp.value,
					docCollection: colInp.value,
					deliverable: delivInp.value,
					criteria: critInp.value,
				}, { silent: false, immediatePersist: immediate });
			};
			if (immediate) run();
			else saveTimer = setTimeout(run, 180);
		};
		for (let ctrl of [wtInp, parInp, colInp, delivInp, critInp]) {
			ctrl.addEventListener('keydown', (e) => {
				let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;
				if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyW') return;
				if (e.key === 'Escape') {
					e.preventDefault();
					saveFields(true);
					closePopover();
					return;
				}
				e.stopPropagation();
			});
			ctrl.addEventListener('input', () => saveFields(false));
			ctrl.addEventListener('blur', () => saveFields(true));
		}

		setTimeout(() => {
			if (!wtInp.value && !parInp.value && !delivInp.value) wtInp.focus();
			else if (!delivInp.value) delivInp.focus();
			else critInp.focus();
		}, 10);

		return h('div', { className: 'zmp-popover is-spec' },
			h('div', { className: 'zmp-pop-sec-lbl' }, '节点类型'),
			kindRow,
			h('div', { className: 'zmp-pop-sec-lbl is-human' }, '👤 需我参与（人工阅读 / 批注门禁）'),
			humanRow,
			h('div', { className: 'zmp-pop-two-col' },
				h('div', { className: 'zmp-pop-col' },
					h('div', { className: 'zmp-pop-sec-lbl is-wt' }, '⎇ Worktree'),
					wtInp,
				),
				h('div', { className: 'zmp-pop-col' },
					h('div', { className: 'zmp-pop-sec-lbl is-parallel' }, '∥ 并行组'),
					parInp,
				),
			),
			h('div', { className: 'zmp-pop-sec-lbl' }, '📂 Zotero 文档归档目录（整树继承，可按节点覆盖）'),
			colInp,
			h('div', { className: 'zmp-pop-sec-lbl is-dep' }, '⛓ 前置依赖（完成后解锁当前节点）'),
			depChipsWrap,
			depSelect,
			h('div', { className: 'zmp-pop-sec-lbl is-deliverable' }, '◆ 预期输出产物'),
			delivInp,
			h('div', { className: 'zmp-pop-sec-lbl is-criterion' }, '◎ 完成标准 / 验收条件'),
			critInp,
		);
	}

	function buildMenuPopover(node) {
		let descCount = ZoteroMindPlan.getDescendantIDs(node.id).size;
		const statuses = [
			{ id: 'todo', label: '待办' },
			{ id: 'in_progress', label: '进行中' },
			{ id: 'done', label: '已完成' },
			{ id: 'paused', label: '暂停' },
		];
		let statusRow = h('div', { className: 'zmp-pop-status-row' },
			statuses.map(s => {
				let btn = h('button', {
					type: 'button',
					className: `zmp-pop-st is-${s.id}${node.status === s.id ? ' is-selected' : ''}`,
				},
					h('span', { className: 'zmp-pop-st-dot' }),
					s.label,
				);
				btn.addEventListener('click', () => {
					void ZoteroMindPlan.updateNode(node.id, { status: s.id });
					closePopover();
				});
				return btn;
			})
		);

		const makeItem = (label, kbd, onClick, danger = false) => {
			let btn = h('button', {
				type: 'button',
				className: `zmp-pop-menu-item${danger ? ' is-danger' : ''}`,
			},
				h('span', null, label),
				kbd ? h('kbd', { className: 'zmp-pop-kbd' }, kbd) : null,
			);
			btn.addEventListener('click', () => {
				closePopover();
				onClick();
			});
			return btn;
		};

		return h('div', { className: 'zmp-popover is-menu' },
			statusRow,
			h('div', { className: 'zmp-pop-sep' }),
			makeItem('裂变子计划', 'Tab', () => void fissionChild(node.id, 'plan')),
			makeItem('裂变预期产物节点', '◆', () => void fissionChild(node.id, 'deliverable')),
			makeItem('裂变完成标准节点', '◎', () => void fissionChild(node.id, 'criterion')),
			makeItem('新建同级计划', '↵', () => void createSibling(node.id)),
			makeItem('编辑标题', 'F2', () => {
				_editingId = node.id;
				_editingSelectAll = false;
				renderCanvas();
			}),
			makeItem('属性、并行与前置依赖', '', () => {
				let cardRect = _nodeCardMap.get(node.id)?.getBoundingClientRect();
				if (cardRect) openPopover('spec', node.id, cardRect.left, cardRect.bottom + 8);
			}),
			makeItem(node.humanGate === 'annotate' ? '取消「待我批注」标记' : '标为「✍️ 待我批注」', '', () => {
				ZoteroMindPlan.recordUndoSnapshot?.();
				void ZoteroMindPlan.updateNode(node.id, { humanGate: node.humanGate === 'annotate' ? '' : 'annotate' }, { immediatePersist: true });
			}),
			makeItem(node.humanGate === 'reading' ? '取消「待我阅读」标记' : '标为「📖 待我阅读」', '', () => {
				ZoteroMindPlan.recordUndoSnapshot?.();
				void ZoteroMindPlan.updateNode(node.id, { humanGate: node.humanGate === 'reading' ? '' : 'reading' }, { immediatePersist: true });
			}),
			makeItem('设置日期与时间段', '', () => {
				let cardRect = _nodeCardMap.get(node.id)?.getBoundingClientRect();
				if (cardRect) openPopover('time', node.id, cardRect.left, cardRect.bottom + 8);
			}),
			makeItem('关联文档', '', () => {
				let cardRect = _nodeCardMap.get(node.id)?.getBoundingClientRect();
				if (cardRect) openPopover('docs', node.id, cardRect.left, cardRect.bottom + 8);
			}),
			h('div', { className: 'zmp-pop-sep' }),
			makeItem('⚡ 用 Herdr 执行 / 配置模型', '', () => {
				let cardRect = _nodeCardMap.get(node.id)?.getBoundingClientRect();
				void window.ZoteroMindHerdr?.openTriggerPopover({
					planId: node.id,
					docKey: node.docs?.[0]?.key || '',
					preset: node.humanGate ? 'pdf-revise' : 'plan-execute',
					anchorX: cardRect ? cardRect.left + 140 : null,
					anchorY: cardRect ? cardRect.bottom + 8 : null,
				});
			}),
			makeItem('⚡ 并发拉起此子树当前 Wave', '', () => {
				let cardRect = _nodeCardMap.get(node.id)?.getBoundingClientRect();
				void window.ZoteroMindHerdr?.launchCurrentWave({
					parentId: node.id,
					anchorX: cardRect ? cardRect.left + 140 : null,
					anchorY: cardRect ? cardRect.bottom + 8 : null,
				});
			}),
			node.parentId
				? makeItem('断开父级关联（独立）', '', () => {
					void ZoteroMindPlan.reparentNode(node.id, null, { autoPosition: false });
				})
				: null,
			h('div', { className: 'zmp-pop-sep' }),
			makeItem(descCount > 0 ? `归档及 ${descCount} 个子计划` : '归档此计划（移入每日归档）', '', async () => {
				let res = await ZoteroMindPlan.archiveNode(node.id, { includeSubtree: true });
				if (res?.count > 0) {
					_selectedId = node.parentId || null;
					showToast(`已归档 ${res.count} 条计划 → archive/${res.files[0]}${res.files.length > 1 ? ` 等 ${res.files.length} 个文件` : ''}`);
				}
			}),
			makeItem(descCount > 0 ? `删除及 ${descCount} 个子计划` : '删除计划', '⌫', () => {
				if (descCount > 0 && !window.confirm(`确定删除「${node.title}」及其下属 ${descCount} 个子计划吗？`)) return;
				_selectedId = node.parentId || null;
				void ZoteroMindPlan.deleteNode(node.id, true);
			}, true),
		);
	}

	// ---- Pointer Interactions ----

	function onStageMouseDown(e) {
		if (!_isOpen || e.button !== 0) return;
		if (e.target.closest('.zmp-popover, .zmp-canvas-hud, .zmp-kbd-hint, .zmp-empty-card')) return;
		if (!_spaceDown && e.target.closest('.zmp-node-wrap')) return;

		let wasEditing = flushActiveEditor({ rerender: true });
		closePopover();
		cancelCameraAnim();
		_isPanning = true;
		_panStartClientX = e.clientX;
		_panStartClientY = e.clientY;
		_panMoved = wasEditing;
		_stageEl.classList.add('is-panning');
	}

	function onStageDblClick(e) {
		if (!_isOpen) return;
		if (e.target.closest('.zmp-node-wrap, .zmp-popover, .zmp-canvas-hud, .zmp-kbd-hint, .zmp-empty-card')) return;
		closePopover();
		let w = screenToWorld(e.clientX, e.clientY);
		void (async () => {
			let node = await ZoteroMindPlan.createNode({
				parentId: null,
				title: '',
				x: w.x - DEFAULT_CARD_W / 2,
				y: w.y - DEFAULT_CARD_H / 2,
			});
			_store = await ZoteroMindPlan.getState();
			_selectedId = node.id;
			_editingId = node.id;
			_editingSelectAll = false;
			_editingIsNewDraft = true;
			renderAll();
		})();
	}

	function onNodeMouseDown(e, node) {
		if (!_isOpen || e.button !== 0 || _spaceDown) return;
		if (e.target.closest('button, input, textarea, select, [contenteditable="true"]')) return;
		e.stopPropagation();

		if (_activeEditor && !_activeEditor.committed) {
			flushActiveEditor({ rerender: true });
		}
		if (_popover && _popover.nodeId !== node.id) closePopover();
		cancelCameraAnim();

		let moveSubtree = !e.shiftKey;
		let descSet = ZoteroMindPlan.getDescendantIDs(node.id);
		let subtreeIds = moveSubtree ? [node.id, ...descSet] : [node.id];
		let origins = new Map();
		let wraps = new Map();
		for (let id of subtreeIds) {
			let n = _store.nodes.find(x => x.id === id);
			if (n) origins.set(id, { x: n.x, y: n.y, node: n });
			let el = _nodeWrapMap.get(id);
			if (el) wraps.set(id, el);
		}
		_dragState = {
			id: node.id,
			origParentId: node.parentId || null,
			moveSubtree,
			descSet,
			dropTargetId: null,
			startClientX: e.clientX,
			startClientY: e.clientY,
			moved: false,
			origins,
			wraps,
		};
	}

	function findDropTargetNode(clientX, clientY, dragState) {
		const PAD = 16;
		let bestId = null;
		let bestDist = Infinity;
		for (let [candId, cardEl] of _nodeCardMap.entries()) {
			if (candId === dragState.id) continue;
			if (candId === dragState.origParentId) continue;
			if (dragState.descSet.has(candId)) continue;
			let rect = cardEl.getBoundingClientRect();
			if (
				clientX >= rect.left - PAD
				&& clientX <= rect.right + PAD
				&& clientY >= rect.top - PAD
				&& clientY <= rect.bottom + PAD
			) {
				let cx = (rect.left + rect.right) / 2;
				let cy = (rect.top + rect.bottom) / 2;
				let dist = Math.hypot(clientX - cx, clientY - cy);
				if (dist < bestDist) {
					bestDist = dist;
					bestId = candId;
				}
			}
		}
		return bestId;
	}

	function setDropTargetHighlight(nextTargetId) {
		if (!_dragState || _dragState.dropTargetId === nextTargetId) return;
		if (_dragState.dropTargetId) {
			_nodeCardMap.get(_dragState.dropTargetId)?.classList.remove('is-drop-target');
		}
		_dragState.dropTargetId = nextTargetId;
		if (nextTargetId) {
			_nodeCardMap.get(nextTargetId)?.classList.add('is-drop-target');
		}
	}

	function onWindowMouseMove(e) {
		if (!_isOpen) return;
		if (_dragState) {
			let rawDx = e.clientX - _dragState.startClientX;
			let rawDy = e.clientY - _dragState.startClientY;
			if (!_dragState.moved && Math.hypot(rawDx, rawDy) < 4) return;
			if (!_dragState.moved) {
				closePopover();
				ZoteroMindPlan.recordUndoSnapshot();
			}
			_dragState.moved = true;
			let wDx = Math.round(rawDx / _zoom);
			let wDy = Math.round(rawDy / _zoom);

			for (let [id, orig] of _dragState.origins.entries()) {
				let nx = orig.x + wDx;
				let ny = orig.y + wDy;
				orig.node.x = nx;
				orig.node.y = ny;
				let el = _dragState.wraps.get(id);
				if (el) {
					el.style.left = `${nx}px`;
					el.style.top = `${ny}px`;
					el.classList.add('is-dragging');
				}
			}
			let hitTarget = findDropTargetNode(e.clientX, e.clientY, _dragState);
			setDropTargetHighlight(hitTarget);
			renderEdges();
			return;
		}
		if (_isPanning) {
			let dx = e.clientX - _panStartClientX;
			let dy = e.clientY - _panStartClientY;
			if (Math.abs(dx) > 2 || Math.abs(dy) > 2) _panMoved = true;
			_panStartClientX = e.clientX;
			_panStartClientY = e.clientY;
			_camX += dx / _zoom;
			_camY += dy / _zoom;
			applyCameraTransform(false);
		}
	}

	function onWindowMouseUp() {
		if (!_isOpen) return;
		if (_dragState) {
			let st = _dragState;
			if (st.dropTargetId) {
				_nodeCardMap.get(st.dropTargetId)?.classList.remove('is-drop-target');
			}
			_dragState = null;
			for (let el of st.wraps.values()) el.classList.remove('is-dragging');
			if (st.moved && st.dropTargetId) {
				let boxes = measureVisibleWrapBoxes();
				_selectedId = st.id;
				void ZoteroMindPlan.reparentNode(st.id, st.dropTargetId, {
					autoPosition: true,
					shiftSubtree: st.moveSubtree,
					measuredSizes: boxes,
				});
			}
			else if (st.moved) {
				let rootNode = st.origins.get(st.id)?.node;
				if (rootNode) {
					void ZoteroMindPlan.updateNode(st.id, { x: rootNode.x, y: rootNode.y }, { silent: true });
				}
			}
			else if (_selectedId !== st.id) {
				_selectedId = st.id;
				renderAll();
			}
			if (_pendingRefresh) {
				_pendingRefresh = false;
				void refreshAll();
			}
			return;
		}
		if (_isPanning) {
			_isPanning = false;
			_stageEl?.classList.remove('is-panning');
			if (_panMoved) {
				applyCameraTransform(true);
			}
			else if (_selectedId) {
				_selectedId = null;
				renderAll();
			}
		}
	}

	function onStageWheel(e) {
		if (!_isOpen) return;
		if (e.target.closest('.zmp-popover')) return;
		e.preventDefault();
		let speed = e.ctrlKey ? 0.01 : 0.0024;
		let delta = Math.max(-160, Math.min(160, e.deltaY));
		zoomBy(Math.exp(-delta * speed), e.clientX, e.clientY);
	}

	// ---- Keyboard Shortcuts ----

	function onKeyDown(e) {
		if (!_isOpen) return;
		if (e.isComposing) return;

		let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;

		// Command+W ALWAYS closes "我的计划"
		if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyW') {
			e.preventDefault();
			e.stopPropagation();
			close();
			return;
		}

		let target = e.target;
		let tag = target?.localName?.toLowerCase?.() || '';
		let inEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;

		if (e.key === 'Escape') {
			if (_editingId) return;
			e.preventDefault();
			e.stopPropagation();
			if (_popover) {
				closePopover();
			}
			else if (_selectedId) {
				_selectedId = null;
				renderAll();
			}
			else {
				close();
			}
			return;
		}

		if (e.code === 'Space' && !inEditable && !_editingId) {
			if (!_selectedId) {
				_spaceDown = true;
				_stageEl?.classList.add('is-space-pan');
				e.preventDefault();
			}
			else {
				e.preventDefault();
				e.stopPropagation();
				void ZoteroMindPlan.toggleDone(_selectedId);
			}
			return;
		}

		if (inEditable) return;

		// Undo / Redo (Cmd+Z / Cmd+Shift+Z)
		if (mod && !e.altKey && e.code === 'KeyZ') {
			e.preventDefault();
			e.stopPropagation();
			closePopover();
			if (e.shiftKey) void ZoteroMindPlan.redo();
			else void ZoteroMindPlan.undo();
			return;
		}

		if (mod && (e.code === 'Equal' || e.code === 'NumpadAdd')) {
			e.preventDefault();
			e.stopPropagation();
			zoomBy(1.16);
			return;
		}
		if (mod && (e.code === 'Minus' || e.code === 'NumpadSubtract')) {
			e.preventDefault();
			e.stopPropagation();
			zoomBy(0.86);
			return;
		}
		if (mod && e.code === 'Digit0') {
			e.preventDefault();
			e.stopPropagation();
			fitToAll(true);
			return;
		}

		if (_selectedId) {
			if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
				e.preventDefault();
				e.stopPropagation();
				navigateSelection(e.key);
				return;
			}
			if (e.key === 'Tab') {
				e.preventDefault();
				e.stopPropagation();
				void fissionChild(_selectedId);
				return;
			}
			if (e.key === 'Enter') {
				e.preventDefault();
				e.stopPropagation();
				void createSibling(_selectedId);
				return;
			}
			if (e.key === 'F2') {
				e.preventDefault();
				e.stopPropagation();
				closePopover();
				_editingId = _selectedId;
				_editingSelectAll = false;
				renderCanvas();
				return;
			}
			if (e.key === 'Backspace' || e.key === 'Delete') {
				e.preventDefault();
				e.stopPropagation();
				let node = _store?.nodes?.find(n => n.id === _selectedId);
				if (node) {
					let desc = ZoteroMindPlan.getDescendantIDs(node.id).size;
					if (desc > 0 && !window.confirm(`确定删除「${node.title}」及其下属 ${desc} 个子计划吗？`)) return;
					closePopover();
					_selectedId = node.parentId || null;
					void ZoteroMindPlan.deleteNode(node.id, true);
				}
			}
		}
	}

	function navigateSelection(key) {
		if (!_store || !_selectedId) return;
		let cur = _store.nodes.find(n => n.id === _selectedId);
		if (!cur) return;
		let nextId = null;

		if (key === 'ArrowLeft') {
			if (cur.parentId) nextId = cur.parentId;
		}
		else if (key === 'ArrowRight') {
			let kids = ZoteroMindPlan.getChildren(cur.id);
			if (kids.length) {
				if (cur.collapsed) {
					ZoteroMindPlan.updateNodeSync(cur.id, { collapsed: false }, { silent: true });
				}
				nextId = kids[0].id;
			}
		}
		else if (key === 'ArrowUp' || key === 'ArrowDown') {
			let siblings = ZoteroMindPlan.getChildren(cur.parentId || null)
				.slice()
				.sort((a, b) => (a.y - b.y) || (a.order - b.order));
			let idx = siblings.findIndex(s => s.id === cur.id);
			if (idx !== -1) {
				let nextIdx = key === 'ArrowUp' ? idx - 1 : idx + 1;
				if (nextIdx >= 0 && nextIdx < siblings.length) {
					nextId = siblings[nextIdx].id;
				}
			}
		}

		if (nextId && nextId !== _selectedId) {
			closePopover();
			_selectedId = nextId;
			renderAll();
			ensureNodeInView(nextId);
		}
	}

	function ensureNodeInView(nodeId) {
		let cardEl = _nodeCardMap.get(nodeId);
		let st = getStageSize();
		if (!cardEl) return;
		let rect = cardEl.getBoundingClientRect();
		let margin = 72;
		if (
			rect.left < st.left + margin
			|| rect.right > st.left + st.w - margin
			|| rect.top < st.top + margin
			|| rect.bottom > st.top + st.h - margin
		) {
			focusNode(nodeId);
		}
	}

	function onKeyUp(e) {
		if (e.code === 'Space' && _spaceDown) {
			_spaceDown = false;
			_stageEl?.classList.remove('is-space-pan');
		}
	}

	// ---- Lifecycle ----

	async function open(opts = null) {
		if (window.ZoteroMindGraphView?.isOpen) {
			try { window.ZoteroMindGraphView.close(); } catch (_) {}
		}
		ensureDOM();
		_isOpen = true;
		_rootEl.hidden = false;

		_store = await ZoteroMindPlan.getState();
		if (_store?.viewport) {
			_camX = Number(_store.viewport.x) || 0;
			_camY = Number(_store.viewport.y) || 0;
			_zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(_store.viewport.zoom) || 1));
		}
		let focusNodeId = opts && typeof opts === 'object' ? String(opts.focusNodeId || '').trim() : '';
		if (focusNodeId && _store?.nodes?.some(n => n.id === focusNodeId)) {
			_selectedId = focusNodeId;
		}
		renderAll();

		let autoRes = ZoteroMindPlan.consumeLastAutoArchive?.();
		if (autoRes?.count > 0) {
			showToast(`已自动归档 ${autoRes.count} 条过期超 ${_store?.settings?.autoArchiveDays || 3} 天的计划`, 4200);
		}

		if (focusNodeId && _store?.nodes?.some(n => n.id === focusNodeId)) {
			requestAnimationFrame(() => focusNode(focusNodeId, Math.max(0.95, _zoom)));
		}
		else if (_store.nodes.length && _camX === 0 && _camY === 0 && _zoom === 1) {
			requestAnimationFrame(() => fitToAll(false));
		}

		if (_tickTimer) clearInterval(_tickTimer);
		_tickTimer = setInterval(() => {
			if (_isOpen && !_dragState && !_editingId && !_popover) {
				renderTopbarMeta();
				renderCanvas();
			}
		}, 15000);
		if (!window._zmpOrcaUnsub && window.ZoteroMindHerdr?.subscribe) {
			window._zmpOrcaUnsub = window.ZoteroMindHerdr.subscribe(() => {
				if (_isOpen && !_dragState && !_editingId && !_popover) {
					void ZoteroMindPlan.getState().then(st => {
						if (st) _store = st;
						renderCanvas();
					});
				}
			});
		}
		// Activate focus-scoped Herdr polling ONLY for running Plan nodes while Plan view is open
		try { window.ZoteroMindHerdr?.onFocusChanged?.({ view: 'plan' }); } catch (_) {}
	}

	function close() {
		if (!_isOpen) return;
		flushActiveEditor({ rerender: false });
		_isOpen = false;
		_editingId = null;
		_activeEditor = null;
		_dragState = null;
		_isPanning = false;
		closePopover();
		cancelCameraAnim();
		if (_tickTimer) {
			clearInterval(_tickTimer);
			_tickTimer = null;
		}
		if (_rootEl) _rootEl.hidden = true;
		void ZoteroMindPlan.persistNow(false);
		try { window.ZoteroMindHerdr?.onFocusChanged?.(); } catch (_) {}
	}

	function toggle() {
		if (_isOpen) close();
		else void open();
	}

	return {
		open,
		close,
		toggle,
		measureNodes: measureVisibleWrapBoxes,
		get isOpen() { return _isOpen; },
	};
})();
