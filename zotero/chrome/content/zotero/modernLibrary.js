/* global Zotero, ZoteroPane, ZoteroPane_Local, Zotero_Tabs, ZoteroGlobalSearch, Zotero_Lookup, Zotero_File_Interface, Services, Components */
'use strict';

/**
 * ZoteroModernLibrary — Modern Finder/Drive-style File Browser for "我的书库"
 *
 * Replaces the rigid two-pane (collection tree | item table) layout with a unified,
 * single-canvas file explorer supporting:
 *   - Grid (平铺) & List (列表) views with density presets (compact / standard / spacious)
 *   - Breadcrumb navigation with history (back/forward/up) & drag-drop onto folders/breadcrumbs
 *   - Modern sorting (名称 / 添加时间 / 修改时间 / 最近阅读 / 发布日期 / 创建者 / 批注数 / 类型)
 *     + grouping (不分组 / 按类型 / 按时间段 / 按文件夹) + folders-first toggle
 *   - Quick scope chips (目录 / 含子目录 / 全部 / 未分类 / 最近添加 / 有批注 / 回收站)
 *     + instant type filter (PDF / EPUB / 笔记) + inline folder filter
 *   - Multi-select (Click / Cmd+Click / Shift+Click / Cmd+A), keyboard nav, floating action bar
 *   - Modern context menus + seamless bridge to native Zotero menus & commands
 *   - External file drop import directly into the current folder
 *   - Optional fallback toggle back to classic two-pane Zotero view
 *
 * Pure DOM (createElementNS) rendering — zero innerHTML.
 */
