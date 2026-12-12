/* global Zotero, ZoteroPane, Zotero_Tabs, IOUtils */
'use strict';

/**
 * ZoteroGlobalSearch — Modern Cmd+K Command Palette for Mind (Zotero Custom Build)
 *
 * Pure DOM (createElementNS) rendering — zero innerHTML (immune to Gecko chrome sanitizer).
 *
 * Unified global search across:
 *   - Documents / Items (metadata + PDF/EPUB cached fulltext snippets)
 *   - Annotations (highlights, area boxes, sticky notes, underlines, comments, tags)
 *   - Notes (child & standalone notes)
 *   - Collections / Folders
 *
 * Opens documents directly in Reader, jumps directly to annotations, or reveals in Library.
 */
var ZoteroGlobalSearch = window.ZoteroGlobalSearch = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';
	const SVG_NS = 'http://www.w3.org/2000/svg';

	const CATEGORIES = [
		{ id: 'all', label: '全部' },
		{ id: 'doc', label: '文档' },
		{ id: 'ann', label: '标注' },
		{ id: 'note', label: '笔记' },
		{ id: 'col', label: '分类' },
	];

	const ANN_TYPE_LABELS = {
		highlight: '高亮',
		underline: '下划线',
		image: '框选',
		note: '注释',
		text: '文本',
		ink: '涂鸦',
	};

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
		attachment: '附件',
		magazineArticle: '杂志',
		newspaperArticle: '新闻',
		manuscript: '手稿',
	};

	const SVG_SPECS = {
		search: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.8',
			shapes: [
				['circle', { cx: '9', cy: '9', r: '6.2' }],
				['path', { d: 'M13.6 13.6L17.5 17.5' }],
			],
		},
		clear: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.8',
			shapes: [
				['path', { d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' }],
			],
		},
		pdf: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M5.5 2.5h6l4 4v11a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-14a1 1 0 0 1 1-1z' }],
				['path', { d: 'M11.5 2.5v4h4' }],
				['path', { d: 'M7.2 12.2h5.6M7.2 14.8h3.6' }],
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
		doc: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['rect', { x: '4', y: '2.5', width: '12', height: '15', rx: '1.6' }],
				['path', { d: 'M7 7h6M7 10.2h6M7 13.4h4' }],
			],
		},
		ann: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M4 14.5l9.5-9.5 2.8 2.8-9.5 9.5L3.5 18l.5-3.5z' }],
				['path', { d: 'M11.8 6.7l2.8 2.8' }],
			],
		},
		area: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['rect', { x: '3.5', y: '4.5', width: '13', height: '11', rx: '1.5', 'stroke-dasharray': '2.5 2' }],
			],
		},
		note: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M4.5 3h11a1.5 1.5 0 0 1 1.5 1.5v8.2l-4.3 4.3H4.5A1.5 1.5 0 0 1 3 15.5v-11A1.5 1.5 0 0 1 4.5 3z' }],
				['path', { d: 'M12.5 17v-4a.5.5 0 0 1 .5-.5h4' }],
			],
		},
		folder: {
			viewBox: '0 0 20 20',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M2.5 5.5A1.5 1.5 0 0 1 4 4h4.2l1.6 1.8H16A1.5 1.5 0 0 1 17.5 7.3v7.2A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9z' }],
			],
		},
		open: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.6',
			shapes: [
				['path', { d: 'M6 3.5H3.5v9h9V10' }],
				['path', { d: 'M8.5 7.5L13 3m0 0H9.5M13 3v3.5' }],
			],
		},
		locate: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.6',
			shapes: [
				['circle', { cx: '8', cy: '8', r: '4.5' }],
				['circle', { cx: '8', cy: '8', r: '1.4', fill: 'currentColor' }],
				['path', { d: 'M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2' }],
			],
		},
		spark: {
			viewBox: '0 0 16 16',
			strokeWidth: '1.5',
			shapes: [
				['path', { d: 'M8 2v2.2M8 11.8V14M2 8h2.2M11.8 8H14M4 4l1.5 1.5M10.5 10.5L12 12M12 4l-1.5 1.5M5.5 10.5L4 12' }],
			],
		},
	};

	let _isOpen = false;
	let _initialized = false;
	let _rootEl = null;
	let _inputEl = null;
	let _clearBtn = null;
	let _spinnerEl = null;
	let _tabsEl = null;
	let _listEl = null;
	let _previewEl = null;
	let _statusEl = null;

	let _query = '';
	let _activeCategory = 'all';
	let _allResults = { doc: [], ann: [], note: [], col: [] };
	let _visibleItems = [];
	let _selectedIndex = 0;
	let _searchGeneration = 0;
	let _debounceTimer = null;
	let _lastToggleAt = 0;
	let _previousFocus = null;

	// ---- Pure DOM Builders (zero innerHTML) ----

	function h(tag, attrs = null, ...children) {
		let node = document.createElementNS(HTML_NS, tag);
		if (attrs) {
			for (let [k, v] of Object.entries(attrs)) {
				if (v === null || v === undefined || v === false) continue;
				if (k === 'className') {
					node.className = v;
				}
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
				else if (v === true) {
					node.setAttribute(k, k);
				}
				else {
					node.setAttribute(k, String(v));
				}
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
		let spec = SVG_SPECS[name] || SVG_SPECS.doc;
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

	function createHighlightedFragment(text, terms) {
		let frag = document.createDocumentFragment();
		let str = String(text ?? '');
		if (!str) return frag;
		if (!terms || !terms.length) {
			frag.appendChild(document.createTextNode(str));
			return frag;
		}
		let escapedTerms = terms
			.filter(t => t.length >= 1)
			.sort((a, b) => b.length - a.length)
			.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
		if (!escapedTerms.length) {
			frag.appendChild(document.createTextNode(str));
			return frag;
		}
		let re = new RegExp(`(${escapedTerms.join('|')})`, 'gi');
		let lastIndex = 0;
		let match;
		while ((match = re.exec(str)) !== null) {
			if (match.index > lastIndex) {
				frag.appendChild(document.createTextNode(str.slice(lastIndex, match.index)));
			}
			frag.appendChild(h('mark', { className: 'zgs-mark' }, match[0]));
			lastIndex = re.lastIndex;
			if (match[0].length === 0) re.lastIndex++;
		}
		if (lastIndex < str.length) {
			frag.appendChild(document.createTextNode(str.slice(lastIndex)));
		}
		return frag;
	}

	// ---- Text & Metadata Helpers ----

	function htmlToPlainText(html) {
		if (!html) return '';
		return String(html)
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<\/(p|div|h[1-6]|li|blockquote|pre|tr)>/gi, '\n')
			.replace(/<li[^>]*>/gi, '• ')
			.replace(/<[^>]+>/g, '')
			.replace(/&nbsp;/g, ' ')
			.replace(/&amp;/g, '&')
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/\n{3,}/g, '\n\n')
			.trim();
	}

	function compactWhitespace(str) {
		return String(str || '').replace(/\s+/g, ' ').trim();
	}

	function tokenizeQuery(q) {
		return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
	}

	function extractSnippet(text, terms, radius = 90) {
		let clean = compactWhitespace(text);
		if (!clean) return '';
		if (!terms || !terms.length) {
			return clean.length > radius * 2 ? clean.slice(0, radius * 2) + '…' : clean;
		}
		let lower = clean.toLowerCase();
		let matchIdx = -1;
		for (let t of terms) {
			let idx = lower.indexOf(t);
			if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
				matchIdx = idx;
			}
		}
		if (matchIdx === -1) {
			return clean.length > radius * 2 ? clean.slice(0, radius * 2) + '…' : clean;
		}
		let start = Math.max(0, matchIdx - Math.floor(radius * 0.65));
		let end = Math.min(clean.length, matchIdx + Math.floor(radius * 1.45));
		let prefix = start > 0 ? '…' : '';
		let suffix = end < clean.length ? '…' : '';
		return prefix + clean.slice(start, end) + suffix;
	}

	function formatDateShort(dateStr) {
		if (!dateStr) return '';
		let m = String(dateStr).match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
		if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
		let ym = String(dateStr).match(/(\d{4})/);
		return ym ? ym[1] : String(dateStr).slice(0, 10);
	}

	function formatCreators(item) {
		try {
			return item.getCreators().map(c => {
				if (c.fieldMode === 1 || !c.firstName) return c.lastName || '';
				return `${c.firstName} ${c.lastName}`.trim();
			}).filter(Boolean);
		}
		catch (_) {
			return [];
		}
	}

	function getUserLibraryID() {
		return Zotero.Libraries.userLibraryID;
	}

	function buildCollectionMap(libraryID) {
		let cols = (Zotero.Collections.getByLibrary(libraryID, true) || []).filter(c => !c.deleted);
		let byID = new Map(cols.map(c => [c.id, c]));

		function getPath(col) {
			let parts = [col.name];
			let cur = col;
			let guard = 0;
			while (cur.parentID && byID.has(cur.parentID) && guard++ < 20) {
				cur = byID.get(cur.parentID);
				parts.unshift(cur.name);
			}
			return parts.join(' / ');
		}

		let list = cols.map(c => ({
			id: c.id,
			key: c.key,
			name: c.name,
			parentID: c.parentID || null,
			path: getPath(c),
			itemCount: c.getChildItems(true).length,
			subcollections: c.getChildCollections().filter(sc => !sc.deleted).map(sc => sc.name),
		}));
		let pathByID = new Map(list.map(c => [c.id, c.path]));
		return { list, pathByID };
	}

	function getOpenReaderMap() {
		let map = new Map();
		let selectedTabID = window.Zotero_Tabs?.selectedID || null;
		let readers = (Zotero.Reader?._readers || []).filter(r => !r._isTabClosed && !r._isUninitialized);
		for (let r of readers) {
			let att = r._item || Zotero.Items.get(r.itemID);
			if (!att) continue;
			let state = r._internalReader?._state || null;
			let stats = state ? (state.primary ? state.primaryViewStats : state.secondaryViewStats) : null;
			let currentPage = null;
			try { currentPage = r.getCurrentPage?.() || null; } catch (_) {}
			let info = {
				tabID: r.tabID,
				active: !!(selectedTabID && r.tabID === selectedTabID),
				attachmentID: att.id,
				attachmentKey: att.key,
				parentItemID: att.parentItemID || null,
				currentPage,
				pagesCount: typeof stats?.pagesCount === 'number' ? stats.pagesCount : null,
				title: r._title || att.parentItem?.getField('title') || att.getField('title') || '',
				type: r.type || att.attachmentReaderType || 'pdf',
			};
			map.set(att.id, info);
			if (att.parentItemID) {
				map.set(att.parentItemID, info);
			}
		}
		return map;
	}

	function resolvePrimaryAttachment(item) {
		if (!item) return null;
		if (item.isAttachment()) {
			return item.isFileAttachment() ? item : null;
		}
		if (item.isNote() || item.isAnnotation()) return null;
		let attIDs = item.getAttachments();
		let pdf = null;
		let epub = null;
		let other = null;
		for (let id of attIDs) {
			let att = Zotero.Items.get(id);
			if (!att || att.deleted) continue;
			if (!pdf && att.attachmentContentType === 'application/pdf') pdf = att;
			else if (!epub && att.attachmentContentType === 'application/epub+zip') epub = att;
			else if (!other && att.isFileAttachment()) other = att;
		}
		return pdf || epub || other || null;
	}

	function buildDocResult(item, { pathByID, openReaderMap, matchReason = '', snippet = '', score = 0 }) {
		let isAttachment = item.isAttachment();
		let primaryAtt = resolvePrimaryAttachment(item);
		let readerInfo = openReaderMap.get(item.id) || (primaryAtt && openReaderMap.get(primaryAtt.id)) || null;

		let contentType = primaryAtt?.attachmentContentType || (isAttachment ? item.attachmentContentType : '');
		let format = contentType === 'application/pdf'
			? 'PDF'
			: (contentType === 'application/epub+zip' ? 'EPUB' : (ITEM_TYPE_LABELS[item.itemType] || '文档'));

		let annotationCount = 0;
		let noteCount = 0;
		if (isAttachment) {
			annotationCount = item.getAnnotations().length;
		}
		else {
			for (let id of item.getAttachments()) {
				let a = Zotero.Items.get(id);
				if (a && !a.deleted) annotationCount += a.getAnnotations().length;
			}
			noteCount = item.getNotes().filter(id => {
				let n = Zotero.Items.get(id);
				return n && !n.deleted;
			}).length;
		}

		let collections = [];
		try {
			collections = item.getCollections().map(id => pathByID.get(id)).filter(Boolean);
		}
		catch (_) {}

		let title = item.getField('title') || primaryAtt?.getField('title') || '(无标题)';
		let creators = formatCreators(item);
		let date = formatDateShort(item.getField('date') || item.dateModified);
		let abstractNote = !isAttachment ? (item.getField('abstractNote') || '') : '';
		let url = !isAttachment ? (item.getField('url') || '') : '';
		let tags = item.getTags().map(t => t.tag);

		return {
			kind: 'doc',
			id: item.id,
			key: item.key,
			attachmentID: primaryAtt?.id || null,
			attachmentKey: primaryAtt?.key || null,
			canRead: Boolean(primaryAtt && (primaryAtt.isPDFAttachment?.() || primaryAtt.isEPUBAttachment?.() || primaryAtt.isSnapshotAttachment?.())),
			format,
			itemType: item.itemType,
			title,
			creators,
			date,
			dateModified: item.dateModified || '',
			abstractNote,
			url,
			collections,
			tags,
			annotationCount,
			noteCount,
			readerInfo,
			matchReason,
			snippet,
			score,
		};
	}

	async function readFulltextSnippet(att, terms) {
		try {
			let cacheFile = Zotero.Fulltext.getItemCacheFile(att);
			if (!cacheFile || !(await IOUtils.exists(cacheFile.path))) return '';
			let raw = await IOUtils.readUTF8(cacheFile.path);
			if (!raw) return '';
			return extractSnippet(raw, terms, 120);
		}
		catch (_) {
			return '';
		}
	}

	function buildAnnotationResult(ann, terms, score) {
		let att = ann.parentItem || null;
		let parentDoc = att?.parentItem && !att.parentItem.deleted ? att.parentItem : att;
		let docTitle = parentDoc?.getField('title') || '(未知文档)';
		let text = ann.annotationText || '';
		let comment = ann.annotationComment || '';
		let tags = ann.getTags().map(t => t.tag);

		let pageLabel = ann.annotationPageLabel || '';
		if (!pageLabel && ann.annotationPosition) {
			try {
				let pos = JSON.parse(ann.annotationPosition);
				if (typeof pos?.pageIndex === 'number') pageLabel = String(pos.pageIndex + 1);
			}
			catch (_) {}
		}

		let primaryPreview = comment && (!terms.length || terms.some(t => comment.toLowerCase().includes(t)))
			? comment
			: (text || comment || `[${ANN_TYPE_LABELS[ann.annotationType] || ann.annotationType}]`);

		return {
			kind: 'ann',
			id: ann.id,
			key: ann.key,
			attachmentID: att?.id || null,
			attachmentKey: att?.key || null,
			parentDocID: parentDoc?.id || null,
			docTitle,
			annType: ann.annotationType || 'highlight',
			annTypeLabel: ANN_TYPE_LABELS[ann.annotationType] || ann.annotationType || '标注',
			color: ann.annotationColor || '#ffd400',
			pageLabel,
			text,
			comment,
			snippet: extractSnippet(primaryPreview, terms, 100),
			tags,
			dateModified: ann.dateModified || '',
			score,
		};
	}

	function buildNoteResult(note, terms, score) {
		let parent = note.parentItem && !note.parentItem.deleted ? note.parentItem : null;
		let title = note.getNoteTitle() || '(无标题笔记)';
		let plainText = htmlToPlainText(note.getNote() || '');
		let tags = note.getTags().map(t => t.tag);
		return {
			kind: 'note',
			id: note.id,
			key: note.key,
			parentID: parent?.id || null,
			parentTitle: parent ? (parent.getField('title') || '') : '',
			title,
			plainText,
			snippet: extractSnippet(plainText, terms, 110),
			tags,
			dateModified: note.dateModified || '',
			score,
		};
	}

	function scoreFields(terms, weightedFields) {
		let combined = weightedFields.map(f => f.text).join(' ').toLowerCase();
		for (let t of terms) {
			if (!combined.includes(t)) return null;
		}
		let score = 0;
		let matchedReason = '';
		let bestWeight = 0;
		for (let f of weightedFields) {
			if (!f.text) continue;
			let lower = f.text.toLowerCase();
			let fieldHits = 0;
			for (let t of terms) {
				if (lower.includes(t)) {
					fieldHits++;
					if (lower.startsWith(t)) score += f.weight * 1.5;
					else score += f.weight;
				}
			}
			if (fieldHits === terms.length && lower === terms.join(' ')) {
				score += f.weight * 3;
			}
			if (fieldHits > 0 && f.weight > bestWeight) {
				bestWeight = f.weight;
				matchedReason = f.label;
			}
		}
		return { score, matchedReason };
	}

	async function loadDefaultLaunchpad(generation) {
		let libraryID = getUserLibraryID();
		let { list: colList, pathByID } = buildCollectionMap(libraryID);
		let openReaderMap = getOpenReaderMap();

		let allItems = await Zotero.Items.getAll(libraryID, true, false, false);
		if (generation !== _searchGeneration) return null;

		let docs = [];
		let seenDocIDs = new Set();

		for (let info of new Map([...openReaderMap.values()].map(v => [v.attachmentID, v])).values()) {
			let att = Zotero.Items.get(info.attachmentID);
			if (!att || att.deleted) continue;
			let target = att.parentItem && !att.parentItem.deleted ? att.parentItem : att;
			if (seenDocIDs.has(target.id)) continue;
			seenDocIDs.add(target.id);
			docs.push(buildDocResult(target, {
				pathByID,
				openReaderMap,
				matchReason: info.active ? '正在阅读' : '已打开标签',
				score: info.active ? 2000 : 1500,
			}));
		}

		let recentCandidates = allItems.filter(it => {
			if (!it || it.deleted || it.isAnnotation() || it.isNote()) return false;
			if (it.isAttachment() && it.parentItemID) return false;
			return !seenDocIDs.has(it.id);
		});
		recentCandidates.sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''));

		for (let it of recentCandidates.slice(0, 14)) {
			docs.push(buildDocResult(it, {
				pathByID,
				openReaderMap,
				matchReason: '最近更新',
				score: 500,
			}));
		}

		let recentAnns = allItems
			.filter(it => it && !it.deleted && it.isAnnotation() && (it.annotationText || it.annotationComment))
			.sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''))
			.slice(0, 8)
			.map(ann => buildAnnotationResult(ann, [], 100));

		let recentNotes = allItems
			.filter(it => it && !it.deleted && it.isNote())
			.sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''))
			.slice(0, 8)
			.map(note => buildNoteResult(note, [], 100));

		let topCols = colList
			.slice()
			.sort((a, b) => b.itemCount - a.itemCount || a.path.localeCompare(b.path))
			.slice(0, 12)
			.map(c => ({
				kind: 'col',
				id: c.id,
				key: c.key,
				name: c.name,
				path: c.path,
				itemCount: c.itemCount,
				subcollections: c.subcollections,
				score: c.itemCount,
			}));

		return { doc: docs, ann: recentAnns, note: recentNotes, col: topCols };
	}

	async function executeGlobalSearch(query, generation) {
		let terms = tokenizeQuery(query);
		if (!terms.length) {
			return await loadDefaultLaunchpad(generation);
		}

		let libraryID = getUserLibraryID();
		let { list: colList, pathByID } = buildCollectionMap(libraryID);
		let openReaderMap = getOpenReaderMap();

		let colResults = [];
		for (let c of colList) {
			let res = scoreFields(terms, [
				{ text: c.name, weight: 80, label: '分类名' },
				{ text: c.path, weight: 45, label: '路径' },
			]);
			if (res && res.score > 0) {
				colResults.push({
					kind: 'col',
					id: c.id,
					key: c.key,
					name: c.name,
					path: c.path,
					itemCount: c.itemCount,
					subcollections: c.subcollections,
					score: res.score + Math.min(c.itemCount, 20),
				});
			}
		}
		colResults.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
		colResults = colResults.slice(0, 15);

		let allItems = await Zotero.Items.getAll(libraryID, true, false, false);
		if (generation !== _searchGeneration) return null;

		let docMap = new Map();
		let annResults = [];
		let noteResults = [];

		for (let item of allItems) {
			if (!item || item.deleted) continue;

			if (item.isAnnotation()) {
				let att = item.parentItem || null;
				let parentDoc = att?.parentItem && !att.parentItem.deleted ? att.parentItem : att;
				let docTitle = parentDoc?.getField('title') || '';
				let tagsStr = item.getTags().map(t => t.tag).join(' ');
				let typeLabel = ANN_TYPE_LABELS[item.annotationType] || item.annotationType || '';
				let res = scoreFields(terms, [
					{ text: item.annotationComment || '', weight: 90, label: '批注评论' },
					{ text: item.annotationText || '', weight: 75, label: '摘录原文' },
					{ text: tagsStr, weight: 60, label: '标签' },
					{ text: docTitle, weight: 25, label: '所属文档' },
					{ text: typeLabel, weight: 15, label: '类型' },
				]);
				if (res && res.score > 0) {
					annResults.push(buildAnnotationResult(item, terms, res.score));
				}
				continue;
			}

			if (item.isNote()) {
				let title = item.getNoteTitle() || '';
				let plainText = htmlToPlainText(item.getNote() || '');
				let parentTitle = item.parentItem && !item.parentItem.deleted ? (item.parentItem.getField('title') || '') : '';
				let tagsStr = item.getTags().map(t => t.tag).join(' ');
				let res = scoreFields(terms, [
					{ text: title, weight: 100, label: '笔记标题' },
					{ text: tagsStr, weight: 60, label: '标签' },
					{ text: plainText, weight: 50, label: '笔记正文' },
					{ text: parentTitle, weight: 25, label: '所属文档' },
				]);
				if (res && res.score > 0) {
					noteResults.push(buildNoteResult(item, terms, res.score));
				}
				continue;
			}

			if (item.isAttachment() && item.parentItemID) continue;

			let title = item.getField('title') || '';
			let creatorsStr = formatCreators(item).join(' ');
			let tagsStr = item.getTags().map(t => t.tag).join(' ');
			let colsStr = item.getCollections().map(id => pathByID.get(id)).filter(Boolean).join(' ');
			let abstractNote = !item.isAttachment() ? (item.getField('abstractNote') || '') : '';
			let date = !item.isAttachment() ? (item.getField('date') || '') : '';

			let res = scoreFields(terms, [
				{ text: title, weight: 120, label: '标题命中' },
				{ text: tagsStr, weight: 70, label: '标签命中' },
				{ text: creatorsStr, weight: 65, label: '作者命中' },
				{ text: colsStr, weight: 45, label: '分类命中' },
				{ text: abstractNote, weight: 35, label: '摘要命中' },
				{ text: date, weight: 20, label: '年份' },
			]);

			if (res && res.score > 0) {
				let openBoost = openReaderMap.has(item.id) ? 35 : 0;
				let snippet = abstractNote ? extractSnippet(abstractNote, terms, 100) : '';
				docMap.set(item.id, buildDocResult(item, {
					pathByID,
					openReaderMap,
					matchReason: res.matchedReason,
					snippet,
					score: res.score + openBoost,
				}));
			}
		}

		// Fulltext search across cached PDF/EPUB bodies
		if (query.trim().length >= 2) {
			try {
				let s = new Zotero.Search({ libraryID });
				s.addCondition('deleted', 'false');
				s.addCondition('quicksearch-everything', 'contains', query.trim());
				let matchedIDs = await s.search();
				if (generation !== _searchGeneration) return null;

				let fulltextCandidates = [];
				for (let id of matchedIDs) {
					let it = Zotero.Items.get(id);
					if (!it || it.deleted || it.isAnnotation() || it.isNote()) continue;
					let target = it.isAttachment() && it.parentItem && !it.parentItem.deleted ? it.parentItem : it;
					if (docMap.has(target.id)) continue;
					fulltextCandidates.push({ target, att: it.isAttachment() ? it : resolvePrimaryAttachment(target) });
					if (fulltextCandidates.length >= 16) break;
				}

				for (let { target, att } of fulltextCandidates) {
					if (generation !== _searchGeneration) return null;
					let snippet = att ? await readFulltextSnippet(att, terms) : '';
					if (!docMap.has(target.id)) {
						docMap.set(target.id, buildDocResult(target, {
							pathByID,
							openReaderMap,
							matchReason: '正文全文命中',
							snippet,
							score: 30 + (openReaderMap.has(target.id) ? 20 : 0),
						}));
					}
				}
			}
			catch (e) {
				Zotero.debug('ZoteroGlobalSearch fulltext search skipped: ' + e.message);
			}
		}

		if (generation !== _searchGeneration) return null;

		let docResults = Array.from(docMap.values())
			.sort((a, b) => b.score - a.score || (b.dateModified || '').localeCompare(a.dateModified || ''))
			.slice(0, 30);

		annResults.sort((a, b) => b.score - a.score || (b.dateModified || '').localeCompare(a.dateModified || ''));
		annResults = annResults.slice(0, 30);

		noteResults.sort((a, b) => b.score - a.score || (b.dateModified || '').localeCompare(a.dateModified || ''));
		noteResults = noteResults.slice(0, 25);

		return { doc: docResults, ann: annResults, note: noteResults, col: colResults };
	}

	function buildVisibleItems() {
		let items = [];
		let isLaunchpad = !_query.trim();

		if (_activeCategory === 'all') {
			if (isLaunchpad) {
				let reading = _allResults.doc.filter(d => d.readerInfo);
				let recent = _allResults.doc.filter(d => !d.readerInfo);
				if (reading.length) {
					items.push({ _section: '正在阅读' });
					items.push(...reading.slice(0, 5));
				}
				if (recent.length) {
					items.push({ _section: '最近文档' });
					items.push(...recent.slice(0, 8));
				}
				if (_allResults.ann.length) {
					items.push({ _section: '最新标注' });
					items.push(..._allResults.ann.slice(0, 4));
				}
				if (_allResults.note.length) {
					items.push({ _section: '最新笔记' });
					items.push(..._allResults.note.slice(0, 4));
				}
			}
			else {
				if (_allResults.doc.length) {
					items.push({ _section: `文档 (${_allResults.doc.length})` });
					items.push(..._allResults.doc.slice(0, 10));
				}
				if (_allResults.ann.length) {
					items.push({ _section: `标注 (${_allResults.ann.length})` });
					items.push(..._allResults.ann.slice(0, 8));
				}
				if (_allResults.note.length) {
					items.push({ _section: `笔记 (${_allResults.note.length})` });
					items.push(..._allResults.note.slice(0, 6));
				}
				if (_allResults.col.length) {
					items.push({ _section: `分类 (${_allResults.col.length})` });
					items.push(..._allResults.col.slice(0, 5));
				}
			}
		}
		else {
			items.push(...(_allResults[_activeCategory] || []));
		}
		return items;
	}

	function getSelectableItems() {
		return _visibleItems.filter(it => !it._section);
	}

	// ---- Rendering (100% DOM APIs) ----

	function renderTabs() {
		let total = _allResults.doc.length + _allResults.ann.length + _allResults.note.length + _allResults.col.length;
		let counts = {
			all: total,
			doc: _allResults.doc.length,
			ann: _allResults.ann.length,
			note: _allResults.note.length,
			col: _allResults.col.length,
		};
		let frag = document.createDocumentFragment();
		for (let cat of CATEGORIES) {
			let btn = h('button', {
				type: 'button',
				className: `zgs-tab${cat.id === _activeCategory ? ' is-active' : ''}`,
				dataset: { cat: cat.id },
			},
				h('span', null, cat.label),
				h('span', { className: 'zgs-tab-count' }, counts[cat.id])
			);
			frag.appendChild(btn);
		}
		_tabsEl.replaceChildren(frag);
	}

	function buildRowNode(item, idx, terms) {
		let isSel = idx === _selectedIndex;
		let baseAttrs = {
			className: `zgs-item${isSel ? ' is-selected' : ''}`,
			dataset: { index: idx },
			role: 'option',
			'aria-selected': String(isSel),
		};

		if (item.kind === 'doc') {
			let iconName = item.format === 'PDF' ? 'pdf' : (item.format === 'EPUB' ? 'epub' : 'doc');
			let badgeClass = item.format === 'PDF' ? 'is-pdf' : (item.format === 'EPUB' ? 'is-epub' : 'is-doc');
			let subParts = [];
			if (item.readerInfo?.currentPage) {
				subParts.push(`第 ${item.readerInfo.currentPage}/${item.readerInfo.pagesCount || '?'} 页`);
			}
			else if (item.matchReason && _query.trim()) {
				subParts.push(item.matchReason);
			}
			if (item.collections.length) subParts.push(item.collections[0]);
			else if (item.creators.length) subParts.push(item.creators.slice(0, 2).join(', '));
			if (item.annotationCount > 0) subParts.push(`${item.annotationCount} 标注`);

			let fullPath = item.collections?.length
				? item.collections.map(c => `我的书库 / ${c} / ${item.title}`).join('\n')
				: `我的书库 / ${item.title}`;
			return h('div', { ...baseAttrs, title: fullPath },
				h('div', { className: `zgs-item-icon ${badgeClass}` }, createSvgIcon(iconName)),
				h('div', { className: 'zgs-item-main' },
					h('div', { className: 'zgs-item-title-row' },
						item.readerInfo ? h('span', { className: 'zgs-live-dot', title: '已打开' }) : null,
						h('span', { className: 'zgs-item-title' }, createHighlightedFragment(item.title, terms)),
						h('span', { className: `zgs-pill ${badgeClass}` }, item.format)
					),
					h('div', { className: 'zgs-item-meta' }, subParts.join(' · ') || item.date || '我的文库'),
					(_query.trim() && item.snippet)
						? h('div', { className: 'zgs-item-snippet' }, createHighlightedFragment(item.snippet, terms))
						: null
				)
			);
		}

		if (item.kind === 'ann') {
			let subParts = [item.annTypeLabel];
			if (item.pageLabel) subParts.push(`p.${item.pageLabel}`);
			subParts.push(item.docTitle);
			let annPath = `我的书库 / ${item.docTitle}${item.pageLabel ? ` (p.${item.pageLabel})` : ''}`;
			return h('div', { ...baseAttrs, title: annPath },
				h('div', { className: 'zgs-item-icon is-ann', style: { '--ann-color': item.color } },
					createSvgIcon(item.annType === 'image' ? 'area' : 'ann')
				),
				h('div', { className: 'zgs-item-main' },
					h('div', { className: 'zgs-item-title-row' },
						h('span', { className: 'zgs-ann-swatch', style: { background: item.color } }),
						h('span', { className: 'zgs-item-title' },
							createHighlightedFragment(item.snippet || item.text || item.comment || item.annTypeLabel, terms)
						)
					),
					h('div', { className: 'zgs-item-meta' }, subParts.join(' · '))
				)
			);
		}

		if (item.kind === 'note') {
			let sub = item.parentTitle ? `附属于：${item.parentTitle}` : '独立笔记';
			let notePath = item.parentTitle ? `我的书库 / ${item.parentTitle} / ${item.title}` : `我的书库 / ${item.title}`;
			return h('div', { ...baseAttrs, title: notePath },
				h('div', { className: 'zgs-item-icon is-note' }, createSvgIcon('note')),
				h('div', { className: 'zgs-item-main' },
					h('div', { className: 'zgs-item-title-row' },
						h('span', { className: 'zgs-item-title' }, createHighlightedFragment(item.title, terms)),
						h('span', { className: 'zgs-pill is-note' }, '笔记')
					),
					h('div', { className: 'zgs-item-meta' }, sub),
					item.snippet
						? h('div', { className: 'zgs-item-snippet' }, createHighlightedFragment(item.snippet, terms))
						: null
				)
			);
		}

		// Collection
		return h('div', { ...baseAttrs, title: `我的书库 / ${item.path}` },
			h('div', { className: 'zgs-item-icon is-col' }, createSvgIcon('folder')),
			h('div', { className: 'zgs-item-main' },
				h('div', { className: 'zgs-item-title-row' },
					h('span', { className: 'zgs-item-title' }, createHighlightedFragment(item.name, terms)),
					h('span', { className: 'zgs-pill is-col' }, `${item.itemCount} 项`)
				),
				h('div', { className: 'zgs-item-meta' }, createHighlightedFragment(item.path, terms))
			)
		);
	}

	function renderPreview(item, terms) {
		if (!item) {
			_previewEl.replaceChildren(
				h('div', { className: 'zgs-preview-empty' },
					h('div', { className: 'zgs-preview-empty-icon' }, createSvgIcon('spark')),
					h('div', { className: 'zgs-preview-empty-title' }, '全局即时检索'),
					h('div', { className: 'zgs-preview-empty-desc' }, '输入标题、正文关键词、高亮摘录、批注或分类名称，按 ↵ 直接打开阅读。')
				)
			);
			return;
		}

		if (item.kind === 'doc') {
			let badgeClass = item.format === 'PDF' ? 'is-pdf' : (item.format === 'EPUB' ? 'is-epub' : 'is-doc');
			let iconName = item.format === 'PDF' ? 'pdf' : (item.format === 'EPUB' ? 'epub' : 'doc');
			let primaryLabel = item.canRead
				? (item.readerInfo ? '切换到阅读标签' : '直接打开阅读')
				: '在文库中打开';

			let badges = [h('span', { className: `zgs-badge ${badgeClass}` }, item.format)];
			if (item.readerInfo) {
				let pg = item.readerInfo.currentPage ? ` · 第 ${item.readerInfo.currentPage} 页` : '';
				badges.push(h('span', { className: 'zgs-badge is-live' }, `正在阅读${pg}`));
			}
			if (item.date) badges.push(h('span', { className: 'zgs-badge' }, item.date));
			if (item.annotationCount > 0) badges.push(h('span', { className: 'zgs-badge' }, `${item.annotationCount} 条标注`));
			if (item.noteCount > 0) badges.push(h('span', { className: 'zgs-badge' }, `${item.noteCount} 篇笔记`));

			let sections = [];
			let excerptSource = item.snippet || item.abstractNote;
			if (excerptSource) {
				let excerptLabel = item.matchReason === '正文全文命中' ? '全文命中片段' : '内容摘要';
				sections.push(
					h('div', { className: 'zgs-preview-section' },
						h('div', { className: 'zgs-preview-label' }, excerptLabel),
						h('div', { className: 'zgs-preview-excerpt' }, createHighlightedFragment(excerptSource.slice(0, 420), terms))
					)
				);
			}
			if (item.collections.length) {
				sections.push(
					h('div', { className: 'zgs-preview-section' },
						h('div', { className: 'zgs-preview-label' }, '所属分类'),
						h('div', { className: 'zgs-chips' }, item.collections.map(c => h('span', { className: 'zgs-chip is-col' }, c)))
					)
				);
			}
			if (item.tags.length) {
				sections.push(
					h('div', { className: 'zgs-preview-section' },
						h('div', { className: 'zgs-preview-label' }, '标签'),
						h('div', { className: 'zgs-chips' }, item.tags.slice(0, 10).map(t => h('span', { className: 'zgs-chip' }, `# ${t}`)))
					)
				);
			}

			_previewEl.replaceChildren(
				h('div', { className: 'zgs-preview-card' },
					h('div', { className: 'zgs-preview-hero' },
						h('div', { className: `zgs-preview-doc-icon ${badgeClass}` }, createSvgIcon(iconName)),
						h('div', { className: 'zgs-preview-hero-meta' },
							h('div', { className: 'zgs-badges' }, badges),
							h('div', { className: 'zgs-preview-title' }, createHighlightedFragment(item.title, terms)),
							item.creators.length
								? h('div', { className: 'zgs-preview-authors' }, createHighlightedFragment(item.creators.join(' · '), terms))
								: null
						)
					),
					h('div', { className: 'zgs-preview-scroll' }, sections),
					h('div', { className: 'zgs-preview-actions' },
						h('button', { type: 'button', className: 'zgs-btn zgs-btn-primary', dataset: { action: 'open' } },
							createSvgIcon('open'), h('span', null, primaryLabel), h('kbd', null, '↵')
						),
						h('button', { type: 'button', className: 'zgs-btn zgs-btn-secondary', dataset: { action: 'reveal' } },
							createSvgIcon('locate'), h('span', null, '文库定位'), h('kbd', null, '⌘↵')
						)
					)
				)
			);
			return;
		}

		if (item.kind === 'ann') {
			let badges = [
				h('span', { className: 'zgs-badge' },
					h('span', { className: 'zgs-ann-swatch', style: { background: item.color } }),
					item.annTypeLabel
				),
			];
			if (item.pageLabel) badges.push(h('span', { className: 'zgs-badge' }, `第 ${item.pageLabel} 页`));

			let sections = [];
			if (item.text) {
				sections.push(
					h('div', { className: 'zgs-preview-section' },
						h('div', { className: 'zgs-preview-label' }, '标注摘录'),
						h('blockquote', { className: 'zgs-ann-quote', style: { '--ann-color': item.color } },
							createHighlightedFragment(item.text, terms)
						)
					)
				);
			}
			if (item.comment) {
				sections.push(
					h('div', { className: 'zgs-preview-section' },
						h('div', { className: 'zgs-preview-label' }, '我的评论'),
						h('div', { className: 'zgs-preview-excerpt' }, createHighlightedFragment(item.comment, terms))
					)
				);
			}
			if (item.tags.length) {
				sections.push(
					h('div', { className: 'zgs-preview-section' },
						h('div', { className: 'zgs-preview-label' }, '标签'),
						h('div', { className: 'zgs-chips' }, item.tags.map(t => h('span', { className: 'zgs-chip' }, `# ${t}`)))
					)
				);
			}

			_previewEl.replaceChildren(
				h('div', { className: 'zgs-preview-card' },
					h('div', { className: 'zgs-preview-hero' },
						h('div', { className: 'zgs-preview-doc-icon is-ann', style: { '--ann-color': item.color } },
							createSvgIcon(item.annType === 'image' ? 'area' : 'ann')
						),
						h('div', { className: 'zgs-preview-hero-meta' },
							h('div', { className: 'zgs-badges' }, badges),
							h('div', { className: 'zgs-preview-title' }, item.docTitle)
						)
					),
					h('div', { className: 'zgs-preview-scroll' }, sections),
					h('div', { className: 'zgs-preview-actions' },
						h('button', { type: 'button', className: 'zgs-btn zgs-btn-primary', dataset: { action: 'open' } },
							createSvgIcon('open'), h('span', null, '跳转到此标注'), h('kbd', null, '↵')
						),
						h('button', { type: 'button', className: 'zgs-btn zgs-btn-secondary', dataset: { action: 'reveal' } },
							createSvgIcon('locate'), h('span', null, '定位所属文档'), h('kbd', null, '⌘↵')
						)
					)
				)
			);
			return;
		}

		if (item.kind === 'note') {
			let badges = [h('span', { className: 'zgs-badge is-note' }, item.parentTitle ? '文献笔记' : '独立笔记')];
			if (item.dateModified) badges.push(h('span', { className: 'zgs-badge' }, formatDateShort(item.dateModified)));

			let sections = [
				h('div', { className: 'zgs-preview-section' },
					h('div', { className: 'zgs-preview-label' }, '笔记内容预览'),
					h('div', { className: 'zgs-preview-excerpt is-multiline' },
						createHighlightedFragment(item.plainText.slice(0, 900) || '(空笔记)', terms)
					)
				),
			];
			if (item.tags.length) {
				sections.push(
					h('div', { className: 'zgs-preview-section' },
						h('div', { className: 'zgs-preview-label' }, '标签'),
						h('div', { className: 'zgs-chips' }, item.tags.map(t => h('span', { className: 'zgs-chip' }, `# ${t}`)))
					)
				);
			}

			_previewEl.replaceChildren(
				h('div', { className: 'zgs-preview-card' },
					h('div', { className: 'zgs-preview-hero' },
						h('div', { className: 'zgs-preview-doc-icon is-note' }, createSvgIcon('note')),
						h('div', { className: 'zgs-preview-hero-meta' },
							h('div', { className: 'zgs-badges' }, badges),
							h('div', { className: 'zgs-preview-title' }, createHighlightedFragment(item.title, terms)),
							item.parentTitle ? h('div', { className: 'zgs-preview-authors' }, item.parentTitle) : null
						)
					),
					h('div', { className: 'zgs-preview-scroll' }, sections),
					h('div', { className: 'zgs-preview-actions' },
						h('button', { type: 'button', className: 'zgs-btn zgs-btn-primary', dataset: { action: 'open' } },
							createSvgIcon('open'), h('span', null, '打开编辑笔记'), h('kbd', null, '↵')
						),
						h('button', { type: 'button', className: 'zgs-btn zgs-btn-secondary', dataset: { action: 'reveal' } },
							createSvgIcon('locate'), h('span', null, '独立窗口打开'), h('kbd', null, '⌘↵')
						)
					)
				)
			);
			return;
		}

		// Collection preview
		let sections = [];
		if (item.subcollections?.length) {
			sections.push(
				h('div', { className: 'zgs-preview-section' },
					h('div', { className: 'zgs-preview-label' }, `子分类 (${item.subcollections.length})`),
					h('div', { className: 'zgs-chips' }, item.subcollections.slice(0, 14).map(s => h('span', { className: 'zgs-chip is-col' }, s)))
				)
			);
		}
		_previewEl.replaceChildren(
			h('div', { className: 'zgs-preview-card' },
				h('div', { className: 'zgs-preview-hero' },
					h('div', { className: 'zgs-preview-doc-icon is-col' }, createSvgIcon('folder')),
					h('div', { className: 'zgs-preview-hero-meta' },
						h('div', { className: 'zgs-badges' },
							h('span', { className: 'zgs-badge is-col' }, '分类文件夹'),
							h('span', { className: 'zgs-badge' }, `${item.itemCount} 个条目`)
						),
						h('div', { className: 'zgs-preview-title' }, createHighlightedFragment(item.name, terms)),
						h('div', { className: 'zgs-preview-authors' }, createHighlightedFragment(item.path, terms))
					)
				),
				h('div', { className: 'zgs-preview-scroll' }, sections),
				h('div', { className: 'zgs-preview-actions' },
					h('button', { type: 'button', className: 'zgs-btn zgs-btn-primary', dataset: { action: 'open' } },
						createSvgIcon('open'), h('span', null, '进入该分类'), h('kbd', null, '↵')
					)
				)
			)
		);
	}

	function render() {
		renderTabs();
		_visibleItems = buildVisibleItems();
		let selectable = getSelectableItems();

		if (_selectedIndex >= selectable.length) {
			_selectedIndex = Math.max(0, selectable.length - 1);
		}
		if (_selectedIndex < 0) _selectedIndex = 0;

		let terms = tokenizeQuery(_query);

		if (!selectable.length) {
			_listEl.replaceChildren(
				h('div', { className: 'zgs-empty' },
					h('div', { className: 'zgs-empty-title' }, '没有找到匹配结果'),
					h('div', { className: 'zgs-empty-sub' }, '换个关键词试试，或按 Tab 切换全部分类检索')
				)
			);
			renderPreview(null, terms);
			_statusEl.textContent = '0 条结果';
			return;
		}

		let frag = document.createDocumentFragment();
		let itemCursor = 0;
		for (let entry of _visibleItems) {
			if (entry._section) {
				frag.appendChild(h('div', { className: 'zgs-section-label' }, entry._section));
			}
			else {
				frag.appendChild(buildRowNode(entry, itemCursor, terms));
				itemCursor++;
			}
		}
		_listEl.replaceChildren(frag);
		renderPreview(selectable[_selectedIndex] || null, terms);

		let total = _allResults.doc.length + _allResults.ann.length + _allResults.note.length + _allResults.col.length;
		_statusEl.textContent = _query.trim() ? `共 ${total} 条匹配` : `最近内容 · ${selectable.length} 项`;
		scrollSelectedIntoView();
	}

	function scrollSelectedIntoView() {
		let el = _listEl.querySelector('.zgs-item.is-selected');
		if (el) {
			el.scrollIntoView({ block: 'nearest' });
		}
	}

	function updateSelection(newIdx) {
		let selectable = getSelectableItems();
		if (!selectable.length) return;
		_selectedIndex = (newIdx + selectable.length) % selectable.length;
		let prev = _listEl.querySelector('.zgs-item.is-selected');
		if (prev) {
			prev.classList.remove('is-selected');
			prev.setAttribute('aria-selected', 'false');
		}
		let next = _listEl.querySelector(`.zgs-item[data-index="${_selectedIndex}"]`);
		if (next) {
			next.classList.add('is-selected');
			next.setAttribute('aria-selected', 'true');
		}
		renderPreview(selectable[_selectedIndex], tokenizeQuery(_query));
		scrollSelectedIntoView();
	}

	async function activateItem(item, { reveal = false } = {}) {
		if (!item) return;
		close();

		try {
			if (item.kind === 'doc') {
				if (!reveal && item.canRead && item.attachmentID) {
					let reader = await Zotero.Reader.open(item.attachmentID);
					if (reader?.tabID) {
						Zotero_Tabs.select(reader.tabID);
					}
				}
				else {
					Zotero_Tabs.select('zotero-pane');
					await ZoteroPane.selectItem(item.id, true);
				}
				return;
			}

			if (item.kind === 'ann') {
				if (reveal) {
					Zotero_Tabs.select('zotero-pane');
					await ZoteroPane.selectItem(item.parentDocID || item.attachmentID || item.id, true);
					return;
				}
				if (item.attachmentID) {
					let reader = await Zotero.Reader.open(item.attachmentID, { annotationID: item.key });
					if (reader) {
						await reader._initPromise;
						reader.navigate({ annotationID: item.key });
					}
				}
				return;
			}

			if (item.kind === 'note') {
				if (reveal && ZoteroPane.openNoteWindow) {
					ZoteroPane.openNoteWindow(item.id);
				}
				else {
					Zotero_Tabs.select('zotero-pane');
					await ZoteroPane.selectItem(item.id, true);
				}
				return;
			}

			if (item.kind === 'col') {
				Zotero_Tabs.select('zotero-pane');
				await ZoteroPane.collectionsView?.selectByID('C' + item.id);
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
	}

	function scheduleSearch(immediate = false) {
		clearTimeout(_debounceTimer);
		let delay = immediate ? 0 : 75;
		_debounceTimer = setTimeout(async () => {
			let gen = ++_searchGeneration;
			_spinnerEl?.classList.add('is-loading');
			try {
				let res = await executeGlobalSearch(_query, gen);
				if (gen !== _searchGeneration || !res) return;
				_allResults = res;
				_selectedIndex = 0;
				render();
			}
			catch (e) {
				Zotero.logError(e);
			}
			finally {
				if (gen === _searchGeneration) {
					_spinnerEl?.classList.remove('is-loading');
				}
			}
		}, delay);
	}

	function mountDOM() {
		_rootEl = document.getElementById('zotero-global-search-root');
		if (!_rootEl) return false;
		if (_rootEl.dataset.mounted === 'true') return true;

		let backdrop = h('div', { className: 'zgs-backdrop', dataset: { close: 'true' } });
		_inputEl = h('input', {
			type: 'text',
			className: 'zgs-input',
			autocomplete: 'off',
			spellcheck: 'false',
			placeholder: '搜索文档、全文内容、笔记、标注或分类…',
		});
		_spinnerEl = h('span', { className: 'zgs-spinner', 'aria-hidden': 'true' });
		_clearBtn = h('button', { type: 'button', className: 'zgs-clear-btn', title: '清空', hidden: true }, createSvgIcon('clear'));
		_tabsEl = h('div', { className: 'zgs-tabs', role: 'tablist' });
		_listEl = h('div', { className: 'zgs-list', role: 'listbox' });
		_previewEl = h('div', { className: 'zgs-preview' });
		_statusEl = h('div', { className: 'zgs-status' });

		let modal = h('div', { className: 'zgs-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '全局搜索' },
			h('div', { className: 'zgs-header' },
				h('span', { className: 'zgs-search-icon' }, createSvgIcon('search')),
				_inputEl,
				_spinnerEl,
				_clearBtn,
				h('kbd', { className: 'zgs-esc-badge' }, 'ESC')
			),
			_tabsEl,
			h('div', { className: 'zgs-body' }, _listEl, _previewEl),
			h('div', { className: 'zgs-footer' },
				h('div', { className: 'zgs-hints' },
					h('span', null, h('kbd', null, '↑'), h('kbd', null, '↓'), ' 选择'),
					h('span', null, h('kbd', null, '↵'), ' 直接打开'),
					h('span', null, h('kbd', null, '⌘'), h('kbd', null, '↵'), ' 文库定位'),
					h('span', null, h('kbd', null, 'Tab'), ' 切换分类')
				),
				_statusEl
			)
		);

		_rootEl.replaceChildren(backdrop, modal);

		_rootEl.addEventListener('mousedown', (e) => {
			if (e.target?.dataset?.close === 'true') {
				e.preventDefault();
				close();
			}
		});

		_inputEl.addEventListener('input', () => {
			_query = _inputEl.value;
			if (_query.length) _clearBtn.removeAttribute('hidden');
			else _clearBtn.setAttribute('hidden', 'hidden');
			scheduleSearch(false);
		});

		_clearBtn.addEventListener('click', () => {
			_query = '';
			_inputEl.value = '';
			_clearBtn.setAttribute('hidden', 'hidden');
			_inputEl.focus();
			scheduleSearch(true);
		});

		_tabsEl.addEventListener('click', (e) => {
			let btn = e.target.closest('.zgs-tab');
			if (!btn) return;
			_activeCategory = btn.dataset.cat;
			_selectedIndex = 0;
			render();
			_inputEl.focus();
		});

		_listEl.addEventListener('mousemove', (e) => {
			let row = e.target.closest('.zgs-item');
			if (!row) return;
			let idx = parseInt(row.dataset.index, 10);
			if (!Number.isNaN(idx) && idx !== _selectedIndex) {
				updateSelection(idx);
			}
		});

		_listEl.addEventListener('click', (e) => {
			let row = e.target.closest('.zgs-item');
			if (!row) return;
			let idx = parseInt(row.dataset.index, 10);
			let selectable = getSelectableItems();
			if (!Number.isNaN(idx) && selectable[idx]) {
				let reveal = Zotero.isMac ? e.metaKey : e.ctrlKey;
				activateItem(selectable[idx], { reveal });
			}
		});

		_previewEl.addEventListener('click', (e) => {
			let btn = e.target.closest('[data-action]');
			if (!btn) return;
			let selectable = getSelectableItems();
			let current = selectable[_selectedIndex];
			if (!current) return;
			activateItem(current, { reveal: btn.dataset.action === 'reveal' });
		});

		_rootEl.addEventListener('keydown', (e) => {
			if (!_isOpen) return;
			let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;

			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				close();
				return;
			}
			if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
				e.preventDefault();
				e.stopPropagation();
				updateSelection(_selectedIndex + 1);
				return;
			}
			if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
				e.preventDefault();
				e.stopPropagation();
				updateSelection(_selectedIndex - 1);
				return;
			}
			if (e.key === 'Tab') {
				e.preventDefault();
				e.stopPropagation();
				let curIdx = CATEGORIES.findIndex(c => c.id === _activeCategory);
				let nextIdx = (curIdx + (e.shiftKey ? -1 : 1) + CATEGORIES.length) % CATEGORIES.length;
				_activeCategory = CATEGORIES[nextIdx].id;
				_selectedIndex = 0;
				render();
				return;
			}
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				e.stopPropagation();
				let selectable = getSelectableItems();
				if (selectable[_selectedIndex]) {
					activateItem(selectable[_selectedIndex], { reveal: mod });
				}
			}
		}, true);

		_rootEl.dataset.mounted = 'true';
		return true;
	}

	function open(initialQuery = null) {
		if (!mountDOM()) return;
		_previousFocus = document.activeElement;
		_isOpen = true;
		_activeCategory = 'all';
		_selectedIndex = 0;
		if (typeof initialQuery === 'string') {
			_query = initialQuery;
			_inputEl.value = initialQuery;
		}
		else {
			_query = '';
			_inputEl.value = '';
		}
		if (_query.length) _clearBtn.removeAttribute('hidden');
		else _clearBtn.setAttribute('hidden', 'hidden');

		_rootEl.removeAttribute('hidden');
		_rootEl.classList.remove('is-open');
		void _rootEl.offsetWidth;
		_rootEl.classList.add('is-open');

		scheduleSearch(true);
		setTimeout(() => {
			_inputEl?.focus();
			_inputEl?.select();
		}, 15);
	}

	function close() {
		if (!_isOpen || !_rootEl) return;
		_isOpen = false;
		clearTimeout(_debounceTimer);
		_searchGeneration++;
		_rootEl.classList.remove('is-open');
		_rootEl.setAttribute('hidden', 'hidden');
		try {
			if (_previousFocus && typeof _previousFocus.focus === 'function' && document.contains(_previousFocus)) {
				_previousFocus.focus();
			}
		}
		catch (_) {}
		_previousFocus = null;
	}

	function toggle() {
		let now = Date.now();
		if (now - _lastToggleAt < 140) return;
		_lastToggleAt = now;
		if (_isOpen) close();
		else open();
	}

	function init() {
		if (_initialized) return;
		_initialized = true;

		window.addEventListener('keydown', (e) => {
			let mod = Zotero.isMac ? e.metaKey : e.ctrlKey;
			if (mod && !e.altKey && !e.shiftKey && (e.code === 'KeyK' || e.key?.toLowerCase() === 'k')) {
				e.preventDefault();
				e.stopPropagation();
				toggle();
			}
		}, true);
	}

	if (document.readyState === 'loading') {
		window.addEventListener('DOMContentLoaded', init, { once: true });
	}
	else {
		init();
	}

	return {
		init,
		open,
		close,
		toggle,
		get isOpen() { return _isOpen; },
	};
})();
