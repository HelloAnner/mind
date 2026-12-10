#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PORT = parseInt(process.env.ZMIND_PORT || '23119', 10);
const TOKEN_PATH = process.env.ZMIND_TOKEN_FILE || path.join(os.homedir(), '.config', 'zmind', 'token');

function printHelp() {
	console.log(`zmind — Local Zotero CLI for AI & keyboard-first workflows

Usage:
  zmind [--json] <command> [subcommand] [args...] [options]

Global Options:
  --json                 Output raw JSON (recommended for AI / scripting)
  --port <num>           Zotero local HTTP port (default: 23119 or $ZMIND_PORT)
  -h, --help             Show help

Commands:
  ping                   Check Zotero & zotero-mind-bridge health
  context                Show active Reader tab, open readers, selected collection & items
  collections            List all collections with hierarchy paths

  reader list            List all open Reader tabs
  reader current         Show active Reader tab, current page, selection & annotations count
  reader open <key>      Open item/attachment in Reader [--page N] [--ann <annKey>]
  reader jump <annKey>   Jump Reader directly to an annotation/highlight
  reader page <N>        Navigate active (or --key <itemKey>) Reader tab to page N

  search [query]         Search items [--collection <key|path>] [--tag <t>] [--type <type>]
                                      [--fulltext] [--include-attachments] [--limit 30]
  item get [key]         Show item details, attachments, file paths & notes (default: active reader)
  item text [key]        Read cached fulltext of PDF/EPUB [--max-chars 60000] [--reindex]
  item tag <key>         Manage tags [--add t1,t2] [--remove t3]
  item move <key>        Manage collections [--add <key|path>] [--remove <key|path>]
  item import <file>     Import local PDF/EPUB [--collection <key|path>] [--title "..."]
                                               [--tags a,b] [--parent <itemKey>]

  ann list [key]         List annotations/highlights (default: active reader)
                         [--color yellow|red|green|blue|purple|magenta|orange|gray|#hex]
                         [--page <N>] [--tag <t>] [--type highlight|note|underline|image]
  ann get <annKey>       Show full annotation details
  ann add [key]          Add annotation/note [--page N] [--type note|highlight] [--color yellow]
                                             [--text "..."] [--comment "..."] [--tags a,b]
  ann update <annKey>    Update annotation [--comment "..."] [--append-comment "..."]
                                           [--text "..."] [--color <c>] [--add-tag a,b] [--remove-tag c]
  ann delete <annKey>    Move annotation to trash [--permanent]

  note list [key]        List child notes (default: active reader; or --standalone)
  note get <noteKey>     Read note content [--html]
  note create [parent]   Create note [--title "..."] [--text "..." | --file path.md | --stdin]
                                     [--tags a,b] [--collection <key|path>] [--standalone] [--html]
  note update <noteKey>  Replace note [--title "..."] [--text "..." | --file path.md | --stdin]
                                      [--add-tag a,b] [--remove-tag c] [--html]
  note append <noteKey>  Append content [--text "..." | --file path.md | --stdin] [--html]
  note delete <noteKey>  Move note to trash [--permanent]
`);
}

function parseArgs(argv) {
	const positionals = [];
	const flags = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') {
			positionals.push(...argv.slice(i + 1));
			break;
		}
		if (arg.startsWith('--')) {
			const eqIdx = arg.indexOf('=');
			if (eqIdx !== -1) {
				const k = arg.slice(2, eqIdx);
				const v = arg.slice(eqIdx + 1);
				flags[k] = v;
			}
			else {
				const k = arg.slice(2);
				const next = argv[i + 1];
				const booleanFlags = new Set([
					'json', 'help', 'fulltext', 'include-attachments', 'reindex',
					'permanent', 'standalone', 'html', 'stdin', 'tree',
				]);
				if (booleanFlags.has(k) || next === undefined || next.startsWith('-')) {
					flags[k] = true;
				}
				else {
					flags[k] = next;
					i++;
				}
			}
		}
		else if (arg === '-h') {
			flags.help = true;
		}
		else {
			positionals.push(arg);
		}
	}
	return { positionals, flags };
}

