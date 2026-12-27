/* global Zotero, ZoteroMindGraph, ZoteroPane */
'use strict';

/**
 * ZoteroMindGraphView — Editorial Atlas & Dark Nebula Knowledge Graph (Cmd+G)
 *
 * Pure DOM + HTML5 Canvas interactive graph visualization (zero innerHTML).
 * Features:
 *   - Dual visual aesthetic: Warm-Stone Editorial Atlas (light, Connected Papers + InfraNodus)
 *     & Dark Nebula (dark, Obsidian + Cosmograph), live-synced to system color scheme
 *   - Two layout modes with smooth ease-out morphing:
 *       1) Clustered ForceAtlas2-inspired islands (degree-weighted repulsion, soft convex hulls,
 *          headless pre-warm convergence + auto fit-to-view)
 *       2) Structured Domain Map (deterministic proportional spatial zones + golden-angle radial layout)
 *   - Collision-free domain palette with interactive floating Domain Legend
 *   - Whisper-quiet curved Bezier edges by default; instant 1-Hop Ego Spotlight on hover/select
 *   - Priority-ordered LOD labels + strict 2D AABB collision culling + paper halo + date-prefix toggle
 *   - Click node -> right inspector drawer (incoming/outgoing edges, snippets, jump, delete)
 *   - Double-click node -> open document/note directly in Reader
 */
