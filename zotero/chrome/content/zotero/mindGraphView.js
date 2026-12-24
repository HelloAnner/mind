/* global Zotero, ZoteroMindGraph, ZoteroPane */
'use strict';

/**
 * ZoteroMindGraphView — Obsidian-style Interactive Knowledge Graph Overlay (Cmd+G)
 *
 * Pure DOM + HTML5 Canvas force-directed graph visualization (zero innerHTML).
 * Features:
 *   - Smooth 60fps force simulation (repulsion, spring edges, gravity, damping)
 *   - Color-coded relation categories (引用 / 延伸 / 佐证 / 矛盾 / 前置 / 相关 / custom)
 *   - Pan, cursor-centered zoom, node drag, hover spotlight + dimming
 *   - Click node -> right inspector drawer (incoming/outgoing edges, snippets, jump, delete)
 *   - Double-click node -> open document/note directly in Reader
 *   - Search filter, category filter chips, "仅关联节点" toggle, "+ 新建关联" modal
 */
var ZoteroMindGraphView = window.ZoteroMindGraphView = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	const FOLDER_PALETTE = [
		'#4f46e5', '#2563eb', '#059669', '#d97706',
		'#c46686', '#0d9488', '#7c3aed', '#d97757',
	];

	let _rootEl = null;
	let _canvas = null;
	let _ctx = null;
	let _inspectorEl = null;
	let _statsEl = null;
	let _filterBarEl = null;
	let _searchInput = null;
	let _connectedOnlyBtn = null;
	let _emptyHintEl = null;

	let _isOpen = false;
	let _rafID = 0;
	let _data = null; // { nodes, relations, categories }
	let _simNodes = [];
	let _simNodeMap = new Map();
	let _simEdges = [];
	let _catMap = new Map();

	let _activeCategory = 'all';
	let _searchQuery = '';
	let _connectedOnly = true;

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
	let _alpha = 1;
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

	function hashColor(str) {
		let hVal = 0;
		for (let i = 0; i < str.length; i++) hVal = ((hVal << 5) - hVal + str.charCodeAt(i)) | 0;
		return FOLDER_PALETTE[Math.abs(hVal) % FOLDER_PALETTE.length];
	}

	function isDark() {
		return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
	}

	function ensureDOM() {
		if (_rootEl) return;
		_rootEl = document.getElementById('zotero-mind-graph-root');
		if (!_rootEl) {
			_rootEl = h('div', { id: 'zotero-mind-graph-root', className: 'zmg-root', hidden: true });
			(document.body || document.documentElement).appendChild(_rootEl);
		}

		// Top Toolbar
		let iconNode = svgIcon([
			['circle', { cx: '4', cy: '5', r: '1.8' }],
			['circle', { cx: '12.5', cy: '4', r: '1.8' }],
			['circle', { cx: '9.5', cy: '12.5', r: '2' }],
			['path', { d: 'M5.6 5.6l2.6 5.4M5.8 4.8l4.9-.6M12 5.7l-1.7 5' }],
		], '0 0 16 16', '1.45');

		_statsEl = h('span', { className: 'zmg-stats' }, '加载中…');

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
			_alpha = 1;
			_camX = 0;
			_camY = 0;
			_zoom = 1;
			kickLoop();
		});

		let closeBtn = h('button', { type: 'button', className: 'zmg-icon-btn', title: '关闭图谱 (Esc / ⌘G)' },
			svgIcon([['path', { d: 'M4 4l8 8M12 4l-8 8' }]])
		);
		closeBtn.addEventListener('click', () => close());

		let topbar = h('div', { className: 'zmg-topbar' },
			h('div', { className: 'zmg-topbar-left' },
				h('span', { className: 'zmg-title-icon' }, iconNode),
				h('span', { className: 'zmg-title' }, '笔记图谱'),
				_statsEl,
			),
			h('div', { className: 'zmg-topbar-right' },
				h('div', { className: 'zmg-search-wrap' },
					svgIcon([['circle', { cx: '7.2', cy: '7.2', r: '4.6' }], ['path', { d: 'M10.8 10.8L14 14' }]]),
					_searchInput,
				),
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

		_inspectorEl = h('aside', { className: 'zmg-inspector', hidden: true });

		let stage = h('div', { className: 'zmg-stage' },
			_canvas,
			_emptyHintEl,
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

	function pickNode(sx, sy) {
		let w = screenToWorld(sx, sy);
		for (let i = _simNodes.length - 1; i >= 0; i--) {
			let n = _simNodes[i];
			let dx = w.x - n.x;
			let dy = w.y - n.y;
			let r = n.radius + 5 / Math.max(0.4, _zoom);
			if (dx * dx + dy * dy <= r * r) return n;
		}
		return null;
	}

	function onMouseDown(e) {
		if (e.button !== 0 || !_isOpen) return;
		let rect = _canvas.getBoundingClientRect();
		let sx = e.clientX - rect.left;
		let sy = e.clientY - rect.top;
		let hit = pickNode(sx, sy);
		_panMoved = false;
		if (hit) {
			_dragNode = hit;
			_dragNode.fx = _dragNode.x;
			_dragNode.fy = _dragNode.y;
			_alpha = Math.max(_alpha, 0.35);
			kickLoop();
		}
		else {
			_isPanning = true;
			_panStartX = e.clientX;
			_panStartY = e.clientY;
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
			_panMoved = true;
			_alpha = Math.max(_alpha, 0.25);
			kickLoop();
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
			if (!_panMoved && e.target === _canvas) {
				_selectedNode = null;
				renderInspector();
				draw();
			}
		}
	}

	function onWheel(e) {
		e.preventDefault();
		let rect = _canvas.getBoundingClientRect();
		let sx = e.clientX - rect.left;
		let sy = e.clientY - rect.top;
		let before = screenToWorld(sx, sy);
		let factor = e.deltaY < 0 ? 1.1 : 0.91;
		_zoom = Math.max(0.22, Math.min(3.5, _zoom * factor));
		let after = screenToWorld(sx, sy);
		_camX += after.x - before.x;
		_camY += after.y - before.y;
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
			else {
				close();
			}
		}
	}

	async function openDocument(key) {
		close();
		await ZoteroMindGraph?.openItemByKey?.(key);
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

		let countByType = new Map();
		for (let r of _data.relations) {
			countByType.set(r.type, (countByType.get(r.type) || 0) + 1);
		}

		let allChip = h('button', {
			type: 'button',
			className: `zmg-cat-chip${_activeCategory === 'all' ? ' is-active' : ''}`,
		}, '全部', h('span', { className: 'zmg-chip-n' }, String(_data.relations.length)));
		allChip.addEventListener('click', () => {
			_activeCategory = 'all';
			renderFilterBar();
			rebuildSimulation(false);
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
				rebuildSimulation(false);
			});
			_filterBarEl.appendChild(btn);
		}
	}

	function rebuildSimulation(resetCamera) {
		if (!_data) return;
		let prevPos = new Map();
		for (let n of _simNodes) prevPos.set(n.key, { x: n.x, y: n.y });

		let edges = _data.relations.filter(r => _activeCategory === 'all' || r.type === _activeCategory);
		let connectedSet = new Set();
		let degree = new Map();
		for (let e of edges) {
			connectedSet.add(e.sourceKey);
			connectedSet.add(e.targetKey);
			degree.set(e.sourceKey, (degree.get(e.sourceKey) || 0) + 1);
			degree.set(e.targetKey, (degree.get(e.targetKey) || 0) + 1);
		}

		let nodeMetaMap = new Map(_data.nodes.map(n => [n.key, n]));
		let nodeKeys = [];
		if (_connectedOnly && connectedSet.size > 0) {
			nodeKeys = [...connectedSet];
		}
		else if (_connectedOnly && connectedSet.size === 0) {
			// Show empty hint softly when no relations exist yet
			nodeKeys = [];
		}
		else {
			let seen = new Set(connectedSet);
			nodeKeys = [...connectedSet];
			// Cap unconnected display nicely to keep physics buttery smooth
			for (let n of _data.nodes) {
				if (!seen.has(n.key) && nodeKeys.length < 180) {
					seen.add(n.key);
					nodeKeys.push(n.key);
				}
			}
		}

		_simNodes = [];
		_simNodeMap = new Map();
		let count = nodeKeys.length;
		nodeKeys.forEach((key, idx) => {
			let meta = nodeMetaMap.get(key) || { key, title: key, path: '', format: 'DOC', isNote: false };
			let deg = degree.get(key) || 0;
			let prev = prevPos.get(key);
			let angle = (idx / Math.max(1, count)) * Math.PI * 2;
			let ring = Math.min(340, 80 + Math.sqrt(count) * 28);
			let topFolder = (meta.path || '').split('/')[0]?.trim() || meta.format || 'DOC';
			let node = {
				key,
				title: meta.title || key,
				path: meta.path || '',
				format: meta.format || 'DOC',
				isNote: !!meta.isNote,
				degree: deg,
				radius: Math.min(20, 6.5 + Math.sqrt(deg) * 3.1),
				color: meta.isNote ? '#d97706' : hashColor(topFolder),
				x: prev ? prev.x : Math.cos(angle) * ring + (Math.random() - 0.5) * 30,
				y: prev ? prev.y : Math.sin(angle) * ring + (Math.random() - 0.5) * 30,
				vx: 0,
				vy: 0,
				fx: null,
				fy: null,
			};
			_simNodes.push(node);
			_simNodeMap.set(key, node);
		});

		_simEdges = edges
			.map(r => {
				let s = _simNodeMap.get(r.sourceKey);
				let t = _simNodeMap.get(r.targetKey);
				if (!s || !t) return null;
				let cat = _catMap.get(r.type) || { id: r.type, label: r.type, color: '#64748b' };
				return { ...r, source: s, target: t, color: cat.color, catLabel: cat.label };
			})
			.filter(Boolean);

		_statsEl.textContent = `${_simNodes.length} 个节点 · ${_simEdges.length} 条关联`;
		if (_emptyHintEl) {
			_emptyHintEl.hidden = !(_connectedOnly && _data.relations.length === 0);
		}
		if (resetCamera) {
			_camX = 0;
			_camY = 0;
			_zoom = 1;
		}
		_alpha = 1;
		kickLoop();
	}

	function stepPhysics() {
		let n = _simNodes.length;
		if (!n) return;
		let kRepulse = n > 80 ? 2200 : 4200;
		let springLen = n > 80 ? 95 : 135;

		// Pairwise repulsion
		for (let i = 0; i < n; i++) {
			let a = _simNodes[i];
			for (let j = i + 1; j < n; j++) {
				let b = _simNodes[j];
				let dx = b.x - a.x || 0.5;
				let dy = b.y - a.y || 0.5;
				let distSq = dx * dx + dy * dy + 80;
				let force = (kRepulse * _alpha) / distSq;
				let dist = Math.sqrt(distSq);
				let fx = (dx / dist) * force;
				let fy = (dy / dist) * force;
				a.vx -= fx;
				a.vy -= fy;
				b.vx += fx;
				b.vy += fy;
			}
		}

		// Edge spring attraction
		for (let e of _simEdges) {
			let a = e.source;
			let b = e.target;
			let dx = b.x - a.x;
			let dy = b.y - a.y;
			let dist = Math.sqrt(dx * dx + dy * dy) || 1;
			let force = (dist - springLen) * 0.045 * _alpha;
			let fx = (dx / dist) * force;
			let fy = (dy / dist) * force;
			a.vx += fx;
			a.vy += fy;
			b.vx -= fx;
			b.vy -= fy;
		}

		// Gentle center pull & damping
		for (let node of _simNodes) {
			if (node.fx !== null && node.fy !== null) {
				node.x = node.fx;
				node.y = node.fy;
				node.vx = 0;
				node.vy = 0;
				continue;
			}
			node.vx += -node.x * 0.008 * _alpha;
			node.vy += -node.y * 0.008 * _alpha;
			node.vx *= 0.84;
			node.vy *= 0.84;
			node.x += node.vx;
			node.y += node.vy;
		}

		_alpha *= 0.986;
	}

	function draw() {
		if (!_ctx || !_isOpen) return;
		let dark = isDark();
		_ctx.save();
		_ctx.clearRect(0, 0, _width, _height);

		// Subtle dot-grid canvas matching Obsidian editorial aesthetic
		_ctx.fillStyle = dark ? '#16171a' : '#faf9f5';
		_ctx.fillRect(0, 0, _width, _height);

		let gridStep = 28 * _zoom;
		if (gridStep >= 14) {
			let ox = ((_width / 2 + _camX * _zoom) % gridStep + gridStep) % gridStep;
			let oy = ((_height / 2 + _camY * _zoom) % gridStep + gridStep) % gridStep;
			_ctx.fillStyle = dark ? 'rgba(255,255,255,0.045)' : 'rgba(20,20,19,0.055)';
			for (let x = ox; x < _width; x += gridStep) {
				for (let y = oy; y < _height; y += gridStep) {
					_ctx.fillRect(x, y, 1.3, 1.3);
				}
			}
		}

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

		// Draw edges
		for (let e of _simEdges) {
			let s = worldToScreen(e.source.x, e.source.y);
			let t = worldToScreen(e.target.x, e.target.y);
			let isIncident = focusNode && (e.source.key === focusNode.key || e.target.key === focusNode.key);
			let isDim = (focusNode && !isIncident) || (hasSearch && !matchesSearch(e.source) && !matchesSearch(e.target));

			_ctx.save();
			_ctx.globalAlpha = isDim ? 0.1 : (isIncident ? 0.92 : 0.48);
			_ctx.strokeStyle = e.color;
			_ctx.lineWidth = isIncident ? 2.1 : 1.35;

			_ctx.beginPath();
			_ctx.moveTo(s.x, s.y);
			_ctx.lineTo(t.x, t.y);
			_ctx.stroke();

			// Arrowhead
			let dx = t.x - s.x;
			let dy = t.y - s.y;
			let dist = Math.sqrt(dx * dx + dy * dy);
			if (dist > 20) {
				let ux = dx / dist;
				let uy = dy / dist;
				let tipX = t.x - ux * (e.target.radius * _zoom + 4);
				let tipY = t.y - uy * (e.target.radius * _zoom + 4);
				let size = isIncident ? 7 : 5.5;
				_ctx.fillStyle = e.color;
				_ctx.beginPath();
				_ctx.moveTo(tipX, tipY);
				_ctx.lineTo(tipX - ux * size - uy * size * 0.55, tipY - uy * size + ux * size * 0.55);
				_ctx.lineTo(tipX - ux * size + uy * size * 0.55, tipY - uy * size - ux * size * 0.55);
				_ctx.closePath();
				_ctx.fill();
			}

			// Edge label on hover/select
			if (isIncident && dist > 60) {
				let mx = (s.x + t.x) / 2;
				let my = (s.y + t.y) / 2;
				let text = e.label ? `${e.catLabel} · ${e.label}` : e.catLabel;
				_ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
				let tw = _ctx.measureText(text).width;
				_ctx.fillStyle = dark ? 'rgba(22,23,26,0.9)' : 'rgba(250,249,245,0.94)';
				_ctx.fillRect(mx - tw / 2 - 4, my - 8, tw + 8, 16);
				_ctx.fillStyle = e.color;
				_ctx.textAlign = 'center';
				_ctx.textBaseline = 'middle';
				_ctx.fillText(text, mx, my);
			}
			_ctx.restore();
		}

		// Draw nodes
		for (let node of _simNodes) {
			let p = worldToScreen(node.x, node.y);
			if (p.x < -80 || p.x > _width + 80 || p.y < -80 || p.y > _height + 80) continue;
			let isFocused = focusNode && node.key === focusNode.key;
			let isNeighbor = focusNode && neighborSet.has(node.key);
			let matched = matchesSearch(node);
			let isDim = (focusNode && !isNeighbor) || (hasSearch && !matched);
			let r = node.radius * Math.max(0.65, Math.min(1.4, _zoom));

			_ctx.save();
			_ctx.globalAlpha = isDim ? 0.16 : 1;

			if (isFocused || (hasSearch && matched)) {
				_ctx.beginPath();
				_ctx.arc(p.x, p.y, r + 5.5, 0, Math.PI * 2);
				_ctx.fillStyle = node.color + '30';
				_ctx.fill();
			}

			_ctx.beginPath();
			_ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
			_ctx.fillStyle = node.color;
			_ctx.fill();
			_ctx.lineWidth = isFocused ? 2.2 : 1.4;
			_ctx.strokeStyle = dark ? '#16171a' : '#faf9f5';
			_ctx.stroke();

			// Show label when zoomed in, connected, focused, or search-matched
			let showLabel = isFocused || isNeighbor || (hasSearch && matched) || _zoom >= 0.72 || _simNodes.length <= 36;
			if (showLabel) {
				let label = node.title.length > 20 ? node.title.slice(0, 19) + '…' : node.title;
				_ctx.font = `${isFocused ? '600' : '500'} ${Math.max(10.5, Math.min(13, 11.5 * Math.sqrt(_zoom)))}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
				_ctx.textAlign = 'center';
				_ctx.textBaseline = 'top';
				_ctx.fillStyle = dark ? '#e5e7eb' : '#1f1e1b';
				_ctx.fillText(label, p.x, p.y + r + 5);
			}
			_ctx.restore();
		}

		_ctx.restore();
	}

	function kickLoop() {
		if (_rafID) return;
		const tick = () => {
			_rafID = 0;
			if (!_isOpen) return;
			if (_alpha > 0.015) {
				stepPhysics();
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
		let outgoing = _data.relations.filter(r => r.sourceKey === key);
		let incoming = _data.relations.filter(r => r.targetKey === key);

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
						_camX = -next.x;
						_camY = -next.y;
						renderInspector();
						draw();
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

		_inspectorEl.replaceChildren(
			h('div', { className: 'zmg-insp-head' },
				h('span', { className: 'zmg-insp-badge' }, _selectedNode.format),
				closeBtn,
			),
			h('div', { className: 'zmg-insp-title' }, _selectedNode.title),
			_selectedNode.path ? h('div', { className: 'zmg-insp-path' }, _selectedNode.path) : null,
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
