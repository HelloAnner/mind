/* global Zotero, ZoteroPane, Zotero_Tabs, ZoteroGlobalSearch, Components, Services, IOUtils, PathUtils */
'use strict';

/**
 * ZoteroWorkspaceSidebar — Arc-style Vertical Reading Workspace for Mind
 *
 * Replaces the cramped horizontal browser tab bar with a calm, modern left sidebar:
 *   - Library quick switch (⌘0) + Global Search (⌘K) + Collapse toggle (⌘\)
 *   - "正在阅读" (Active Reading Queue): ordered stably by most-recently-added first,
 *     with full 2-line titles, page progress, annotation counts, and pinning
 *   - "同级目录" / "目录" / "最近添加"
 *
 * Pure DOM (createElementNS) rendering — zero innerHTML.
 */
var ZoteroWorkspaceSidebar = window.ZoteroWorkspaceSidebar = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	const LS_WIDTH = 'zotero.workspace.sidebarWidth';
	const LS_WIDTHS_BY_DISPLAY = 'zotero.workspace.sidebarWidthsByDisplay';
	const LS_COLLAPSED = 'zotero.workspace.sidebarCollapsed';
	const LS_READING_QUEUE = 'zotero.workspace.readingQueue';
	const LS_READING_MRU = 'zotero.workspace.readingMru';
	const LS_ADDED_DISMISSED = 'zotero.workspace.addedDismissed';
	const LS_ACTIVE_PANEL = 'zotero.workspace.activePanel';
	const LS_TAB_AUTOCLOSE_CONFIG = 'zotero.workspace.tabAutoCloseConfig';

	const DEFAULT_ACTIVE_TAB_IDLE_MS = 6 * 60 * 60 * 1000; // 6 hours
	const TAB_SWEEP_INTERVAL_MS = 60 * 1000; // check every 60s
	const BACKGROUND_PRUNE_DELAY_MS = 1500; // short debounce when switching docs
	const TAB_AUTOCLOSE_CONFIG_VERSION = 2; // v2: browser-style multi-tab bar (keep tabs open)

	const DEFAULT_WIDTH = 296;
	const MIN_WIDTH = 196;
	const MAX_WIDTH = 520;
	const PANEL_ORDER = ['waiting', 'reading', 'siblings', 'added'];

	const SVG_SPECS = {
		search: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.8',
			shapes: [
				['circle', { cx: '9', cy: '9', r: '6' }],
				['path', { d: 'M13.5 13.5L17.2 17.2' }],
			],
		},
		graph: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.55',
			shapes: [
				['circle', { cx: '4.8', cy: '6', r: '2.1' }],
				['circle', { cx: '15.2', cy: '5', r: '2.1' }],
				['circle', { cx: '11.4', cy: '14.8', r: '2.3' }],
				['path', { d: 'M6.8 5.8l6.3-.6M6 7.8l3.9 5.3M14.6 7l-2.3 5.7' }],
			],
		},
		plan: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.55',
			shapes: [
				['rect', { x: '2.6', y: '7', width: '5', height: '6', rx: '1.4' }],
				['rect', { x: '12.4', y: '3', width: '5', height: '5', rx: '1.3' }],
				['rect', { x: '12.4', y: '12', width: '5', height: '5', rx: '1.3' }],
				['path', { d: 'M7.6 10h2.2c1.1 0 1.1-4.5 2.6-4.5M7.6 10h2.2c1.1 0 1.1 4.5 2.6 4.5' }],
			],
		},
		sidebar: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['rect', { x: '2.5', y: '3.5', width: '15', height: '13', rx: '2.2' }],
				['path', { d: 'M7.5 3.5v13' }],
			],
		},
		library: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M3.5 4.5h3.2v11H3.5z' }],
				['path', { d: 'M8.4 4.5h3.2v11H8.4z' }],
				['path', { d: 'M13.2 5l3.1 10.5' }],
			],
		},
		pdf: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M5.5 2.5h6l4 4v11a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-14a1 1 0 0 1 1-1z' }],
				['path', { d: 'M11.5 2.5v4h4' }],
			],
		},
		epub: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M4 3.5A1.5 1.5 0 0 1 5.5 2H16v15H5.5A1.5 1.5 0 0 0 4 18.5v-15z' }],
				['path', { d: 'M4 15.5A1.5 1.5 0 0 1 5.5 14H16' }],
			],
		},
		pin: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.5',
			shapes: [
				['path', { d: 'M9.8 2.5l3.7 3.7-1.4 1.4-1.1-.4-2.4 2.4.3 1.9-1.2 1.2-2.2-2.2-2.8 2.8-.6-.6 2.8-2.8-2.2-2.2 1.2-1.2 1.9.3 2.4-2.4-.4-1.1z' }],
			],
		},
		close: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.7',
			shapes: [
				['path', { d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' }],
			],
		},
		chevronDown: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.7',
			shapes: [
				['path', { d: 'M4.5 6.2L8 9.8l3.5-3.6' }],
			],
		},
		chevronRight: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.7',
			shapes: [
				['path', { d: 'M6.2 4.5L9.8 8l-3.6 3.5' }],
			],
		},
		outline: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.5',
			shapes: [
				['path', { d: 'M3 4.2h10M5.2 8h7.8M5.2 11.8h6' }],
			],
		},
		sync: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.55',
			shapes: [
				['path', { d: 'M13.2 8a5.2 5.2 0 0 1-8.9 3.6L3 10.3' }],
				['path', { d: 'M3 13v-2.7h2.7' }],
				['path', { d: 'M2.8 8a5.2 5.2 0 0 1 8.9-3.6L13 5.7' }],
				['path', { d: 'M13 3v2.7h-2.7' }],
			],
		},
		clock: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.5',
			shapes: [
				['circle', { cx: '8', cy: '8', r: '5.5' }],
				['path', { d: 'M8 5v3.2l2.1 1.3' }],
			],
		},
		reading: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M3.5 5.2A1.7 1.7 0 0 1 5.2 3.5H10v13H5.2a1.7 1.7 0 0 0-1.7 1.7v-13z' }],
				['path', { d: 'M16.5 5.2a1.7 1.7 0 0 0-1.7-1.7H10v13h4.8a1.7 1.7 0 0 1 1.7 1.7v-13z' }],
			],
		},
		folder: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M3 5.5A1.5 1.5 0 0 1 4.5 4h3.6l1.7 1.8h5.7A1.5 1.5 0 0 1 17 7.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5v-9z' }],
			],
		},
		added: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['rect', { x: '3.2', y: '3.2', width: '13.6', height: '13.6', rx: '3.2' }],
				['path', { d: 'M10 6.8v6.4M6.8 10h6.4' }],
			],
		},
		waiting: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['rect', { x: '3.2', y: '3.8', width: '13.6', height: '12.4', rx: '2.6' }],
				['path', { d: 'M3.5 11.4h3.7l1.3 1.8h3l1.3-1.8h3.7' }],
				['path', { d: 'M7.2 7.6h5.6' }],
			],
		},
		themeAuto: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.5',
			shapes: [
				['circle', { cx: '8', cy: '8', r: '5.5' }],
				['path', { d: 'M8 2.5v11' }],
				['path', { d: 'M8 4.6l2.4 2.4M8 7.8l3.2 3.2M8 11l1.8 1.8' }],
			],
		},
		themeDark: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.5',
			shapes: [
				['path', { d: 'M12.8 9.9A5.4 5.4 0 0 1 6.1 3.2a5.5 5.5 0 1 0 6.7 6.7z' }],
			],
		},
		themeLight: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.5',
			shapes: [
				['circle', { cx: '8', cy: '8', r: '3' }],
				['path', { d: 'M8 2v1.4M8 12.6V14M2 8h1.4M12.6 8H14M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1' }],
			],
		},
	};

	let _initialized = false;
	let _sidebarEl = null;
	let _resizerEl = null;
	let _expandBtnEl = null;
	let _navEl = null;
	let _panelBodyEl = null;

	let _collapsed = false;
	let _width = DEFAULT_WIDTH;
	let _widthsByDisplay = {};
	let _activeDisplayKey = '';
	let _displaySyncTimer = null;
	let _activePanel = 'reading'; // 'reading' | 'waiting' | 'siblings' | 'outline' | 'added'
	let _waitingFilter = 'all'; // 'all' | 'annotate' | 'reading' | 'review' | 'agent'
	let _waitingData = { counts: { total: 0, annotate: 0, reading: 0, review: 0, agent: 0 }, items: [] };
	let _waitingRefreshInFlight = false;
	let _waitingRefreshPending = false;
	let _selectedSiblingColID = null;
	let _browseColID = null; // null (auto-follow) | '__root__' (library root) | collection.id
	let _browseLibraryID = null;
	let _lastActiveDocItemID = null;
	let _lastActiveReaderTabID = null;
	let _readingQueue = new Map(); // itemID -> { itemID, itemKey, parentKey, title, format, lastPage, pagesCount, pinned, addedAt, lastAccessed, lastClosedAt }
	let _readingLastAccessed = new Map();
	let _readingMruSeq = Date.now();
	let _readingAddSeq = Date.now();
	let _readingFileSaveTimer = null;
	let _readingFileChain = Promise.resolve();
	let _tabActivityMap = new Map(); // tabID -> wall-clock ms of last user interaction
	let _autoCloseCallbacks = new Set(); // Set<fn(info)>
	let _tabAutoCloseConfig = {
		version: TAB_AUTOCLOSE_CONFIG_VERSION,
		enabled: false,
		activeIdleMs: DEFAULT_ACTIVE_TAB_IDLE_MS,
		closeOtherTabsOnSwitch: false,
	};
	let _tabSweepTimer = null;
	let _bgPruneTimer = null;
	let _isSweepingTabs = false;
	let _libraryLoaded = false;
	let _dismissedAddedIDs = new Set();
	let _recentlyAddedDocs = [];
	let _unfiledReadableDocs = [];
	let _libraryRefreshTimer = null;
	let _notifierID = null;
	let _shortcutsObserverID = null;
	let _renderTimer = null;
	let _pollTimer = null;
	let _dragTabID = null;
	let _lastToggleAt = 0;
	let _isResizing = false;
	let _pendingRenderAfterResize = false;

	// ---- Pure DOM Helpers ----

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
			if (child === null || child === undefined || child === false) continue;
			if (Array.isArray(child)) {
				for (let sub of child) {
					if (sub !== null && sub !== undefined && sub !== false) {
						node.appendChild(typeof sub === 'string' || typeof sub === 'number'
							? document.createTextNode(String(sub))
							: sub);
					}
				}
			}
			else if (typeof child === 'string' || typeof child === 'number') {
				node.appendChild(document.createTextNode(String(child)));
			}
			else {
				node.appendChild(child);
			}
		}
		return node;
	}

	function createSvgIcon(name) {
		let spec = SVG_SPECS[name] || SVG_SPECS.pdf;
		let svg = document.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('viewBox', spec.viewBox);
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', spec.strokeWidth);
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		for (let [shapeTag, attrs] of spec.shapes) {
			let shape = document.createElementNS(SVG_NS, shapeTag);
			for (let [k, v] of Object.entries(attrs)) {
				shape.setAttribute(k, v);
			}
			svg.appendChild(shape);
		}
		return svg;
	}

	// ---- Display-Adaptive Sidebar Width ----

	function getDisplayMetrics() {
		let sw = Math.round(Number(window.screen?.width) || 0);
		let sh = Math.round(Number(window.screen?.height) || 0);
		let availW = Math.round(Number(window.screen?.availWidth) || sw || 0);
		let winW = Math.round(Number(window.innerWidth) || Number(window.outerWidth) || 0);
		let key = (sw > 0 && sh > 0) ? `${sw}x${sh}` : 'default';
		return { key, screenWidth: sw, screenHeight: sh, availWidth: availW, windowWidth: winW };
	}

	function computeAdaptiveDefaultWidth(metrics = getDisplayMetrics()) {
		let refW = metrics.availWidth || metrics.screenWidth || metrics.windowWidth || 1440;
		let target = DEFAULT_WIDTH;
		if (refW >= 2200) target = 360;
		else if (refW >= 1800) target = 336;
		else if (refW >= 1600) target = 312;
		else if (refW >= 1400) target = 292;
		else target = 268;

		// Keep narrow / split-screen windows balanced so sidebar doesn't crowd the reader
		if (metrics.windowWidth >= 600) {
			let maxForWin = Math.max(MIN_WIDTH, Math.round(metrics.windowWidth * 0.34));
			target = Math.min(target, maxForWin);
		}
		return Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, target)));
	}

	function persistWidthsByDisplay() {
		try {
			window.localStorage?.setItem(LS_WIDTHS_BY_DISPLAY, JSON.stringify(_widthsByDisplay));
			window.localStorage?.setItem(LS_WIDTH, String(_width));
		}
		catch (_) {}
	}

	function resolveWidthForDisplay(metrics = getDisplayMetrics()) {
		_activeDisplayKey = metrics.key;
		let saved = parseInt(_widthsByDisplay[metrics.key], 10);
		if (saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
			if (metrics.windowWidth >= 600) {
				let cap = Math.max(MIN_WIDTH, Math.round(metrics.windowWidth * 0.45));
				return Math.min(saved, cap);
			}
			return saved;
		}
		return computeAdaptiveDefaultWidth(metrics);
	}

	function syncWidthForDisplay({ force = false } = {}) {
		if (_isResizing) return;
		let metrics = getDisplayMetrics();
		let displayChanged = metrics.key !== _activeDisplayKey;
		let hasManualOverride = Number.isFinite(parseInt(_widthsByDisplay[metrics.key], 10));
		if (!force && !displayChanged && hasManualOverride) return;
		let nextW = resolveWidthForDisplay(metrics);
		if (nextW !== _width) {
			_width = nextW;
			if (_sidebarEl) _sidebarEl.style.width = `${_width}px`;
		}
	}

	// ---- Persistence ----

	function loadPrefs() {
		try {
			let rawWidths = window.localStorage?.getItem(LS_WIDTHS_BY_DISPLAY);
			if (rawWidths) {
				let parsed = JSON.parse(rawWidths);
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					let cleaned = {};
					for (let [k, v] of Object.entries(parsed)) {
						let n = parseInt(v, 10);
						if (k && n >= MIN_WIDTH && n <= MAX_WIDTH) cleaned[k] = n;
					}
					_widthsByDisplay = cleaned;
				}
			}
			_width = resolveWidthForDisplay(getDisplayMetrics());
			_collapsed = window.localStorage?.getItem(LS_COLLAPSED) === 'true';
			let savedPanel = window.localStorage?.getItem(LS_ACTIVE_PANEL);
			if (savedPanel === 'waiting' || savedPanel === 'reading' || savedPanel === 'siblings' || savedPanel === 'added') {
				_activePanel = savedPanel;
			}
			else if (savedPanel === 'outline') {
				_activePanel = 'reading';
			}
			let rawQueue = window.localStorage?.getItem(LS_READING_QUEUE);
			if (rawQueue) {
				let parsed = JSON.parse(rawQueue);
				if (Array.isArray(parsed)) {
					let maxTs = _readingMruSeq;
					let maxAddTs = _readingAddSeq;
					for (let rec of parsed) {
						if (!rec || !rec.itemID) continue;
						let id = parseInt(rec.itemID, 10);
						if (Number.isNaN(id)) continue;
						let ts = Number(rec.lastAccessed) || 0;
						let addedAt = Number(rec.addedAt) || ts;
						if (ts > maxTs) maxTs = ts;
						if (addedAt > maxAddTs) maxAddTs = addedAt;
						_readingQueue.set(id, {
							itemID: id,
							title: rec.title || '(未命名文档)',
							format: rec.format || 'PDF',
							lastPage: rec.lastPage || null,
							pagesCount: typeof rec.pagesCount === 'number' ? rec.pagesCount : null,
							pinned: !!rec.pinned,
							addedAt,
							lastAccessed: ts,
						});
						if (ts > 0) _readingLastAccessed.set(`item:${id}`, ts);
					}
					_readingMruSeq = maxTs;
					_readingAddSeq = maxAddTs;
				}
			}
			let rawMru = window.localStorage?.getItem(LS_READING_MRU);
			if (rawMru) {
				let parsed = JSON.parse(rawMru);
				if (parsed && typeof parsed === 'object') {
					let maxTs = _readingMruSeq;
					for (let [k, ts] of Object.entries(parsed)) {
						let num = Number(ts);
						if (Number.isFinite(num) && num > 0) {
							_readingLastAccessed.set(k, num);
							if (num > maxTs) maxTs = num;
						}
					}
					_readingMruSeq = maxTs;
				}
			}
			let rawAddedDismissed = window.localStorage?.getItem(LS_ADDED_DISMISSED);
			if (rawAddedDismissed) {
				let parsed = JSON.parse(rawAddedDismissed);
				if (Array.isArray(parsed)) _dismissedAddedIDs = new Set(parsed);
			}
			let rawAutoClose = window.localStorage?.getItem(LS_TAB_AUTOCLOSE_CONFIG);
			if (rawAutoClose) {
				let cfg = JSON.parse(rawAutoClose);
				if (cfg && typeof cfg === 'object' && Number(cfg.version) >= TAB_AUTOCLOSE_CONFIG_VERSION) {
					if (cfg.enabled !== undefined) _tabAutoCloseConfig.enabled = Boolean(cfg.enabled);
					if (Number.isFinite(Number(cfg.activeIdleMs)) && Number(cfg.activeIdleMs) >= 60000) {
						_tabAutoCloseConfig.activeIdleMs = Math.round(Number(cfg.activeIdleMs));
					}
					if (cfg.closeOtherTabsOnSwitch !== undefined) {
						_tabAutoCloseConfig.closeOtherTabsOnSwitch = Boolean(cfg.closeOtherTabsOnSwitch);
					}
				}
				else {
					// Migrate legacy single-tab auto-close config to browser-style persistent tabs
					try {
						window.localStorage?.setItem(LS_TAB_AUTOCLOSE_CONFIG, JSON.stringify(_tabAutoCloseConfig));
					}
					catch (_) {}
				}
			}
		}
		catch (_) {}
	}

	function getReadingDir() {
		return PathUtils.join(Zotero.DataDirectory.dir, 'mind-reading');
	}

	function getReadingFilePath() {
		return PathUtils.join(getReadingDir(), 'reading.json');
	}

	function buildReadingFileSnapshot() {
		let items = [..._readingQueue.values()]
			.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
			.map((rec) => {
				let att = null;
				let parent = null;
				try {
					att = rec.itemID ? Zotero.Items.get(rec.itemID) : null;
					parent = att?.parentItem && !att.parentItem.deleted ? att.parentItem : null;
				}
				catch (_) {}
				return {
					itemID: rec.itemID,
					itemKey: att?.key || rec.itemKey || '',
					parentKey: parent?.key || rec.parentKey || '',
					title: rec.title || '(未命名文档)',
					format: rec.format || 'PDF',
					lastPage: rec.lastPage || null,
					pagesCount: typeof rec.pagesCount === 'number' ? rec.pagesCount : null,
					pinned: !!rec.pinned,
					addedAt: rec.addedAt || 0,
					lastAccessed: rec.lastAccessed || 0,
					lastClosedAt: rec.lastClosedAt || null,
				};
			});
		return {
			version: 1,
			updatedAt: new Date().toISOString(),
			autoCloseConfig: { ..._tabAutoCloseConfig },
			count: items.length,
			items,
		};
	}

	function persistReadingFileNow() {
		let snapshot;
		try {
			snapshot = JSON.stringify(buildReadingFileSnapshot(), null, 2);
		}
		catch (_) {
			return Promise.resolve();
		}
		_readingFileChain = _readingFileChain.then(async () => {
			let tmpPath = null;
			try {
				await Zotero.initializationPromise;
				let dir = getReadingDir();
				await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
				let fp = getReadingFilePath();
				tmpPath = `${fp}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 7)}.tmp`;
				await IOUtils.writeUTF8(tmpPath, snapshot);
				await IOUtils.move(tmpPath, fp);
				tmpPath = null;
			}
			catch (e) {
				Zotero.logError(e);
			}
			finally {
				if (tmpPath) {
					try { await IOUtils.remove(tmpPath, { ignoreAbsent: true }); } catch (_) {}
				}
			}
		});
		return _readingFileChain;
	}

	function schedulePersistReadingFile(delayMs = 350) {
		if (_readingFileSaveTimer) clearTimeout(_readingFileSaveTimer);
		_readingFileSaveTimer = setTimeout(() => {
			_readingFileSaveTimer = null;
			void persistReadingFileNow();
		}, delayMs);
	}

	async function hydrateReadingFromFile() {
		try {
			await Zotero.initializationPromise;
			let fp = getReadingFilePath();
			if (!(await IOUtils.exists(fp))) {
				// Seed reading.json from existing localStorage queue on first boot
				if (_readingQueue.size > 0) await persistReadingFileNow();
				return;
			}
			let parsed = JSON.parse(await IOUtils.readUTF8(fp));
			let list = Array.isArray(parsed?.items) ? parsed.items : [];
			let mergedAny = false;
			for (let rec of list) {
				if (!rec) continue;
				let id = parseInt(rec.itemID, 10);
				if ((Number.isNaN(id) || !Zotero.Items.get(id)) && rec.itemKey) {
					let byKey = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, rec.itemKey);
					if (byKey && !byKey.deleted) id = byKey.id;
				}
				if (!id || Number.isNaN(id)) continue;
				let cur = _readingQueue.get(id);
				let ts = Number(rec.lastAccessed) || 0;
				let addedAt = Number(rec.addedAt) || ts;
				if (!cur) {
					_readingQueue.set(id, {
						itemID: id,
						itemKey: rec.itemKey || '',
						parentKey: rec.parentKey || '',
						title: rec.title || '(未命名文档)',
						format: rec.format || 'PDF',
						lastPage: rec.lastPage || null,
						pagesCount: typeof rec.pagesCount === 'number' ? rec.pagesCount : null,
						pinned: !!rec.pinned,
						addedAt,
						lastAccessed: ts,
						lastClosedAt: rec.lastClosedAt || null,
					});
					if (ts > 0) _readingLastAccessed.set(`item:${id}`, ts);
					mergedAny = true;
				}
				else if (ts > (cur.lastAccessed || 0)) {
					cur.lastAccessed = ts;
					if (rec.lastPage) cur.lastPage = rec.lastPage;
					if (typeof rec.pagesCount === 'number') cur.pagesCount = rec.pagesCount;
					mergedAny = true;
				}
			}
			if (mergedAny) {
				saveReadingQueue();
				scheduleRender(60);
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
	}

	function getReadingMruKey(itemID, tabID) {
		return itemID ? `item:${itemID}` : `tab:${tabID}`;
	}

	function nextReadingMruSeq() {
		let now = Date.now();
		_readingMruSeq = now > _readingMruSeq ? now : _readingMruSeq + 1;
		return _readingMruSeq;
	}

	function nextReadingAddSeq() {
		let now = Date.now();
		_readingAddSeq = now > _readingAddSeq ? now : _readingAddSeq + 1;
		return _readingAddSeq;
	}

	function saveReadingQueue() {
		try {
			let list = [..._readingQueue.values()].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
			window.localStorage?.setItem(LS_READING_QUEUE, JSON.stringify(list));
		}
		catch (_) {}
		schedulePersistReadingFile(350);
	}

	function saveReadingMru() {
		try {
			let itemEntries = [..._readingLastAccessed.entries()]
				.filter(([k]) => k.startsWith('item:'))
				.sort((a, b) => b[1] - a[1])
				.slice(0, 200);
			window.localStorage?.setItem(LS_READING_MRU, JSON.stringify(Object.fromEntries(itemEntries)));
		}
		catch (_) {}
	}

	function touchReadingEntry(itemID, tabID) {
		let key = getReadingMruKey(itemID, tabID);
		if (!key) return 0;
		let seq = nextReadingMruSeq();
		_readingLastAccessed.set(key, seq);
		if (itemID) {
			let existing = _readingQueue.get(itemID);
			if (existing) {
				existing.lastAccessed = seq;
				saveReadingQueue();
			}
			saveReadingMru();
		}
		return seq;
	}

	function removeFromReadingQueue(itemID) {
		if (!itemID) return;
		if (_readingQueue.delete(itemID)) {
			saveReadingQueue();
		}
	}

	function saveDismissedAdded() {
		try {
			window.localStorage?.setItem(LS_ADDED_DISMISSED, JSON.stringify([..._dismissedAddedIDs]));
		}
		catch (_) {}
	}

	function dismissAddedDoc(itemID) {
		if (!itemID) return;
		_dismissedAddedIDs.add(itemID);
		_recentlyAddedDocs = _recentlyAddedDocs.filter(x => x.itemID !== itemID);
		saveDismissedAdded();
	}

	function formatAddedDate(raw) {
		if (!raw) return '';
		let str = String(raw).trim();
		// Zotero dateAdded is UTC "YYYY-MM-DD HH:MM:SS"
		let iso = str.includes('T') ? str : str.replace(' ', 'T') + (str.endsWith('Z') ? '' : 'Z');
		let d = new Date(iso);
		if (Number.isNaN(d.getTime())) {
			return str.slice(0, 10);
		}
		let now = new Date();
		let pad = n => String(n).padStart(2, '0');
		let hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
		let sameYear = d.getFullYear() === now.getFullYear();
		let todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		let dayDiff = Math.floor((todayStart - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
		if (dayDiff === 0) return `今天 ${hhmm}`;
		if (dayDiff === 1) return `昨天 ${hhmm}`;
		if (sameYear) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	}

	async function loadLibraryDocs() {
		try {
			await Zotero.initializationPromise;
			_libraryLoaded = true;
			let libraryID = Zotero.Libraries.userLibraryID;
			let allItems = await Zotero.Items.getAll(libraryID, true, false, false);
			let candidates = [];
			let unfiled = [];
			let seenAttIDs = new Set();
			for (let it of allItems) {
				if (!it || it.deleted || it.isAnnotation() || it.isNote()) continue;
				if (it.isAttachment() && it.parentItemID) continue;
				let att = null;
				if (it.isAttachment()) {
					if (it.isPDFAttachment?.() || it.isEPUBAttachment?.()) att = it;
				}
				else {
					for (let id of it.getAttachments()) {
						let a = Zotero.Items.get(id);
						if (a && !a.deleted && (a.isPDFAttachment?.() || a.isEPUBAttachment?.())) {
							att = a;
							break;
						}
					}
				}
				if (!att || seenAttIDs.has(att.id)) continue;
				seenAttIDs.add(att.id);
				let colName = '';
				let cols = [];
				try {
					cols = it.getCollections?.() || [];
					if (cols.length) {
						colName = Zotero.Collections.get(cols[0])?.name || '';
					}
				}
				catch (_) {}
				let dateAdded = it.dateAdded && att.dateAdded
					? (it.dateAdded > att.dateAdded ? it.dateAdded : att.dateAdded)
					: (it.dateAdded || att.dateAdded || '');
				let entry = {
					itemID: att.id,
					title: it.getField('title') || att.getField('title') || '(无标题)',
					format: att.attachmentContentType === 'application/epub+zip' ? 'EPUB' : 'PDF',
					dateModified: it.dateModified || att.dateModified || '',
					dateAdded,
					collectionName: colName,
				};
				candidates.push(entry);
				if (!cols.length) {
					unfiled.push(entry);
				}
			}
			let byAdded = candidates.slice().sort((a, b) => (b.dateAdded || '').localeCompare(a.dateAdded || ''));
			_recentlyAddedDocs = byAdded;
			_unfiledReadableDocs = unfiled;
			scheduleRender();
		}
		catch (_) {}
	}

	function scheduleLibraryRefresh(delay = 400) {
		clearTimeout(_libraryRefreshTimer);
		_libraryRefreshTimer = setTimeout(() => {
			void loadLibraryDocs();
		}, delay);
	}

	// ---- Tab & Reader Introspection ----

	function getReaderTabEntries() {
		let selectedID = window.Zotero_Tabs?.selectedID || null;
		let tabs = (window.Zotero_Tabs && Array.isArray(Zotero_Tabs._tabs)) ? Zotero_Tabs._tabs : [];
		let entries = [];
		let seenItemIDs = new Set();
		let queueDirty = false;

		for (let i = 0; i < tabs.length; i++) {
			let tab = tabs[i];
			if (!tab || tab.type === 'library' || tab.type === 'library-unloaded' || tab.type === 'mindcard' || tab.id === 'zotero-pane') {
				continue;
			}
			let reader = Zotero.Reader?.getByTabID?.(tab.id) || null;
			let itemID = reader?.itemID || tab.data?.itemID || null;
			let att = null;
			try { att = itemID ? Zotero.Items.get(itemID) : null; } catch (_) {}
			let parent = null;
			try { parent = att?.parentItem && !att.parentItem.deleted ? att.parentItem : null; } catch (_) {}

			let existingRec = itemID ? _readingQueue.get(itemID) : null;

			let title = '';
			try {
				title = parent?.getField?.('title') || att?.getField?.('title') || '';
			}
			catch (_) {}
			title = title || reader?._title || tab.title || existingRec?.title || '(未命名文档)';

			let format = existingRec?.format || 'PDF';
			let rType = reader?.type || att?.attachmentReaderType || '';
			if (rType === 'epub' || att?.attachmentContentType === 'application/epub+zip') format = 'EPUB';
			else if (rType === 'snapshot') format = 'WEB';

			let state = reader?._internalReader?._state || null;
			let stats = state ? (state.primary ? state.primaryViewStats : state.secondaryViewStats) : null;
			let currentPage = null;
			try { currentPage = reader?.getCurrentPage?.() || null; } catch (_) {}
			let effectivePage = currentPage || existingRec?.lastPage || null;
			let pagesCount = typeof stats?.pagesCount === 'number'
				? stats.pagesCount
				: (existingRec?.pagesCount ?? null);
			let annotationCount = 0;
			try {
				annotationCount = att?.isAttachment?.() && !att.deleted ? att.getAnnotations().length : 0;
			}
			catch (_) {}

			let outline = Array.isArray(state?.outline) ? state.outline : null;
			let outlinePath = Array.isArray(stats?.outlinePath) ? stats.outlinePath : null;

			let isActive = tab.id === selectedID;
			if (isActive && tab.id !== _lastActiveReaderTabID) {
				_lastActiveReaderTabID = tab.id;
				touchReadingEntry(itemID, tab.id);
			}

			let mruKey = getReadingMruKey(itemID, tab.id);
			let lastAccessed = _readingLastAccessed.get(mruKey) || existingRec?.lastAccessed || 0;
			let addedAt = existingRec?.addedAt || 0;
			let pinned = !!existingRec?.pinned;

			if (itemID) {
				seenItemIDs.add(itemID);
				if (!existingRec) {
					if (!lastAccessed) {
						lastAccessed = nextReadingMruSeq();
						_readingLastAccessed.set(mruKey, lastAccessed);
					}
					addedAt = nextReadingAddSeq();
					_readingQueue.set(itemID, {
						itemID,
						title,
						format,
						lastPage: effectivePage,
						pagesCount,
						pinned,
						addedAt,
						lastAccessed,
					});
					queueDirty = true;
				}
				else {
					if (!addedAt) {
						addedAt = lastAccessed || nextReadingAddSeq();
						existingRec.addedAt = addedAt;
						queueDirty = true;
					}
					if (
						existingRec.title !== title
						|| existingRec.format !== format
						|| existingRec.lastPage !== effectivePage
						|| existingRec.pagesCount !== pagesCount
						|| existingRec.pinned !== pinned
						|| existingRec.lastAccessed !== lastAccessed
					) {
						existingRec.title = title;
						existingRec.format = format;
						existingRec.lastPage = effectivePage;
						existingRec.pagesCount = pagesCount;
						existingRec.pinned = pinned;
						if (lastAccessed > (existingRec.lastAccessed || 0)) {
							existingRec.lastAccessed = lastAccessed;
						}
						queueDirty = true;
					}
				}
			}

			entries.push({
				tabID: tab.id,
				tabIndex: i,
				itemID,
				title,
				format,
				pinned,
				active: isActive,
				addedAt,
				lastAccessed,
				currentPage: effectivePage,
				pagesCount,
				annotationCount,
				reader,
				outline,
				outlinePath,
			});
		}

		// Include persisted "正在阅读" documents even if their tabs aren't currently open (e.g. after restart)
		for (let [itemID, rec] of _readingQueue.entries()) {
			if (seenItemIDs.has(itemID)) continue;
			let att = null;
			try { att = Zotero.Items.get(itemID); } catch (_) {}
			if (_libraryLoaded && (!att || att.deleted)) {
				_readingQueue.delete(itemID);
				queueDirty = true;
				continue;
			}
			let parent = null;
			try { parent = att?.parentItem && !att.parentItem.deleted ? att.parentItem : null; } catch (_) {}
			let title = '';
			try { title = parent?.getField?.('title') || att?.getField?.('title') || ''; } catch (_) {}
			title = title || rec.title || '(未命名文档)';
			let format = rec.format || (att?.attachmentContentType === 'application/epub+zip' ? 'EPUB' : 'PDF');
			let annotationCount = 0;
			try {
				annotationCount = att?.isAttachment?.() && !att.deleted ? att.getAnnotations().length : 0;
			}
			catch (_) {}
			if (title !== rec.title || format !== rec.format) {
				rec.title = title;
				rec.format = format;
				queueDirty = true;
			}
			let lastAccessed = _readingLastAccessed.get(`item:${itemID}`) || rec.lastAccessed || 0;
			let addedAt = rec.addedAt || lastAccessed || 0;
			entries.push({
				tabID: null,
				tabIndex: -1,
				itemID,
				title,
				format,
				pinned: !!rec.pinned,
				active: false,
				addedAt,
				lastAccessed,
				currentPage: rec.lastPage || null,
				pagesCount: rec.pagesCount ?? null,
				annotationCount,
				reader: null,
				outline: null,
				outlinePath: null,
			});
		}

		if (queueDirty) {
			saveReadingQueue();
		}

		// Stable added-order: pinned docs stay on top, then most recently added first
		entries.sort((a, b) => {
			if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
			if (a.addedAt !== b.addedAt) return b.addedAt - a.addedAt;
			return a.tabIndex - b.tabIndex;
		});
		return entries;
	}

	function isLibraryActive() {
		if (!window.Zotero_Tabs) return true;
		let sel = Zotero_Tabs._tabs?.find(t => t.id === Zotero_Tabs.selectedID);
		return !sel || sel.id === 'zotero-pane' || sel.type === 'library' || sel.type === 'library-unloaded';
	}

	function flattenOutline(outline, maxItems = 120) {
		if (!Array.isArray(outline) || !outline.length) return [];
		let rows = [];
		function walk(nodes, depth, prefix) {
			for (let i = 0; i < nodes.length; i++) {
				if (rows.length >= maxItems) return;
				let node = nodes[i];
				if (!node) continue;
				let pathKey = prefix ? `${prefix}-${i}` : `${i}`;
				rows.push({
					title: node.title || '',
					location: node.location || null,
					depth,
					pathKey,
				});
				if (Array.isArray(node.items) && node.items.length) {
					walk(node.items, depth + 1, pathKey);
				}
			}
		}
		walk(outline, 0, '');
		return rows;
	}

	// ---- Rendering ----

	function applySidebarState() {
		document.documentElement.toggleAttribute('zws-collapsed', _collapsed);
		if (_sidebarEl) {
			_sidebarEl.style.width = `${_width}px`;
			if (_collapsed) _sidebarEl.setAttribute('hidden', 'hidden');
			else _sidebarEl.removeAttribute('hidden');
		}
		if (_resizerEl) {
			if (_collapsed) _resizerEl.setAttribute('hidden', 'hidden');
			else _resizerEl.removeAttribute('hidden');
		}
		if (_expandBtnEl) {
			if (_collapsed) _expandBtnEl.removeAttribute('hidden');
			else _expandBtnEl.setAttribute('hidden', 'hidden');
		}
	}

	function getCollectionTrail(col) {
		if (!col) return [];
		let trail = [];
		let seen = new Set();
		let cur = col;
		let guard = 0;
		while (cur && guard < 12 && !seen.has(cur.id)) {
			seen.add(cur.id);
			trail.unshift(cur);
			cur = cur.parentID ? Zotero.Collections.get(cur.parentID) : null;
			guard++;
		}
		return trail;
	}

	function getCollectionBreadcrumb(col) {
		if (!col) return '';
		return getCollectionTrail(col).map(c => c.name || '(未命名目录)').join(' / ');
	}

	function getLibraryDisplayName(libraryID, { short = false } = {}) {
		try {
			let lib = libraryID ? Zotero.Libraries.get(libraryID) : null;
			if (lib?.name && lib.libraryType !== 'user') {
				return lib.name;
			}
		}
		catch (_) {}
		return short ? '书库' : '我的书库';
	}

	function getCollectionReadableStats(col, activeHomeColIDSet) {
		let seenCols = new Set();
		let seenAttIDs = new Set();
		let directAttIDs = new Set();
		let directSubCount = 0;
		let containsActiveDoc = false;

		function walk(c, isRoot) {
			if (!c || c.deleted || seenCols.has(c.id)) return;
			seenCols.add(c.id);
			if (activeHomeColIDSet && activeHomeColIDSet.has(c.id)) {
				containsActiveDoc = true;
			}
			let items = [];
			try { items = c.getChildItems(false, false) || []; } catch (_) {}
			for (let it of items) {
				let att = extractReadableAttachment(it);
				if (!att) continue;
				seenAttIDs.add(att.id);
				if (isRoot) directAttIDs.add(att.id);
			}
			let children = [];
			try { children = c.getChildCollections(false, false) || []; } catch (_) {}
			if (isRoot) directSubCount = children.length;
			for (let child of children) {
				walk(child, false);
			}
		}

		walk(col, true);
		return {
			subCount: directSubCount,
			directDocCount: directAttIDs.size,
			totalDocCount: seenAttIDs.size,
			containsActiveDoc,
		};
	}

	function getDocFullPath(itemID, fallbackTitle = '') {
		let item = itemID ? Zotero.Items.get(itemID) : null;
		let parent = item?.parentItem && !item.parentItem.deleted ? item.parentItem : null;
		let owner = parent || item;
		let docTitle = fallbackTitle || owner?.getField?.('title') || item?.getField?.('title') || '(无标题)';
		let libraryName = '我的书库';
		try {
			let lib = owner ? Zotero.Libraries.get(owner.libraryID) : null;
			if (lib?.name && lib.libraryType !== 'user') {
				libraryName = lib.name;
			}
		}
		catch (_) {}

		let colIDs = [];
		try {
			colIDs = owner?.getCollections?.() || [];
		}
		catch (_) {}

		if (!colIDs.length) {
			return `${libraryName} / ${docTitle}`;
		}

		let paths = [];
		for (let cid of colIDs) {
			let col = Zotero.Collections.get(cid);
			if (!col) continue;
			let crumb = getCollectionBreadcrumb(col);
			if (crumb) {
				paths.push(`${libraryName} / ${crumb} / ${docTitle}`);
			}
		}
		return paths.length ? paths.join('\n') : `${libraryName} / ${docTitle}`;
	}

	function extractReadableAttachment(item) {
		if (!item || item.deleted || item.isAnnotation() || item.isNote()) return null;
		if (item.isAttachment()) {
			if (item.isPDFAttachment?.() || item.isEPUBAttachment?.()) return item;
			return null;
		}
		let attIDs = item.getAttachments?.() || [];
		let firstEpub = null;
		for (let id of attIDs) {
			let a = Zotero.Items.get(id);
			if (!a || a.deleted) continue;
			if (a.isPDFAttachment?.()) return a;
			if (!firstEpub && a.isEPUBAttachment?.()) firstEpub = a;
		}
		return firstEpub;
	}

	function getSiblingContext(entries) {
		let active = entries.find(e => e.active) || null;
		let openByItemID = new Map();
		entries.forEach((e, idx) => {
			if (e.itemID) openByItemID.set(e.itemID, { entry: e, index: idx + 1 });
		});

		let activeHomeColIDs = [];
		let activeLibraryID = Zotero.Libraries.userLibraryID;
		if (active?.itemID) {
			let att = Zotero.Items.get(active.itemID);
			let parent = att?.parentItem && !att.parentItem.deleted ? att.parentItem : null;
			let owner = parent || att;
			if (owner?.libraryID) activeLibraryID = owner.libraryID;
			try {
				activeHomeColIDs = owner?.getCollections?.() || [];
			}
			catch (_) {
				activeHomeColIDs = [];
			}
		}
		let activeHomeColIDSet = new Set(activeHomeColIDs);

		let colIDs = [];
		let source = 'none';
		if (active?.itemID) {
			colIDs = activeHomeColIDs;
			source = 'active-doc';
		}
		else {
			let selCol = null;
			try {
				selCol = window.ZoteroPane?.getSelectedCollection?.() || null;
			}
			catch (_) {}
			if (selCol?.id) {
				colIDs = [selCol.id];
				activeLibraryID = selCol.libraryID || activeLibraryID;
				source = 'library-selection';
			}
			else if (entries[0]?.itemID) {
				let att = Zotero.Items.get(entries[0].itemID);
				let parent = att?.parentItem && !att.parentItem.deleted ? att.parentItem : null;
				let owner = parent || att;
				if (owner?.libraryID) activeLibraryID = owner.libraryID;
				try {
					colIDs = owner?.getCollections?.() || [];
				}
				catch (_) {
					colIDs = [];
				}
				source = 'fallback-doc';
			}
		}

		let collections = colIDs
			.map(id => Zotero.Collections.get(id))
			.filter(c => c && !c.deleted);

		let mode = 'none'; // 'collection' | 'root' | 'unfiled' | 'none'
		let currentCol = null;
		let libraryID = activeLibraryID;

		if (_browseColID === '__root__') {
			mode = 'root';
			libraryID = _browseLibraryID || activeLibraryID;
		}
		else if (typeof _browseColID === 'number') {
			let browsed = Zotero.Collections.get(_browseColID);
			if (browsed && !browsed.deleted) {
				mode = 'collection';
				currentCol = browsed;
				libraryID = browsed.libraryID || activeLibraryID;
			}
			else {
				_browseColID = null;
			}
		}

		if (mode === 'none') {
			if (collections.length) {
				if (_selectedSiblingColID && collections.some(c => c.id === _selectedSiblingColID)) {
					currentCol = collections.find(c => c.id === _selectedSiblingColID);
				}
				else {
					let selColID = null;
					try { selColID = window.ZoteroPane?.getSelectedCollection?.()?.id || null; } catch (_) {}
					currentCol = (selColID && collections.find(c => c.id === selColID)) || collections[0];
				}
				mode = 'collection';
				libraryID = currentCol.libraryID || activeLibraryID;
			}
			else if (source === 'active-doc' || source === 'fallback-doc') {
				mode = 'unfiled';
			}
			else {
				mode = 'root';
				libraryID = Zotero.Libraries.userLibraryID;
			}
		}

		let rawSubfolders = [];
		try {
			if (mode === 'collection' && currentCol) {
				rawSubfolders = Zotero.Collections.getByParent(currentCol.id, false, false) || [];
			}
			else if (mode === 'root') {
				rawSubfolders = Zotero.Collections.getByLibrary(libraryID, false, false) || [];
			}
		}
		catch (_) {
			rawSubfolders = [];
		}

		let subfolders = rawSubfolders
			.filter(c => c && !c.deleted)
			.map(c => {
				let stats = getCollectionReadableStats(c, activeHomeColIDSet);
				return {
					id: c.id,
					name: c.name || '(未命名目录)',
					breadcrumb: getCollectionBreadcrumb(c),
					subCount: stats.subCount,
					directDocCount: stats.directDocCount,
					totalDocCount: stats.totalDocCount,
					containsActiveDoc: stats.containsActiveDoc,
				};
			});

		let docs = [];
		let seenAttIDs = new Set();

		if (mode === 'collection' && currentCol) {
			let childItems = [];
			try {
				childItems = currentCol.getChildItems(false, false) || [];
			}
			catch (_) {
				childItems = [];
			}
			for (let it of childItems) {
				let att = extractReadableAttachment(it);
				if (!att || seenAttIDs.has(att.id)) continue;
				seenAttIDs.add(att.id);
				let owner = att.parentItem && !att.parentItem.deleted ? att.parentItem : it;
				let openInfo = openByItemID.get(att.id) || null;
				docs.push({
					itemID: att.id,
					ownerID: owner.id,
					title: owner.getField?.('title') || att.getField?.('title') || '(无标题)',
					format: att.attachmentContentType === 'application/epub+zip' ? 'EPUB' : 'PDF',
					openTab: openInfo?.entry || null,
					openIndex: openInfo?.index || null,
					isActive: openInfo?.entry?.active === true,
				});
			}
		}
		else if (mode === 'unfiled' || (mode === 'root' && libraryID === Zotero.Libraries.userLibraryID)) {
			// Unfiled readable documents at library root
			for (let doc of _unfiledReadableDocs) {
				if (!doc.itemID || seenAttIDs.has(doc.itemID)) continue;
				let it = Zotero.Items.get(doc.itemID);
				if (!it || it.deleted) continue;
				let parent = it.parentItem && !it.parentItem.deleted ? it.parentItem : null;
				let owner = parent || it;
				seenAttIDs.add(doc.itemID);
				let openInfo = openByItemID.get(doc.itemID) || null;
				docs.push({
					itemID: doc.itemID,
					ownerID: owner.id,
					title: parent?.getField('title') || it.getField('title') || doc.title,
					format: doc.format,
					openTab: openInfo?.entry || null,
					openIndex: openInfo?.index || null,
					isActive: openInfo?.entry?.active === true,
				});
			}
		}

		docs.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));

		let isBrowsingOther = false;
		if (active?.itemID) {
			if (mode === 'collection' && currentCol) {
				isBrowsingOther = !activeHomeColIDSet.has(currentCol.id);
			}
			else if (mode === 'root') {
				isBrowsingOther = true;
			}
			else if (mode === 'unfiled') {
				isBrowsingOther = activeHomeColIDs.length > 0;
			}
		}

		let trail = currentCol ? getCollectionTrail(currentCol) : [];
		let libName = getLibraryDisplayName(libraryID, { short: false });

		return {
			source,
			mode,
			libraryID,
			libraryName: libName,
			libraryShortName: getLibraryDisplayName(libraryID, { short: true }),
			collections,
			currentCol,
			trail,
			subfolders,
			isBrowsingOther,
			breadcrumb: currentCol
				? getCollectionBreadcrumb(currentCol)
				: (mode === 'root' ? libName : (mode === 'unfiled' ? '未分类文档' : '')),
			docs,
		};
	}

	function getRecentlyAddedList(openEntries) {
		let openByItemID = new Map();
		openEntries.forEach((e, idx) => {
			if (e.itemID) openByItemID.set(e.itemID, { entry: e, index: idx + 1 });
		});
		let list = [];
		for (let doc of _recentlyAddedDocs) {
			if (_dismissedAddedIDs.has(doc.itemID)) continue;
			let it = Zotero.Items.get(doc.itemID);
			if (!it || it.deleted) continue;
			let openInfo = openByItemID.get(doc.itemID) || null;
			list.push({
				...doc,
				title: it.parentItem?.getField('title') || it.getField('title') || doc.title,
				openTab: openInfo?.entry || null,
				openIndex: openInfo?.index || null,
				isActive: openInfo?.entry?.active === true,
			});
		}
		return list;
	}

	function renderNav(entries, siblingCtx, addedDocs) {
		let libActive = isLibraryActive();
		let activeEntry = entries.find(e => e.active) || null;
		let outlineCount = activeEntry?.outline?.length ? flattenOutline(activeEntry.outline, 200).length : 0;
		let siblingCount = siblingCtx?.docs?.length || siblingCtx?.subfolders?.length || 0;

		let ms = window.ZoteroMindShortcuts;
		let bindings = ms?.getBindings?.() || null;
		let fmt = (id, fallback) => {
			if (!ms || !bindings) return fallback;
			return bindings[id] ? ms.formatCombo(bindings[id]) : '';
		};
		let libKey = fmt('selectLibrary', '⌘0');
		let graphKey = fmt('openGraph', '⌘G');
		let planKey = fmt('openPlan', '⌘P');
		let prevPanelKey = fmt('prevPanel', '⌘↑');
		let nextPanelKey = fmt('nextPanel', '⌘↓');
		let prevTabKey = fmt('prevTab', '⌥←');
		let nextTabKey = fmt('nextTab', '⌥→');
		let closeActiveKey = fmt('closeActive', '⌘W');
		let panelSwitchHint = prevPanelKey && nextPanelKey
			? `${prevPanelKey}/${nextPanelKey} 切换入口`
			: (prevPanelKey || nextPanelKey ? `${prevPanelKey || nextPanelKey} 切换入口` : '');
		let tabSwitchHint = prevTabKey && nextTabKey
			? `${prevTabKey}/${nextTabKey} 切换横向标签页`
			: '';
		let readingHints = [panelSwitchHint, tabSwitchHint, closeActiveKey ? `${closeActiveKey} 关闭当前标签页` : ''].filter(Boolean).join('，');
		let planSummary = null;
		try { planSummary = window.ZoteroMindPlan?.getSummary?.() || null; } catch (_) {}
		let planDot = planSummary?.waitingHuman > 0
			? h('span', { className: 'zws-plan-human-badge', title: `待我阅读 / 批注：${planSummary.waitingHuman} 项` }, `📖 ${planSummary.waitingHuman}`)
			: (planSummary?.activeNow > 0
				? h('span', { className: 'zws-plan-dot is-live', title: `当前时段进行中：${planSummary.activeNow}` })
				: (planSummary?.overdue > 0
					? h('span', { className: 'zws-plan-dot is-overdue', title: `已逾期计划：${planSummary.overdue}` })
					: null));

		_navEl.replaceChildren(
			h('button', {
				type: 'button',
				className: `zws-nav-item${libActive ? ' is-library-active' : ''}`,
				title: libKey ? `返回完整书库分类与列表 (${libKey})` : '返回完整书库分类与列表',
				dataset: { action: 'library' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('library')),
				h('span', { className: 'zws-nav-label' }, '我的书库'),
				libKey ? h('kbd', { className: 'zws-kbd' }, libKey) : null
			),
			h('button', {
				type: 'button',
				className: 'zws-nav-item',
				title: graphKey ? `打开笔记关联图谱 (${graphKey})` : '打开笔记关联图谱',
				dataset: { action: 'graph' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('graph')),
				h('span', { className: 'zws-nav-label' }, '笔记图谱'),
				graphKey ? h('kbd', { className: 'zws-kbd' }, graphKey) : null
			),
			h('button', {
				type: 'button',
				className: 'zws-nav-item',
				title: planKey ? `打开我的计划无限画布看板 (${planKey})` : '打开我的计划无限画布看板',
				dataset: { action: 'plan' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('plan')),
				h('span', { className: 'zws-nav-label' }, '我的计划'),
				planDot,
				planKey ? h('kbd', { className: 'zws-kbd' }, planKey) : null
			),
			h('div', { className: 'zws-nav-divider' }),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'waiting' ? ' is-active' : ''}`,
				title: '统一查看待批注、待阅读、待确认与 Agent 待回复的文档',
				dataset: { action: 'panel', panel: 'waiting' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('waiting')),
				h('span', { className: 'zws-nav-label' }, '等待处理'),
				(() => {
					let docCount = (_waitingData?.items || []).filter(item =>
						item.itemType === 'card'
						|| Boolean(item.cardId)
						|| (item.docs && item.docs.length > 0)
						|| item.bucket === 'waiting_input'
						|| item.bucket === 'error'
					).length;
					return docCount > 0
						? h('span', {
							className: 'zws-nav-badge is-waiting',
						}, docCount)
						: null;
				})()
			),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'reading' ? ' is-active' : ''}`,
				title: readingHints ? `查看并切换当前正在阅读的文档（${readingHints}）` : '查看并切换当前正在阅读的文档',
				dataset: { action: 'panel', panel: 'reading' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('reading')),
				h('span', { className: 'zws-nav-label' }, '正在阅读'),
				h('span', { className: 'zws-nav-badge' }, entries.length)
			),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'siblings' ? ' is-active' : ''}`,
				title: panelSwitchHint ? `查看当前文档所在书库目录下的全部同级文档（${panelSwitchHint}）` : '查看当前文档所在书库目录下的全部同级文档',
				dataset: { action: 'panel', panel: 'siblings' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('folder')),
				h('span', { className: 'zws-nav-label' }, '同级目录'),
				siblingCount > 0 ? h('span', { className: 'zws-nav-badge' }, siblingCount) : null
			),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'added' ? ' is-active' : ''}`,
				title: panelSwitchHint ? `查看最近添加到书库的文档（${panelSwitchHint}）` : '查看最近添加到书库的文档',
				dataset: { action: 'panel', panel: 'added' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('added')),
				h('span', { className: 'zws-nav-label' }, '最近添加'),
				addedDocs.length > 0 ? h('span', { className: 'zws-nav-badge' }, addedDocs.length) : null
			)
		);
	}

	function renderSiblingsPanel(siblingCtx) {
		if (!siblingCtx || (siblingCtx.mode === 'none' && !siblingCtx.subfolders.length && !siblingCtx.docs.length)) {
			_panelBodyEl.replaceChildren(
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '暂无关联的书库目录'),
					h('div', { className: 'zws-empty-sub' }, '打开任意文档或在书库中选中分类后，此处将显示该目录下的全部文档')
				)
			);
			return;
		}

		let crumbNodes = [];
		if (siblingCtx.mode === 'root') {
			crumbNodes.push(
				h('span', { className: 'zws-crumb-current', title: siblingCtx.libraryName }, siblingCtx.libraryName)
			);
		}
		else {
			crumbNodes.push(
				h('button', {
					type: 'button',
					className: 'zws-crumb-btn',
					title: `返回「${siblingCtx.libraryName}」根目录查看全部分类`,
					dataset: { action: 'browse-root', libraryId: siblingCtx.libraryID },
				}, siblingCtx.libraryShortName)
			);
			if (siblingCtx.mode === 'unfiled') {
				crumbNodes.push(h('span', { className: 'zws-crumb-sep' }, '/'));
				crumbNodes.push(h('span', { className: 'zws-crumb-current' }, '未分类文档'));
			}
			else if (siblingCtx.trail.length) {
				siblingCtx.trail.forEach((col, idx) => {
					let isLast = idx === siblingCtx.trail.length - 1;
					let name = col.name || '(未命名目录)';
					crumbNodes.push(h('span', { className: 'zws-crumb-sep' }, '/'));
					if (isLast) {
						crumbNodes.push(h('span', { className: 'zws-crumb-current', title: name }, name));
					}
					else {
						crumbNodes.push(
							h('button', {
								type: 'button',
								className: 'zws-crumb-btn',
								title: `返回「${getCollectionBreadcrumb(col)}」`,
								dataset: { action: 'browse-col', colId: col.id },
							}, name)
						);
					}
				});
			}
		}

		let metaParts = [];
		if (siblingCtx.subfolders.length > 0) {
			metaParts.push(`${siblingCtx.subfolders.length} 个目录`);
		}
		if (siblingCtx.docs.length > 0) {
			metaParts.push(`${siblingCtx.docs.length} 篇文档`);
		}
		if (!metaParts.length) {
			metaParts.push('空目录');
		}
		else if (siblingCtx.subfolders.length > 0 && !siblingCtx.docs.length) {
			metaParts.push('点击进入查看');
		}
		else if (!siblingCtx.subfolders.length && siblingCtx.docs.length > 0) {
			metaParts.push('点击加入正在阅读');
		}

		let headerChildren = [
			h('div', {
				className: 'zws-sibling-breadcrumb',
				title: siblingCtx.currentCol
					? `${siblingCtx.libraryName} / ${siblingCtx.breadcrumb}`
					: (siblingCtx.mode === 'root' ? siblingCtx.libraryName : `${siblingCtx.libraryName} / 未分类文档`),
			},
				h('span', { className: 'zws-sibling-folder-icon' }, createSvgIcon(siblingCtx.mode === 'root' ? 'library' : 'folder')),
				h('div', { className: 'zws-crumb-trail' }, ...crumbNodes)
			),
			h('div', { className: 'zws-sibling-meta-row' },
				h('span', { className: 'zws-outline-doc-meta' }, metaParts.join(' · ')),
				siblingCtx.isBrowsingOther
					? h('button', {
						type: 'button',
						className: 'zws-back-current-btn',
						title: '回到当前阅读文档所在的目录',
						dataset: { action: 'browse-reset' },
					}, '回到当前')
					: null
			),
		];

		if (!siblingCtx.isBrowsingOther && siblingCtx.collections.length > 1) {
			headerChildren.push(
				h('div', { className: 'zws-col-pills' },
					siblingCtx.collections.map(c => h('button', {
						type: 'button',
						className: `zws-col-pill${siblingCtx.currentCol?.id === c.id ? ' is-active' : ''}`,
						title: `${siblingCtx.libraryName} / ${getCollectionBreadcrumb(c)}`,
						dataset: { action: 'sibling-col', colId: c.id },
					}, c.name))
				)
			);
		}

		let header = h('div', { className: 'zws-outline-doc-header' }, ...headerChildren);

		if (!siblingCtx.subfolders.length && !siblingCtx.docs.length) {
			_panelBodyEl.replaceChildren(
				header,
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '该目录下暂无内容'),
					h('div', { className: 'zws-empty-sub' }, '没有子目录，也没有包含 PDF / EPUB 附件的文档')
				)
			);
			return;
		}

		let bodyNodes = [header];

		if (siblingCtx.subfolders.length > 0) {
			let folderList = h('div', { className: 'zws-folder-list' });
			for (let sf of siblingCtx.subfolders) {
				let tipParts = [`${siblingCtx.libraryName} / ${sf.breadcrumb}`];
				let detailParts = [];
				if (sf.subCount > 0) detailParts.push(`${sf.subCount} 个子目录`);
				if (sf.totalDocCount > 0) detailParts.push(`${sf.totalDocCount} 篇文档`);
				if (detailParts.length) tipParts.push(detailParts.join(' · '));

				let badgeText = sf.totalDocCount > 0
					? String(sf.totalDocCount)
					: (sf.subCount > 0 ? `${sf.subCount} 目录` : '');

				folderList.appendChild(
					h('button', {
						type: 'button',
						className: `zws-folder-row${sf.containsActiveDoc ? ' is-contains-active' : ''}`,
						title: tipParts.join('\n'),
						dataset: {
							action: 'browse-col',
							colId: sf.id,
						},
					},
						h('span', { className: 'zws-folder-row-icon' }, createSvgIcon('folder')),
						h('span', { className: 'zws-folder-row-name' }, sf.name),
						sf.containsActiveDoc ? h('span', { className: 'zws-folder-active-dot', title: '当前正在阅读的文档在此目录下' }) : null,
						badgeText ? h('span', { className: 'zws-folder-row-count' }, badgeText) : null,
						h('span', { className: 'zws-folder-row-chevron' }, createSvgIcon('chevronRight'))
					)
				);
			}
			bodyNodes.push(folderList);
		}

		let list = null;
		if (siblingCtx.docs.length > 0) {
			if (siblingCtx.subfolders.length > 0) {
				bodyNodes.push(
					h('div', { className: 'zws-section-label' },
						siblingCtx.mode === 'root' ? '未分类文档' : '当前目录文档'
					)
				);
			}
			list = h('div', { className: 'zws-reading-list' });
			let colIdStr = siblingCtx.currentCol ? String(siblingCtx.currentCol.id) : '';
			for (let doc of siblingCtx.docs) {
				let formatCls = doc.format === 'EPUB' ? 'is-epub' : 'is-pdf';
				let metaNodes = [];
				if (doc.isActive) {
					metaNodes.push(h('span', { className: 'zws-pin-tag' }, '当前'));
				}
				else if (doc.openTab) {
					metaNodes.push(h('span', { className: 'zws-open-tag' }, '正在阅读'));
				}
				let infoParts = [doc.format];
				if (doc.openIndex && doc.openIndex <= 9) {
					infoParts.push(`⌘${doc.openIndex}`);
				}
				metaNodes.push(h('span', null, infoParts.join(' · ')));

				list.appendChild(
					h('div', {
						className: `zws-doc-card${doc.isActive ? ' is-active' : ''}`,
						dataset: {
							itemId: doc.itemID,
							colId: colIdStr,
						},
					},
						h('div', {
							className: 'zws-doc-row',
							title: getDocFullPath(doc.itemID, doc.title),
							dataset: {
								action: 'open-sibling',
								itemId: doc.itemID,
								tabId: doc.openTab?.tabID || '',
								colId: colIdStr,
							},
						},
							h('span', { className: `zws-doc-icon ${formatCls}` }, createSvgIcon(doc.format === 'EPUB' ? 'epub' : 'pdf')),
							h('div', { className: 'zws-doc-body' },
								h('div', { className: 'zws-doc-title' }, doc.title),
								h('div', { className: 'zws-doc-meta' }, ...metaNodes)
							)
						)
					)
				);
			}
			bodyNodes.push(list);
		}

		_panelBodyEl.replaceChildren(...bodyNodes);

		if (list) {
			let activeSibling = list.querySelector('.zws-doc-card.is-active');
			if (activeSibling) {
				try { activeSibling.scrollIntoView({ block: 'nearest' }); } catch (_) {}
			}
		}
	}

	function renderReadingPanel(entries) {
		if (!entries.length) {
			_panelBodyEl.replaceChildren(
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '暂无正在阅读的文档'),
					h('div', { className: 'zws-empty-sub' }, '按 ⌘K 搜索或从书库打开文档')
				)
			);
			return;
		}

		let list = h('div', { className: 'zws-reading-list' });
		entries.forEach((entry, idx) => {
			let metaParts = [];
			if (entry.currentPage) {
				metaParts.push(entry.pagesCount ? `p.${entry.currentPage}/${entry.pagesCount}` : `p.${entry.currentPage}`);
			}
			if (entry.annotationCount > 0) {
				metaParts.push(`${entry.annotationCount} 标注`);
			}
			if (idx < 9) {
				metaParts.push(`⌘${idx + 1}`);
			}

			let iconName = entry.format === 'EPUB' ? 'epub' : 'pdf';
			let formatCls = entry.format === 'EPUB' ? 'is-epub' : 'is-pdf';

			let actions = h('div', { className: 'zws-doc-actions' },
				h('button', {
					type: 'button',
					className: `zws-micro-btn${entry.pinned ? ' is-pinned' : ''}`,
					title: entry.pinned ? '取消置顶' : '置顶在顶部',
					dataset: { action: 'pin', tabId: entry.tabID || '', itemId: entry.itemID || '', pinned: entry.pinned ? '1' : '0' },
				}, createSvgIcon('pin')),
				h('button', {
					type: 'button',
					className: 'zws-micro-btn is-close',
					title: '从正在阅读移除',
					dataset: { action: 'close', tabId: entry.tabID || '', itemId: entry.itemID || '' },
				}, createSvgIcon('close'))
			);

			let card = h('div', {
				className: `zws-doc-card${entry.active ? ' is-active' : ''}${entry.pinned ? ' is-pinned' : ''}`,
				draggable: entry.tabID ? 'true' : null,
				dataset: {
					tabId: entry.tabID || '',
					tabIndex: entry.tabIndex,
					itemId: entry.itemID || '',
				},
			},
				h('div', { className: 'zws-doc-row', title: getDocFullPath(entry.itemID, entry.title), dataset: { action: 'select', tabId: entry.tabID || '', itemId: entry.itemID || '' } },
					h('span', { className: `zws-doc-icon ${formatCls}` }, createSvgIcon(iconName)),
					h('div', { className: 'zws-doc-body' },
						h('div', { className: 'zws-doc-title' }, entry.title),
						h('div', { className: 'zws-doc-meta' },
							entry.pinned ? h('span', { className: 'zws-pin-tag' }, '置顶') : null,
							h('span', null, metaParts.join(' · ') || entry.format)
						)
					),
					actions
				)
			);
			list.appendChild(card);
		});

		_panelBodyEl.replaceChildren(list);
	}

	function renderOutlinePanel(entries) {
		let active = entries.find(e => e.active) || null;
		if (!active) {
			let fallbackDoc = entries[0] || null;
			_panelBodyEl.replaceChildren(
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '当前未处于文档阅读视图'),
					h('div', { className: 'zws-empty-sub' }, fallbackDoc ? '切换到已打开的文档即可查看目录' : '打开任意 PDF 或 EPUB 文档后在此查看目录'),
					fallbackDoc
						? h('button', {
							type: 'button',
							className: 'zws-empty-btn',
							dataset: { action: 'select', tabId: fallbackDoc.tabID || '', itemId: fallbackDoc.itemID || '' },
						}, '回到当前文档')
						: null
				)
			);
			return;
		}

		let pageText = active.currentPage
			? (active.pagesCount ? `p.${active.currentPage}/${active.pagesCount}` : `p.${active.currentPage}`)
			: active.format;

		let header = h('div', { className: 'zws-outline-doc-header' },
			h('div', { className: 'zws-outline-doc-title', title: getDocFullPath(active.itemID, active.title) }, active.title),
			h('div', { className: 'zws-outline-doc-meta' }, pageText)
		);

		let rows = active.outline?.length ? flattenOutline(active.outline, 240) : [];
		if (!rows.length) {
			_panelBodyEl.replaceChildren(
				header,
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '当前文档暂无目录'),
					h('div', { className: 'zws-empty-sub' }, '该文档未内置章节书签信息')
				)
			);
			return;
		}

		let activePathKey = active.outlinePath?.length ? active.outlinePath.join('-') : null;
		let list = h('div', { className: 'zws-outline-full' },
			rows.map(row => {
				let isActive = activePathKey === row.pathKey;
				return h('button', {
					type: 'button',
					className: `zws-outline-item${isActive ? ' is-active' : ''}${row.depth === 0 ? ' is-root' : ''}`,
					style: { '--depth': Math.min(row.depth, 4) },
					title: row.title,
					dataset: {
						action: 'outline-jump',
						tabId: active.tabID,
						pathKey: row.pathKey,
					},
				},
					h('span', { className: 'zws-outline-dot' }),
					h('span', { className: 'zws-outline-text' }, row.title)
				);
			})
		);
		list._outlineRowMap = new Map(rows.map(r => [r.pathKey, r.location]));
		list._reader = active.reader;

		_panelBodyEl.replaceChildren(header, list);

		let activeOutlineItem = list.querySelector('.zws-outline-item.is-active');
		if (activeOutlineItem) {
			try { activeOutlineItem.scrollIntoView({ block: 'nearest' }); } catch (_) {}
		}
	}

	async function refreshWaitingQueueData(rerender = true) {
		if (!window.ZoteroMindHerdr) return;
		if (_waitingRefreshInFlight) {
			_waitingRefreshPending = true;
			return;
		}
		_waitingRefreshInFlight = true;
		_waitingRefreshPending = false;
		try {
			let res = await window.ZoteroMindHerdr.getWaitingQueue();
			if (res && res.counts) {
				_waitingData = res;
				if (rerender) scheduleRender(40);
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
		finally {
			_waitingRefreshInFlight = false;
			if (_waitingRefreshPending) {
				_waitingRefreshPending = false;
				void refreshWaitingQueueData(rerender);
			}
		}
	}

	function renderWaitingPanel(entries = []) {
		let allItems = _waitingData?.items || [];
		// Include native interactive cards, readable documents, and active Agent waiting/error alerts
		let docItems = allItems.filter(item =>
			item.itemType === 'card'
			|| Boolean(item.cardId)
			|| (item.docs && item.docs.length > 0)
			|| item.bucket === 'waiting_input'
			|| item.bucket === 'error'
		);
		let counts = {
			total: docItems.length,
			annotate: docItems.filter(x => x.bucket === 'annotate').length,
			reading: docItems.filter(x => x.bucket === 'reading').length,
			review: docItems.filter(x => x.bucket === 'review').length,
			agent: docItems.filter(x => x.bucket === 'waiting_input' || x.bucket === 'error').length,
		};
		let filters = [
			{ id: 'all', label: `全部 ${counts.total}` },
			{ id: 'annotate', label: `批注 ${counts.annotate}` },
			{ id: 'reading', label: `阅读 ${counts.reading}` },
			{ id: 'review', label: `确认 ${counts.review}` },
			{ id: 'agent', label: `Agent ${counts.agent}` },
		];
		let filtered = docItems.filter(item => {
			if (_waitingFilter === 'all') return true;
			if (_waitingFilter === 'agent') return item.bucket === 'waiting_input' || item.bucket === 'error';
			return item.bucket === _waitingFilter;
		});

		let filterBar = h('div', {
			className: 'zws-waiting-filters',
		}, filters.map(f => {
			let active = _waitingFilter === f.id;
			let btn = h('button', {
				type: 'button',
				className: `zws-waiting-pill${active ? ' is-active' : ''}`,
			}, f.label);
			btn.addEventListener('click', () => {
				_waitingFilter = f.id;
				renderWaitingPanel(entries);
			});
			return btn;
		}));

		if (!filtered.length) {
			_panelBodyEl.replaceChildren(
				filterBar,
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '暂无待处理文档'),
					h('div', { className: 'zws-empty-sub' }, 'Plan 中的待批注 / 待阅读 / 待确认 PDF 会自动汇集于此，打开后可在文档顶部直接操作')
				)
			);
			return;
		}

		let libID = Zotero.Libraries.userLibraryID;
		let activeEntry = (entries || []).find(e => e.active) || null;
		let activeCardId = window.ZoteroMindCardView?.getActiveCardId?.() || null;
		let openByItemID = new Map((entries || []).map(e => [e.itemID, e]));
		let list = h('div', { className: 'zws-reading-list' });

		for (let item of filtered) {
			let isCardItem = item.itemType === 'card' || Boolean(item.cardId);
			let primaryDoc = item.docs?.[0] || null;
			let zItem = (!isCardItem && primaryDoc?.key) ? Zotero.Items.getByLibraryAndKey(libID, primaryDoc.key) : null;
			let att = zItem && !zItem.deleted
				? (zItem.isAttachment() ? zItem : null)
				: null;
			let itemID = att?.id || zItem?.id || null;
			let isEpub = att?.attachmentContentType === 'application/epub+zip';
			let formatCls = isCardItem ? 'is-card' : (isEpub ? 'is-epub' : 'is-pdf');
			let isOrcaAlert = item.source === 'orca';
			let isActive = isCardItem
				? Boolean(activeCardId && activeCardId === item.cardId)
				: Boolean(!isOrcaAlert && itemID && activeEntry && (activeEntry.itemID === itemID || activeEntry.parentItemID === itemID));
			let openTab = (!isCardItem && !isOrcaAlert && itemID) ? openByItemID.get(itemID) : null;

			let displayTitle = isCardItem
				? (item.title || item.cardId)
				: (isOrcaAlert
					? (item.title || primaryDoc?.title || item.docTitle)
					: (primaryDoc?.title || item.docTitle || item.title));
			let metaNodes = [];
			if (isActive) {
				metaNodes.push(h('span', { className: 'zws-pin-tag' }, '当前'));
			}
			else if (openTab) {
				metaNodes.push(h('span', { className: 'zws-open-tag' }, '正在阅读'));
			}
			if (isCardItem) {
				let kindBadge = item.cardKindLabel || '🧭 卡片';
				metaNodes.push(
					h('span', { className: `zws-pill-card is-kind-${item.cardKind || 'decision'}` }, kindBadge)
				);
			}
			if (item.justRevised) {
				metaNodes.push(
					h('span', { className: 'zws-pill-revised' }, '✨ 已修订')
				);
			}
			let isRunningCard = isCardItem && item.cardStatus === 'running';
			if (isRunningCard || (item.orcaRun && ['dispatching', 'working', 'waiting_input'].includes(item.orcaRun.state))) {
				let runSt = item.orcaRun?.state || 'working';
				let runEnv = item.orcaRun?.env ? `${item.orcaRun.env} ` : '';
				metaNodes.push(
					h('span', { className: 'zws-pill-orca' },
						h('span', {
							className: `zws-pill-orca-dot ${runSt === 'waiting_input' ? 'zmo-dot-waiting' : 'zmo-dot-working'}`,
						}),
						runSt === 'waiting_input' ? '待回复' : `${runEnv}运行中`
					)
				);
			}
			let infoParts = isCardItem ? [] : [item.bucketLabel];
			if (item.badgeText && !isRunningCard) infoParts.push(item.badgeText);
			if (infoParts.length) metaNodes.push(h('span', null, infoParts.join(' · ')));

			let iconEl = isCardItem
				? h('span', { className: `zws-doc-icon is-card is-kind-${item.cardKind || 'decision'}` }, item.cardKindIcon || '🧭')
				: h('span', { className: `zws-doc-icon ${formatCls}` }, createSvgIcon(isEpub ? 'epub' : 'pdf'));

			let row = h('div', {
				className: 'zws-doc-row',
				title: `${displayTitle}${item.title && item.title !== displayTitle ? `\nPlan：${item.title}` : ''}`,
			},
				iconEl,
				h('div', { className: 'zws-doc-body' },
					h('div', { className: 'zws-doc-title' }, displayTitle),
					h('div', { className: 'zws-doc-meta' }, ...metaNodes)
				)
			);
			row.addEventListener('click', async () => {
				if (isCardItem && item.cardId) {
					try {
						await window.ZoteroMindCardView?.openCard?.(item.cardId);
					}
					catch (err) {
						Zotero.logError(err);
					}
					return;
				}
				if (primaryDoc?.key) {
					let openKey = primaryDoc.key;
					try {
						let latestK = await window.ZoteroMindHerdr?.resolveLatestDocKey?.(primaryDoc.key, { healPlanId: item.planId || '' });
						if (latestK) openKey = latestK;
					}
					catch (_) {}
					let target = await Zotero.Items.getByLibraryAndKeyAsync(libID, openKey);
					if (target && !target.deleted) {
						let openID = target.isAttachment() ? target.id : (await target.getBestAttachment?.())?.id || target.id;
						if (openID) {
							await Zotero.Reader.open(openID);
							return;
						}
					}
				}
				if (item.orcaRun?.runId) {
					let rect = row.getBoundingClientRect();
					void window.ZoteroMindHerdr?.openRunInspector(item.orcaRun.runId, { anchorX: rect.right + 180, anchorY: rect.top });
				}
				else if (item.planId) {
					void window.ZoteroMindPlanView?.open?.();
				}
			});

			list.appendChild(
				h('div', { className: `zws-doc-card${isActive ? ' is-active' : ''}` }, row)
			);
		}
		_panelBodyEl.replaceChildren(filterBar, list);
	}

	function renderAddedPanel(addedDocs) {
		if (!addedDocs.length) {
			_panelBodyEl.replaceChildren(
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '暂无最近添加的文档'),
					h('div', { className: 'zws-empty-sub' }, '导入书库的 PDF / EPUB 文档会按时间倒序显示在这里')
				)
			);
			return;
		}

		let list = h('div', { className: 'zws-reading-list' });
		for (let doc of addedDocs) {
			let formatCls = doc.format === 'EPUB' ? 'is-epub' : 'is-pdf';
			let metaNodes = [];
			if (doc.isActive) {
				metaNodes.push(h('span', { className: 'zws-pin-tag' }, '当前'));
			}
			else if (doc.openTab) {
				metaNodes.push(h('span', { className: 'zws-open-tag' }, '正在阅读'));
			}
			let infoParts = [];
			let dateText = formatAddedDate(doc.dateAdded);
			if (dateText) infoParts.push(dateText);
			if (doc.collectionName) infoParts.push(doc.collectionName);
			if (!infoParts.length) infoParts.push(doc.format);
			metaNodes.push(h('span', null, infoParts.join(' · ')));

			list.appendChild(
				h('div', {
					className: `zws-doc-card${doc.isActive ? ' is-active' : ''}`,
				},
					h('div', {
						className: 'zws-doc-row',
						title: getDocFullPath(doc.itemID, doc.title),
						dataset: {
							action: 'reopen',
							itemId: doc.itemID,
							tabId: doc.openTab?.tabID || '',
						},
					},
						h('span', { className: `zws-doc-icon ${formatCls}` }, createSvgIcon(doc.format === 'EPUB' ? 'epub' : 'pdf')),
						h('div', { className: 'zws-doc-body' },
							h('div', { className: 'zws-doc-title' }, doc.title),
							h('div', { className: 'zws-doc-meta' }, ...metaNodes)
						),
						h('div', { className: 'zws-doc-actions' },
							h('button', {
								type: 'button',
								className: 'zws-micro-btn is-close',
								title: '从最近添加移除',
								dataset: { action: 'remove-added', itemId: doc.itemID },
							}, createSvgIcon('close'))
						)
					)
				)
			);
		}
		_panelBodyEl.replaceChildren(list);
	}

	let _lastRenderedPanel = null;

	function render() {
		if (!_sidebarEl || !_panelBodyEl) return;
		let preserveScroll = _lastRenderedPanel === _activePanel;
		let prevScrollTop = preserveScroll ? _panelBodyEl.scrollTop : 0;
		_lastRenderedPanel = _activePanel;

		let entries = [];
		try {
			entries = getReaderTabEntries();
		}
		catch (e) {
			Zotero.logError(e);
		}

		let active = entries.find(e => e.active);
		if (active?.itemID) {
			if (active.itemID !== _lastActiveDocItemID) {
				_lastActiveDocItemID = active.itemID;
				if (_browseColID !== null) {
					let att = null;
					try { att = Zotero.Items.get(active.itemID); } catch (_) {}
					let owner = (att?.parentItem && !att.parentItem.deleted) ? att.parentItem : att;
					let ownerCols = [];
					try { ownerCols = owner?.getCollections?.() || []; } catch (_) {}
					if (typeof _browseColID === 'number' && ownerCols.includes(_browseColID)) {
						_selectedSiblingColID = _browseColID;
						_browseColID = null;
					}
					else if (_browseColID === '__root__' && ownerCols.length === 0) {
						// Opened an unfiled doc directly from library root: stay at root
					}
					else {
						// Switched to a document outside the manually browsed folder: follow active doc
						_browseColID = null;
					}
				}
			}
		}

		let siblingCtx = null;
		try {
			siblingCtx = getSiblingContext(entries);
		}
		catch (e) {
			Zotero.logError(e);
		}

		let addedDocs = [];
		try {
			addedDocs = getRecentlyAddedList(entries);
		}
		catch (e) {
			Zotero.logError(e);
		}

		try {
			renderNav(entries, siblingCtx, addedDocs);
		}
		catch (e) {
			Zotero.logError(e);
		}

		try {
			if (_activePanel === 'waiting') {
				renderWaitingPanel(entries);
			}
			else if (_activePanel === 'siblings') {
				renderSiblingsPanel(siblingCtx);
			}
			else if (_activePanel === 'added') {
				renderAddedPanel(addedDocs);
			}
			else {
				renderReadingPanel(entries);
			}
		}
		catch (e) {
			Zotero.logError(e);
		}

		if (preserveScroll && _panelBodyEl.scrollTop !== prevScrollTop) {
			_panelBodyEl.scrollTop = prevScrollTop;
		}
	}

	function scheduleRender(delay = 30) {
		if (_isResizing) {
			_pendingRenderAfterResize = true;
			return;
		}
		clearTimeout(_renderTimer);
		_renderTimer = setTimeout(() => {
			try { render(); } catch (e) { Zotero.logError(e); }
		}, delay);
	}

	// ---- Actions & Shortcuts ----

	function toggleSidebar() {
		let now = Date.now();
		if (now - _lastToggleAt < 140) return;
		_lastToggleAt = now;
		_collapsed = !_collapsed;
		try { window.localStorage?.setItem(LS_COLLAPSED, String(_collapsed)); } catch (_) {}
		applySidebarState();
	}

	async function selectReadingIndex(oneBasedIdx) {
		let entries = getReaderTabEntries();
		let target = entries[oneBasedIdx - 1];
		if (!target) return;
		if (target.tabID && window.Zotero_Tabs) {
			Zotero_Tabs.select(target.tabID);
			return;
		}
		if (target.itemID) {
			try {
				let reader = await Zotero.Reader.open(target.itemID);
				if (reader?.tabID && window.Zotero_Tabs) Zotero_Tabs.select(reader.tabID);
			}
			catch (err) {
				Zotero.logError(err);
			}
		}
	}

	function selectLibrary() {
		if (window.Zotero_Tabs) {
			Zotero_Tabs.select('zotero-pane');
		}
	}

	function setActivePanel(nextPanel) {
		if (nextPanel !== 'waiting' && nextPanel !== 'reading' && nextPanel !== 'siblings' && nextPanel !== 'outline' && nextPanel !== 'added') {
			return false;
		}
		_activePanel = nextPanel;
		try { window.localStorage?.setItem(LS_ACTIVE_PANEL, _activePanel); } catch (_) {}
		if (_panelBodyEl) _panelBodyEl.scrollTop = 0;
		if (nextPanel === 'added') {
			scheduleLibraryRefresh(0);
		}
		else if (nextPanel === 'waiting') {
			void refreshWaitingQueueData(true);
		}
		scheduleRender(0);
		return true;
	}

	function stepSidebarPanel(delta) {
		if (!delta) return false;
		let curIdx = PANEL_ORDER.indexOf(_activePanel);
		if (curIdx === -1) curIdx = 0;
		let len = PANEL_ORDER.length;
		let nextIdx = ((curIdx + delta) % len + len) % len;
		return setActivePanel(PANEL_ORDER[nextIdx]);
	}

	async function openDocTarget(target) {
		if (!target) return;
		if (target.tabID && window.Zotero_Tabs) {
			Zotero_Tabs.select(target.tabID);
			return;
		}
		if (target.itemID) {
			try {
				let reader = await Zotero.Reader.open(target.itemID);
				if (reader?.tabID && window.Zotero_Tabs) Zotero_Tabs.select(reader.tabID);
			}
			catch (err) {
				Zotero.logError(err);
			}
		}
	}

	async function stepActiveListDocument(delta) {
		if (!window.Zotero_Tabs || !delta) return false;
		let entries = getReaderTabEntries();
		let active = entries.find(e => e.active);
		let activeItemID = active?.itemID || _lastActiveDocItemID || null;
		let list = [];

		if (_activePanel === 'waiting') {
			let libID = Zotero.Libraries.userLibraryID;
			let waitingItems = (_waitingData?.items || []).filter(item => {
				if (_waitingFilter === 'all') return true;
				if (_waitingFilter === 'agent') return item.bucket === 'waiting_input' || item.bucket === 'error';
				return item.bucket === _waitingFilter;
			});
			for (let wi of waitingItems) {
				let docKey = wi.docs?.[0]?.key;
				if (!docKey) continue;
				let zItem = Zotero.Items.getByLibraryAndKey(libID, docKey);
				if (!zItem || zItem.deleted) continue;
				let att = zItem.isAttachment() ? zItem : (await zItem.getBestAttachment?.());
				if (att?.id) {
					list.push({ itemID: att.id, tabID: entries.find(e => e.itemID === att.id)?.tabID || null });
				}
			}
		}
		else if (_activePanel === 'siblings') {
			let ctx = getSiblingContext(entries);
			list = ctx?.docs || [];
		}
		else if (_activePanel === 'added') {
			list = getRecentlyAddedList(entries) || [];
		}
		else {
			list = entries;
		}
		if (!list.length) return false;

		let curIdx = activeItemID
			? list.findIndex(x => x.itemID === activeItemID)
			: list.findIndex(x => x.active);

		let nextIdx;
		if (curIdx === -1) {
			nextIdx = delta > 0 ? 0 : list.length - 1;
		}
		else {
			nextIdx = Math.max(0, Math.min(list.length - 1, curIdx + delta));
			if (nextIdx === curIdx) return true;
		}

		let target = list[nextIdx];
		if (!target) return false;
		await openDocTarget(target);
		scheduleRender(30);
		setTimeout(() => {
			if (target.itemID) {
				let el = _panelBodyEl?.querySelector(`[data-item-id="${target.itemID}"]`);
				try { el?.scrollIntoView({ block: 'nearest' }); } catch (_) {}
			}
		}, 90);
		return true;
	}

	function flushTabReadingProgress(tab, { createIfMissing = false } = {}) {
		if (!tab || tab.type === 'library' || tab.type === 'library-unloaded' || tab.type === 'mindcard' || tab.id === 'zotero-pane') {
			return;
		}
		try {
			let reader = Zotero.Reader?.getByTabID?.(tab.id) || null;
			let itemID = reader?.itemID || tab.data?.itemID || null;
			if (!itemID) return;
			let existingRec = _readingQueue.get(itemID);
			if (!existingRec && !createIfMissing) return;
			let att = Zotero.Items.get(itemID);
			if (!att || att.deleted) return;
			let parent = att.parentItem && !att.parentItem.deleted ? att.parentItem : null;
			let title = parent?.getField?.('title') || att.getField?.('title') || reader?._title || tab.title || existingRec?.title || '(未命名文档)';
			let format = existingRec?.format || 'PDF';
			let rType = reader?.type || att.attachmentReaderType || '';
			if (rType === 'epub' || att.attachmentContentType === 'application/epub+zip') format = 'EPUB';
			else if (rType === 'snapshot') format = 'WEB';

			let currentPage = null;
			try { currentPage = reader?.getCurrentPage?.() || null; } catch (_) {}
			let state = reader?._internalReader?._state || null;
			let stats = state ? (state.primary ? state.primaryViewStats : state.secondaryViewStats) : null;
			let pagesCount = typeof stats?.pagesCount === 'number' ? stats.pagesCount : (existingRec?.pagesCount ?? null);
			let lastPage = currentPage || existingRec?.lastPage || null;
			let seq = existingRec?.lastAccessed || nextReadingMruSeq();

			_readingQueue.set(itemID, {
				itemID,
				itemKey: att.key || existingRec?.itemKey || '',
				parentKey: parent?.key || existingRec?.parentKey || '',
				title,
				format,
				lastPage,
				pagesCount,
				pinned: !!existingRec?.pinned,
				addedAt: existingRec?.addedAt || seq,
				lastAccessed: seq,
				lastClosedAt: new Date().toISOString(),
			});
			saveReadingQueue();
		}
		catch (err) {
			Zotero.logError(err);
		}
	}

	function stepHorizontalTab(delta) {
		if (!window.Zotero_Tabs || !delta) return false;
		if (!Array.isArray(Zotero_Tabs._tabs) || Zotero_Tabs._tabs.length <= 1) return false;
		if (delta < 0) {
			Zotero_Tabs.selectPrev();
		}
		else {
			Zotero_Tabs.selectNext();
		}
		scheduleRender(30);
		return true;
	}

	function closeActiveDocument() {
		if (!window.Zotero_Tabs) return false;
		let selTab = Zotero_Tabs._tabs?.find(t => t.id === Zotero_Tabs.selectedID);
		if (!selTab) return false;
		if (!Zotero_Tabs.canClose(selTab.id)) return false;
		// Preserve reading progress in the left sidebar list; Cmd+W only closes the horizontal tab
		flushTabReadingProgress(selTab, { createIfMissing: true });
		Zotero_Tabs.close(selTab.id);
		scheduleRender(40);
		return true;
	}

	function closeAndRemoveFromReading(keyOrId) {
		if (!keyOrId) return closeActiveDocument();
		let targetIds = new Set();
		if (typeof keyOrId === 'number' || /^\d+$/.test(String(keyOrId))) {
			targetIds.add(Number(keyOrId));
		}
		else {
			try {
				let libID = Zotero.Libraries.userLibraryID;
				let it = Zotero.Items.getByLibraryAndKey(libID, String(keyOrId).trim());
				if (it) {
					targetIds.add(it.id);
					if (it.parentItemID) targetIds.add(it.parentItemID);
					if (!it.isAttachment?.() && typeof it.getAttachments === 'function') {
						for (let attId of it.getAttachments()) targetIds.add(attId);
					}
				}
			}
			catch (_) {}
		}
		let closedAny = false;
		for (let id of targetIds) {
			if (_readingQueue.has(id)) {
				removeFromReadingQueue(id);
				closedAny = true;
			}
		}
		if (window.Zotero_Tabs) {
			let entries = getReaderTabEntries();
			for (let e of entries) {
				let matches = (e.itemID && targetIds.has(e.itemID))
					|| (e.parentItemID && targetIds.has(e.parentItemID))
					|| (!targetIds.size && e.active);
				if (!matches) continue;
				if (e.itemID) removeFromReadingQueue(e.itemID);
				if (e.pinned && e.tabID && Zotero_Tabs.setPinned) {
					try { Zotero_Tabs.setPinned(e.tabID, false); } catch (_) {}
				}
				if (e.tabID) {
					try { Zotero_Tabs.close(e.tabID); } catch (_) {}
					closedAny = true;
				}
			}
		}
		scheduleRender(40);
		return closedAny;
	}

	function setupResizer() {
		let startScreenX = 0;
		let startW = _width;
		let appliedW = _width;
		let pendingW = _width;
		let activePointerId = null;
		let rafId = 0;

		const flushWidth = () => {
			rafId = 0;
			if (pendingW === appliedW) return;
			appliedW = pendingW;
			_width = appliedW;
			if (_sidebarEl) _sidebarEl.style.width = `${appliedW}px`;
		};

		const onPointerMove = (e) => {
			if (!_isResizing || (activePointerId !== null && e.pointerId !== activePointerId)) return;
			let nextW = Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startW + (e.screenX - startScreenX))));
			if (nextW === pendingW) return;
			pendingW = nextW;
			if (!rafId) {
				rafId = window.requestAnimationFrame(flushWidth);
			}
		};

		const finishResize = (e) => {
			if (!_isResizing) return;
			if (e && activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
			_isResizing = false;
			if (rafId) {
				window.cancelAnimationFrame(rafId);
				rafId = 0;
			}
			flushWidth();
			if (activePointerId !== null) {
				try {
					if (_resizerEl.hasPointerCapture?.(activePointerId)) {
						_resizerEl.releasePointerCapture(activePointerId);
					}
				}
				catch (_) {}
				activePointerId = null;
			}
			_resizerEl.classList.remove('is-dragging');
			document.documentElement.removeAttribute('zws-resizing');
			window.removeEventListener('pointermove', onPointerMove, true);
			window.removeEventListener('pointerup', finishResize, true);
			window.removeEventListener('pointercancel', finishResize, true);
			_resizerEl.removeEventListener('lostpointercapture', finishResize);
			window.removeEventListener('blur', finishResize);
			let metrics = getDisplayMetrics();
			_activeDisplayKey = metrics.key;
			_widthsByDisplay[_activeDisplayKey] = _width;
			persistWidthsByDisplay();
			if (_pendingRenderAfterResize) {
				_pendingRenderAfterResize = false;
				scheduleRender(0);
			}
		};

		_resizerEl.addEventListener('pointerdown', (e) => {
			if (e.button !== 0) return;
			e.preventDefault();
			e.stopPropagation();
			_isResizing = true;
			_pendingRenderAfterResize = false;
			activePointerId = e.pointerId;
			startScreenX = e.screenX;
			startW = _sidebarEl ? Math.round(_sidebarEl.getBoundingClientRect().width) : _width;
			appliedW = startW;
			pendingW = startW;
			_resizerEl.classList.add('is-dragging');
			document.documentElement.setAttribute('zws-resizing', 'true');
			try {
				_resizerEl.setPointerCapture(e.pointerId);
			}
			catch (_) {}
			window.addEventListener('pointermove', onPointerMove, true);
			window.addEventListener('pointerup', finishResize, true);
			window.addEventListener('pointercancel', finishResize, true);
			_resizerEl.addEventListener('lostpointercapture', finishResize);
			window.addEventListener('blur', finishResize);
		});

		_resizerEl.addEventListener('dblclick', (e) => {
			e.preventDefault();
			let metrics = getDisplayMetrics();
			_activeDisplayKey = metrics.key;
			delete _widthsByDisplay[_activeDisplayKey];
			_width = computeAdaptiveDefaultWidth(metrics);
			if (_sidebarEl) _sidebarEl.style.width = `${_width}px`;
			persistWidthsByDisplay();
		});
	}

	function setupDragReorder() {
		_panelBodyEl.addEventListener('dragstart', (e) => {
			let card = e.target.closest('.zws-doc-card');
			if (!card) return;
			_dragTabID = card.dataset.tabId;
			card.classList.add('is-dragging');
			e.dataTransfer.effectAllowed = 'move';
			try { e.dataTransfer.setData('text/plain', _dragTabID); } catch (_) {}
		});

		_panelBodyEl.addEventListener('dragover', (e) => {
			if (!_dragTabID) return;
			let card = e.target.closest('.zws-doc-card');
			if (!card || card.dataset.tabId === _dragTabID) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = 'move';

			let rect = card.getBoundingClientRect();
			let after = e.clientY > rect.top + rect.height / 2;

			for (let el of _panelBodyEl.querySelectorAll('.drop-before, .drop-after')) {
				if (el !== card) el.classList.remove('drop-before', 'drop-after');
			}
			card.classList.toggle('drop-before', !after);
			card.classList.toggle('drop-after', after);
		});

		_panelBodyEl.addEventListener('dragleave', (e) => {
			let card = e.target.closest('.zws-doc-card');
			if (card && !card.contains(e.relatedTarget)) {
				card.classList.remove('drop-before', 'drop-after');
			}
		});

		_panelBodyEl.addEventListener('drop', (e) => {
			if (!_dragTabID) return;
			let card = e.target.closest('.zws-doc-card');
			for (let el of _panelBodyEl.querySelectorAll('.drop-before, .drop-after, .is-dragging')) {
				el.classList.remove('drop-before', 'drop-after', 'is-dragging');
			}
			if (!card || card.dataset.tabId === _dragTabID) {
				_dragTabID = null;
				return;
			}
			e.preventDefault();
			let targetTabIndex = parseInt(card.dataset.tabIndex, 10);
			let rect = card.getBoundingClientRect();
			let after = e.clientY > rect.top + rect.height / 2;
			let destIndex = after ? targetTabIndex + 1 : targetTabIndex;

			try {
				if (window.Zotero_Tabs && Number.isInteger(destIndex)) {
					Zotero_Tabs.move(_dragTabID, destIndex);
				}
			}
			catch (err) {
				Zotero.debug('WorkspaceSidebar move skipped: ' + err.message);
			}
			_dragTabID = null;
			scheduleRender(0);
		});

		_panelBodyEl.addEventListener('dragend', () => {
			_dragTabID = null;
			for (let el of _panelBodyEl.querySelectorAll('.drop-before, .drop-after, .is-dragging')) {
				el.classList.remove('drop-before', 'drop-after', 'is-dragging');
			}
		});
	}

	async function removeDocumentFromCollection(itemId, colId) {
		try {
			let att = Zotero.Items.get(itemId);
			if (!att || att.deleted) return;
			let parent = att.parentItem && !att.parentItem.deleted ? att.parentItem : null;
			let owner = parent || att;
			let col = Zotero.Collections.get(colId);
			if (!col || col.deleted) return;
			if (!owner.inCollection?.(colId)) return;

			let editable = Zotero.Libraries.get(owner.libraryID)?.editable !== false;
			if (!editable) return;

			await Zotero.DB.executeTransaction(async () => {
				if (Zotero.UndoHistory?.stageAction) {
					Zotero.UndoHistory.stageAction('undo-action-remove-from-collection', { count: 1 });
				}
				owner.removeFromCollection(colId);
				await owner.save({ skipDateModifiedUpdate: true });
			});
			scheduleLibraryRefresh(80);
			scheduleRender(0);
		}
		catch (err) {
			Zotero.logError(err);
		}
	}

	async function deleteDocumentItem(itemId) {
		try {
			let att = Zotero.Items.get(itemId);
			if (!att || att.deleted) return;
			let parent = att.parentItem && !att.parentItem.deleted ? att.parentItem : null;
			let owner = parent || att;
			let editable = Zotero.Libraries.get(owner.libraryID)?.editable !== false;
			if (!editable) return;

			let docTitle = owner.getField?.('title') || att.getField?.('title') || '(无标题)';
			let confirmed = Services.prompt.confirm(
				window,
				'移至回收站',
				`确定要删除「${docTitle}」吗？\n\n该文章将被移至 Zotero 回收站，可在回收站中恢复。`
			);
			if (!confirmed) return;

			// Collect all attachment IDs belonging to this item so we clean tabs & caches cleanly
			let removedAttIDs = new Set([att.id]);
			if (parent) {
				for (let aid of (parent.getAttachments?.() || [])) {
					removedAttIDs.add(aid);
				}
			}

			// Close any open reader tabs (including pinned ones) for this document
			let openEntries = getReaderTabEntries();
			for (let entry of openEntries) {
				if (entry.tabID && entry.itemID && removedAttIDs.has(entry.itemID)) {
					if (entry.pinned && window.Zotero_Tabs?.setPinned) {
						try { Zotero_Tabs.setPinned(entry.tabID, false); } catch (_) {}
					}
					if (window.Zotero_Tabs?.close) {
						try { Zotero_Tabs.close(entry.tabID); } catch (_) {}
					}
				}
			}

			await Zotero.Items.trashTx([owner.id]);

			// Immediately purge from in-memory sidebar lists & persistent reading queue
			for (let aid of removedAttIDs) {
				_readingQueue.delete(aid);
			}
			saveReadingQueue();
			_recentlyAddedDocs = _recentlyAddedDocs.filter(x => !removedAttIDs.has(x.itemID));
			_unfiledReadableDocs = _unfiledReadableDocs.filter(x => !removedAttIDs.has(x.itemID));

			scheduleLibraryRefresh(80);
			scheduleRender(0);
		}
		catch (err) {
			Zotero.logError(err);
		}
	}

	function setupContextMenu() {
		_panelBodyEl.addEventListener('contextmenu', (e) => {
			let row = e.target.closest('.zws-doc-row');
			let card = e.target.closest('.zws-doc-card');
			if (!row && !card) return;

			let rawItemId = row?.dataset.itemId || card?.dataset.itemId || '';
			let itemId = parseInt(rawItemId, 10);
			if (Number.isNaN(itemId)) return;

			let att = Zotero.Items.get(itemId);
			if (!att || att.deleted) return;

			e.preventDefault();
			e.stopPropagation();

			let parent = att.parentItem && !att.parentItem.deleted ? att.parentItem : null;
			let owner = parent || att;
			let editable = Zotero.Libraries.get(owner.libraryID)?.editable !== false;

			let openEntries = getReaderTabEntries();
			let openEntry = openEntries.find(x => x.itemID === itemId) || null;

			let rawColId = row?.dataset.colId || card?.dataset.colId || '';
			let colId = rawColId ? parseInt(rawColId, 10) : NaN;
			let col = !Number.isNaN(colId) ? Zotero.Collections.get(colId) : null;
			let inThisCol = !!(col && !col.deleted && owner.inCollection?.(col.id));

			let popupHost = document.getElementById('mainPopupSet')
				|| document.querySelector('popupset')
				|| document.documentElement;
			let popup = document.createXULElement('menupopup');
			popupHost.appendChild(popup);

			if (card) card.classList.add('is-context-open');
			popup.addEventListener('popuphidden', (ev) => {
				if (ev.target === popup) {
					if (card) card.classList.remove('is-context-open');
					popup.remove();
				}
			});

			const addMenuItem = (label, onCommand, { disabled = false } = {}) => {
				let mi = document.createXULElement('menuitem');
				mi.setAttribute('label', label);
				if (disabled) mi.setAttribute('disabled', 'true');
				mi.addEventListener('command', onCommand);
				popup.appendChild(mi);
				return mi;
			};

			// 1. Open / Switch to doc
			addMenuItem(openEntry?.tabID ? '切换到该文档' : '打开阅读', async () => {
				if (openEntry?.tabID && window.Zotero_Tabs) {
					Zotero_Tabs.select(openEntry.tabID);
					return;
				}
				touchReadingEntry(itemId, null);
				try {
					let reader = await Zotero.Reader.open(itemId);
					if (reader?.tabID) Zotero_Tabs.select(reader.tabID);
				}
				catch (err) {
					Zotero.logError(err);
				}
			});

			// 2. Show in Library
			addMenuItem('在书库中显示', () => {
				try {
					ZoteroPane.selectItem(owner.id);
				}
				catch (err) {
					Zotero.logError(err);
				}
			});

			// 3. Reveal file in Finder
			let filePath = null;
			try { filePath = att.getFilePath?.() || null; } catch (_) {}
			if (filePath) {
				addMenuItem('在访达中显示文件', () => {
					try {
						ZoteroPane.showAttachmentInFilesystem(att.id);
					}
					catch (err) {
						Zotero.logError(err);
					}
				});
			}

			// 4. Close / remove from reading queue
			if (openEntry) {
				addMenuItem('从正在阅读移除', () => {
					if (openEntry.itemID) removeFromReadingQueue(openEntry.itemID);
					if (openEntry.pinned && openEntry.tabID && window.Zotero_Tabs?.setPinned) {
						try { Zotero_Tabs.setPinned(openEntry.tabID, false); } catch (_) {}
					}
					if (openEntry.tabID && window.Zotero_Tabs?.close) {
						Zotero_Tabs.close(openEntry.tabID);
					}
					scheduleRender(0);
				});
			}

			// 5. Remove from Recently Added list
			if (_activePanel === 'added') {
				addMenuItem('从最近添加移除', () => {
					dismissAddedDoc(itemId);
					scheduleRender(0);
				});
			}

			popup.appendChild(document.createXULElement('menuseparator'));

			// 6. Remove from current collection (when browsing a collection in 同级目录)
			if (_activePanel === 'siblings' && inThisCol) {
				addMenuItem(`从「${col.name}」移除`, () => {
					void removeDocumentFromCollection(itemId, col.id);
				}, { disabled: !editable });
			}

			// 7. Delete (move to Trash)
			addMenuItem('删除文章（移至回收站）', () => {
				void deleteDocumentItem(itemId);
			}, { disabled: !editable });

			popup.openPopupAtScreen(e.screenX, e.screenY, true);
		});
	}

	function mountDOM() {
		_sidebarEl = document.getElementById('zotero-workspace-sidebar');
		_resizerEl = document.getElementById('zotero-workspace-resizer');
		_expandBtnEl = document.getElementById('zotero-workspace-expand-btn');
		if (!_sidebarEl || !_resizerEl || !_expandBtnEl) return false;
		if (_sidebarEl.dataset.mounted === 'true') return true;

		function getThemePref() {
			try {
				return Services.prefs.getIntPref('browser.theme.toolbar-theme', 2);
			}
			catch (_) {
				return 2;
			}
		}

		let themeBtn = h('button', {
			type: 'button',
			className: 'zws-top-btn',
			dataset: { action: 'toggle-theme' },
		});

		function syncThemeBtn() {
			let mode = getThemePref();
			if (mode === 0) {
				themeBtn.title = '外观：深色模式（点击切为浅色）';
				themeBtn.replaceChildren(createSvgIcon('themeDark'));
			}
			else if (mode === 1) {
				themeBtn.title = '外观：浅色模式（点击切为跟随系统）';
				themeBtn.replaceChildren(createSvgIcon('themeLight'));
			}
			else {
				themeBtn.title = '外观：跟随系统（点击切为深色）';
				themeBtn.replaceChildren(createSvgIcon('themeAuto'));
			}
		}
		syncThemeBtn();

		try {
			Services.prefs.addObserver('browser.theme.toolbar-theme', {
				observe() {
					syncThemeBtn();
				},
			});
		}
		catch (_) {}

		let topbar = h('div', { className: 'zws-topbar' },
			h('div', { className: 'zws-topbar-spacer' }),
			themeBtn,
			h('button', {
				type: 'button',
				className: 'zws-top-btn',
				title: '收起工作区侧边栏 (⌘\\)',
				dataset: { action: 'collapse' },
			}, createSvgIcon('sidebar'))
		);

		_navEl = h('div', { className: 'zws-nav' });
		_panelBodyEl = h('div', { className: 'zws-scroll' });

		let footer = h('div', { className: 'zws-footer' },
			h('button', {
				type: 'button',
				className: 'zws-footer-btn',
				title: '立即同步 Zotero 云端',
				dataset: { action: 'sync' },
			}, createSvgIcon('sync'), h('span', null, '同步')),
			h('span', { className: 'zws-footer-hint' }, '⌘B 侧栏')
		);

		_sidebarEl.replaceChildren(topbar, _navEl, _panelBodyEl, footer);
		_expandBtnEl.replaceChildren(createSvgIcon('sidebar'));

		_expandBtnEl.addEventListener('click', () => toggleSidebar());

		_sidebarEl.addEventListener('click', async (e) => {
			let actionEl = e.target.closest('[data-action]');
			if (!actionEl) return;
			let action = actionEl.dataset.action;

			if (action === 'toggle-theme') {
				let cur = getThemePref();
				// Cycle: Auto (2) -> Dark (0) -> Light (1) -> Auto (2)
				let next = cur === 2 ? 0 : (cur === 0 ? 1 : 2);
				try {
					Services.prefs.setIntPref('browser.theme.toolbar-theme', next);
				}
				catch (_) {}
				syncThemeBtn();
				return;
			}
			if (action === 'collapse') {
				toggleSidebar();
				return;
			}
			if (action === 'library') {
				selectLibrary();
				return;
			}
			if (action === 'graph') {
				window.ZoteroMindGraphView?.open?.();
				return;
			}
			if (action === 'plan') {
				window.ZoteroMindPlanView?.open?.();
				return;
			}
			if (action === 'search') {
				window.ZoteroGlobalSearch?.open?.();
				return;
			}
			if (action === 'sync') {
				try { ZoteroPane.sync(); } catch (_) {}
				return;
			}
			if (action === 'panel') {
				setActivePanel(actionEl.dataset.panel);
				return;
			}
			if (action === 'sibling-col') {
				let colId = parseInt(actionEl.dataset.colId, 10);
				if (!Number.isNaN(colId)) {
					_selectedSiblingColID = colId;
					_browseColID = null;
					if (_panelBodyEl) _panelBodyEl.scrollTop = 0;
					scheduleRender(0);
				}
				return;
			}
			if (action === 'browse-col') {
				let colId = parseInt(actionEl.dataset.colId, 10);
				if (!Number.isNaN(colId)) {
					_browseColID = colId;
					let col = Zotero.Collections.get(colId);
					if (col?.libraryID) _browseLibraryID = col.libraryID;
					if (_panelBodyEl) _panelBodyEl.scrollTop = 0;
					scheduleRender(0);
				}
				return;
			}
			if (action === 'browse-root') {
				let libId = parseInt(actionEl.dataset.libraryId, 10);
				_browseLibraryID = !Number.isNaN(libId) ? libId : Zotero.Libraries.userLibraryID;
				_browseColID = '__root__';
				if (_panelBodyEl) _panelBodyEl.scrollTop = 0;
				scheduleRender(0);
				return;
			}
			if (action === 'browse-reset') {
				_browseColID = null;
				if (_panelBodyEl) _panelBodyEl.scrollTop = 0;
				scheduleRender(0);
				return;
			}
			if (action === 'open-sibling') {
				let tabId = actionEl.dataset.tabId;
				if (tabId && window.Zotero_Tabs) {
					Zotero_Tabs.select(tabId);
					return;
				}
				let itemId = parseInt(actionEl.dataset.itemId, 10);
				if (!Number.isNaN(itemId)) {
					try {
						let reader = await Zotero.Reader.open(itemId);
						if (reader?.tabID) Zotero_Tabs.select(reader.tabID);
					}
					catch (err) {
						Zotero.logError(err);
					}
				}
				return;
			}
			if (action === 'pin') {
				e.stopPropagation();
				let itemId = parseInt(actionEl.dataset.itemId, 10);
				let nextPinned = actionEl.dataset.pinned !== '1';
				if (!Number.isNaN(itemId)) {
					let rec = _readingQueue.get(itemId);
					if (rec) {
						rec.pinned = nextPinned;
						saveReadingQueue();
					}
				}
				scheduleRender(0);
				return;
			}
			if (action === 'close') {
				e.stopPropagation();
				let tabId = actionEl.dataset.tabId;
				let itemId = parseInt(actionEl.dataset.itemId, 10);
				let entry = tabId ? getReaderTabEntries().find(x => x.tabID === tabId) : null;
				let resolvedItemId = !Number.isNaN(itemId) ? itemId : entry?.itemID;
				if (resolvedItemId) {
					removeFromReadingQueue(resolvedItemId);
				}
				if (tabId && window.Zotero_Tabs) {
					if (entry?.pinned && Zotero_Tabs.setPinned) {
						try { Zotero_Tabs.setPinned(tabId, false); } catch (_) {}
					}
					Zotero_Tabs.close(tabId);
				}
				scheduleRender(0);
				return;
			}
			if (action === 'remove-added') {
				e.stopPropagation();
				let itemId = parseInt(actionEl.dataset.itemId, 10);
				if (!Number.isNaN(itemId)) {
					dismissAddedDoc(itemId);
					scheduleRender(0);
				}
				return;
			}
			if (action === 'select') {
				let tabId = actionEl.dataset.tabId;
				let itemId = parseInt(actionEl.dataset.itemId, 10);
				if (tabId && window.Zotero_Tabs) {
					Zotero_Tabs.select(tabId);
					return;
				}
				if (!Number.isNaN(itemId)) {
					touchReadingEntry(itemId, null);
					try {
						let reader = await Zotero.Reader.open(itemId);
						if (reader?.tabID && window.Zotero_Tabs) Zotero_Tabs.select(reader.tabID);
					}
					catch (err) {
						Zotero.logError(err);
					}
					scheduleRender(0);
				}
				return;
			}
			if (action === 'outline-jump') {
				e.stopPropagation();
				let outlineBox = actionEl.closest('.zws-outline-full');
				let pathKey = actionEl.dataset.pathKey;
				let location = outlineBox?._outlineRowMap?.get(pathKey);
				let reader = outlineBox?._reader;
				if (reader && location) {
					try {
						reader.navigate(location);
					}
					catch (err) {
						Zotero.logError(err);
					}
				}
				return;
			}
			if (action === 'reopen') {
				let tabId = actionEl.dataset.tabId;
				if (tabId && window.Zotero_Tabs) {
					Zotero_Tabs.select(tabId);
					return;
				}
				let itemId = parseInt(actionEl.dataset.itemId, 10);
				if (!Number.isNaN(itemId)) {
					try {
						let reader = await Zotero.Reader.open(itemId);
						if (reader?.tabID) Zotero_Tabs.select(reader.tabID);
					}
					catch (err) {
						Zotero.logError(err);
					}
				}
			}
		});

		setupResizer();
		setupDragReorder();
		setupContextMenu();
		_sidebarEl.dataset.mounted = 'true';
		return true;
	}

	function onAutoCloseTab(callback) {
		if (typeof callback !== 'function') {
			throw new Error('onAutoCloseTab requires a callback function.');
		}
		_autoCloseCallbacks.add(callback);
		return () => _autoCloseCallbacks.delete(callback);
	}

	function offAutoCloseTab(callback) {
		_autoCloseCallbacks.delete(callback);
	}

	function getTabAutoCloseConfig() {
		return { ..._tabAutoCloseConfig };
	}

	function setTabAutoCloseConfig(patch = {}) {
		if (!patch || typeof patch !== 'object') return getTabAutoCloseConfig();
		_tabAutoCloseConfig.version = TAB_AUTOCLOSE_CONFIG_VERSION;
		if (patch.enabled !== undefined) _tabAutoCloseConfig.enabled = Boolean(patch.enabled);
		if (patch.activeIdleMs !== undefined && Number.isFinite(Number(patch.activeIdleMs)) && Number(patch.activeIdleMs) >= 60000) {
			_tabAutoCloseConfig.activeIdleMs = Math.round(Number(patch.activeIdleMs));
		}
		if (patch.closeOtherTabsOnSwitch !== undefined) {
			_tabAutoCloseConfig.closeOtherTabsOnSwitch = Boolean(patch.closeOtherTabsOnSwitch);
		}
		if (typeof patch.onAutoClose === 'function') {
			_autoCloseCallbacks.add(patch.onAutoClose);
		}
		try {
			window.localStorage?.setItem(LS_TAB_AUTOCLOSE_CONFIG, JSON.stringify(_tabAutoCloseConfig));
		}
		catch (_) {}
		schedulePersistReadingFile(150);
		return getTabAutoCloseConfig();
	}

	function markActiveReaderTabActivity(nowMs = Date.now()) {
		let selID = window.Zotero_Tabs?.selectedID;
		if (!selID || selID === 'zotero-pane') return;
		_tabActivityMap.set(selID, nowMs);
	}

	function scheduleBackgroundTabPrune(delayMs = BACKGROUND_PRUNE_DELAY_MS) {
		if (!_tabAutoCloseConfig.enabled || !_tabAutoCloseConfig.closeOtherTabsOnSwitch) return;
		if (_bgPruneTimer) clearTimeout(_bgPruneTimer);
		_bgPruneTimer = setTimeout(() => {
			_bgPruneTimer = null;
			void sweepIdleReaderTabs({ backgroundOnly: true, reason: 'background-prune' });
		}, delayMs);
	}

	async function sweepIdleReaderTabs({ force = false, backgroundOnly = false, reason = 'idle-timeout-6h' } = {}) {
		if (_isSweepingTabs) return [];
		if (!force && !_tabAutoCloseConfig.enabled) return [];
		if (!window.Zotero_Tabs || !Array.isArray(Zotero_Tabs._tabs)) return [];

		_isSweepingTabs = true;
		let closedList = [];
		try {
			let nowMs = Date.now();
			let selectedID = Zotero_Tabs.selectedID || 'zotero-pane';
			let readerTabs = Zotero_Tabs._tabs.filter(t => t && t.type !== 'library' && t.type !== 'library-unloaded' && t.id !== 'zotero-pane');

			for (let t of readerTabs) {
				if (!_tabActivityMap.has(t.id)) {
					_tabActivityMap.set(t.id, nowMs);
				}
			}
			let openIdSet = new Set(readerTabs.map(t => t.id));
			for (let tid of [..._tabActivityMap.keys()]) {
				if (!openIdSet.has(tid)) _tabActivityMap.delete(tid);
			}

			let toClose = [];
			for (let tab of readerTabs) {
				let isActive = tab.id === selectedID;
				let lastAct = _tabActivityMap.get(tab.id) || nowMs;
				let idleMs = Math.max(0, nowMs - lastAct);

				if (!isActive) {
					if (force || _tabAutoCloseConfig.closeOtherTabsOnSwitch || idleMs >= _tabAutoCloseConfig.activeIdleMs) {
						toClose.push({
							tab,
							isActive: false,
							idleMs,
							reason: backgroundOnly ? 'background-prune' : (idleMs >= _tabAutoCloseConfig.activeIdleMs ? 'idle-timeout-6h' : 'background-prune'),
						});
					}
				}
				else if (!backgroundOnly) {
					if (force || idleMs >= _tabAutoCloseConfig.activeIdleMs) {
						toClose.push({ tab, isActive: true, idleMs, reason: force ? reason : 'idle-timeout-6h' });
					}
				}
			}

			if (!toClose.length) return [];

			let closedAt = new Date(nowMs).toISOString();
			let recordsToNotify = [];
			for (let target of toClose) {
				let tab = target.tab;
				let reader = Zotero.Reader?.getByTabID?.(tab.id) || null;
				let itemID = reader?.itemID || tab.data?.itemID || null;
				let att = itemID ? Zotero.Items.get(itemID) : null;
				let parent = att?.parentItem && !att.parentItem.deleted ? att.parentItem : null;
				let existingRec = itemID ? _readingQueue.get(itemID) : null;
				let title = parent?.getField?.('title') || att?.getField?.('title') || reader?._title || tab.title || existingRec?.title || '(未命名文档)';
				let format = existingRec?.format || 'PDF';
				let rType = reader?.type || att?.attachmentReaderType || '';
				if (rType === 'epub' || att?.attachmentContentType === 'application/epub+zip') format = 'EPUB';
				else if (rType === 'snapshot') format = 'WEB';

				let currentPage = null;
				try { currentPage = reader?.getCurrentPage?.() || null; } catch (_) {}
				let state = reader?._internalReader?._state || null;
				let stats = state ? (state.primary ? state.primaryViewStats : state.secondaryViewStats) : null;
				let pagesCount = typeof stats?.pagesCount === 'number' ? stats.pagesCount : (existingRec?.pagesCount ?? null);
				let lastPage = currentPage || existingRec?.lastPage || null;

				if (itemID) {
					let seq = existingRec?.lastAccessed || nextReadingMruSeq();
					_readingQueue.set(itemID, {
						itemID,
						itemKey: att?.key || existingRec?.itemKey || '',
						parentKey: parent?.key || existingRec?.parentKey || '',
						title,
						format,
						lastPage,
						pagesCount,
						pinned: !!tab.pinned || !!existingRec?.pinned,
						addedAt: existingRec?.addedAt || seq,
						lastAccessed: seq,
						lastClosedAt: closedAt,
					});
				}
				recordsToNotify.push({
					tabID: tab.id,
					itemID,
					itemKey: att?.key || '',
					parentKey: parent?.key || '',
					title,
					format,
					lastPage,
					pagesCount,
					wasActive: target.isActive,
					idleMs: target.idleMs,
					reason: target.reason,
					closedAt,
				});
			}

			saveReadingQueue();
			await persistReadingFileNow();

			if (toClose.some(t => t.isActive)) {
				try { Zotero_Tabs.select('zotero-pane'); } catch (_) {}
			}

			for (let info of recordsToNotify) {
				try {
					Zotero_Tabs.close(info.tabID, { skipHistory: true, skipFocus: true, skipWindowClose: true });
					_tabActivityMap.delete(info.tabID);
					closedList.push(info);
				}
				catch (err) {
					Zotero.logError(err);
				}
			}

			for (let info of closedList) {
				for (let cb of [..._autoCloseCallbacks]) {
					try {
						await cb(info);
					}
					catch (cbErr) {
						Zotero.logError(cbErr);
					}
				}
				try {
					window.dispatchEvent(new CustomEvent('zotero-mind-tab-autoclosed', { detail: info }));
				}
				catch (_) {}
			}

			if (closedList.length) {
				scheduleRender(60);
			}
		}
		finally {
			_isSweepingTabs = false;
		}
		return closedList;
	}

	function init() {
		if (_initialized) return;
		_initialized = true;
		loadPrefs();

		const boot = () => {
			if (!mountDOM()) return;
			syncWidthForDisplay({ force: true });
			applySidebarState();
			window.requestAnimationFrame(() => syncWidthForDisplay({ force: true }));
			setTimeout(() => syncWidthForDisplay({ force: true }), 180);
			scheduleRender(0);
			scheduleRender(250);
			Zotero.initializationPromise?.then(() => scheduleRender(0)).catch(() => {});
			void loadLibraryDocs();
			void hydrateReadingFromFile();

			const scheduleDisplayWidthSync = () => {
				if (_displaySyncTimer) clearTimeout(_displaySyncTimer);
				_displaySyncTimer = setTimeout(() => {
					_displaySyncTimer = null;
					syncWidthForDisplay();
				}, 120);
			};
			window.addEventListener('resize', scheduleDisplayWidthSync);
			window.addEventListener('focus', () => syncWidthForDisplay());

			window.addEventListener('zotero-tabs-updated', () => {
				markActiveReaderTabActivity();
				scheduleRender(60);
				scheduleBackgroundTabPrune();
			});
			window.addEventListener('zotero-workspace-reader-update', () => {
				markActiveReaderTabActivity();
				scheduleRender(80);
			});
			window.addEventListener('zotero-mind-plan-updated', () => {
				void refreshWaitingQueueData(true);
				scheduleRender(120);
			});
			window.addEventListener('zotero-mind-card-changed', () => {
				void refreshWaitingQueueData(true);
				scheduleRender(120);
			});
			if (window.ZoteroMindHerdr?.subscribe) {
				window.ZoteroMindHerdr.subscribe(() => {
					void refreshWaitingQueueData(true);
				});
			}
			setTimeout(() => void refreshWaitingQueueData(true), 900);

			let lastActBump = 0;
			const bumpActivity = () => {
				let now = Date.now();
				if (now - lastActBump < 15000) return;
				lastActBump = now;
				markActiveReaderTabActivity(now);
			};
			window.addEventListener('pointerdown', bumpActivity, true);
			window.addEventListener('wheel', bumpActivity, { capture: true, passive: true });
			window.addEventListener('keydown', bumpActivity, true);
			window.addEventListener('focus', () => {
				void sweepIdleReaderTabs({ backgroundOnly: false, reason: 'idle-timeout-6h' });
			});
			document.addEventListener('visibilitychange', () => {
				if (document.visibilityState === 'visible') {
					void sweepIdleReaderTabs({ backgroundOnly: false, reason: 'idle-timeout-6h' });
				}
			});

			if (_tabSweepTimer) clearInterval(_tabSweepTimer);
			_tabSweepTimer = setInterval(() => {
				void sweepIdleReaderTabs({ backgroundOnly: false, reason: 'idle-timeout-6h' });
			}, TAB_SWEEP_INTERVAL_MS);
			setTimeout(() => {
				void sweepIdleReaderTabs({ backgroundOnly: true, reason: 'background-prune' });
			}, 4000);

			// Live-refresh "最近添加" and sibling collections whenever items are added/moved/deleted
			try {
				if (Zotero.Notifier?.registerObserver && !_notifierID) {
					_notifierID = Zotero.Notifier.registerObserver({
						notify(event, type, ids) {
							if (type === 'item' && (event === 'add' || event === 'delete' || event === 'trash')) {
								// Ignore noisy annotation/note edits unless a real doc/attachment changed
								let hasDocChange = event !== 'add' || (Array.isArray(ids) && ids.some(id => {
									let it = Zotero.Items.get(id);
									return !it || (!it.isAnnotation() && !it.isNote());
								}));
								if (hasDocChange) scheduleLibraryRefresh(450);
							}
							else if (type === 'collection-item' || type === 'collection') {
								scheduleLibraryRefresh(350);
							}
						},
					}, ['item', 'collection-item', 'collection'], 'workspace-sidebar');
					window.addEventListener('unload', () => {
						if (_notifierID) {
							try { Zotero.Notifier.unregisterObserver(_notifierID); } catch (_) {}
							_notifierID = null;
						}
						if (_shortcutsObserverID) {
							try { Zotero.Prefs.unregisterObserver(_shortcutsObserverID); } catch (_) {}
							_shortcutsObserverID = null;
						}
						if (_tabSweepTimer) {
							clearInterval(_tabSweepTimer);
							_tabSweepTimer = null;
						}
						if (_bgPruneTimer) {
							clearTimeout(_bgPruneTimer);
							_bgPruneTimer = null;
						}
						if (_displaySyncTimer) {
							clearTimeout(_displaySyncTimer);
							_displaySyncTimer = null;
						}
					}, { once: true });
				}
				if (Zotero.Prefs?.registerObserver && !_shortcutsObserverID) {
					_shortcutsObserverID = Zotero.Prefs.registerObserver('mind.shortcuts', () => scheduleRender(0));
				}
			}
			catch (_) {}

			// Global customizable shortcuts driven by ZoteroMindShortcuts (Settings → 快捷键)
			window.addEventListener('keydown', (e) => {
				if (window.ZoteroGlobalSearch?.isOpen) return;
				if (window.ZoteroMindGraphView?.isOpen && e.code !== 'KeyG') return;
				if (e.isComposing) return;

				let ms = window.ZoteroMindShortcuts;
				let bindings = ms?.getBindings?.() || {
					toggleSidebar: 'Meta+KeyB',
					toggleAnnotations: 'Meta+KeyI',
					toggleOutline: 'Meta+KeyU',
					openGraph: 'Meta+KeyG',
					openPlan: 'Meta+KeyP',
					globalSearch: 'Meta+KeyK',
					selectLibrary: 'Meta+Digit0',
					prevPanel: 'Meta+ArrowUp',
					nextPanel: 'Meta+ArrowDown',
					prevTab: 'Alt+ArrowLeft',
					nextTab: 'Alt+ArrowRight',
					prevDoc: 'Alt+ArrowUp',
					nextDoc: 'Alt+ArrowDown',
					closeActive: 'Meta+KeyW',
					toolArea: 'KeyK',
					toolHighlight: 'KeyA',
					toolUnderline: 'KeyL',
					toolPointer: 'KeyS',
				};
				let matches = (combo) => ms ? ms.matchesCombo(e, combo) : false;

				let target = e.target;
				let tag = target?.localName?.toLowerCase?.() || '';
				let inEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
				let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;

				if (window.ZoteroMindPlanView?.isOpen) {
					if (!inEditable && matches(bindings.openPlan)) {
						e.preventDefault();
						e.stopPropagation();
						window.ZoteroMindPlanView.toggle();
					}
					return;
				}

				// Legacy fallback: Cmd+\ always toggles left sidebar
				if (mod && !e.altKey && !e.shiftKey && (e.code === 'Backslash' || e.key === '\\')) {
					e.preventDefault();
					e.stopPropagation();
					toggleSidebar();
					return;
				}

				if (!inEditable && matches(bindings.toggleSidebar)) {
					e.preventDefault();
					e.stopPropagation();
					toggleSidebar();
					return;
				}
				if (!inEditable && matches(bindings.toggleAnnotations)) {
					let activeEntry = getReaderTabEntries().find(x => x.active);
					let internalReader = activeEntry?.reader?._internalReader;
					if (internalReader?.toggleAnnotationsSidebar) {
						e.preventDefault();
						e.stopPropagation();
						internalReader.toggleAnnotationsSidebar();
					}
					return;
				}
				if (!inEditable && matches(bindings.toggleOutline)) {
					let activeEntry = getReaderTabEntries().find(x => x.active);
					let internalReader = activeEntry?.reader?._internalReader;
					if (internalReader?.toggleOutlineSidebar) {
						e.preventDefault();
						e.stopPropagation();
						internalReader.toggleOutlineSidebar();
					}
					return;
				}
				if (!inEditable && matches(bindings.prevPanel)) {
					e.preventDefault();
					e.stopPropagation();
					stepSidebarPanel(-1);
					return;
				}
				if (!inEditable && matches(bindings.nextPanel)) {
					e.preventDefault();
					e.stopPropagation();
					stepSidebarPanel(1);
					return;
				}
				if (!inEditable && matches(bindings.prevTab)) {
					e.preventDefault();
					e.stopPropagation();
					stepHorizontalTab(-1);
					return;
				}
				if (!inEditable && matches(bindings.nextTab)) {
					e.preventDefault();
					e.stopPropagation();
					stepHorizontalTab(1);
					return;
				}
				if (!inEditable && matches(bindings.prevDoc)) {
					e.preventDefault();
					e.stopPropagation();
					void stepActiveListDocument(-1);
					return;
				}
				if (!inEditable && matches(bindings.nextDoc)) {
					e.preventDefault();
					e.stopPropagation();
					void stepActiveListDocument(1);
					return;
				}
				if (matches(bindings.closeActive)) {
					if (closeActiveDocument()) {
						e.preventDefault();
						e.stopPropagation();
					}
					return;
				}
				if (!inEditable && matches(bindings.selectLibrary)) {
					e.preventDefault();
					e.stopPropagation();
					selectLibrary();
					return;
				}
				if (!inEditable && matches(bindings.openGraph)) {
					e.preventDefault();
					e.stopPropagation();
					window.ZoteroMindGraphView?.toggle?.();
					return;
				}
				if (!inEditable && matches(bindings.openPlan)) {
					e.preventDefault();
					e.stopPropagation();
					window.ZoteroMindPlanView?.toggle?.();
					return;
				}
				if (!inEditable && matches(bindings.globalSearch)) {
					e.preventDefault();
					e.stopPropagation();
					window.ZoteroGlobalSearch?.toggle?.();
					return;
				}

				// Customizable annotation tool shortcuts (when reading a document)
				if (!inEditable && !e.repeat) {
					let toolParams = null;
					if (matches(bindings.toolArea)) toolParams = { type: 'image' };
					else if (matches(bindings.toolHighlight)) toolParams = { type: 'highlight', color: '#ffd400' };
					else if (matches(bindings.toolUnderline)) toolParams = { type: 'underline' };
					else if (matches(bindings.toolPointer)) toolParams = { type: 'pointer' };
					if (toolParams) {
						let activeEntry = getReaderTabEntries().find(x => x.active);
						let readerInst = activeEntry?.reader;
						let internalReader = readerInst?._internalReader;
						if (internalReader && readerInst._iframeWindow && !internalReader._state?.readOnly && !internalReader._state?.contextMenu) {
							if (toolParams.type === 'image' && readerInst.type !== 'pdf') return;
							e.preventDefault();
							e.stopPropagation();
							try {
								internalReader.setTool(Components.utils.cloneInto(toolParams, readerInst._iframeWindow));
							}
							catch (_) {}
							return;
						}
					}
				}

				// Keep Cmd+1..9 quick jump for "正在阅读"
				if (mod && !e.altKey && !e.shiftKey) {
					let m = e.code?.match(/^Digit([1-9])$/);
					if (m) {
						let idx = parseInt(m[1], 10);
						let entries = getReaderTabEntries();
						if (idx <= entries.length) {
							e.preventDefault();
							e.stopPropagation();
							selectReadingIndex(idx);
						}
					}
				}
			}, true);

			// Gentle background refresh to catch async PDF outline load
			_pollTimer = setInterval(() => {
				if (!_collapsed && !_isResizing && document.visibilityState !== 'hidden') {
					let entries = getReaderTabEntries();
					let active = entries.find(e => e.active);
					if (active && active.outline?.length) {
						let curHasOutline = !!_panelBodyEl?.querySelector('.zws-outline-full');
						if (_activePanel === 'outline' && !curHasOutline) {
							scheduleRender(0);
						}
					}
				}
			}, 1500);
		};

		if (document.readyState === 'loading') {
			window.addEventListener('DOMContentLoaded', boot, { once: true });
		}
		else {
			boot();
		}
	}

	init();

	return {
		toggleSidebar,
		refresh: () => scheduleRender(0),
		selectLibrary,
		selectReadingIndex,
		stepSidebarPanel,
		stepHorizontalTab,
		stepActiveListDocument,
		flushTabReadingProgress,
		closeActiveDocument,
		closeAndRemoveFromReading,
		getWaitingFilter: () => _waitingFilter,
		getReadingFilePath,
		onAutoCloseTab,
		offAutoCloseTab,
		getTabAutoCloseConfig,
		setTabAutoCloseConfig,
		sweepIdleReaderTabs,
	};
})();
