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

	function requireMindIndex() {
		if (!Zotero.MindIndex) {
			throw new Error('zotero-mind-index plugin is not loaded.');
		}
		return Zotero.MindIndex;
	}

	function buildTools() {
		return [
			// ================================================================
			// A. Knowledge Base Hybrid / Semantic Index (zotero-mind-index)
			// ================================================================
			{
				name: 'kb_search',
				access: 'read',
				description: 'Hybrid BM25 + Qwen Vector semantic search across all indexed PDFs, annotations, notes, EPUBs, and snapshots in Zotero Mind Index.',
				inputSchema: {
					type: 'object',
					properties: {
						query: { type: 'string', description: 'Search query in Chinese or English.' },
						mode: { type: 'string', enum: ['hybrid', 'lexical', 'vector'], description: 'Retrieval mode (default: hybrid).' },
						topK: { type: 'integer', minimum: 1, maximum: 50, description: 'Number of results to return (default: 10).' },
						groupByDoc: { type: 'boolean', description: 'Group matching chunks by document.' },
						collections: { type: 'array', items: { type: 'string' }, description: 'Filter by collection keys or names.' },
						tags: { type: 'array', items: { type: 'string' }, description: 'Filter by tags.' },
						itemKeys: { type: 'array', items: { type: 'string' }, description: 'Restrict search to specific Zotero item keys.' },
						attKeys: { type: 'array', items: { type: 'string' }, description: 'Restrict search to specific attachment keys.' },
						blockTypes: { type: 'array', items: { type: 'string' }, description: 'Filter by block types (paragraph, heading, table, list, code, annotation, note).' },
					},
					required: ['query'],
				},
				async handler(args) {
					const idx = requireMindIndex();
					return await idx.search({
						query: args.query,
						mode: args.mode,
						topK: args.topK,
						groupByDoc: Boolean(args.groupByDoc),
						filters: {
							collections: args.collections,
							tags: args.tags,
							itemKeys: args.itemKeys,
							attKeys: args.attKeys,
							blockTypes: args.blockTypes,
						},
					});
				},
			},
			{
				name: 'kb_status',
				access: 'read',
				description: 'Get Zotero Mind Index knowledge-base status: indexed documents, chunks, vector memory, embedding config, and indexing queue snapshot.',
				inputSchema: { type: 'object', properties: {} },
				async handler() {
					const idx = requireMindIndex();
					return await idx.getStatus();
				},
			},
			{
				name: 'kb_list_docs',
				access: 'read',
				description: 'List documents indexed in Zotero Mind Index.',
				inputSchema: {
					type: 'object',
					properties: {
						status: { type: 'string', description: 'Optional status filter (e.g. embedded, parsed, failed).' },
						sourceKind: { type: 'string', enum: ['attachment', 'annotations', 'note'], description: 'Filter by source kind.' },
						limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max entries (default: 100).' },
						offset: { type: 'integer', minimum: 0, description: 'Pagination offset (default: 0).' },
					},
				},
				async handler(args) {
					const idx = requireMindIndex();
					return idx.listIndexedDocs({
						status: args.status || null,
						sourceKind: args.sourceKind || null,
						limit: args.limit || 100,
						offset: args.offset || 0,
					});
				},
			},
			{
				name: 'kb_get_doc_outline',
				access: 'read',
				description: 'Get the structured section heading tree / outline of an indexed document.',
				inputSchema: {
					type: 'object',
					properties: {
						docKey: { type: 'string', description: 'Indexed document key (attachment key, ann:<attKey>, or note:<noteKey>).' },
					},
					required: ['docKey'],
				},
				async handler(args) {
					const idx = requireMindIndex();
					const res = await idx.getDocumentOutline(args.docKey);
					if (!res) throw new Error(`Document not found in index: ${args.docKey}`);
					return res;
				},
			},
			{
				name: 'kb_get_doc_chunks',
				access: 'read',
				description: 'Read structured chunks (paragraphs, tables, headings, code, annotations) from an indexed document, with optional sliding window context.',
				inputSchema: {
					type: 'object',
					properties: {
						docKey: { type: 'string', description: 'Indexed document key (attachment key, ann:<attKey>, or note:<noteKey>).' },
						chunkIndex: { type: 'integer', minimum: 0, description: 'Target chunk index to center around.' },
						window: { type: 'integer', minimum: 0, maximum: 20, description: 'Context chunks before/after chunkIndex.' },
						page: { type: 'integer', minimum: 1, description: 'Filter by 1-based page number.' },
						type: { type: 'string', description: 'Filter by chunk type.' },
						offset: { type: 'integer', minimum: 0, description: 'Pagination offset.' },
						limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max chunks (default: 50).' },
					},
					required: ['docKey'],
				},
				async handler(args) {
					const idx = requireMindIndex();
					const res = await idx.getDocumentChunks(args.docKey, {
						chunkIndex: args.chunkIndex !== undefined ? Number(args.chunkIndex) : null,
						window: args.window !== undefined ? Number(args.window) : 0,
						page: args.page !== undefined ? Number(args.page) : null,
						type: args.type || null,
						offset: args.offset !== undefined ? Number(args.offset) : 0,
						limit: args.limit !== undefined ? Number(args.limit) : 50,
					});
					if (!res) throw new Error(`Document not found in index: ${args.docKey}`);
					return res;
				},
			},
			{
				name: 'kb_reindex',
				access: 'write',
				heavy: true,
				description: 'Trigger incremental scan or reindexing/embedding in Zotero Mind Index.',
				inputSchema: {
					type: 'object',
					properties: {
						scope: { type: 'string', enum: ['missing', 'embed-missing', 'all', 'doc'], description: 'Reindex scope (default: missing).' },
						docKey: { type: 'string', description: 'Specific document key when scope is "doc".' },
						force: { type: 'boolean', description: 'Force re-parse / re-embed even if hash matches.' },
					},
				},
				async handler(args) {
					const idx = requireMindIndex();
					return await idx.triggerReindex(args || {});
				},
			},
			{
				name: 'kb_locate',
				access: 'write',
				description: 'Open and jump the Zotero Reader on the host Mac directly to an indexed chunk or page.',
				inputSchema: {
					type: 'object',
					properties: {
						docKey: { type: 'string', description: 'Indexed document key or attachment key.' },
						chunkIndex: { type: 'integer', minimum: 0, description: 'Chunk index to locate.' },
						page: { type: 'integer', minimum: 1, description: 'Optional 1-based page number.' },
					},
					required: ['docKey'],
				},
				async handler(args) {
					const idx = requireMindIndex();
					return await idx.locateInReader(args);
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

	function buildResources() {
		return [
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
			{
				uri: 'zotero://index/status',
				name: 'Knowledge Base Index Status',
				description: 'Current Zotero Mind Index stats, indexed documents, and queue status.',
				mimeType: 'application/json',
				async read() {
					const idx = requireMindIndex();
					return await idx.getStatus();
				},
			},
		];
	}

	ns.tools = { buildTools, buildResources };
})(globalThis);
