/* global Zotero, Services, Cc, Ci, IOUtils, PathUtils, crypto */
'use strict';

(function () {
	const BRIDGE_VERSION = '1.1.0';
	const REGISTERED_PATHS = [];

	const COLOR_NAME_TO_HEX = {
		yellow: '#ffd400',
		red: '#ff6666',
		green: '#5fb236',
		blue: '#2ea8e5',
		purple: '#a28ae5',
		magenta: '#e56eee',
		orange: '#f19837',
		gray: '#aaaaaa',
		grey: '#aaaaaa',
	};

	const COLOR_HEX_TO_NAME = Object.fromEntries(
		Object.entries(COLOR_NAME_TO_HEX)
			.filter(([name]) => name !== 'grey')
			.map(([name, hex]) => [hex.toLowerCase(), name])
	);

	let _token = null;
	let _libraryWriteQueue = Promise.resolve();

	function withLibraryWriteLock(fn) {
		let run = _libraryWriteQueue.then(() => fn());
		_libraryWriteQueue = run.catch(() => {});
		return run;
	}

	async function resolveZoteroDocs(rawDocs) {
		let docs = [];
		if (!Array.isArray(rawDocs)) return docs;
		for (let raw of rawDocs) {
			let k = String(typeof raw === 'string' ? raw : (raw?.key || '')).trim();
			if (!k) continue;
			let item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, k);
			if (item && !item.deleted) {
				let owner = (item.parentItem && !item.parentItem.deleted) ? item.parentItem : item;
				let format = owner.isNote?.() ? 'NOTE' : 'DOC';
				if (!owner.isNote?.()) {
					let att = owner.isAttachment?.() ? owner : (await owner.getBestAttachment?.());
					if (att?.isPDFAttachment?.()) format = 'PDF';
					else if (att?.isEPUBAttachment?.()) format = 'EPUB';
				}
				let docTitle = owner.isNote?.() ? (owner.getNoteTitle?.() || owner.key) : (owner.getField?.('title') || owner.key);
				docs.push({ key: owner.key, title: docTitle, format, path: '' });
			}
			else {
				docs.push({
					key: k,
					title: typeof raw === 'object' && raw?.title ? raw.title : k,
					format: typeof raw === 'object' && raw?.format ? raw.format : 'DOC',
					path: '',
				});
			}
		}
		return docs;
	}

	function jsonResponse(status, payload) {
		return [status, 'application/json; charset=utf-8', JSON.stringify(payload)];
	}

	function resolveColor(input) {
		if (!input) return '#ffd400';
		let s = String(input).trim().toLowerCase();
		if (COLOR_NAME_TO_HEX[s]) return COLOR_NAME_TO_HEX[s];
		if (/^#[0-9a-f]{6}$/i.test(s)) return s;
		throw new Error(`Invalid color "${input}". Use yellow/red/green/blue/purple/magenta/orange/gray or #rrggbb.`);
	}

	function colorName(hex) {
		if (!hex) return null;
		return COLOR_HEX_TO_NAME[String(hex).toLowerCase()] || hex;
	}

	function getUserLibraryID() {
		return Zotero.Libraries.userLibraryID;
	}

	async function ensureToken() {
		let homeDir = Services.dirsvc.get('Home', Ci.nsIFile).path;
		let configDir = PathUtils.join(homeDir, '.config', 'zmind');
		let tokenPath = PathUtils.join(configDir, 'token');

		try {
			if (await IOUtils.exists(tokenPath)) {
				let existing = (await IOUtils.readUTF8(tokenPath)).trim();
				if (existing.length >= 16) {
					_token = existing;
					return _token;
				}
			}
		}
		catch (e) {
			Zotero.debug('MindBridge: failed reading existing token: ' + e.message);
		}

		let bytes = new Uint8Array(32);
		crypto.getRandomValues(bytes);
		let token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

		await IOUtils.makeDirectory(configDir, { ignoreExisting: true, createAncestors: true });
		await IOUtils.writeUTF8(tokenPath, token + '\n', { tmpPath: tokenPath + '.tmp' });
		try {
			await IOUtils.setPermissions(configDir, 0o700);
			await IOUtils.setPermissions(tokenPath, 0o600);
		}
		catch (e) {
			Zotero.debug('MindBridge: setPermissions skipped: ' + e.message);
		}
		_token = token;
		return _token;
	}

	function checkAuth(request) {
		if (!_token) return false;
		let provided = request.headers['x-zmind-token'];
		return typeof provided === 'string' && provided.trim() === _token;
	}

	function escapeHtml(str) {
		return String(str)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	function formatInlineMarkdown(text) {
		let out = escapeHtml(text);
		out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
		out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
		out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
		out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|zotero:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
		return out;
	}

	function markdownToHtml(md) {
		if (!md) return '';
		let lines = String(md).replace(/\r\n/g, '\n').split('\n');
		let html = [];
		let inCode = false;
		let codeLines = [];
		let listType = null;

		const closeList = () => {
			if (listType) {
				html.push(`</${listType}>`);
				listType = null;
			}
		};

		for (let line of lines) {
			if (line.trim().startsWith('```')) {
				closeList();
				if (inCode) {
					html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
					codeLines = [];
					inCode = false;
				}
				else {
					inCode = true;
				}
				continue;
			}
			if (inCode) {
				codeLines.push(line);
				continue;
			}

			let headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
			if (headingMatch) {
				closeList();
				let level = headingMatch[1].length;
				html.push(`<h${level}>${formatInlineMarkdown(headingMatch[2].trim())}</h${level}>`);
				continue;
			}

			let ulMatch = line.match(/^\s*[-*+]\s+(.*)$/);
			if (ulMatch) {
				if (listType !== 'ul') {
					closeList();
					listType = 'ul';
					html.push('<ul>');
				}
				html.push(`<li>${formatInlineMarkdown(ulMatch[1])}</li>`);
				continue;
			}

			let olMatch = line.match(/^\s*\d+\.\s+(.*)$/);
			if (olMatch) {
				if (listType !== 'ol') {
					closeList();
					listType = 'ol';
					html.push('<ol>');
				}
				html.push(`<li>${formatInlineMarkdown(olMatch[1])}</li>`);
				continue;
			}

			let bqMatch = line.match(/^>\s?(.*)$/);
			if (bqMatch) {
				closeList();
				html.push(`<blockquote><p>${formatInlineMarkdown(bqMatch[1])}</p></blockquote>`);
				continue;
			}

			if (!line.trim()) {
				closeList();
				continue;
			}

			closeList();
			html.push(`<p>${formatInlineMarkdown(line)}</p>`);
		}

		if (inCode) {
			html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
		}
		closeList();
		return html.join('\n');
	}

	function htmlToText(html) {
		if (!html) return '';
		let s = String(html);
		s = s.replace(/<br\s*\/?>/gi, '\n');
		s = s.replace(/<\/(p|div|h[1-6]|li|blockquote|pre|tr)>/gi, '\n');
		s = s.replace(/<li[^>]*>/gi, '- ');
		s = s.replace(/<h1[^>]*>/gi, '# ');
		s = s.replace(/<h2[^>]*>/gi, '## ');
		s = s.replace(/<h3[^>]*>/gi, '### ');
		s = s.replace(/<[^>]+>/g, '');
		s = s
			.replace(/&nbsp;/g, ' ')
			.replace(/&amp;/g, '&')
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'");
		return s.replace(/\n{3,}/g, '\n\n').trim();
	}

	function computeCollectionPath(col, byID) {
		let parts = [col.name];
		let cur = col;
		let guard = 0;
		while (cur.parentID && guard++ < 20) {
			let parent = byID ? byID.get(cur.parentID) : Zotero.Collections.get(cur.parentID);
			if (!parent) break;
			parts.unshift(parent.name);
			cur = parent;
		}
		return parts.join('/');
	}

	function buildCollectionList(libraryID = getUserLibraryID()) {
		let cols = Zotero.Collections.getByLibrary(libraryID, true) || [];
		let byID = new Map(cols.map(c => [c.id, c]));

		return cols.map(c => ({
			id: c.id,
			key: c.key,
			name: c.name,
			parentKey: c.parentID && byID.has(c.parentID) ? byID.get(c.parentID).key : null,
			path: computeCollectionPath(c, byID),
			itemCount: c.getChildItems(true).length,
		})).sort((a, b) => a.path.localeCompare(b.path));
	}

	function resolveCollection(keyOrPath, libraryID = getUserLibraryID()) {
		if (!keyOrPath) return null;
		let query = String(keyOrPath).trim();
		if (!query) return null;

		// Fast path: O(1) direct key lookup without scanning library or item counts
		if (/^[A-Z0-9]{8}$/.test(query)) {
			let direct = Zotero.Collections.getByLibraryAndKey(libraryID, query);
			if (direct && !direct.deleted) return direct;
		}

		let cols = (Zotero.Collections.getByLibrary(libraryID, true) || []).filter(c => c && !c.deleted);
		let byID = new Map(cols.map(c => [c.id, c]));

		let byKey = cols.find(c => c.key === query);
		if (byKey) return byKey;

		let lower = query.toLowerCase();
		let byPath = cols.find(c => computeCollectionPath(c, byID).toLowerCase() === lower);
		if (byPath) return byPath;

		let byName = cols.filter(c => c.name.toLowerCase() === lower);
		if (byName.length === 1) return byName[0];
		if (byName.length > 1) {
			throw new Error(`Ambiguous collection name "${query}". Matches: ${byName.map(c => computeCollectionPath(c, byID)).join(', ')}`);
		}
		throw new Error(`Collection not found: "${query}"`);
	}

	function serializeCollectionByID(colID, libraryID = getUserLibraryID()) {
		let col = Zotero.Collections.get(colID);
		if (!col) return null;
		let parent = col.parentID ? Zotero.Collections.get(col.parentID) : null;
		return {
			id: col.id,
			key: col.key,
			name: col.name,
			parentKey: parent ? parent.key : (col.parentKey || null),
			path: computeCollectionPath(col, null),
			itemCount: col.getChildItems(true).length,
		};
	}

	function findChildCollectionByName(name, parentID, libraryID = getUserLibraryID()) {
		let cols = Zotero.Collections.getByLibrary(libraryID, true) || [];
		let targetLower = String(name).trim().toLowerCase();
		let normalizedParent = parentID || null;
		return cols.find(c => !c.deleted && (c.parentID || null) === normalizedParent && c.name.trim().toLowerCase() === targetLower) || null;
	}

	function parseCreatorsInput(creatorsInput, itemTypeID) {
		if (!creatorsInput) return [];
		let list = Array.isArray(creatorsInput)
			? creatorsInput
			: String(creatorsInput).split(';').map(s => s.trim()).filter(Boolean);

		let primaryCreatorTypeID = Zotero.CreatorTypes.getPrimaryIDForType(itemTypeID);
		let defaultCreatorType = primaryCreatorTypeID ? Zotero.CreatorTypes.getName(primaryCreatorTypeID) : 'author';

		return list.map(entry => {
			if (entry && typeof entry === 'object') {
				let creatorType = entry.creatorType || defaultCreatorType;
				if (entry.name) {
					return { name: String(entry.name).trim(), fieldMode: 1, creatorType };
				}
				return {
					firstName: String(entry.firstName || '').trim(),
					lastName: String(entry.lastName || '').trim(),
					creatorType,
				};
			}
			let s = String(entry || '').trim();
			if (!s) return null;
			if (s.includes(',')) {
				let [lastName, ...rest] = s.split(',');
				return {
					lastName: lastName.trim(),
					firstName: rest.join(',').trim(),
					creatorType: defaultCreatorType,
				};
			}
			// For Latin "First Last" names, split last token as lastName; otherwise store as single-field name
			let parts = s.split(/\s+/);
			if (parts.length >= 2 && /^[\x20-\x7E\u00C0-\u024F.-]+$/.test(s)) {
				return {
					firstName: parts.slice(0, -1).join(' '),
					lastName: parts[parts.length - 1],
					creatorType: defaultCreatorType,
				};
			}
			return {
				name: s,
				fieldMode: 1,
				creatorType: defaultCreatorType,
			};
		}).filter(Boolean);
	}

	async function listLibraryTags(libraryID = getUserLibraryID(), { query = '', coloredOnly = false, includeOrphans = false } = {}) {
		let sql = `SELECT t.tagID AS tagID, t.name AS name,
				COUNT(DISTINCT CASE
					WHEN i.itemID IS NOT NULL AND di.itemID IS NULL THEN it.itemID
					ELSE NULL
				END) AS itemCount
			FROM tags t
			LEFT JOIN itemTags it ON it.tagID = t.tagID
			LEFT JOIN items i ON i.itemID = it.itemID AND i.libraryID = ?
			LEFT JOIN deletedItems di ON di.itemID = i.itemID
			GROUP BY t.tagID`;
		let rows = await Zotero.DB.queryAsync(sql, [libraryID]) || [];
		let colorsMap = Zotero.Tags.getColors(libraryID);
		let byName = new Map();

		for (let row of rows) {
			let name = String(row.name || '').normalize();
			if (!name) continue;
			let count = parseInt(row.itemCount, 10) || 0;
			let colorInfo = colorsMap.get(name) || null;
			if (!includeOrphans && count === 0 && !colorInfo) continue;
			byName.set(name, {
				id: row.tagID,
				name,
				itemCount: count,
				color: colorInfo ? colorInfo.color : null,
				colorName: colorInfo ? colorName(colorInfo.color) : null,
				position: colorInfo ? colorInfo.position + 1 : null,
			});
		}

		// Ensure colored tags with 0 items (not in tags table yet) are also included
		for (let [name, colorInfo] of colorsMap.entries()) {
			if (!byName.has(name)) {
				byName.set(name, {
					id: Zotero.Tags.getID(name) || null,
					name,
					itemCount: 0,
					color: colorInfo.color,
					colorName: colorName(colorInfo.color),
					position: colorInfo.position + 1,
				});
			}
		}

		let result = Array.from(byName.values());
		if (coloredOnly) {
			result = result.filter(t => !!t.color);
		}
		if (query && String(query).trim()) {
			let q = String(query).trim().toLowerCase();
			result = result.filter(t => t.name.toLowerCase().includes(q));
		}

		result.sort((a, b) => {
			if (a.position !== null && b.position !== null) return a.position - b.position;
			if (a.position !== null) return -1;
			if (b.position !== null) return 1;
			return a.name.localeCompare(b.name);
		});
		return result;
	}

	function serializeSavedSearch(s) {
		let conditions = [];
		try {
			let raw = s.getConditions ? s.getConditions() : {};
			conditions = Object.values(raw).map(c => ({
				condition: c.condition,
				operator: c.operator,
				value: c.value,
			}));
		}
		catch (_) {}
		return {
			id: s.id,
			key: s.key,
			name: s.name,
			conditions,
		};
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

	async function serializeItemSummary(item, collectionPathByID = null) {
		let isAttachment = item.isAttachment();
		let isNote = item.isNote();
		let isAnnotation = item.isAnnotation();

		let attachments = [];
		let notes = [];
		let annotationCount = 0;

		if (!isAttachment && !isNote && !isAnnotation) {
			let attIDs = item.getAttachments();
			for (let id of attIDs) {
				let att = Zotero.Items.get(id);
				if (!att || att.deleted) continue;
				let filePath = null;
				try {
					filePath = await att.getFilePathAsync();
				}
				catch (_) {}
				let annCount = att.getAnnotations().length;
				annotationCount += annCount;
				attachments.push({
					key: att.key,
					title: att.getField('title') || '',
					contentType: att.attachmentContentType || '',
					filePath,
					annotationCount: annCount,
				});
			}
			let noteIDs = item.getNotes();
			for (let id of noteIDs) {
				let n = Zotero.Items.get(id);
				if (!n || n.deleted) continue;
				notes.push({
					key: n.key,
					title: n.getNoteTitle() || '',
				});
			}
		}
		else if (isAttachment) {
			annotationCount = item.getAnnotations().length;
		}

		let primaryAtt = attachments.find(a => a.contentType === 'application/pdf')
			|| attachments.find(a => a.contentType === 'application/epub+zip')
			|| attachments[0]
			|| null;

		let filePath = primaryAtt?.filePath || null;
		if (isAttachment) {
			try {
				filePath = await item.getFilePathAsync();
			}
			catch (_) {}
		}

		let collections = [];
		try {
			let colIDs = item.getCollections();
			collections = colIDs.map(id => {
				if (collectionPathByID && collectionPathByID.has(id)) {
					return collectionPathByID.get(id);
				}
				let c = Zotero.Collections.get(id);
				return c ? c.name : String(id);
			});
		}
		catch (_) {}

		return {
			key: item.key,
			itemType: item.itemType,
			title: isNote ? (item.getNoteTitle() || '') : (item.getField('title') || ''),
			creators: formatCreators(item),
			date: !isNote && !isAnnotation ? (item.getField('date') || '') : '',
			parentKey: item.parentItem ? item.parentItem.key : null,
			tags: item.getTags().map(t => t.tag),
			collections,
			primaryAttachmentKey: primaryAtt?.key || (isAttachment ? item.key : null),
			filePath,
			attachmentCount: attachments.length,
			annotationCount,
			noteCount: notes.length,
			dateModified: item.dateModified,
		};
	}

	function serializeAnnotation(item) {
		let position = null;
		try {
			position = item.annotationPosition ? JSON.parse(item.annotationPosition) : null;
		}
		catch (_) {}
		let pageIndex = typeof position?.pageIndex === 'number' ? position.pageIndex : null;
		return {
			key: item.key,
			parentKey: item.parentItem ? item.parentItem.key : null,
			type: item.annotationType,
			color: item.annotationColor || '',
			colorName: colorName(item.annotationColor),
			pageLabel: item.annotationPageLabel || (pageIndex !== null ? String(pageIndex + 1) : ''),
			pageIndex,
			sortIndex: item.annotationSortIndex || '',
			text: item.annotationText || '',
			comment: item.annotationComment || '',
			authorName: item.annotationAuthorName || '',
			tags: item.getTags().map(t => t.tag),
			position,
			dateModified: item.dateModified,
		};
	}

	function getOpenReaders() {
		let mainWin = Zotero.getMainWindow();
		let selectedTabID = mainWin?.Zotero_Tabs?.selectedID || null;
		let readers = (Zotero.Reader?._readers || []).filter(r => !r._isTabClosed && !r._isUninitialized);
		return readers.map(r => {
			let att = r._item || Zotero.Items.get(r.itemID);
			let parent = att?.parentItem || null;
			let state = r._internalReader?._state || null;
			let stats = state ? (state.primary ? state.primaryViewStats : state.secondaryViewStats) : null;
			let currentPage = null;
			try {
				currentPage = r.getCurrentPage?.() || null;
			}
			catch (_) {}

			let selectionText = null;
			try {
				let iframeWin = r._iframeWindow;
				let primaryIframe = iframeWin?.document?.querySelector('#primary-view iframe');
				let sel = primaryIframe?.contentWindow?.getSelection?.()?.toString?.()
					|| iframeWin?.getSelection?.()?.toString?.()
					|| '';
				if (sel && sel.trim()) {
					selectionText = sel.trim();
				}
			}
			catch (_) {}

			let filePath = null;
			try {
				filePath = att?.getFilePath?.() || null;
			}
			catch (_) {}

			return {
				tabID: r.tabID || null,
				active: !!(selectedTabID && r.tabID === selectedTabID),
				type: r.type || att?.attachmentReaderType || null,
				itemKey: att?.key || null,
				parentItemKey: parent?.key || null,
				title: r._title || parent?.getField('title') || att?.getField('title') || '',
				currentPage,
				pageIndex: typeof stats?.pageIndex === 'number' ? stats.pageIndex : null,
				pagesCount: typeof stats?.pagesCount === 'number' ? stats.pagesCount : null,
				selectedAnnotationIDs: Array.isArray(state?.selectedAnnotationIDs) ? [...state.selectedAnnotationIDs] : [],
				annotationCount: att ? att.getAnnotations().length : 0,
				selectionText,
				filePath,
				_reader: r,
				_attachment: att,
			};
		});
	}

	function getActiveReaderInfo() {
		let list = getOpenReaders();
		return list.find(r => r.active) || list[list.length - 1] || null;
	}

	const ZOTERO_KEY_RE = /^[A-Z0-9]{8}$/i;
	const INVALID_KEY_LITERALS = new Set(['none', 'null', 'undefined', 'nan', 'false', 'true']);

	function assertExplicitItemKey(rawKey, { body = null, fieldName = 'key', allowActive = false } = {}) {
		let hasRaw = rawKey !== undefined && rawKey !== null && String(rawKey).trim() !== '';
		if (!hasRaw) {
			if (body && typeof body === 'object') {
				for (let alias of ['itemKey', 'attachmentKey', 'docKey', 'targetKey']) {
					if (alias !== fieldName && body[alias] !== undefined) {
						throw new Error(
							`Invalid request: "${fieldName}" is required (received "${alias}"=${JSON.stringify(body[alias])} instead). Active-tab fallback is disabled for write endpoints.`
						);
					}
				}
			}
			if (allowActive && body?.useActive === true && !body?.position) {
				return null;
			}
			throw new Error(
				`Invalid request: explicit 8-character Zotero "${fieldName}" is required (active-tab fallback is disabled for write endpoints).`
			);
		}
		let normalized = String(rawKey).trim();
		if (INVALID_KEY_LITERALS.has(normalized.toLowerCase()) || !ZOTERO_KEY_RE.test(normalized)) {
			throw new Error(
				`Invalid Zotero "${fieldName}": ${JSON.stringify(rawKey)} (expected an 8-character Zotero key).`
			);
		}
		return normalized.toUpperCase();
	}

	function getAttachmentDisplayTitle(att) {
		return String(
			att?.parentItem?.getField?.('title')
			|| att?.getField?.('title')
			|| att?.attachmentFilename
			|| att?.key
			|| ''
		).trim();
	}

	function normalizeAnnotationSpec(spec, { requirePositionForGeometric = false, indexLabel = '' } = {}) {
		let {
			type = 'note',
			page = 1,
			pageIndex = null,
			pageLabel = null,
			text = '',
			comment = '',
			color = 'yellow',
			tags = [],
			position = null,
			sortIndex = null,
		} = spec || {};

		let resolvedType = ['highlight', 'underline', 'note', 'text', 'image'].includes(type) ? type : 'note';
		let resolvedColor = resolveColor(color);
		let resolvedPageIndex = null;
		if (position && typeof position === 'object' && typeof position.pageIndex === 'number' && Number.isFinite(position.pageIndex)) {
			resolvedPageIndex = Math.max(0, Math.floor(position.pageIndex));
		}
		else if (typeof pageIndex === 'number' && Number.isFinite(pageIndex)) {
			resolvedPageIndex = Math.max(0, Math.floor(pageIndex));
		}
		else {
			resolvedPageIndex = Math.max(0, (parseInt(page, 10) || 1) - 1);
		}

		let resolvedPosition = null;
		if (position !== null && position !== undefined) {
			if (typeof position !== 'object' || Array.isArray(position)) {
				throw new Error(`Invalid annotation${indexLabel}: position must be an object with pageIndex and rects.`);
			}
			if (!Array.isArray(position.rects) || position.rects.length === 0) {
				throw new Error(`Invalid annotation${indexLabel}: position.rects must be a non-empty array of [x0, y0, x1, y1].`);
			}
			let normalizedRects = position.rects.map((r, rIdx) => {
				if (!Array.isArray(r) || r.length !== 4 || r.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
					throw new Error(`Invalid annotation${indexLabel}: position.rects[${rIdx}] must be 4 finite numbers [x0, y0, x1, y1].`);
				}
				let [x0, y0, x1, y1] = r;
				if (x1 < x0 || y1 < y0) {
					throw new Error(`Invalid annotation${indexLabel}: position.rects[${rIdx}] has inverted bounds (${JSON.stringify(r)}).`);
				}
				return [x0, y0, x1, y1];
			});
			resolvedPosition = {
				...position,
				pageIndex: resolvedPageIndex,
				rects: normalizedRects,
			};
		}
		else if (requirePositionForGeometric && ['highlight', 'underline', 'image'].includes(resolvedType)) {
			throw new Error(`Invalid annotation${indexLabel}: type "${resolvedType}" requires explicit position.rects.`);
		}
		else {
			// Default anchor near upper-right margin for note annotations, or top reading band for highlight
			resolvedPosition = {
				pageIndex: resolvedPageIndex,
				rects: resolvedType === 'note'
					? [[540, 740, 562, 762]]
					: [[72, 720, 540, 740]],
			};
		}

		let resolvedPageLabel = pageLabel !== null && pageLabel !== undefined && String(pageLabel).trim() !== ''
			? String(pageLabel)
			: String(resolvedPageIndex + 1);
		let resolvedSortIndex = sortIndex && String(sortIndex).trim()
			? String(sortIndex).trim()
			: `${String(resolvedPageIndex).padStart(5, '0')}|000000|00000`;

		return {
			type: resolvedType,
			color: resolvedColor,
			text: ['highlight', 'underline'].includes(resolvedType) ? String(text || '') : '',
			comment: String(comment || ''),
			pageLabel: resolvedPageLabel,
			sortIndex: resolvedSortIndex,
			position: resolvedPosition,
			tags: (Array.isArray(tags) ? tags : []).filter(Boolean).map(t => ({ name: String(t).trim() })),
		};
	}

	async function resolveTargetAttachment(keyOrNull, libraryID = getUserLibraryID()) {
		if (!keyOrNull) {
			let active = getActiveReaderInfo();
			if (!active || !active._attachment) {
				throw new Error('No item key provided and no active Reader tab is open.');
			}
			return active._attachment;
		}
		let item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, keyOrNull);
		if (!item) {
			throw new Error(`Item not found: ${keyOrNull}`);
		}
		if (item.isAttachment()) {
			return item;
		}
		if (item.isAnnotation()) {
			if (!item.parentItem) {
				throw new Error(`Annotation ${keyOrNull} has no parent attachment.`);
			}
			return item.parentItem;
		}
		let best = await item.getBestAttachment();
		if (best && !best.deleted) {
			return best;
		}
		let attIDs = item.getAttachments();
		for (let id of attIDs) {
			let att = Zotero.Items.get(id);
			if (att && !att.deleted && att.isFileAttachment()) {
				return att;
			}
		}
		throw new Error(`Item ${keyOrNull} has no file attachment.`);
	}

	async function resolveTargetAttachmentsForList(keyOrNull, libraryID = getUserLibraryID()) {
		if (!keyOrNull) {
			let att = await resolveTargetAttachment(null, libraryID);
			return [att];
		}
		let item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, keyOrNull);
		if (!item) {
			throw new Error(`Item not found: ${keyOrNull}`);
		}
		if (item.isAttachment()) {
			return [item];
		}
		let atts = [];
		for (let id of item.getAttachments()) {
			let att = Zotero.Items.get(id);
			if (att && !att.deleted && (att.isPDFAttachment() || att.isEPUBAttachment() || att.isSnapshotAttachment() || att.getAnnotations().length > 0)) {
				atts.push(att);
			}
		}
		return atts;
	}

	function stripInternalReaderFields(info) {
		if (!info) return null;
		let copy = { ...info };
		delete copy._reader;
		delete copy._attachment;
		return copy;
	}

	// ---- Endpoint Handlers ----

	const HANDLERS = {
		'GET /mind/ping': async () => ({
			ok: true,
			bridgeVersion: BRIDGE_VERSION,
			zoteroVersion: Zotero.version,
			libraryID: getUserLibraryID(),
		}),

		'GET /mind/context': async () => {
			let mainWin = Zotero.getMainWindow();
			let pane = mainWin?.ZoteroPane || null;
			let selectedCollection = null;
			let selectedItems = [];

			if (pane) {
				try {
					let col = pane.getSelectedCollection();
					if (col) {
						let cols = buildCollectionList(col.libraryID);
						let found = cols.find(c => c.id === col.id);
						selectedCollection = found || { key: col.key, name: col.name, path: col.name };
					}
				}
				catch (_) {}

				try {
					let items = pane.getSelectedItems() || [];
					selectedItems = items.slice(0, 20).map(item => ({
						key: item.key,
						itemType: item.itemType,
						title: item.isNote() ? (item.getNoteTitle() || '') : (item.getField('title') || ''),
						creators: formatCreators(item),
						date: !item.isNote() && !item.isAnnotation() ? (item.getField('date') || '') : '',
					}));
				}
				catch (_) {}
			}

			let openReaders = getOpenReaders().map(stripInternalReaderFields);
			let activeReader = openReaders.find(r => r.active) || null;
			let selectedTabID = mainWin?.Zotero_Tabs?.selectedID || null;

			return {
				ok: true,
				selectedTabID,
				activeReader,
				openReaders,
				selectedCollection,
				selectedItems,
			};
		},

		'GET /mind/collections': async () => {
			return {
				ok: true,
				collections: buildCollectionList(getUserLibraryID()),
			};
		},

		'GET /mind/collections/get': async (req) => {
			let ref = req.searchParams.get('ref');
			if (!ref) throw new Error('ref query param (collection key or path) is required.');
			let limit = Math.max(1, Math.min(200, parseInt(req.searchParams.get('limit') || '50', 10) || 50));
			let libraryID = getUserLibraryID();
			let col = resolveCollection(ref, libraryID);
			let allCols = buildCollectionList(libraryID);
			let colPathByID = new Map(allCols.map(c => [c.id, c.path]));
			let meta = allCols.find(c => c.id === col.id) || serializeCollectionByID(col.id, libraryID);
			let subcollections = allCols.filter(c => c.parentKey === col.key);

			let childItems = col.getChildItems(false).filter(it => it && !it.deleted && !it.isAnnotation());
			childItems.sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''));
			let items = [];
			for (let it of childItems.slice(0, limit)) {
				items.push(await serializeItemSummary(it, colPathByID));
			}

			return {
				ok: true,
				collection: {
					...meta,
					subcollections,
					items,
				},
			};
		},

		'POST /mind/collections/create': async (req) => {
			let {
				name = '',
				path: colPath = '',
				parent = null,
				parents = false,
				ifNotExists = false,
				allowDuplicate = false,
			} = req.data || {};

			let rawTarget = String(colPath || name || '').trim();
			if (!rawTarget) {
				throw new Error('Collection name or path is required.');
			}

			let libraryID = getUserLibraryID();
			let currentParent = parent ? resolveCollection(parent, libraryID) : null;

			let segments = rawTarget.split('/').map(s => s.trim()).filter(Boolean);
			if (!segments.length) {
				throw new Error('Collection name cannot be empty.');
			}

			let createdCollections = [];
			let finalCol = null;
			let createdFinal = false;

			for (let i = 0; i < segments.length; i++) {
				let seg = segments[i];
				let isLast = i === segments.length - 1;
				let existing = findChildCollectionByName(seg, currentParent ? currentParent.id : null, libraryID);

				if (!isLast) {
					if (existing) {
						currentParent = existing;
						continue;
					}
					if (!parents) {
						let prefix = segments.slice(0, i + 1).join('/');
						throw new Error(`Parent collection "${prefix}" not found. Pass --parents (-p) to create intermediate folders automatically.`);
					}
					let intermediate = new Zotero.Collection({
						libraryID,
						name: seg,
						parentKey: currentParent ? currentParent.key : false,
					});
					await intermediate.saveTx();
					createdCollections.push(serializeCollectionByID(intermediate.id, libraryID));
					currentParent = intermediate;
					continue;
				}

				// Final segment
				if (existing && !allowDuplicate) {
					if (ifNotExists || parents) {
						finalCol = existing;
						createdFinal = false;
						break;
					}
					let existingMeta = serializeCollectionByID(existing.id, libraryID);
					throw new Error(`Collection already exists: "${existingMeta.path}" [${existing.key}]. Pass --if-not-exists to reuse it or --allow-duplicate to create another.`);
				}

				let created = new Zotero.Collection({
					libraryID,
					name: seg,
					parentKey: currentParent ? currentParent.key : false,
				});
				await created.saveTx();
				finalCol = created;
				createdFinal = true;
				createdCollections.push(serializeCollectionByID(created.id, libraryID));
			}

			return {
				ok: true,
				created: createdFinal,
				collection: serializeCollectionByID(finalCol.id, libraryID),
				createdCollections,
			};
		},

		'POST /mind/collections/rename': async (req) => {
			let { ref, name } = req.data || {};
			if (!ref) throw new Error('ref (collection key or path) is required.');
			let newName = String(name || '').trim();
			if (!newName) throw new Error('New collection name is required.');

			let libraryID = getUserLibraryID();
			let col = resolveCollection(ref, libraryID);
			col.name = newName;
			await col.saveTx();

			return {
				ok: true,
				collection: serializeCollectionByID(col.id, libraryID),
			};
		},

		'POST /mind/collections/move': async (req) => {
			let { ref, parent = null, root = false } = req.data || {};
			if (!ref) throw new Error('ref (collection key or path) is required.');
			if (!root && !parent) {
				throw new Error('Either parent (--parent <key|path>) or root (--root) is required.');
			}

			let libraryID = getUserLibraryID();
			let col = resolveCollection(ref, libraryID);
			if (root) {
				col.parentKey = false;
			}
			else {
				let parentCol = resolveCollection(parent, libraryID);
				col.parentKey = parentCol.key;
			}
			await col.saveTx();

			return {
				ok: true,
				collection: serializeCollectionByID(col.id, libraryID),
			};
		},

		'POST /mind/collections/delete': async (req) => {
			let { ref, deleteItems = false, permanent = false } = req.data || {};
			if (!ref) throw new Error('ref (collection key or path) is required.');

			let libraryID = getUserLibraryID();
			let col = resolveCollection(ref, libraryID);
			let meta = serializeCollectionByID(col.id, libraryID);

			if (permanent) {
				await col.eraseTx({ deleteItems: !!deleteItems });
			}
			else {
				col.deleted = true;
				await col.saveTx({ deleteItems: !!deleteItems });
			}

			return {
				ok: true,
				deletedKey: col.key,
				deletedPath: meta?.path || col.name,
				deleteItems: !!deleteItems,
				permanent: !!permanent,
			};
		},

		'GET /mind/tags/list': async (req) => {
			let query = req.searchParams.get('query') || '';
			let coloredOnly = req.searchParams.get('colored') === 'true';
			let includeOrphans = req.searchParams.get('includeOrphans') === 'true';
			let tags = await listLibraryTags(getUserLibraryID(), { query, coloredOnly, includeOrphans });
			return {
				ok: true,
				count: tags.length,
				tags,
			};
		},

		'POST /mind/tags/create': async (req) => {
			let { name, color = null, position = null, items = [] } = req.data || {};
			let cleanName = String(name || '').trim().normalize();
			if (!cleanName) throw new Error('Tag name is required.');

			let libraryID = getUserLibraryID();
			let tagID;
			await Zotero.DB.executeTransaction(async () => {
				tagID = await Zotero.Tags.create(cleanName);
			});

			let resolvedColor = null;
			let resolvedPos = undefined;
			if (color) {
				resolvedColor = resolveColor(color);
				let colorsMap = Zotero.Tags.getColors(libraryID);
				if (!colorsMap.has(cleanName) && colorsMap.size >= Zotero.Tags.MAX_COLORED_TAGS) {
					throw new Error(`Maximum colored tags (${Zotero.Tags.MAX_COLORED_TAGS}) reached. Clear a colored tag first.`);
				}
				if (position !== null && position !== undefined && position !== '') {
					let p = parseInt(position, 10);
					if (Number.isNaN(p) || p < 1 || p > Zotero.Tags.MAX_COLORED_TAGS) {
						throw new Error(`Position must be between 1 and ${Zotero.Tags.MAX_COLORED_TAGS}.`);
					}
					resolvedPos = p - 1;
				}
				await Zotero.Tags.setColor(libraryID, cleanName, resolvedColor, resolvedPos);
			}

			let attachedItems = [];
			if (Array.isArray(items) && items.length) {
				for (let key of items) {
					let item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
					if (!item) throw new Error(`Item not found: ${key}`);
					item.addTag(cleanName);
					await item.saveTx();
					attachedItems.push(item.key);
				}
			}

			let colorInfo = Zotero.Tags.getColor(libraryID, cleanName);
			let itemIDs = await Zotero.Tags.getTagItems(libraryID, tagID);
			return {
				ok: true,
				tag: {
					id: tagID,
					name: cleanName,
					color: colorInfo ? colorInfo.color : null,
					colorName: colorInfo ? colorName(colorInfo.color) : null,
					position: colorInfo ? colorInfo.position + 1 : null,
					itemCount: itemIDs.length,
					attachedItems,
				},
			};
		},

		'POST /mind/tags/color': async (req) => {
			let { name, color = null, position = null } = req.data || {};
			let cleanName = String(name || '').trim().normalize();
			if (!cleanName) throw new Error('Tag name is required.');

			let libraryID = getUserLibraryID();
			let clear = !color || ['none', 'clear', 'false', 'off'].includes(String(color).trim().toLowerCase());

			if (clear) {
				await Zotero.Tags.setColor(libraryID, cleanName, false);
				return {
					ok: true,
					tag: { name: cleanName, color: null, colorName: null, position: null },
				};
			}

			let resolvedColor = resolveColor(color);
			let colorsMap = Zotero.Tags.getColors(libraryID);
			if (!colorsMap.has(cleanName) && colorsMap.size >= Zotero.Tags.MAX_COLORED_TAGS) {
				throw new Error(`Maximum colored tags (${Zotero.Tags.MAX_COLORED_TAGS}) reached. Clear a colored tag first.`);
			}

			let resolvedPos = undefined;
			if (position !== null && position !== undefined && position !== '') {
				let p = parseInt(position, 10);
				if (Number.isNaN(p) || p < 1 || p > Zotero.Tags.MAX_COLORED_TAGS) {
					throw new Error(`Position must be between 1 and ${Zotero.Tags.MAX_COLORED_TAGS}.`);
				}
				resolvedPos = p - 1;
			}

			await Zotero.Tags.setColor(libraryID, cleanName, resolvedColor, resolvedPos);
			let colorInfo = Zotero.Tags.getColor(libraryID, cleanName);
			return {
				ok: true,
				tag: {
					name: cleanName,
					color: colorInfo ? colorInfo.color : resolvedColor,
					colorName: colorName(colorInfo ? colorInfo.color : resolvedColor),
					position: colorInfo ? colorInfo.position + 1 : null,
				},
			};
		},

		'POST /mind/tags/rename': async (req) => {
			let { oldName, newName } = req.data || {};
			let oldClean = String(oldName || '').trim().normalize();
			let newClean = String(newName || '').trim().normalize();
			if (!oldClean || !newClean) throw new Error('Both oldName and newName are required.');

			let libraryID = getUserLibraryID();
			let oldTagID = Zotero.Tags.getID(oldClean);
			let oldColor = Zotero.Tags.getColor(libraryID, oldClean);
			if (!oldTagID && !oldColor) {
				throw new Error(`Tag not found: "${oldClean}"`);
			}

			if (oldTagID) {
				await Zotero.Tags.rename(libraryID, oldClean, newClean);
			}
			else if (oldColor) {
				await Zotero.Tags.setColor(libraryID, oldClean, false);
				await Zotero.Tags.setColor(libraryID, newClean, oldColor.color, oldColor.position);
			}

			let colorInfo = Zotero.Tags.getColor(libraryID, newClean);
			return {
				ok: true,
				oldName: oldClean,
				newName: newClean,
				color: colorInfo ? colorInfo.color : null,
				position: colorInfo ? colorInfo.position + 1 : null,
			};
		},

		'POST /mind/tags/delete': async (req) => {
			let { name } = req.data || {};
			let cleanName = String(name || '').trim().normalize();
			if (!cleanName) throw new Error('Tag name is required.');

			let libraryID = getUserLibraryID();
			let tagID = Zotero.Tags.getID(cleanName);
			let colorInfo = Zotero.Tags.getColor(libraryID, cleanName);
			if (!tagID && !colorInfo) {
				throw new Error(`Tag not found: "${cleanName}"`);
			}

			if (tagID) {
				await Zotero.Tags.removeFromLibrary(libraryID, [tagID]);
				// Ensure orphaned tag row is also purged if it had 0 items
				let remainingID = Zotero.Tags.getID(cleanName);
				if (remainingID) {
					await Zotero.DB.executeTransaction(async () => {
						await Zotero.Tags.purge([remainingID]);
					});
				}
			}
			if (Zotero.Tags.getColor(libraryID, cleanName)) {
				await Zotero.Tags.setColor(libraryID, cleanName, false);
			}

			return {
				ok: true,
				deletedTag: cleanName,
			};
		},

		'POST /mind/tags/attach': async (req) => {
			let { name, items = [] } = req.data || {};
			let cleanName = String(name || '').trim().normalize();
			if (!cleanName) throw new Error('Tag name is required.');
			if (!Array.isArray(items) || !items.length) throw new Error('items array is required.');

			let libraryID = getUserLibraryID();
			let resolved = [];
			for (let key of items) {
				let item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
				if (!item) throw new Error(`Item not found: ${key}`);
				resolved.push(item);
			}
			for (let item of resolved) {
				item.addTag(cleanName);
				await item.saveTx();
			}

			return {
				ok: true,
				tag: cleanName,
				items: resolved.map(it => it.key),
			};
		},

		'POST /mind/tags/detach': async (req) => {
			let { name, items = [] } = req.data || {};
			let cleanName = String(name || '').trim().normalize();
			if (!cleanName) throw new Error('Tag name is required.');
			if (!Array.isArray(items) || !items.length) throw new Error('items array is required.');

			let libraryID = getUserLibraryID();
			let resolved = [];
			for (let key of items) {
				let item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
				if (!item) throw new Error(`Item not found: ${key}`);
				resolved.push(item);
			}
			for (let item of resolved) {
				item.removeTag(cleanName);
				await item.saveTx();
			}

			return {
				ok: true,
				tag: cleanName,
				items: resolved.map(it => it.key),
			};
		},

		'GET /mind/searches/list': async () => {
			let libraryID = getUserLibraryID();
			let searches = (Zotero.Searches.getByLibrary(libraryID) || []).filter(s => !s.deleted);
			return {
				ok: true,
				count: searches.length,
				searches: searches.map(serializeSavedSearch),
			};
		},

		'POST /mind/searches/create': async (req) => {
			let { name, joinMode = 'all', conditions = [] } = req.data || {};
			let cleanName = String(name || '').trim();
			if (!cleanName) throw new Error('Saved search name is required.');
			if (!Array.isArray(conditions) || !conditions.length) {
				throw new Error('At least one search condition is required.');
			}

			let libraryID = getUserLibraryID();
			let s = new Zotero.Search({ libraryID });
			s.name = cleanName;
			s.addCondition('joinMode', joinMode === 'any' ? 'any' : 'all');

			for (let c of conditions) {
				let cond = String(c.condition || '').trim();
				let op = String(c.operator || 'is').trim();
				let val = c.value !== undefined && c.value !== null ? String(c.value) : '';
				if (!cond) continue;
				if (cond === 'collection') {
					let col = resolveCollection(val, libraryID);
					s.addCondition('collection', op, col.key);
				}
				else {
					s.addCondition(cond, op, val);
				}
			}

			await s.saveTx();
			return {
				ok: true,
				search: serializeSavedSearch(s),
			};
		},

		'POST /mind/searches/delete': async (req) => {
			let { ref, permanent = false } = req.data || {};
			if (!ref) throw new Error('ref (saved search key or name) is required.');
			let libraryID = getUserLibraryID();
			let searches = (Zotero.Searches.getByLibrary(libraryID) || []).filter(s => !s.deleted);
			let query = String(ref).trim();
			let found = searches.find(s => s.key === query)
				|| searches.find(s => s.name.toLowerCase() === query.toLowerCase());
			if (!found) throw new Error(`Saved search not found: "${query}"`);

			if (permanent) {
				await found.eraseTx();
			}
			else {
				found.deleted = true;
				await found.saveTx();
			}

			return {
				ok: true,
				deletedKey: found.key,
				deletedName: found.name,
				permanent: !!permanent,
			};
		},

		'GET /mind/reader/list': async () => {
			return {
				ok: true,
				readers: getOpenReaders().map(stripInternalReaderFields),
			};
		},

		'GET /mind/reader/current': async () => {
			let active = getActiveReaderInfo();
			if (!active) {
				return { ok: true, reader: null };
			}
			return {
				ok: true,
				reader: stripInternalReaderFields(active),
			};
		},

		'POST /mind/reader/open': async (req) => {
			let { key, page, pageIndex, annotationKey } = req.data || {};
			let libraryID = getUserLibraryID();

			if (annotationKey) {
				let ann = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, annotationKey);
				if (!ann || !ann.isAnnotation() || !ann.parentItem) {
					throw new Error(`Annotation not found: ${annotationKey}`);
				}
				let reader = await Zotero.Reader.open(ann.parentItem.id, { annotationID: ann.key });
				await reader?._waitForReader?.();
				return {
					ok: true,
					opened: {
						attachmentKey: ann.parentItem.key,
						annotationKey: ann.key,
						tabID: reader?.tabID || null,
					},
				};
			}

			let att = await resolveTargetAttachment(key, libraryID);
			let location = undefined;
			if (typeof pageIndex === 'number' && Number.isFinite(pageIndex)) {
				location = { pageIndex: Math.max(0, Math.floor(pageIndex)) };
			}
			else if (page !== undefined && page !== null && page !== '') {
				let parsed = parseInt(page, 10);
				if (!Number.isNaN(parsed) && parsed >= 1) {
					location = { pageIndex: parsed - 1 };
				}
			}
			let reader = await Zotero.Reader.open(att.id, location);
			if (reader && location) {
				await reader._initPromise;
				reader.navigate(location);
			}
			return {
				ok: true,
				opened: {
					attachmentKey: att.key,
					parentKey: att.parentItem ? att.parentItem.key : null,
					title: att.parentItem?.getField('title') || att.getField('title') || '',
					tabID: reader?.tabID || null,
					location: location || null,
				},
			};
		},

		'POST /mind/reader/jump': async (req) => {
			let { annotationKey } = req.data || {};
			if (!annotationKey) {
				throw new Error('annotationKey is required.');
			}
			let libraryID = getUserLibraryID();
			let ann = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, annotationKey);
			if (!ann || !ann.isAnnotation() || !ann.parentItem) {
				throw new Error(`Annotation not found: ${annotationKey}`);
			}
			let reader = await Zotero.Reader.open(ann.parentItem.id, { annotationID: ann.key });
			if (reader) {
				await reader._initPromise;
				reader.navigate({ annotationID: ann.key });
			}
			return {
				ok: true,
				jumped: {
					attachmentKey: ann.parentItem.key,
					annotationKey: ann.key,
					pageLabel: ann.annotationPageLabel || '',
				},
			};
		},

		'POST /mind/reader/page': async (req) => {
			let { page, pageIndex, key } = req.data || {};
			let targetPageIndex = typeof pageIndex === 'number'
				? Math.max(0, Math.floor(pageIndex))
				: (parseInt(page, 10) - 1);
			if (Number.isNaN(targetPageIndex) || targetPageIndex < 0) {
				throw new Error('Valid page (>= 1) or pageIndex (>= 0) is required.');
			}

			let readerInfo = null;
			if (key) {
				let att = await resolveTargetAttachment(key);
				readerInfo = getOpenReaders().find(r => r.itemKey === att.key);
				if (!readerInfo) {
					let reader = await Zotero.Reader.open(att.id, { pageIndex: targetPageIndex });
					return { ok: true, attachmentKey: att.key, pageIndex: targetPageIndex, tabID: reader?.tabID || null };
				}
			}
			else {
				readerInfo = getActiveReaderInfo();
				if (!readerInfo) {
					throw new Error('No open Reader tab found.');
				}
			}

			readerInfo._reader.navigate({ pageIndex: targetPageIndex });
			return {
				ok: true,
				attachmentKey: readerInfo.itemKey,
				pageIndex: targetPageIndex,
				page: targetPageIndex + 1,
				tabID: readerInfo.tabID,
			};
		},

		'POST /mind/items/search': async (req) => {
			let {
				query = '',
				collection = null,
				tag = null,
				itemType = null,
				fulltext = false,
				includeAttachments = false,
				limit = 30,
			} = req.data || {};

			let libraryID = getUserLibraryID();
			let s = new Zotero.Search({ libraryID });
			s.addCondition('deleted', 'false');

			if (query && String(query).trim()) {
				s.addCondition(fulltext ? 'quicksearch-everything' : 'quicksearch-titleCreatorYear', 'contains', String(query).trim());
			}
			if (collection) {
				let col = resolveCollection(collection, libraryID);
				s.addCondition('collectionID', 'is', col.id);
				s.addCondition('recursive', 'true');
			}
			if (tag) {
				s.addCondition('tag', 'is', String(tag));
			}
			if (itemType) {
				s.addCondition('itemType', 'is', String(itemType));
			}

			let ids = await s.search();
			let items = await Zotero.Items.getAsync(ids);

			let cols = buildCollectionList(libraryID);
			let colPathByID = new Map(cols.map(c => [c.id, c.path]));

			let filtered = items.filter(item => {
				if (item.deleted) return false;
				if (item.isAnnotation()) return false;
				if (!includeAttachments && !itemType && (item.isAttachment() && item.parentItemID)) return false;
				if (!itemType && item.isNote() && item.parentItemID) return false;
				return true;
			});

			// Sort by dateModified descending for relevance/recency
			filtered.sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''));

			let total = filtered.length;
			let max = Math.max(1, Math.min(200, parseInt(limit, 10) || 30));
			let sliced = filtered.slice(0, max);

			let results = [];
			for (let item of sliced) {
				results.push(await serializeItemSummary(item, colPathByID));
			}

			return {
				ok: true,
				total,
				count: results.length,
				items: results,
			};
		},

		'GET /mind/items/get': async (req) => {
			let key = req.searchParams.get('key');
			let libraryID = getUserLibraryID();
			let item;
			if (!key) {
				let active = getActiveReaderInfo();
				if (!active) throw new Error('key query param is required when no Reader tab is open.');
				item = active._attachment?.parentItem || active._attachment;
			}
			else {
				item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
			}
			if (!item) {
				throw new Error(`Item not found: ${key}`);
			}

			let cols = buildCollectionList(libraryID);
			let colPathByID = new Map(cols.map(c => [c.id, c.path]));
			let summary = await serializeItemSummary(item, colPathByID);

			let fields = {};
			if (!item.isNote() && !item.isAnnotation()) {
				let json = item.toJSON();
				for (let [k, v] of Object.entries(json)) {
					if (v !== '' && v !== null && v !== undefined && !['key', 'version', 'relations', 'tags', 'collections', 'creators'].includes(k)) {
						fields[k] = v;
					}
				}
			}

			let attachments = [];
			let notes = [];
			if (!item.isAttachment() && !item.isNote() && !item.isAnnotation()) {
				for (let id of item.getAttachments()) {
					let att = Zotero.Items.get(id);
					if (!att || att.deleted) continue;
					let filePath = null;
					try { filePath = await att.getFilePathAsync(); } catch (_) {}
					attachments.push({
						key: att.key,
						title: att.getField('title') || '',
						contentType: att.attachmentContentType || '',
						filePath,
						annotationCount: att.getAnnotations().length,
					});
				}
				for (let id of item.getNotes()) {
					let n = Zotero.Items.get(id);
					if (!n || n.deleted) continue;
					let text = htmlToText(n.getNote());
					notes.push({
						key: n.key,
						title: n.getNoteTitle() || '',
						snippet: text.slice(0, 200),
						dateModified: n.dateModified,
					});
				}
			}

			return {
				ok: true,
				item: {
					...summary,
					fields,
					attachments,
					notes,
					noteHtml: item.isNote() ? item.getNote() : undefined,
					noteText: item.isNote() ? htmlToText(item.getNote()) : undefined,
				},
			};
		},

		'GET /mind/items/text': async (req) => {
			let key = req.searchParams.get('key');
			let maxChars = Math.max(1000, Math.min(500000, parseInt(req.searchParams.get('maxChars') || '60000', 10) || 60000));
			let reindex = req.searchParams.get('reindex') === 'true';

			let att = await resolveTargetAttachment(key);
			let filePath = null;
			try {
				filePath = await att.getFilePathAsync();
			}
			catch (_) {}

			if (reindex) {
				try {
					await Zotero.Fulltext.indexItems([att.id], { force: true });
				}
				catch (e) {
					Zotero.debug('MindBridge: reindex failed: ' + e.message);
				}
			}

			let cacheFile = Zotero.Fulltext.getItemCacheFile(att);
			let text = '';
			let indexed = false;

			if (cacheFile && (await IOUtils.exists(cacheFile.path))) {
				text = await IOUtils.readUTF8(cacheFile.path);
				indexed = true;
			}
			else {
				// Try indexing on demand once
				try {
					await Zotero.Fulltext.indexItems([att.id]);
					if (cacheFile && (await IOUtils.exists(cacheFile.path))) {
						text = await IOUtils.readUTF8(cacheFile.path);
						indexed = true;
					}
				}
				catch (_) {}
			}

			let totalChars = text.length;
			let truncated = totalChars > maxChars;
			if (truncated) {
				text = text.slice(0, maxChars);
			}

			return {
				ok: true,
				attachmentKey: att.key,
				parentKey: att.parentItem ? att.parentItem.key : null,
				title: att.parentItem?.getField('title') || att.getField('title') || '',
				filePath,
				indexed,
				totalChars,
				truncated,
				text,
			};
		},

		'POST /mind/items/tag': async (req) => {
			let { key, add = [], remove = [] } = req.data || {};
			if (!key) throw new Error('key is required.');
			let item = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!item) throw new Error(`Item not found: ${key}`);

			for (let t of add) {
				if (t && String(t).trim()) item.addTag(String(t).trim());
			}
			for (let t of remove) {
				if (t && String(t).trim()) item.removeTag(String(t).trim());
			}
			await item.saveTx();

			return {
				ok: true,
				key: item.key,
				tags: item.getTags().map(t => t.tag),
			};
		},

		'POST /mind/items/move': async (req) => {
			let { key, addCollections = [], removeCollections = [] } = req.data || {};
			if (!key) throw new Error('key is required.');
			let libraryID = getUserLibraryID();
			let item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
			if (!item) throw new Error(`Item not found: ${key}`);

			for (let colRef of addCollections) {
				let col = resolveCollection(colRef, libraryID);
				item.addToCollection(col.id);
			}
			for (let colRef of removeCollections) {
				let col = resolveCollection(colRef, libraryID);
				item.removeFromCollection(col.id);
			}
			await item.saveTx();

			let cols = buildCollectionList(libraryID);
			let colPathByID = new Map(cols.map(c => [c.id, c.path]));
			return {
				ok: true,
				key: item.key,
				collections: item.getCollections().map(id => colPathByID.get(id) || String(id)),
			};
		},

		'GET /mind/items/types': async () => {
			let types = Zotero.ItemTypes.getTypes()
				.filter(t => !['attachment', 'note', 'annotation'].includes(t.name))
				.map(t => ({
					id: t.id,
					name: t.name,
				}))
				.sort((a, b) => a.name.localeCompare(b.name));
			return {
				ok: true,
				count: types.length,
				itemTypes: types,
			};
		},

		'POST /mind/items/create': async (req) => {
			let {
				itemType = 'document',
				title = '',
				creators = [],
				url = '',
				date = '',
				abstractNote = '',
				fields = {},
				collections = [],
				tags = [],
			} = req.data || {};

			let cleanType = String(itemType || 'document').trim();
			if (['attachment', 'note', 'annotation'].includes(cleanType)) {
				throw new Error(`Use dedicated endpoints for ${cleanType} items.`);
			}
			let itemTypeID = Zotero.ItemTypes.getID(cleanType);
			if (!itemTypeID) {
				throw new Error(`Invalid itemType: "${cleanType}". Run "zmind item types" to list valid types.`);
			}

			let libraryID = getUserLibraryID();
			let item = new Zotero.Item(itemTypeID);
			item.libraryID = libraryID;

			let allFields = { ...(fields || {}) };
			if (title) allFields.title = String(title);
			if (url) allFields.url = String(url);
			if (date) allFields.date = String(date);
			if (abstractNote) allFields.abstractNote = String(abstractNote);

			for (let [fieldName, fieldVal] of Object.entries(allFields)) {
				if (fieldVal === undefined || fieldVal === null) continue;
				let fieldID = Zotero.ItemFields.getID(fieldName);
				if (!fieldID || !Zotero.ItemFields.isValidForType(fieldID, itemTypeID)) {
					throw new Error(`Field "${fieldName}" is not valid for itemType "${cleanType}".`);
				}
				item.setField(fieldName, String(fieldVal));
			}

			let parsedCreators = parseCreatorsInput(creators, itemTypeID);
			if (parsedCreators.length) {
				item.setCreators(parsedCreators);
			}

			for (let colRef of (Array.isArray(collections) ? collections : [collections]).filter(Boolean)) {
				let col = resolveCollection(colRef, libraryID);
				item.addToCollection(col.id);
			}
			for (let t of (Array.isArray(tags) ? tags : []).filter(Boolean)) {
				if (String(t).trim()) item.addTag(String(t).trim());
			}

			await item.saveTx();
			let cols = buildCollectionList(libraryID);
			let colPathByID = new Map(cols.map(c => [c.id, c.path]));
			return {
				ok: true,
				item: await serializeItemSummary(item, colPathByID),
			};
		},

		'POST /mind/items/update': async (req) => {
			let {
				key,
				title,
				url,
				date,
				abstractNote,
				creators,
				fields = {},
				addTags = [],
				removeTags = [],
			} = req.data || {};
			if (!key) throw new Error('key is required.');

			let libraryID = getUserLibraryID();
			let item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
			if (!item) throw new Error(`Item not found: ${key}`);

			let allFields = { ...(fields || {}) };
			if (title !== undefined) allFields.title = String(title);
			if (url !== undefined) allFields.url = String(url);
			if (date !== undefined) allFields.date = String(date);
			if (abstractNote !== undefined) allFields.abstractNote = String(abstractNote);

			for (let [fieldName, fieldVal] of Object.entries(allFields)) {
				if (fieldVal === undefined || fieldVal === null) continue;
				let fieldID = Zotero.ItemFields.getID(fieldName);
				if (!fieldID || !Zotero.ItemFields.isValidForType(fieldID, item.itemTypeID)) {
					throw new Error(`Field "${fieldName}" is not valid for itemType "${item.itemType}".`);
				}
				item.setField(fieldName, String(fieldVal));
			}

			if (creators !== undefined) {
				item.setCreators(parseCreatorsInput(creators, item.itemTypeID));
			}

			for (let t of addTags) {
				if (t && String(t).trim()) item.addTag(String(t).trim());
			}
			for (let t of removeTags) {
				if (t && String(t).trim()) item.removeTag(String(t).trim());
			}

			await item.saveTx();
			let cols = buildCollectionList(libraryID);
			let colPathByID = new Map(cols.map(c => [c.id, c.path]));
			return {
				ok: true,
				item: await serializeItemSummary(item, colPathByID),
			};
		},

		'POST /mind/items/delete': async (req) => {
			let { key, permanent = false } = req.data || {};
			if (!key) throw new Error('key is required.');
			let item = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!item) throw new Error(`Item not found: ${key}`);

			if (permanent) {
				await item.eraseTx();
			}
			else {
				item.deleted = true;
				await item.saveTx();
			}

			try {
				let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
				if (mo?.notifyExternalWrite) {
					void mo.notifyExternalWrite({ type: 'item-deleted', deletedKey: String(key).trim() });
				}
			}
			catch (_) {}

			return {
				ok: true,
				deletedKey: key,
				permanent: !!permanent,
			};
		},

		'POST /mind/items/import': async (req) => {
			let { filePath, collection = null, title = null, tags = [], parentKey = null, basedOn = null } = req.data || {};
			if (!filePath) throw new Error('filePath is required.');
			if (!(await IOUtils.exists(filePath))) {
				throw new Error(`File does not exist: ${filePath}`);
			}

			let libraryID = getUserLibraryID();
			let collections = [];
			if (collection) {
				let col = resolveCollection(collection, libraryID);
				collections.push(col.id);
			}

			let parentItemID = undefined;
			if (parentKey) {
				let parent = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, parentKey);
				if (!parent) throw new Error(`Parent item not found: ${parentKey}`);
				parentItemID = parent.id;
			}

			let att = await Zotero.Attachments.importFromFile({
				file: filePath,
				libraryID,
				parentItemID,
				collections: parentItemID ? undefined : collections,
				title: title || undefined,
			});

			if (Array.isArray(tags) && tags.length) {
				for (let t of tags) {
					if (t && String(t).trim()) att.addTag(String(t).trim());
				}
				await att.saveTx();
			}

			if (basedOn) {
				try {
					let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
					if (mo?.notifyExternalWrite) {
						void mo.notifyExternalWrite({ type: 'item-replaced', oldKey: String(basedOn).trim(), newKey: att.key });
					}
				}
				catch (_) {}
			}

			return {
				ok: true,
				item: await serializeItemSummary(att),
			};
		},

		'GET /mind/annotations/list': async (req) => {
			let key = req.searchParams.get('key');
			let colorFilter = req.searchParams.get('color');
			let pageFilter = req.searchParams.get('page');
			let tagFilter = req.searchParams.get('tag');
			let typeFilter = req.searchParams.get('type');

			let attachments = await resolveTargetAttachmentsForList(key);
			let annotations = [];
			for (let att of attachments) {
				for (let ann of att.getAnnotations()) {
					if (ann.deleted) continue;
					annotations.push(serializeAnnotation(ann));
				}
			}

			if (colorFilter) {
				let targetHex = resolveColor(colorFilter).toLowerCase();
				annotations = annotations.filter(a => a.color.toLowerCase() === targetHex);
			}
			if (pageFilter) {
				let pStr = String(pageFilter).trim();
				let pNum = parseInt(pStr, 10);
				annotations = annotations.filter(a => a.pageLabel === pStr || (!Number.isNaN(pNum) && a.pageIndex === pNum - 1));
			}
			if (tagFilter) {
				let tLower = String(tagFilter).toLowerCase();
				annotations = annotations.filter(a => a.tags.some(t => t.toLowerCase() === tLower));
			}
			if (typeFilter) {
				annotations = annotations.filter(a => a.type === typeFilter);
			}

			annotations.sort((a, b) => (a.sortIndex || '').localeCompare(b.sortIndex || ''));

			return {
				ok: true,
				attachmentKeys: attachments.map(a => a.key),
				count: annotations.length,
				annotations,
			};
		},

		'GET /mind/annotations/get': async (req) => {
			let key = req.searchParams.get('key');
			if (!key) throw new Error('key is required.');
			let item = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!item || !item.isAnnotation()) {
				throw new Error(`Annotation not found: ${key}`);
			}
			return {
				ok: true,
				annotation: serializeAnnotation(item),
			};
		},

		'POST /mind/annotations/add': async (req) => {
			let body = req.data || {};
			let explicitKey = assertExplicitItemKey(body.key, {
				body,
				fieldName: 'key',
				allowActive: true,
			});

			let att = await resolveTargetAttachment(explicitKey);
			if (att.deleted) {
				throw new Error(`Target attachment is in Trash / deleted: ${att.key}`);
			}

			let spec = normalizeAnnotationSpec(body, { requirePositionForGeometric: false });
			let newKey = Zotero.Utilities.generateObjectKey();
			let saved = await Zotero.Annotations.saveFromJSON(att, {
				key: newKey,
				...spec,
			});

			return {
				ok: true,
				targetKey: att.key,
				targetTitle: getAttachmentDisplayTitle(att),
				annotation: serializeAnnotation(saved),
			};
		},

		'POST /mind/annotations/batch-add': async (req) => {
			let body = req.data || {};
			let explicitKey = assertExplicitItemKey(body.key, {
				body,
				fieldName: 'key',
				allowActive: false,
			});
			let list = body.annotations;
			if (!Array.isArray(list) || list.length === 0) {
				throw new Error('annotations must be a non-empty array.');
			}
			if (list.length > 500) {
				throw new Error(`Too many annotations in a single batch (${list.length} > 500).`);
			}

			let att = await resolveTargetAttachment(explicitKey);
			if (att.deleted) {
				throw new Error(`Target attachment is in Trash / deleted: ${att.key}`);
			}

			// Pre-validate every entry before writing anything to Zotero
			let specs = list.map((entry, idx) => normalizeAnnotationSpec(entry, {
				requirePositionForGeometric: true,
				indexLabel: `[${idx}]`,
			}));

			let created = [];
			for (let spec of specs) {
				let newKey = Zotero.Utilities.generateObjectKey();
				let saved = await Zotero.Annotations.saveFromJSON(att, {
					key: newKey,
					...spec,
				});
				created.push(serializeAnnotation(saved));
			}

			return {
				ok: true,
				targetKey: att.key,
				targetTitle: getAttachmentDisplayTitle(att),
				count: created.length,
				annotations: created,
			};
		},

		'POST /mind/annotations/update': async (req) => {
			let {
				key,
				comment,
				appendComment,
				text,
				color,
				pageLabel,
				addTags = [],
				removeTags = [],
			} = req.data || {};
			if (!key) throw new Error('key is required.');

			let item = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!item || !item.isAnnotation()) {
				throw new Error(`Annotation not found: ${key}`);
			}

			if (comment !== undefined) {
				item.annotationComment = String(comment);
			}
			if (appendComment !== undefined && String(appendComment).length > 0) {
				let existing = item.annotationComment || '';
				item.annotationComment = existing
					? `${existing}\n\n${appendComment}`
					: String(appendComment);
			}
			if (text !== undefined) {
				item.annotationText = String(text);
			}
			if (color !== undefined) {
				item.annotationColor = resolveColor(color);
			}
			if (pageLabel !== undefined) {
				item.annotationPageLabel = String(pageLabel);
			}
			for (let t of addTags) {
				if (t && String(t).trim()) item.addTag(String(t).trim());
			}
			for (let t of removeTags) {
				if (t && String(t).trim()) item.removeTag(String(t).trim());
			}

			await item.saveTx();
			return {
				ok: true,
				annotation: serializeAnnotation(item),
			};
		},

		'POST /mind/annotations/delete': async (req) => {
			let { key, permanent = false } = req.data || {};
			if (!key) throw new Error('key is required.');
			let item = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!item || !item.isAnnotation()) {
				throw new Error(`Annotation not found: ${key}`);
			}

			if (permanent) {
				await item.eraseTx();
			}
			else {
				item.deleted = true;
				await item.saveTx();
			}

			return {
				ok: true,
				deletedKey: key,
				permanent: !!permanent,
			};
		},

		'GET /mind/notes/list': async (req) => {
			let key = req.searchParams.get('key');
			let standalone = req.searchParams.get('standalone') === 'true';
			let libraryID = getUserLibraryID();

			let noteItems = [];
			if (standalone) {
				let s = new Zotero.Search({ libraryID });
				s.addCondition('deleted', 'false');
				s.addCondition('itemType', 'is', 'note');
				let ids = await s.search();
				let allNotes = await Zotero.Items.getAsync(ids);
				noteItems = allNotes.filter(n => !n.deleted && !n.parentItemID);
			}
			else {
				let targetItem = null;
				if (!key) {
					let active = getActiveReaderInfo();
					if (!active) throw new Error('key is required when no Reader tab is open (or pass standalone=true).');
					targetItem = active._attachment?.parentItem || active._attachment;
				}
				else {
					targetItem = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
					if (!targetItem) throw new Error(`Item not found: ${key}`);
					if (targetItem.isAttachment() && targetItem.parentItem) {
						targetItem = targetItem.parentItem;
					}
				}
				let noteIDs = targetItem.getNotes ? targetItem.getNotes() : [];
				noteItems = noteIDs.map(id => Zotero.Items.get(id)).filter(n => n && !n.deleted);
			}

			noteItems.sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''));

			return {
				ok: true,
				count: noteItems.length,
				notes: noteItems.map(n => ({
					key: n.key,
					parentKey: n.parentItem ? n.parentItem.key : null,
					title: n.getNoteTitle() || '',
					tags: n.getTags().map(t => t.tag),
					snippet: htmlToText(n.getNote()).slice(0, 240),
					dateModified: n.dateModified,
				})),
			};
		},

		'GET /mind/notes/get': async (req) => {
			let key = req.searchParams.get('key');
			if (!key) throw new Error('key is required.');
			let item = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!item || !item.isNote()) {
				throw new Error(`Note not found: ${key}`);
			}
			let html = item.getNote() || '';
			return {
				ok: true,
				note: {
					key: item.key,
					parentKey: item.parentItem ? item.parentItem.key : null,
					title: item.getNoteTitle() || '',
					tags: item.getTags().map(t => t.tag),
					html,
					text: htmlToText(html),
					dateModified: item.dateModified,
				},
			};
		},

		'POST /mind/notes/create': async (req) => {
			let body = req.data || {};
			let {
				parentKey = null,
				title = '',
				content = '',
				isHtml = false,
				tags = [],
				collection = null,
				standalone = false,
				useActive = false,
			} = body;

			let libraryID = getUserLibraryID();
			let note = new Zotero.Item('note');
			note.libraryID = libraryID;

			if (!standalone && !collection) {
				let parent = null;
				if (parentKey !== null && parentKey !== undefined && String(parentKey).trim() !== '') {
					let validParentKey = assertExplicitItemKey(parentKey, {
						body,
						fieldName: 'parentKey',
						allowActive: false,
					});
					parent = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, validParentKey);
					if (!parent || parent.deleted) throw new Error(`Parent item not found: ${validParentKey}`);
					if (parent.isAttachment() && parent.parentItem) {
						parent = parent.parentItem;
					}
				}
				else if (useActive === true) {
					let active = getActiveReaderInfo();
					if (!active?._attachment?.parentItem) {
						throw new Error('No active Reader tab with a parent item is open.');
					}
					parent = active._attachment.parentItem;
				}
				else {
					throw new Error('parentKey, collection, standalone=true, or explicit useActive=true is required for note creation.');
				}
				if (parent && parent.isRegularItem()) {
					note.parentID = parent.id;
				}
			}

			if (collection && !note.parentID) {
				let col = resolveCollection(collection, libraryID);
				note.addToCollection(col.id);
			}

			let bodyHtml = isHtml ? String(content || '') : markdownToHtml(content || '');
			if (title && !isHtml && !/^<h[1-6]/i.test(bodyHtml.trim())) {
				bodyHtml = `<h1>${escapeHtml(title)}</h1>\n${bodyHtml}`;
			}
			note.setNote(`<div data-schema-version="9">${bodyHtml}</div>`);

			for (let t of tags) {
				if (t && String(t).trim()) note.addTag(String(t).trim());
			}

			await note.saveTx();

			return {
				ok: true,
				note: {
					key: note.key,
					parentKey: note.parentItem ? note.parentItem.key : null,
					title: note.getNoteTitle() || '',
					tags: note.getTags().map(t => t.tag),
					dateModified: note.dateModified,
				},
			};
		},

		'POST /mind/notes/update': async (req) => {
			let { key, title = '', content = '', isHtml = false, addTags = [], removeTags = [] } = req.data || {};
			if (!key) throw new Error('key is required.');
			let note = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!note || !note.isNote()) throw new Error(`Note not found: ${key}`);

			let bodyHtml = isHtml ? String(content || '') : markdownToHtml(content || '');
			if (title && !isHtml && !/^<h[1-6]/i.test(bodyHtml.trim())) {
				bodyHtml = `<h1>${escapeHtml(title)}</h1>\n${bodyHtml}`;
			}
			note.setNote(`<div data-schema-version="9">${bodyHtml}</div>`);

			for (let t of addTags) {
				if (t && String(t).trim()) note.addTag(String(t).trim());
			}
			for (let t of removeTags) {
				if (t && String(t).trim()) note.removeTag(String(t).trim());
			}
			await note.saveTx();

			return {
				ok: true,
				note: {
					key: note.key,
					title: note.getNoteTitle() || '',
					tags: note.getTags().map(t => t.tag),
					dateModified: note.dateModified,
				},
			};
		},

		'POST /mind/notes/append': async (req) => {
			let { key, content = '', isHtml = false } = req.data || {};
			if (!key) throw new Error('key is required.');
			let note = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!note || !note.isNote()) throw new Error(`Note not found: ${key}`);

			let chunk = isHtml ? String(content || '') : markdownToHtml(content || '');
			let existing = note.getNote() || '';
			if (/<\/div>\s*$/i.test(existing)) {
				existing = existing.replace(/<\/div>\s*$/i, `\n${chunk}\n</div>`);
			}
			else {
				existing = `<div data-schema-version="9">${existing}\n${chunk}</div>`;
			}
			note.setNote(existing);
			await note.saveTx();

			return {
				ok: true,
				note: {
					key: note.key,
					title: note.getNoteTitle() || '',
					dateModified: note.dateModified,
				},
			};
		},

		'POST /mind/notes/delete': async (req) => {
			let { key, permanent = false } = req.data || {};
			if (!key) throw new Error('key is required.');
			let note = await Zotero.Items.getByLibraryAndKeyAsync(getUserLibraryID(), key);
			if (!note || !note.isNote()) throw new Error(`Note not found: ${key}`);

			if (permanent) {
				await note.eraseTx();
			}
			else {
				note.deleted = true;
				await note.saveTx();
			}

			return {
				ok: true,
				deletedKey: key,
				permanent: !!permanent,
			};
		},

		// ---- Knowledge Graph (~/Zotero/mind-graph/graph.json) ----
		'GET /mind/graph/list': async (req) => {
			let mg = Zotero.getMainWindow()?.ZoteroMindGraph;
			if (!mg) throw new Error('ZoteroMindGraph is not available.');
			let key = req.searchParams.get('key') || '';
			let type = req.searchParams.get('type') || '';
			let origin = req.searchParams.get('origin') || '';
			let relations = await mg.listRelations({ key, type, origin });
			let categories = await mg.getCategories();
			return { ok: true, graphPath: mg.getGraphPath(), relations, categories };
		},

		'GET /mind/graph/get': async (req) => {
			let mg = Zotero.getMainWindow()?.ZoteroMindGraph;
			if (!mg) throw new Error('ZoteroMindGraph is not available.');
			let key = req.searchParams.get('key') || '';
			if (!key) throw new Error('key is required.');
			let depth = parseInt(req.searchParams.get('depth') || '1', 10) || 1;
			let context = await mg.getNodeContext(key, depth);
			return { ok: true, ...context };
		},

		'GET /mind/graph/categories': async () => {
			let mg = Zotero.getMainWindow()?.ZoteroMindGraph;
			if (!mg) throw new Error('ZoteroMindGraph is not available.');
			return { ok: true, categories: await mg.getCategories() };
		},

		'GET /mind/graph/stats': async () => {
			let mg = Zotero.getMainWindow()?.ZoteroMindGraph;
			if (!mg) throw new Error('ZoteroMindGraph is not available.');
			return { ok: true, ...(await mg.getStats()) };
		},

		'POST /mind/graph/add': async (req) => {
			let mg = Zotero.getMainWindow()?.ZoteroMindGraph;
			if (!mg) throw new Error('ZoteroMindGraph is not available.');
			let edge = await mg.addRelation({
				sourceKey: req.data?.sourceKey,
				targetKey: req.data?.targetKey,
				type: req.data?.type || 'references',
				label: req.data?.label || '',
				origin: req.data?.origin || 'cli',
				annotationKey: req.data?.annotationKey || '',
				snippet: req.data?.snippet || '',
			});
			return { ok: true, relation: edge };
		},

		'POST /mind/graph/update': async (req) => {
			let mg = Zotero.getMainWindow()?.ZoteroMindGraph;
			if (!mg) throw new Error('ZoteroMindGraph is not available.');
			let { id, type, label, snippet } = req.data || {};
			if (!id) throw new Error('id is required.');
			let edge = await mg.updateRelation(id, { type, label, snippet });
			return { ok: true, relation: edge };
		},

		'POST /mind/graph/delete': async (req) => {
			let mg = Zotero.getMainWindow()?.ZoteroMindGraph;
			if (!mg) throw new Error('ZoteroMindGraph is not available.');
			let { id } = req.data || {};
			if (!id) throw new Error('id is required.');
			let removed = await mg.deleteRelation(id);
			return { ok: true, deleted: removed };
		},

		// ---- My Plan Board (~/Zotero/mind-plan/plans.json) ----
		'GET /mind/plan/list': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let nowMs = Date.now();
			let status = String(req.searchParams.get('status') || '').trim().toLowerCase();
			let kind = String(req.searchParams.get('kind') || '').trim().toLowerCase();
			let query = String(req.searchParams.get('query') || '').trim().toLowerCase();
			let parentRef = String(req.searchParams.get('parent') || '').trim();
			let docKey = String(req.searchParams.get('doc') || '').trim();
			let worktree = String(req.searchParams.get('worktree') || '').trim().toLowerCase();
			let parallelGroup = String(req.searchParams.get('parallelGroup') || '').trim().toLowerCase();
			let humanFilter = String(req.searchParams.get('human') || '').trim().toLowerCase();
			let readyOnly = req.searchParams.get('ready') === 'true' || req.searchParams.get('ready') === '1';
			let blockedOnly = req.searchParams.get('blocked') === 'true' || req.searchParams.get('blocked') === '1';

			const resolveRef = (ref) => {
				let q = String(ref || '').trim();
				if (!q) throw new Error('Plan node ID or title is required.');
				let exact = store.nodes.find(n => n.id === q);
				if (exact) return exact;
				let ql = q.toLowerCase();
				let byPrefix = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql));
				if (byPrefix.length === 1) return byPrefix[0];
				let byExactTitle = store.nodes.filter(n => (n.title || '').toLowerCase() === ql);
				if (byExactTitle.length === 1) return byExactTitle[0];
				let bySub = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql));
				if (bySub.length === 1) return bySub[0];
				if (bySub.length > 1) {
					throw new Error(`Ambiguous plan reference "${q}" matched ${bySub.length} nodes: ${bySub.map(n => `[${n.id}] ${n.title}`).join(', ')}`);
				}
				throw new Error(`Plan node not found: "${q}"`);
			};

			let parentIdFilter = null;
			if (parentRef) {
				parentIdFilter = parentRef === 'root' ? null : resolveRef(parentRef).id;
			}

			let nodes = store.nodes.map(n => ({
				...n,
				time: mp.evaluateNodeTime(n, nowMs),
				execution: mp.evaluateNodeExecution(n, store),
				subtreeProgress: mp.getSubtreeProgress(n.id),
			})).filter((n) => {
				if (parentRef && (n.parentId || null) !== parentIdFilter) return false;
				if (status && n.time.effectiveState !== status && n.status !== status) return false;
				if (kind && (n.kind || 'plan') !== mp.normalizeKind(kind)) return false;
				if (docKey && !(n.docs || []).some(d => d.key === docKey)) return false;
				if (worktree && (n.worktree || '').toLowerCase() !== worktree) return false;
				if (parallelGroup && (n.parallelGroup || '').toLowerCase() !== parallelGroup) return false;
				if (readyOnly && !n.execution.isReady) return false;
				if (blockedOnly && !n.execution.isBlocked) return false;
				if (humanFilter) {
					if (humanFilter === 'true' || humanFilter === '1' || humanFilter === 'any') {
						if (!n.execution.humanGate) return false;
					}
					else if (humanFilter === 'pending') {
						if (!n.execution.needsHuman) return false;
					}
					else if (humanFilter === 'now') {
						if (!n.execution.isWaitingHuman) return false;
					}
					else if (n.execution.humanGate !== mp.normalizeHumanGate(humanFilter)) {
						return false;
					}
				}
				if (query) {
					let hit = (n.title || '').toLowerCase().includes(query)
						|| (n.note || '').toLowerCase().includes(query)
						|| (n.deliverable || '').toLowerCase().includes(query)
						|| (n.criteria || '').toLowerCase().includes(query)
						|| (n.worktree || '').toLowerCase().includes(query)
						|| (n.parallelGroup || '').toLowerCase().includes(query)
						|| (n.docs || []).some(d => (d.title || '').toLowerCase().includes(query));
					if (!hit) return false;
				}
				return true;
			});

			return {
				ok: true,
				planPath: mp.getPlanPath(),
				storeRev: store.rev || 1,
				updatedAt: store.updatedAt,
				summary: mp.getSummary(nowMs),
				nodes,
			};
		},

		'GET /mind/plan/ready': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let parentRef = String(req.searchParams.get('parent') || '').trim();
			let worktree = String(req.searchParams.get('worktree') || '').trim();
			let parallelGroup = String(req.searchParams.get('parallelGroup') || '').trim();
			let includeContainers = req.searchParams.get('includeContainers') === 'true' || req.searchParams.get('includeContainers') === '1';
			let parentId = null;
			if (parentRef) {
				let ql = parentRef.toLowerCase();
				let p = store.nodes.find(n => n.id === parentRef)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${parentRef}"`); return m[0] || null; })();
				if (!p) throw new Error(`Parent plan node not found: "${parentRef}"`);
				parentId = p.id;
			}
			let plan = mp.getExecutionPlan({ parentId, worktree, parallelGroup, includeContainers });
			return {
				ok: true,
				planPath: mp.getPlanPath(),
				storeRev: store.rev || 1,
				updatedAt: store.updatedAt,
				...plan,
			};
		},

		'GET /mind/plan/reading': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let parentRef = String(req.searchParams.get('parent') || '').trim();
			let gate = String(req.searchParams.get('gate') || '').trim();
			let includeUpcoming = req.searchParams.get('includeUpcoming') === 'true'
				|| req.searchParams.get('includeUpcoming') === '1'
				|| req.searchParams.get('all') === 'true'
				|| req.searchParams.get('all') === '1';
			let parentId = null;
			if (parentRef) {
				let ql = parentRef.toLowerCase();
				let p = store.nodes.find(n => n.id === parentRef)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${parentRef}"`); return m[0] || null; })();
				if (!p) throw new Error(`Parent plan node not found: "${parentRef}"`);
				parentId = p.id;
			}
			let queue = mp.getReadingQueue({ parentId, gate, includeUpcoming });
			return {
				ok: true,
				planPath: mp.getPlanPath(),
				storeRev: store.rev || 1,
				updatedAt: store.updatedAt,
				...queue,
			};
		},

		'GET /mind/plan/stats': async () => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let nowMs = Date.now();
			let summary = mp.getSummary(nowMs);
			let activeNodes = [];
			let overdueNodes = [];
			for (let n of store.nodes) {
				let ev = mp.evaluateNodeTime(n, nowMs);
				if (ev.isActiveNow) activeNodes.push({ id: n.id, title: n.title, rangeLabel: ev.rangeLabel, badgeText: ev.badgeText });
				if (ev.isOverdue) overdueNodes.push({ id: n.id, title: n.title, rangeLabel: ev.rangeLabel, badgeText: ev.badgeText });
			}
			return {
				ok: true,
				planPath: mp.getPlanPath(),
				storeRev: store.rev || 1,
				updatedAt: store.updatedAt,
				summary,
				activeNodes,
				overdueNodes,
			};
		},

		'GET /mind/plan/get': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let ref = String(req.searchParams.get('id') || req.searchParams.get('ref') || '').trim();
			if (!ref) throw new Error('id/ref is required.');
			let nowMs = Date.now();
			let ql = ref.toLowerCase();
			let node = store.nodes.find(n => n.id === ref)
				|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${ref}"`); return m[0] || null; })();
			if (!node) throw new Error(`Plan node not found: "${ref}"`);
			let parent = node.parentId ? store.nodes.find(n => n.id === node.parentId) : null;
			let children = mp.getChildren(node.id).map(c => ({
				...c,
				time: mp.evaluateNodeTime(c, nowMs),
				execution: mp.evaluateNodeExecution(c, store),
				subtreeProgress: mp.getSubtreeProgress(c.id),
			}));
			let resolvedDocCol = mp.resolveNodeDocCollection ? mp.resolveNodeDocCollection(node.id, store) : { docCollection: node.docCollection || '', sourceNodeId: '', sourceTitle: '', inherited: false };
			return {
				ok: true,
				planPath: mp.getPlanPath(),
				storeRev: store.rev || 1,
				node: { ...node, resolvedDocCollection: resolvedDocCol, time: mp.evaluateNodeTime(node, nowMs), execution: mp.evaluateNodeExecution(node, store), subtreeProgress: mp.getSubtreeProgress(node.id) },
				parent: parent ? { ...parent, time: mp.evaluateNodeTime(parent, nowMs), execution: mp.evaluateNodeExecution(parent, store) } : null,
				children,
			};
		},

		'POST /mind/plan/create': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let title = String(body.title || '').trim();
			if (!title) throw new Error('title is required.');

			const resolveAnyRef = (ref) => {
				let r = String(ref || '').trim();
				let ql = r.toLowerCase();
				let found = store.nodes.find(n => n.id === r)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${r}"`); return m[0] || null; })();
				if (!found) throw new Error(`Plan node not found: "${r}"`);
				return found;
			};

			let parentId = null;
			if (body.parent) {
				parentId = resolveAnyRef(body.parent).id;
			}
			let dependsOn = [];
			if (Array.isArray(body.dependsOn) && body.dependsOn.length) {
				dependsOn = body.dependsOn.map(d => resolveAnyRef(d).id);
			}

			let docs = await resolveZoteroDocs(body.docs || []);
			let mv = Zotero.getMainWindow()?.ZoteroMindPlanView;
			let measuredSizes = mv?.isOpen ? mv.measureNodes?.() : null;
			let cleanDocCol = String(body.docCollection || '').trim();
			let ensuredCol = null;
			if (cleanDocCol && body.ensureCollection) {
				let libraryID = getUserLibraryID();
				let segments = cleanDocCol.split('/').map(s => s.trim()).filter(Boolean);
				let curParent = null;
				for (let seg of segments) {
					let existing = findChildCollectionByName(seg, curParent ? curParent.id : null, libraryID);
					if (existing) {
						curParent = existing;
					}
					else {
						let created = new Zotero.Collection({
							libraryID,
							name: seg,
							parentKey: curParent ? curParent.key : false,
						});
						await created.saveTx();
						curParent = created;
					}
				}
				if (curParent) ensuredCol = serializeCollectionByID(curParent.id, libraryID);
			}
			let node = await mp.createNode({
				parentId,
				kind: body.kind || 'plan',
				title,
				note: body.note || '',
				deliverable: body.deliverable || '',
				criteria: body.criteria || '',
				status: body.status || 'todo',
				schedule: body.schedule || null,
				docs,
				dependsOn,
				parallelGroup: body.parallelGroup || '',
				worktree: body.worktree || '',
				humanGate: body.humanGate || '',
				docCollection: cleanDocCol,
				x: body.x !== undefined ? body.x : null,
				y: body.y !== undefined ? body.y : null,
				measuredSizes,
				origin: 'api',
				actor: String(body.actor || 'cli'),
				opId: body.opId || '',
				allowOverlap: Boolean(body.allowOverlap),
				autoShift: Boolean(body.autoShift),
				enforceDailyCap: Boolean(body.enforceDailyCap),
			});
			let nowMs = Date.now();
			let scheduleCheck = null;
			if (node.humanGate && node.schedule?.date && mp.checkHumanGateScheduleConflicts) {
				let chk = mp.checkHumanGateScheduleConflicts(store, {
					schedule: node.schedule,
					humanGate: node.humanGate,
					status: node.status,
					excludeId: node.id,
				});
				let autoShifted = Boolean(body.autoShift && body.schedule?.date
					&& (body.schedule.date !== node.schedule.date || body.schedule.startTime !== node.schedule.startTime || body.schedule.endTime !== node.schedule.endTime));
				scheduleCheck = {
					date: node.schedule.date,
					dailyTotalMinutes: chk.dailyTotalMinutes,
					dailyCapMinutes: chk.dailyCapMinutes,
					exceedsDailyCap: chk.exceedsDailyCap,
					autoShifted: autoShifted ? { from: body.schedule, to: node.schedule } : null,
				};
			}
			let resolvedDocCol = mp.resolveNodeDocCollection ? mp.resolveNodeDocCollection(node.id, store) : { docCollection: node.docCollection || '', sourceNodeId: '', sourceTitle: '', inherited: false };
			return {
				ok: true,
				storeRev: store.rev || 1,
				node: { ...node, resolvedDocCollection: resolvedDocCol, time: mp.evaluateNodeTime(node, nowMs), execution: mp.evaluateNodeExecution(node, store), subtreeProgress: mp.getSubtreeProgress(node.id) },
				...(ensuredCol ? { collection: ensuredCol } : {}),
				...(scheduleCheck ? { scheduleCheck } : {}),
			};
		},

		'POST /mind/plan/update': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let ref = String(body.id || body.ref || '').trim();
			if (!ref) throw new Error('id/ref is required.');
			let ql = ref.toLowerCase();
			let target = store.nodes.find(n => n.id === ref)
				|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${ref}"`); return m[0] || null; })();
			if (!target) throw new Error(`Plan node not found: "${ref}"`);

			const resolveAnyRef = (r) => {
				let s = String(r || '').trim();
				let q = s.toLowerCase();
				let found = store.nodes.find(n => n.id === s)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(q)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === q); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(q)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${s}"`); return m[0] || null; })();
				if (!found) throw new Error(`Plan node not found: "${s}"`);
				return found;
			};

			let patch = {};
			if (body.title !== undefined) patch.title = body.title;
			if (body.kind !== undefined) patch.kind = body.kind;
			if (body.note !== undefined) patch.note = body.note;
			if (body.appendNote !== undefined) patch.appendNote = body.appendNote;
			if (body.deliverable !== undefined) patch.deliverable = body.deliverable;
			if (body.criteria !== undefined) patch.criteria = body.criteria;
			if (body.status !== undefined) patch.status = body.status;
			if (body.schedule !== undefined) patch.schedule = body.schedule;
			if (body.schedulePatch !== undefined) patch.schedulePatch = body.schedulePatch;
			if (Array.isArray(body.addDocs) && body.addDocs.length) {
				patch.addDocs = await resolveZoteroDocs(body.addDocs);
			}
			if (Array.isArray(body.removeDocs) && body.removeDocs.length) {
				patch.removeDocs = body.removeDocs;
			}
			if (body.parallelGroup !== undefined) patch.parallelGroup = body.parallelGroup;
			if (body.worktree !== undefined) patch.worktree = body.worktree;
			if (body.humanGate !== undefined) patch.humanGate = body.humanGate;
			let ensuredCol = null;
			if (body.docCollection !== undefined) {
				patch.docCollection = String(body.docCollection || '').trim();
				if (patch.docCollection && body.ensureCollection) {
					let libraryID = getUserLibraryID();
					let segments = patch.docCollection.split('/').map(s => s.trim()).filter(Boolean);
					let curParent = null;
					for (let seg of segments) {
						let existing = findChildCollectionByName(seg, curParent ? curParent.id : null, libraryID);
						if (existing) {
							curParent = existing;
						}
						else {
							let created = new Zotero.Collection({
								libraryID,
								name: seg,
								parentKey: curParent ? curParent.key : false,
							});
							await created.saveTx();
							curParent = created;
						}
					}
					if (curParent) ensuredCol = serializeCollectionByID(curParent.id, libraryID);
				}
			}
			if (Array.isArray(body.dependsOn)) {
				patch.dependsOn = body.dependsOn.map(d => resolveAnyRef(d).id);
			}
			if (Array.isArray(body.addDependsOn) && body.addDependsOn.length) {
				patch.addDependsOn = body.addDependsOn.map(d => resolveAnyRef(d).id);
			}
			if (Array.isArray(body.removeDependsOn) && body.removeDependsOn.length) {
				patch.removeDependsOn = body.removeDependsOn.map((d) => {
					try { return resolveAnyRef(d).id; }
					catch (_) { return String(d || '').trim(); }
				});
			}
			if (body.collapsed !== undefined) patch.collapsed = body.collapsed;
			if (body.x !== undefined) patch.x = body.x;
			if (body.y !== undefined) patch.y = body.y;

			let wasNotDone = target.status !== 'done';
			let willBecomeDone = wasNotDone && patch.status === 'done';
			let beforeReadyIds = null;
			let beforeWaitingHumanIds = null;
			if (willBecomeDone && mp.getExecutionPlan) {
				let beforeExec = mp.getExecutionPlan();
				beforeReadyIds = (beforeExec?.ready || []).map(x => x.id);
				beforeWaitingHumanIds = (beforeExec?.waitingHuman || []).map(x => x.id);
			}
			let requestedSched = patch.schedule || patch.schedulePatch || null;
			let prevSched = target.schedule ? { ...target.schedule } : null;

			let updated = await mp.updateNode(target.id, patch, {
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
				allowOverlap: Boolean(body.allowOverlap),
				autoShift: Boolean(body.autoShift),
				enforceDailyCap: Boolean(body.enforceDailyCap),
			});
			let nowMs = Date.now();
			let scheduleCheck = null;
			if (updated?.humanGate && updated.schedule?.date && requestedSched && mp.checkHumanGateScheduleConflicts) {
				let chk = mp.checkHumanGateScheduleConflicts(store, {
					schedule: updated.schedule,
					humanGate: updated.humanGate,
					status: updated.status,
					excludeId: updated.id,
				});
				let reqDate = requestedSched.date || prevSched?.date || '';
				let reqStart = requestedSched.startTime !== undefined ? requestedSched.startTime : (prevSched?.startTime || '');
				let reqEnd = requestedSched.endTime !== undefined ? requestedSched.endTime : (prevSched?.endTime || '');
				let autoShifted = Boolean(body.autoShift
					&& (reqDate !== updated.schedule.date || reqStart !== updated.schedule.startTime || reqEnd !== updated.schedule.endTime));
				scheduleCheck = {
					date: updated.schedule.date,
					dailyTotalMinutes: chk.dailyTotalMinutes,
					dailyCapMinutes: chk.dailyCapMinutes,
					exceedsDailyCap: chk.exceedsDailyCap,
					autoShifted: autoShifted ? { from: { date: reqDate, startTime: reqStart, endTime: reqEnd }, to: updated.schedule } : null,
				};
			}
			let resolvedDocCol = mp.resolveNodeDocCollection ? mp.resolveNodeDocCollection(updated.id, store) : { docCollection: updated.docCollection || '', sourceNodeId: '', sourceTitle: '', inherited: false };
			let resp = {
				ok: true,
				storeRev: store.rev || 1,
				node: { ...updated, resolvedDocCollection: resolvedDocCol, time: mp.evaluateNodeTime(updated, nowMs), execution: mp.evaluateNodeExecution(updated, store), subtreeProgress: mp.getSubtreeProgress(updated.id) },
				...(ensuredCol ? { collection: ensuredCol } : {}),
				...(scheduleCheck ? { scheduleCheck } : {}),
			};
			if (willBecomeDone && updated?.status === 'done') {
				Object.defineProperty(resp, '_autoRelayEvent', {
					enumerable: false,
					value: {
						type: 'plan-done',
						planId: updated.id,
						newlyDoneIds: [updated.id],
						beforeReadyIds,
						beforeWaitingHumanIds,
						actor: String(body.actor || 'cli'),
						noAutoRelay: Boolean(body.noAutoRelay),
					},
				});
				resp.autoRelay = { scheduled: !body.noAutoRelay, newlyDoneIds: [updated.id] };
			}
			return resp;
		},

		'POST /mind/plan/dep/add': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let resolve = (r) => {
				let s = String(r || '').trim();
				if (!s) throw new Error('Plan node ID or title is required.');
				let q = s.toLowerCase();
				let found = store.nodes.find(n => n.id === s)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(q)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === q); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(q)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${s}"`); return m[0] || null; })();
				if (!found) throw new Error(`Plan node not found: "${s}"`);
				return found;
			};
			let target = resolve(body.id || body.ref);
			let rawDeps = Array.isArray(body.deps) ? body.deps : (Array.isArray(body.after) ? body.after : (body.dep ? [body.dep] : []));
			if (!rawDeps.length) throw new Error('At least one prerequisite node is required.');
			let depIds = rawDeps.map(d => resolve(d).id);
			let updated = await mp.updateNode(target.id, { addDependsOn: depIds }, {
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
			});
			let nowMs = Date.now();
			return {
				ok: true,
				storeRev: store.rev || 1,
				addedDeps: depIds,
				node: { ...updated, time: mp.evaluateNodeTime(updated, nowMs), execution: mp.evaluateNodeExecution(updated, store), subtreeProgress: mp.getSubtreeProgress(updated.id) },
			};
		},

		'POST /mind/plan/dep/remove': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let resolve = (r) => {
				let s = String(r || '').trim();
				if (!s) throw new Error('Plan node ID or title is required.');
				let q = s.toLowerCase();
				let found = store.nodes.find(n => n.id === s)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(q)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === q); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(q)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${s}"`); return m[0] || null; })();
				if (!found) throw new Error(`Plan node not found: "${s}"`);
				return found;
			};
			let target = resolve(body.id || body.ref);
			let rawDeps = Array.isArray(body.deps) ? body.deps : (Array.isArray(body.after) ? body.after : (body.dep ? [body.dep] : []));
			if (!rawDeps.length) throw new Error('At least one prerequisite node to remove is required.');
			let depIds = rawDeps.map((d) => {
				try { return resolve(d).id; }
				catch (_) { return String(d || '').trim(); }
			});
			let updated = await mp.updateNode(target.id, { removeDependsOn: depIds }, {
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
			});
			let nowMs = Date.now();
			return {
				ok: true,
				storeRev: store.rev || 1,
				removedDeps: depIds,
				node: { ...updated, time: mp.evaluateNodeTime(updated, nowMs), execution: mp.evaluateNodeExecution(updated, store), subtreeProgress: mp.getSubtreeProgress(updated.id) },
			};
		},

		'POST /mind/plan/toggle': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let ref = String(body.id || body.ref || '').trim();
			if (!ref) throw new Error('id/ref is required.');
			let ql = ref.toLowerCase();
			let target = store.nodes.find(n => n.id === ref)
				|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${ref}"`); return m[0] || null; })();
			if (!target) throw new Error(`Plan node not found: "${ref}"`);
			let wasNotDone = target.status !== 'done';
			let beforeReadyIds = null;
			let beforeWaitingHumanIds = null;
			if (wasNotDone && mp.getExecutionPlan) {
				let beforeExec = mp.getExecutionPlan();
				beforeReadyIds = (beforeExec?.ready || []).map(x => x.id);
				beforeWaitingHumanIds = (beforeExec?.waitingHuman || []).map(x => x.id);
			}
			let updated = await mp.toggleDone(target.id, {
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
			});
			let nowMs = Date.now();
			let resp = {
				ok: true,
				storeRev: store.rev || 1,
				node: { ...updated, time: mp.evaluateNodeTime(updated, nowMs), execution: mp.evaluateNodeExecution(updated, store), subtreeProgress: mp.getSubtreeProgress(updated.id) },
			};
			if (wasNotDone && updated?.status === 'done') {
				Object.defineProperty(resp, '_autoRelayEvent', {
					enumerable: false,
					value: {
						type: 'plan-done',
						planId: updated.id,
						newlyDoneIds: [updated.id],
						beforeReadyIds,
						beforeWaitingHumanIds,
						actor: String(body.actor || 'cli'),
						noAutoRelay: Boolean(body.noAutoRelay),
					},
				});
				resp.autoRelay = { scheduled: !body.noAutoRelay, newlyDoneIds: [updated.id] };
			}
			return resp;
		},

		'POST /mind/plan/move': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let resolve = (ref) => {
				let q = String(ref || '').trim();
				let ql = q.toLowerCase();
				let found = store.nodes.find(n => n.id === q)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${q}"`); return m[0] || null; })();
				if (!found) throw new Error(`Plan node not found: "${q}"`);
				return found;
			};
			let target = resolve(body.id || body.ref);
			let nextParentId = body.root ? null : (body.parent ? resolve(body.parent).id : null);
			let moved = await mp.reparentNode(target.id, nextParentId, {
				autoPosition: body.keepPos ? false : true,
				shiftSubtree: true,
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
			});
			if (!moved) throw new Error('Cannot reparent node (cycle or invalid target).');
			let nowMs = Date.now();
			return {
				ok: true,
				storeRev: store.rev || 1,
				node: { ...moved, time: mp.evaluateNodeTime(moved, nowMs), execution: mp.evaluateNodeExecution(moved, store), subtreeProgress: mp.getSubtreeProgress(moved.id) },
			};
		},

		'POST /mind/plan/delete': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let ref = String(body.id || body.ref || '').trim();
			if (!ref) throw new Error('id/ref is required.');
			let ql = ref.toLowerCase();
			let target = store.nodes.find(n => n.id === ref)
				|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${ref}"`); return m[0] || null; })();
			if (!target) throw new Error(`Plan node not found: "${ref}"`);
			let deletedIds = await mp.deleteNode(target.id, !body.keepChildren, {
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
			});
			return { ok: true, storeRev: store.rev || 1, deletedIds, count: deletedIds.length };
		},

		'POST /mind/plan/doc/add': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let ref = String(body.id || body.ref || '').trim();
			if (!ref) throw new Error('plan id/ref is required.');
			let ql = ref.toLowerCase();
			let target = store.nodes.find(n => n.id === ref)
				|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${ref}"`); return m[0] || null; })();
			if (!target) throw new Error(`Plan node not found: "${ref}"`);

			let keys = Array.isArray(body.keys) ? body.keys : (body.key ? [body.key] : []);
			if (!keys.length) throw new Error('At least one document key is required.');
			let added = await resolveZoteroDocs(keys);
			let updated = await mp.updateNode(target.id, { addDocs: added }, {
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
			});
			let nowMs = Date.now();
			return {
				ok: true,
				storeRev: store.rev || 1,
				added,
				node: { ...updated, time: mp.evaluateNodeTime(updated, nowMs), execution: mp.evaluateNodeExecution(updated, store), subtreeProgress: mp.getSubtreeProgress(updated.id) },
			};
		},

		'POST /mind/plan/doc/remove': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let ref = String(body.id || body.ref || '').trim();
			let key = String(body.key || '').trim();
			if (!ref || !key) throw new Error('plan id/ref and document key are required.');
			let ql = ref.toLowerCase();
			let target = store.nodes.find(n => n.id === ref)
				|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
				|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${ref}"`); return m[0] || null; })();
			if (!target) throw new Error(`Plan node not found: "${ref}"`);
			let updated = await mp.updateNode(target.id, { removeDocs: [key] }, {
				origin: 'api',
				actor: String(body.actor || 'cli'),
				ifRev: body.ifRev,
			});
			let nowMs = Date.now();
			return {
				ok: true,
				storeRev: store.rev || 1,
				removedKey: key,
				node: { ...updated, time: mp.evaluateNodeTime(updated, nowMs), execution: mp.evaluateNodeExecution(updated, store), subtreeProgress: mp.getSubtreeProgress(updated.id) },
			};
		},

		'POST /mind/plan/layout': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let mv = Zotero.getMainWindow()?.ZoteroMindPlanView;
			let measuredSizes = mv?.isOpen ? mv.measureNodes?.() : null;
			await mp.autoLayout(measuredSizes, { origin: 'api', actor: String(req.data?.actor || 'cli') });
			let store = await mp.getState();
			return { ok: true, storeRev: store.rev || 1, count: store.nodes.length };
		},

		'POST /mind/plan/batch': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let body = req.data || {};
			let storeBefore = await mp.getState();
			let beforeDoneIds = new Set((storeBefore?.nodes || []).filter(n => n.status === 'done').map(n => n.id));
			let beforeExec = mp.getExecutionPlan ? mp.getExecutionPlan() : null;
			let beforeReadyIds = (beforeExec?.ready || []).map(x => x.id);
			let beforeWaitingHumanIds = (beforeExec?.waitingHuman || []).map(x => x.id);
			let mv = Zotero.getMainWindow()?.ZoteroMindPlanView;
			let measuredSizes = mv?.isOpen ? mv.measureNodes?.() : null;
			let batchRes = await mp.applyBatch({
				ops: body.ops,
				opId: body.opId || '',
				actor: String(body.actor || 'cli'),
				origin: 'api',
				measuredSizes,
				resolveDocs: resolveZoteroDocs,
			});
			let storeAfter = await mp.getState();
			let newlyDoneIds = (storeAfter?.nodes || [])
				.filter(n => n.status === 'done' && !beforeDoneIds.has(n.id))
				.map(n => n.id);
			if (newlyDoneIds.length && batchRes && typeof batchRes === 'object') {
				Object.defineProperty(batchRes, '_autoRelayEvent', {
					enumerable: false,
					value: {
						type: 'plan-done',
						planId: newlyDoneIds[0],
						newlyDoneIds,
						beforeReadyIds,
						beforeWaitingHumanIds,
						actor: String(body.actor || 'cli'),
						noAutoRelay: Boolean(body.noAutoRelay),
					},
				});
				batchRes.autoRelay = { scheduled: !body.noAutoRelay, newlyDoneIds };
			}
			return batchRes;
		},

		'GET /mind/plan/schedule-check': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let date = String(req.searchParams.get('date') || '').trim();
			let capRaw = req.searchParams.get('dailyCapMinutes');
			let dailyCapMinutes = capRaw ? Number(capRaw) : 90;
			return mp.auditHumanGateScheduleConflicts(store, {
				date,
				dailyCapMinutes: Number.isFinite(dailyCapMinutes) && dailyCapMinutes > 0 ? dailyCapMinutes : 90,
			});
		},

		'POST /mind/plan/archive': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let store = await mp.getState();
			let body = req.data || {};
			let actor = String(body.actor || 'cli');
			let mode = String(body.mode || (body.done ? 'done' : (body.ref || body.id ? 'node' : 'expired'))).toLowerCase();
			let dryRun = Boolean(body.dryRun);
			if (mode === 'done') {
				return await mp.archiveCompleted({ dryRun, origin: 'api', actor });
			}
			if (mode === 'node') {
				let ref = String(body.id || body.ref || '').trim();
				if (!ref) throw new Error('id/ref is required when archiving a specific node.');
				let ql = ref.toLowerCase();
				let target = store.nodes.find(n => n.id === ref)
					|| (() => { let m = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql)); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase() === ql); return m.length === 1 ? m[0] : null; })()
					|| (() => { let m = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql)); if (m.length > 1) throw new Error(`Ambiguous plan reference "${ref}"`); return m[0] || null; })();
				if (!target) throw new Error(`Plan node not found: "${ref}"`);
				return await mp.archiveNode(target.id, { includeSubtree: body.subtree !== false, dryRun, origin: 'api', actor });
			}
			let days = body.days !== undefined && body.days !== null ? Number(body.days) : null;
			return await mp.archiveExpired({ days, reason: 'manual-expired', dryRun, origin: 'api', actor });
		},

		'GET /mind/plan/archive/list': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let date = String(req.searchParams.get('date') || '').trim();
			let year = String(req.searchParams.get('year') || '').trim();
			let month = String(req.searchParams.get('month') || '').trim();
			let rebuild = req.searchParams.get('rebuild') === 'true' || req.searchParams.get('rebuild') === '1';
			if (date) {
				let day = await mp.getArchiveDay(date);
				return { ok: true, archiveDir: mp.getArchiveDir(), ...day };
			}
			let idx = await mp.getArchiveIndex({ rebuild });
			let days = idx.days || [];
			if (year) days = days.filter(d => d.year === year);
			if (month) {
				let mNorm = month.includes('-') ? month : `${year || ''}-${month.padStart(2, '0')}`;
				days = days.filter(d => (month.includes('-') ? `${d.year}-${d.month}` === mNorm : d.month === month.padStart(2, '0')));
			}
			return {
				ok: true,
				archiveDir: mp.getArchiveDir(),
				totalNodes: days.reduce((acc, d) => acc + d.count, 0),
				days,
			};
		},

		'POST /mind/plan/archive/restore': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let body = req.data || {};
			let date = String(body.date || '').trim();
			let id = body.id ? String(body.id).trim() : null;
			if (!date) throw new Error('date (YYYY-MM-DD) is required.');
			let mv = Zotero.getMainWindow()?.ZoteroMindPlanView;
			let measuredSizes = mv?.isOpen ? mv.measureNodes?.() : null;
			return await mp.restoreArchived(date, id, measuredSizes, { origin: 'api', actor: String(body.actor || 'cli') });
		},

		'POST /mind/plan/settings': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let body = req.data || {};
			let patch = {};
			if (body.autoArchiveEnabled !== undefined) patch.autoArchiveEnabled = Boolean(body.autoArchiveEnabled);
			if (body.autoArchiveDays !== undefined) patch.autoArchiveDays = Number(body.autoArchiveDays);
			let res = await mp.updateSettings(patch, { origin: 'api', actor: String(body.actor || 'cli') });
			return { ok: true, ...res };
		},

		'POST /mind/plan/open': async () => {
			let mv = Zotero.getMainWindow()?.ZoteroMindPlanView;
			if (!mv) throw new Error('ZoteroMindPlanView is not available.');
			await mv.open();
			return { ok: true, open: true };
		},

		'POST /mind/plan/close': async () => {
			let mv = Zotero.getMainWindow()?.ZoteroMindPlanView;
			if (!mv) throw new Error('ZoteroMindPlanView is not available.');
			mv.close();
			return { ok: true, open: false };
		},

		// ---- Mind Multi-Surface Native Cards (/mind/cards/*) ----

		'GET /mind/cards': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let q = req.searchParams;
			let cards = await mp.listCards({
				kind: q.get('kind') || '',
				status: q.get('status') || '',
				planId: q.get('planId') || '',
			});
			return { ok: true, count: cards.length, cardsDir: mp.getCardsDir(), cards };
		},

		'GET /mind/card': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let id = String(req.searchParams.get('id') || '').trim();
			if (!id) throw new Error('Missing card id query parameter.');
			let card = await mp.getCard(id);
			if (!card) {
				let e = new Error(`Card not found: "${id}"`);
				e.status = 404;
				throw e;
			}
			return { ok: true, card };
		},

		'GET /mind/cards/:id': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let id = String(req.pathParams?.id || '').trim();
			if (!id) throw new Error('Missing card id.');
			let card = await mp.getCard(id);
			if (!card) {
				let e = new Error(`Card not found: "${id}"`);
				e.status = 404;
				throw e;
			}
			return { ok: true, card };
		},

		'POST /mind/cards': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let body = req.data || {};
			let card = await mp.createCard(body, {
				actor: String(body.actor || 'cli'),
				origin: 'api',
			});
			return { ok: true, card };
		},

		'POST /mind/cards/create': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let body = req.data || {};
			let card = await mp.createCard(body, {
				actor: String(body.actor || 'cli'),
				origin: 'api',
			});
			return { ok: true, card };
		},

		'POST /mind/cards/update': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let body = req.data || {};
			let id = String(body.cardId || body.id || '').trim();
			if (!id) throw new Error('Missing cardId in request body.');
			let patch = { ...body };
			delete patch.cardId;
			let card = await mp.updateCard(id, patch, {
				actor: String(body.actor || 'cli'),
				origin: 'api',
			});
			return { ok: true, card };
		},

		'POST /mind/cards/radar-sync': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo?.syncCardWithRadar) throw new Error('ZoteroMindHerdr.syncCardWithRadar is not available.');
			let body = req.data || {};
			let id = String(body.cardId || body.id || '').trim();
			if (!id) throw new Error('Missing cardId.');
			return await mo.syncCardWithRadar(id);
		},

		'POST /mind/cards/radar-action': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo?.pushCardDecisionToRadar) throw new Error('ZoteroMindHerdr.pushCardDecisionToRadar is not available.');
			let body = req.data || {};
			let id = String(body.cardId || body.id || '').trim();
			if (!id) throw new Error('Missing cardId.');
			return await mo.pushCardDecisionToRadar(id, {
				actionId: String(body.actionId || body.action || 'contacted'),
				text: String(body.text || ''),
			});
		},

		'POST /mind/cards/boss-send': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo?.sendBossMessageFromCard) throw new Error('ZoteroMindHerdr.sendBossMessageFromCard is not available.');
			let body = req.data || {};
			let id = String(body.cardId || body.id || '').trim();
			if (!id) throw new Error('Missing cardId.');
			return await mo.sendBossMessageFromCard(id, {
				action: String(body.action || 'auto'),
				message: String(body.message || body.text || ''),
				dryRun: Boolean(body.dryRun),
			});
		},

		'POST /mind/cards/sync': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo?.syncCardStatus) throw new Error('ZoteroMindHerdr.syncCardStatus is not available.');
			let body = req.data || {};
			let id = String(body.cardId || body.id || '').trim();
			if (!id) throw new Error('Missing cardId in request body.');
			return await mo.syncCardStatus(id, {
				targetOverride: body.targetOverride && typeof body.targetOverride === 'object' ? body.targetOverride : null,
			});
		},

		'POST /mind/cards/:id/sync': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo?.syncCardStatus) throw new Error('ZoteroMindHerdr.syncCardStatus is not available.');
			let id = String(req.pathParams?.id || '').trim();
			if (!id) throw new Error('Missing card id.');
			let body = req.data || {};
			return await mo.syncCardStatus(id, {
				targetOverride: body.targetOverride && typeof body.targetOverride === 'object' ? body.targetOverride : null,
			});
		},

		'POST /mind/cards/launch': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo?.launchFromCard) throw new Error('ZoteroMindHerdr.launchFromCard is not available.');
			let body = req.data || {};
			let id = String(body.cardId || body.id || '').trim();
			if (!id) throw new Error('Missing cardId in request body.');
			return await mo.launchFromCard(id, {
				actionId: String(body.actionId || 'launch'),
				userConstraint: String(body.userConstraint || body.note || ''),
				selectedOptions: Array.isArray(body.selectedOptions) ? body.selectedOptions : [],
				text: String(body.text || body.note || ''),
				soulValues: Array.isArray(body.soulValues) ? body.soulValues : null,
				targetOverride: body.targetOverride && typeof body.targetOverride === 'object' ? body.targetOverride : null,
				forceNew: Boolean(body.forceNew),
			});
		},

		'POST /mind/cards/:id/launch': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo?.launchFromCard) throw new Error('ZoteroMindHerdr.launchFromCard is not available.');
			let id = String(req.pathParams?.id || '').trim();
			if (!id) throw new Error('Missing card id.');
			let body = req.data || {};
			return await mo.launchFromCard(id, {
				actionId: String(body.actionId || 'launch'),
				userConstraint: String(body.userConstraint || body.note || ''),
				selectedOptions: Array.isArray(body.selectedOptions) ? body.selectedOptions : [],
				text: String(body.text || body.note || ''),
				soulValues: Array.isArray(body.soulValues) ? body.soulValues : null,
				targetOverride: body.targetOverride && typeof body.targetOverride === 'object' ? body.targetOverride : null,
				forceNew: Boolean(body.forceNew),
			});
		},

		'PATCH /mind/cards/:id': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let id = String(req.pathParams?.id || '').trim();
			if (!id) throw new Error('Missing card id.');
			let body = req.data || {};
			let card = await mp.updateCard(id, body, {
				actor: String(body.actor || 'cli'),
				origin: 'api',
			});
			return { ok: true, card };
		},

		'POST /mind/cards/:id/respond': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let id = String(req.pathParams?.id || '').trim();
			if (!id) throw new Error('Missing card id.');
			let body = req.data || {};
			let res = await mp.respondCard(id, body, {
				actor: String(body.actor || 'cli'),
				origin: 'api',
			});
			return res;
		},

		'POST /mind/cards/:id/open': async (req) => {
			let cv = Zotero.getMainWindow()?.ZoteroMindCardView;
			if (!cv) throw new Error('ZoteroMindCardView is not available.');
			let id = String(req.pathParams?.id || '').trim();
			if (!id) throw new Error('Missing card id.');
			return await cv.openCard(id);
		},

		'DELETE /mind/cards/:id': async (req) => {
			let mp = Zotero.getMainWindow()?.ZoteroMindPlan;
			if (!mp) throw new Error('ZoteroMindPlan is not available.');
			let id = String(req.pathParams?.id || '').trim();
			if (!id) throw new Error('Missing card id.');
			let body = req.data || {};
			return await mp.deleteCard(id, {
				actor: String(body.actor || 'cli'),
				origin: 'api',
			});
		},

		// ---- Mind Herdr Control Plane (/mind/herdr/* + legacy /mind/orca/* aliases) ----

		'GET /mind/herdr/health': async () => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.getHealth();
		},

		'GET /mind/herdr/config': async () => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return { ok: true, config: await mo.getConfig() };
		},

		'POST /mind/herdr/config': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.updateConfig(req.data || {});
		},

		'GET /mind/herdr/bindings': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let scope = req.searchParams.get('scope') || '';
			return await mo.listBindings({ scope });
		},

		'GET /mind/herdr/relay': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let limit = parseInt(req.searchParams.get('limit') || '20', 10) || 20;
			return await mo.getAutoRelayStatus({ limit });
		},

		'POST /mind/herdr/relay': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let body = req.data || {};
			if (body.planId || (Array.isArray(body.newlyDoneIds) && body.newlyDoneIds.length)) {
				let ids = Array.isArray(body.newlyDoneIds) && body.newlyDoneIds.length
					? body.newlyDoneIds
					: [body.planId];
				return await mo.handlePlanDoneAutoRelay({
					newlyDoneIds: ids,
					actor: String(body.actor || 'cli'),
					dryRun: Boolean(body.dryRun),
					noAutoRelay: false,
				});
			}
			let relayPatch = {};
			if (body.enabled !== undefined) relayPatch.enabled = Boolean(body.enabled);
			if (body.maxConcurrentDispatch !== undefined) relayPatch.maxConcurrentDispatch = Number(body.maxConcurrentDispatch);
			if (body.notifyOnHumanGate !== undefined) relayPatch.notifyOnHumanGate = Boolean(body.notifyOnHumanGate);
			if (Object.keys(relayPatch).length) {
				let updated = await mo.updateConfig({ autoRelay: relayPatch });
				return { ok: true, config: updated.config?.autoRelay };
			}
			return await mo.getAutoRelayStatus();
		},

		'GET /mind/herdr/sessions': async () => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return { ok: true, sessions: await mo.getStickySessions() };
		},

		'GET /mind/herdr/lifecycle': async () => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.getLifecycleSummary();
		},

		'POST /mind/herdr/gc': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let body = req.data || {};
			return await mo.sweepLifecycleGc({
				dryRun: body.dryRun !== false && body.run !== true,
				includeWorktrees: body.includeWorktrees !== false,
				includeTabs: body.includeTabs !== false,
				includeUntrackedWorktrees: Boolean(body.includeUntrackedWorktrees),
			});
		},

		'GET /mind/herdr/memory': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let key = String(req.searchParams.get('key') || '').trim();
			let seriesId = String(req.searchParams.get('seriesId') || '').trim();
			return await mo.getDocMemory({ docKey: key, seriesId });
		},

		'POST /mind/herdr/wave': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let body = req.data || {};
			return await mo.dispatchWaveHeadless({
				parentId: body.parentId || body.parent || null,
				dryRun: Boolean(body.dryRun),
				note: String(body.note || ''),
			});
		},

		'POST /mind/herdr/motion-reject': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let body = req.data || {};
			return await mo.deriveNextVideoVersionOnRejection({
				planId: String(body.planId || body.plan || ''),
				docKey: String(body.docKey || body.doc || ''),
				userNote: String(body.note || body.userNote || ''),
				dryRun: Boolean(body.dryRun),
				dispatch: body.dispatch !== false,
			});
		},

		'GET /mind/herdr/discovery': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let env = req.searchParams.get('env') || '1002';
			let refresh = req.searchParams.get('refresh') === '1' || req.searchParams.get('refresh') === 'true';
			let data = await mo.discover(env, { refresh });
			return { ok: true, ...data };
		},

		'GET /mind/herdr/models': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let env = req.searchParams.get('env') || '1002';
			let agent = req.searchParams.get('agent') || '';
			let refresh = req.searchParams.get('refresh') === '1' || req.searchParams.get('refresh') === 'true';
			let data = await mo.getModels(env, { agent, refresh });
			return { ok: true, ...data };
		},

		'GET /mind/herdr/resolve': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let docKey = req.searchParams.get('docKey') || '';
			let planId = req.searchParams.get('planId') || '';
			let preset = req.searchParams.get('preset') || '';
			let data = await mo.resolveTarget({ docKey, planId, preset });
			return {
				ok: true,
				tier: data.tier,
				reason: data.reason,
				trace: data.trace,
				target: data.target,
				doc: data.docInfo ? {
					itemKey: data.docInfo.itemKey,
					attachmentKey: data.docInfo.attachmentKey,
					title: data.docInfo.title,
					collectionPath: data.docInfo.collectionPath,
					seriesId: data.docInfo.seriesId,
					revisionCount: data.docInfo.revisionCount,
					keepCount: data.docInfo.keepCount,
				} : null,
				linkedPlan: data.linkedPlanNode ? {
					id: data.linkedPlanNode.id,
					title: data.linkedPlanNode.title,
					status: data.linkedPlanNode.status,
					humanGate: data.linkedPlanNode.humanGate || '',
					worktree: data.linkedPlanNode.worktree || '',
				} : null,
			};
		},

		'POST /mind/herdr/bind': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.bindTarget(req.data || {});
		},

		'POST /mind/herdr/unbind': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.unbindTarget(req.data || {});
		},

		'POST /mind/herdr/trigger': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.trigger(req.data || {});
		},

		'GET /mind/herdr/runs': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let activeOnly = req.searchParams.get('activeOnly') === '1' || req.searchParams.get('activeOnly') === 'true';
			let ref = req.searchParams.get('ref') || '';
			let limit = parseInt(req.searchParams.get('limit') || '50', 10) || 50;
			let runs = await mo.getRuns({ activeOnly, ref, limit });
			return { ok: true, count: runs.length, runs };
		},

		'POST /mind/herdr/send': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let { runId, text, now = false } = req.data || {};
			return await mo.sendToRun(runId, text, { now: !!now });
		},

		'GET /mind/herdr/read': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let runId = req.searchParams.get('runId') || '';
			let limit = parseInt(req.searchParams.get('limit') || '10', 10) || 10;
			return await mo.readRun(runId, { limit });
		},

		'POST /mind/herdr/sync': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let { env = null, runId = null } = req.data || {};
			return await mo.syncActiveRuns({ env, runId });
		},

		'GET /mind/herdr/prompts': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let id = req.searchParams.get('id') || '';
			if (id) {
				let content = await mo.getPromptTemplate(id);
				return { ok: true, id, content };
			}
			let prompts = await mo.listPrompts();
			return { ok: true, prompts };
		},

		'POST /mind/herdr/prompts': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			let { id, content } = req.data || {};
			return await mo.setPromptTemplate(id, content);
		},

		'GET /mind/herdr/waiting': async () => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.getWaitingQueue();
		},

		'POST /mind/herdr/waiting/add': async (req) => {
			let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
			if (!mo) throw new Error('ZoteroMindHerdr is not available.');
			return await mo.pushToWaitingQueue(req.data || {});
		},

		'GET /mind/debug/status': async () => {
			let win = Zotero.getMainWindow();
			let doc = win?.document;
			let sidebar = doc?.getElementById('zotero-workspace-sidebar');
			let nav = sidebar?.querySelector('.zws-nav');
			let scroll = sidebar?.querySelector('.zws-scroll');
			let footer = sidebar?.querySelector('.zws-footer');
			let errors = [];
			try {
				errors = (Zotero.getErrors(true) || []).slice(-30);
			}
			catch (_) {}
			return {
				ok: true,
				sidebar: sidebar ? {
					mounted: sidebar.dataset?.mounted || null,
					hidden: sidebar.hasAttribute('hidden'),
					rect: sidebar.getBoundingClientRect?.(),
					navChildren: nav ? nav.childElementCount : -1,
					navRect: nav ? nav.getBoundingClientRect?.() : null,
					scrollChildren: scroll ? scroll.childElementCount : -1,
					footerExists: !!footer,
				} : null,
				errors,
			};
		},
	};

	// Register legacy /mind/orca/* aliases pointing to the exact same /mind/herdr/* handlers
	for (let [routeKey, fn] of Object.entries(HANDLERS)) {
		if (routeKey.includes(' /mind/herdr/')) {
			let legacyKey = routeKey.replace(' /mind/herdr/', ' /mind/orca/');
			if (!HANDLERS[legacyKey]) {
				HANDLERS[legacyKey] = fn;
			}
		}
	}

	function registerEndpoints() {
		// Group routes by path
		let byPath = new Map();
		for (let [routeKey, fn] of Object.entries(HANDLERS)) {
			let [method, routePath] = routeKey.split(' ');
			if (!byPath.has(routePath)) {
				byPath.set(routePath, {});
			}
			byPath.get(routePath)[method] = fn;
		}

		for (let [routePath, methodsMap] of byPath.entries()) {
			let methods = Object.keys(methodsMap);
			let isPublic = routePath === '/mind/ping';

			let Endpoint = function () {};
			Endpoint.prototype = {
				supportedMethods: methods,
				supportedDataTypes: ['application/json'],
				permitBookmarklet: false,
				async init(request) {
					try {
						if (!isPublic && !checkAuth(request)) {
							return jsonResponse(401, { ok: false, error: 'Unauthorized: invalid or missing X-Zmind-Token header.' });
						}
						let handler = methodsMap[request.method];
						if (!handler) {
							return jsonResponse(405, { ok: false, error: `Method ${request.method} not allowed.` });
						}
						let isLibraryWrite = request.method === 'POST'
							&& !routePath.startsWith('/mind/plan/')
							&& !routePath.startsWith('/mind/card')
							&& !routePath.startsWith('/mind/graph/')
							&& !routePath.startsWith('/mind/reader/')
							&& !routePath.startsWith('/mind/herdr/')
							&& !routePath.startsWith('/mind/orca/');
						let result = isLibraryWrite
							? await withLibraryWriteLock(() => handler(request))
							: await handler(request);
						let isPlanOrCardMutation = (request.method === 'POST' && routePath.startsWith('/mind/plan/') && routePath !== '/mind/plan/open' && routePath !== '/mind/plan/close')
							|| (request.method === 'POST' && routePath === '/mind/cards/:id/respond' && result?._autoRelayEvent);
						if (isPlanOrCardMutation) {
							try {
								let mo = Zotero.getMainWindow()?.ZoteroMindHerdr || Zotero.getMainWindow()?.ZoteroMindOrca;
								if (mo?.notifyExternalWrite) {
									let relayEvt = result?._autoRelayEvent || null;
									// Dispatch completely asynchronously so HTTP response never blocks on Herdr subprocesses
									Promise.resolve().then(() => {
										if (relayEvt) {
											return mo.notifyExternalWrite(relayEvt);
										}
										return mo.notifyExternalWrite({
											type: 'plan-updated',
											planId: result?.node?.id || '',
											nodeStatus: result?.node?.status || '',
										});
									}).catch((err) => {
										try { Zotero.logError(err); } catch (_) {}
									});
								}
							}
							catch (_) {}
						}
						return jsonResponse(200, result);
					}
					catch (e) {
						Zotero.logError(e);
						if (e?.code === 'CONFLICT' || e?.code === 'ACTIVE_RUN_EXISTS' || e?.code === 'SCHEDULE_CONFLICT' || e?.status === 409) {
							return jsonResponse(409, {
								ok: false,
								code: e.code || 'CONFLICT',
								error: e.message || 'Conflict',
								expectedRev: e.expectedRev,
								currentRev: e.currentRev,
								currentNode: e.currentNode,
								activeRun: e.activeRun,
								conflicts: e.conflicts,
								suggestedSlot: e.suggestedSlot,
							});
						}
						if (e?.status === 404) {
							return jsonResponse(404, { ok: false, error: e.message || 'Not Found' });
						}
						let msg = e?.message || String(e);
						if (/SQLITE_BUSY|database is locked/i.test(msg)) {
							return jsonResponse(503, { ok: false, code: 'BUSY', error: msg });
						}
						return jsonResponse(400, { ok: false, error: msg });
					}
				},
			};

			Zotero.Server.Endpoints[routePath] = Endpoint;
			REGISTERED_PATHS.push(routePath);
		}
	}

	function unregisterEndpoints() {
		while (REGISTERED_PATHS.length) {
			let p = REGISTERED_PATHS.pop();
			delete Zotero.Server.Endpoints[p];
		}
	}

	Zotero.MindBridge = {
		version: BRIDGE_VERSION,
		async invoke(method, routePath, { query = null, data = null } = {}) {
			let m = String(method || 'GET').toUpperCase();
			let handler = HANDLERS[`${m} ${routePath}`];
			if (!handler) {
				throw new Error(`Unknown MindBridge route: ${m} ${routePath}`);
			}
			let searchParams = new URLSearchParams();
			if (query && typeof query === 'object') {
				for (let [k, v] of Object.entries(query)) {
					if (v !== undefined && v !== null) {
						searchParams.set(k, String(v));
					}
				}
			}
			return await handler({
				method: m,
				pathname: routePath,
				searchParams,
				data: data && typeof data === 'object' ? data : {},
				headers: {},
			});
		},
		async startup() {
			await ensureToken();
			registerEndpoints();
			Zotero.debug(`Zotero MindBridge v${BRIDGE_VERSION} initialized (${REGISTERED_PATHS.length} endpoints)`);
		},
		shutdown() {
			unregisterEndpoints();
			Zotero.debug('Zotero MindBridge shut down');
		},
	};
})();
