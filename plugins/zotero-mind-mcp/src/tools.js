/* global Zotero */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPModules = root.ZoteroMindMCPModules || {});

	async function callBridge(method, routePath, { query = null, data = null } = {}) {
		if (!Zotero.MindBridge || typeof Zotero.MindBridge.invoke !== 'function') {
			throw new Error('zotero-mind-bridge plugin is not loaded or does not support in-process invoke().');
		}
		return await Zotero.MindBridge.invoke(method, routePath, { query, data });
	}

	function requireWikiStore(controller) {
		const store = controller?.wikiStore || Zotero.MindMCP?.wikiStore;
		if (!store) {
			throw new Error('Mind Wiki store is not initialized.');
		}
		return store;
	}

	async function listZoteroTopLevelItems(limit = 500) {
		const libraryID = Zotero.Libraries.userLibraryID;
		const s = new Zotero.Search({ libraryID });
		s.addCondition('deleted', 'false');
		const ids = await s.search();
		const items = await Zotero.Items.getAsync(ids);
		const out = [];
		for (const it of items) {
			if (!it || it.deleted || !it.isRegularItem()) continue;
			out.push({
				key: it.key,
				itemType: it.itemType,
				title: it.getField('title') || '(Untitled)',
				dateModified: it.dateModified || '',
				dateAdded: it.dateAdded || '',
				tags: it.getTags().map(t => t.tag),
			});
		}
		out.sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''));
		return out.slice(0, limit);
	}

	function buildTools(controller) {
		const wikiCore = root.ZoteroMindMCPCore.wiki;
		return [
			// ================================================================
			// A. LLM Wiki — Compiled Interlinked Markdown Knowledge Base
			// ================================================================
			{
				name: 'wiki_status',
				access: 'read',
				description: 'Get LLM Wiki overview: directory path, compiled page counts (sources/concepts/entities/syntheses), compiled Zotero sources count, and total Zotero library items.',
				inputSchema: { type: 'object', properties: {} },
				async handler() {
					const store = requireWikiStore(controller);
					const summary = await store.getStatusSummary();
					let libraryItems = 0;
					let uncompiledCount = null;
					try {
						const allItems = await listZoteroTopLevelItems(2000);
						libraryItems = allItems.length;
						const compiledSet = new Set(summary.compiledZoteroKeys);
						uncompiledCount = allItems.filter(it => !compiledSet.has(it.key)).length;
					}
					catch (_) {}
					return {
						ok: true,
						wikiDir: summary.wikiDir,
						totalFiles: summary.totalFiles,
						contentPages: summary.contentPages,
						counts: summary.counts,
						compiledSourcesCount: summary.compiledSourcesCount,
						libraryRegularItems: libraryItems,
						uncompiledSourcesCount: uncompiledCount,
					};
				},
			},
			{
				name: 'wiki_read_index',
				access: 'read',
				description: 'Read the LLM Wiki master catalog (index.md) and optionally SCHEMA.md. Always call this first when answering questions from the knowledge base.',
				inputSchema: {
					type: 'object',
					properties: {
						includeSchema: { type: 'boolean', description: 'Also return SCHEMA.md conventions (default: false).' },
						includeRecentLog: { type: 'boolean', description: 'Also return tail of log.md (default: false).' },
					},
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					const idx = await store.readRawFile('index.md');
					const result = {
						ok: true,
						wikiDir: store.wikiDir,
						index: idx ? idx.content : '',
					};
					if (args?.includeSchema) {
						const schema = await store.readRawFile('SCHEMA.md');
						result.schema = schema ? schema.content : '';
					}
					if (args?.includeRecentLog) {
						const log = await store.readRawFile('log.md');
						const text = log ? log.content : '';
						result.recentLog = text.length > 4000 ? text.slice(-4000) : text;
					}
					return result;
				},
			},
			{
				name: 'wiki_list_pages',
				access: 'read',
				description: 'List compiled Markdown pages in the LLM Wiki with category, frontmatter tags, zotero_key, outgoing [[wikilinks]], and incoming backlink counts.',
				inputSchema: {
					type: 'object',
					properties: {
						category: { type: 'string', enum: ['sources', 'concepts', 'entities', 'syntheses', 'meta'], description: 'Optional category filter.' },
						tag: { type: 'string', description: 'Optional frontmatter tag filter.' },
						limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max pages (default: 200).' },
					},
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					const pages = await store.loadAllPages();
					const max = Math.max(1, Math.min(500, Number(args?.limit) || 200));
					const filtered = pages.filter(p => {
						if (args?.category && p.category !== args.category) return false;
						if (args?.tag) {
							const tags = Array.isArray(p.frontmatter?.tags) ? p.frontmatter.tags.map(t => String(t).toLowerCase()) : [];
							if (!tags.includes(String(args.tag).toLowerCase())) return false;
						}
						return true;
					});
					return {
						ok: true,
						total: filtered.length,
						pages: filtered.slice(0, max).map(p => ({
							path: p.path,
							title: p.title,
							category: p.category,
							summary: p.summary,
							zoteroKey: p.frontmatter?.zotero_key || null,
							tags: Array.isArray(p.frontmatter?.tags) ? p.frontmatter.tags : [],
							linksCount: (p.links || []).length,
							backlinksCount: (p.backlinks || []).length,
							mtimeMs: p.mtimeMs,
						})),
					};
				},
			},
			{
				name: 'wiki_read_page',
				access: 'read',
				description: 'Read a wiki Markdown page by relative path (e.g. "concepts/agent-hub.md", "sources/ABCD1234.md", "SCHEMA.md", "log.md"), including parsed frontmatter, outgoing links, and backlinks.',
				inputSchema: {
					type: 'object',
					properties: {
						path: { type: 'string', description: 'Relative path inside the wiki (e.g. "concepts/llm-wiki.md").' },
					},
					required: ['path'],
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					return await store.readPage(args.path);
				},
			},
			{
				name: 'wiki_search',
				access: 'read',
				description: 'Instant local full-text, title, path, and tag search across all compiled Markdown wiki pages (zero embedding API cost).',
				inputSchema: {
					type: 'object',
					properties: {
						query: { type: 'string', description: 'Keywords to search across wiki titles, paths, tags, and content.' },
						category: { type: 'string', enum: ['sources', 'concepts', 'entities', 'syntheses'], description: 'Optional category filter.' },
						tag: { type: 'string', description: 'Optional frontmatter tag filter.' },
						limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max matches (default: 20).' },
					},
					required: ['query'],
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					const pages = await store.loadAllPages();
					const hits = wikiCore.searchPages(pages, {
						query: args.query,
						category: args.category || null,
						tag: args.tag || null,
						limit: args.limit || 20,
					});
					return { ok: true, query: args.query, total: hits.length, hits };
				},
			},
			{
				name: 'wiki_write_page',
				access: 'write',
				description: 'Create or update a Markdown page in the LLM Wiki (e.g. sources/<slug>.md, concepts/<slug>.md, entities/<slug>.md, syntheses/<slug>.md). Automatically updates index.md and appends to log.md unless disabled.',
				inputSchema: {
					type: 'object',
					properties: {
						path: { type: 'string', description: 'Relative Markdown path (e.g. "concepts/llm-wiki.md" or "sources/ABCD1234-paper.md").' },
						content: { type: 'string', description: 'Full Markdown content including YAML frontmatter and [[wikilinks]].' },
						summary: { type: 'string', description: 'One-line catalog summary for index.md (auto-extracted if omitted).' },
						autoUpdateIndex: { type: 'boolean', description: 'Automatically upsert entry into index.md (default: true).' },
						logAction: { type: 'string', enum: ['ingest', 'query', 'update', 'lint', 'none'], description: 'Log action type to append to log.md (default: update; use "none" to skip).' },
						logDetails: { type: 'string', description: 'Optional short note for log.md.' },
					},
					required: ['path', 'content'],
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					return await store.writePage({
						path: args.path,
						content: args.content,
						summary: args.summary || '',
						autoUpdateIndex: args.autoUpdateIndex !== false,
						logAction: args.logAction === 'none' ? null : (args.logAction || 'update'),
						logDetails: args.logDetails || '',
					});
				},
			},
			{
				name: 'wiki_append_log',
				access: 'write',
				description: 'Append a chronological ingest / query / update / lint entry to log.md.',
				inputSchema: {
					type: 'object',
					properties: {
						action: { type: 'string', enum: ['ingest', 'query', 'update', 'lint'], description: 'Operation type.' },
						title: { type: 'string', description: 'Short log entry heading.' },
						details: { type: 'string', description: 'Brief summary of what changed, contradictions flagged, or insights found.' },
						pagesTouched: { type: 'array', items: { type: 'string' }, description: 'Relative wiki paths touched.' },
					},
					required: ['action', 'title'],
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					return await store.appendLog(args);
				},
			},
			{
				name: 'wiki_delete_page',
				access: 'write',
				destructive: true,
				description: 'Delete a compiled Markdown page from the LLM Wiki and remove its entry from index.md.',
				inputSchema: {
					type: 'object',
					properties: {
						path: { type: 'string', description: 'Relative path of the page to delete.' },
					},
					required: ['path'],
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					return await store.deletePage(args.path);
				},
			},
			{
				name: 'wiki_list_uncompiled',
				access: 'read',
				description: 'Find Zotero library items that have not yet been compiled into wiki/sources/*.md (matched via zotero_key frontmatter), sorted by most recently modified.',
				inputSchema: {
					type: 'object',
					properties: {
						collection: { type: 'string', description: 'Optional collection key or path to scope uncompiled items.' },
						limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max items to return (default: 30).' },
					},
				},
				async handler(args) {
					const store = requireWikiStore(controller);
					const summary = await store.getStatusSummary();
					const compiledSet = new Set(summary.compiledZoteroKeys);
					const limit = Math.max(1, Math.min(200, Number(args?.limit) || 30));

					let candidates;
					if (args?.collection) {
						const res = await callBridge('POST', '/mind/items/search', {
							data: { collection: args.collection, limit: 200 },
						});
						candidates = (res.items || []).map(it => ({
							key: it.key,
							itemType: it.itemType,
							title: it.title,
							dateModified: it.dateModified || '',
							collections: it.collections || [],
							tags: it.tags || [],
						}));
					}
					else {
						candidates = await listZoteroTopLevelItems(500);
					}

					const uncompiled = candidates.filter(it => !compiledSet.has(it.key));
					return {
						ok: true,
						compiledSourcesCount: compiledSet.size,
						totalScanned: candidates.length,
						uncompiledCount: uncompiled.length,
						items: uncompiled.slice(0, limit),
					};
				},
			},
			{
				name: 'wiki_lint',
				access: 'read',
				description: 'Run a structural health check on the LLM Wiki: detects broken [[wikilinks]], orphan pages (no backlinks), pages missing from index.md, stale index.md links, and deleted Zotero source keys.',
				inputSchema: { type: 'object', properties: {} },
				async handler() {
					const store = requireWikiStore(controller);
					const pages = await store.loadAllPages({ forceRefresh: true });
					const idx = await store.readRawFile('index.md');
					let knownKeys = null;
					try {
						const allItems = await listZoteroTopLevelItems(5000);
						knownKeys = new Set(allItems.map(it => it.key));
					}
					catch (_) {}
					return {
						ok: true,
						...wikiCore.lintPages(pages, idx ? idx.content : '', knownKeys),
					};
				},
			},

			// ================================================================
			// B. Library Context, Search & Items (zotero-mind-bridge)
			// ================================================================
			{
				name: 'get_context',
				access: 'read',
				description: 'Get current Zotero workspace context: active Reader tab, all open readers, selected collection, and selected items.',
				inputSchema: { type: 'object', properties: {} },
				async handler() {
					return await callBridge('GET', '/mind/context');
				},
			},
			{
				name: 'search_items',
				access: 'read',
				description: 'Search Zotero library items by keyword, collection (key or path), tag, itemType, or fulltext.',
				inputSchema: {
					type: 'object',
					properties: {
						query: { type: 'string', description: 'Search keywords.' },
						collection: { type: 'string', description: 'Collection key or path (e.g. "01 技术与工程/AI").' },
						tag: { type: 'string', description: 'Filter by tag name.' },
						itemType: { type: 'string', description: 'Filter by Zotero itemType (e.g. journalArticle, document, book, report).' },
						fulltext: { type: 'boolean', description: 'Search inside indexed fulltext as well as metadata.' },
						includeAttachments: { type: 'boolean', description: 'Include standalone/child attachments in results.' },
						limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max items (default: 30).' },
					},
				},
				async handler(args) {
					return await callBridge('POST', '/mind/items/search', { data: args });
				},
			},
			{
				name: 'get_item',
				access: 'read',
				description: 'Get full metadata, attachments, local file paths, collections, tags, and child notes for a Zotero item (defaults to active Reader document if key is omitted).',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Zotero item or attachment key (optional).' },
					},
				},
				async handler(args) {
					return await callBridge('GET', '/mind/items/get', { query: args.key ? { key: args.key } : {} });
				},
			},
			{
				name: 'get_item_text',
				access: 'read',
				isHeavy: (args) => Boolean(args?.reindex),
				description: 'Read cached full text of a PDF/EPUB item or attachment (defaults to active Reader document).',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Item or attachment key (optional).' },
						maxChars: { type: 'integer', minimum: 500, maximum: 200000, description: 'Max characters to return (default: 60000).' },
						reindex: { type: 'boolean', description: 'Force Zotero fulltext re-extraction if missing.' },
					},
				},
				async handler(args) {
					return await callBridge('GET', '/mind/items/text', {
						query: {
							key: args.key,
							maxChars: args.maxChars,
							reindex: args.reindex ? '1' : undefined,
						},
					});
				},
			},
			{
				name: 'create_item',
				access: 'write',
				description: 'Create a new Zotero library item with metadata, creators, collection, and tags.',
				inputSchema: {
					type: 'object',
					properties: {
						title: { type: 'string', description: 'Item title.' },
						itemType: { type: 'string', description: 'Zotero itemType (default: document).' },
						creators: { type: 'array', items: { type: 'string' }, description: 'Author names.' },
						url: { type: 'string', description: 'Source URL.' },
						date: { type: 'string', description: 'Publication date.' },
						abstract: { type: 'string', description: 'Abstract / summary.' },
						collection: { type: 'string', description: 'Target collection key or path.' },
						tags: { type: 'array', items: { type: 'string' }, description: 'Tags to attach.' },
						fields: { type: 'object', description: 'Additional Zotero fields as key-value pairs.' },
					},
					required: ['title'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/items/create', { data: args });
				},
			},
			{
				name: 'update_item',
				access: 'write',
				description: 'Update an existing Zotero item metadata, fields, creators, or tags.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Target item key.' },
						title: { type: 'string' },
						creators: { type: 'array', items: { type: 'string' } },
						url: { type: 'string' },
						date: { type: 'string' },
						abstract: { type: 'string' },
						fields: { type: 'object' },
						addTags: { type: 'array', items: { type: 'string' } },
						removeTags: { type: 'array', items: { type: 'string' } },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/items/update', { data: args });
				},
			},
			{
				name: 'delete_item',
				access: 'write',
				destructive: true,
				description: 'Move a Zotero item to trash or permanently delete it.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Item key to delete.' },
						permanent: { type: 'boolean', description: 'Permanently erase instead of moving to trash (default: false).' },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/items/delete', { data: args });
				},
			},
			{
				name: 'move_item_collections',
				access: 'write',
				description: 'Add or remove a Zotero item from collections/folders.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Item key.' },
						add: { type: 'array', items: { type: 'string' }, description: 'Collection keys or paths to add.' },
						remove: { type: 'array', items: { type: 'string' }, description: 'Collection keys or paths to remove.' },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/items/move', { data: args });
				},
			},
			{
				name: 'tag_item',
				access: 'write',
				description: 'Add or remove tags on a Zotero item.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Item key.' },
						add: { type: 'array', items: { type: 'string' }, description: 'Tags to add.' },
						remove: { type: 'array', items: { type: 'string' }, description: 'Tags to remove.' },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/items/tag', { data: args });
				},
			},
			{
				name: 'import_file',
				access: 'write',
				heavy: true,
				description: 'Import a local PDF/EPUB file on the host Mac into Zotero (optionally into a collection or under a parent item).',
				inputSchema: {
					type: 'object',
					properties: {
						filePath: { type: 'string', description: 'Absolute file path on the host Mac.' },
						collection: { type: 'string', description: 'Target collection key or path.' },
						title: { type: 'string', description: 'Optional parent item title.' },
						tags: { type: 'array', items: { type: 'string' } },
						parentKey: { type: 'string', description: 'Attach under an existing parent item key.' },
					},
					required: ['filePath'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/items/import', { data: args });
				},
			},

			// ================================================================
			// C. Collections, Tags & Saved Searches
			// ================================================================
			{
				name: 'list_collections',
				access: 'read',
				description: 'List all Zotero collections/folders with full hierarchical paths and item counts.',
				inputSchema: { type: 'object', properties: {} },
				async handler() {
					return await callBridge('GET', '/mind/collections');
				},
			},
			{
				name: 'get_collection',
				access: 'read',
				description: 'Get details, subcollections, and items inside a collection by key or path.',
				inputSchema: {
					type: 'object',
					properties: {
						ref: { type: 'string', description: 'Collection key or path.' },
						limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max items (default: 50).' },
					},
					required: ['ref'],
				},
				async handler(args) {
					return await callBridge('GET', '/mind/collections/get', { query: { ref: args.ref, limit: args.limit } });
				},
			},
			{
				name: 'create_collection',
				access: 'write',
				description: 'Create a collection/folder (supports nested paths like "A/B/C" with parents: true).',
				inputSchema: {
					type: 'object',
					properties: {
						name: { type: 'string', description: 'Collection name or full path.' },
						parent: { type: 'string', description: 'Optional parent collection key or path.' },
						parents: { type: 'boolean', description: 'Auto-create missing parent folders along path.' },
						ifNotExists: { type: 'boolean', description: 'Return existing collection if already present.' },
					},
					required: ['name'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/collections/create', { data: args });
				},
			},
			{
				name: 'rename_collection',
				access: 'write',
				description: 'Rename an existing collection.',
				inputSchema: {
					type: 'object',
					properties: {
						ref: { type: 'string', description: 'Collection key or path.' },
						newName: { type: 'string', description: 'New collection name.' },
					},
					required: ['ref', 'newName'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/collections/rename', { data: args });
				},
			},
			{
				name: 'move_collection',
				access: 'write',
				description: 'Move a collection under a new parent collection or to library root.',
				inputSchema: {
					type: 'object',
					properties: {
						ref: { type: 'string', description: 'Collection key or path.' },
						parent: { type: 'string', description: 'Target parent collection key or path.' },
						root: { type: 'boolean', description: 'Move to top-level root.' },
					},
					required: ['ref'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/collections/move', { data: args });
				},
			},
			{
				name: 'delete_collection',
				access: 'write',
				destructive: true,
				description: 'Delete a collection (optionally also deleting its items).',
				inputSchema: {
					type: 'object',
					properties: {
						ref: { type: 'string', description: 'Collection key or path.' },
						deleteItems: { type: 'boolean', description: 'Also delete items in the collection (default: false).' },
						permanent: { type: 'boolean', description: 'Permanently delete instead of trash (default: false).' },
					},
					required: ['ref'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/collections/delete', { data: args });
				},
			},
			{
				name: 'list_tags',
				access: 'read',
				description: 'List all library tags with usage counts and assigned colors.',
				inputSchema: {
					type: 'object',
					properties: {
						query: { type: 'string', description: 'Substring filter.' },
						colored: { type: 'boolean', description: 'Only return colored tags.' },
					},
				},
				async handler(args) {
					return await callBridge('GET', '/mind/tags/list', {
						query: {
							query: args.query,
							colored: args.colored ? '1' : undefined,
						},
					});
				},
			},
			{
				name: 'manage_tag',
				access: 'write',
				description: 'Create, color, rename, delete, attach, or detach library tags.',
				inputSchema: {
					type: 'object',
					properties: {
						action: { type: 'string', enum: ['create', 'color', 'rename', 'delete', 'attach', 'detach'] },
						name: { type: 'string', description: 'Tag name (or old name for rename).' },
						newName: { type: 'string', description: 'New tag name (for rename).' },
						color: { type: 'string', description: 'Color name, #hex, or "none" (for create/color).' },
						position: { type: 'integer', minimum: 1, maximum: 9, description: 'Optional shortcut slot 1-9.' },
						itemKeys: { type: 'array', items: { type: 'string' }, description: 'Item keys (for create/attach/detach).' },
					},
					required: ['action', 'name'],
				},
				async handler(args) {
					const routeMap = {
						create: '/mind/tags/create',
						color: '/mind/tags/color',
						rename: '/mind/tags/rename',
						delete: '/mind/tags/delete',
						attach: '/mind/tags/attach',
						detach: '/mind/tags/detach',
					};
					const route = routeMap[args.action];
					if (!route) throw new Error(`Unsupported tag action: ${args.action}`);
					const payload = args.action === 'rename'
						? { oldName: args.name, newName: args.newName }
						: {
							name: args.name,
							color: args.color,
							position: args.position,
							items: args.itemKeys,
						};
					return await callBridge('POST', route, { data: payload });
				},
			},
			{
				name: 'list_saved_searches',
				access: 'read',
				description: 'List all Zotero saved searches / smart collections.',
				inputSchema: { type: 'object', properties: {} },
				async handler() {
					return await callBridge('GET', '/mind/searches/list');
				},
			},

			// ================================================================
			// D. Annotations & Notes
			// ================================================================
			{
				name: 'list_annotations',
				access: 'read',
				description: 'List PDF/EPUB annotations and highlights for an item/attachment (defaults to active Reader document).',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Item or attachment key (optional).' },
						color: { type: 'string', description: 'Filter by color name or #hex.' },
						page: { type: 'integer', minimum: 1, description: 'Filter by 1-based page number.' },
						tag: { type: 'string', description: 'Filter by tag.' },
						type: { type: 'string', enum: ['highlight', 'note', 'underline', 'image'] },
					},
				},
				async handler(args) {
					return await callBridge('GET', '/mind/annotations/list', { query: args });
				},
			},
			{
				name: 'add_annotation',
				access: 'write',
				description: 'Add a note or highlight annotation to a PDF/EPUB attachment (defaults to active Reader document).',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Item or attachment key (optional).' },
						page: { type: 'integer', minimum: 1, description: '1-based page number.' },
						type: { type: 'string', enum: ['note', 'highlight'], description: 'Annotation type (default: note).' },
						color: { type: 'string', description: 'Color name or #hex (default: yellow).' },
						text: { type: 'string', description: 'Quoted/highlighted text.' },
						comment: { type: 'string', description: 'Annotation comment.' },
						tags: { type: 'array', items: { type: 'string' } },
					},
				},
				async handler(args) {
					return await callBridge('POST', '/mind/annotations/add', { data: args });
				},
			},
			{
				name: 'update_annotation',
				access: 'write',
				description: 'Update or append comment, text, color, or tags on an existing annotation.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Annotation key.' },
						comment: { type: 'string' },
						appendComment: { type: 'string' },
						text: { type: 'string' },
						color: { type: 'string' },
						addTags: { type: 'array', items: { type: 'string' } },
						removeTags: { type: 'array', items: { type: 'string' } },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/annotations/update', { data: args });
				},
			},
			{
				name: 'delete_annotation',
				access: 'write',
				destructive: true,
				description: 'Move an annotation to trash or permanently delete it.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Annotation key.' },
						permanent: { type: 'boolean' },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/annotations/delete', { data: args });
				},
			},
			{
				name: 'list_notes',
				access: 'read',
				description: 'List child notes for an item (default: active Reader document) or standalone notes.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Parent item key (optional).' },
						standalone: { type: 'boolean', description: 'List standalone notes instead.' },
					},
				},
				async handler(args) {
					return await callBridge('GET', '/mind/notes/list', {
						query: {
							key: args.key,
							standalone: args.standalone ? '1' : undefined,
						},
					});
				},
			},
			{
				name: 'get_note',
				access: 'read',
				description: 'Read a Zotero note content (plain/Markdown text or raw HTML).',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Note key.' },
						html: { type: 'boolean', description: 'Return raw HTML in addition to text.' },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('GET', '/mind/notes/get', {
						query: { key: args.key, html: args.html ? '1' : undefined },
					});
				},
			},
			{
				name: 'create_note',
				access: 'write',
				description: 'Create a child note under an item or a standalone note (Markdown is automatically converted to Zotero HTML).',
				inputSchema: {
					type: 'object',
					properties: {
						parentKey: { type: 'string', description: 'Parent item key (omit with standalone: true for standalone note).' },
						title: { type: 'string', description: 'Note title heading.' },
						text: { type: 'string', description: 'Note body in Markdown/plain text.' },
						html: { type: 'string', description: 'Raw HTML body (used instead of text if provided).' },
						tags: { type: 'array', items: { type: 'string' } },
						collection: { type: 'string', description: 'Collection key or path (for standalone notes).' },
						standalone: { type: 'boolean', description: 'Create as standalone note.' },
					},
				},
				async handler(args) {
					return await callBridge('POST', '/mind/notes/create', {
						data: {
							parentKey: args.parentKey,
							title: args.title,
							text: args.text,
							html: args.html,
							tags: args.tags,
							collection: args.collection,
							standalone: Boolean(args.standalone),
						},
					});
				},
			},
			{
				name: 'update_note',
				access: 'write',
				description: 'Replace or append content to an existing Zotero note.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Note key.' },
						mode: { type: 'string', enum: ['replace', 'append'], description: 'Update mode (default: replace).' },
						title: { type: 'string' },
						text: { type: 'string', description: 'Markdown/plain text content.' },
						html: { type: 'string', description: 'Raw HTML content.' },
						addTags: { type: 'array', items: { type: 'string' } },
						removeTags: { type: 'array', items: { type: 'string' } },
					},
					required: ['key'],
				},
				async handler(args) {
					const route = args.mode === 'append' ? '/mind/notes/append' : '/mind/notes/update';
					return await callBridge('POST', route, { data: args });
				},
			},
			{
				name: 'delete_note',
				access: 'write',
				destructive: true,
				description: 'Move a Zotero note to trash or permanently delete it.',
				inputSchema: {
					type: 'object',
					properties: {
						key: { type: 'string', description: 'Note key.' },
						permanent: { type: 'boolean' },
					},
					required: ['key'],
				},
				async handler(args) {
					return await callBridge('POST', '/mind/notes/delete', { data: args });
				},
			},

			// ================================================================
			// E. Reader Control
			// ================================================================
			{
				name: 'reader_control',
				access: 'write',
				description: 'Inspect or navigate Zotero Reader tabs on the host Mac (list open tabs, get current tab, open a document, jump to annotation, or go to page).',
				inputSchema: {
					type: 'object',
					properties: {
						action: { type: 'string', enum: ['list', 'current', 'open', 'jump', 'page'] },
						key: { type: 'string', description: 'Item/attachment key (for open/page) or annotation key (for jump).' },
						page: { type: 'integer', minimum: 1, description: '1-based page number (for open/page).' },
						annotationKey: { type: 'string', description: 'Annotation key to jump to.' },
					},
					required: ['action'],
				},
				async handler(args) {
					if (args.action === 'list') return await callBridge('GET', '/mind/reader/list');
					if (args.action === 'current') return await callBridge('GET', '/mind/reader/current');
					if (args.action === 'open') {
						return await callBridge('POST', '/mind/reader/open', {
							data: { key: args.key, page: args.page, annotationKey: args.annotationKey },
						});
					}
					if (args.action === 'jump') {
						return await callBridge('POST', '/mind/reader/jump', {
							data: { annotationKey: args.annotationKey || args.key },
						});
					}
					if (args.action === 'page') {
						return await callBridge('POST', '/mind/reader/page', {
							data: { key: args.key, page: args.page },
						});
					}
					throw new Error(`Unsupported reader action: ${args.action}`);
				},
			},
		];
	}

	function buildResources(controller) {
		return [
			{
				uri: 'zotero://wiki/schema',
				name: 'LLM Wiki Schema & Conventions',
				description: 'Operating contract (SCHEMA.md) describing how to ingest Zotero sources, maintain [[wikilinks]], and lint the wiki.',
				mimeType: 'text/markdown',
				async read() {
					const store = requireWikiStore(controller);
					const f = await store.readRawFile('SCHEMA.md');
					return f ? f.content : '';
				},
			},
			{
				uri: 'zotero://wiki/index',
				name: 'LLM Wiki Master Index',
				description: 'Content-oriented catalog (index.md) of all compiled sources, concepts, entities, and syntheses.',
				mimeType: 'text/markdown',
				async read() {
					const store = requireWikiStore(controller);
					const f = await store.readRawFile('index.md');
					return f ? f.content : '';
				},
			},
			{
				uri: 'zotero://wiki/log',
				name: 'LLM Wiki Activity Log',
				description: 'Chronological append-only ledger (log.md) of wiki ingest, query, update, and lint operations.',
				mimeType: 'text/markdown',
				async read() {
					const store = requireWikiStore(controller);
					const f = await store.readRawFile('log.md');
					return f ? f.content : '';
				},
			},
			{
				uri: 'zotero://context',
				name: 'Active Zotero Context',
				description: 'Active Reader tab, open readers, selected collection, and selected items.',
				mimeType: 'application/json',
				async read() {
					return await callBridge('GET', '/mind/context');
				},
			},
			{
				uri: 'zotero://collections',
				name: 'Zotero Collections Tree',
				description: 'Complete list of Zotero collections with hierarchical paths and counts.',
				mimeType: 'application/json',
				async read() {
					return await callBridge('GET', '/mind/collections');
				},
			},
		];
	}

	ns.tools = { buildTools, buildResources };
})(globalThis);