function splitCsv(val) {
	if (!val || val === true) return [];
	return String(val).split(',').map(s => s.trim()).filter(Boolean);
}

function readToken() {
	if (process.env.ZMIND_TOKEN) {
		return process.env.ZMIND_TOKEN.trim();
	}
	try {
		return fs.readFileSync(TOKEN_PATH, 'utf8').trim();
	}
	catch (_) {
		return null;
	}
}

function readTextInput(flags) {
	if (flags.file && flags.file !== true) {
		return fs.readFileSync(path.resolve(flags.file), 'utf8');
	}
	if (flags.stdin) {
		return fs.readFileSync(0, 'utf8');
	}
	if (flags.text !== undefined && flags.text !== true) {
		return String(flags.text);
	}
	return '';
}

async function apiRequest(method, routePath, { query = null, body = null, port = DEFAULT_PORT, auth = true } = {}) {
	const url = new URL(`http://127.0.0.1:${port}${routePath}`);
	if (query) {
		for (const [k, v] of Object.entries(query)) {
			if (v !== undefined && v !== null && v !== '') {
				url.searchParams.set(k, String(v));
			}
		}
	}

	const headers = {
		'User-Agent': 'zmind-cli/1.0',
	};
	if (auth) {
		const token = readToken();
		if (!token) {
			throw new Error(`Token not found at ${TOKEN_PATH}. Make sure Zotero is running with the zotero-mind-bridge plugin enabled.`);
		}
		headers['X-Zmind-Token'] = token;
	}

	let payload;
	if (body !== null && body !== undefined) {
		headers['Content-Type'] = 'application/json';
		payload = JSON.stringify(body);
	}

	let res;
	try {
		res = await fetch(url, {
			method,
			headers,
			body: payload,
		});
	}
	catch (err) {
		throw new Error(`Cannot connect to Zotero at http://127.0.0.1:${port} (${err.cause?.code || err.message}). Is Zotero running?`);
	}

	const raw = await res.text();
	let data;
	try {
		data = JSON.parse(raw);
	}
	catch (_) {
		throw new Error(`Unexpected response (${res.status}) from ${routePath}: ${raw.slice(0, 200)}`);
	}

	if (!res.ok || data.ok === false) {
		throw new Error(data.error || `HTTP ${res.status} error from ${routePath}`);
	}
	return data;
}

function outputResult(data, asJson, formatter) {
	if (asJson) {
		console.log(JSON.stringify(data, null, 2));
		return;
	}
	if (formatter) {
		formatter(data);
	}
	else {
		console.log(JSON.stringify(data, null, 2));
	}
}

function truncate(str, max = 90) {
	if (!str) return '';
	const single = String(str).replace(/\s+/g, ' ').trim();
	return single.length > max ? single.slice(0, max - 1) + '…' : single;
}

