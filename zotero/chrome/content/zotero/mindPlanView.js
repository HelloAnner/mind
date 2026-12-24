/* global Zotero, ZoteroMindPlan */
'use strict';

/**
 * ZoteroMindPlanView — Modern Infinite-Canvas Mind-Map Plan Board (Cmd+P / Cmd+W)
 *
 * Pure DOM + SVG hybrid infinite canvas (zero innerHTML).
 * Features:
 *   - Infinite pan & cursor-centered zoom canvas with live dot-grid
 *   - Mind-map style parent -> child plan fission (Tab / '+' handle / auto-layout)
 *   - Drag nodes freely (moves subtree by default; hold Shift for single node)
 *   - Inline double-click title editing + double-click empty canvas to create plan
 *   - Clickable completion checkbox & modern semantic status colors
 *   - Fine-grained date & time-range scheduling with automatic overdue detection
 *     and luminous breathing highlight + live progress bar for current time-range tasks
 *   - Multi-document Zotero links per node with instant 1-click jump to document
 *   - Clean Command+W / Esc closing without touching underlying reader tabs
 */
var ZoteroMindPlanView = window.ZoteroMindPlanView = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	const MIN_ZOOM = 0.25;
	const MAX_ZOOM = 2.4;
	const DEFAULT_W = 268;
	const DEFAULT_H = 104;

	const STATUS_META = {
		todo: { label: '计划中', short: '待办' },
		in_progress: { label: '进行中', short: '进行中' },
		'active-now': { label: '当前时段', short: '进行中' },
		overdue: { label: '已逾期', short: '已逾期' },
		done: { label: '已完成', short: '已完成' },
		paused: { label: '已暂停', short: '暂停' },
	};

	let _rootEl = null;
	let _stageEl = null;
	let _worldEl = null;
	let _edgesSvgEl = null;
	let _nodesLayerEl = null;
	let _emptyEl = null;
	let _inspectorEl = null;
	let _statsWrapEl = null;
	let _filterWrapEl = null;
	let _searchInputEl = null;
	let _zoomLabelEl = null;
	let _focusLiveBtnEl = null;

	let _isOpen = false;
	let _store = null;
	let _selectedId = null;
	let _editingId = null;
	let _activeFilter = 'all'; // 'all' | 'active-now' | 'pending' | 'overdue' | 'done'
	let _searchQuery = '';
	let _focusLiveIdx = 0;

	// Camera state (world origin -> screen center offset + zoom)
	// screenX = stageW/2 + (worldX + camX) * zoom
	let _camX = 0;
	let _camY = 0;
	let _zoom = 1;
	let _camAnimRaf = 0;

	// Pointer interaction state
	let _isPanning = false;
	let _panStartClientX = 0;
	let _panStartClientY = 0;
	let _panMoved = false;
	let _spaceDown = false;

	let _dragState = null; // { id, startClientX, startClientY, lastDx, lastDy, moved, subtreeIds: [], origins: Map, els: Map }

	// Cached node DOM elements & measured boxes
	let _nodeElMap = new Map();
	let _tickTimer = null;
	let _inspectorDocSearchTimer = null;
	let _inspectorFocusTarget = null; // null | 'time' | 'docs'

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

	// ---- Camera & Coordinate Math ----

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

	function animateCameraTo(targetX, targetY, targetZoom, durationMs = 280) {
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

	function measureVisibleBoxes() {
		let map = new Map();
		for (let [id, el] of _nodeElMap.entries()) {
			let w = el.offsetWidth || DEFAULT_W;
			let hVal = el.offsetHeight || DEFAULT_H;
			map.set(id, { w, h: hVal });
		}
		return map;
	}

	function fitToAll(animate = true) {
		if (!_store?.nodes?.length) {
			if (animate) animateCameraTo(0, 0, 1);
			else { _camX = 0; _camY = 0; _zoom = 1; applyCameraTransform(true); }
			return;
		}
		let visible = getVisibleNodes();
		if (!visible.length) return;
		let boxes = measureVisibleBoxes();
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (let n of visible) {
			let b = boxes.get(n.id) || { w: DEFAULT_W, h: DEFAULT_H };
			if (n.x < minX) minX = n.x;
			if (n.y < minY) minY = n.y;
			if (n.x + b.w > maxX) maxX = n.x + b.w;
			if (n.y + b.h > maxY) maxY = n.y + b.h;
		}
		let st = getStageSize();
		let padX = _selectedId ? 180 : 120;
		let padY = 120;
		let spanW = Math.max(240, maxX - minX);
		let spanH = Math.max(160, maxY - minY);
		let availW = Math.max(300, st.w - padX * 2);
		let availH = Math.max(220, st.h - padY * 2);
		let targetZ = Math.max(0.35, Math.min(1.15, Math.min(availW / spanW, availH / spanH)));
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
		let el = _nodeElMap.get(nodeId);
		let w = el?.offsetWidth || DEFAULT_W;
		let hVal = el?.offsetHeight || DEFAULT_H;
		let z = targetZoom || Math.max(0.85, Math.min(1.15, _zoom));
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

	function matchesFilterAndSearch(node, ev) {
		if (_activeFilter === 'active-now' && !ev.isActiveNow) return false;
		if (_activeFilter === 'overdue' && !ev.isOverdue) return false;
		if (_activeFilter === 'done' && ev.effectiveState !== 'done') return false;
		if (_activeFilter === 'pending' && ev.effectiveState === 'done') return false;

		if (_searchQuery) {
			let q = _searchQuery;
			let inTitle = (node.title || '').toLowerCase().includes(q);
			let inNote = (node.note || '').toLowerCase().includes(q);
			let inDocs = (node.docs || []).some(d => (d.title || '').toLowerCase().includes(q));
			if (!inTitle && !inNote && !inDocs) return false;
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

		// Top bar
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
			placeholder: '搜索计划 / 关联文档…',
			spellcheck: 'false',
		});
		_searchInputEl.addEventListener('input', () => {
			_searchQuery = (_searchInputEl.value || '').trim().toLowerCase();
			renderCanvas();
		});

		let layoutBtn = h('button', {
			type: 'button',
			className: 'zmp-ghost-btn',
			title: '按思维导图结构自动整齐排布所有计划节点',
		},
			svgIcon([
				['rect', { x: '2', y: '6', width: '3.8', height: '4', rx: '1' }],
				['rect', { x: '10', y: '2.5', width: '4', height: '3.2', rx: '1' }],
				['rect', { x: '10', y: '10.3', width: '4', height: '3.2', rx: '1' }],
				['path', { d: 'M5.8 8H8V4.1h2M8 8v3.9h2' }],
			]),
			h('span', null, '整理布局')
		);
		layoutBtn.addEventListener('click', async () => {
			let boxes = measureVisibleBoxes();
			await ZoteroMindPlan.autoLayout(boxes);
			requestAnimationFrame(() => fitToAll(true));
		});

		let newRootBtn = h('button', {
			type: 'button',
			className: 'zmp-primary-btn',
			title: '在画布上新建一个根计划',
		},
			svgIcon([['path', { d: 'M8 3.2v9.6M3.2 8h9.6' }]]),
			h('span', null, '新建计划')
		);
		newRootBtn.addEventListener('click', () => void createPlanAtCenter(null));

		let closeBtn = h('button', {
			type: 'button',
			className: 'zmp-icon-btn',
			title: '关闭我的计划 (⌘W / Esc)',
		}, svgIcon([['path', { d: 'M4 4l8 8M12 4l-8 8' }]]));
		closeBtn.addEventListener('click', () => close());

		let topbar = h('header', { className: 'zmp-topbar' },
			h('div', { className: 'zmp-topbar-left' },
				h('span', { className: 'zmp-title-icon' }, brandIcon),
				h('span', { className: 'zmp-title' }, '我的计划'),
				_statsWrapEl,
			),
			h('div', { className: 'zmp-topbar-center' },
				_filterWrapEl,
			),
			h('div', { className: 'zmp-topbar-right' },
				h('div', { className: 'zmp-search-wrap' },
					svgIcon([['circle', { cx: '7.2', cy: '7.2', r: '4.6' }], ['path', { d: 'M10.8 10.8L14 14' }]]),
					_searchInputEl,
				),
				layoutBtn,
				newRootBtn,
				closeBtn,
			),
		);

		// Stage + Infinite World
		_edgesSvgEl = svgNode('svg', { class: 'zmp-edges-svg' });
		_nodesLayerEl = h('div', { className: 'zmp-nodes-layer' });
		_worldEl = h('div', { className: 'zmp-world' }, _edgesSvgEl, _nodesLayerEl);

		let emptyCreateBtn = h('button', { type: 'button', className: 'zmp-primary-btn zmp-empty-btn' },
			svgIcon([['path', { d: 'M8 3.2v9.6M3.2 8h9.6' }]]),
			h('span', null, '创建第一个计划')
		);
		emptyCreateBtn.addEventListener('click', () => void createPlanAtCenter(null));

		_emptyEl = h('div', { className: 'zmp-empty', hidden: true },
			h('div', { className: 'zmp-empty-card' },
				h('div', { className: 'zmp-empty-badge' }, 'INFINITE PLAN CANVAS'),
				h('div', { className: 'zmp-empty-title' }, '把复杂目标裂变为清晰可执行的时间树'),
				h('div', { className: 'zmp-empty-sub' }, '支持父计划向子计划无限裂变、细化日期与时间段提醒、每个节点直接关联 Zotero 文档并一键跳转。'),
				emptyCreateBtn,
			),
		);

		// Bottom-left canvas HUD
		let zoomOutBtn = h('button', { type: 'button', className: 'zmp-hud-btn', title: '缩小' },
			svgIcon([['path', { d: 'M3.5 8h9' }]])
		);
		zoomOutBtn.addEventListener('click', () => zoomBy(0.84));

		_zoomLabelEl = h('button', { type: 'button', className: 'zmp-hud-zoom', title: '重置为 100%' }, '100%');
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
			title: '聚焦当前时间段内的活跃计划',
			hidden: true,
		},
			h('span', { className: 'zmp-live-dot' }),
			h('span', null, '聚焦当前时段')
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
			'双击空白新建 · Tab 裂变子计划 · Enter 同级 · 拖动移子树(⇧单节点) · ⌘W 关闭'
		);

		_inspectorEl = h('aside', { className: 'zmp-inspector', hidden: true });

		_stageEl = h('div', { className: 'zmp-stage' },
			_worldEl,
			_emptyEl,
			hud,
			kbdHint,
			_inspectorEl,
		);

		_rootEl.replaceChildren(topbar, _stageEl);

		// Stage events
		_stageEl.addEventListener('mousedown', onStageMouseDown);
		_stageEl.addEventListener('dblclick', onStageDblClick);
		_stageEl.addEventListener('wheel', onStageWheel, { passive: false });
		window.addEventListener('mousemove', onWindowMouseMove);
		window.addEventListener('mouseup', onWindowMouseUp);
		window.addEventListener('resize', () => {
			if (_isOpen) applyCameraTransform(false);
		});
		window.addEventListener('keydown', onKeyDown, true);
		window.addEventListener('keyup', onKeyUp, true);
		window.addEventListener('zotero-mind-plan-updated', () => {
			if (_isOpen && !_dragState) void refreshAll();
		});
	}

	// ---- Actions ----

	async function createPlanAtCenter(parentId = null) {
		let pos = null;
		if (!parentId) {
			let st = getStageSize();
			let centerW = screenToWorld(st.left + st.w / 2, st.top + st.h / 2);
			let roots = ZoteroMindPlan.getChildren(null);
			if (!roots.length) {
				pos = { x: centerW.x - DEFAULT_W / 2, y: centerW.y - DEFAULT_H / 2 };
			}
		}
		let node = await ZoteroMindPlan.createNode({
			parentId,
			title: parentId ? '新子计划' : '新计划',
			x: pos?.x ?? null,
			y: pos?.y ?? null,
		});
		_store = await ZoteroMindPlan.getState();
		_selectedId = node.id;
		_editingId = node.id;
		renderAll();
		focusNode(node.id);
	}

	async function fissionChild(parentId) {
		let node = await ZoteroMindPlan.createNode({
			parentId,
			title: '新子计划',
		});
		_store = await ZoteroMindPlan.getState();
		_selectedId = node.id;
		_editingId = node.id;
		renderAll();
		// Gently pan into view if off-screen
		focusNode(node.id);
	}

	async function createSibling(nodeId) {
		if (!_store) return;
		let cur = _store.nodes.find(n => n.id === nodeId);
		if (!cur) return;
		let node = await ZoteroMindPlan.createNode({
			parentId: cur.parentId || null,
			title: cur.parentId ? '新子计划' : '新计划',
		});
		_store = await ZoteroMindPlan.getState();
		_selectedId = node.id;
		_editingId = node.id;
		renderAll();
		focusNode(node.id);
	}

	async function jumpToDoc(key) {
		if (!key) return;
		await ZoteroMindPlan.persistNow(false);
		close();
		await ZoteroMindPlan.openDocument(key);
	}

	function focusNextActiveNow() {
		if (!_store) return;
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
		renderAll();
	}

	function renderAll() {
		renderTopbarMeta();
		renderCanvas();
		renderInspector();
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
				title: '点击聚焦当前时间段内的计划',
			},
				h('span', { className: 'zmp-live-dot' }),
				`当前时段 ${sum.activeNow}`
			);
			livePill.addEventListener('click', () => focusNextActiveNow());
			pills.push(livePill);
		}
		if (sum.overdue > 0) {
			let overPill = h('button', {
				type: 'button',
				className: 'zmp-stat-pill is-overdue',
				title: '筛选已逾期的计划',
			}, `已逾期 ${sum.overdue}`);
			overPill.addEventListener('click', () => {
				_activeFilter = _activeFilter === 'overdue' ? 'all' : 'overdue';
				renderTopbarMeta();
				renderCanvas();
			});
			pills.push(overPill);
		}
		pills.push(h('span', { className: 'zmp-stat-pill' }, `${sum.done}/${sum.total} 已完成`));
		_statsWrapEl.replaceChildren(...pills);

		if (_focusLiveBtnEl) {
			_focusLiveBtnEl.hidden = sum.activeNow === 0;
		}

		// Filter chips
		const filters = [
			{ id: 'all', label: '全部', count: sum.total },
			{ id: 'active-now', label: '当前时段', count: sum.activeNow },
			{ id: 'pending', label: '待完成', count: sum.total - sum.done },
			{ id: 'overdue', label: '已逾期', count: sum.overdue },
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
		_nodeElMap.clear();

		for (let node of visibleNodes) {
			let ev = ZoteroMindPlan.evaluateNodeTime(node, now);
			evalMap.set(node.id, ev);
			let matched = !hasFilter || matchesFilterAndSearch(node, ev);
			let childCount = childrenCountMap.get(node.id) || 0;
			let subProg = childCount > 0 ? ZoteroMindPlan.getSubtreeProgress(node.id) : { total: 0, done: 0 };
			let isSelected = node.id === _selectedId;
			let isEditing = node.id === _editingId;

			let el = buildNodeElement(node, ev, {
				isSelected,
				isEditing,
				isDimmed: hasFilter && !matched,
				childCount,
				subProg,
			});
			_nodeElMap.set(node.id, el);
			frag.appendChild(el);
		}

		_nodesLayerEl.replaceChildren(frag);
		renderEdges(visibleNodes, evalMap);

		// Focus inline editor if active
		if (_editingId) {
			let inp = _nodeElMap.get(_editingId)?.querySelector('.zmp-node-title-input');
			if (inp) {
				setTimeout(() => {
					inp.focus();
					inp.select();
				}, 0);
			}
		}
	}

	function buildNodeElement(node, ev, { isSelected, isEditing, isDimmed, childCount, subProg }) {
		let state = ev.effectiveState;
		let isRoot = !node.parentId;
		let isDone = state === 'done';

		let cls = [
			'zmp-node',
			`is-${state}`,
			isRoot ? 'is-root' : 'is-child',
			isSelected ? 'is-selected' : '',
			isDimmed ? 'is-dimmed' : '',
		].filter(Boolean).join(' ');

		// Checkbox button
		let checkBtn = h('button', {
			type: 'button',
			className: `zmp-check${isDone ? ' is-checked' : ''}`,
			title: isDone ? '标记为未完成' : '点击标记为已完成',
		},
			isDone
				? svgIcon([['path', { d: 'M3.5 8.2l3 3 6-6.2' }]], '0 0 16 16', '2.1')
				: null
		);
		checkBtn.addEventListener('mousedown', (e) => e.stopPropagation());
		checkBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			void ZoteroMindPlan.toggleDone(node.id);
		});

		// Title or inline input
		let titleEl;
		if (isEditing) {
			titleEl = h('input', {
				type: 'text',
				className: 'zmp-node-title-input',
				value: node.title,
				spellcheck: 'false',
			});
			let committed = false;
			const commitEdit = async (save) => {
				if (committed) return;
				committed = true;
				_editingId = null;
				if (save) {
					let next = (titleEl.value || '').trim();
					if (next && next !== node.title) {
						await ZoteroMindPlan.updateNode(node.id, { title: next });
						return;
					}
				}
				renderCanvas();
			};
			titleEl.addEventListener('mousedown', (e) => e.stopPropagation());
			titleEl.addEventListener('keydown', (e) => {
				if (e.isComposing) return;
				if (e.key === 'Enter') {
					e.preventDefault();
					e.stopPropagation();
					void commitEdit(true);
				}
				else if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					void commitEdit(false);
				}
				else if (e.key === 'Tab') {
					e.preventDefault();
					e.stopPropagation();
					void commitEdit(true).then(() => fissionChild(node.id));
				}
			});
			titleEl.addEventListener('blur', () => void commitEdit(true));
		}
		else {
			titleEl = h('div', { className: 'zmp-node-title', title: '双击快速编辑标题' }, node.title);
			titleEl.addEventListener('dblclick', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				_editingId = node.id;
				renderCanvas();
			});
		}

		// Subtree progress pill + collapse toggle
		let rightMeta = [];
		if (subProg.total > 0) {
			let allSubDone = subProg.done === subProg.total;
			rightMeta.push(h('span', {
				className: `zmp-sub-prog${allSubDone ? ' is-complete' : ''}`,
				title: `子计划完成进度：${subProg.done} / ${subProg.total}`,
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
			rightMeta.push(colBtn);
		}

		let headerRow = h('div', { className: 'zmp-node-head' },
			checkBtn,
			titleEl,
			rightMeta.length ? h('div', { className: 'zmp-node-head-meta' }, rightMeta) : null,
		);

		// Optional note snippet
		let noteEl = node.note?.trim()
			? h('div', { className: 'zmp-node-note' }, node.note.trim())
			: null;

		// Schedule & live time-window row
		let timeBlock = null;
		if (ev.hasSchedule) {
			let badgeCls = `zmp-time-badge is-${state}`;
			let timeRow = h('div', { className: 'zmp-time-row' },
				h('span', { className: 'zmp-time-range' },
					svgIcon([
						['circle', { cx: '8', cy: '8', r: '5.6' }],
						['path', { d: 'M8 4.8v3.4l2.2 1.4' }],
					], '0 0 16 16', '1.5'),
					h('span', null, ev.rangeLabel),
				),
				ev.badgeText
					? h('span', { className: badgeCls },
						ev.isActiveNow ? h('span', { className: 'zmp-live-dot' }) : null,
						h('span', null, ev.badgeText),
					)
					: null,
			);
			timeRow.addEventListener('mousedown', (e) => e.stopPropagation());
			timeRow.addEventListener('click', (e) => {
				e.stopPropagation();
				_selectedId = node.id;
				_inspectorFocusTarget = 'time';
				renderAll();
			});

			let progressEl = null;
			if (ev.isActiveNow && typeof ev.progress === 'number') {
				progressEl = h('div', { className: 'zmp-live-track', title: `当前时段进度 ${Math.round(ev.progress * 100)}%` },
					h('div', { className: 'zmp-live-fill', style: { width: `${Math.max(4, Math.round(ev.progress * 100))}%` } })
				);
			}
			timeBlock = h('div', { className: 'zmp-time-block' }, timeRow, progressEl);
		}

		// Linked Zotero documents row
		let docsBlock = null;
		if (node.docs?.length) {
			let visibleDocs = node.docs.slice(0, 3);
			let docEls = visibleDocs.map(doc => {
				let chip = h('button', {
					type: 'button',
					className: 'zmp-doc-chip',
					title: `点击快速打开文档：${doc.title}`,
				},
					h('span', { className: 'zmp-doc-fmt' }, doc.format || 'DOC'),
					h('span', { className: 'zmp-doc-name' }, doc.title),
					h('span', { className: 'zmp-doc-jump' }, '↗'),
				);
				chip.addEventListener('mousedown', (e) => e.stopPropagation());
				chip.addEventListener('click', (e) => {
					e.stopPropagation();
					void jumpToDoc(doc.key);
				});
				return chip;
			});
			if (node.docs.length > 3) {
				let moreBtn = h('button', {
					type: 'button',
					className: 'zmp-doc-more',
					title: '在右侧查看全部关联文档',
				}, `+${node.docs.length - 3}`);
				moreBtn.addEventListener('mousedown', (e) => e.stopPropagation());
				moreBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					_selectedId = node.id;
					_inspectorFocusTarget = 'docs';
					renderAll();
				});
				docEls.push(moreBtn);
			}
			docsBlock = h('div', { className: 'zmp-docs-row' }, docEls);
		}

		// Floating hover quick actions (top-right)
		let docQuickBtn = h('button', {
			type: 'button',
			className: 'zmp-qbtn',
			title: '关联 Zotero 文档',
		}, svgIcon([
			['path', { d: 'M5.5 2.5h4.5l3 3v8a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z' }],
			['path', { d: 'M9.8 2.5v3h3' }],
		]));
		docQuickBtn.addEventListener('mousedown', (e) => e.stopPropagation());
		docQuickBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			_selectedId = node.id;
			_inspectorFocusTarget = 'docs';
			renderAll();
		});

		let timeQuickBtn = h('button', {
			type: 'button',
			className: 'zmp-qbtn',
			title: '设置日期与时间段',
		}, svgIcon([
			['circle', { cx: '8', cy: '8', r: '5.5' }],
			['path', { d: 'M8 4.8v3.3l2.2 1.4' }],
		]));
		timeQuickBtn.addEventListener('mousedown', (e) => e.stopPropagation());
		timeQuickBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			_selectedId = node.id;
			_inspectorFocusTarget = 'time';
			renderAll();
		});

		let quickBar = h('div', { className: 'zmp-node-quickbar' }, timeQuickBtn, docQuickBtn);

		// Right-edge fission '+' handle
		let fissionBtn = h('button', {
			type: 'button',
			className: 'zmp-fission-btn',
			title: '裂变子计划 (Tab)',
		}, svgIcon([['path', { d: 'M8 3.6v8.8M3.6 8h8.8' }]], '0 0 16 16', '2'));
		fissionBtn.addEventListener('mousedown', (e) => e.stopPropagation());
		fissionBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			void fissionChild(node.id);
		});

		let cardEl = h('div', {
			className: cls,
			dataset: { nodeId: node.id, state },
			style: {
				left: `${node.x}px`,
				top: `${node.y}px`,
			},
		},
			ev.isActiveNow ? h('div', { className: 'zmp-live-halo', 'aria-hidden': 'true' }) : null,
			h('div', { className: 'zmp-node-body' },
				headerRow,
				noteEl,
				timeBlock,
				docsBlock,
			),
			quickBar,
			fissionBtn,
		);

		cardEl.addEventListener('mousedown', (e) => onNodeMouseDown(e, node));
		return cardEl;
	}

	function renderEdges(visibleNodes = null, evalMap = null) {
		if (!_edgesSvgEl || !_store) return;
		let nodes = visibleNodes || getVisibleNodes();
		let nodeMap = new Map(nodes.map(n => [n.id, n]));
		let now = Date.now();
		let frag = document.createDocumentFragment();

		for (let child of nodes) {
			if (!child.parentId) continue;
			let parent = nodeMap.get(child.parentId);
			if (!parent) continue;

			let pEl = _nodeElMap.get(parent.id);
			let cEl = _nodeElMap.get(child.id);
			let pw = pEl?.offsetWidth || DEFAULT_W;
			let ph = pEl?.offsetHeight || DEFAULT_H;
			let cw = cEl?.offsetWidth || DEFAULT_W;
			let ch = cEl?.offsetHeight || DEFAULT_H;

			// Smart side selection if child was dragged to the left of parent
			let childIsLeft = (child.x + cw) < parent.x;
			let x1 = childIsLeft ? parent.x : (parent.x + pw);
			let y1 = parent.y + ph / 2;
			let x2 = childIsLeft ? (child.x + cw) : child.x;
			let y2 = child.y + ch / 2;

			let dx = Math.abs(x2 - x1);
			let bend = Math.max(44, Math.min(160, dx * 0.48));
			let cx1 = childIsLeft ? (x1 - bend) : (x1 + bend);
			let cx2 = childIsLeft ? (x2 + bend) : (x2 - bend);

			let d = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;
			let ev = evalMap?.get(child.id) || ZoteroMindPlan.evaluateNodeTime(child, now);
			let isRelatedSel = _selectedId && (child.id === _selectedId || parent.id === _selectedId);
			let edgeCls = `zmp-edge is-${ev.effectiveState}${isRelatedSel ? ' is-highlighted' : ''}`;

			frag.appendChild(svgNode('path', { class: edgeCls, d }));
			if (ev.isActiveNow) {
				frag.appendChild(svgNode('path', { class: 'zmp-edge-flow', d }));
			}
			// Subtle anchor dots
			frag.appendChild(svgNode('circle', { class: `zmp-edge-dot is-${ev.effectiveState}`, cx: x2, cy: y2, r: 3.2 }));
		}

		_edgesSvgEl.replaceChildren(frag);
	}

	// ---- Right Inspector Drawer ----

	function renderInspector() {
		if (!_inspectorEl) return;
		if (!_selectedId || !_store) {
			_inspectorEl.hidden = true;
			_inspectorEl.textContent = '';
			_inspectorFocusTarget = null;
			return;
		}
		let node = _store.nodes.find(n => n.id === _selectedId);
		if (!node) {
			_inspectorEl.hidden = true;
			_inspectorEl.textContent = '';
			return;
		}

		_inspectorEl.hidden = false;
		let now = Date.now();
		let ev = ZoteroMindPlan.evaluateNodeTime(node, now);
		let parent = node.parentId ? _store.nodes.find(n => n.id === node.parentId) : null;
		let descCount = ZoteroMindPlan.getDescendantIDs(node.id).size;

		let closeBtn = h('button', { type: 'button', className: 'zmp-icon-btn', title: '收起属性面板' },
			svgIcon([['path', { d: 'M4 4l8 8M12 4l-8 8' }]])
		);
		closeBtn.addEventListener('click', () => {
			_selectedId = null;
			renderAll();
		});

		// Title input
		let titleInput = h('input', {
			type: 'text',
			className: 'zmp-insp-title-input',
			value: node.title,
			placeholder: '计划标题…',
		});
		titleInput.addEventListener('change', () => {
			void ZoteroMindPlan.updateNode(node.id, { title: titleInput.value });
		});

		// Note textarea
		let noteInput = h('textarea', {
			className: 'zmp-insp-textarea',
			rows: '3',
			placeholder: '补充关键步骤、验收标准或备注…',
		});
		noteInput.value = node.note || '';
		noteInput.addEventListener('change', () => {
			void ZoteroMindPlan.updateNode(node.id, { note: noteInput.value });
		});

		// Status pills
		const statusOptions = [
			{ id: 'todo', label: '计划中' },
			{ id: 'in_progress', label: '进行中' },
			{ id: 'done', label: '已完成' },
			{ id: 'paused', label: '已暂停' },
		];
		let statusPills = statusOptions.map(opt => {
			let btn = h('button', {
				type: 'button',
				className: `zmp-status-opt is-${opt.id}${node.status === opt.id ? ' is-selected' : ''}`,
			},
				h('span', { className: 'zmp-status-dot' }),
				opt.label,
			);
			btn.addEventListener('click', () => {
				void ZoteroMindPlan.updateNode(node.id, { status: opt.id });
			});
			return btn;
		});

		// Schedule controls
		let sched = node.schedule || { date: '', startTime: '', endTime: '', endDate: '' };
		let dateInp = h('input', { type: 'date', className: 'zmp-insp-input', value: sched.date || '' });
		let endDateInp = h('input', { type: 'date', className: 'zmp-insp-input', value: sched.endDate || '' });
		let startTimeInp = h('input', { type: 'time', className: 'zmp-insp-input', value: sched.startTime || '' });
		let endTimeInp = h('input', { type: 'time', className: 'zmp-insp-input', value: sched.endTime || '' });

		const commitSchedule = () => {
			let nextSched = {
				date: dateInp.value || '',
				endDate: endDateInp.value || '',
				startTime: startTimeInp.value || '',
				endTime: endTimeInp.value || '',
			};
			// If user picked a time without picking date yet, default date to today
			if (!nextSched.date && (nextSched.startTime || nextSched.endTime)) {
				let d = new Date();
				let p = (n) => n < 10 ? `0${n}` : String(n);
				nextSched.date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
			}
			void ZoteroMindPlan.updateNode(node.id, { schedule: nextSched });
		};
		dateInp.addEventListener('change', commitSchedule);
		endDateInp.addEventListener('change', commitSchedule);
		startTimeInp.addEventListener('change', commitSchedule);
		endTimeInp.addEventListener('change', commitSchedule);

		const pad2 = (n) => (n < 10 ? `0${n}` : String(n));
		const fmtDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
		const fmtTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

		let presetNowBtn = h('button', { type: 'button', className: 'zmp-mini-pill' }, '此刻起 1h');
		presetNowBtn.addEventListener('click', () => {
			let s = new Date();
			let e = new Date(s.getTime() + 60 * 60 * 1000);
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: fmtDate(s), endDate: fmtDate(e) !== fmtDate(s) ? fmtDate(e) : '', startTime: fmtTime(s), endTime: fmtTime(e) },
			});
		});

		let presetTodayBtn = h('button', { type: 'button', className: 'zmp-mini-pill' }, '今天');
		presetTodayBtn.addEventListener('click', () => {
			let d = new Date();
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: fmtDate(d), endDate: '', startTime: '', endTime: '' },
			});
		});

		let presetTomorrowBtn = h('button', { type: 'button', className: 'zmp-mini-pill' }, '明天');
		presetTomorrowBtn.addEventListener('click', () => {
			let d = new Date();
			d.setDate(d.getDate() + 1);
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: fmtDate(d), endDate: '', startTime: '09:00', endTime: '18:00' },
			});
		});

		let presetClearBtn = h('button', { type: 'button', className: 'zmp-mini-pill is-muted' }, '清除');
		presetClearBtn.addEventListener('click', () => {
			void ZoteroMindPlan.updateNode(node.id, {
				schedule: { date: '', endDate: '', startTime: '', endTime: '' },
			});
		});

		let liveBanner = null;
		if (ev.isActiveNow) {
			liveBanner = h('div', { className: 'zmp-insp-banner is-active-now' },
				h('span', { className: 'zmp-live-dot' }),
				h('span', null, `当前处于计划时间范围内 · ${ev.badgeText}`),
			);
		}
		else if (ev.isOverdue) {
			liveBanner = h('div', { className: 'zmp-insp-banner is-overdue' },
				h('span', null, `已超过截止时间 · ${ev.badgeText}`),
			);
		}

		// Linked documents section
		let docSearchInp = h('input', {
			type: 'text',
			className: 'zmp-insp-input',
			placeholder: '搜索 Zotero 文档或笔记并关联…',
			spellcheck: 'false',
		});
		let docResultsEl = h('div', { className: 'zmp-doc-results', hidden: true });

		const runDocSearch = async (q) => {
			let list = await ZoteroMindPlan.searchDocuments(q, 10);
			let linkedKeys = new Set((node.docs || []).map(d => d.key));
			let items = list.filter(item => !linkedKeys.has(item.key));
			if (!items.length) {
				docResultsEl.replaceChildren(h('div', { className: 'zmp-doc-results-empty' }, '未找到可关联的文档'));
				docResultsEl.hidden = false;
				return;
			}
			let rows = items.map(item => {
				let row = h('button', { type: 'button', className: 'zmp-doc-result-row' },
					h('span', { className: 'zmp-doc-fmt' }, item.format || 'DOC'),
					h('div', { className: 'zmp-doc-result-meta' },
						h('div', { className: 'zmp-doc-result-title' }, item.title),
						item.path ? h('div', { className: 'zmp-doc-result-path' }, item.path) : null,
					),
					h('span', { className: 'zmp-doc-result-add' }, '+ 关联'),
				);
				row.addEventListener('click', async () => {
					await ZoteroMindPlan.attachDoc(node.id, item);
					docSearchInp.value = '';
					docResultsEl.hidden = true;
				});
				return row;
			});
			docResultsEl.replaceChildren(...rows);
			docResultsEl.hidden = false;
		};

		docSearchInp.addEventListener('focus', () => {
			void runDocSearch(docSearchInp.value || '');
		});
		docSearchInp.addEventListener('input', () => {
			clearTimeout(_inspectorDocSearchTimer);
			_inspectorDocSearchTimer = setTimeout(() => {
				void runDocSearch(docSearchInp.value || '');
			}, 120);
		});

		let linkedDocsList = h('div', { className: 'zmp-insp-docs-list' });
		if (node.docs?.length) {
			for (let d of node.docs) {
				let openBtn = h('button', {
					type: 'button',
					className: 'zmp-insp-doc-open',
					title: `快速打开：${d.title}`,
				},
					h('span', { className: 'zmp-doc-fmt' }, d.format || 'DOC'),
					h('span', { className: 'zmp-insp-doc-title' }, d.title),
					h('span', { className: 'zmp-doc-jump' }, '↗'),
				);
				openBtn.addEventListener('click', () => void jumpToDoc(d.key));

				let rmBtn = h('button', { type: 'button', className: 'zmp-insp-doc-rm', title: '取消关联' }, '×');
				rmBtn.addEventListener('click', () => void ZoteroMindPlan.detachDoc(node.id, d.key));

				linkedDocsList.appendChild(h('div', { className: 'zmp-insp-doc-item' }, openBtn, rmBtn));
			}
		}
		else {
			linkedDocsList.appendChild(h('div', { className: 'zmp-insp-empty-hint' }, '暂未关联文档，点击上方输入框搜索添加'));
		}

		// Actions footer
		let addChildBtn = h('button', { type: 'button', className: 'zmp-primary-btn zmp-full-btn' },
			svgIcon([['path', { d: 'M8 3.2v9.6M3.2 8h9.6' }]]),
			h('span', null, '裂变子计划 (Tab)')
		);
		addChildBtn.addEventListener('click', () => void fissionChild(node.id));

		let addSiblingBtn = h('button', { type: 'button', className: 'zmp-ghost-btn zmp-full-btn' }, '新建同级计划 (Enter)');
		addSiblingBtn.addEventListener('click', () => void createSibling(node.id));

		let delLabel = descCount > 0 ? `删除计划及 ${descCount} 个子计划` : '删除此计划';
		let delBtn = h('button', { type: 'button', className: 'zmp-danger-btn zmp-full-btn' }, delLabel);
		delBtn.addEventListener('click', async () => {
			if (descCount > 0 && !window.confirm(`确定删除「${node.title}」及其下属 ${descCount} 个子计划吗？`)) {
				return;
			}
			_selectedId = parent?.id || null;
			await ZoteroMindPlan.deleteNode(node.id, true);
		});

		let parentJumpBtn = parent
			? h('button', { type: 'button', className: 'zmp-insp-crumb' }, `父计划：${parent.title}`)
			: h('span', { className: 'zmp-insp-crumb is-root' }, '根计划');
		if (parent) {
			parentJumpBtn.addEventListener('click', () => {
				_selectedId = parent.id;
				renderAll();
				focusNode(parent.id);
			});
		}

		let effMeta = STATUS_META[ev.effectiveState] || STATUS_META.todo;

		_inspectorEl.replaceChildren(
			h('div', { className: 'zmp-insp-head' },
				h('div', { className: 'zmp-insp-head-left' },
					parentJumpBtn,
					h('span', { className: `zmp-insp-state-pill is-${ev.effectiveState}` }, effMeta.label),
				),
				closeBtn,
			),
			h('div', { className: 'zmp-insp-scroll' },
				h('div', { className: 'zmp-insp-sec' },
					titleInput,
					noteInput,
				),
				h('div', { className: 'zmp-insp-sec' },
					h('div', { className: 'zmp-insp-label' }, '计划状态'),
					h('div', { className: 'zmp-status-grid' }, statusPills),
				),
				h('div', { className: 'zmp-insp-sec' },
					h('div', { className: 'zmp-insp-label-row' },
						h('span', { className: 'zmp-insp-label' }, '日期与时间段'),
						h('div', { className: 'zmp-preset-row' }, presetNowBtn, presetTodayBtn, presetTomorrowBtn, presetClearBtn),
					),
					liveBanner,
					h('div', { className: 'zmp-time-grid' },
						h('label', { className: 'zmp-field' },
							h('span', { className: 'zmp-field-lbl' }, '开始 / 截止日期'),
							dateInp,
						),
						h('label', { className: 'zmp-field' },
							h('span', { className: 'zmp-field-lbl' }, '跨日结束 (可选)'),
							endDateInp,
						),
						h('label', { className: 'zmp-field' },
							h('span', { className: 'zmp-field-lbl' }, '开始时间'),
							startTimeInp,
						),
						h('label', { className: 'zmp-field' },
							h('span', { className: 'zmp-field-lbl' }, '结束 / 截止时间'),
							endTimeInp,
						),
					),
				),
				h('div', { className: 'zmp-insp-sec' },
					h('div', { className: 'zmp-insp-label' }, `关联文档 (${node.docs?.length || 0})`),
					docSearchInp,
					docResultsEl,
					linkedDocsList,
				),
				h('div', { className: 'zmp-insp-sec zmp-insp-actions-sec' },
					addChildBtn,
					addSiblingBtn,
					delBtn,
				),
			),
		);

		if (_inspectorFocusTarget === 'docs') {
			_inspectorFocusTarget = null;
			setTimeout(() => docSearchInp.focus(), 20);
		}
		else if (_inspectorFocusTarget === 'time') {
			_inspectorFocusTarget = null;
			setTimeout(() => dateInp.focus(), 20);
		}
	}

	// ---- Pointer Interactions (Pan / Zoom / Drag Node / DblClick) ----

	function onStageMouseDown(e) {
		if (!_isOpen || e.button !== 0) return;
		// Ignore clicks inside inspector, HUD, empty card, or nodes (unless Space panning)
		if (e.target.closest('.zmp-inspector, .zmp-canvas-hud, .zmp-kbd-hint, .zmp-empty-card')) return;
		if (!_spaceDown && e.target.closest('.zmp-node')) return;

		cancelCameraAnim();
		_isPanning = true;
		_panStartClientX = e.clientX;
		_panStartClientY = e.clientY;
		_panMoved = false;
		_stageEl.classList.add('is-panning');
	}

	function onStageDblClick(e) {
		if (!_isOpen) return;
		if (e.target.closest('.zmp-node, .zmp-inspector, .zmp-canvas-hud, .zmp-kbd-hint, .zmp-empty-card')) return;
		let w = screenToWorld(e.clientX, e.clientY);
		void (async () => {
			let node = await ZoteroMindPlan.createNode({
				parentId: null,
				title: '新计划',
				x: w.x - DEFAULT_W / 2,
				y: w.y - DEFAULT_H / 2,
			});
			_store = await ZoteroMindPlan.getState();
			_selectedId = node.id;
			_editingId = node.id;
			renderAll();
		})();
	}

	function onNodeMouseDown(e, node) {
		if (!_isOpen || e.button !== 0 || _spaceDown) return;
		if (e.target.closest('button, input, textarea, select')) return;
		e.stopPropagation();

		cancelCameraAnim();
		let moveSubtree = !e.shiftKey;
		let subtreeIds = moveSubtree ? [node.id, ...ZoteroMindPlan.getDescendantIDs(node.id)] : [node.id];
		let origins = new Map();
		let els = new Map();
		for (let id of subtreeIds) {
			let n = _store.nodes.find(x => x.id === id);
			if (n) origins.set(id, { x: n.x, y: n.y, node: n });
			let el = _nodeElMap.get(id);
			if (el) els.set(id, el);
		}
		_dragState = {
			id: node.id,
			startClientX: e.clientX,
			startClientY: e.clientY,
			lastDx: 0,
			lastDy: 0,
			moved: false,
			moveSubtree,
			subtreeIds,
			origins,
			els,
		};
	}

	function onWindowMouseMove(e) {
		if (!_isOpen) return;
		if (_dragState) {
			let rawDx = e.clientX - _dragState.startClientX;
			let rawDy = e.clientY - _dragState.startClientY;
			if (!_dragState.moved && Math.hypot(rawDx, rawDy) < 4) return;
			_dragState.moved = true;
			let wDx = Math.round(rawDx / _zoom);
			let wDy = Math.round(rawDy / _zoom);
			_dragState.lastDx = wDx;
			_dragState.lastDy = wDy;

			for (let [id, orig] of _dragState.origins.entries()) {
				let nx = orig.x + wDx;
				let ny = orig.y + wDy;
				orig.node.x = nx;
				orig.node.y = ny;
				let el = _dragState.els.get(id);
				if (el) {
					el.style.left = `${nx}px`;
					el.style.top = `${ny}px`;
					el.classList.add('is-dragging');
				}
			}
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
			_dragState = null;
			for (let el of st.els.values()) el.classList.remove('is-dragging');
			if (st.moved) {
				// Restore origins briefly? No, node.x/y already mutated on live _store objects — persist cleanly!
				void ZoteroMindPlan.updateNode(st.id, { x: st.origins.get(st.id).node.x, y: st.origins.get(st.id).node.y }, { silent: true });
			}
			else {
				if (_selectedId !== st.id) {
					_selectedId = st.id;
					renderAll();
				}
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
		// Allow native scrolling inside inspector
		if (e.target.closest('.zmp-inspector')) return;
		e.preventDefault();
		let speed = e.ctrlKey ? 0.01 : 0.0024;
		let delta = Math.max(-160, Math.min(160, e.deltaY));
		let factor = Math.exp(-delta * speed);
		zoomBy(factor, e.clientX, e.clientY);
	}

	// ---- Keyboard Shortcuts (incl. Command+W close) ----

	function onKeyDown(e) {
		if (!_isOpen) return;
		if (e.isComposing) return;

		let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;

		// Command+W ALWAYS closes "我的计划" board cleanly (even when focused in an input)
		if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyW') {
			e.preventDefault();
			e.stopPropagation();
			close();
			return;
		}

		let target = e.target;
		let tag = target?.localName?.toLowerCase?.() || '';
		let inEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;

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

		if (e.key === 'Escape') {
			if (_editingId) return; // handled by inline input
			e.preventDefault();
			e.stopPropagation();
			if (_selectedId) {
				_selectedId = null;
				renderAll();
			}
			else {
				close();
			}
			return;
		}

		if (inEditable) return;

		// Zoom shortcuts: Cmd/Ctrl + = / - / 0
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

		// Mind-map fission shortcuts when a node is selected
		if (_selectedId) {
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
				_editingId = _selectedId;
				renderCanvas();
				return;
			}
			if (e.key === 'Backspace' || e.key === 'Delete') {
				e.preventDefault();
				e.stopPropagation();
				let node = _store?.nodes?.find(n => n.id === _selectedId);
				if (node) {
					let desc = ZoteroMindPlan.getDescendantIDs(node.id).size;
					if (desc > 0 && !window.confirm(`确定删除「${node.title}」及其下属 ${desc} 个子计划吗？`)) {
						return;
					}
					let nextSel = node.parentId || null;
					_selectedId = nextSel;
					void ZoteroMindPlan.deleteNode(node.id, true);
				}
			}
		}
	}

	function onKeyUp(e) {
		if (e.code === 'Space' && _spaceDown) {
			_spaceDown = false;
			_stageEl?.classList.remove('is-space-pan');
		}
	}

	// ---- Lifecycle ----

	async function open() {
		// Close Knowledge Graph if it happens to be open so overlays don't stack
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
		renderAll();

		// If first open with nodes and default origin, auto-fit gently
		if (_store.nodes.length && _camX === 0 && _camY === 0 && _zoom === 1) {
			requestAnimationFrame(() => fitToAll(false));
		}

		// Live 15-second ticker for active time-range countdown, progress bar & overdue auto-detection
		if (_tickTimer) clearInterval(_tickTimer);
		_tickTimer = setInterval(() => {
			if (_isOpen && !_dragState && !_editingId) {
				renderTopbarMeta();
				renderCanvas();
				if (_selectedId && !_inspectorEl?.contains(document.activeElement)) {
					renderInspector();
				}
			}
		}, 15000);
	}

	function close() {
		if (!_isOpen) return;
		_isOpen = false;
		_editingId = null;
		_dragState = null;
		_isPanning = false;
		cancelCameraAnim();
		if (_tickTimer) {
			clearInterval(_tickTimer);
			_tickTimer = null;
		}
		if (_rootEl) _rootEl.hidden = true;
		void ZoteroMindPlan.persistNow(false);
	}

	function toggle() {
		if (_isOpen) close();
		else void open();
	}

	return {
		open,
		close,
		toggle,
		get isOpen() { return _isOpen; },
	};
})();
