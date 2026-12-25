/* global Zotero, ZoteroPane, IOUtils, PathUtils */
'use strict';

/**
 * ZoteroMindGraph — Persistent Note/Document Knowledge Graph Store
 *
 * Stored under ~/Zotero/mind-graph/graph.json (sibling to storage/, mind-sources/, mind-vocab/).
 * Supports:
 *   - Typed directed relations (引用 / 延伸 / 佐证 / 矛盾 / 前置 / 相关 / custom)
 *   - Automatic extraction & live sync of @[标题|ITEMKEY] mentions in PDF annotations & notes
 *   - Fuzzy search candidates for @ autocomplete inside annotations
 *   - Live CustomEvent('zotero-mind-graph-updated') broadcast for the Graph overlay UI
 */
var ZoteroMindGraph = window.ZoteroMindGraph = (function () {
	const SCHEMA_VERSION = 1;
	const MENTION_REGEX = /@\[([^\]|\n]+)\|([A-Za-z0-9]{4,16})\]/g;

	const DEFAULT_CATEGORIES = [
		{ id: 'references', label: '引用', color: '#4f46e5', description: '直接引用或提及另一篇文档/笔记' },
		{ id: 'extends', label: '延伸', color: '#2563eb', description: '在目标基础上深化或拓展' },
		{ id: 'supports', label: '佐证', color: '#059669', description: '提供证据、数据或案例支持' },
		{ id: 'contradicts', label: '矛盾', color: '#dc2626', description: '观点冲突、反例或修正' },
		{ id: 'prerequisite', label: '前置', color: '#d97706', description: '阅读当前文档前建议先了解' },
		{ id: 'related', label: '相关', color: '#64748b', description: '主题相近或存在一般关联' },
	];

	let _graph = null;
	let _loadPromise = null;
	let _saveTimer = null;
	let _notifierID = null;
	let _initialized = false;

	function getGraphDir() {
		return PathUtils.join(Zotero.DataDirectory.dir, 'mind-graph');
	}

	function getGraphPath() {
		return PathUtils.join(getGraphDir(), 'graph.json');
	}

	function emptyGraph() {
		return {
			version: SCHEMA_VERSION,
			updatedAt: new Date().toISOString(),
			categories: DEFAULT_CATEGORIES.map(c => ({ ...c })),
			relations: [],
		};
	}

	function normalizeGraph(parsed) {
		if (!parsed || typeof parsed !== 'object') return emptyGraph();
		let cats = Array.isArray(parsed.categories) && parsed.categories.length
			? parsed.categories.filter(c => c && c.id && c.label).map(c => ({
				id: String(c.id),
				label: String(c.label),
				color: String(c.color || '#64748b'),
				description: String(c.description || ''),
			}))
			: DEFAULT_CATEGORIES.map(c => ({ ...c }));
		// Ensure built-in defaults exist if missing
		for (let def of DEFAULT_CATEGORIES) {
			if (!cats.some(c => c.id === def.id)) {
				cats.push({ ...def });
			}
		}
		let rels = Array.isArray(parsed.relations)
			? parsed.relations.filter(r => r && r.id && r.sourceKey && r.targetKey).map(r => ({
				id: String(r.id),
				sourceKey: String(r.sourceKey),
				targetKey: String(r.targetKey),
				type: String(r.type || 'related'),
				label: String(r.label || ''),
				origin: String(r.origin || 'manual'),
				annotationKey: r.annotationKey ? String(r.annotationKey) : '',
				snippet: String(r.snippet || ''),
				createdAt: r.createdAt || new Date().toISOString(),
				updatedAt: r.updatedAt || r.createdAt || new Date().toISOString(),
			}))
			: [];
		return {
			version: SCHEMA_VERSION,
			updatedAt: parsed.updatedAt || new Date().toISOString(),
			categories: cats,
			relations: rels,
		};
	}

	function makeEdgeID() {
		let rand = Math.random().toString(36).slice(2, 8);
		return `rel_${Date.now().toString(36)}_${rand}`;
	}

	function emitUpdated() {
		try {
			window.dispatchEvent(new CustomEvent('zotero-mind-graph-updated', {
				detail: { updatedAt: _graph?.updatedAt || new Date().toISOString() },
			}));
		}
		catch (_) {}
	}

	async function ensureLoaded() {
		if (_graph) return _graph;
		if (_loadPromise) return _loadPromise;
		_loadPromise = (async () => {
			try {
				await Zotero.initializationPromise;
				let dir = getGraphDir();
				await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
				let filePath = getGraphPath();
				if (await IOUtils.exists(filePath)) {
					let raw = await IOUtils.readUTF8(filePath);
					_graph = normalizeGraph(JSON.parse(raw));
				}
				else {
					_graph = emptyGraph();
					await IOUtils.writeUTF8(filePath, JSON.stringify(_graph, null, 2));
				}
			}
			catch (e) {
				Zotero.logError(e);
				_graph = emptyGraph();
			}
			finally {
				_loadPromise = null;
			}
			return _graph;
		})();
		return _loadPromise;
	}

	async function reload() {
		_graph = null;
		let g = await ensureLoaded();
		emitUpdated();
		return g;
	}

	async function persistNow() {
		if (!_graph) return;
		try {
			_graph.updatedAt = new Date().toISOString();
			let dir = getGraphDir();
			await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
			let filePath = getGraphPath();
			let tmpPath = `${filePath}.tmp`;
			await IOUtils.writeUTF8(tmpPath, JSON.stringify(_graph, null, 2));
			await IOUtils.move(tmpPath, filePath);
			emitUpdated();
		}
		catch (e) {
			Zotero.logError(e);
		}
	}

	function schedulePersist() {
		clearTimeout(_saveTimer);
		_saveTimer = setTimeout(() => {
			void persistNow();
		}, 120);
	}

	function resolveOwnerItem(itemOrKey) {
		try {
			let item = typeof itemOrKey === 'string'
				? Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, itemOrKey)
				: itemOrKey;
			if (!item || item.deleted) return null;
			if (item.parentItemID) {
				let parent = Zotero.Items.get(item.parentItemID);
				if (parent && !parent.deleted) {
					if (parent.parentItemID) {
						let grand = Zotero.Items.get(parent.parentItemID);
						if (grand && !grand.deleted) return grand;
					}
					return parent;
				}
			}
			return item;
		}
		catch (_) {
			return null;
		}
	}

	function getCollectionPathForItem(item) {
		try {
			let cols = item?.getCollections?.() || [];
			if (!cols.length) return '';
			let cur = Zotero.Collections.get(cols[0]);
			let parts = [];
			let guard = 0;
			while (cur && guard++ < 15) {
				parts.unshift(cur.name || '');
				cur = cur.parentID ? Zotero.Collections.get(cur.parentID) : null;
			}
			return parts.filter(Boolean).join(' / ');
		}
		catch (_) {
			return '';
		}
	}

	function getPrimaryAttachment(item) {
		if (!item) return null;
		if (item.isAttachment?.()) return item;
		if (item.isNote?.() || item.isAnnotation?.()) return null;
		try {
			for (let id of item.getAttachments?.() || []) {
				let a = Zotero.Items.get(id);
				if (a && !a.deleted && (a.isPDFAttachment?.() || a.isEPUBAttachment?.() || a.isSnapshotAttachment?.())) {
					return a;
				}
			}
		}
		catch (_) {}
		return null;
	}

	function getItemDisplayTitle(item) {
		if (!item) return '(无标题)';
		try {
			if (item.isNote?.()) {
				return (item.getNoteTitle?.() || '').trim() || '(无标题笔记)';
			}
			let t = item.getField?.('title') || '';
			if (!t) {
				let att = getPrimaryAttachment(item);
				if (att) t = att.getField?.('title') || '';
			}
			return String(t || '(无标题)').trim();
		}
		catch (_) {
			return '(无标题)';
		}
	}

	function getItemFormat(item) {
		if (!item) return 'DOC';
		if (item.isNote?.()) return 'NOTE';
		let att = getPrimaryAttachment(item);
		if (att?.isPDFAttachment?.() || item.isPDFAttachment?.()) return 'PDF';
		if (att?.isEPUBAttachment?.() || item.isEPUBAttachment?.()) return 'EPUB';
		if (att?.isSnapshotAttachment?.()) return 'WEB';
		return 'DOC';
	}

	function getItemAnnotationCount(item) {
		try {
			let att = getPrimaryAttachment(item);
			return att ? (att.getAnnotations?.().length || 0) : 0;
		}
		catch (_) {
			return 0;
		}
	}

	function stripHtml(html) {
		return String(html || '')
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
			.replace(/<[^>]+>/g, '')
			.replace(/&nbsp;/gi, ' ')
			.replace(/&amp;/gi, '&')
			.replace(/&lt;/gi, '<')
			.replace(/&gt;/gi, '>')
			.replace(/&quot;/gi, '"');
	}

	function extractMentionsFromText(text) {
		let src = String(text || '');
		let results = [];
		let re = new RegExp(MENTION_REGEX.source, 'g');
		let match;
		while ((match = re.exec(src)) !== null) {
			let title = match[1].trim();
			let key = match[2].trim();
			let start = Math.max(0, match.index - 28);
			let end = Math.min(src.length, match.index + match[0].length + 28);
			let snippet = src.slice(start, end).replace(/\s+/g, ' ').trim();
			results.push({ title, key, snippet });
		}
		return results;
	}

	function normalizeCategoryID(type) {
		let raw = String(type || 'related').trim().toLowerCase();
		if (!raw) return 'related';
		return raw;
	}

	async function addRelation({
		sourceKey,
		targetKey,
		type = 'references',
		label = '',
		origin = 'manual',
		annotationKey = '',
		snippet = '',
	} = {}) {
		let g = await ensureLoaded();
		let srcOwner = resolveOwnerItem(sourceKey);
		let dstOwner = resolveOwnerItem(targetKey);
		let sKey = srcOwner ? srcOwner.key : String(sourceKey || '').trim();
		let tKey = dstOwner ? dstOwner.key : String(targetKey || '').trim();
		if (!sKey || !tKey) throw new Error('sourceKey and targetKey are required.');
		if (sKey === tKey) throw new Error('Cannot link a note/document to itself.');

		let normType = normalizeCategoryID(type);
		let annKey = annotationKey ? String(annotationKey).trim() : '';

		// Auto-register custom category if unknown
		if (!g.categories.some(c => c.id === normType)) {
			g.categories.push({
				id: normType,
				label: normType,
				color: '#0d9488',
				description: '自定义关联分类',
			});
		}

		// Deduplicate exact same edge
		let existing = g.relations.find(r =>
			r.sourceKey === sKey
			&& r.targetKey === tKey
			&& r.type === normType
			&& (r.annotationKey || '') === annKey
		);
		let now = new Date().toISOString();
		if (existing) {
			if (label !== undefined && label !== '') existing.label = String(label);
			if (snippet) existing.snippet = String(snippet);
			existing.updatedAt = now;
			schedulePersist();
			return existing;
		}

		let edge = {
			id: makeEdgeID(),
			sourceKey: sKey,
			targetKey: tKey,
			type: normType,
			label: String(label || ''),
			origin: String(origin || 'manual'),
			annotationKey: annKey,
			snippet: String(snippet || ''),
			createdAt: now,
			updatedAt: now,
		};
		g.relations.push(edge);
		schedulePersist();
		return edge;
	}

	async function updateRelation(id, patch = {}) {
		let g = await ensureLoaded();
		let edge = g.relations.find(r => r.id === id);
		if (!edge) throw new Error(`Relation not found: ${id}`);
		if (patch.type !== undefined && patch.type !== '') {
			let normType = normalizeCategoryID(patch.type);
			if (!g.categories.some(c => c.id === normType)) {
				g.categories.push({ id: normType, label: normType, color: '#0d9488', description: '自定义关联分类' });
			}
			edge.type = normType;
		}
		if (patch.label !== undefined) edge.label = String(patch.label);
		if (patch.snippet !== undefined) edge.snippet = String(patch.snippet);
		edge.updatedAt = new Date().toISOString();
		schedulePersist();
		return edge;
	}

	async function deleteRelation(id) {
		let g = await ensureLoaded();
		let idx = g.relations.findIndex(r => r.id === id);
		if (idx === -1) throw new Error(`Relation not found: ${id}`);
		let [removed] = g.relations.splice(idx, 1);
		schedulePersist();
		return removed;
	}

	async function syncMentionsForOrigin({ sourceKey, origin, annotationKey, text, defaultType = 'references' }) {
		let g = await ensureLoaded();
		let owner = resolveOwnerItem(sourceKey);
		let sKey = owner ? owner.key : String(sourceKey || '').trim();
		if (!sKey || !annotationKey) return { added: 0, removed: 0 };

		let mentions = extractMentionsFromText(text);
		let targetMap = new Map();
		for (let m of mentions) {
			let targetOwner = resolveOwnerItem(m.key);
			let tKey = targetOwner ? targetOwner.key : m.key;
			if (tKey && tKey !== sKey && !targetMap.has(tKey)) {
				targetMap.set(tKey, m.snippet);
			}
		}

		let added = 0;
		let removed = 0;
		let now = new Date().toISOString();

		// Remove stale mention-originated edges from this annotation/note
		let kept = [];
		for (let r of g.relations) {
			if (r.sourceKey === sKey && r.origin === origin && r.annotationKey === annotationKey) {
				if (targetMap.has(r.targetKey)) {
					r.snippet = targetMap.get(r.targetKey) || r.snippet;
					r.updatedAt = now;
					targetMap.delete(r.targetKey);
					kept.push(r);
				}
				else {
					removed++;
				}
			}
			else {
				kept.push(r);
			}
		}
		g.relations = kept;

		for (let [tKey, snippet] of targetMap.entries()) {
			g.relations.push({
				id: makeEdgeID(),
				sourceKey: sKey,
				targetKey: tKey,
				type: defaultType,
				label: '',
				origin,
				annotationKey,
				snippet: snippet || '',
				createdAt: now,
				updatedAt: now,
			});
			added++;
		}

		if (added > 0 || removed > 0) {
			schedulePersist();
		}
		return { added, removed };
	}

	async function listRelations({ key = '', type = '', origin = '' } = {}) {
		let g = await ensureLoaded();
		let filterKey = '';
		if (key) {
			let owner = resolveOwnerItem(key);
			filterKey = owner ? owner.key : String(key).trim();
		}
		let normType = type ? normalizeCategoryID(type) : '';
		let normOrigin = origin ? String(origin).trim().toLowerCase() : '';
		return g.relations.filter(r => {
			if (filterKey && r.sourceKey !== filterKey && r.targetKey !== filterKey) return false;
			if (normType && r.type !== normType) return false;
			if (normOrigin && r.origin !== normOrigin) return false;
			return true;
		});
	}

	function buildNodeMeta(item) {
		if (!item || item.deleted) return null;
		let att = getPrimaryAttachment(item);
		return {
			key: item.key,
			itemID: item.id,
			openItemID: att ? att.id : item.id,
			title: getItemDisplayTitle(item),
			path: getCollectionPathForItem(item),
			format: getItemFormat(item),
			isNote: !!item.isNote?.(),
			annotationCount: getItemAnnotationCount(item),
		};
	}

	async function getAllNodeMetaMap() {
		let map = new Map();
		try {
			await Zotero.initializationPromise;
			let items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, true, false, false);
			for (let it of items) {
				if (!it || it.deleted || it.isAnnotation?.()) continue;
				if (it.parentItemID) continue;
				let meta = buildNodeMeta(it);
				if (meta) map.set(meta.key, meta);
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
		return map;
	}

	async function getNodeContext(key, depth = 1) {
		let g = await ensureLoaded();
		let owner = resolveOwnerItem(key);
		let targetKey = owner ? owner.key : String(key || '').trim();
		if (!targetKey) throw new Error('key is required.');
		let maxDepth = Math.max(1, Math.min(3, Number(depth) || 1));

		let nodeMeta = await getAllNodeMetaMap();
		let enrichNode = (k) => {
			if (nodeMeta.has(k)) return nodeMeta.get(k);
			let resolved = resolveOwnerItem(k);
			if (resolved) {
				let meta = buildNodeMeta(resolved);
				if (meta) {
					let entry = { ...meta, key: k };
					nodeMeta.set(k, entry);
					return entry;
				}
			}
			return { key: k, title: `(未知条目 ${k})`, path: '', format: 'DOC', isNote: false };
		};

		let outgoing = g.relations.filter(r => r.sourceKey === targetKey).map(r => ({
			...r,
			target: enrichNode(r.targetKey),
		}));
		let incoming = g.relations.filter(r => r.targetKey === targetKey).map(r => ({
			...r,
			source: enrichNode(r.sourceKey),
		}));

		// Optional BFS neighborhood for depth >= 2
		let visited = new Set([targetKey]);
		let frontier = [targetKey];
		let neighborhoodEdges = [];
		let edgeIDs = new Set();
		for (let d = 0; d < maxDepth; d++) {
			let next = [];
			for (let cur of frontier) {
				for (let r of g.relations) {
					if (r.sourceKey === cur || r.targetKey === cur) {
						if (!edgeIDs.has(r.id)) {
							edgeIDs.add(r.id);
							neighborhoodEdges.push(r);
						}
						let other = r.sourceKey === cur ? r.targetKey : r.sourceKey;
						if (!visited.has(other)) {
							visited.add(other);
							next.push(other);
						}
					}
				}
			}
			frontier = next;
		}

		return {
			node: enrichNode(targetKey),
			outgoing,
			incoming,
			categories: g.categories,
			neighborhood: {
				depth: maxDepth,
				nodes: [...visited].map(enrichNode),
				relations: neighborhoodEdges,
			},
		};
	}

	async function getStats() {
		let g = await ensureLoaded();
		let nodeKeys = new Set();
		let byType = {};
		let byOrigin = {};
		for (let r of g.relations) {
			nodeKeys.add(r.sourceKey);
			nodeKeys.add(r.targetKey);
			byType[r.type] = (byType[r.type] || 0) + 1;
			byOrigin[r.origin] = (byOrigin[r.origin] || 0) + 1;
		}
		return {
			graphPath: getGraphPath(),
			totalRelations: g.relations.length,
			connectedNodes: nodeKeys.size,
			categories: g.categories.length,
			byType,
			byOrigin,
			updatedAt: g.updatedAt,
		};
	}

	async function searchMentionCandidates(query = '', excludeKey = '', limit = 14) {
		let nodeMeta = await getAllNodeMetaMap();
		let excludeOwner = excludeKey ? resolveOwnerItem(excludeKey) : null;
		let skipKey = excludeOwner ? excludeOwner.key : excludeKey;
		let q = String(query || '').trim().toLowerCase();

		let list = [...nodeMeta.values()].filter(n => n.key !== skipKey);
		if (!q) {
			return list.slice(0, limit);
		}

		let scored = [];
		for (let n of list) {
			let titleL = (n.title || '').toLowerCase();
			let pathL = (n.path || '').toLowerCase();
			let keyL = (n.key || '').toLowerCase();
			let score = 0;
			if (titleL === q) score = 1000;
			else if (titleL.startsWith(q)) score = 600;
			else if (titleL.includes(q)) score = 400;
			else if (pathL.includes(q)) score = 200;
			else if (keyL.includes(q)) score = 150;
			else {
				// Simple fuzzy subsequence check
				let qi = 0;
				for (let ci = 0; ci < titleL.length && qi < q.length; ci++) {
					if (titleL[ci] === q[qi]) qi++;
				}
				if (qi === q.length) score = 80;
			}
			if (score > 0) scored.push({ node: n, score });
		}
		scored.sort((a, b) => b.score - a.score || (a.node.title || '').localeCompare(b.node.title || '', 'zh-CN'));
		return scored.slice(0, limit).map(x => x.node);
	}

	async function openItemByKey(key) {
		try {
			let item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key);
			if (!item || item.deleted) return false;
			let owner = resolveOwnerItem(item);
			if (!owner) return false;
			if (owner.isNote?.()) {
				await Zotero.Notes.open(owner.id);
				return true;
			}
			let att = getPrimaryAttachment(owner);
			if (att && (att.isPDFAttachment?.() || att.isEPUBAttachment?.() || att.isSnapshotAttachment?.())) {
				await Zotero.Reader.open(att.id);
				return true;
			}
			await ZoteroPane.selectItem(owner.id);
			return true;
		}
		catch (e) {
			Zotero.logError(e);
			return false;
		}
	}

	function init() {
		if (_initialized) return;
		_initialized = true;
		void ensureLoaded();

		if (Zotero.Notifier?.registerObserver) {
			_notifierID = Zotero.Notifier.registerObserver({
				notify: async (event, type, ids) => {
					if (type !== 'item' || (event !== 'add' && event !== 'modify')) return;
					for (let id of ids) {
						try {
							let item = Zotero.Items.get(id);
							if (!item || item.deleted) continue;
							if (item.isAnnotation?.()) {
								let comment = item.annotationComment || '';
								let owner = resolveOwnerItem(item);
								if (owner && (comment.includes('@[') || _graph?.relations?.some(r => r.annotationKey === item.key))) {
									await syncMentionsForOrigin({
										sourceKey: owner.key,
										origin: 'annotation',
										annotationKey: item.key,
										text: comment,
										defaultType: 'references',
									});
								}
							}
							else if (item.isNote?.()) {
								let plain = stripHtml(item.getNote?.() || '');
								let owner = resolveOwnerItem(item);
								if (owner && (plain.includes('@[') || _graph?.relations?.some(r => r.annotationKey === item.key))) {
									await syncMentionsForOrigin({
										sourceKey: owner.key,
										origin: 'note',
										annotationKey: item.key,
										text: plain,
										defaultType: 'references',
									});
								}
							}
						}
						catch (_) {}
					}
				},
			}, ['item'], 'mindGraph');
		}

		window.addEventListener('unload', () => {
			if (_notifierID && Zotero.Notifier?.unregisterObserver) {
				try { Zotero.Notifier.unregisterObserver(_notifierID); }
				catch (_) {}
				_notifierID = null;
			}
			clearTimeout(_saveTimer);
		});
	}

	if (document.readyState === 'loading') {
		window.addEventListener('DOMContentLoaded', () => init(), { once: true });
	}
	else {
		init();
	}

	return {
		DEFAULT_CATEGORIES,
		getGraphPath,
		ensureLoaded,
		reload,
		getCategories: async () => (await ensureLoaded()).categories,
		getGraphData: async () => {
			let g = await ensureLoaded();
			let nodeMetaMap = await getAllNodeMetaMap();
			// Resolve any relation endpoints referencing child attachments/notes or standalone keys
			for (let r of g.relations) {
				for (let rawKey of [r.sourceKey, r.targetKey]) {
					if (!rawKey || nodeMetaMap.has(rawKey)) continue;
					let resolved = resolveOwnerItem(rawKey);
					if (resolved) {
						let meta = buildNodeMeta(resolved);
						if (meta) {
							nodeMetaMap.set(rawKey, { ...meta, key: rawKey });
						}
					}
				}
			}
			return {
				version: g.version,
				updatedAt: g.updatedAt,
				categories: g.categories,
				relations: g.relations,
				nodes: [...nodeMetaMap.values()],
			};
		},
		listRelations,
		getNodeContext,
		getStats,
		addRelation,
		updateRelation,
		deleteRelation,
		syncMentionsForOrigin,
		extractMentionsFromText,
		searchMentionCandidates,
		resolveOwnerItem,
		openItemByKey,
	};
})();