async function main() {
	const { positionals, flags } = parseArgs(process.argv.slice(2));
	const asJson = Boolean(flags.json);
	const port = flags.port ? parseInt(flags.port, 10) : DEFAULT_PORT;

	if (flags.help || positionals.length === 0) {
		printHelp();
		process.exit(0);
	}

	const [cmd, sub, ...rest] = positionals;

	if (cmd === 'ping') {
		const data = await apiRequest('GET', '/mind/ping', { port, auth: false });
		outputResult(data, asJson, (d) => {
			console.log(`OK | Zotero ${d.zoteroVersion} | MindBridge v${d.bridgeVersion} | libraryID=${d.libraryID}`);
		});
		return;
	}

	if (cmd === 'context') {
		const data = await apiRequest('GET', '/mind/context', { port });
		outputResult(data, asJson, (d) => {
			if (d.activeReader) {
				const r = d.activeReader;
				console.log(`Active Reader: [${r.itemKey}] ${r.title}`);
				console.log(`  Page: ${r.currentPage || '?'}/${r.pagesCount || '?'} | Annotations: ${r.annotationCount} | Parent: ${r.parentItemKey || '-'}`);
				if (r.filePath) console.log(`  File: ${r.filePath}`);
				if (r.selectionText) console.log(`  Selection: ${truncate(r.selectionText, 120)}`);
			}
			else {
				console.log('Active Reader: (none)');
			}
			if (d.openReaders.length) {
				console.log(`Open Readers (${d.openReaders.length}):`);
				for (const r of d.openReaders) {
					const mark = r.active ? '*' : ' ';
					console.log(`  ${mark} [${r.itemKey}] p.${r.currentPage || '?'} ${truncate(r.title, 70)}`);
				}
			}
			if (d.selectedCollection) {
				console.log(`Selected Collection: [${d.selectedCollection.key}] ${d.selectedCollection.path}`);
			}
			if (d.selectedItems.length) {
				console.log(`Selected Items (${d.selectedItems.length}):`);
				for (const item of d.selectedItems) {
					console.log(`  - [${item.key}] (${item.itemType}) ${truncate(item.title, 75)}`);
				}
			}
		});
		return;
	}

	if (cmd === 'collections') {
		const data = await apiRequest('GET', '/mind/collections', { port });
		outputResult(data, asJson, (d) => {
			for (const c of d.collections) {
				console.log(`[${c.key}] ${c.path} (${c.itemCount})`);
			}
		});
		return;
	}

	if (cmd === 'reader') {
		if (!sub || sub === 'current') {
			const data = await apiRequest('GET', '/mind/reader/current', { port });
			outputResult(data, asJson, (d) => {
				if (!d.reader) {
					console.log('No open Reader tab.');
					return;
				}
				const r = d.reader;
				console.log(`[${r.itemKey}] ${r.title}`);
				console.log(`  Type: ${r.type} | Page: ${r.currentPage || '?'}/${r.pagesCount || '?'} | Parent: ${r.parentItemKey || '-'}`);
				console.log(`  Annotations: ${r.annotationCount} | Selected: ${r.selectedAnnotationIDs.join(', ') || '-'}`);
				if (r.filePath) console.log(`  File: ${r.filePath}`);
				if (r.selectionText) console.log(`  Selection: ${r.selectionText}`);
			});
			return;
		}
		if (sub === 'list') {
			const data = await apiRequest('GET', '/mind/reader/list', { port });
			outputResult(data, asJson, (d) => {
				if (!d.readers.length) {
					console.log('No open Reader tabs.');
					return;
				}
				for (const r of d.readers) {
					console.log(`${r.active ? '*' : ' '} [${r.itemKey}] p.${r.currentPage || '?'}/${r.pagesCount || '?'} (${r.annotationCount} anns) ${truncate(r.title, 70)}`);
				}
			});
			return;
		}
		if (sub === 'open') {
			const key = rest[0] || flags.key || null;
			const data = await apiRequest('POST', '/mind/reader/open', {
				port,
				body: {
					key,
					page: flags.page,
					annotationKey: flags.ann || flags.annotation,
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Opened [${d.opened.attachmentKey}] ${d.opened.title || ''}${d.opened.location ? ` @ ${JSON.stringify(d.opened.location)}` : ''}`);
			});
			return;
		}
		if (sub === 'jump') {
			const annotationKey = rest[0] || flags.ann;
			if (!annotationKey) throw new Error('Usage: zmind reader jump <annotationKey>');
			const data = await apiRequest('POST', '/mind/reader/jump', {
				port,
				body: { annotationKey },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Jumped to annotation [${d.jumped.annotationKey}] (p.${d.jumped.pageLabel || '?'}) in [${d.jumped.attachmentKey}]`);
			});
			return;
		}
		if (sub === 'page') {
			const page = rest[0] || flags.page;
			if (!page) throw new Error('Usage: zmind reader page <pageNumber> [--key <itemKey>]');
			const data = await apiRequest('POST', '/mind/reader/page', {
				port,
				body: { page: parseInt(page, 10), key: flags.key || null },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Navigated [${d.attachmentKey}] to page ${d.page}`);
			});
			return;
		}
		throw new Error(`Unknown reader subcommand: ${sub}`);
	}

	if (cmd === 'search') {
		const query = [sub, ...rest].filter(Boolean).join(' ');
		const data = await apiRequest('POST', '/mind/items/search', {
			port,
			body: {
				query,
				collection: flags.collection || null,
				tag: flags.tag || null,
				itemType: flags.type || null,
				fulltext: Boolean(flags.fulltext),
				includeAttachments: Boolean(flags['include-attachments']),
				limit: flags.limit ? parseInt(flags.limit, 10) : 30,
			},
		});
		outputResult(data, asJson, (d) => {
			console.log(`Found ${d.total} item(s) (showing ${d.count}):`);
			for (const item of d.items) {
				const meta = [
					item.itemType,
					item.date ? item.date.slice(0, 4) : '',
					item.annotationCount ? `${item.annotationCount} anns` : '',
					item.noteCount ? `${item.noteCount} notes` : '',
				].filter(Boolean).join(' · ');
				console.log(`[${item.key}] ${truncate(item.title, 80)}${meta ? `  (${meta})` : ''}`);
				if (item.collections.length) {
					console.log(`    Collections: ${item.collections.join(', ')}`);
				}
				if (item.filePath) {
					console.log(`    File: ${item.filePath}`);
				}
			}
		});
		return;
	}

	if (cmd === 'item') {
		if (sub === 'get') {
			const key = rest[0] || '';
			const data = await apiRequest('GET', '/mind/items/get', { port, query: { key } });
			outputResult(data, asJson, (d) => {
				const it = d.item;
				console.log(`[${it.key}] (${it.itemType}) ${it.title}`);
				if (it.creators.length) console.log(`  Creators: ${it.creators.join(', ')}`);
				if (it.date) console.log(`  Date: ${it.date}`);
				if (it.collections.length) console.log(`  Collections: ${it.collections.join(', ')}`);
				if (it.tags.length) console.log(`  Tags: ${it.tags.join(', ')}`);
				if (it.filePath) console.log(`  File: ${it.filePath}`);
				if (it.attachments?.length) {
					console.log(`  Attachments (${it.attachments.length}):`);
					for (const a of it.attachments) {
						console.log(`    - [${a.key}] ${a.contentType} (${a.annotationCount} anns) ${a.filePath || a.title}`);
					}
				}
				if (it.notes?.length) {
					console.log(`  Notes (${it.notes.length}):`);
					for (const n of it.notes) {
						console.log(`    - [${n.key}] ${truncate(n.title, 70)}`);
					}
				}
			});
			return;
		}
		if (sub === 'text') {
			const key = rest[0] || '';
			const data = await apiRequest('GET', '/mind/items/text', {
				port,
				query: {
					key,
					maxChars: flags['max-chars'] || 60000,
					reindex: flags.reindex ? 'true' : 'false',
				},
			});
			outputResult(data, asJson, (d) => {
				if (!d.indexed) {
					console.log(`Fulltext not indexed for [${d.attachmentKey}] (${d.filePath || 'no file'}).`);
					return;
				}
				console.log(`=== [${d.attachmentKey}] ${d.title} (${d.totalChars} chars${d.truncated ? ', truncated' : ''}) ===\n`);
				console.log(d.text);
			});
			return;
		}
		if (sub === 'tag') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind item tag <itemKey> [--add a,b] [--remove c]');
			const data = await apiRequest('POST', '/mind/items/tag', {
				port,
				body: {
					key,
					add: splitCsv(flags.add),
					remove: splitCsv(flags.remove),
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`[${d.key}] Tags: ${d.tags.join(', ') || '(none)'}`);
			});
			return;
		}
		if (sub === 'move') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind item move <itemKey> [--add <col>] [--remove <col>]');
			const data = await apiRequest('POST', '/mind/items/move', {
				port,
				body: {
					key,
					addCollections: splitCsv(flags.add),
					removeCollections: splitCsv(flags.remove),
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`[${d.key}] Collections: ${d.collections.join(', ') || '(none)'}`);
			});
			return;
		}
		if (sub === 'import') {
			const fileArg = rest[0];
			if (!fileArg) throw new Error('Usage: zmind item import <filePath> [--collection <key|path>] [--title "..."] [--tags a,b]');
			const filePath = path.resolve(fileArg);
			const data = await apiRequest('POST', '/mind/items/import', {
				port,
				body: {
					filePath,
					collection: flags.collection || null,
					title: flags.title || null,
					tags: splitCsv(flags.tags),
					parentKey: flags.parent || null,
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Imported [${d.item.key}] ${d.item.title} -> ${d.item.collections.join(', ') || 'My Library'}`);
			});
			return;
		}
		throw new Error(`Unknown item subcommand: ${sub}`);
	}

	if (cmd === 'ann' || cmd === 'annotations') {
		if (!sub || sub === 'list') {
			const key = rest[0] || '';
			const data = await apiRequest('GET', '/mind/annotations/list', {
				port,
				query: {
					key,
					color: flags.color || '',
					page: flags.page || '',
					tag: flags.tag || '',
					type: flags.type || '',
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Annotations (${d.count}) for [${d.attachmentKeys.join(', ')}]:`);
				for (const a of d.annotations) {
					const header = `[${a.key}] p.${a.pageLabel || '?'} (${a.type}/${a.colorName || a.color})${a.tags.length ? ` [${a.tags.join(', ')}]` : ''}`;
					console.log(header);
					if (a.text) console.log(`  Text:    ${truncate(a.text, 140)}`);
					if (a.comment) console.log(`  Comment: ${truncate(a.comment, 140)}`);
				}
			});
			return;
		}
		if (sub === 'get') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind ann get <annKey>');
			const data = await apiRequest('GET', '/mind/annotations/get', { port, query: { key } });
			outputResult(data, asJson, (d) => {
				const a = d.annotation;
				console.log(`[${a.key}] p.${a.pageLabel || '?'} (${a.type}/${a.colorName || a.color}) parent=${a.parentKey}`);
				if (a.tags.length) console.log(`Tags: ${a.tags.join(', ')}`);
				if (a.text) console.log(`\nText:\n${a.text}`);
				if (a.comment) console.log(`\nComment:\n${a.comment}`);
			});
			return;
		}
		if (sub === 'add') {
			const key = rest[0] || null;
			const comment = flags.comment && flags.comment !== true
				? String(flags.comment)
				: (flags.file || flags.stdin ? readTextInput(flags) : '');
			const data = await apiRequest('POST', '/mind/annotations/add', {
				port,
				body: {
					key,
					type: flags.type || 'note',
					page: flags.page ? parseInt(flags.page, 10) : 1,
					pageLabel: flags['page-label'] || null,
					color: flags.color || 'yellow',
					text: flags.text && flags.text !== true ? String(flags.text) : '',
					comment,
					tags: splitCsv(flags.tags),
				},
			});
			outputResult(data, asJson, (d) => {
				const a = d.annotation;
				console.log(`Created annotation [${a.key}] on [${a.parentKey}] p.${a.pageLabel} (${a.type}/${a.colorName})`);
			});
			return;
		}
		if (sub === 'update') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind ann update <annKey> [--comment "..."] [--append-comment "..."] [--color ...]');
			const body = {
				key,
				addTags: splitCsv(flags['add-tag']),
				removeTags: splitCsv(flags['remove-tag']),
			};
			if (flags.comment !== undefined && flags.comment !== true) body.comment = String(flags.comment);
			if (flags['append-comment'] !== undefined && flags['append-comment'] !== true) body.appendComment = String(flags['append-comment']);
			if (flags.text !== undefined && flags.text !== true) body.text = String(flags.text);
			if (flags.color !== undefined && flags.color !== true) body.color = String(flags.color);
			if (flags['page-label'] !== undefined && flags['page-label'] !== true) body.pageLabel = String(flags['page-label']);

			const data = await apiRequest('POST', '/mind/annotations/update', { port, body });
			outputResult(data, asJson, (d) => {
				const a = d.annotation;
				console.log(`Updated annotation [${a.key}] (${a.colorName}) tags=[${a.tags.join(', ')}]`);
				if (a.comment) console.log(`  Comment: ${truncate(a.comment, 140)}`);
			});
			return;
		}
		if (sub === 'delete') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind ann delete <annKey> [--permanent]');
			const data = await apiRequest('POST', '/mind/annotations/delete', {
				port,
				body: { key, permanent: Boolean(flags.permanent) },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Deleted annotation [${d.deletedKey}] (${d.permanent ? 'permanent' : 'moved to trash'})`);
			});
			return;
		}
		throw new Error(`Unknown ann subcommand: ${sub}`);
	}

	if (cmd === 'note' || cmd === 'notes') {
		if (!sub || sub === 'list') {
			const key = rest[0] || '';
			const data = await apiRequest('GET', '/mind/notes/list', {
				port,
				query: {
					key,
					standalone: flags.standalone ? 'true' : 'false',
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Notes (${d.count}):`);
				for (const n of d.notes) {
					console.log(`[${n.key}] ${truncate(n.title, 75)}${n.parentKey ? ` (parent: ${n.parentKey})` : ' (standalone)'}`);
					if (n.snippet) console.log(`  ${truncate(n.snippet, 120)}`);
				}
			});
			return;
		}
		if (sub === 'get') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind note get <noteKey> [--html]');
			const data = await apiRequest('GET', '/mind/notes/get', { port, query: { key } });
			outputResult(data, asJson, (d) => {
				console.log(flags.html ? d.note.html : d.note.text);
			});
			return;
		}
		if (sub === 'create') {
			const parentKey = rest[0] || null;
			const content = readTextInput(flags);
			const data = await apiRequest('POST', '/mind/notes/create', {
				port,
				body: {
					parentKey,
					title: flags.title && flags.title !== true ? String(flags.title) : '',
					content,
					isHtml: Boolean(flags.html),
					tags: splitCsv(flags.tags),
					collection: flags.collection || null,
					standalone: Boolean(flags.standalone),
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Created note [${d.note.key}] "${d.note.title}"${d.note.parentKey ? ` under [${d.note.parentKey}]` : ''}`);
			});
			return;
		}
		if (sub === 'update') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind note update <noteKey> [--text "..." | --file path.md | --stdin]');
			const content = readTextInput(flags);
			const data = await apiRequest('POST', '/mind/notes/update', {
				port,
				body: {
					key,
					title: flags.title && flags.title !== true ? String(flags.title) : '',
					content,
					isHtml: Boolean(flags.html),
					addTags: splitCsv(flags['add-tag']),
					removeTags: splitCsv(flags['remove-tag']),
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Updated note [${d.note.key}] "${d.note.title}"`);
			});
			return;
		}
		if (sub === 'append') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind note append <noteKey> [--text "..." | --file path.md | --stdin]');
			const content = readTextInput(flags);
			const data = await apiRequest('POST', '/mind/notes/append', {
				port,
				body: {
					key,
					content,
					isHtml: Boolean(flags.html),
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Appended to note [${d.note.key}] "${d.note.title}"`);
			});
			return;
		}
		if (sub === 'delete') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind note delete <noteKey> [--permanent]');
			const data = await apiRequest('POST', '/mind/notes/delete', {
				port,
				body: { key, permanent: Boolean(flags.permanent) },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Deleted note [${d.deletedKey}] (${d.permanent ? 'permanent' : 'moved to trash'})`);
			});
			return;
		}
		throw new Error(`Unknown note subcommand: ${sub}`);
	}

	throw new Error(`Unknown command: ${cmd}. Run "zmind --help" for usage.`);
}

main().catch((err) => {
	const asJson = process.argv.includes('--json');
	if (asJson) {
		console.error(JSON.stringify({ ok: false, error: err.message }));
	}
	else {
		console.error(`Error: ${err.message}`);
	}
	process.exit(1);
});