var ZoteroMindGraphView = window.ZoteroMindGraphView = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	// Curated, collision-free organic editorial (light) & Modus Vivendi luminous (dark) domain palette
	const DOMAIN_PALETTE = [
		{ editorial: '#D97757', nebula: '#ff9e64', tint: 'rgba(217,119,87,0.085)', tintDark: 'rgba(255,158,100,0.08)', stroke: 'rgba(217,119,87,0.23)', strokeDark: 'rgba(255,158,100,0.24)' },
		{ editorial: '#3987E5', nebula: '#79a8ff', tint: 'rgba(57,135,229,0.08)',  tintDark: 'rgba(121,168,255,0.075)', stroke: 'rgba(57,135,229,0.22)', strokeDark: 'rgba(121,168,255,0.24)' },
		{ editorial: '#5E8A6A', nebula: '#00c06f', tint: 'rgba(94,138,106,0.085)', tintDark: 'rgba(0,192,111,0.07)', stroke: 'rgba(94,138,106,0.23)', strokeDark: 'rgba(0,192,111,0.22)' },
		{ editorial: '#B85D7F', nebula: '#feacd0', tint: 'rgba(184,93,127,0.085)', tintDark: 'rgba(254,172,208,0.07)', stroke: 'rgba(184,93,127,0.23)', strokeDark: 'rgba(254,172,208,0.22)' },
		{ editorial: '#C88A2E', nebula: '#fec43f', tint: 'rgba(200,138,46,0.08)',  tintDark: 'rgba(254,196,63,0.07)', stroke: 'rgba(200,138,46,0.22)', strokeDark: 'rgba(254,196,63,0.22)' },
		{ editorial: '#2E8B8B', nebula: '#00d3d0', tint: 'rgba(46,139,139,0.08)',  tintDark: 'rgba(0,211,208,0.07)', stroke: 'rgba(46,139,139,0.22)', strokeDark: 'rgba(0,211,208,0.22)' },
		{ editorial: '#6366B8', nebula: '#b6a0ff', tint: 'rgba(99,102,184,0.08)',  tintDark: 'rgba(182,160,255,0.075)', stroke: 'rgba(99,102,184,0.22)', strokeDark: 'rgba(182,160,255,0.24)' },
		{ editorial: '#8A7E72', nebula: '#a6a6a6', tint: 'rgba(138,126,114,0.075)', tintDark: 'rgba(166,166,166,0.07)', stroke: 'rgba(138,126,114,0.20)', strokeDark: 'rgba(166,166,166,0.22)' },
		{ editorial: '#C96852', nebula: '#ff5f59', tint: 'rgba(201,104,82,0.08)',  tintDark: 'rgba(255,95,89,0.07)', stroke: 'rgba(201,104,82,0.22)', strokeDark: 'rgba(255,95,89,0.22)' },
		{ editorial: '#4A7C59', nebula: '#6ae4b9', tint: 'rgba(74,124,89,0.08)',   tintDark: 'rgba(106,228,185,0.07)', stroke: 'rgba(74,124,89,0.22)', strokeDark: 'rgba(106,228,185,0.22)' },
	];

	const NOTE_STYLE = {
		editorial: '#C88A2E',
		nebula: '#fec43f',
		tint: 'rgba(200,138,46,0.08)',
		tintDark: 'rgba(254,196,63,0.07)',
		stroke: 'rgba(200,138,46,0.22)',
		strokeDark: 'rgba(254,196,63,0.22)',
	};

	const OTHER_DOMAIN = '其他';

	let _rootEl = null;
	let _canvas = null;
	let _ctx = null;
	let _inspectorEl = null;
	let _statsEl = null;
	let _filterBarEl = null;
	let _searchInput = null;
	let _connectedOnlyBtn = null;
	let _hullsBtn = null;
	let _stripDateBtn = null;
	let _layoutClusteredBtn = null;
	let _layoutStructuredBtn = null;
	let _legendEl = null;
	let _zoomValEl = null;
	let _emptyHintEl = null;

	let _isOpen = false;
	let _rafID = 0;
	let _morphRafID = 0;
	let _camRafID = 0;
	let _data = null; // { nodes, relations, categories }
	let _simNodes = [];
	let _simNodeMap = new Map();
	let _simEdges = [];
	let _catMap = new Map();
	let _domainStyles = new Map(); // domain -> { label, count, style, anchor }
	let _domainList = []; // sorted by count desc

	// View options
	let _activeCategory = 'all';
	let _activeDomain = null;
	let _searchQuery = '';
	let _connectedOnly = true;
	let _layoutMode = 'clustered'; // 'clustered' | 'structured'
	let _showHulls = true;
	let _stripDate = true;

	// Camera state
	let _camX = 0;
	let _camY = 0;
	let _zoom = 1;
	let _width = 1000;
	let _height = 700;

	// Interaction state
	let _hoverNode = null;
	let _selectedNode = null;
	let _dragNode = null;
	let _isPanning = false;
	let _panStartX = 0;
	let _panStartY = 0;
	let _panMoved = false;
	let _lastClickNode = null;
	let _lastClickAt = 0;
	let _alpha = 0;
	let _modalEl = null;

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
				else if (v === true) el.setAttribute(k, k);
				else el.setAttribute(k, String(v));
			}
		}
		for (let c of children) {
			if (c === null || c === undefined || c === false) continue;
			if (Array.isArray(c)) {
				for (let sub of c) {
					if (sub !== null && sub !== undefined && sub !== false) {
						el.appendChild(typeof sub === 'string' || typeof sub === 'number' ? document.createTextNode(String(sub)) : sub);
					}
				}
			}
			else {
				el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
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

	function isDark() {
		return !!window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
	}

	function cleanTitle(title) {
		let s = String(title || '').trim();
		if (_stripDate) {
			s = s.replace(/^\d{4}-\d{2}-\d{2}\s+/, '');
		}
		return s || String(title || '');
	}

	function mulberry32(seed) {
		let a = seed >>> 0;
		return function () {
			a = (a + 0x6D2B79F5) | 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	// Convex hull (Andrew's monotone chain) for organic translucent community islands
	function convexHull(pts) {
		if (pts.length < 3) return pts;
		let p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
		const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
		let lower = [];
		for (let pt of p) {
			while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
			lower.push(pt);
		}
		let upper = [];
		for (let i = p.length - 1; i >= 0; i--) {
			let pt = p[i];
			while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
			upper.push(pt);
		}
		lower.pop();
		upper.pop();
		return lower.concat(upper);
	}

	function expandHull(hull, pad) {
		if (!hull.length) return [];
		let cx = 0;
		let cy = 0;
		for (let p of hull) {
			cx += p.x;
			cy += p.y;
		}
		cx /= hull.length;
		cy /= hull.length;
		return hull.map(p => {
			let dx = p.x - cx;
			let dy = p.y - cy;
			let d = Math.hypot(dx, dy) || 1;
			return { x: p.x + (dx / d) * pad, y: p.y + (dy / d) * pad };
		});
	}

	function drawSmoothClosedCurve(ctx, pts) {
		if (pts.length < 3) return;
		let n = pts.length;
		ctx.beginPath();
		for (let i = 0; i < n; i++) {
			let p0 = pts[i];
			let p1 = pts[(i + 1) % n];
			let mx = (p0.x + p1.x) / 2;
			let my = (p0.y + p1.y) / 2;
			if (i === 0) {
				let prev = pts[n - 1];
				ctx.moveTo((prev.x + p0.x) / 2, (prev.y + p0.y) / 2);
			}
			ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
		}
		ctx.closePath();
	}

	function updateZoomIndicator() {
		if (_zoomValEl) {
			_zoomValEl.textContent = `${Math.round(_zoom * 100)}%`;
		}
	}

	function ensureDOM() {
		if (_rootEl) return;
		_rootEl = document.getElementById('zotero-mind-graph-root');
		if (!_rootEl) {
			_rootEl = h('div', { id: 'zotero-mind-graph-root', className: 'zmg-root', hidden: true });
			(document.body || document.documentElement).appendChild(_rootEl);
		}

		let iconNode = svgIcon([
			['circle', { cx: '4', cy: '5', r: '1.8' }],
			['circle', { cx: '12.5', cy: '4', r: '1.8' }],
			['circle', { cx: '9.5', cy: '12.5', r: '2' }],
			['path', { d: 'M5.6 5.6l2.6 5.4M5.8 4.8l4.9-.6M12 5.7l-1.7 5' }],
		], '0 0 16 16', '1.45');

		_statsEl = h('span', { className: 'zmg-stats' }, '加载中…');

		// Segmented layout switcher
		_layoutClusteredBtn = h('button', {
			type: 'button',
			className: 'zmg-seg-btn is-active',
			title: 'Connected Papers 群岛力导向布局',
		}, '群岛力导向');
		_layoutStructuredBtn = h('button', {
			type: 'button',
			className: 'zmg-seg-btn',
			title: 'Litmaps 确定性领域结构分区图',
		}, '领域结构图');

		_layoutClusteredBtn.addEventListener('click', () => setLayoutMode('clustered'));
		_layoutStructuredBtn.addEventListener('click', () => setLayoutMode('structured'));

		let layoutSeg = h('div', { className: 'zmg-seg-group' }, _layoutClusteredBtn, _layoutStructuredBtn);

		_searchInput = h('input', {
			className: 'zmg-search-input',
			type: 'text',
			placeholder: '搜索节点 / 标题 / 目录…',
			spellcheck: 'false',
		});
		_searchInput.addEventListener('input', () => {
			_searchQuery = (_searchInput.value || '').trim().toLowerCase();
			draw();
		});
		_searchInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && _searchQuery) {
				let hit = _simNodes.find(n =>
					n.title.toLowerCase().includes(_searchQuery)
					|| n.path.toLowerCase().includes(_searchQuery)
					|| n.key.toLowerCase().includes(_searchQuery)
				);
				if (hit) {
					_selectedNode = hit;
					animateCameraTo(-hit.x, -hit.y, Math.max(_zoom, 1.15));
					renderInspector();
				}
			}
		});

		_hullsBtn = h('button', {
			type: 'button',
			className: `zmg-pill-btn${_showHulls ? ' is-active' : ''}`,
			title: '显示/隐藏柔和群落岛屿与域标题',
		}, '群落岛屿');
		_hullsBtn.addEventListener('click', () => {
			_showHulls = !_showHulls;
			_hullsBtn.classList.toggle('is-active', _showHulls);
			draw();
		});

		_stripDateBtn = h('button', {
			type: 'button',
			className: `zmg-pill-btn${_stripDate ? ' is-active' : ''}`,
			title: '隐藏标题前的 YYYY-MM-DD 日期前缀，让标签更清爽',
		}, '去日期前缀');
		_stripDateBtn.addEventListener('click', () => {
			_stripDate = !_stripDate;
			_stripDateBtn.classList.toggle('is-active', _stripDate);
			draw();
		});

		_connectedOnlyBtn = h('button', {
			type: 'button',
			className: `zmg-pill-btn${_connectedOnly ? ' is-active' : ''}`,
			title: '仅显示存在关联关系的节点',
		}, '仅关联节点');
		_connectedOnlyBtn.addEventListener('click', () => {
			_connectedOnly = !_connectedOnly;
			_connectedOnlyBtn.classList.toggle('is-active', _connectedOnly);
			rebuildSimulation(true);
		});

		let addBtn = h('button', { type: 'button', className: 'zmg-primary-btn' },
			svgIcon([['path', { d: 'M8 3.2v9.6M3.2 8h9.6' }]]),
			h('span', null, '新建关联')
		);
		addBtn.addEventListener('click', () => openAddRelationModal(_selectedNode?.key || ''));

		let relayoutBtn = h('button', { type: 'button', className: 'zmg-icon-btn', title: '重新布局并适应视图' },
			svgIcon([['path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.5-3.7L13 5.6' }], ['path', { d: 'M13 2.8v2.8h-2.8' }]])
		);
		relayoutBtn.addEventListener('click', () => {
			_activeDomain = null;
			renderLegend();
			rebuildSimulation(true);
		});

		let closeBtn = h('button', { type: 'button', className: 'zmg-icon-btn', title: '关闭图谱 (Esc / ⌘G)' },
			svgIcon([['path', { d: 'M4 4l8 8M12 4l-8 8' }]])
		);
		closeBtn.addEventListener('click', () => close());

		let topbar = h('div', { className: 'zmg-topbar' },
			h('div', { className: 'zmg-topbar-left' },
				h('span', { className: 'zmg-title-icon' }, iconNode),
				h('span', { className: 'zmg-title' }, '知识图谱'),
				_statsEl,
				layoutSeg,
			),
			h('div', { className: 'zmg-topbar-right' },
				h('div', { className: 'zmg-search-wrap' },
					svgIcon([['circle', { cx: '7.2', cy: '7.2', r: '4.6' }], ['path', { d: 'M10.8 10.8L14 14' }]]),
					_searchInput,
				),
				_hullsBtn,
				_stripDateBtn,
				_connectedOnlyBtn,
				addBtn,
				relayoutBtn,
				closeBtn,
			),
		);

		_filterBarEl = h('div', { className: 'zmg-filter-bar' });

		_canvas = h('canvas', { className: 'zmg-canvas' });
		_ctx = _canvas.getContext('2d');

		_emptyHintEl = h('div', { className: 'zmg-empty-hint', hidden: true },
			h('div', { className: 'zmg-empty-title' }, '暂无笔记关联'),
			h('div', { className: 'zmg-empty-sub' }, '在 PDF 批注或笔记中输入 @ 模糊引用其他文档，或点击右上角「新建关联」即可点亮你的知识图谱'),
		);

		_legendEl = h('div', { className: 'zmg-legend', hidden: true });

		// Bottom-right floating zoom & fit bar
		let zoomOutBtn = h('button', { type: 'button', className: 'zmg-hud-btn', title: '缩小' }, '−');
		zoomOutBtn.addEventListener('click', () => {
			_zoom = Math.max(0.24, _zoom * 0.84);
			updateZoomIndicator();
			draw();
		});
		_zoomValEl = h('button', { type: 'button', className: 'zmg-hud-fit', title: '适应全图视图' }, '100%');
		_zoomValEl.addEventListener('click', () => fitCamera(true));
		let zoomInBtn = h('button', { type: 'button', className: 'zmg-hud-btn', title: '放大' }, '+');
		zoomInBtn.addEventListener('click', () => {
			_zoom = Math.min(3.5, _zoom * 1.18);
			updateZoomIndicator();
			draw();
		});

		let hudControls = h('div', { className: 'zmg-hud-controls' },
			h('span', { className: 'zmg-hud-hint' }, '悬停聚焦 1-Hop · 双击打开文档'),
			h('div', { className: 'zmg-zoom-pill' }, zoomOutBtn, _zoomValEl, zoomInBtn),
		);

		_inspectorEl = h('aside', { className: 'zmg-inspector', hidden: true });

		let stage = h('div', { className: 'zmg-stage' },
			_canvas,
			_emptyHintEl,
			_legendEl,
			hudControls,
			_inspectorEl,
		);

		_rootEl.replaceChildren(topbar, _filterBarEl, stage);

		// Canvas pointer events
		_canvas.addEventListener('mousedown', onMouseDown);
		window.addEventListener('mousemove', onMouseMove);
		window.addEventListener('mouseup', onMouseUp);
		_canvas.addEventListener('wheel', onWheel, { passive: false });
		window.addEventListener('resize', resizeCanvas);
		window.addEventListener('keydown', onKeyDown, true);
		window.addEventListener('zotero-mind-graph-updated', () => {
			if (_isOpen) void loadAndRender(false);
		});
		try {
			window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
				if (_isOpen) {
					renderLegend();
					draw();
				}
			});
		}
		catch (_) {}
	}

	function resizeCanvas() {
		if (!_canvas || !_isOpen) return;
		let rect = _canvas.parentElement?.getBoundingClientRect();
		if (!rect) return;
		let dpr = window.devicePixelRatio || 1;
		_width = Math.max(300, rect.width);
		_height = Math.max(240, rect.height);
		_canvas.width = Math.round(_width * dpr);
		_canvas.height = Math.round(_height * dpr);
		_ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
		draw();
	}

	function worldToScreen(wx, wy) {
		return {
			x: _width / 2 + (wx + _camX) * _zoom,
			y: _height / 2 + (wy + _camY) * _zoom,
		};
	}

	function screenToWorld(sx, sy) {
		return {
			x: (sx - _width / 2) / _zoom - _camX,
			y: (sy - _height / 2) / _zoom - _camY,
		};
	}

	function fitCamera(animate = false) {
		if (!_simNodes.length) {
			_camX = 0;
			_camY = 0;
			_zoom = 1;
			updateZoomIndicator();
			draw();
			return;
		}
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		for (let n of _simNodes) {
			if (n.x < minX) minX = n.x;
			if (n.x > maxX) maxX = n.x;
			if (n.y < minY) minY = n.y;
			if (n.y > maxY) maxY = n.y;
		}
		let rightReserve = (_selectedNode && !_inspectorEl?.hidden) ? 310 : 0;
		let availW = Math.max(280, _width - rightReserve);
		let availH = Math.max(240, _height - 36);
		let spanW = Math.max(200, maxX - minX + 180);
		let spanH = Math.max(200, maxY - minY + 170);
		let targetZoom = Math.max(0.32, Math.min(1.22, Math.min(availW / spanW, availH / spanH) * 0.92));
		let targetX = -(minX + maxX) / 2 - (rightReserve / 2) / targetZoom;
		let targetY = -(minY + maxY) / 2;

		if (animate) {
			animateCameraTo(targetX, targetY, targetZoom);
		}
		else {
			cancelAnimationFrame(_camRafID);
			_camX = targetX;
			_camY = targetY;
			_zoom = targetZoom;
			updateZoomIndicator();
			draw();
		}
	}

	function animateCameraTo(tx, ty, tz) {
		cancelAnimationFrame(_camRafID);
		let sx = _camX;
		let sy = _camY;
		let sz = _zoom;
		let t = 0;
		const tick = () => {
			if (!_isOpen) return;
			t = Math.min(1, t + 0.11);
			let ease = 1 - Math.pow(1 - t, 3);
			_camX = sx + (tx - sx) * ease;
			_camY = sy + (ty - sy) * ease;
			_zoom = sz + (tz - sz) * ease;
			updateZoomIndicator();
			draw();
			if (t < 1) {
				_camRafID = requestAnimationFrame(tick);
			}
		};
		_camRafID = requestAnimationFrame(tick);
	}

	function pickNode(sx, sy) {
		let w = screenToWorld(sx, sy);
		// Check high-degree nodes first (matches visual z-order)
		for (let i = _simNodes.length - 1; i >= 0; i--) {
			let n = _simNodes[i];
			let dx = w.x - n.x;
			let dy = w.y - n.y;
			let r = n.radius + 6 / Math.max(0.45, _zoom);
			if (dx * dx + dy * dy <= r * r) return n;
		}
		return null;
	}

	function onMouseDown(e) {
		if (e.button !== 0 || !_isOpen) return;
		cancelAnimationFrame(_camRafID);
		let rect = _canvas.getBoundingClientRect();
		let sx = e.clientX - rect.left;
		let sy = e.clientY - rect.top;
		let hit = pickNode(sx, sy);
		_panMoved = false;
		if (hit) {
			_dragNode = hit;
			_dragNode.fx = _dragNode.x;
			_dragNode.fy = _dragNode.y;
			if (_layoutMode === 'clustered') {
				_alpha = Math.max(_alpha, 0.22);
				kickLoop();
			}
		}
		else {
			_isPanning = true;
			_panStartX = e.clientX;
			_panStartY = e.clientY;
			_canvas.style.cursor = 'grabbing';
		}
	}

	function onMouseMove(e) {
		if (!_isOpen || !_canvas) return;
		let rect = _canvas.getBoundingClientRect();
		let sx = e.clientX - rect.left;
		let sy = e.clientY - rect.top;

		if (_dragNode) {
			let w = screenToWorld(sx, sy);
			_dragNode.fx = w.x;
			_dragNode.fy = w.y;
			_dragNode.x = w.x;
			_dragNode.y = w.y;
			if (_layoutMode === 'clustered') {
				_dragNode.posClustered = { x: w.x, y: w.y };
				_alpha = Math.max(_alpha, 0.16);
				kickLoop();
			}
			else {
				_dragNode.posStructured = { x: w.x, y: w.y };
				draw();
			}
			_panMoved = true;
			return;
		}
		if (_isPanning) {
			let dx = e.clientX - _panStartX;
			let dy = e.clientY - _panStartY;
			if (Math.abs(dx) > 2 || Math.abs(dy) > 2) _panMoved = true;
			_panStartX = e.clientX;
			_panStartY = e.clientY;
			_camX += dx / _zoom;
			_camY += dy / _zoom;
			draw();
			return;
		}

		let hit = pickNode(sx, sy);
		if (hit !== _hoverNode) {
			_hoverNode = hit;
			_canvas.style.cursor = hit ? 'pointer' : 'grab';
			draw();
		}
	}

	function onMouseUp(e) {
		if (!_isOpen) return;
		if (_dragNode) {
			let clicked = _dragNode;
			_dragNode.fx = null;
			_dragNode.fy = null;
			_dragNode = null;
			if (!_panMoved) {
				let now = Date.now();
				if (_lastClickNode === clicked && now - _lastClickAt < 340) {
					void openDocument(clicked.key);
					return;
				}
				_lastClickNode = clicked;
				_lastClickAt = now;
				_selectedNode = clicked;
				renderInspector();
				draw();
			}
			return;
		}
		if (_isPanning) {
			_isPanning = false;
			_canvas.style.cursor = _hoverNode ? 'pointer' : 'grab';
			if (!_panMoved && e.target === _canvas) {
				let changed = !!_selectedNode || !!_activeDomain;
				_selectedNode = null;
				_activeDomain = null;
				if (changed) {
					renderLegend();
					renderInspector();
					draw();
				}
			}
		}
	}

	function onWheel(e) {
		e.preventDefault();
		cancelAnimationFrame(_camRafID);
		let rect = _canvas.getBoundingClientRect();
		let sx = e.clientX - rect.left;
		let sy = e.clientY - rect.top;
		let before = screenToWorld(sx, sy);
		let factor = e.deltaY < 0 ? 1.1 : 0.91;
		_zoom = Math.max(0.24, Math.min(3.5, _zoom * factor));
		let after = screenToWorld(sx, sy);
		_camX += after.x - before.x;
		_camY += after.y - before.y;
		updateZoomIndicator();
		draw();
	}

	function onKeyDown(e) {
		if (!_isOpen) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			if (_modalEl) {
				_modalEl.remove();
				_modalEl = null;
			}
			else if (_selectedNode) {
				_selectedNode = null;
				renderInspector();
				draw();
			}
			else if (_activeDomain) {
				_activeDomain = null;
				renderLegend();
				draw();
			}
			else {
				close();
			}
		}
	}

	async function openDocument(key) {
		close();
		await ZoteroMindGraph?.openItemByKey?.(key);
	}

	function setLayoutMode(nextMode) {
		if (_layoutMode === nextMode) return;
		_layoutMode = nextMode;
		_layoutClusteredBtn?.classList.toggle('is-active', _layoutMode === 'clustered');
		_layoutStructuredBtn?.classList.toggle('is-active', _layoutMode === 'structured');
		if (!_simNodes.length) return;

		// Smooth ease-out morph between clustered islands and structured domain zones
		cancelAnimationFrame(_rafID);
		_rafID = 0;
		_alpha = 0;
		cancelAnimationFrame(_morphRafID);

		let fromPos = new Map(_simNodes.map(n => [n.key, { x: n.x, y: n.y }]));
		let toPos = new Map(_simNodes.map(n => [
			n.key,
			_layoutMode === 'clustered' ? n.posClustered : n.posStructured,
		]));

		// Compute target camera fit for destination positions
		let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		for (let p of toPos.values()) {
			if (p.x < minX) minX = p.x;
			if (p.x > maxX) maxX = p.x;
			if (p.y < minY) minY = p.y;
			if (p.y > maxY) maxY = p.y;
		}
		let rightReserve = (_selectedNode && !_inspectorEl?.hidden) ? 310 : 0;
		let availW = Math.max(280, _width - rightReserve);
		let availH = Math.max(240, _height - 36);
		let targetZoom = Math.max(0.32, Math.min(1.22, Math.min(availW / Math.max(200, maxX - minX + 180), availH / Math.max(200, maxY - minY + 170)) * 0.92));
		let targetCamX = -(minX + maxX) / 2 - (rightReserve / 2) / targetZoom;
		let targetCamY = -(minY + maxY) / 2;

		let startCamX = _camX;
		let startCamY = _camY;
		let startZoom = _zoom;
		let t = 0;
		const tick = () => {
			if (!_isOpen) return;
			t = Math.min(1, t + 0.075);
			let ease = 1 - Math.pow(1 - t, 3);
			for (let n of _simNodes) {
				let a = fromPos.get(n.key);
				let b = toPos.get(n.key);
				n.x = a.x + (b.x - a.x) * ease;
				n.y = a.y + (b.y - a.y) * ease;
			}
			_camX = startCamX + (targetCamX - startCamX) * ease;
			_camY = startCamY + (targetCamY - startCamY) * ease;
			_zoom = startZoom + (targetZoom - startZoom) * ease;
			updateZoomIndicator();
			draw();
			if (t < 1) {
				_morphRafID = requestAnimationFrame(tick);
			}
		};
		_morphRafID = requestAnimationFrame(tick);
	}

	async function loadAndRender(resetCamera = false) {
		if (!ZoteroMindGraph) return;
		_data = await ZoteroMindGraph.getGraphData();
		_catMap = new Map(_data.categories.map(c => [c.id, c]));
		renderFilterBar();
		rebuildSimulation(resetCamera);
		if (_selectedNode) {
			let updated = _simNodeMap.get(_selectedNode.key) || null;
			_selectedNode = updated;
			renderInspector();
		}
	}

	function renderFilterBar() {
		if (!_filterBarEl || !_data) return;
		_filterBarEl.textContent = '';

		let nodeKeySet = new Set(_data.nodes.map(n => n.key));
		let liveRelations = _data.relations.filter(r => nodeKeySet.has(r.sourceKey) && nodeKeySet.has(r.targetKey));
		let countByType = new Map();
		for (let r of liveRelations) {
			countByType.set(r.type, (countByType.get(r.type) || 0) + 1);
		}

		let allChip = h('button', {
			type: 'button',
			className: `zmg-cat-chip${_activeCategory === 'all' ? ' is-active' : ''}`,
		}, '全部关系', h('span', { className: 'zmg-chip-n' }, String(liveRelations.length)));
		allChip.addEventListener('click', () => {
			_activeCategory = 'all';
			renderFilterBar();
			rebuildSimulation(true);
		});
		_filterBarEl.appendChild(allChip);

		for (let c of _data.categories) {
			let n = countByType.get(c.id) || 0;
			let btn = h('button', {
				type: 'button',
				className: `zmg-cat-chip${_activeCategory === c.id ? ' is-active' : ''}`,
			},
				h('span', { className: 'zmg-cat-dot', style: { background: c.color } }),
				c.label,
				n > 0 ? h('span', { className: 'zmg-chip-n' }, String(n)) : null,
			);
			btn.addEventListener('click', () => {
				_activeCategory = c.id;
				renderFilterBar();
				rebuildSimulation(true);
			});
			_filterBarEl.appendChild(btn);
		}
	}

	function renderLegend() {
		if (!_legendEl) return;
		if (!_domainList.length) {
			_legendEl.hidden = true;
			_legendEl.textContent = '';
			return;
		}
		_legendEl.hidden = false;
		_legendEl.textContent = '';
		let dark = isDark();

		for (let dom of _domainList) {
			let info = _domainStyles.get(dom);
			if (!info) continue;
			let dotColor = dark ? info.style.nebula : info.style.editorial;
			let isActive = _activeDomain === dom;
			let btn = h('button', {
				type: 'button',
				className: `zmg-legend-item${isActive ? ' is-active' : ''}`,
				title: `点击聚焦「${dom}」领域 (${info.count} 个节点)`,
			},
				h('span', { className: 'zmg-legend-dot', style: { background: dotColor } }),
				h('span', { className: 'zmg-legend-label' }, dom),
				h('span', { className: 'zmg-legend-count' }, String(info.count)),
			);
			btn.addEventListener('click', () => {
				_activeDomain = _activeDomain === dom ? null : dom;
				renderLegend();
				draw();
			});
			_legendEl.appendChild(btn);
		}
	}

	function assignDomainsAndAnchors(nodes) {
		// Extract top-level Zotero collection as domain
		let rawCounts = new Map();
		for (let n of nodes) {
			let top = (n.path || '').split('/')[0]?.trim() || '';
			let dom = top || (n.isNote ? '笔记' : OTHER_DOMAIN);
			n._rawDomain = dom;
			rawCounts.set(dom, (rawCounts.get(dom) || 0) + 1);
		}

		// Consolidate tiny domains (count <= 2) when there are > 6 domains so islands stay crisp
		let totalDistinct = rawCounts.size;
		let finalCounts = new Map();
		for (let n of nodes) {
			let dom = n._rawDomain;
			if (totalDistinct > 6 && (rawCounts.get(dom) || 0) <= 2) {
				dom = OTHER_DOMAIN;
			}
			n.domain = dom;
			finalCounts.set(dom, (finalCounts.get(dom) || 0) + 1);
		}

		// Sort domains by node count descending (with '其他' last) for deterministic collision-free colors
		_domainList = [...finalCounts.keys()].sort((a, b) => {
			if (a === OTHER_DOMAIN) return 1;
			if (b === OTHER_DOMAIN) return -1;
			return (finalCounts.get(b) - finalCounts.get(a)) || a.localeCompare(b, 'zh-CN');
		});

		_domainStyles = new Map();
		let domCount = _domainList.length;
		let totalNodes = Math.max(1, nodes.length);
		let spread = Math.max(210, Math.min(340, 155 + Math.sqrt(totalNodes) * 18));

		_domainList.forEach((dom, idx) => {
			let count = finalCounts.get(dom) || 0;
			let style = dom === '笔记'
				? NOTE_STYLE
				: (dom === OTHER_DOMAIN
					? DOMAIN_PALETTE[7]
					: DOMAIN_PALETTE[idx % DOMAIN_PALETTE.length]);

			// Place domain anchors on a balanced ring (slightly elliptical for widescreen aspect ratio)
			let anchor;
			if (domCount === 1) {
				anchor = { x: 0, y: 0 };
			}
			else if (domCount === 2) {
				anchor = { x: idx === 0 ? -spread * 0.72 : spread * 0.72, y: 0 };
			}
			else {
				let angle = -Math.PI * 0.78 + (idx / domCount) * Math.PI * 2;
				anchor = {
					x: Math.cos(angle) * spread * 1.18,
					y: Math.sin(angle) * spread * 0.84,
				};
			}
			_domainStyles.set(dom, { label: dom, count, style, anchor });
		});

		for (let n of nodes) {
			let info = _domainStyles.get(n.domain);
			n.style = info ? info.style : DOMAIN_PALETTE[0];
			n.anchor = info ? info.anchor : { x: 0, y: 0 };
		}
	}

	function computeClusteredPositions(nodes, edges) {
		let rand = mulberry32(42 + nodes.length * 7);
		let sim = nodes.map(n => {
			let ang = rand() * Math.PI * 2;
			let rad = 22 + rand() * 88;
			return {
				n,
				x: n.anchor.x + Math.cos(ang) * rad,
				y: n.anchor.y + Math.sin(ang) * rad,
				vx: 0,
				vy: 0,
			};
		});
		let simMap = new Map(sim.map(s => [s.n.key, s]));
		let spreadScale = nodes.length > 80 ? 1.12 : 1.0;

		let alpha = 1.0;
		let iterations = nodes.length > 140 ? 180 : 240;
		for (let iter = 0; iter < iterations; iter++) {
			// ForceAtlas2-inspired degree-weighted repulsion + hard collision cushion
			for (let i = 0; i < sim.length; i++) {
				let a = sim[i];
				for (let j = i + 1; j < sim.length; j++) {
					let b = sim[j];
					let dx = b.x - a.x;
					let dy = b.y - a.y;
					let d2 = dx * dx + dy * dy + 36;
					let d = Math.sqrt(d2);
					let sameDom = a.n.domain === b.n.domain;
					let degW = (1 + a.n.degree * 0.30) * (1 + b.n.degree * 0.30);
					let repK = (sameDom ? 2100 : 3900) * spreadScale * degW;
					let f = (repK * alpha) / d2;
					let minGap = (a.n.radius + b.n.radius) * 2.15 + 14;
					if (d < minGap) {
						f += (minGap - d) * 0.45;
					}
					let fx = (dx / d) * f;
					let fy = (dy / d) * f;
					a.vx -= fx;
					a.vy -= fy;
					b.vx += fx;
					b.vy += fy;
				}
			}

			// Intra-domain tight springs, inter-domain gentle springs so islands stay clean
			for (let e of edges) {
				let a = simMap.get(e.source.key);
				let b = simMap.get(e.target.key);
				if (!a || !b) continue;
				let dx = b.x - a.x;
				let dy = b.y - a.y;
				let d = Math.sqrt(dx * dx + dy * dy) || 1;
				let sameDom = a.n.domain === b.n.domain;
				let targetLen = (sameDom ? 78 : 205) * spreadScale;
				let k = sameDom ? 0.048 : 0.011;
				let f = (d - targetLen) * k * alpha;
				let fx = (dx / d) * f;
				let fy = (dy / d) * f;
				a.vx += fx;
				a.vy += fy;
				b.vx -= fx;
				b.vy -= fy;
			}

			// Gentle anchor gravity & velocity damping
			for (let s of sim) {
				let pull = 0.022 * alpha;
				s.vx += (s.n.anchor.x - s.x) * pull;
				s.vy += (s.n.anchor.y - s.y) * pull;
				s.vx *= 0.80;
				s.vy *= 0.80;
				s.x += Math.max(-20, Math.min(20, s.vx));
				s.y += Math.max(-20, Math.min(20, s.vy));
			}
			alpha *= 0.985;
		}

		for (let s of sim) {
			s.n.posClustered = { x: s.x, y: s.y };
		}
	}

	function computeStructuredPositions(nodes) {
		let golden = Math.PI * (3 - Math.sqrt(5));
		let domCount = _domainList.length;

		// Deterministic proportional zones on a balanced widescreen grid/ring
		let zoneRadiusBase = domCount <= 3 ? 250 : 290;
		_domainList.forEach((dom, idx) => {
			let group = nodes
				.filter(n => n.domain === dom)
				.sort((a, b) => b.degree - a.degree || (a.path || '').localeCompare(b.path || '', 'zh-CN') || a.title.localeCompare(b.title, 'zh-CN'));

			let cx = 0;
			let cy = 0;
			if (domCount === 1) {
				cx = 0;
				cy = 0;
			}
			else if (domCount === 2) {
				cx = idx === 0 ? -240 : 240;
				cy = 0;
			}
			else {
				let angle = -Math.PI * 0.78 + (idx / domCount) * Math.PI * 2;
				cx = Math.cos(angle) * zoneRadiusBase * 1.24;
				cy = Math.sin(angle) * zoneRadiusBase * 0.86;
			}

			let rx = Math.max(72, Math.min(185, 58 + Math.sqrt(group.length) * 20));
			let ry = rx * 0.86;

			group.forEach((n, i) => {
				if (i === 0) {
					n.posStructured = { x: cx, y: cy };
				}
				else {
					let frac = Math.sqrt(i / Math.max(1, group.length));
					let ang = i * golden + 0.4;
					n.posStructured = {
						x: cx + Math.cos(ang) * rx * (0.28 + 0.72 * frac),
						y: cy + Math.sin(ang) * ry * (0.28 + 0.72 * frac),
					};
				}
			});
		});
	}

	function rebuildSimulation(resetCamera) {
		if (!_data) return;
		cancelAnimationFrame(_rafID);
		_rafID = 0;
		cancelAnimationFrame(_morphRafID);
		_morphRafID = 0;

		let nodeMetaMap = new Map(_data.nodes.map(n => [n.key, n]));
		// Exclude dangling edges pointing to trashed/deleted items so raw zombie keys never pollute the canvas
		let edges = _data.relations.filter(r =>
			(_activeCategory === 'all' || r.type === _activeCategory)
			&& nodeMetaMap.has(r.sourceKey)
			&& nodeMetaMap.has(r.targetKey)
		);
		let connectedSet = new Set();
		let degree = new Map();
		for (let e of edges) {
			connectedSet.add(e.sourceKey);
			connectedSet.add(e.targetKey);
			degree.set(e.sourceKey, (degree.get(e.sourceKey) || 0) + 1);
			degree.set(e.targetKey, (degree.get(e.targetKey) || 0) + 1);
		}
		let nodeKeys = [];
		if (_connectedOnly && connectedSet.size > 0) {
			nodeKeys = [...connectedSet];
		}
		else if (_connectedOnly && connectedSet.size === 0) {
			nodeKeys = [];
		}
		else {
			let seen = new Set(connectedSet);
			nodeKeys = [...connectedSet];
			for (let n of _data.nodes) {
				if (!seen.has(n.key) && nodeKeys.length < 220) {
					seen.add(n.key);
					nodeKeys.push(n.key);
				}
			}
		}

		_simNodes = [];
		_simNodeMap = new Map();
		for (let key of nodeKeys) {
			let meta = nodeMetaMap.get(key) || { key, title: key, path: '', format: 'DOC', isNote: false };
			let deg = degree.get(key) || 0;
			let node = {
				key,
				title: meta.title || key,
				path: meta.path || '',
				format: meta.format || 'DOC',
				isNote: !!meta.isNote,
				degree: deg,
				radius: Math.min(17.5, 4.8 + Math.pow(deg, 0.65) * 2.55),
				domain: OTHER_DOMAIN,
				style: DOMAIN_PALETTE[0],
				anchor: { x: 0, y: 0 },
				x: 0,
				y: 0,
				vx: 0,
				vy: 0,
				fx: null,
				fy: null,
				posClustered: { x: 0, y: 0 },
				posStructured: { x: 0, y: 0 },
			};
			_simNodes.push(node);
			_simNodeMap.set(key, node);
		}

		// Sort ascending by degree so high-degree hubs render cleanly on top
		_simNodes.sort((a, b) => a.degree - b.degree);

		_simEdges = edges
			.map(r => {
				let s = _simNodeMap.get(r.sourceKey);
				let t = _simNodeMap.get(r.targetKey);
				if (!s || !t) return null;
				let cat = _catMap.get(r.type) || { id: r.type, label: r.type, color: '#64748b' };
				return { ...r, source: s, target: t, color: cat.color, catLabel: cat.label };
			})
			.filter(Boolean);

		assignDomainsAndAnchors(_simNodes);
		if (_simNodes.length) {
			computeClusteredPositions(_simNodes, _simEdges);
			computeStructuredPositions(_simNodes);
			for (let n of _simNodes) {
				let pos = _layoutMode === 'clustered' ? n.posClustered : n.posStructured;
				n.x = pos.x;
				n.y = pos.y;
			}
		}

		if (_activeDomain && !_domainStyles.has(_activeDomain)) {
			_activeDomain = null;
		}
		renderLegend();

		_statsEl.textContent = `${_simNodes.length} 个节点 · ${_simEdges.length} 条关联`;
		if (_emptyHintEl) {
			_emptyHintEl.hidden = !(_connectedOnly && _data.relations.length === 0);
		}
		_alpha = 0;
		if (resetCamera) {
			fitCamera(false);
		}
		else {
			draw();
		}
	}

	// Gentle live physics when dragging a node in clustered mode
	function stepDragPhysics() {
		let n = _simNodes.length;
		if (!n) return;
		let spreadScale = n > 80 ? 1.12 : 1.0;

		for (let i = 0; i < n; i++) {
			let a = _simNodes[i];
			for (let j = i + 1; j < n; j++) {
				let b = _simNodes[j];
				let dx = b.x - a.x;
				let dy = b.y - a.y;
				let d2 = dx * dx + dy * dy + 36;
				let d = Math.sqrt(d2);
				let sameDom = a.domain === b.domain;
				let degW = (1 + a.degree * 0.30) * (1 + b.degree * 0.30);
				let repK = (sameDom ? 2100 : 3900) * spreadScale * degW;
				let f = (repK * _alpha) / d2;
				let minGap = (a.radius + b.radius) * 2.15 + 14;
				if (d < minGap) f += (minGap - d) * 0.35;
				let fx = (dx / d) * f;
				let fy = (dy / d) * f;
				a.vx -= fx;
				a.vy -= fy;
				b.vx += fx;
				b.vy += fy;
			}
		}

		for (let e of _simEdges) {
			let a = e.source;
			let b = e.target;
			let dx = b.x - a.x;
			let dy = b.y - a.y;
			let d = Math.sqrt(dx * dx + dy * dy) || 1;
			let sameDom = a.domain === b.domain;
			let targetLen = (sameDom ? 78 : 205) * spreadScale;
			let k = sameDom ? 0.045 : 0.011;
			let f = (d - targetLen) * k * _alpha;
			let fx = (dx / d) * f;
			let fy = (dy / d) * f;
			a.vx += fx;
			a.vy += fy;
			b.vx -= fx;
			b.vy -= fy;
		}

		for (let node of _simNodes) {
			if (node.fx !== null && node.fy !== null) {
				node.x = node.fx;
				node.y = node.fy;
				node.vx = 0;
				node.vy = 0;
				node.posClustered = { x: node.x, y: node.y };
				continue;
			}
			node.vx += (node.anchor.x - node.x) * 0.02 * _alpha;
			node.vy += (node.anchor.y - node.y) * 0.02 * _alpha;
			node.vx *= 0.78;
			node.vy *= 0.78;
			node.x += Math.max(-14, Math.min(14, node.vx));
			node.y += Math.max(-14, Math.min(14, node.vy));
			node.posClustered = { x: node.x, y: node.y };
		}
		_alpha *= 0.94;
	}

	function draw() {
		if (!_ctx || !_isOpen) return;
		let dark = isDark();
		_ctx.save();
		_ctx.clearRect(0, 0, _width, _height);

		// 1) Canvas background: Warm Ivory Editorial (light) / Modus Vivendi Obsidian (dark)
		if (dark) {
			let bg = _ctx.createRadialGradient(_width * 0.5, _height * 0.48, 40, _width * 0.5, _height * 0.5, Math.max(_width, _height) * 0.72);
			bg.addColorStop(0, '#0a0a0a');
			bg.addColorStop(1, '#000000');
			_ctx.fillStyle = bg;
		}
		else {
			_ctx.fillStyle = '#FAF9F5';
		}
		_ctx.fillRect(0, 0, _width, _height);

		// Subtle dot grid
		let gridStep = 30 * _zoom;
		if (gridStep >= 13) {
			let ox = ((_width / 2 + _camX * _zoom) % gridStep + gridStep) % gridStep;
			let oy = ((_height / 2 + _camY * _zoom) % gridStep + gridStep) % gridStep;
			_ctx.fillStyle = dark ? 'rgba(255,255,255,0.032)' : 'rgba(20,20,19,0.042)';
			for (let x = ox; x < _width; x += gridStep) {
				for (let y = oy; y < _height; y += gridStep) {
					_ctx.fillRect(x, y, 1.2, 1.2);
				}
			}
		}

		// Spotlight / Filter contexts
		let focusNode = _hoverNode || _selectedNode;
		let neighborSet = new Set();
		if (focusNode) {
			neighborSet.add(focusNode.key);
			for (let e of _simEdges) {
				if (e.source.key === focusNode.key) neighborSet.add(e.target.key);
				if (e.target.key === focusNode.key) neighborSet.add(e.source.key);
			}
		}

		let hasSearch = _searchQuery.length > 0;
		const matchesSearch = (node) => !hasSearch
			|| node.title.toLowerCase().includes(_searchQuery)
			|| node.path.toLowerCase().includes(_searchQuery)
			|| node.key.toLowerCase().includes(_searchQuery);

		const isNodeActive = (node) => {
			if (focusNode && !neighborSet.has(node.key)) return false;
			if (hasSearch && !matchesSearch(node)) return false;
			if (_activeDomain && node.domain !== _activeDomain) return false;
			return true;
		};

		// 2) Draw organic community island hulls + domain watermark titles
		if (_showHulls && _domainList.length) {
			for (let dom of _domainList) {
				let info = _domainStyles.get(dom);
				if (!info) continue;
				let grp = _simNodes.filter(n => n.domain === dom);
				if (grp.length < 3) continue;
				let pts = grp.map(n => worldToScreen(n.x, n.y));
				let hull = expandHull(convexHull(pts), Math.max(18, 28 * _zoom));
				if (hull.length < 3) continue;

				let dimHull = !!focusNode || (!!_activeDomain && _activeDomain !== dom) || hasSearch;
				_ctx.save();
				_ctx.globalAlpha = dimHull ? 0.35 : 1;
				drawSmoothClosedCurve(_ctx, hull);
				_ctx.fillStyle = dark ? info.style.tintDark : info.style.tint;
				_ctx.fill();
				_ctx.lineWidth = 1;
				if (_layoutMode === 'structured') _ctx.setLineDash([4, 4]);
				_ctx.strokeStyle = dark ? info.style.strokeDark : info.style.stroke;
				_ctx.stroke();
				_ctx.setLineDash([]);

				// Watermark label floating gently above the island crest
				let topY = Infinity;
				let topX = 0;
				let cx = 0;
				for (let p of hull) {
					cx += p.x;
					if (p.y < topY) {
						topY = p.y;
						topX = p.x;
					}
				}
				cx /= hull.length;
				let fs = Math.max(10.5, Math.min(13.5, 11.8 * Math.sqrt(_zoom)));
				_ctx.font = `600 ${fs}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif`;
				_ctx.textAlign = 'center';
				_ctx.textBaseline = 'bottom';
				_ctx.fillStyle = dark ? info.style.nebula : info.style.editorial;
				_ctx.globalAlpha = dimHull ? 0.28 : 0.80;
				_ctx.fillText(`${dom} (${grp.length})`, cx * 0.65 + topX * 0.35, topY - 4);
				_ctx.restore();
			}
		}

		// 3) Draw whisper-quiet curved Bezier edges; highlight 1-hop focused edges with arrowheads
		let catFiltered = _activeCategory !== 'all';
		for (let e of _simEdges) {
			let s = worldToScreen(e.source.x, e.source.y);
			let t = worldToScreen(e.target.x, e.target.y);
			let isIncident = focusNode && (e.source.key === focusNode.key || e.target.key === focusNode.key);
			let domainMatch = !_activeDomain || (e.source.domain === _activeDomain && e.target.domain === _activeDomain);
			let searchMatch = !hasSearch || matchesSearch(e.source) || matchesSearch(e.target);
			let isDim = (focusNode && !isIncident) || !domainMatch || !searchMatch;

			let dx = t.x - s.x;
			let dy = t.y - s.y;
			let dist = Math.hypot(dx, dy) || 1;
			let crossDom = e.source.domain !== e.target.domain;
			let curveFactor = crossDom ? 0.16 : 0.10;
			let cpx = (s.x + t.x) / 2 - (dy / dist) * dist * curveFactor;
			let cpy = (s.y + t.y) / 2 + (dx / dist) * dist * curveFactor;

			_ctx.save();
			if (isIncident) {
				_ctx.globalAlpha = 0.90;
				_ctx.strokeStyle = e.color;
				_ctx.lineWidth = 2.0;
			}
			else if (isDim) {
				_ctx.globalAlpha = dark ? 0.05 : 0.055;
				_ctx.strokeStyle = dark ? '#767676' : '#9c988e';
				_ctx.lineWidth = 0.8;
			}
			else if (catFiltered) {
				_ctx.globalAlpha = dark ? 0.48 : 0.38;
				_ctx.strokeStyle = e.color;
				_ctx.lineWidth = 1.25;
			}
			else {
				_ctx.globalAlpha = dark ? (crossDom ? 0.16 : 0.28) : (crossDom ? 0.13 : 0.23);
				_ctx.strokeStyle = dark ? '#a6a6a6' : '#8c877c';
				_ctx.lineWidth = crossDom ? 0.85 : 1.05;
			}

			_ctx.beginPath();
			_ctx.moveTo(s.x, s.y);
			_ctx.quadraticCurveTo(cpx, cpy, t.x, t.y);
			_ctx.stroke();

			// Directional arrowhead & relation pill ONLY on focused 1-hop edges
			if (isIncident && dist > 26) {
				let u = 0.92;
				let tx = 2 * (1 - u) * (cpx - s.x) + 2 * u * (t.x - cpx);
				let ty = 2 * (1 - u) * (cpy - s.y) + 2 * u * (t.y - cpy);
				let td = Math.hypot(tx, ty) || 1;
				let ux = tx / td;
				let uy = ty / td;
				let nr = e.target.radius * Math.max(0.68, Math.min(1.3, _zoom)) + 3.5;
				let tipX = t.x - ux * nr;
				let tipY = t.y - uy * nr;
				let sz = 6.8;
				_ctx.fillStyle = e.color;
				_ctx.beginPath();
				_ctx.moveTo(tipX, tipY);
				_ctx.lineTo(tipX - ux * sz - uy * sz * 0.5, tipY - uy * sz + ux * sz * 0.5);
				_ctx.lineTo(tipX - ux * sz + uy * sz * 0.5, tipY - uy * sz - ux * sz * 0.5);
				_ctx.closePath();
				_ctx.fill();

				// Rounded relation label badge at curve midpoint
				if (dist > 64) {
					let mx = 0.25 * s.x + 0.5 * cpx + 0.25 * t.x;
					let my = 0.25 * s.y + 0.5 * cpy + 0.25 * t.y;
					let text = e.label ? `${e.catLabel} · ${e.label}` : e.catLabel;
					if (text.length > 22) text = text.slice(0, 21) + '…';
					_ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
					let tw = _ctx.measureText(text).width;
					let pw = tw + 10;
					let ph = 17;
					let rx = mx - pw / 2;
					let ry = my - ph / 2;
					_ctx.fillStyle = dark ? 'rgba(10,10,10,0.94)' : 'rgba(255,253,249,0.95)';
					_ctx.strokeStyle = e.color + '55';
					_ctx.lineWidth = 1;
					_ctx.beginPath();
					if (typeof _ctx.roundRect === 'function') {
						_ctx.roundRect(rx, ry, pw, ph, 5);
					}
					else {
						_ctx.rect(rx, ry, pw, ph);
					}
					_ctx.fill();
					_ctx.stroke();

					_ctx.fillStyle = e.color;
					_ctx.textAlign = 'center';
					_ctx.textBaseline = 'middle';
					_ctx.fillText(text, mx, my + 0.5);
				}
			}
			_ctx.restore();
		}

		// 4) Draw nodes
		for (let node of _simNodes) {
			let p = worldToScreen(node.x, node.y);
			if (p.x < -60 || p.x > _width + 60 || p.y < -60 || p.y > _height + 60) continue;

			let isFocused = focusNode && node.key === focusNode.key;
			let active = isNodeActive(node);
			let col = dark ? node.style.nebula : node.style.editorial;
			let r = node.radius * Math.max(0.66, Math.min(1.32, _zoom));

			_ctx.save();
			_ctx.globalAlpha = active ? 1 : (dark ? 0.14 : 0.15);

			// Soft luminous halo on Dark Nebula hubs, focused node, or search match
			if ((dark && node.degree >= 5 && active) || isFocused || (hasSearch && matchesSearch(node))) {
				let glowR = r * (isFocused ? 2.65 : 2.1);
				let glow = _ctx.createRadialGradient(p.x, p.y, r * 0.35, p.x, p.y, glowR);
				glow.addColorStop(0, col + (isFocused ? '66' : '3d'));
				glow.addColorStop(1, col + '00');
				_ctx.fillStyle = glow;
				_ctx.beginPath();
				_ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
				_ctx.fill();
			}

			_ctx.beginPath();
			_ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
			_ctx.fillStyle = col;
			_ctx.fill();
			_ctx.lineWidth = isFocused ? 2.2 : (node.degree >= 6 ? 1.8 : 1.25);
			_ctx.strokeStyle = dark ? '#000000' : '#FAF9F5';
			_ctx.stroke();

			// Subtle selected ring
			if (_selectedNode && node.key === _selectedNode.key) {
				_ctx.beginPath();
				_ctx.arc(p.x, p.y, r + 3.5, 0, Math.PI * 2);
				_ctx.lineWidth = 1.6;
				_ctx.strokeStyle = col;
				_ctx.stroke();
			}
			_ctx.restore();
		}

		// 5) Priority-Ordered LOD Labels with 2D AABB Collision Culling + Paper Halo
		let placedBoxes = [];
		const collides = (box) => placedBoxes.some(b =>
			!(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
		);

		let labelCandidates = _simNodes.slice().sort((a, b) => {
			let pa = (focusNode && a.key === focusNode.key)
				? 2000
				: ((hasSearch && matchesSearch(a))
					? 1200 + a.degree
					: ((focusNode && neighborSet.has(a.key)) ? 600 + a.degree : a.degree));
			let pb = (focusNode && b.key === focusNode.key)
				? 2000
				: ((hasSearch && matchesSearch(b))
					? 1200 + b.degree
					: ((focusNode && neighborSet.has(b.key)) ? 600 + b.degree : b.degree));
			return pb - pa;
		});

		let maxLabels = focusNode
			? 32
			: (hasSearch
				? 40
				: (_zoom > 1.45 ? 85 : (_zoom > 1.1 ? 38 : (dark ? 16 : 22))));
		let minDegThreshold = (_zoom >= 1.18 || _simNodes.length <= 28 || !!_activeDomain)
			? 0
			: (dark ? 4 : 3);
		let shown = 0;

		for (let node of labelCandidates) {
			if (shown >= maxLabels) break;
			let isFocused = focusNode && node.key === focusNode.key;
			let isNb = focusNode && neighborSet.has(node.key);
			let matched = hasSearch && matchesSearch(node);
			if (focusNode && !isNb) continue;
			if (_activeDomain && node.domain !== _activeDomain && !isFocused) continue;
			if (hasSearch && !matched && !isFocused) continue;
			if (!focusNode && !matched && node.degree < minDegThreshold) continue;

			let p = worldToScreen(node.x, node.y);
			if (p.x < 12 || p.x > _width - 12 || p.y < 12 || p.y > _height - 12) continue;

			let rawLabel = cleanTitle(node.title);
			let maxLen = isFocused ? 26 : (_zoom > 1.25 ? 18 : 13);
			let label = rawLabel.length > maxLen ? rawLabel.slice(0, maxLen - 1) + '…' : rawLabel;
			let r = node.radius * Math.max(0.66, Math.min(1.32, _zoom));
			let fs = isFocused ? 12.5 : (node.degree >= 7 ? 11.5 : 10.5);

			_ctx.font = `${isFocused || node.degree >= 7 ? '600' : '500'} ${fs}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif`;
			let tw = _ctx.measureText(label).width;
			let padX = 5;
			let padY = 2;
			let bx1 = p.x - tw / 2 - padX;
			let by1 = p.y + r + 3.5;
			let box = { x1: bx1, y1: by1, x2: bx1 + tw + padX * 2, y2: by1 + fs + padY * 2 + 2 };

			if (!isFocused && collides(box)) continue;
			placedBoxes.push(box);
			shown++;

			_ctx.save();
			_ctx.textAlign = 'center';
			_ctx.textBaseline = 'top';
			_ctx.lineJoin = 'round';
			_ctx.lineWidth = dark ? 3.6 : 4.2;
			_ctx.strokeStyle = dark ? 'rgba(0,0,0,0.94)' : 'rgba(250,249,245,0.95)';
			_ctx.strokeText(label, p.x, by1 + 1);
			_ctx.fillStyle = isFocused
				? (dark ? '#ffffff' : '#141413')
				: (dark ? '#f0f0f0' : (node.degree >= 7 ? '#1f1e1b' : '#4a4842'));
			_ctx.fillText(label, p.x, by1 + 1);
			_ctx.restore();
		}

		_ctx.restore();
	}

	function kickLoop() {
		if (_rafID) return;
		const tick = () => {
			_rafID = 0;
			if (!_isOpen) return;
			if (_alpha > 0.012 && _layoutMode === 'clustered') {
				stepDragPhysics();
				draw();
				_rafID = requestAnimationFrame(tick);
			}
			else {
				draw();
			}
		};
		_rafID = requestAnimationFrame(tick);
	}

	function renderInspector() {
		if (!_inspectorEl) return;
		if (!_selectedNode || !_data) {
			_inspectorEl.hidden = true;
			_inspectorEl.textContent = '';
			return;
		}
		_inspectorEl.hidden = false;
		let key = _selectedNode.key;
		let nodeMap = new Map(_data.nodes.map(n => [n.key, n]));
		let outgoing = _data.relations.filter(r => r.sourceKey === key && nodeMap.has(r.targetKey));
		let incoming = _data.relations.filter(r => r.targetKey === key && nodeMap.has(r.sourceKey));

		let closeBtn = h('button', { type: 'button', className: 'zmg-icon-btn' },
			svgIcon([['path', { d: 'M4 4l8 8M12 4l-8 8' }]])
		);
		closeBtn.addEventListener('click', () => {
			_selectedNode = null;
			renderInspector();
			draw();
		});

		let openBtn = h('button', { type: 'button', className: 'zmg-primary-btn' }, '打开文档');
		openBtn.addEventListener('click', () => void openDocument(key));

		let linkBtn = h('button', { type: 'button', className: 'zmg-pill-btn' }, '+ 添加关联');
		linkBtn.addEventListener('click', () => openAddRelationModal(key));

		const renderEdgeGroup = (title, list, dir) => {
			let sec = h('div', { className: 'zmg-insp-sec' },
				h('div', { className: 'zmg-insp-sec-title' }, `${title} (${list.length})`)
			);
			if (!list.length) {
				sec.appendChild(h('div', { className: 'zmg-insp-empty' }, '暂无记录'));
				return sec;
			}
			for (let r of list) {
				let otherKey = dir === 'out' ? r.targetKey : r.sourceKey;
				let other = nodeMap.get(otherKey);
				let cat = _catMap.get(r.type) || { label: r.type, color: '#64748b' };

				let jumpBtn = h('button', { type: 'button', className: 'zmg-insp-edge-title' },
					other?.title || otherKey
				);
				jumpBtn.addEventListener('click', () => {
					let next = _simNodeMap.get(otherKey);
					if (next) {
						_selectedNode = next;
						animateCameraTo(-next.x - 150 / _zoom, -next.y, Math.max(_zoom, 1.05));
						renderInspector();
					}
					else {
						void openDocument(otherKey);
					}
				});

				let delBtn = h('button', { type: 'button', className: 'zmg-insp-del', title: '删除关联' }, '×');
				delBtn.addEventListener('click', async () => {
					await ZoteroMindGraph.deleteRelation(r.id);
				});

				sec.appendChild(h('div', { className: 'zmg-insp-edge' },
					h('div', { className: 'zmg-insp-edge-head' },
						h('span', { className: 'zmg-insp-cat', style: { background: cat.color + '1c', color: cat.color } }, cat.label),
						r.label ? h('span', { className: 'zmg-insp-label' }, r.label) : null,
						delBtn,
					),
					jumpBtn,
					r.snippet ? h('div', { className: 'zmg-insp-snippet' }, r.snippet) : null,
				));
			}
			return sec;
		};

		let domColor = isDark() ? _selectedNode.style.nebula : _selectedNode.style.editorial;

		_inspectorEl.replaceChildren(
			h('div', { className: 'zmg-insp-head' },
				h('div', { className: 'zmg-insp-badges' },
					h('span', { className: 'zmg-insp-badge', style: { background: domColor + '20', color: domColor } }, _selectedNode.domain),
					h('span', { className: 'zmg-insp-badge' }, _selectedNode.format),
				),
				closeBtn,
			),
			h('div', { className: 'zmg-insp-title' }, _selectedNode.title),
			_selectedNode.path ? h('div', { className: 'zmg-insp-path' }, `${_selectedNode.path} · ${_selectedNode.degree} 条关联`) : h('div', { className: 'zmg-insp-path' }, `${_selectedNode.degree} 条关联`),
			h('div', { className: 'zmg-insp-actions' }, openBtn, linkBtn),
			renderEdgeGroup('引用 / 指向', outgoing, 'out'),
			renderEdgeGroup('被引用 / 反向', incoming, 'in'),
		);
	}

	function openAddRelationModal(defaultSourceKey = '') {
		if (!_data) return;
		if (_modalEl) { _modalEl.remove(); _modalEl = null; }

		let sourceSelect = h('select', { className: 'zmg-modal-select' });
		let targetSelect = h('select', { className: 'zmg-modal-select' });
		let typeSelect = h('select', { className: 'zmg-modal-select' });
		let labelInput = h('input', { className: 'zmg-modal-input', type: 'text', placeholder: '可选说明，例如：补充了实验数据对比' });

		let sortedNodes = _data.nodes.slice().sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN'));
		for (let n of sortedNodes) {
			let lbl = n.path ? `${n.title} (${n.path})` : n.title;
			let opt1 = h('option', { value: n.key }, lbl);
			if (n.key === defaultSourceKey) opt1.selected = true;
			sourceSelect.appendChild(opt1);
			targetSelect.appendChild(h('option', { value: n.key }, lbl));
		}
		for (let c of _data.categories) {
			typeSelect.appendChild(h('option', { value: c.id }, `${c.label} (${c.id})`));
		}

		let cancelBtn = h('button', { type: 'button', className: 'zmg-pill-btn' }, '取消');
		cancelBtn.addEventListener('click', () => { _modalEl?.remove(); _modalEl = null; });
		let okBtn = h('button', { type: 'button', className: 'zmg-primary-btn' }, '建立关联');
		okBtn.addEventListener('click', async () => {
			let sKey = sourceSelect.value;
			let tKey = targetSelect.value;
			if (!sKey || !tKey || sKey === tKey) return;
			await ZoteroMindGraph.addRelation({
				sourceKey: sKey,
				targetKey: tKey,
				type: typeSelect.value || 'references',
				label: (labelInput.value || '').trim(),
				origin: 'manual',
			});
			_modalEl?.remove();
			_modalEl = null;
		});

		let card = h('div', { className: 'zmg-modal' },
			h('div', { className: 'zmg-modal-title' }, '新建笔记关联'),
			h('label', { className: 'zmg-modal-label' }, '源文档 / 笔记', sourceSelect),
			h('label', { className: 'zmg-modal-label' }, '目标文档 / 笔记', targetSelect),
			h('label', { className: 'zmg-modal-label' }, '关系分类', typeSelect),
			h('label', { className: 'zmg-modal-label' }, '备注说明', labelInput),
			h('div', { className: 'zmg-modal-actions' }, cancelBtn, okBtn),
		);
		_modalEl = h('div', { className: 'zmg-modal-backdrop' }, card);
		_modalEl.addEventListener('mousedown', (e) => {
			if (e.target === _modalEl) { _modalEl.remove(); _modalEl = null; }
		});
		_rootEl.appendChild(_modalEl);
	}

	async function open() {
		if (window.ZoteroMindPlanView?.isOpen) {
			try { window.ZoteroMindPlanView.close(); } catch (_) {}
		}
		ensureDOM();
		_isOpen = true;
		_rootEl.hidden = false;
		resizeCanvas();
		await loadAndRender(true);
		setTimeout(() => _searchInput?.focus(), 30);
	}

	function close() {
		_isOpen = false;
		if (_rafID) { cancelAnimationFrame(_rafID); _rafID = 0; }
		if (_morphRafID) { cancelAnimationFrame(_morphRafID); _morphRafID = 0; }
		if (_camRafID) { cancelAnimationFrame(_camRafID); _camRafID = 0; }
		if (_modalEl) { _modalEl.remove(); _modalEl = null; }
		if (_rootEl) _rootEl.hidden = true;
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
