/* global Zotero, ZoteroPane, Zotero_Tabs, ZoteroGlobalSearch, Components, Services */
'use strict';

/**
 * ZoteroWorkspaceSidebar — Arc-style Vertical Reading Workspace for Mind
 *
 * Replaces the cramped horizontal browser tab bar with a calm, modern left sidebar:
 *   - Library quick switch (⌘0) + Global Search (⌘K) + Collapse toggle (⌘\)
 *   - "正在阅读" (Active Reading Queue): full 2-line titles, page progress, annotation counts,
 *     pinning, drag-to-reorder, and live accordion-embedded Table of Contents (Outline)
 *     for the currently active document!
 *   - "最近阅读" (Recently Read): 1-click reopen of recently closed/read documents
 *
 * Pure DOM (createElementNS) rendering — zero innerHTML.
 */
var ZoteroWorkspaceSidebar = window.ZoteroWorkspaceSidebar = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	const LS_WIDTH = 'zotero.workspace.sidebarWidth';
	const LS_COLLAPSED = 'zotero.workspace.sidebarCollapsed';
	const LS_RECENT = 'zotero.workspace.recentDocs';
	const LS_RECENT_DISMISSED = 'zotero.workspace.recentDismissed';
	const LS_ADDED_DISMISSED = 'zotero.workspace.addedDismissed';
	const LS_ACTIVE_PANEL = 'zotero.workspace.activePanel';

	const DEFAULT_WIDTH = 248;
	const MIN_WIDTH = 196;
	const MAX_WIDTH = 380;

	const SVG_SPECS = {
		search: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.8',
			shapes: [
				['circle', { cx: '9', cy: '9', r: '6' }],
				['path', { d: 'M13.5 13.5L17.2 17.2' }],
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
	};

	let _initialized = false;
	let _sidebarEl = null;
	let _resizerEl = null;
	let _expandBtnEl = null;
	let _navEl = null;
	let _panelBodyEl = null;

	let _collapsed = false;
	let _width = DEFAULT_WIDTH;
	let _activePanel = 'reading'; // 'reading' | 'siblings' | 'outline' | 'added' | 'recent'
	let _selectedSiblingColID = null;
	let _browseColID = null; // null (auto-follow) | '__root__' (library root) | collection.id
	let _browseLibraryID = null;
	let _lastActiveDocItemID = null;
	let _recentDocs = [];
	let _dismissedRecentIDs = new Set();
	let _dismissedAddedIDs = new Set();
	let _lastRecordedActiveItemID = null;
	let _fallbackRecentDocs = [];
	let _recentlyAddedDocs = [];
	let _unfiledReadableDocs = [];
	let _libraryRefreshTimer = null;
	let _notifierID = null;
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

	// ---- Persistence ----

	function loadPrefs() {
		try {
			let w = parseInt(window.localStorage?.getItem(LS_WIDTH), 10);
			if (w >= MIN_WIDTH && w <= MAX_WIDTH) _width = w;
			_collapsed = window.localStorage?.getItem(LS_COLLAPSED) === 'true';
			let savedPanel = window.localStorage?.getItem(LS_ACTIVE_PANEL);
			if (savedPanel === 'reading' || savedPanel === 'siblings' || savedPanel === 'outline' || savedPanel === 'added' || savedPanel === 'recent') {
				_activePanel = savedPanel;
			}
			let rawRecent = window.localStorage?.getItem(LS_RECENT);
			if (rawRecent) {
				let parsed = JSON.parse(rawRecent);
				if (Array.isArray(parsed)) _recentDocs = parsed.slice(0, 16);
			}
			let rawDismissed = window.localStorage?.getItem(LS_RECENT_DISMISSED);
			if (rawDismissed) {
				let parsed = JSON.parse(rawDismissed);
				if (Array.isArray(parsed)) _dismissedRecentIDs = new Set(parsed);
			}
			let rawAddedDismissed = window.localStorage?.getItem(LS_ADDED_DISMISSED);
			if (rawAddedDismissed) {
				let parsed = JSON.parse(rawAddedDismissed);
				if (Array.isArray(parsed)) _dismissedAddedIDs = new Set(parsed);
			}
		}
		catch (_) {}
	}

	function saveRecentDocs() {
		try {
			window.localStorage?.setItem(LS_RECENT, JSON.stringify(_recentDocs.slice(0, 16)));
		}
		catch (_) {}
	}

	function saveDismissedRecent() {
		try {
			window.localStorage?.setItem(LS_RECENT_DISMISSED, JSON.stringify([..._dismissedRecentIDs].slice(-120)));
		}
		catch (_) {}
	}

	function dismissRecentDoc(itemID) {
		if (!itemID) return;
		_recentDocs = _recentDocs.filter(x => x.itemID !== itemID);
		_dismissedRecentIDs.add(itemID);
		saveRecentDocs();
		saveDismissedRecent();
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

	function recordRecentDoc(entry, { allowUndismiss = true } = {}) {
		if (!entry || !entry.itemID) return;
		if (_dismissedRecentIDs.has(entry.itemID)) {
			if (!allowUndismiss) return;
			_dismissedRecentIDs.delete(entry.itemID);
			saveDismissedRecent();
		}
		_recentDocs = _recentDocs.filter(x => x.itemID !== entry.itemID);
		_recentDocs.unshift({
			itemID: entry.itemID,
			title: entry.title || '(无标题)',
			format: entry.format || 'PDF',
			lastPage: entry.lastPage || null,
			updatedAt: Date.now(),
		});
		if (_recentDocs.length > 16) _recentDocs.length = 16;
		saveRecentDocs();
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

	async function loadFallbackRecentDocs() {
		try {
			await Zotero.initializationPromise;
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
			let byModified = candidates.slice().sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''));
			let byAdded = candidates.slice().sort((a, b) => (b.dateAdded || '').localeCompare(a.dateAdded || ''));
			_fallbackRecentDocs = byModified.slice(0, 14);
			_recentlyAddedDocs = byAdded;
			_unfiledReadableDocs = unfiled;
			scheduleRender();
		}
		catch (_) {}
	}

	function scheduleLibraryRefresh(delay = 400) {
		clearTimeout(_libraryRefreshTimer);
		_libraryRefreshTimer = setTimeout(() => {
			void loadFallbackRecentDocs();
		}, delay);
	}

	// ---- Tab & Reader Introspection ----

	function getReaderTabEntries() {
		if (!window.Zotero_Tabs || !Array.isArray(Zotero_Tabs._tabs)) return [];
		let selectedID = Zotero_Tabs.selectedID;
		let entries = [];

		for (let i = 0; i < Zotero_Tabs._tabs.length; i++) {
			let tab = Zotero_Tabs._tabs[i];
			if (!tab || tab.type === 'library' || tab.type === 'library-unloaded' || tab.id === 'zotero-pane') {
				continue;
			}
			let reader = Zotero.Reader?.getByTabID?.(tab.id) || null;
			let itemID = reader?.itemID || tab.data?.itemID || null;
			let att = itemID ? Zotero.Items.get(itemID) : null;
			let parent = att?.parentItem && !att.parentItem.deleted ? att.parentItem : null;

			let title = parent?.getField('title')
				|| att?.getField('title')
				|| reader?._title
				|| tab.title
				|| '(未命名文档)';

			let format = 'PDF';
			let rType = reader?.type || att?.attachmentReaderType || '';
			if (rType === 'epub' || att?.attachmentContentType === 'application/epub+zip') format = 'EPUB';
			else if (rType === 'snapshot') format = 'WEB';

			let state = reader?._internalReader?._state || null;
			let stats = state ? (state.primary ? state.primaryViewStats : state.secondaryViewStats) : null;
			let currentPage = null;
			try { currentPage = reader?.getCurrentPage?.() || null; } catch (_) {}
			let pagesCount = typeof stats?.pagesCount === 'number' ? stats.pagesCount : null;
			let annotationCount = att ? att.getAnnotations().length : 0;

			let outline = Array.isArray(state?.outline) ? state.outline : null;
			let outlinePath = Array.isArray(stats?.outlinePath) ? stats.outlinePath : null;

			entries.push({
				tabID: tab.id,
				tabIndex: i,
				itemID,
				title,
				format,
				pinned: !!tab.pinned,
				active: tab.id === selectedID,
				currentPage,
				pagesCount,
				annotationCount,
				reader,
				outline,
				outlinePath,
			});
		}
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

	function getMergedRecentDocs(openEntries) {
		let openByItemID = new Map();
		for (let e of openEntries) {
			if (e.itemID) openByItemID.set(e.itemID, e);
		}
		let merged = [];
		let seen = new Set();

		for (let doc of _recentDocs) {
			if (!doc.itemID || seen.has(doc.itemID) || _dismissedRecentIDs.has(doc.itemID)) continue;
			let it = Zotero.Items.get(doc.itemID);
			if (!it || it.deleted) continue;
			seen.add(doc.itemID);
			let openTab = openByItemID.get(doc.itemID) || null;
			merged.push({
				itemID: doc.itemID,
				title: it.parentItem?.getField('title') || it.getField('title') || doc.title,
				format: doc.format || (it.attachmentContentType === 'application/epub+zip' ? 'EPUB' : 'PDF'),
				lastPage: openTab?.currentPage || doc.lastPage || null,
				openTab,
				isActive: openTab?.active === true,
			});
			if (merged.length >= 16) break;
		}

		if (merged.length < 10) {
			for (let doc of _fallbackRecentDocs) {
				if (!doc.itemID || seen.has(doc.itemID) || _dismissedRecentIDs.has(doc.itemID)) continue;
				seen.add(doc.itemID);
				let openTab = openByItemID.get(doc.itemID) || null;
				merged.push({
					...doc,
					openTab,
					isActive: openTab?.active === true,
				});
				if (merged.length >= 10) break;
			}
		}
		return merged;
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

	function renderNav(entries, siblingCtx, addedDocs, recentDocs) {
		let libActive = isLibraryActive();
		let activeEntry = entries.find(e => e.active) || null;
		let outlineCount = activeEntry?.outline?.length ? flattenOutline(activeEntry.outline, 200).length : 0;
		let siblingCount = siblingCtx?.docs?.length || siblingCtx?.subfolders?.length || 0;

		_navEl.replaceChildren(
			h('button', {
				type: 'button',
				className: `zws-nav-item${libActive ? ' is-library-active' : ''}`,
				title: '返回完整书库分类与列表 (⌘0)',
				dataset: { action: 'library' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('library')),
				h('span', { className: 'zws-nav-label' }, '我的书库'),
				h('kbd', { className: 'zws-kbd' }, '⌘0')
			),
			h('button', {
				type: 'button',
				className: 'zws-nav-item',
				title: '全局搜索文档、全文、标注与笔记 (⌘K)',
				dataset: { action: 'search' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('search')),
				h('span', { className: 'zws-nav-label' }, '全局搜索'),
				h('kbd', { className: 'zws-kbd' }, '⌘K')
			),
			h('div', { className: 'zws-nav-divider' }),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'reading' ? ' is-active' : ''}`,
				title: '查看并切换当前正在阅读的文档（⌘W 关闭当前文档）',
				dataset: { action: 'panel', panel: 'reading' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('reading')),
				h('span', { className: 'zws-nav-label' }, '正在阅读'),
				h('span', { className: 'zws-nav-badge' }, entries.length)
			),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'siblings' ? ' is-active' : ''}`,
				title: '查看当前文档所在书库目录下的全部同级文档',
				dataset: { action: 'panel', panel: 'siblings' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('folder')),
				h('span', { className: 'zws-nav-label' }, '同级目录'),
				siblingCount > 0 ? h('span', { className: 'zws-nav-badge' }, siblingCount) : null
			),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'outline' ? ' is-active' : ''}`,
				title: '查看当前阅读文档的目录大纲',
				dataset: { action: 'panel', panel: 'outline' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('outline')),
				h('span', { className: 'zws-nav-label' }, '目录'),
				outlineCount > 0 ? h('span', { className: 'zws-nav-badge' }, outlineCount) : null
			),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'added' ? ' is-active' : ''}`,
				title: '查看最近添加到书库的文档',
				dataset: { action: 'panel', panel: 'added' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('added')),
				h('span', { className: 'zws-nav-label' }, '最近添加'),
				addedDocs.length > 0 ? h('span', { className: 'zws-nav-badge' }, addedDocs.length) : null
			),
			h('button', {
				type: 'button',
				className: `zws-nav-item${_activePanel === 'recent' ? ' is-active' : ''}`,
				title: '查看并重新打开最近阅读过的文档',
				dataset: { action: 'panel', panel: 'recent' },
			},
				h('span', { className: 'zws-nav-icon' }, createSvgIcon('clock')),
				h('span', { className: 'zws-nav-label' }, '最近阅读'),
				recentDocs.length > 0 ? h('span', { className: 'zws-nav-badge' }, recentDocs.length) : null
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
					dataset: { action: 'pin', tabId: entry.tabID, pinned: entry.pinned ? '1' : '0' },
				}, createSvgIcon('pin')),
				h('button', {
					type: 'button',
					className: 'zws-micro-btn is-close',
					title: '从正在阅读清除 (⌘W)',
					dataset: { action: 'close', tabId: entry.tabID },
				}, createSvgIcon('close'))
			);

			let card = h('div', {
				className: `zws-doc-card${entry.active ? ' is-active' : ''}${entry.pinned ? ' is-pinned' : ''}`,
				draggable: 'true',
				dataset: {
					tabId: entry.tabID,
					tabIndex: entry.tabIndex,
					itemId: entry.itemID || '',
				},
			},
				h('div', { className: 'zws-doc-row', title: getDocFullPath(entry.itemID, entry.title), dataset: { action: 'select', tabId: entry.tabID } },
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
							dataset: { action: 'select', tabId: fallbackDoc.tabID },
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

	function renderRecentPanel(recentDocs) {
		if (!recentDocs.length) {
			_panelBodyEl.replaceChildren(
				h('div', { className: 'zws-empty-state' },
					h('div', { className: 'zws-empty-title' }, '暂无最近阅读记录'),
					h('div', { className: 'zws-empty-sub' }, '阅读或关闭的文档会自动收录在这里')
				)
			);
			return;
		}

		let list = h('div', { className: 'zws-reading-list' });
		for (let doc of recentDocs) {
			let formatCls = doc.format === 'EPUB' ? 'is-epub' : 'is-pdf';
			let metaNodes = [];
			if (doc.isActive) {
				metaNodes.push(h('span', { className: 'zws-pin-tag' }, '当前'));
			}
			else if (doc.openTab) {
				metaNodes.push(h('span', { className: 'zws-open-tag' }, '正在阅读'));
			}
			let infoParts = [];
			if (doc.lastPage) infoParts.push(`p.${doc.lastPage}`);
			else infoParts.push(doc.format);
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
								title: '从最近阅读清除',
								dataset: { action: 'remove-recent', itemId: doc.itemID },
							}, createSvgIcon('close'))
						)
					)
				)
			);
		}
		_panelBodyEl.replaceChildren(list);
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

	function render() {
		if (!_sidebarEl || !_panelBodyEl) return;
		let entries = getReaderTabEntries();
		let active = entries.find(e => e.active);
		if (active?.itemID) {
			let switchedDoc = active.itemID !== _lastRecordedActiveItemID;
			_lastRecordedActiveItemID = active.itemID;
			if (active.itemID !== _lastActiveDocItemID) {
				_lastActiveDocItemID = active.itemID;
				if (_browseColID !== null) {
					let att = Zotero.Items.get(active.itemID);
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
			recordRecentDoc({
				itemID: active.itemID,
				title: active.title,
				format: active.format,
				lastPage: active.currentPage,
			}, { allowUndismiss: switchedDoc });
		}

		let siblingCtx = getSiblingContext(entries);
		let addedDocs = getRecentlyAddedList(entries);
		let recentDocs = getMergedRecentDocs(entries);

		renderNav(entries, siblingCtx, addedDocs, recentDocs);

		if (_activePanel === 'siblings') {
			renderSiblingsPanel(siblingCtx);
		}
		else if (_activePanel === 'outline') {
			renderOutlinePanel(entries);
		}
		else if (_activePanel === 'added') {
			renderAddedPanel(addedDocs);
		}
		else if (_activePanel === 'recent') {
			renderRecentPanel(recentDocs);
		}
		else {
			renderReadingPanel(entries);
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

	function selectReadingIndex(oneBasedIdx) {
		let entries = getReaderTabEntries();
		let target = entries[oneBasedIdx - 1];
		if (target && window.Zotero_Tabs) {
			Zotero_Tabs.select(target.tabID);
		}
	}

	function selectLibrary() {
		if (window.Zotero_Tabs) {
			Zotero_Tabs.select('zotero-pane');
		}
	}

	function closeActiveDocument() {
		if (!window.Zotero_Tabs) return false;
		let entries = getReaderTabEntries();
		let active = entries.find(e => e.active);
		if (!active) return false;
		if (active.itemID) {
			recordRecentDoc({
				itemID: active.itemID,
				title: active.title,
				format: active.format,
				lastPage: active.currentPage,
			});
		}
		// User explicitly pressed Cmd+W in the active document: unpin if needed and close it
		if (active.pinned && Zotero_Tabs.setPinned) {
			try { Zotero_Tabs.setPinned(active.tabID, false); } catch (_) {}
		}
		Zotero_Tabs.close(active.tabID);
		return true;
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
			try { window.localStorage?.setItem(LS_WIDTH, String(_width)); } catch (_) {}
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
			_width = DEFAULT_WIDTH;
			if (_sidebarEl) _sidebarEl.style.width = `${_width}px`;
			try { window.localStorage?.setItem(LS_WIDTH, String(_width)); } catch (_) {}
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
				if (entry.itemID && removedAttIDs.has(entry.itemID)) {
					if (entry.pinned && window.Zotero_Tabs?.setPinned) {
						try { Zotero_Tabs.setPinned(entry.tabID, false); } catch (_) {}
					}
					if (window.Zotero_Tabs?.close) {
						try { Zotero_Tabs.close(entry.tabID); } catch (_) {}
					}
				}
			}

			await Zotero.Items.trashTx([owner.id]);

			// Immediately purge from in-memory sidebar lists
			_recentDocs = _recentDocs.filter(x => !removedAttIDs.has(x.itemID));
			_fallbackRecentDocs = _fallbackRecentDocs.filter(x => !removedAttIDs.has(x.itemID));
			_recentlyAddedDocs = _recentlyAddedDocs.filter(x => !removedAttIDs.has(x.itemID));
			_unfiledReadableDocs = _unfiledReadableDocs.filter(x => !removedAttIDs.has(x.itemID));
			saveRecentDocs();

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
			addMenuItem(openEntry ? '切换到该文档' : '打开阅读', async () => {
				if (openEntry && window.Zotero_Tabs) {
					Zotero_Tabs.select(openEntry.tabID);
					return;
				}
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

			// 4. Close reading tab (if open)
			if (openEntry) {
				addMenuItem('关闭阅读标签', () => {
					recordRecentDoc({
						itemID: openEntry.itemID,
						title: openEntry.title,
						format: openEntry.format,
						lastPage: openEntry.currentPage,
					});
					if (openEntry.pinned && window.Zotero_Tabs?.setPinned) {
						try { Zotero_Tabs.setPinned(openEntry.tabID, false); } catch (_) {}
					}
					if (window.Zotero_Tabs?.close) {
						Zotero_Tabs.close(openEntry.tabID);
					}
				});
			}

			// 5. Remove from Recently Read / Recently Added list
			if (_activePanel === 'recent') {
				addMenuItem('从最近阅读清除', () => {
					dismissRecentDoc(itemId);
					scheduleRender(0);
				});
			}
			else if (_activePanel === 'added') {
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

		let topbar = h('div', { className: 'zws-topbar' },
			h('div', { className: 'zws-topbar-spacer' }),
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
			h('span', { className: 'zws-footer-hint' }, '⌘\\ 侧栏')
		);

		_sidebarEl.replaceChildren(topbar, _navEl, _panelBodyEl, footer);
		_expandBtnEl.replaceChildren(createSvgIcon('sidebar'));

		_expandBtnEl.addEventListener('click', () => toggleSidebar());

		_sidebarEl.addEventListener('click', async (e) => {
			let actionEl = e.target.closest('[data-action]');
			if (!actionEl) return;
			let action = actionEl.dataset.action;

			if (action === 'collapse') {
				toggleSidebar();
				return;
			}
			if (action === 'library') {
				selectLibrary();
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
				let nextPanel = actionEl.dataset.panel;
				if (nextPanel === 'reading' || nextPanel === 'siblings' || nextPanel === 'outline' || nextPanel === 'added' || nextPanel === 'recent') {
					_activePanel = nextPanel;
					try { window.localStorage?.setItem(LS_ACTIVE_PANEL, _activePanel); } catch (_) {}
					if (_panelBodyEl) _panelBodyEl.scrollTop = 0;
					if (nextPanel === 'added') {
						scheduleLibraryRefresh(0);
					}
					scheduleRender(0);
				}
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
				let tabId = actionEl.dataset.tabId;
				let pinned = actionEl.dataset.pinned === '1';
				if (tabId && window.Zotero_Tabs?.setPinned) {
					Zotero_Tabs.setPinned(tabId, !pinned);
				}
				scheduleRender(0);
				return;
			}
			if (action === 'close') {
				e.stopPropagation();
				let tabId = actionEl.dataset.tabId;
				if (tabId && window.Zotero_Tabs) {
					let entry = getReaderTabEntries().find(x => x.tabID === tabId);
					if (entry?.itemID) {
						recordRecentDoc({
							itemID: entry.itemID,
							title: entry.title,
							format: entry.format,
							lastPage: entry.currentPage,
						});
					}
					if (entry?.pinned && Zotero_Tabs.setPinned) {
						try { Zotero_Tabs.setPinned(tabId, false); } catch (_) {}
					}
					Zotero_Tabs.close(tabId);
				}
				return;
			}
			if (action === 'remove-recent') {
				e.stopPropagation();
				let itemId = parseInt(actionEl.dataset.itemId, 10);
				if (!Number.isNaN(itemId)) {
					dismissRecentDoc(itemId);
					scheduleRender(0);
				}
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
				if (tabId && window.Zotero_Tabs) {
					Zotero_Tabs.select(tabId);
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

	function init() {
		if (_initialized) return;
		_initialized = true;
		loadPrefs();

		const boot = () => {
			if (!mountDOM()) return;
			applySidebarState();
			scheduleRender(120);
			void loadFallbackRecentDocs();

			window.addEventListener('zotero-tabs-updated', () => scheduleRender(20));
			window.addEventListener('zotero-workspace-reader-update', () => scheduleRender(40));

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
					}, { once: true });
				}
			}
			catch (_) {}

			// Global keyboard shortcuts: Cmd+\ toggle sidebar, Cmd+0 Library, Cmd+1..9 Reading Docs,
			// plus bare k/a/l/s tool shortcuts when reading a document (even if focus is on sidebar)
			window.addEventListener('keydown', (e) => {
				if (window.ZoteroGlobalSearch?.isOpen) return;

				let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;
				if (!mod && !e.altKey && !e.shiftKey && !e.isComposing && !e.repeat) {
					let target = e.target;
					let tag = target?.localName?.toLowerCase?.() || '';
					let inEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
					if (!inEditable && (e.code === 'KeyK' || e.code === 'KeyA' || e.code === 'KeyL' || e.code === 'KeyS')) {
						let activeEntry = getReaderTabEntries().find(x => x.active);
						let readerInst = activeEntry?.reader;
						let internalReader = readerInst?._internalReader;
						if (internalReader && readerInst._iframeWindow && !internalReader._state?.readOnly && !internalReader._state?.contextMenu) {
							let toolParams = null;
							if (e.code === 'KeyK' && readerInst.type === 'pdf') {
								toolParams = { type: 'image' };
							}
							else if (e.code === 'KeyA') {
								toolParams = { type: 'highlight', color: '#ffd400' };
							}
							else if (e.code === 'KeyL') {
								toolParams = { type: 'underline' };
							}
							else if (e.code === 'KeyS') {
								toolParams = { type: 'pointer' };
							}
							if (toolParams) {
								e.preventDefault();
								try {
									internalReader.setTool(Components.utils.cloneInto(toolParams, readerInst._iframeWindow));
								}
								catch (_) {}
								return;
							}
						}
					}
					return;
				}
				if (!mod || e.altKey || e.shiftKey) return;

				if (e.code === 'Backslash' || e.key === '\\') {
					e.preventDefault();
					e.stopPropagation();
					toggleSidebar();
					return;
				}
				if (e.code === 'KeyW' || e.key === 'w' || e.key === 'W') {
					if (closeActiveDocument()) {
						e.preventDefault();
						e.stopPropagation();
					}
					return;
				}
				if (e.code === 'Digit0') {
					e.preventDefault();
					e.stopPropagation();
					selectLibrary();
					return;
				}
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
		closeActiveDocument,
	};
})();