var ZoteroModernLibrary = window.ZoteroModernLibrary = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	const LS_ENABLED = 'zotero.modernLibrary.enabled';
	const LS_VIEW_MODE = 'zotero.modernLibrary.viewMode'; // 'grid' | 'list'
	const LS_DENSITY = 'zotero.modernLibrary.density'; // 'compact' | 'standard' | 'spacious'
	const LS_SORT_BY = 'zotero.modernLibrary.sortBy';
	const LS_SORT_DIR = 'zotero.modernLibrary.sortDir'; // 'asc' | 'desc'
	const LS_GROUP_BY = 'zotero.modernLibrary.groupBy'; // 'none' | 'type' | 'date' | 'folder'
	const LS_FOLDERS_FIRST = 'zotero.modernLibrary.foldersFirst';
	const LS_RECURSIVE = 'zotero.modernLibrary.recursive';
	const LS_READING_QUEUE = 'zotero.workspace.readingQueue';
	const LS_READING_MRU = 'zotero.workspace.readingMru';

	const SORT_OPTIONS = [
		{ id: 'dateAdded', label: '添加时间', defaultDir: 'desc' },
		{ id: 'dateModified', label: '修改时间', defaultDir: 'desc' },
		{ id: 'lastRead', label: '最近阅读', defaultDir: 'desc' },
		{ id: 'title', label: '名称', defaultDir: 'asc' },
		{ id: 'date', label: '发布日期', defaultDir: 'desc' },
		{ id: 'creator', label: '创建者', defaultDir: 'asc' },
		{ id: 'annotations', label: '批注数量', defaultDir: 'desc' },
		{ id: 'type', label: '文件类型', defaultDir: 'asc' },
	];

	const GROUP_OPTIONS = [
		{ id: 'none', label: '不分组' },
		{ id: 'date', label: '按时间段' },
		{ id: 'type', label: '按类型' },
		{ id: 'folder', label: '按文件夹' },
	];

	const SCOPE_OPTIONS = [
		{ id: 'folder', label: '目录' },
		{ id: 'all', label: '全部文档' },
		{ id: 'unfiled', label: '未分类' },
		{ id: 'recent', label: '最近添加' },
		{ id: 'annotated', label: '有批注' },
		{ id: 'trash', label: '回收站' },
	];

	const TYPE_FILTERS = [
		{ id: 'all', label: '全部' },
		{ id: 'pdf', label: 'PDF' },
		{ id: 'epub', label: 'EPUB' },
		{ id: 'note', label: '笔记' },
		{ id: 'web', label: '网页' },
	];

	const DENSITY_OPTIONS = [
		{ id: 'compact', label: '紧凑' },
		{ id: 'standard', label: '标准' },
		{ id: 'spacious', label: '宽松' },
	];

	const ITEM_TYPE_LABELS = {
		journalArticle: '论文',
		conferencePaper: '会议',
		book: '书籍',
		bookSection: '章节',
		report: '报告',
		webpage: '网页',
		blogPost: '博客',
		preprint: '预印本',
		thesis: '学位论文',
		document: '文档',
		presentation: '演示',
		magazineArticle: '杂志',
		newspaperArticle: '新闻',
		manuscript: '手稿',
		note: '笔记',
		attachment: '附件',
	};

	const SVG_SPECS = {
		back: {
			viewBox: '0 0 16 16',
			sw: '1.7',
			shapes: [['path', { d: 'M10 3.5L5.5 8l4.5 4.5' }]],
		},
		forward: {
			viewBox: '0 0 16 16',
			sw: '1.7',
			shapes: [['path', { d: 'M6 3.5L10.5 8 6 12.5' }]],
		},
		up: {
			viewBox: '0 0 16 16',
			sw: '1.7',
			shapes: [['path', { d: 'M8 12.5V3.8M4.3 7.5L8 3.8l3.7 3.7' }]],
		},
		chevronRight: {
			viewBox: '0 0 16 16',
			sw: '1.6',
			shapes: [['path', { d: 'M6.2 4.2L9.8 8l-3.6 3.8' }]],
		},
		chevronDown: {
			viewBox: '0 0 16 16',
			sw: '1.6',
			shapes: [['path', { d: 'M4.2 6.2L8 9.8l3.8-3.6' }]],
		},
		library: {
			viewBox: '0 0 20 20',
			sw: '1.6',
			shapes: [
				['path', { d: 'M3.5 4.5h3.2v11H3.5z' }],
				['path', { d: 'M8.4 4.5h3.2v11H8.4z' }],
				['path', { d: 'M13.2 5l3.1 10.5' }],
			],
		},
		folder: {
			viewBox: '0 0 24 24',
			sw: '1.5',
			shapes: [
				['path', {
					d: 'M3 7.2A2.2 2.2 0 0 1 5.2 5h4.1c.58 0 1.14.23 1.55.64l1.21 1.22c.41.41.97.64 1.55.64h5.19A2.2 2.2 0 0 1 21 9.7v7.6a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 17.3V7.2z',
					fill: 'currentColor',
					'fill-opacity': '0.16',
				}],
			],
		},
		folderSolid: {
			viewBox: '0 0 24 24',
			sw: '0',
			shapes: [
				['path', {
					d: 'M2.5 7.4A2.4 2.4 0 0 1 4.9 5h4.05c.6 0 1.17.24 1.6.66l1.1 1.1c.32.32.75.5 1.2.5H19.1A2.4 2.4 0 0 1 21.5 9.66v.84h-19v-3.1z',
					fill: 'currentColor',
					opacity: '0.78',
				}],
				['rect', {
					x: '2.5',
					y: '8.7',
					width: '19',
					height: '11.3',
					rx: '2.4',
					fill: 'currentColor',
				}],
			],
		},
		folderPlus: {
			viewBox: '0 0 20 20',
			sw: '1.6',
			shapes: [
				['path', { d: 'M3 6a1.5 1.5 0 0 1 1.5-1.5h3.4l1.5 1.6h6.1A1.5 1.5 0 0 1 17 7.6v6.9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5V6z' }],
				['path', { d: 'M10 8.8v4.4M7.8 11h4.4' }],
			],
		},
		grid: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['rect', { x: '2.2', y: '2.2', width: '4.6', height: '4.6', rx: '1.1' }],
				['rect', { x: '9.2', y: '2.2', width: '4.6', height: '4.6', rx: '1.1' }],
				['rect', { x: '2.2', y: '9.2', width: '4.6', height: '4.6', rx: '1.1' }],
				['rect', { x: '9.2', y: '9.2', width: '4.6', height: '4.6', rx: '1.1' }],
			],
		},
		list: {
			viewBox: '0 0 16 16',
			sw: '1.6',
			shapes: [
				['path', { d: 'M2.5 4h11M2.5 8h11M2.5 12h11' }],
			],
		},
		sort: {
			viewBox: '0 0 16 16',
			sw: '1.55',
			shapes: [
				['path', { d: 'M5.2 12.5V3.5M2.8 5.9L5.2 3.5l2.4 2.4' }],
				['path', { d: 'M10.8 3.5v9M8.4 10.1l2.4 2.4 2.4-2.4' }],
			],
		},
		search: {
			viewBox: '0 0 20 20',
			sw: '1.75',
			shapes: [
				['circle', { cx: '9', cy: '9', r: '5.8' }],
				['path', { d: 'M13.3 13.3L17 17' }],
			],
		},
		filter: {
			viewBox: '0 0 16 16',
			sw: '1.55',
			shapes: [
				['path', { d: 'M2.5 3.5h11l-4.2 5v4l-2.6-1.3V8.5L2.5 3.5z' }],
			],
		},
		plus: {
			viewBox: '0 0 16 16',
			sw: '1.8',
			shapes: [['path', { d: 'M8 3.2v9.6M3.2 8h9.6' }]],
		},
		more: {
			viewBox: '0 0 16 16',
			sw: '0',
			shapes: [
				['circle', { cx: '3.5', cy: '8', r: '1.25', fill: 'currentColor' }],
				['circle', { cx: '8', cy: '8', r: '1.25', fill: 'currentColor' }],
				['circle', { cx: '12.5', cy: '8', r: '1.25', fill: 'currentColor' }],
			],
		},
		close: {
			viewBox: '0 0 16 16',
			sw: '1.7',
			shapes: [['path', { d: 'M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6' }]],
		},
		check: {
			viewBox: '0 0 16 16',
			sw: '1.9',
			shapes: [['path', { d: 'M3.5 8.2l3 3 6-6.2' }]],
		},
		pdf: {
			viewBox: '0 0 20 20',
			sw: '1.55',
			shapes: [
				['path', { d: 'M5.2 2.5h6.1l3.9 3.9v11.1a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1z' }],
				['path', { d: 'M11.2 2.5v4h4' }],
				['path', { d: 'M7 11.8h6M7 14.4h3.8' }],
			],
		},
		epub: {
			viewBox: '0 0 20 20',
			sw: '1.55',
			shapes: [
				['path', { d: 'M4 3.5A1.5 1.5 0 0 1 5.5 2H16v14.8H5.5A1.5 1.5 0 0 0 4 18.3V3.5z' }],
				['path', { d: 'M4 15.2A1.5 1.5 0 0 1 5.5 13.7H16' }],
			],
		},
		note: {
			viewBox: '0 0 20 20',
			sw: '1.55',
			shapes: [
				['path', { d: 'M4.5 3h11A1.5 1.5 0 0 1 17 4.5v8l-4.2 4.5H4.5A1.5 1.5 0 0 1 3 15.5v-11A1.5 1.5 0 0 1 4.5 3z' }],
				['path', { d: 'M12.5 17v-4a.5.5 0 0 1 .5-.5h4' }],
			],
		},
		web: {
			viewBox: '0 0 20 20',
			sw: '1.5',
			shapes: [
				['circle', { cx: '10', cy: '10', r: '6.8' }],
				['path', { d: 'M3.4 10h13.2M10 3.2c1.9 2 2.9 4.3 2.9 6.8S11.9 14.8 10 16.8M10 3.2C8.1 5.2 7.1 7.5 7.1 10s1 4.8 2.9 6.8' }],
			],
		},
		doc: {
			viewBox: '0 0 20 20',
			sw: '1.55',
			shapes: [
				['rect', { x: '4', y: '2.5', width: '12', height: '15', rx: '1.7' }],
				['path', { d: 'M7 7h6M7 10.2h6M7 13.4h4' }],
			],
		},
		ann: {
			viewBox: '0 0 16 16',
			sw: '1.45',
			shapes: [
				['path', { d: 'M3.5 12.2l7.4-7.4 2.2 2.2-7.4 7.4L3 15l.5-2.8z' }],
			],
		},
		trash: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['path', { d: 'M2.8 4.2h10.4M6 4.2V2.8h4v1.4M4.2 4.2l.7 9h6.2l.7-9' }],
			],
		},
		restore: {
			viewBox: '0 0 16 16',
			sw: '1.55',
			shapes: [
				['path', { d: 'M3.5 8a4.5 4.5 0 1 0 1.4-3.3L3 6.5' }],
				['path', { d: 'M3 3.5v3h3' }],
			],
		},
		move: {
			viewBox: '0 0 16 16',
			sw: '1.55',
			shapes: [
				['path', { d: 'M2 4.8A1.3 1.3 0 0 1 3.3 3.5h2.8l1.2 1.3h5.4A1.3 1.3 0 0 1 14 6.1v5.6a1.3 1.3 0 0 1-1.3 1.3H3.3A1.3 1.3 0 0 1 2 11.7V4.8z' }],
				['path', { d: 'M6.2 8.8h4M8.5 7l1.8 1.8-1.8 1.8' }],
			],
		},
		copy: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['rect', { x: '5.5', y: '5.5', width: '7.5', height: '7.5', rx: '1.4' }],
				['path', { d: 'M10.5 5.5V4.2A1.2 1.2 0 0 0 9.3 3H4.2A1.2 1.2 0 0 0 3 4.2v5.1a1.2 1.2 0 0 0 1.2 1.2h1.3' }],
			],
		},
		edit: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['path', { d: 'M3.2 12.8l.7-3.1 6.7-6.7 2.4 2.4-6.7 6.7-3.1.7z' }],
			],
		},
		external: {
			viewBox: '0 0 16 16',
			sw: '1.55',
			shapes: [
				['path', { d: 'M9 3h4v4M13 3L7.2 8.8M6.5 3.5H4.2A1.2 1.2 0 0 0 3 4.7v7.1A1.2 1.2 0 0 0 4.2 13h7.1a1.2 1.2 0 0 0 1.2-1.2V9.5' }],
			],
		},
		refresh: {
			viewBox: '0 0 16 16',
			sw: '1.55',
			shapes: [
				['path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.5-3.7L13 5.6' }],
				['path', { d: 'M13 2.8v2.8h-2.8' }],
			],
		},
		finder: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['rect', { x: '2.2', y: '2.5', width: '11.6', height: '11', rx: '2' }],
				['path', { d: 'M2.2 6h11.6M5.2 9.5h5.6' }],
			],
		},
		layers: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['path', { d: 'M8 2.5L13.5 5.5 8 8.5 2.5 5.5 8 2.5z' }],
				['path', { d: 'M2.5 8.5L8 11.5l5.5-3M2.5 11.2L8 14.2l5.5-3' }],
			],
		},
		upload: {
			viewBox: '0 0 24 24',
			sw: '1.6',
			shapes: [
				['path', { d: 'M12 16V4M7 9l5-5 5 5' }],
				['path', { d: 'M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16' }],
			],
		},
		classic: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.6' }],
				['path', { d: 'M6 2.5v11' }],
			],
		},
		sparkles: {
			viewBox: '0 0 16 16',
			sw: '1.5',
			shapes: [
				['path', { d: 'M8 2l1.3 3.7L13 7l-3.7 1.3L8 12 6.7 8.3 3 7l3.7-1.3L8 2z' }],
			],
		},
		empty: {
			viewBox: '0 0 48 48',
			sw: '1.8',
			shapes: [
				['path', { d: 'M8 15.5A3.5 3.5 0 0 1 11.5 12h7.6l3.4 3.6h14A3.5 3.5 0 0 1 40 19.1v14.4A3.5 3.5 0 0 1 36.5 37h-25A3.5 3.5 0 0 1 8 33.5v-18z' }],
				['path', { d: 'M18 26h12', opacity: '0.5' }],
			],
		},
	};

	const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

	// Global preferences (shared across library tabs)
	function loadPref(key, fallback) {
		try {
			let v = window.localStorage?.getItem(key);
			return v === null || v === undefined ? fallback : v;
		}
		catch (_) {
			return fallback;
		}
	}

	function savePref(key, value) {
		try {
			window.localStorage?.setItem(key, String(value));
		}
		catch (_) {}
	}

	function isEnabled() {
		return loadPref(LS_ENABLED, 'true') !== 'false';
	}

	function setEnabled(flag) {
		savePref(LS_ENABLED, flag ? 'true' : 'false');
	}

	function h(tag, attrs = null, ...children) {
		let node = document.createElementNS(HTML_NS, tag);
		if (attrs) {
			for (let [k, v] of Object.entries(attrs)) {
				if (v === null || v === undefined || v === false) continue;
				if (k === 'className') node.className = v;
				else if (k === 'style' && typeof v === 'object') {
					for (let [sk, sv] of Object.entries(v)) {
						if (sk.startsWith('--')) node.style.setProperty(sk, sv);
						else node.style[sk] = sv;
					}
				}
				else if (k === 'dataset' && typeof v === 'object') {
					for (let [dk, dv] of Object.entries(v)) {
						node.dataset[dk] = String(dv);
					}
				}
				else if (v === true) node.setAttribute(k, k);
				else node.setAttribute(k, String(v));
			}
		}
		for (let child of children) {
			appendChild(node, child);
		}
		return node;
	}

	function appendChild(node, child) {
		if (child === null || child === undefined || child === false) return;
		if (Array.isArray(child)) {
			for (let sub of child) appendChild(node, sub);
		}
		else if (typeof child === 'string' || typeof child === 'number') {
			node.appendChild(document.createTextNode(String(child)));
		}
		else {
			node.appendChild(child);
		}
	}

	function icon(name, cls = '') {
		let spec = SVG_SPECS[name] || SVG_SPECS.doc;
		let svg = document.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('viewBox', spec.viewBox);
		svg.setAttribute('fill', 'none');
		if (spec.sw !== '0') {
			svg.setAttribute('stroke', 'currentColor');
			svg.setAttribute('stroke-width', spec.sw);
			svg.setAttribute('stroke-linecap', 'round');
			svg.setAttribute('stroke-linejoin', 'round');
		}
		if (cls) svg.setAttribute('class', cls);
		for (let [t, attrs] of spec.shapes) {
			let el = document.createElementNS(SVG_NS, t);
			for (let [k, v] of Object.entries(attrs)) {
				el.setAttribute(k, v);
			}
			svg.appendChild(el);
		}
		return svg;
	}

	function parseZoteroDate(str) {
		if (!str) return 0;
		try {
			if (typeof Zotero.Date?.sqlToDate === 'function' && /^\d{4}-\d{2}-\d{2}/.test(str)) {
				let d = Zotero.Date.sqlToDate(str, true);
				if (d && !Number.isNaN(d.getTime())) return d.getTime();
			}
		}
		catch (_) {}
		let parsed = Date.parse(str.replace(' ', 'T') + (str.includes('Z') || str.includes('+') ? '' : 'Z'));
		if (!Number.isNaN(parsed)) return parsed;
		let local = Date.parse(str);
		return Number.isNaN(local) ? 0 : local;
	}

	function formatShortDate(ms) {
		if (!ms) return '—';
		let d = new Date(ms);
		let now = new Date();
		let startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		let startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
		let dayDiff = Math.round((startOfToday - startOfDay) / 86400000);
		let pad = n => String(n).padStart(2, '0');
		let hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
		if (dayDiff === 0) return `今天 ${hhmm}`;
		if (dayDiff === 1) return `昨天 ${hhmm}`;
		if (dayDiff > 1 && dayDiff < 7) return `${dayDiff} 天前`;
		if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	}

	function formatYearOrDate(raw) {
		if (!raw) return '—';
		let s = String(raw).trim();
		let m = s.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?/);
		if (!m) return s.slice(0, 12);
		if (m[2] && m[3]) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
		if (m[2]) return `${m[1]}-${m[2].padStart(2, '0')}`;
		return m[1];
	}

	function getDateGroupLabel(ms) {
		if (!ms) return '更早';
		let d = new Date(ms);
		let now = new Date();
		let startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		let startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
		let dayDiff = Math.round((startOfToday - startOfDay) / 86400000);
		if (dayDiff <= 0) return '今天';
		if (dayDiff === 1) return '昨天';
		if (dayDiff < 7) return '最近 7 天';
		if (dayDiff < 30) return '最近 30 天';
		if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1} 月`;
		return `${d.getFullYear()} 年`;
	}

	function readWorkspaceReadingMaps() {
		let queueMap = new Map();
		let mruMap = new Map();
		try {
			let rawQueue = window.localStorage?.getItem(LS_READING_QUEUE);
			if (rawQueue) {
				let arr = JSON.parse(rawQueue);
				if (Array.isArray(arr)) {
					for (let rec of arr) {
						if (rec && rec.itemID) queueMap.set(Number(rec.itemID), rec);
					}
				}
			}
			let rawMru = window.localStorage?.getItem(LS_READING_MRU);
			if (rawMru) {
				let entries = JSON.parse(rawMru);
				if (Array.isArray(entries)) {
					for (let pair of entries) {
						if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[0].startsWith('item:')) {
							let id = parseInt(pair[0].slice(5), 10);
							let ts = Number(pair[1]) || 0;
							if (id && ts) mruMap.set(id, ts);
						}
					}
				}
			}
		}
		catch (_) {}
		return { queueMap, mruMap };
	}

	function getPrimaryAttachment(item) {
		if (!item) return null;
		if (item.isAttachment?.()) return item;
		if (item.isNote?.() || item.isAnnotation?.()) return null;
		try {
			let attIDs = item.getAttachments?.() || [];
			let fallback = null;
			for (let id of attIDs) {
				let att = Zotero.Items.get(id);
				if (!att || att.deleted) continue;
				if (att.isPDFAttachment?.() || att.isEPUBAttachment?.()) {
					return att;
				}
				if (!fallback) fallback = att;
			}
			return fallback;
		}
		catch (_) {
			return null;
		}
	}

	function getItemKindInfo(item, att) {
		if (!item) return { kind: 'doc', label: '文档', badgeClass: 'is-doc' };
		if (item.isNote?.()) return { kind: 'note', label: '笔记', badgeClass: 'is-note' };
		if (att?.isPDFAttachment?.() || item.isPDFAttachment?.()) {
			return { kind: 'pdf', label: 'PDF', badgeClass: 'is-pdf' };
		}
		if (att?.isEPUBAttachment?.() || item.isEPUBAttachment?.()) {
			return { kind: 'epub', label: 'EPUB', badgeClass: 'is-epub' };
		}
		if (att?.isSnapshotAttachment?.() || item.isSnapshotAttachment?.()) {
			return { kind: 'web', label: '快照', badgeClass: 'is-web' };
		}
		let typeName = '';
		try {
			typeName = Zotero.ItemTypes.getName(item.itemTypeID) || '';
		}
		catch (_) {}
		if (typeName === 'webpage' || typeName === 'blogPost') {
			return { kind: 'web', label: ITEM_TYPE_LABELS[typeName] || '网页', badgeClass: 'is-web' };
		}
		if (typeName === 'book' || typeName === 'bookSection') {
			return { kind: 'book', label: ITEM_TYPE_LABELS[typeName] || '书籍', badgeClass: 'is-book' };
		}
		if (typeName === 'journalArticle' || typeName === 'conferencePaper' || typeName === 'preprint' || typeName === 'thesis') {
			return { kind: 'paper', label: ITEM_TYPE_LABELS[typeName] || '论文', badgeClass: 'is-paper' };
		}
		return {
			kind: 'doc',
			label: ITEM_TYPE_LABELS[typeName] || '文档',
			badgeClass: 'is-doc',
		};
	}

	function getItemDisplayTitle(item, att) {
		try {
			if (item.isNote?.()) {
				let t = item.getNoteTitle?.() || '';
				return t.trim() || '(无标题笔记)';
			}
			let t = item.getField?.('title') || '';
			if (!t && att) t = att.getField?.('title') || '';
			return String(t || '(无标题)').trim();
		}
		catch (_) {
			return '(无标题)';
		}
	}

	function getItemCreatorSummary(item) {
		try {
			if (item.isRegularItem?.()) {
				let summary = item.firstCreator || '';
				if (!summary) {
					let creators = item.getCreators?.() || [];
					if (creators.length) {
						let c = creators[0];
						summary = c.lastName || c.name || c.firstName || '';
						if (creators.length > 1 && summary) summary += ' 等';
					}
				}
				return summary;
			}
			return '';
		}
		catch (_) {
			return '';
		}
	}

	function getCollectionBreadcrumb(col) {
		let parts = [];
		let cur = col;
		let guard = 0;
		while (cur && guard++ < 20) {
			parts.unshift(cur);
			cur = cur.parentID ? Zotero.Collections.get(cur.parentID) : null;
		}
		return parts;
	}

	function isDescendantCollection(candidateColID, ancestorColID) {
		if (!candidateColID || !ancestorColID) return false;
		let cur = Zotero.Collections.get(candidateColID);
		let guard = 0;
		while (cur && guard++ < 40) {
			if (cur.id === ancestorColID) return true;
			cur = cur.parentID ? Zotero.Collections.get(cur.parentID) : null;
		}
		return false;
	}

	function getLibraryDisplayName(libraryID) {
		try {
			let lib = Zotero.Libraries.get(libraryID);
			if (lib && lib.libraryType !== 'user' && lib.name) return lib.name;
		}
		catch (_) {}
		return '我的文库';
	}

	// ---- Per-LibraryView Controller ----

	const _instances = new WeakMap();

	class ModernLibraryController {
		constructor(libraryView) {
			this.libraryView = libraryView;
			this.root = null;
			this.destroyed = false;

			this.libraryID = Zotero.Libraries.userLibraryID;
			this.scope = 'folder'; // 'folder' | 'all' | 'unfiled' | 'recent' | 'annotated' | 'trash'
			this.currentColID = null; // null = library root
			this.recursive = loadPref(LS_RECURSIVE, 'false') === 'true';
			this.typeFilter = 'all';
			this.filterQuery = '';

			this.viewMode = loadPref(LS_VIEW_MODE, 'grid') === 'list' ? 'list' : 'grid';
			this.density = loadPref(LS_DENSITY, 'standard');
			if (!['compact', 'standard', 'spacious'].includes(this.density)) this.density = 'standard';
			this.sortBy = loadPref(LS_SORT_BY, 'dateAdded');
			if (!SORT_OPTIONS.some(o => o.id === this.sortBy)) this.sortBy = 'dateAdded';
			this.sortDir = loadPref(LS_SORT_DIR, 'desc') === 'asc' ? 'asc' : 'desc';
			this.groupBy = loadPref(LS_GROUP_BY, 'none');
			if (!GROUP_OPTIONS.some(o => o.id === this.groupBy)) this.groupBy = 'none';
			this.foldersFirst = loadPref(LS_FOLDERS_FIRST, 'true') !== 'false';
			this.foldersCollapsed = false;

			// History stack
			this.history = [{ scope: 'folder', colID: null, libraryID: this.libraryID }];
			this.historyIndex = 0;

			// Cached snapshot
			this._loading = false;
			this._collectionsByID = new Map();
			this._childCollectionsMap = new Map(); // parentID|0 -> Collection[]
			this._recursiveCountCache = new Map(); // colID -> { items, folders }
			this._allItemsCache = [];
			this._trashedItemsCache = [];
			this._entries = []; // rendered flat order for Shift+Click & arrow nav
			this._selected = new Set(); // 'col:<id>' | 'item:<id>'
			this._lastClickedKey = null;

			// Popovers & overlays
			this._openPopover = null;
			this._openModal = null;
			this._dragPayload = null;
			this._externalDragDepth = 0;
			this._refreshTimer = null;
			this._notifierID = null;
			this._syncingFromLegacy = false;

			// DOM refs
			this._headerEl = null;
			this._scopeBarEl = null;
			this._canvasEl = null;
			this._actionBarEl = null;
			this._dropOverlayEl = null;
			this._filterInputEl = null;
			this._filterClearEl = null;
			this._sortBtnEl = null;
			this._breadcrumbEl = null;
			this._countEl = null;
			this._backBtn = null;
			this._fwdBtn = null;
			this._upBtn = null;
			this._gridBtn = null;
			this._listBtn = null;

			this._swipeAccumX = 0;
			this._swipeResetTimer = null;
			this._lastSwipeNavAt = 0;

			this._onGlobalClick = this._handleGlobalClick.bind(this);
			this._onGlobalKeyDown = this._handleGlobalKeyDown.bind(this);
			this._onPointerBackForward = this._handlePointerBackForward.bind(this);
			this._onWheelSwipe = this._handleWheelSwipe.bind(this);
		}

		mount() {
			let treesBox = this.libraryView.getElement('zotero-trees');
			if (!treesBox) return;
			this._buildSkeleton(treesBox);
			this.applyModeAttribute();

			document.addEventListener('mousedown', this._onGlobalClick, true);
			document.addEventListener('keydown', this._onGlobalKeyDown, false);
			this.root?.addEventListener('mouseup', this._onPointerBackForward, true);
			this.root?.addEventListener('wheel', this._onWheelSwipe, { passive: true });
			this.root?.addEventListener('swipe', (e) => {
				if (this.destroyed || !isEnabled() || !this.libraryView.isVisible || this._openModal) return;
				// SimpleGestureEvent: DIRECTION_LEFT = 4, DIRECTION_RIGHT = 8
				// On macOS, swipe right reveals previous page (back); swipe left goes forward.
				if (e.direction === 8) {
					e.preventDefault();
					this.goBack();
				}
				else if (e.direction === 4) {
					e.preventDefault();
					this.goForward();
				}
			});

			if (Zotero.Notifier?.registerObserver) {
				this._notifierID = Zotero.Notifier.registerObserver({
					notify: (event, type, ids) => {
						if (this.destroyed) return;
						if (type === 'collection' || type === 'collection-item' || type === 'item-tag' || type === 'tag') {
							this.scheduleRefresh(160);
						}
						else if (type === 'item' && (event === 'add' || event === 'modify' || event === 'delete' || event === 'trash' || event === 'refresh')) {
							this.scheduleRefresh(event === 'modify' ? 280 : 140);
						}
					},
				}, ['item', 'collection', 'collection-item', 'item-tag', 'tag'], 'modernLibrary');
			}

			this.syncFromLegacySelection();
			void this.refreshDataAndRender();
		}

		destroy() {
			this.destroyed = true;
			clearTimeout(this._refreshTimer);
			clearTimeout(this._swipeResetTimer);
			this.closePopover();
			this.closeModal();
			document.removeEventListener('mousedown', this._onGlobalClick, true);
			document.removeEventListener('keydown', this._onGlobalKeyDown, false);
			this.root?.removeEventListener('mouseup', this._onPointerBackForward, true);
			this.root?.removeEventListener('wheel', this._onWheelSwipe);
			if (this._notifierID && Zotero.Notifier?.unregisterObserver) {
				try {
					Zotero.Notifier.unregisterObserver(this._notifierID);
				}
				catch (_) {}
				this._notifierID = null;
			}
			this.root?.remove();
			this.root = null;
		}

		applyModeAttribute() {
			let active = isEnabled();
			if (active) {
				this.libraryView.setAttribute('modern-library', 'true');
				if (this.root) this.root.hidden = false;
			}
			else {
				this.libraryView.removeAttribute('modern-library');
				if (this.root) this.root.hidden = true;
			}
		}

		syncFromLegacySelection() {
			if (!isEnabled() || this._syncingFromLegacy) return;
			let rows = this.libraryView.getCollectionTreeRows?.() || [];
			if (!rows.length) return;
			let row = rows[0];
			if (row.isLibrary?.()) {
				this.libraryID = row.ref?.libraryID || Zotero.Libraries.userLibraryID;
				this.scope = 'folder';
				this.currentColID = null;
			}
			else if (row.isCollection?.()) {
				this.libraryID = row.ref?.libraryID || Zotero.Libraries.userLibraryID;
				this.scope = 'folder';
				this.currentColID = row.ref?.id || null;
			}
			else if (row.isUnfiled?.()) {
				this.libraryID = row.ref?.libraryID || Zotero.Libraries.userLibraryID;
				this.scope = 'unfiled';
				this.currentColID = null;
			}
			else if (row.isTrash?.()) {
				this.libraryID = row.ref?.libraryID || Zotero.Libraries.userLibraryID;
				this.scope = 'trash';
				this.currentColID = null;
			}
		}

		async revealItems(itemIDs) {
			if (!isEnabled() || !itemIDs?.length) return false;
			let targetItem = Zotero.Items.get(itemIDs[0]);
			if (!targetItem) return false;
			let owner = targetItem.parentItemID ? Zotero.Items.get(targetItem.parentItemID) : targetItem;
			if (!owner) return false;

			let libID = owner.libraryID || Zotero.Libraries.userLibraryID;
			let cols = owner.getCollections?.() || [];
			let nextScope = owner.deleted ? 'trash' : (cols.length ? 'folder' : 'unfiled');
			let nextColID = (!owner.deleted && cols.length) ? cols[0] : null;
			this._navigate({ libraryID: libID, scope: nextScope, colID: nextColID, pushHistory: true, clearFilter: true });
			await this.refreshDataAndRender();
			this._selected.clear();
			for (let id of itemIDs) {
				let it = Zotero.Items.get(id);
				let own = it?.parentItemID ? Zotero.Items.get(it.parentItemID) : it;
				if (own) this._selected.add(`item:${own.id}`);
			}
			this.renderCanvas();
			this.renderActionBar();
			let firstKey = [...this._selected][0];
			if (firstKey) {
				let el = this._canvasEl?.querySelector(`[data-entry-key="${CSS.escape(firstKey)}"]`);
				el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
			}
			return true;
		}

		_buildSkeleton(treesBox) {
			let root = h('div', {
				className: `zml-root zml-density-${this.density}`,
				tabindex: '-1',
				dataset: { view: this.viewMode },
			});

			// Header Bar
			this._backBtn = h('button', { className: 'zml-icon-btn', type: 'button', title: '后退 (⌘[)' }, icon('back'));
			this._backBtn.addEventListener('click', () => this.goBack());
			this._fwdBtn = h('button', { className: 'zml-icon-btn', type: 'button', title: '前进 (⌘])' }, icon('forward'));
			this._fwdBtn.addEventListener('click', () => this.goForward());
			this._upBtn = h('button', { className: 'zml-icon-btn', type: 'button', title: '返回上一级 (⌘↑)' }, icon('up'));
			this._upBtn.addEventListener('click', () => this.goUp());

			this._breadcrumbEl = h('div', { className: 'zml-breadcrumbs' });
			this._countEl = h('span', { className: 'zml-header-count' });

			let headerLeft = h('div', { className: 'zml-header-left' },
				h('div', { className: 'zml-nav-btns' }, this._backBtn, this._fwdBtn, this._upBtn),
				this._breadcrumbEl,
				this._countEl,
			);

			// Inline filter input
			this._filterInputEl = h('input', {
				className: 'zml-filter-input',
				type: 'text',
				placeholder: '筛选当前视图…',
				spellcheck: 'false',
			});
			this._filterClearEl = h('button', {
				className: 'zml-filter-clear',
				type: 'button',
				title: '清空筛选',
				hidden: true,
			}, icon('close'));
			this._filterInputEl.addEventListener('input', () => {
				this.filterQuery = this._filterInputEl.value || '';
				this._filterClearEl.hidden = !this.filterQuery;
				this.renderCanvas();
				this.updateHeaderState();
			});
			this._filterClearEl.addEventListener('click', () => {
				this.filterQuery = '';
				this._filterInputEl.value = '';
				this._filterClearEl.hidden = true;
				this._filterInputEl.focus();
				this.renderCanvas();
				this.updateHeaderState();
			});
			let filterWrap = h('div', { className: 'zml-filter-wrap' },
				icon('search', 'zml-filter-icon'),
				this._filterInputEl,
				this._filterClearEl,
			);

			// Global search button
			let globalSearchBtn = h('button', {
				className: 'zml-pill-btn zml-global-search-btn',
				type: 'button',
				title: '全局搜索文档、笔记、标注 (⌘K)',
			},
				icon('search'),
				h('span', null, '全局'),
				h('kbd', null, '⌘K'),
			);
			globalSearchBtn.addEventListener('click', () => {
				try { ZoteroGlobalSearch?.open(); }
				catch (_) {}
			});

			// View mode toggle
			this._gridBtn = h('button', {
				className: 'zml-seg-btn',
				type: 'button',
				title: '平铺视图',
			}, icon('grid'));
			this._listBtn = h('button', {
				className: 'zml-seg-btn',
				type: 'button',
				title: '列表视图',
			}, icon('list'));
			this._gridBtn.addEventListener('click', () => this.setViewMode('grid'));
			this._listBtn.addEventListener('click', () => this.setViewMode('list'));
			let viewSeg = h('div', { className: 'zml-segmented' }, this._gridBtn, this._listBtn);

			// Sort button
			this._sortBtnEl = h('button', {
				className: 'zml-pill-btn zml-sort-btn',
				type: 'button',
				title: '排序与分组方式',
			});
			this._sortBtnEl.addEventListener('click', (e) => {
				e.stopPropagation();
				this.toggleSortPopover(this._sortBtnEl);
			});

			// New button
			let newBtn = h('button', {
				className: 'zml-primary-btn',
				type: 'button',
				title: '新建文件夹、导入文件或新建笔记',
			},
				icon('plus'),
				h('span', null, '新建'),
			);
			newBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.toggleNewMenu(newBtn);
			});

			// Overflow menu
			let moreBtn = h('button', {
				className: 'zml-icon-btn zml-more-btn',
				type: 'button',
				title: '更多视图选项',
			}, icon('more'));
			moreBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.toggleMoreMenu(moreBtn);
			});

			let headerRight = h('div', { className: 'zml-header-right' },
				filterWrap,
				globalSearchBtn,
				viewSeg,
				this._sortBtnEl,
				newBtn,
				moreBtn,
			);

			this._headerEl = h('div', { className: 'zml-header' }, headerLeft, headerRight);

			// Scope & Filter strip
			this._scopeBarEl = h('div', { className: 'zml-scope-bar' });

			// Scrollable canvas
			this._canvasEl = h('div', { className: 'zml-canvas' });
			this._canvasEl.addEventListener('click', (e) => {
				if (e.target === this._canvasEl || e.target.classList?.contains('zml-canvas-inner')) {
					if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
						this._selected.clear();
						this._lastClickedKey = null;
						this._updateSelectionDOM();
						this.renderActionBar();
					}
				}
			});
			this._canvasEl.addEventListener('contextmenu', (e) => {
				if (e.target.closest('.zml-card, .zml-folder-card, .zml-row, button, input')) return;
				e.preventDefault();
				e.stopPropagation();
				this.openCanvasContextMenu(e.clientX, e.clientY);
			});
			root.addEventListener('contextmenu', (e) => {
				if (e.target.closest('.zml-card, .zml-folder-card, .zml-row, .zml-header, .zml-scope-bar, button, input')) return;
				e.preventDefault();
				e.stopPropagation();
				this.openCanvasContextMenu(e.clientX, e.clientY);
			});

			// External file drag-drop import
			this._dropOverlayEl = h('div', { className: 'zml-drop-overlay', hidden: true },
				h('div', { className: 'zml-drop-card' },
					icon('upload', 'zml-drop-icon'),
					h('div', { className: 'zml-drop-title' }, '松开即可导入到当前位置'),
					h('div', { className: 'zml-drop-sub' }, '支持 PDF、EPUB 等文件直接归入当前文件夹'),
				),
			);

			root.addEventListener('dragenter', (e) => this._handleExternalDragEnter(e));
			root.addEventListener('dragover', (e) => this._handleExternalDragOver(e));
			root.addEventListener('dragleave', (e) => this._handleExternalDragLeave(e));
			root.addEventListener('drop', (e) => this._handleExternalDrop(e));

			// Floating multi-select action bar
			this._actionBarEl = h('div', { className: 'zml-action-bar', hidden: true });

			root.appendChild(this._headerEl);
			root.appendChild(this._scopeBarEl);
			root.appendChild(this._canvasEl);
			root.appendChild(this._actionBarEl);
			root.appendChild(this._dropOverlayEl);

			treesBox.appendChild(root);
			this.root = root;
			this.updateHeaderState();
			this.renderScopeBar();
		}

		// ---- State & Navigation ----

		setViewMode(mode) {
			if (this.viewMode === mode) return;
			this.viewMode = mode;
			savePref(LS_VIEW_MODE, mode);
			if (this.root) this.root.dataset.view = mode;
			this.updateHeaderState();
			this.renderCanvas();
		}

		setDensity(density) {
			this.density = density;
			savePref(LS_DENSITY, density);
			if (this.root) {
				this.root.classList.remove('zml-density-compact', 'zml-density-standard', 'zml-density-spacious');
				this.root.classList.add(`zml-density-${density}`);
			}
		}

		setSort(sortBy, explicitDir = null) {
			if (explicitDir) {
				this.sortBy = sortBy;
				this.sortDir = explicitDir;
			}
			else if (this.sortBy === sortBy) {
				this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
			}
			else {
				let spec = SORT_OPTIONS.find(o => o.id === sortBy);
				this.sortBy = sortBy;
				this.sortDir = spec?.defaultDir || 'asc';
			}
			savePref(LS_SORT_BY, this.sortBy);
			savePref(LS_SORT_DIR, this.sortDir);
			this.updateHeaderState();
			this.renderCanvas();
		}

		setGroupBy(groupBy) {
			this.groupBy = groupBy;
			savePref(LS_GROUP_BY, groupBy);
			this.renderCanvas();
		}

		setFoldersFirst(flag) {
			this.foldersFirst = !!flag;
			savePref(LS_FOLDERS_FIRST, this.foldersFirst ? 'true' : 'false');
			this.renderCanvas();
		}

		setRecursive(flag) {
			this.recursive = !!flag;
			savePref(LS_RECURSIVE, this.recursive ? 'true' : 'false');
			this.renderScopeBar();
			this.renderCanvas();
			this.updateHeaderState();
		}

		_navigate({ libraryID = this.libraryID, scope = 'folder', colID = null, pushHistory = true, clearFilter = false } = {}) {
			let changed = this.libraryID !== libraryID || this.scope !== scope || this.currentColID !== colID;
			this.libraryID = libraryID;
			this.scope = scope;
			this.currentColID = colID;
			if (clearFilter) {
				this.filterQuery = '';
				if (this._filterInputEl) this._filterInputEl.value = '';
				if (this._filterClearEl) this._filterClearEl.hidden = true;
			}
			this._selected.clear();
			this._lastClickedKey = null;

			if (pushHistory && changed) {
				this.history = this.history.slice(0, this.historyIndex + 1);
				this.history.push({ libraryID, scope, colID });
				if (this.history.length > 60) {
					this.history.shift();
				}
				this.historyIndex = this.history.length - 1;
			}

			this._syncLegacyTreeQuietly();
			this.updateHeaderState();
			this.renderScopeBar();
			this.renderCanvas();
			this.renderActionBar();
		}

		_syncLegacyTreeQuietly() {
			if (!this.libraryView.collectionsView) return;
			this._syncingFromLegacy = true;
			Promise.resolve().then(async () => {
				try {
					let rowID = null;
					if (this.scope === 'folder') {
						rowID = this.currentColID ? `C${this.currentColID}` : `L${this.libraryID}`;
					}
					else if (this.scope === 'unfiled') {
						rowID = `U${this.libraryID}`;
					}
					else if (this.scope === 'trash') {
						rowID = `T${this.libraryID}`;
					}
					else {
						rowID = `L${this.libraryID}`;
					}
					await this.libraryView.collectionsView.selectByID(rowID);
				}
				catch (_) {}
				finally {
					this._syncingFromLegacy = false;
				}
			});
		}

		goBack() {
			if (this.historyIndex <= 0) return;
			this.historyIndex--;
			let entry = this.history[this.historyIndex];
			this._navigate({ ...entry, pushHistory: false });
		}

		goForward() {
			if (this.historyIndex >= this.history.length - 1) return;
			this.historyIndex++;
			let entry = this.history[this.historyIndex];
			this._navigate({ ...entry, pushHistory: false });
		}

		goUp() {
			if (this.scope !== 'folder') {
				this._navigate({ scope: 'folder', colID: null, pushHistory: true });
				return;
			}
			if (this.currentColID) {
				let col = this._collectionsByID.get(this.currentColID) || Zotero.Collections.get(this.currentColID);
				this._navigate({ scope: 'folder', colID: col?.parentID || null, pushHistory: true });
			}
		}

		scheduleRefresh(delay = 180) {
			clearTimeout(this._refreshTimer);
			this._refreshTimer = setTimeout(() => {
				void this.refreshDataAndRender();
			}, delay);
		}

		async refreshDataAndRender() {
			if (this.destroyed || this._loading) return;
			this._loading = true;
			try {
				await Zotero.initializationPromise;
				let libID = this.libraryID || Zotero.Libraries.userLibraryID;
				this.libraryID = libID;

				// 1. Load collections tree for fast lookup & counts
				let cols = Zotero.Collections.getByLibrary(libID, true) || [];
				let byID = new Map();
				let childMap = new Map();
				for (let c of cols) {
					if (!c || c.deleted) continue;
					byID.set(c.id, c);
					let pid = c.parentID || 0;
					if (!childMap.has(pid)) childMap.set(pid, []);
					childMap.get(pid).push(c);
				}
				for (let arr of childMap.values()) {
					arr.sort((a, b) => collator.compare(a.name || '', b.name || ''));
				}
				this._collectionsByID = byID;
				this._childCollectionsMap = childMap;

				// Verify currentColID still exists
				if (this.scope === 'folder' && this.currentColID && !byID.has(this.currentColID)) {
					this.currentColID = null;
				}

				// 2. Load non-trashed top-level items & trashed items
				let { queueMap, mruMap } = readWorkspaceReadingMaps();
				let rawItems = await Zotero.Items.getAll(libID, true, false, false);
				let allCache = [];
				let trashedCache = [];
				let directItemIDsByCol = new Map();

				for (let it of rawItems) {
					if (!it || it.isAnnotation?.()) continue;
					if (it.parentItemID) continue; // Only top-level rows in file browser
					let rec = this._buildItemRecord(it, queueMap, mruMap);
					if (it.deleted) {
						trashedCache.push(rec);
					}
					else {
						allCache.push(rec);
						for (let cid of rec.colIDs) {
							if (!directItemIDsByCol.has(cid)) directItemIDsByCol.set(cid, new Set());
							directItemIDsByCol.get(cid).add(rec.id);
						}
					}
				}

				// 3. Compute recursive item & subfolder counts per collection
				let recCache = new Map();
				let computeCounts = (colID) => {
					if (recCache.has(colID)) return recCache.get(colID);
					let itemSet = new Set(directItemIDsByCol.get(colID) || []);
					let subCols = childMap.get(colID) || [];
					let folderCount = subCols.length;
					for (let sc of subCols) {
						let sub = computeCounts(sc.id);
						folderCount += sub.folders;
						for (let id of sub.itemSet) itemSet.add(id);
					}
					let res = { itemSet, items: itemSet.size, folders: folderCount, directItems: (directItemIDsByCol.get(colID) || new Set()).size };
					recCache.set(colID, res);
					return res;
				};
				for (let cid of byID.keys()) {
					computeCounts(cid);
				}

				this._recursiveCountCache = recCache;
				this._allItemsCache = allCache;
				this._trashedItemsCache = trashedCache;

				// Drop stale selections
				for (let key of [...this._selected]) {
					if (key.startsWith('col:')) {
						let cid = parseInt(key.slice(4), 10);
						if (!byID.has(cid)) this._selected.delete(key);
					}
					else if (key.startsWith('item:')) {
						let iid = parseInt(key.slice(5), 10);
						let pool = this.scope === 'trash' ? trashedCache : allCache;
						if (!pool.some(r => r.id === iid)) this._selected.delete(key);
					}
				}
			}
			catch (e) {
				Zotero.logError(e);
			}
			finally {
				this._loading = false;
				if (!this.destroyed) {
					this.updateHeaderState();
					this.renderScopeBar();
					this.renderCanvas();
					this.renderActionBar();
				}
			}
		}

		_buildItemRecord(it, queueMap, mruMap) {
			let att = getPrimaryAttachment(it);
			let kindInfo = getItemKindInfo(it, att);
			let title = getItemDisplayTitle(it, att);
			let creator = getItemCreatorSummary(it);
			let colIDs = [];
			try {
				colIDs = it.getCollections?.() || [];
			}
			catch (_) {}

			let primaryColName = '';
			if (colIDs.length) {
				let c = this._collectionsByID.get(colIDs[0]) || Zotero.Collections.get(colIDs[0]);
				if (c) primaryColName = c.name || '';
			}

			let annotationCount = 0;
			let lastPage = null;
			let pagesCount = null;
			let readTs = 0;
			if (att) {
				try {
					annotationCount = att.getAnnotations?.().length || 0;
				}
				catch (_) {}
				try {
					let lp = att.getAttachmentLastPageIndex?.();
					if (typeof lp === 'number' && lp >= 0) lastPage = lp + 1;
				}
				catch (_) {}
				let q = queueMap.get(att.id);
				if (q) {
					if (!lastPage && q.lastPage) lastPage = q.lastPage;
					if (typeof q.pagesCount === 'number' && q.pagesCount > 0) pagesCount = q.pagesCount;
					if (q.lastAccessed) readTs = Math.max(readTs, Number(q.lastAccessed) || 0);
				}
				let mru = mruMap.get(att.id);
				if (mru) readTs = Math.max(readTs, mru);
			}

			let dateAddedMs = parseZoteroDate(it.dateAdded || att?.dateAdded || '');
			let dateModMs = Math.max(
				parseZoteroDate(it.dateModified || ''),
				parseZoteroDate(att?.dateModified || ''),
			);
			let dateAddedAttMs = parseZoteroDate(att?.dateAdded || '');
			if (dateAddedAttMs > dateAddedMs) dateAddedMs = dateAddedAttMs;

			let dateRaw = '';
			let datePubMs = 0;
			try {
				dateRaw = it.getField?.('date') || '';
				if (dateRaw) datePubMs = parseZoteroDate(dateRaw);
			}
			catch (_) {}

			let tags = [];
			try {
				let rawTags = it.getTags?.() || [];
				for (let t of rawTags) {
					let color = null;
					try {
						let colObj = Zotero.Tags.getColor(it.libraryID, t.tag);
						if (colObj) color = colObj.color;
					}
					catch (_) {}
					tags.push({ name: t.tag, color });
				}
			}
			catch (_) {}

			return {
				entryType: 'item',
				key: `item:${it.id}`,
				id: it.id,
				item: it,
				att,
				openItemID: att ? att.id : it.id,
				title,
				creator,
				kind: kindInfo.kind,
				kindLabel: kindInfo.label,
				badgeClass: kindInfo.badgeClass,
				colIDs,
				primaryColName,
				annotationCount,
				lastPage,
				pagesCount,
				readTs,
				dateAddedMs,
				dateModMs,
				datePubMs,
				dateRaw,
				tags,
				deleted: !!it.deleted,
			};
		}

		// ---- Header & Scope Bar Rendering ----

		updateHeaderState() {
			if (!this._headerEl) return;
			this._backBtn.disabled = this.historyIndex <= 0;
			this._fwdBtn.disabled = this.historyIndex >= this.history.length - 1;
			this._upBtn.disabled = this.scope === 'folder' && !this.currentColID;

			this._gridBtn.classList.toggle('is-active', this.viewMode === 'grid');
			this._listBtn.classList.toggle('is-active', this.viewMode === 'list');

			// Sort button label
			let sortSpec = SORT_OPTIONS.find(o => o.id === this.sortBy) || SORT_OPTIONS[0];
			this._sortBtnEl.textContent = '';
			this._sortBtnEl.appendChild(icon('sort'));
			this._sortBtnEl.appendChild(h('span', null, `${sortSpec.label} ${this.sortDir === 'asc' ? '↑' : '↓'}`));

			// Breadcrumbs
			this._breadcrumbEl.textContent = '';
			let libName = getLibraryDisplayName(this.libraryID);
			let rootBtn = h('button', {
				className: `zml-crumb${(this.scope === 'folder' && !this.currentColID) ? ' is-current' : ''}`,
				type: 'button',
				title: `返回「${libName}」根目录`,
			},
				icon('library', 'zml-crumb-lib-icon'),
				h('span', null, libName),
			);
			rootBtn.addEventListener('click', () => {
				this._navigate({ scope: 'folder', colID: null, pushHistory: true });
			});
			this._attachFolderDropTarget(rootBtn, null);
			this._breadcrumbEl.appendChild(rootBtn);

			if (this.scope === 'folder' && this.currentColID) {
				let curCol = this._collectionsByID.get(this.currentColID) || Zotero.Collections.get(this.currentColID);
				if (curCol) {
					let chain = getCollectionBreadcrumb(curCol);
					for (let i = 0; i < chain.length; i++) {
						let c = chain[i];
						let isLast = i === chain.length - 1;
						this._breadcrumbEl.appendChild(icon('chevronRight', 'zml-crumb-sep'));
						let seg = h('button', {
							className: `zml-crumb${isLast ? ' is-current' : ''}`,
							type: 'button',
							title: c.name,
						}, c.name);
						if (!isLast) {
							seg.addEventListener('click', () => {
								this._navigate({ scope: 'folder', colID: c.id, pushHistory: true });
							});
						}
						this._attachFolderDropTarget(seg, c.id);
						this._breadcrumbEl.appendChild(seg);
					}
				}
			}
			else if (this.scope !== 'folder') {
				let spec = SCOPE_OPTIONS.find(s => s.id === this.scope);
				if (spec) {
					this._breadcrumbEl.appendChild(icon('chevronRight', 'zml-crumb-sep'));
					this._breadcrumbEl.appendChild(h('span', { className: 'zml-crumb is-current' }, spec.label));
				}
			}

			// Count pill
			let { folders, items } = this._getFilteredEntries();
			let parts = [];
			if (folders.length) parts.push(`${folders.length} 个文件夹`);
			if (items.length || !folders.length) parts.push(`${items.length} 项`);
			this._countEl.textContent = parts.join(' · ');
		}

		renderScopeBar() {
			if (!this._scopeBarEl) return;
			this._scopeBarEl.textContent = '';

			let left = h('div', { className: 'zml-scope-left' });
			for (let opt of SCOPE_OPTIONS) {
				let isActive = this.scope === opt.id;
				let countText = '';
				if (opt.id === 'trash' && this._trashedItemsCache.length) {
					countText = String(this._trashedItemsCache.length);
				}
				else if (opt.id === 'all' && this._allItemsCache.length) {
					countText = String(this._allItemsCache.length);
				}
				let btn = h('button', {
					className: `zml-chip${isActive ? ' is-active' : ''}`,
					type: 'button',
				},
					opt.label,
					countText ? h('span', { className: 'zml-chip-count' }, countText) : null,
				);
				btn.addEventListener('click', () => {
					if (opt.id === 'folder') {
						this._navigate({ scope: 'folder', colID: this.currentColID, pushHistory: true });
					}
					else if (opt.id === 'recent') {
						this.sortBy = 'dateAdded';
						this.sortDir = 'desc';
						savePref(LS_SORT_BY, this.sortBy);
						savePref(LS_SORT_DIR, this.sortDir);
						this._navigate({ scope: 'recent', colID: null, pushHistory: true });
					}
					else {
						this._navigate({ scope: opt.id, colID: null, pushHistory: true });
					}
				});
				left.appendChild(btn);
			}

			// Recursive toggle when inside a folder that has subfolders
			if (this.scope === 'folder') {
				let subCols = this._childCollectionsMap.get(this.currentColID || 0) || [];
				if (subCols.length) {
					let recBtn = h('button', {
						className: `zml-chip zml-chip-toggle${this.recursive ? ' is-on' : ''}`,
						type: 'button',
						title: '展开显示所有子文件夹中的文档',
					},
						icon('layers', 'zml-chip-icon'),
						h('span', null, '含子目录'),
					);
					recBtn.addEventListener('click', () => this.setRecursive(!this.recursive));
					left.appendChild(h('span', { className: 'zml-scope-sep' }));
					left.appendChild(recBtn);
				}
			}

			// Right side: type filters
			let right = h('div', { className: 'zml-scope-right' });
			for (let tf of TYPE_FILTERS) {
				let btn = h('button', {
					className: `zml-type-chip${this.typeFilter === tf.id ? ' is-active' : ''}`,
					type: 'button',
				}, tf.label);
				btn.addEventListener('click', () => {
					this.typeFilter = tf.id;
					this.renderScopeBar();
					this.renderCanvas();
					this.updateHeaderState();
				});
				right.appendChild(btn);
			}

			this._scopeBarEl.appendChild(left);
			this._scopeBarEl.appendChild(right);
		}

		// ---- Filtering, Sorting & Grouping ----

		_getFilteredEntries() {
			let folders = [];
			let items = [];
			let q = this.filterQuery.trim().toLowerCase();

			if (this.scope === 'folder') {
				let pid = this.currentColID || 0;
				folders = (this._childCollectionsMap.get(pid) || []).map(c => {
					let counts = this._recursiveCountCache.get(c.id) || { items: 0, folders: 0, directItems: 0 };
					return {
						entryType: 'folder',
						key: `col:${c.id}`,
						id: c.id,
						col: c,
						title: c.name || '(未命名)',
						itemCount: counts.items,
						directItemCount: counts.directItems,
						subfolderCount: counts.folders,
					};
				});

				if (this.recursive) {
					if (!this.currentColID) {
						items = this._allItemsCache.slice();
					}
					else {
						let counts = this._recursiveCountCache.get(this.currentColID);
						let idSet = counts?.itemSet || new Set();
						items = this._allItemsCache.filter(r => idSet.has(r.id));
					}
				}
				else if (!this.currentColID) {
					// Clean Finder-like root: show unfiled items alongside top-level folders
					items = this._allItemsCache.filter(r => !r.colIDs.length);
				}
				else {
					items = this._allItemsCache.filter(r => r.colIDs.includes(this.currentColID));
				}
			}
			else if (this.scope === 'all' || this.scope === 'recent') {
				items = this._allItemsCache.slice();
			}
			else if (this.scope === 'unfiled') {
				items = this._allItemsCache.filter(r => !r.colIDs.length);
			}
			else if (this.scope === 'annotated') {
				items = this._allItemsCache.filter(r => r.annotationCount > 0);
			}
			else if (this.scope === 'trash') {
				items = this._trashedItemsCache.slice();
			}

			// Type filter
			if (this.typeFilter !== 'all') {
				folders = [];
				items = items.filter(r => {
					if (this.typeFilter === 'pdf') return r.kind === 'pdf';
					if (this.typeFilter === 'epub') return r.kind === 'epub';
					if (this.typeFilter === 'note') return r.kind === 'note';
					if (this.typeFilter === 'web') return r.kind === 'web';
					return true;
				});
			}

			// Inline filter query
			if (q) {
				folders = folders.filter(f => f.title.toLowerCase().includes(q));
				items = items.filter(r => {
					if (r.title.toLowerCase().includes(q)) return true;
					if (r.creator && r.creator.toLowerCase().includes(q)) return true;
					if (r.primaryColName && r.primaryColName.toLowerCase().includes(q)) return true;
					if (r.tags.some(t => t.name.toLowerCase().includes(q))) return true;
					return false;
				});
			}

			// Sort folders
			folders.sort((a, b) => {
				let cmp = collator.compare(a.title, b.title);
				return (this.sortBy === 'title' && this.sortDir === 'desc') ? -cmp : cmp;
			});

			// Sort items
			let dir = this.sortDir === 'asc' ? 1 : -1;
			items.sort((a, b) => {
				let cmp = 0;
				switch (this.sortBy) {
					case 'title':
						cmp = collator.compare(a.title, b.title);
						break;
					case 'dateAdded':
						cmp = (a.dateAddedMs || 0) - (b.dateAddedMs || 0);
						break;
					case 'dateModified':
						cmp = (a.dateModMs || 0) - (b.dateModMs || 0);
						break;
					case 'lastRead':
						cmp = (a.readTs || 0) - (b.readTs || 0);
						if (!cmp) cmp = (a.dateModMs || 0) - (b.dateModMs || 0);
						break;
					case 'date':
						cmp = (a.datePubMs || 0) - (b.datePubMs || 0);
						if (!cmp) cmp = collator.compare(a.dateRaw || '', b.dateRaw || '');
						break;
					case 'creator':
						cmp = collator.compare(a.creator || '', b.creator || '');
						break;
					case 'annotations':
						cmp = (a.annotationCount || 0) - (b.annotationCount || 0);
						break;
					case 'type':
						cmp = collator.compare(a.kindLabel || '', b.kindLabel || '');
						break;
				}
				if (cmp === 0) cmp = collator.compare(a.title, b.title);
				return cmp * dir;
			});

			return { folders, items };
		}

		// ---- Main Canvas Rendering ----

		renderCanvas() {
			if (!this._canvasEl) return;
			let scrollTop = this._canvasEl.scrollTop;
			this._canvasEl.textContent = '';

			let { folders, items } = this._getFilteredEntries();
			let inner = h('div', { className: 'zml-canvas-inner' });

			// Empty state
			if (!folders.length && !items.length) {
				let emptyTitle = this.filterQuery
					? '没有匹配的文件或文件夹'
					: (this.scope === 'trash' ? '回收站是空的' : '这个目录还没有文档');
				let emptySub = this.filterQuery
					? '试试更换筛选关键词，或使用 ⌘K 进行全局检索'
					: (this.scope === 'folder' ? '可以直接把 PDF / EPUB 拖到这里导入，或点击下方按钮新建' : '当前筛选条件下暂无内容');

				let actions = h('div', { className: 'zml-empty-actions' });
				if (this.filterQuery || this.typeFilter !== 'all') {
					let resetBtn = h('button', { className: 'zml-pill-btn', type: 'button' }, '清除筛选');
					resetBtn.addEventListener('click', () => {
						this.filterQuery = '';
						this.typeFilter = 'all';
						if (this._filterInputEl) this._filterInputEl.value = '';
						if (this._filterClearEl) this._filterClearEl.hidden = true;
						this.renderScopeBar();
						this.renderCanvas();
						this.updateHeaderState();
					});
					actions.appendChild(resetBtn);
				}
				else if (this.scope === 'folder') {
					let newColBtn = h('button', { className: 'zml-pill-btn', type: 'button' }, icon('folderPlus'), h('span', null, '新建文件夹'));
					newColBtn.addEventListener('click', () => this.promptCreateFolder(this.currentColID));
					let importBtn = h('button', { className: 'zml-primary-btn', type: 'button' }, icon('plus'), h('span', null, '导入文件'));
					importBtn.addEventListener('click', () => this.importFilesToCurrentFolder());
					actions.appendChild(newColBtn);
					actions.appendChild(importBtn);
				}

				inner.appendChild(h('div', { className: 'zml-empty' },
					icon('empty', 'zml-empty-icon'),
					h('div', { className: 'zml-empty-title' }, emptyTitle),
					h('div', { className: 'zml-empty-sub' }, emptySub),
					actions,
				));
				this._entries = [];
				this._canvasEl.appendChild(inner);
				return;
			}

			// Remember flat entry order for Shift+Click & keyboard nav
			this._entries = this.foldersFirst
				? [...folders, ...items]
				: [...folders, ...items]; // fallback kept predictable

			if (this.viewMode === 'list') {
				this._renderListView(inner, folders, items);
			}
			else {
				this._renderGridView(inner, folders, items);
			}

			this._canvasEl.appendChild(inner);
			this._canvasEl.scrollTop = scrollTop;
		}

		_groupItems(items) {
			if (this.groupBy === 'none' || !items.length) {
				return [{ key: '__all__', label: null, items }];
			}
			let groups = new Map();
			let order = [];
			for (let r of items) {
				let gKey = '';
				let gLabel = '';
				if (this.groupBy === 'type') {
					gKey = r.kindLabel;
					gLabel = r.kindLabel;
				}
				else if (this.groupBy === 'folder') {
					gKey = r.primaryColName || '__unfiled__';
					gLabel = r.primaryColName || '未分类';
				}
				else if (this.groupBy === 'date') {
					let ts = this.sortBy === 'dateModified' ? r.dateModMs : (this.sortBy === 'lastRead' ? (r.readTs || r.dateModMs) : r.dateAddedMs);
					gLabel = getDateGroupLabel(ts);
					gKey = gLabel;
				}
				if (!groups.has(gKey)) {
					groups.set(gKey, { key: gKey, label: gLabel, items: [] });
					order.push(gKey);
				}
				groups.get(gKey).items.push(r);
			}
			if (this.groupBy === 'type' || this.groupBy === 'folder') {
				order.sort((a, b) => {
					if (a === '__unfiled__') return 1;
					if (b === '__unfiled__') return -1;
					return collator.compare(groups.get(a).label, groups.get(b).label);
				});
			}
			return order.map(k => groups.get(k));
		}

		_renderGridView(inner, folders, items) {
			let showColPath = this.scope !== 'folder' || this.recursive;

			if (folders.length && this.foldersFirst) {
				let head = h('button', { className: 'zml-section-head', type: 'button' },
					icon(this.foldersCollapsed ? 'chevronRight' : 'chevronDown', 'zml-section-chevron'),
					h('span', { className: 'zml-section-title' }, '文件夹'),
					h('span', { className: 'zml-section-count' }, String(folders.length)),
				);
				head.addEventListener('click', () => {
					this.foldersCollapsed = !this.foldersCollapsed;
					this.renderCanvas();
				});
				inner.appendChild(head);
				if (!this.foldersCollapsed) {
					let grid = h('div', { className: 'zml-folder-grid' });
					for (let f of folders) grid.appendChild(this._createFolderCard(f));
					inner.appendChild(grid);
				}
			}

			if (items.length || (!this.foldersFirst && folders.length)) {
				if (this.foldersFirst && folders.length && this.groupBy === 'none') {
					inner.appendChild(h('div', { className: 'zml-section-head is-static' },
						h('span', { className: 'zml-section-title' }, '文档'),
						h('span', { className: 'zml-section-count' }, String(items.length)),
					));
				}

				if (!this.foldersFirst && folders.length && this.groupBy === 'none') {
					let mixedGrid = h('div', { className: 'zml-card-grid' });
					for (let f of folders) mixedGrid.appendChild(this._createFolderCard(f));
					for (let r of items) mixedGrid.appendChild(this._createItemCard(r, showColPath));
					inner.appendChild(mixedGrid);
				}
				else {
					let groups = this._groupItems(items);
					for (let g of groups) {
						if (g.label) {
							inner.appendChild(h('div', { className: 'zml-section-head is-static' },
								h('span', { className: 'zml-section-title' }, g.label),
								h('span', { className: 'zml-section-count' }, String(g.items.length)),
							));
						}
						let grid = h('div', { className: 'zml-card-grid' });
						for (let r of g.items) {
							grid.appendChild(this._createItemCard(r, showColPath));
						}
						inner.appendChild(grid);
					}
				}
			}
		}

		_createFolderCard(f) {
			let metaParts = [];
			if (f.itemCount > 0) metaParts.push(`${f.itemCount} 篇`);
			if (f.subfolderCount > 0) metaParts.push(`${f.subfolderCount} 子目录`);
			let metaText = metaParts.length ? metaParts.join(' · ') : '空文件夹';

			let moreBtn = h('button', {
				className: 'zml-card-more',
				type: 'button',
				title: '更多操作',
			}, icon('more'));
			moreBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = moreBtn.getBoundingClientRect();
				this.openFolderContextMenu(f, rect.left, rect.bottom + 4);
			});

			let card = h('div', {
				className: `zml-folder-card${this._selected.has(f.key) ? ' is-selected' : ''}`,
				dataset: { entryKey: f.key },
				draggable: 'true',
				title: f.title,
			},
				h('div', { className: 'zml-folder-icon-wrap' }, icon('folderSolid', 'zml-folder-icon')),
				h('div', { className: 'zml-folder-info' },
					h('div', { className: 'zml-folder-name' }, f.title),
					h('div', { className: 'zml-folder-meta' }, metaText),
				),
				moreBtn,
			);

			card.addEventListener('click', (e) => {
				if (e.target.closest('.zml-card-more')) return;
				this._handleEntryClick(e, f);
			});
			card.addEventListener('dblclick', (e) => {
				if (e.target.closest('.zml-card-more')) return;
				this._openEntry(f);
			});
			card.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (!this._selected.has(f.key)) {
					this._selected.clear();
					this._selected.add(f.key);
					this._lastClickedKey = f.key;
					this._updateSelectionDOM();
					this.renderActionBar();
				}
				this.openFolderContextMenu(f, e.clientX, e.clientY);
			});

			this._attachEntryDragSource(card, f);
			this._attachFolderDropTarget(card, f.id);
			return card;
		}

		_createItemCard(r, showColPath) {
			let primaryDateMs = this.sortBy === 'dateModified' ? r.dateModMs : (this.sortBy === 'lastRead' ? (r.readTs || r.dateModMs) : r.dateAddedMs);
			let dateText = this.sortBy === 'date' ? formatYearOrDate(r.dateRaw) : formatShortDate(primaryDateMs);

			let moreBtn = h('button', {
				className: 'zml-card-more',
				type: 'button',
				title: '更多操作',
			}, icon('more'));
			moreBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = moreBtn.getBoundingClientRect();
				this.openItemContextMenu(r, rect.left, rect.bottom + 4);
			});

			let badges = h('div', { className: 'zml-card-badges' },
				h('span', { className: `zml-kind-badge ${r.badgeClass}` }, r.kindLabel),
				r.annotationCount > 0
					? h('span', { className: 'zml-ann-badge', title: `${r.annotationCount} 条批注` },
						icon('ann'),
						String(r.annotationCount),
					)
					: null,
			);

			let subParts = [];
			if (r.creator) subParts.push(r.creator);
			if (showColPath && r.primaryColName) subParts.push(r.primaryColName);
			let subLine = subParts.length
				? h('div', { className: 'zml-card-sub' }, subParts.join(' · '))
				: null;

			let tagsEl = null;
			if (r.tags.length) {
				tagsEl = h('div', { className: 'zml-card-tags' });
				for (let t of r.tags.slice(0, 2)) {
					tagsEl.appendChild(h('span', { className: 'zml-tag-pill' },
						t.color ? h('span', { className: 'zml-tag-dot', style: { background: t.color } }) : null,
						t.name,
					));
				}
				if (r.tags.length > 2) {
					tagsEl.appendChild(h('span', { className: 'zml-tag-more' }, `+${r.tags.length - 2}`));
				}
			}

			let progressPct = 0;
			let progressLabel = '';
			if (r.lastPage && r.pagesCount) {
				progressPct = Math.min(100, Math.round((r.lastPage / r.pagesCount) * 100));
				progressLabel = `${r.lastPage}/${r.pagesCount}`;
			}
			else if (r.lastPage) {
				progressLabel = `P.${r.lastPage}`;
			}

			let footer = h('div', { className: 'zml-card-footer' },
				h('span', { className: 'zml-card-date' }, dateText),
				progressLabel ? h('span', { className: 'zml-card-progress-text' }, progressLabel) : null,
			);

			let card = h('div', {
				className: `zml-card${this._selected.has(r.key) ? ' is-selected' : ''}`,
				dataset: { entryKey: r.key },
				draggable: 'true',
				title: r.title,
			},
				h('div', { className: 'zml-card-top' }, badges, moreBtn),
				h('div', { className: 'zml-card-title' }, r.title),
				subLine,
				tagsEl,
				h('div', { className: 'zml-card-spacer' }),
				footer,
				progressPct > 0
					? h('div', { className: 'zml-card-progress-bar' },
						h('div', { className: 'zml-card-progress-fill', style: { width: `${progressPct}%` } }),
					)
					: null,
			);

			card.addEventListener('click', (e) => {
				if (e.target.closest('.zml-card-more')) return;
				this._handleEntryClick(e, r);
			});
			card.addEventListener('dblclick', (e) => {
				if (e.target.closest('.zml-card-more')) return;
				this._openEntry(r);
			});
			card.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (!this._selected.has(r.key)) {
					this._selected.clear();
					this._selected.add(r.key);
					this._lastClickedKey = r.key;
					this._updateSelectionDOM();
					this.renderActionBar();
				}
				this.openItemContextMenu(r, e.clientX, e.clientY);
			});

			this._attachEntryDragSource(card, r);
			return card;
		}

		_renderListView(inner, folders, items) {
			let showColPath = this.scope !== 'folder' || this.recursive;
			let dateColLabel = this.sortBy === 'dateModified'
				? '修改时间'
				: (this.sortBy === 'date' ? '发布日期' : (this.sortBy === 'lastRead' ? '最近阅读' : '添加时间'));
			let dateColSortKey = ['dateAdded', 'dateModified', 'date', 'lastRead'].includes(this.sortBy) ? this.sortBy : 'dateAdded';

			const makeHeaderCell = (label, sortKey, cls = '') => {
				let isSorted = sortKey && this.sortBy === sortKey;
				let cell = h('button', {
					className: `zml-list-th ${cls}${isSorted ? ' is-sorted' : ''}`,
					type: 'button',
					disabled: !sortKey,
				},
					h('span', null, label),
					isSorted ? h('span', { className: 'zml-sort-arrow' }, this.sortDir === 'asc' ? '↑' : '↓') : null,
				);
				if (sortKey) {
					cell.addEventListener('click', () => this.setSort(sortKey));
				}
				return cell;
			};

			let thead = h('div', { className: 'zml-list-head' },
				makeHeaderCell('名称', 'title', 'col-name'),
				makeHeaderCell('类型', 'type', 'col-type'),
				makeHeaderCell('创建者', 'creator', 'col-creator'),
				makeHeaderCell('批注', 'annotations', 'col-ann'),
				makeHeaderCell(dateColLabel, dateColSortKey, 'col-date'),
				makeHeaderCell('进度 / 内容', null, 'col-progress'),
			);
			inner.appendChild(thead);

			let listBody = h('div', { className: 'zml-list-body' });

			if (folders.length && this.foldersFirst) {
				for (let f of folders) listBody.appendChild(this._createFolderRow(f));
			}

			let groups = this._groupItems(items);
			for (let g of groups) {
				if (g.label) {
					listBody.appendChild(h('div', { className: 'zml-list-group' },
						h('span', null, g.label),
						h('span', { className: 'zml-section-count' }, String(g.items.length)),
					));
				}
				if (!this.foldersFirst && g === groups[0]) {
					for (let f of folders) listBody.appendChild(this._createFolderRow(f));
				}
				for (let r of g.items) {
					listBody.appendChild(this._createItemRow(r, showColPath));
				}
			}

			inner.appendChild(listBody);
		}

		_createFolderRow(f) {
			let metaParts = [];
			if (f.itemCount > 0) metaParts.push(`${f.itemCount} 篇`);
			if (f.subfolderCount > 0) metaParts.push(`${f.subfolderCount} 子目录`);
			let moreBtn = h('button', { className: 'zml-row-action', type: 'button', title: '更多操作' }, icon('more'));
			moreBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = moreBtn.getBoundingClientRect();
				this.openFolderContextMenu(f, rect.left, rect.bottom + 4);
			});

			let row = h('div', {
				className: `zml-row is-folder${this._selected.has(f.key) ? ' is-selected' : ''}`,
				dataset: { entryKey: f.key },
				draggable: 'true',
				title: f.title,
			},
				h('div', { className: 'zml-list-td col-name' },
					icon('folderSolid', 'zml-row-folder-icon'),
					h('span', { className: 'zml-row-title' }, f.title),
				),
				h('div', { className: 'zml-list-td col-type' },
					h('span', { className: 'zml-kind-badge is-folder' }, '文件夹'),
				),
				h('div', { className: 'zml-list-td col-creator' }, '—'),
				h('div', { className: 'zml-list-td col-ann' }, '—'),
				h('div', { className: 'zml-list-td col-date' }, '—'),
				h('div', { className: 'zml-list-td col-progress' },
					h('span', { className: 'zml-row-meta' }, metaParts.join(' · ') || '空'),
					h('div', { className: 'zml-row-actions' }, moreBtn),
				),
			);

			row.addEventListener('click', (e) => {
				if (e.target.closest('.zml-row-action')) return;
				this._handleEntryClick(e, f);
			});
			row.addEventListener('dblclick', (e) => {
				if (e.target.closest('.zml-row-action')) return;
				this._openEntry(f);
			});
			row.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (!this._selected.has(f.key)) {
					this._selected.clear();
					this._selected.add(f.key);
					this._lastClickedKey = f.key;
					this._updateSelectionDOM();
					this.renderActionBar();
				}
				this.openFolderContextMenu(f, e.clientX, e.clientY);
			});
			this._attachEntryDragSource(row, f);
			this._attachFolderDropTarget(row, f.id);
			return row;
		}

		_createItemRow(r, showColPath) {
			let primaryDateMs = this.sortBy === 'dateModified' ? r.dateModMs : (this.sortBy === 'lastRead' ? (r.readTs || r.dateModMs) : r.dateAddedMs);
			let dateText = this.sortBy === 'date' ? formatYearOrDate(r.dateRaw) : formatShortDate(primaryDateMs);

			let progressPct = 0;
			let progressText = '—';
			if (r.lastPage && r.pagesCount) {
				progressPct = Math.min(100, Math.round((r.lastPage / r.pagesCount) * 100));
				progressText = `${r.lastPage}/${r.pagesCount}`;
			}
			else if (r.lastPage) {
				progressText = `P.${r.lastPage}`;
			}

			let moreBtn = h('button', { className: 'zml-row-action', type: 'button', title: '更多操作' }, icon('more'));
			moreBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				let rect = moreBtn.getBoundingClientRect();
				this.openItemContextMenu(r, rect.left, rect.bottom + 4);
			});

			let fileIconName = ['pdf', 'epub', 'note', 'web'].includes(r.kind) ? r.kind : 'doc';

			let row = h('div', {
				className: `zml-row${this._selected.has(r.key) ? ' is-selected' : ''}`,
				dataset: { entryKey: r.key },
				draggable: 'true',
				title: r.title,
			},
				h('div', { className: 'zml-list-td col-name' },
					icon(fileIconName, `zml-row-file-icon ${r.badgeClass}`),
					h('span', { className: 'zml-row-title' }, r.title),
					showColPath && r.primaryColName
						? h('span', { className: 'zml-row-path-chip' }, r.primaryColName)
						: null,
					r.tags.slice(0, 1).map(t => h('span', { className: 'zml-tag-dot-inline', title: t.name, style: t.color ? { background: t.color } : null })),
				),
				h('div', { className: 'zml-list-td col-type' },
					h('span', { className: `zml-kind-badge ${r.badgeClass}` }, r.kindLabel),
				),
				h('div', { className: 'zml-list-td col-creator' }, r.creator || '—'),
				h('div', { className: 'zml-list-td col-ann' },
					r.annotationCount > 0
						? h('span', { className: 'zml-ann-badge' }, icon('ann'), String(r.annotationCount))
						: '—',
				),
				h('div', { className: 'zml-list-td col-date' }, dateText),
				h('div', { className: 'zml-list-td col-progress' },
					progressPct > 0
						? h('div', { className: 'zml-mini-progress' },
							h('div', { className: 'zml-mini-progress-track' },
								h('div', { className: 'zml-mini-progress-fill', style: { width: `${progressPct}%` } }),
							),
							h('span', null, progressText),
						)
						: h('span', { className: 'zml-row-meta' }, progressText),
					h('div', { className: 'zml-row-actions' }, moreBtn),
				),
			);

			row.addEventListener('click', (e) => {
				if (e.target.closest('.zml-row-action')) return;
				this._handleEntryClick(e, r);
			});
			row.addEventListener('dblclick', (e) => {
				if (e.target.closest('.zml-row-action')) return;
				this._openEntry(r);
			});
			row.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (!this._selected.has(r.key)) {
					this._selected.clear();
					this._selected.add(r.key);
					this._lastClickedKey = r.key;
					this._updateSelectionDOM();
					this.renderActionBar();
				}
				this.openItemContextMenu(r, e.clientX, e.clientY);
			});

			this._attachEntryDragSource(row, r);
			return row;
		}

		// ---- Selection & Keyboard ----

		_handleEntryClick(e, entry) {
			this.root?.focus?.();
			if (e.metaKey || e.ctrlKey) {
				if (this._selected.has(entry.key)) this._selected.delete(entry.key);
				else this._selected.add(entry.key);
				this._lastClickedKey = entry.key;
			}
			else if (e.shiftKey && this._lastClickedKey) {
				let idxA = this._entries.findIndex(x => x.key === this._lastClickedKey);
				let idxB = this._entries.findIndex(x => x.key === entry.key);
				if (idxA !== -1 && idxB !== -1) {
					let [start, end] = idxA < idxB ? [idxA, idxB] : [idxB, idxA];
					this._selected.clear();
					for (let i = start; i <= end; i++) {
						this._selected.add(this._entries[i].key);
					}
				}
				else {
					this._selected.clear();
					this._selected.add(entry.key);
					this._lastClickedKey = entry.key;
				}
			}
			else {
				this._selected.clear();
				this._selected.add(entry.key);
				this._lastClickedKey = entry.key;
			}
			this._updateSelectionDOM();
			this.renderActionBar();
		}

		_updateSelectionDOM() {
			if (!this._canvasEl) return;
			for (let el of this._canvasEl.querySelectorAll('[data-entry-key]')) {
				el.classList.toggle('is-selected', this._selected.has(el.dataset.entryKey));
			}
		}

		_getSelectedObjects() {
			let cols = [];
			let items = [];
			for (let key of this._selected) {
				if (key.startsWith('col:')) {
					let id = parseInt(key.slice(4), 10);
					let c = this._collectionsByID.get(id) || Zotero.Collections.get(id);
					if (c) cols.push(c);
				}
				else if (key.startsWith('item:')) {
					let id = parseInt(key.slice(5), 10);
					let it = Zotero.Items.get(id);
					if (it) items.push(it);
				}
			}
			return { cols, items };
		}

		async _openEntry(entry) {
			if (entry.entryType === 'folder') {
				this._navigate({ scope: 'folder', colID: entry.id, pushHistory: true, clearFilter: true });
				return;
			}
			if (entry.deleted) return;
			try {
				if (entry.att && (entry.att.isPDFAttachment?.() || entry.att.isEPUBAttachment?.() || entry.att.isSnapshotAttachment?.())) {
					await Zotero.Reader.open(entry.att.id);
				}
				else if (entry.item.isNote?.()) {
					await Zotero.Notes.open(entry.item.id);
				}
				else if (entry.att) {
					await ZoteroPane_Local.viewItems([entry.att]);
				}
				else {
					await ZoteroPane_Local.viewItems([entry.item]);
				}
			}
			catch (e) {
				Zotero.logError(e);
			}
		}

		_handleGlobalKeyDown(e) {
			if (this.destroyed || !isEnabled() || !this.libraryView.isVisible) return;
			if (document.getElementById('zotero-global-search-root')?.hidden === false) return;
			if (window.ZoteroMindPlanView?.isOpen || window.ZoteroMindGraphView?.isOpen) return;
			let active = document.activeElement;
			let inInput = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);

			if (e.key === 'Escape') {
				if (this._openModal) { this.closeModal(); return; }
				if (this._openPopover) { this.closePopover(); return; }
				if (this.filterQuery && active === this._filterInputEl) {
					this.filterQuery = '';
					this._filterInputEl.value = '';
					this._filterClearEl.hidden = true;
					this._filterInputEl.blur();
					this.renderCanvas();
					this.updateHeaderState();
				}
				return;
			}
			if (inInput || this._openModal) return;

			if ((e.metaKey || e.ctrlKey) && e.key === '[') {
				e.preventDefault();
				this.goBack();
			}
			else if ((e.metaKey || e.ctrlKey) && e.key === ']') {
				e.preventDefault();
				this.goForward();
			}
			else if ((e.metaKey || e.ctrlKey) && e.key === 'ArrowUp') {
				e.preventDefault();
				this.goUp();
			}
			else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
				if (this.root?.contains(active) || active === document.documentElement || active === document.body) {
					e.preventDefault();
					this._selected.clear();
					for (let entry of this._entries) this._selected.add(entry.key);
					this._updateSelectionDOM();
					this.renderActionBar();
				}
			}
			else if ((e.metaKey || e.ctrlKey) && e.key === 'Backspace' && this._selected.size) {
				e.preventDefault();
				if (this.scope === 'trash') {
					void this.deleteSelectedPermanently();
				}
				else {
					void this.trashSelected();
				}
			}
			else if (e.key === 'Enter' && this._selected.size === 1) {
				let key = [...this._selected][0];
				let entry = this._entries.find(x => x.key === key);
				if (entry) {
					e.preventDefault();
					void this._openEntry(entry);
				}
			}
			else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this._entries.length) {
				e.preventDefault();
				let idx = this._lastClickedKey ? this._entries.findIndex(x => x.key === this._lastClickedKey) : -1;
				let next = e.key === 'ArrowDown'
					? Math.min(this._entries.length - 1, idx + 1)
					: Math.max(0, idx < 0 ? 0 : idx - 1);
				let entry = this._entries[next];
				if (entry) {
					this._selected.clear();
					this._selected.add(entry.key);
					this._lastClickedKey = entry.key;
					this._updateSelectionDOM();
					this.renderActionBar();
					let el = this._canvasEl?.querySelector(`[data-entry-key="${CSS.escape(entry.key)}"]`);
					el?.scrollIntoView({ block: 'nearest' });
				}
			}
		}

		// ---- Floating Selection Action Bar ----

		renderActionBar() {
			if (!this._actionBarEl) return;
			let count = this._selected.size;
			if (!count) {
				this._actionBarEl.hidden = true;
				this._actionBarEl.textContent = '';
				return;
			}
			this._actionBarEl.hidden = false;
			this._actionBarEl.textContent = '';

			let { cols, items } = this._getSelectedObjects();

			this._actionBarEl.appendChild(h('span', { className: 'zml-ab-count' }, `已选 ${count} 项`));
			this._actionBarEl.appendChild(h('span', { className: 'zml-ab-sep' }));

			if (this.scope === 'trash') {
				let restoreBtn = h('button', { className: 'zml-ab-btn', type: 'button' }, icon('restore'), h('span', null, '还原'));
				restoreBtn.addEventListener('click', () => void this.restoreSelected());
				let delBtn = h('button', { className: 'zml-ab-btn is-danger', type: 'button' }, icon('trash'), h('span', null, '彻底删除'));
				delBtn.addEventListener('click', () => void this.deleteSelectedPermanently());
				this._actionBarEl.appendChild(restoreBtn);
				this._actionBarEl.appendChild(delBtn);
			}
			else {
				if (count === 1) {
					let entry = this._entries.find(x => x.key === [...this._selected][0]);
					if (entry) {
						let openBtn = h('button', { className: 'zml-ab-btn', type: 'button' },
							icon(entry.entryType === 'folder' ? 'folder' : 'external'),
							h('span', null, '打开'),
						);
						openBtn.addEventListener('click', () => void this._openEntry(entry));
						this._actionBarEl.appendChild(openBtn);
					}
				}

				if (items.length || cols.length) {
					let moveBtn = h('button', { className: 'zml-ab-btn', type: 'button' }, icon('move'), h('span', null, '移动到…'));
					moveBtn.addEventListener('click', () => this.openMoveDialog(cols, items));
					this._actionBarEl.appendChild(moveBtn);
				}

				if (items.length) {
					let copyBtn = h('button', { className: 'zml-ab-btn', type: 'button' }, icon('copy'), h('span', null, '复制标题'));
					copyBtn.addEventListener('click', () => this.copyTitles(items));
					this._actionBarEl.appendChild(copyBtn);
				}

				let trashBtn = h('button', { className: 'zml-ab-btn is-danger', type: 'button' }, icon('trash'), h('span', null, '移到回收站'));
				trashBtn.addEventListener('click', () => void this.trashSelected());
				this._actionBarEl.appendChild(trashBtn);
			}

			let cancelBtn = h('button', { className: 'zml-ab-close', type: 'button', title: '取消选择' }, icon('close'));
			cancelBtn.addEventListener('click', () => {
				this._selected.clear();
				this._lastClickedKey = null;
				this._updateSelectionDOM();
				this.renderActionBar();
			});
			this._actionBarEl.appendChild(cancelBtn);
		}

		// ---- Drag & Drop (Internal + External Import) ----

		_attachEntryDragSource(el, entry) {
			el.addEventListener('dragstart', (e) => {
				if (!this._selected.has(entry.key)) {
					this._selected.clear();
					this._selected.add(entry.key);
					this._lastClickedKey = entry.key;
					this._updateSelectionDOM();
					this.renderActionBar();
				}
				let { cols, items } = this._getSelectedObjects();
				this._dragPayload = {
					colIDs: cols.map(c => c.id),
					itemIDs: items.map(i => i.id),
					sourceColID: this.scope === 'folder' ? this.currentColID : null,
				};
				e.dataTransfer.effectAllowed = 'copyMove';
				try {
					e.dataTransfer.setData('text/x-zotero-ml-drag', JSON.stringify(this._dragPayload));
					e.dataTransfer.setData('text/plain', entry.title);
				}
				catch (_) {}
				el.classList.add('is-dragging');
			});
			el.addEventListener('dragend', () => {
				el.classList.remove('is-dragging');
				this._dragPayload = null;
				for (let d of this.root?.querySelectorAll('.is-drop-target') || []) {
					d.classList.remove('is-drop-target');
				}
			});
		}

		_attachFolderDropTarget(el, targetColID) {
			el.addEventListener('dragover', (e) => {
				if (!this._dragPayload) return;
				if (targetColID && this._dragPayload.colIDs.some(cid => cid === targetColID || isDescendantCollection(targetColID, cid))) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
				el.classList.add('is-drop-target');
			});
			el.addEventListener('dragleave', () => {
				el.classList.remove('is-drop-target');
			});
			el.addEventListener('drop', (e) => {
				if (!this._dragPayload) return;
				e.preventDefault();
				e.stopPropagation();
				el.classList.remove('is-drop-target');
				let payload = this._dragPayload;
				this._dragPayload = null;
				void this.moveObjectsToCollection(
					payload.colIDs.map(id => Zotero.Collections.get(id)).filter(Boolean),
					payload.itemIDs.map(id => Zotero.Items.get(id)).filter(Boolean),
					targetColID,
					{ sourceColID: payload.sourceColID, copy: e.altKey },
				);
			});
		}

		_handleExternalDragEnter(e) {
			if (this._dragPayload) return;
			if (!e.dataTransfer?.types?.includes?.('Files')) return;
			this._externalDragDepth++;
			if (this._dropOverlayEl) this._dropOverlayEl.hidden = false;
		}

		_handleExternalDragOver(e) {
			if (this._dragPayload) return;
			if (!e.dataTransfer?.types?.includes?.('Files')) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = 'copy';
		}

		_handleExternalDragLeave(e) {
			if (this._dragPayload) return;
			if (!e.dataTransfer?.types?.includes?.('Files')) return;
			this._externalDragDepth = Math.max(0, this._externalDragDepth - 1);
			if (this._externalDragDepth === 0 && this._dropOverlayEl) {
				this._dropOverlayEl.hidden = true;
			}
		}

		async _handleExternalDrop(e) {
			if (this._dragPayload) return;
			this._externalDragDepth = 0;
			if (this._dropOverlayEl) this._dropOverlayEl.hidden = true;
			let files = e.dataTransfer?.files;
			if (!files || !files.length) return;
			e.preventDefault();
			e.stopPropagation();
			let paths = [];
			for (let i = 0; i < files.length; i++) {
				let p = files[i].mozFullPath || files[i].path;
				if (p) paths.push(p);
			}
			if (!paths.length) return;
			await this._importFilePaths(paths);
		}

		async _importFilePaths(paths) {
			let libID = this.libraryID || Zotero.Libraries.userLibraryID;
			let targetColID = this.scope === 'folder' ? this.currentColID : null;
			for (let p of paths) {
				try {
					let att = await Zotero.Attachments.importFromFile({
						file: p,
						libraryID: libID,
						collections: targetColID ? [targetColID] : [],
					});
					if (att && targetColID) {
						try {
							att.addToCollection(targetColID);
							await att.saveTx();
						}
						catch (_) {}
					}
				}
				catch (e) {
					Zotero.logError(e);
				}
			}
			this.scheduleRefresh(120);
		}

		// ---- Actions ----

		async moveObjectsToCollection(cols, items, targetColID, { sourceColID = null, copy = false } = {}) {
			let changed = false;
			try {
				for (let col of cols) {
					if (targetColID && (col.id === targetColID || isDescendantCollection(targetColID, col.id))) continue;
					if (col.parentID === targetColID) continue;
					col.parentID = targetColID || false;
					await col.saveTx();
					changed = true;
				}
				for (let item of items) {
					if (targetColID) {
						item.addToCollection(targetColID);
					}
					if (!copy && sourceColID && sourceColID !== targetColID) {
						item.removeFromCollection(sourceColID);
					}
					await item.saveTx();
					changed = true;
				}
			}
			catch (e) {
				Zotero.logError(e);
			}
			if (changed) {
				this._selected.clear();
				this.scheduleRefresh(100);
			}
		}

		async trashSelected() {
			let { cols, items } = this._getSelectedObjects();
			if (!cols.length && !items.length) return;
			try {
				if (items.length) {
					await Zotero.Items.trashTx(items.map(i => i.id));
				}
				for (let col of cols) {
					await col.eraseTx();
				}
				this._selected.clear();
				this.scheduleRefresh(100);
			}
			catch (e) {
				Zotero.logError(e);
			}
		}

		async restoreSelected() {
			let { items } = this._getSelectedObjects();
			if (!items.length) return;
			try {
				for (let it of items) {
					it.deleted = false;
					await it.saveTx();
				}
				this._selected.clear();
				this.scheduleRefresh(100);
			}
			catch (e) {
				Zotero.logError(e);
			}
		}

		async deleteSelectedPermanently() {
			let { items } = this._getSelectedObjects();
			if (!items.length) return;
			let confirmed = Services.prompt.confirm(
				window,
				'彻底删除',
				`确定要永久删除选中的 ${items.length} 项吗？此操作无法撤销。`,
			);
			if (!confirmed) return;
			try {
				for (let it of items) {
					await it.eraseTx();
				}
				this._selected.clear();
				this.scheduleRefresh(100);
			}
			catch (e) {
				Zotero.logError(e);
			}
		}

		copyTitles(items) {
			let titles = items.map(it => {
				let att = getPrimaryAttachment(it);
				return getItemDisplayTitle(it, att);
			}).filter(Boolean);
			if (!titles.length) return;
			try {
				let helper = Components.classes['@mozilla.org/widget/clipboardhelper;1']
					.getService(Components.interfaces.nsIClipboardHelper);
				helper.copyString(titles.join('\n'));
			}
			catch (e) {
				Zotero.logError(e);
			}
		}

		async revealInFinder(item) {
			try {
				let att = getPrimaryAttachment(item);
				let file = att ? await att.getFilePathAsync() : null;
				if (!file) return;
				let nsFile = Zotero.File.pathToFile(file);
				nsFile?.reveal();
			}
			catch (e) {
				Zotero.logError(e);
			}
		}

		importFilesToCurrentFolder() {
			this._syncLegacyTreeQuietly();
			setTimeout(() => {
				try {
					ZoteroPane.addAttachmentFromDialog(false);
				}
				catch (e) {
					Zotero.logError(e);
				}
			}, 40);
		}

		// ---- Popovers & Menus ----

		closePopover() {
			if (this._openPopover) {
				this._openPopover.remove();
				this._openPopover = null;
			}
		}

		_handlePointerBackForward(e) {
			if (this.destroyed || !isEnabled() || !this.libraryView.isVisible) return;
			if (this._openModal) return;
			if (e.button === 3) {
				e.preventDefault();
				e.stopPropagation();
				this.goBack();
			}
			else if (e.button === 4) {
				e.preventDefault();
				e.stopPropagation();
				this.goForward();
			}
		}

		_handleWheelSwipe(e) {
			if (this.destroyed || !isEnabled() || !this.libraryView.isVisible) return;
			if (this._openModal || this._openPopover) return;
			if (e.ctrlKey || e.metaKey || e.shiftKey) return;
			// Ignore horizontal scrolls inside horizontally scrollable strips
			if (e.target?.closest?.('.zml-scope-bar')) return;

			let dx = e.deltaX || 0;
			let dy = e.deltaY || 0;
			if (Math.abs(dx) < Math.abs(dy) * 1.4 || Math.abs(dx) < 6) return;

			let now = Date.now();
			if (now - this._lastSwipeNavAt < 500) return;

			this._swipeAccumX += dx;
			clearTimeout(this._swipeResetTimer);
			this._swipeResetTimer = setTimeout(() => {
				this._swipeAccumX = 0;
			}, 180);

			if (this._swipeAccumX <= -95) {
				// Two-finger swipe right (natural scrolling): Go Back
				this._swipeAccumX = 0;
				this._lastSwipeNavAt = now;
				this.goBack();
			}
			else if (this._swipeAccumX >= 95) {
				// Two-finger swipe left (natural scrolling): Go Forward
				this._swipeAccumX = 0;
				this._lastSwipeNavAt = now;
				this.goForward();
			}
		}

		_showPopover(items, x, y, width = 220) {
			this.closePopover();
			let pop = h('div', { className: 'zml-popover', style: { minWidth: `${width}px` } });
			for (let node of items) pop.appendChild(node);
			let host = document.body || document.documentElement;
			host.appendChild(pop);

			let rect = pop.getBoundingClientRect();
			let left = Math.min(Math.max(8, x), window.innerWidth - rect.width - 10);
			let top = Math.min(Math.max(8, y), window.innerHeight - rect.height - 10);
			pop.style.left = `${left}px`;
			pop.style.top = `${top}px`;
			this._openPopover = pop;
		}

		_makeMenuItem(label, { iconName, active, danger, hint, onClick } = {}) {
			let btn = h('button', {
				className: `zml-menu-item${active ? ' is-active' : ''}${danger ? ' is-danger' : ''}`,
				type: 'button',
			},
				iconName ? icon(iconName, 'zml-menu-icon') : (active ? icon('check', 'zml-menu-icon') : h('span', { className: 'zml-menu-icon-spacer' })),
				h('span', { className: 'zml-menu-label' }, label),
				hint ? h('span', { className: 'zml-menu-hint' }, hint) : null,
			);
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.closePopover();
				onClick?.();
			});
			return btn;
		}

		_makeMenuSep() {
			return h('div', { className: 'zml-menu-sep' });
		}

		_makeMenuLabel(text) {
			return h('div', { className: 'zml-menu-label-head' }, text);
		}

		toggleSortPopover(anchor) {
			if (this._openPopover?.dataset?.kind === 'sort') {
				this.closePopover();
				return;
			}
			let rect = anchor.getBoundingClientRect();
			let nodes = [this._makeMenuLabel('排序字段')];
			for (let opt of SORT_OPTIONS) {
				let isCur = this.sortBy === opt.id;
				nodes.push(this._makeMenuItem(opt.label, {
					active: isCur,
					hint: isCur ? (this.sortDir === 'asc' ? '升序 ↑' : '降序 ↓') : '',
					onClick: () => this.setSort(opt.id),
				}));
			}
			nodes.push(this._makeMenuSep());
			nodes.push(this._makeMenuLabel('分组方式'));
			for (let g of GROUP_OPTIONS) {
				nodes.push(this._makeMenuItem(g.label, {
					active: this.groupBy === g.id,
					onClick: () => this.setGroupBy(g.id),
				}));
			}
			nodes.push(this._makeMenuSep());
			nodes.push(this._makeMenuItem('文件夹置顶', {
				active: this.foldersFirst,
				onClick: () => this.setFoldersFirst(!this.foldersFirst),
			}));

			this._showPopover(nodes, rect.right - 220, rect.bottom + 6, 220);
			if (this._openPopover) this._openPopover.dataset.kind = 'sort';
		}

		toggleNewMenu(anchor) {
			if (this._openPopover?.dataset?.kind === 'new') {
				this.closePopover();
				return;
			}
			let rect = anchor.getBoundingClientRect();
			let nodes = [
				this._makeMenuItem('新建文件夹', { iconName: 'folderPlus', onClick: () => this.promptCreateFolder(this.currentColID) }),
				this._makeMenuItem('导入文件 (PDF / EPUB)…', { iconName: 'upload', onClick: () => this.importFilesToCurrentFolder() }),
				this._makeMenuSep(),
				this._makeMenuItem('通过 DOI / ISBN 添加…', {
					iconName: 'sparkles',
					onClick: () => {
						this._syncLegacyTreeQuietly();
						setTimeout(() => Zotero_Lookup?.showPanel?.(), 40);
					},
				}),
				this._makeMenuItem('新建独立笔记', {
					iconName: 'note',
					onClick: () => {
						this._syncLegacyTreeQuietly();
						setTimeout(() => ZoteroPane_Local.newNote(false), 40);
					},
				}),
				this._makeMenuItem('批量导入 / 向导…', {
					iconName: 'doc',
					onClick: () => Zotero_File_Interface?.showImportWizard?.(),
				}),
			];
			this._showPopover(nodes, rect.right - 230, rect.bottom + 6, 230);
			if (this._openPopover) this._openPopover.dataset.kind = 'new';
		}

		toggleMoreMenu(anchor) {
			if (this._openPopover?.dataset?.kind === 'more') {
				this.closePopover();
				return;
			}
			let rect = anchor.getBoundingClientRect();
			let nodes = [this._makeMenuLabel('卡片 / 行密度')];
			for (let d of DENSITY_OPTIONS) {
				nodes.push(this._makeMenuItem(d.label, {
					active: this.density === d.id,
					onClick: () => this.setDensity(d.id),
				}));
			}
			nodes.push(this._makeMenuSep());
			nodes.push(this._makeMenuItem('刷新当前视图', {
				iconName: 'refresh',
				onClick: () => void this.refreshDataAndRender(),
			}));
			nodes.push(this._makeMenuItem('切换为经典双栏视图', {
				iconName: 'classic',
				onClick: () => {
					setEnabled(false);
					this.applyModeAttribute();
					window.dispatchEvent(new Event('resize'));
				},
			}));
			this._showPopover(nodes, rect.right - 220, rect.bottom + 6, 220);
			if (this._openPopover) this._openPopover.dataset.kind = 'more';
		}

		openFolderContextMenu(folderEntry, x, y) {
			let col = folderEntry.col;
			let nodes = [
				this._makeMenuItem('打开文件夹', { iconName: 'folder', onClick: () => this._openEntry(folderEntry) }),
				this._makeMenuItem('新建子文件夹', { iconName: 'folderPlus', onClick: () => this.promptCreateFolder(col.id) }),
				this._makeMenuSep(),
				this._makeMenuItem('重命名…', { iconName: 'edit', onClick: () => this.promptRenameFolder(col) }),
				this._makeMenuItem('移动到…', { iconName: 'move', onClick: () => this.openMoveDialog([col], []) }),
				this._makeMenuSep(),
				this._makeMenuItem('删除文件夹', {
					iconName: 'trash',
					danger: true,
					onClick: async () => {
						let confirmed = Services.prompt.confirm(window, '删除文件夹', `确定要删除文件夹「${col.name}」吗？其中的文档仍会保留在文库中。`);
						if (!confirmed) return;
						try {
							await col.eraseTx();
							this.scheduleRefresh(100);
						}
						catch (e) { Zotero.logError(e); }
					},
				}),
				this._makeMenuSep(),
				this._makeMenuItem('更多 Zotero 操作…', {
					iconName: 'more',
					onClick: async () => {
						if (!this.libraryView.collectionsView) return;
						await this.libraryView.collectionsView.selectByID(`C${col.id}`);
						await ZoteroPane.onCollectionsContextMenuOpen(null, x, y);
					},
				}),
			];
			this._showPopover(nodes, x, y, 210);
		}

		openItemContextMenu(itemEntry, x, y) {
			let { cols, items } = this._getSelectedObjects();
			let multi = items.length > 1;
			let nodes = [];

			if (this.scope === 'trash') {
				nodes.push(this._makeMenuItem('还原到文库', { iconName: 'restore', onClick: () => void this.restoreSelected() }));
				nodes.push(this._makeMenuItem('彻底删除', { iconName: 'trash', danger: true, onClick: () => void this.deleteSelectedPermanently() }));
			}
			else {
				if (!multi) {
					nodes.push(this._makeMenuItem('打开阅读', { iconName: 'external', onClick: () => void this._openEntry(itemEntry) }));
					nodes.push(this._makeMenuSep());
				}
				nodes.push(this._makeMenuItem(multi ? `移动 ${items.length} 项到…` : '移动到文件夹…', {
					iconName: 'move',
					onClick: () => this.openMoveDialog(cols, items),
				}));
				nodes.push(this._makeMenuItem(multi ? '复制所选标题' : '复制标题', {
					iconName: 'copy',
					onClick: () => this.copyTitles(items),
				}));
				if (!multi && itemEntry.att) {
					nodes.push(this._makeMenuItem('在访达中显示', {
						iconName: 'finder',
						onClick: () => void this.revealInFinder(itemEntry.item),
					}));
				}
				nodes.push(this._makeMenuSep());
				nodes.push(this._makeMenuItem(multi ? `将 ${items.length} 项移到回收站` : '移到回收站', {
					iconName: 'trash',
					danger: true,
					onClick: () => void this.trashSelected(),
				}));
				if (!multi) {
					nodes.push(this._makeMenuSep());
					nodes.push(this._makeMenuItem('更多 Zotero 操作…', {
						iconName: 'more',
						onClick: async () => {
							try {
								this._syncLegacyTreeQuietly();
								await this.libraryView.itemsView?.selectItems?.([itemEntry.id], true, true);
								await ZoteroPane.onItemsContextMenuOpen({ target: null }, x, y);
							}
							catch (e) { Zotero.logError(e); }
						},
					}));
				}
			}
			this._showPopover(nodes, x, y, 215);
		}

		openCanvasContextMenu(x, y) {
			let nodes = [
				this._makeMenuItem('新建文件夹', { iconName: 'folderPlus', onClick: () => this.promptCreateFolder(this.currentColID) }),
				this._makeMenuItem('导入文件…', { iconName: 'upload', onClick: () => this.importFilesToCurrentFolder() }),
				this._makeMenuSep(),
				this._makeMenuItem(this.viewMode === 'grid' ? '切换为列表视图' : '切换为平铺视图', {
					iconName: this.viewMode === 'grid' ? 'list' : 'grid',
					onClick: () => this.setViewMode(this.viewMode === 'grid' ? 'list' : 'grid'),
				}),
				this._makeMenuItem('刷新', { iconName: 'refresh', onClick: () => void this.refreshDataAndRender() }),
			];
			this._showPopover(nodes, x, y, 200);
		}

		_handleGlobalClick(e) {
			if (!this._openPopover) return;
			if (this._openPopover.contains(e.target)) return;
			if (e.target.closest?.('.zml-sort-btn, .zml-primary-btn, .zml-more-btn')) return;
			this.closePopover();
		}

		// ---- Modals (Create/Rename Folder & Move Picker) ----

		closeModal() {
			if (this._openModal) {
				this._openModal.remove();
				this._openModal = null;
			}
		}

		_showModal(card) {
			this.closeModal();
			let backdrop = h('div', { className: 'zml-modal-backdrop' }, card);
			backdrop.addEventListener('mousedown', (e) => {
				if (e.target === backdrop) this.closeModal();
			});
			let host = document.body || document.documentElement;
			host.appendChild(backdrop);
			this._openModal = backdrop;
		}

		promptCreateFolder(parentColID) {
			let input = h('input', {
				className: 'zml-modal-input',
				type: 'text',
				placeholder: '输入文件夹名称',
				spellcheck: 'false',
			});
			let submit = async () => {
				let name = input.value.trim();
				if (!name) return;
				this.closeModal();
				try {
					let col = new Zotero.Collection();
					col.libraryID = this.libraryID || Zotero.Libraries.userLibraryID;
					col.name = name;
					if (parentColID) col.parentID = parentColID;
					await col.saveTx();
					this.scheduleRefresh(100);
				}
				catch (e) { Zotero.logError(e); }
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') { e.preventDefault(); void submit(); }
				else if (e.key === 'Escape') this.closeModal();
			});
			let cancelBtn = h('button', { className: 'zml-pill-btn', type: 'button' }, '取消');
			cancelBtn.addEventListener('click', () => this.closeModal());
			let okBtn = h('button', { className: 'zml-primary-btn', type: 'button' }, '创建');
			okBtn.addEventListener('click', () => void submit());

			let parentName = parentColID ? (this._collectionsByID.get(parentColID)?.name || '') : getLibraryDisplayName(this.libraryID);
			let card = h('div', { className: 'zml-modal' },
				h('div', { className: 'zml-modal-title' }, '新建文件夹'),
				h('div', { className: 'zml-modal-sub' }, `位置：${parentName}`),
				input,
				h('div', { className: 'zml-modal-actions' }, cancelBtn, okBtn),
			);
			this._showModal(card);
			setTimeout(() => input.focus(), 20);
		}

		promptRenameFolder(col) {
			let input = h('input', {
				className: 'zml-modal-input',
				type: 'text',
				value: col.name || '',
				spellcheck: 'false',
			});
			let submit = async () => {
				let name = input.value.trim();
				if (!name || name === col.name) { this.closeModal(); return; }
				this.closeModal();
				try {
					col.name = name;
					await col.saveTx();
					this.scheduleRefresh(100);
				}
				catch (e) { Zotero.logError(e); }
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') { e.preventDefault(); void submit(); }
				else if (e.key === 'Escape') this.closeModal();
			});
			let cancelBtn = h('button', { className: 'zml-pill-btn', type: 'button' }, '取消');
			cancelBtn.addEventListener('click', () => this.closeModal());
			let okBtn = h('button', { className: 'zml-primary-btn', type: 'button' }, '保存');
			okBtn.addEventListener('click', () => void submit());

			let card = h('div', { className: 'zml-modal' },
				h('div', { className: 'zml-modal-title' }, '重命名文件夹'),
				input,
				h('div', { className: 'zml-modal-actions' }, cancelBtn, okBtn),
			);
			this._showModal(card);
			setTimeout(() => { input.focus(); input.select(); }, 20);
		}

		openMoveDialog(cols, items) {
			let searchInput = h('input', {
				className: 'zml-modal-input',
				type: 'text',
				placeholder: '搜索目标文件夹…',
				spellcheck: 'false',
			});
			let listEl = h('div', { className: 'zml-move-list' });

			let flatCols = [];
			let walk = (pid, depth) => {
				for (let c of this._childCollectionsMap.get(pid) || []) {
					let blocked = cols.some(src => src.id === c.id || isDescendantCollection(c.id, src.id));
					if (!blocked) {
						let chain = getCollectionBreadcrumb(c).map(x => x.name).join(' / ');
						flatCols.push({ id: c.id, name: c.name, path: chain, depth });
					}
					walk(c.id, depth + 1);
				}
			};
			walk(0, 0);

			let renderList = () => {
				listEl.textContent = '';
				let q = searchInput.value.trim().toLowerCase();
				if (!q) {
					let rootRow = h('button', { className: 'zml-move-item', type: 'button' },
						icon('library', 'zml-move-icon'),
						h('span', { className: 'zml-move-name' }, `${getLibraryDisplayName(this.libraryID)}（根目录）`),
					);
					rootRow.addEventListener('click', () => {
						this.closeModal();
						void this.moveObjectsToCollection(cols, items, null, { sourceColID: this.scope === 'folder' ? this.currentColID : null });
					});
					listEl.appendChild(rootRow);
				}
				let matches = q
					? flatCols.filter(c => c.path.toLowerCase().includes(q))
					: flatCols;
				for (let c of matches) {
					let row = h('button', {
						className: 'zml-move-item',
						type: 'button',
						style: q ? null : { paddingLeft: `${12 + Math.min(c.depth, 5) * 16}px` },
					},
						icon('folderSolid', 'zml-move-folder-icon'),
						h('span', { className: 'zml-move-name' }, q ? c.path : c.name),
					);
					row.addEventListener('click', () => {
						this.closeModal();
						void this.moveObjectsToCollection(cols, items, c.id, { sourceColID: this.scope === 'folder' ? this.currentColID : null });
					});
					listEl.appendChild(row);
				}
			};

			searchInput.addEventListener('input', renderList);
			searchInput.addEventListener('keydown', (e) => {
				if (e.key === 'Escape') this.closeModal();
			});

			let cancelBtn = h('button', { className: 'zml-pill-btn', type: 'button' }, '取消');
			cancelBtn.addEventListener('click', () => this.closeModal());

			let countTotal = cols.length + items.length;
			let card = h('div', { className: 'zml-modal zml-move-modal' },
				h('div', { className: 'zml-modal-title' }, `移动 ${countTotal} 项到…`),
				searchInput,
				listEl,
				h('div', { className: 'zml-modal-actions' }, cancelBtn),
			);
			renderList();
			this._showModal(card);
			setTimeout(() => searchInput.focus(), 20);
		}
	}

	return {
		attach(libraryView) {
			if (!libraryView) return null;
			let existing = _instances.get(libraryView);
			if (existing) return existing;
			let ctrl = new ModernLibraryController(libraryView);
			_instances.set(libraryView, ctrl);
			ctrl.mount();
			return ctrl;
		},

		detach(libraryView) {
			let ctrl = _instances.get(libraryView);
			if (ctrl) {
				ctrl.destroy();
				_instances.delete(libraryView);
			}
		},

		get(libraryView) {
			return libraryView ? (_instances.get(libraryView) || null) : null;
		},

		isEnabled,

		toggleClassic(libraryView = null) {
			let next = !isEnabled();
			setEnabled(next);
			let lv = libraryView || ZoteroPane.libraryView;
			if (!lv) return;
			let ctrl = _instances.get(lv);
			if (ctrl) {
				ctrl.applyModeAttribute();
				if (next) void ctrl.refreshDataAndRender();
			}
			else if (next) {
				this.attach(lv);
			}
			window.dispatchEvent(new Event('resize'));
		},

		onLegacyCollectionSelected(libraryView) {
			let ctrl = _instances.get(libraryView);
			if (ctrl && !ctrl._syncingFromLegacy) {
				ctrl.syncFromLegacySelection();
				ctrl.updateHeaderState();
				ctrl.renderScopeBar();
				ctrl.renderCanvas();
			}
		},

		async revealItems(libraryView, itemIDs) {
			let ctrl = _instances.get(libraryView);
			if (!ctrl || !isEnabled()) return false;
			return ctrl.revealItems(itemIDs);
		},
	};
})();
