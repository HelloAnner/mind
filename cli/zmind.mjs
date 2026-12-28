#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	archivePdfSource,
	findSourceByAnyKey,
	findSourceRecord,
	forkSourceToWorkDir,
	listSourceRecords,
	removeSourceRecord,
} from './mind-sources.mjs';
import {
	addGraphRelationLocal,
	deleteGraphRelationLocal,
	getGraphPath,
	loadGraphFile,
	updateGraphRelationLocal,
} from './mind-graph.mjs';
import {
	addPlanDepsLocal,
	applyPlanBatchLocal,
	archivePlansLocal,
	attachPlanDocsLocal,
	auditHumanGateSchedulesLocal,
	autoLayoutLocal,
	buildPresetSchedule,
	createPlanLocal,
	deletePlanLocal,
	detachPlanDocLocal,
	getExecutionPlanLocal,
	getPlanLocal,
	getReadingQueueLocal,
	listArchiveLocal,
	listPlansLocal,
	movePlanLocal,
	removePlanDepsLocal,
	restoreArchiveLocal,
	togglePlanDoneLocal,
	updatePlanLocal,
	updatePlanSettingsLocal,
} from './mind-plan.mjs';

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

  collections [--tree]   List all collections/folders (alias: collection list, col, folder)
  collection get <ref>   Show collection details, subcollections & items
  collection create <name|path>
                         Create folder/collection [--parent <key|path>] [-p|--parents]
                                                  [--if-not-exists] [--allow-duplicate]
  collection rename <ref> <newName>
                         Rename collection/folder
  collection move <ref>  Move collection [--parent <key|path> | --root]
  collection delete <ref>
                         Delete collection [--delete-items] [--permanent]

  tags [--query q]       List all tags with counts & colors (alias: tag list) [--colored] [--include-orphans]
  tag create <name>      Create tag [--color <c|#hex>] [--position <1-9>] [--items k1,k2]
  tag color <name> <c|none>
                         Set or clear tag color & shortcut slot [--position <1-9>]
  tag rename <old> <new> Rename tag across entire library
  tag delete <name>      Delete tag from library & clear color
  tag attach <name> <k1,k2>
                         Attach tag to one or more items
  tag detach <name> <k1,k2>
                         Detach tag from one or more items

  smart list             List saved searches / smart collections (alias: saved-search)
  smart create <name>    Create saved search [--tag <t>] [--collection <ref>] [--title <q>]
                                             [--type <type>] [--cond field:op:value] [--any]
  smart delete <ref>     Delete saved search [--permanent]

  reader list            List all open Reader tabs
  reader current         Show active Reader tab, current page, selection & annotations count
  reader open <key>      Open item/attachment in Reader [--page N] [--ann <annKey>]
  reader jump <annKey>   Jump Reader directly to an annotation/highlight
  reader page <N>        Navigate active (or --key <itemKey>) Reader tab to page N

  search [query]         Search items [--collection <key|path>] [--tag <t>] [--type <type>]
                                      [--fulltext] [--include-attachments] [--limit 30]
  item types             List valid Zotero item types
  item get [key]         Show item details, attachments, file paths & notes (default: active reader)
  item text [key]        Read cached fulltext of PDF/EPUB [--max-chars 60000] [--reindex]
  item create            Create item --title "..." [--type document] [--creators "A; B"]
                                     [--url "..."] [--date "..."] [--abstract "..."]
                                     [--collection <ref>] [--tags a,b] [--field k=v]
  item update <key>      Update item [--title "..."] [--creators "..."] [--url "..."] [--date "..."]
                                     [--abstract "..."] [--field k=v] [--add-tag a,b] [--remove-tag c]
  item delete <key>      Move item to trash [--permanent]
  item tag <key>         Manage tags [--add t1,t2] [--remove t3]
  item move <key>        Manage collections [--add <key|path>] [--remove <key|path>]
  item import <file>     Import local PDF/EPUB [--collection <key|path>] [--title "..."]
                                               [--tags a,b] [--parent <itemKey>]
                                               [--source-dir <dir>] [--tex <file.tex>]
                                               [--based-on <oldKey>] [--note "..."]

  source list            List PDFs with archived native LaTeX/SVG sources [--query q] [--series id]
  source get [key]       Inspect native LaTeX/SVG source & version lineage (default: active reader)
  source fork [key]      Copy native .tex + figures/*.svg into an editable work dir for v2/v3 revision
                         [--out <workDir>] (default: active reader)
  source attach [key]    Archive & bind native LaTeX/SVG sources to an existing Zotero item
                         (--source-dir <dir> | --tex <file.tex>) [--based-on <oldKey>] [--note "..."]
  source remove <key>    Remove source index entry [--delete-files]

  herdr envs             Check Herdr CLI health & saved machines (local / 1002 / 1003; alias: orca)
  herdr projects         List workspaces, worktrees & agents [--env 1002] [--refresh]
  herdr models           List cached or live models & reasoning efforts [--env 1002] [--agent id] [--refresh]
  herdr bind <scope> <ref>
                         Bind collection|plan|doc|preset|defaults [--env 1002] [--repo name|id]
                         [--worktree-path p] [--agent id] [--model id] [--effort lvl] [--surface chat]
  herdr unbind <scope> <ref>
                         Remove Herdr binding from collection|plan|doc
  herdr bindings         List all configured Herdr bindings across collections, docs, presets & Plan nodes
                         [--scope collection|plan|doc|preset|defaults]
  herdr resolve <ref>    Show resolved target, tier (L1-L4) & effective agent/model/effort [--preset p]
  herdr trigger <ref>    Launch Herdr agent tab [--preset pdf-revise|pdf-to-code|plan-execute|action-brief-pdf|pdf-discuss|pdf-export-feishu]
                         [--env e] [--repo r] [--agent a] [--model m] [--effort lvl] [--title "..."]
                         [--note "..."] [--plan id] [--focus] [--force] [--auto-close-gate]
  herdr motion-reject <planId>
                         Reject a video [vN 成片确认] gate node, auto-derive v(N+1) edit + gate nodes & rewire downstream
                         [--doc <key>] [--note "..."] [--dry-run] [--no-dispatch]
  herdr status [runId]   List active or inspect specific Herdr run [--all] [--limit 20]
  herdr send <runId> <msg>
                         Send follow-up prompt to a Herdr agent pane [--now]
  herdr read <runId>     Read latest output from a Herdr agent pane [--limit 10]
  herdr sync             Force immediate status poll [--env 1002] [--runId id]
  herdr relay [status|on|off|history|run <planId>]
                         Inspect/toggle Auto-Relay or manually trigger/dry-run relay [--dry-run] [--limit N]
  herdr wave [parentRef] Preview or launch ready parallel Wave tasks [--dry-run] [--note "..."]
  herdr sessions         List 7-day sticky Herdr agent pane sessions
  herdr gc               Preview or run safe Worktree & Tab lifecycle GC [--dry-run | --run]
                         [--worktrees-only] [--tabs-only] [--include-untracked]
  herdr memory [docKey]  Inspect cross-tab PDF revision carryover memory (all docs or one key)
  herdr prompt list|get|set [preset]
                         Inspect or update ~/Zotero/mind-herdr/prompts/*.md [--file path | --content "..."]
  herdr waiting [add <ref>]
                         List today/overdue "等待处理" queue, or push a revised doc/plan back to top [--bucket review|annotate|reading] [--note "..."]
  herdr config [get|set] Print or update ~/Zotero/mind-herdr/config.json [--auto-relay on|off] [--max-relay N]
                         [--notify-gate on|off] [--click-mode popover|instant] [--focus-on-launch on|off]
                         [--auto-close-hours N] [--stickiness-days N] [--pdf-protect-hours 24]
                         [--orphan-reclaim-hours 72] [--worktree-auto-prune on|off]

  ann list [key]         List annotations/highlights (default: active reader)
                         [--color yellow|red|green|blue|purple|magenta|orange|gray|#hex]
                         [--page <N>] [--tag <t>] [--type highlight|note|underline|image]
  ann get <annKey>       Show full annotation details
  ann add <itemKey>      Add annotation (explicit key required; pass --active for active reader note)
                         [--page N] [--page-index N] [--page-label L] [--type note|highlight|underline|image]
                         [--color yellow|#hex] [--text "..."] [--comment "..."] [--position-json '<json>'] [--tags a,b]
  ann batch-add <itemKey> (--file <annotations.json> | --stdin)
                         Batch-create annotations with exact PDF position.rects on an explicit target item
  ann update <annKey>    Update annotation [--comment "..."] [--append-comment "..."]
                                           [--text "..."] [--color <c>] [--add-tag a,b] [--remove-tag c]
  ann delete <annKey...> Delete one or more annotations [--permanent]

  note list [key]        List child notes (default: active reader; or --standalone)
  note get <noteKey>     Read note content [--html]
  note create [parent]   Create note [--title "..."] [--text "..." | --file path.md | --stdin]
                                     [--tags a,b] [--collection <key|path>] [--standalone] [--html]
  note update <noteKey>  Replace note [--title "..."] [--text "..." | --file path.md | --stdin]
                                      [--add-tag a,b] [--remove-tag c] [--html]
  note append <noteKey>  Append content [--text "..." | --file path.md | --stdin] [--html]
  note delete <noteKey>  Move note to trash [--permanent]

  graph list             List note/document relations [--key K] [--type T] [--origin O]
  graph get <key>        Show incoming/outgoing relations & context for a note/document [--depth 1|2]
  graph add <src> <dst>  Create relation [--type references|extends|supports|contradicts|prerequisite|related|<custom>]
                                         [--label "..."] [--snippet "..."] [--origin cli]
  graph update <id>      Update relation [--type T] [--label "..."] [--snippet "..."]
  graph delete <id>      Delete relation (alias: rm)
  graph categories       List relation categories
  graph stats            Show knowledge graph summary & path (~/Zotero/mind-graph/graph.json)

  plan list              List all plans as tree [--flat] [--kind plan|deliverable|criterion]
                                                [--status todo|in_progress|active-now|overdue|done|paused]
                                                [--ready] [--blocked] [--human [reading|annotate|review|now|pending]]
                                                [--worktree|--wt <name>] [--parallel|--group <name>]
                                                [--query q] [--parent <id|title|root>] [--doc <itemKey>]
  plan reading           Show PDFs & docs currently due & ready for you to read / annotate / confirm
                         (alias: pdfs, inbox, human, review)
                         [--gate reading|annotate|review] [--parent <ref>] [--all|--upcoming] [--open]
  plan ready             Show parallel-ready tasks grouped by worktree, human gates & DAG waves (alias: parallel, waves)
                         [--parent <ref>] [--worktree|--wt <name>] [--parallel|--group <name>]
                         [--waves] [--include-containers]
  plan get <ref>         Show plan details, kind, deliverable, criteria, humanGate, deps, worktree, time & linked docs
  plan stats             Show plan summary, waiting-human, active time-range, ready/blocked & overdue items
  plan create <title>    Create root or child plan [--parent <ref>] [--kind plan|deliverable|criterion]
                                                   [--deliverable "..."] [--criteria "..."] [--status S] [--note "..."]
                                                   [--human reading|annotate|review | --need-read | --need-annotate | --need-review]
                                                   [--after|--depends-on <ref1,ref2>] [--parallel|--group <name>]
                                                   [--worktree|--wt <name>] [--doc-collection|--collection <path>] [--ensure-collection]
                                                   [--date YYYY-MM-DD] [--end-date YYYY-MM-DD]
                                                   [--start HH:mm] [--end HH:mm] [--preset now1h|today|tomorrow|weekend]
                                                   [--doc k1,k2] [--op-id <key>] [--actor <name>] [--x N] [--y N]
  plan update <ref>      Update plan [--title "..."] [--kind plan|deliverable|criterion]
                                     [--deliverable "..."] [--criteria "..."] [--clear-deliverable] [--clear-criteria]
                                     [--human reading|annotate|review|none | --need-read | --need-annotate | --need-review | --clear-human]
                                     [--after|--depends-on <r1,r2>] [--add-after <r1,r2>] [--remove-after <r1>] [--clear-after]
                                     [--parallel|--group <name>] [--clear-parallel] [--worktree|--wt <name>] [--clear-worktree]
                                     [--doc-collection|--collection <path>] [--clear-doc-collection] [--ensure-collection]
                                     [--note "..."] [--append-note "..."] [--status S]
                                     [--date YYYY-MM-DD] [--end-date YYYY-MM-DD] [--start HH:mm] [--end HH:mm]
                                     [--preset now1h|today|tomorrow|weekend] [--clear-time] [--collapsed true|false]
                                     [--add-doc k1,k2] [--remove-doc k1,k2] [--if-rev N] [--actor <name>] [--x N] [--y N]
  plan dep add <ref> <prereq1[,prereq2]>
                         Declare prerequisite(s) that must finish before <ref> (cycle-checked)
  plan dep remove <ref> <prereq>
                         Remove prerequisite dependency from <ref> (alias: rm)
  plan dep list <ref>    Inspect prerequisites, blockers & downstream tasks unblocked by <ref>
  plan batch             Atomic multi-step plan transaction [--file ops.json | --stdin | --ops '[...]']
                                                            [--op-id <key>] [--actor <name>]
  plan done <ref>        Mark plan completed (triggers Auto-Relay unless --no-relay)
  plan undone <ref>      Reopen completed plan (alias: reopen)
  plan toggle <ref>      Toggle plan done/undone [--no-relay]
  plan status <ref> <S>  Set plan status (todo | in_progress | done | paused) [--no-relay]
  plan schedule <ref>    Set/clear schedule (enforces humanGate same-day mutual exclusion)
                         [--date YYYY-MM-DD] [--end-date YYYY-MM-DD] [--start HH:mm] [--end HH:mm]
                         [--preset now1h|today|tomorrow|weekend] [--clear] [--auto-shift] [--allow-overlap|--force]
                         [--enforce-daily-cap] (alias: time)
  plan schedule-check    Audit humanGate schedule overlaps & daily >90m load [--date YYYY-MM-DD] [--cap 90]
  plan move <ref>        Reparent plan [--parent <newParentRef> | --root] [--keep-pos] (alias: reparent)
  plan delete <ref>      Delete plan and subtree [--keep-children] (alias: rm)
  plan doc add <ref> <k1,k2>
                         Link Zotero document(s)/note(s) to a plan node (alias: link)
  plan doc remove <ref> <key>
                         Unlink a document from a plan node (alias: rm, unlink)
  plan doc list <ref>    List linked documents on a plan node
  plan layout            Auto-arrange all plans cleanly on the infinite canvas
  plan archive           Archive expired plans (>3 days by default) into archive/YYYY/MM/YYYY-MM-DD.json
                         [--days N] [--done] [--node <ref>] [--no-subtree] [--dry-run]
  plan archive list      Browse archived plans [--year YYYY] [--month MM|YYYY-MM] [--date YYYY-MM-DD] [--rebuild]
  plan archive restore <YYYY-MM-DD> [nodeId]
                         Restore archived plan(s) from a day back onto the active canvas
  plan archive config    Configure auto-archive [--auto on|off] [--days N]
  plan open | close      Open or close the 「我的计划」 board in Zotero UI

  card list              List native interactive cards [--kind pr-launch|decision|lead-outreach|content-soul]
                         [--status pending|running|submitted|approved|skipped|deferred|done] [--plan <planId>]
  card get <cardId>      Show full card JSON & details
  card create            Create a native card (--file <json> | --stdin | --title "..." --kind <k> [--plan <planId>] [--summary "..."])
  card update <cardId>   Update card fields (--file <json> | --stdin | [--title "..."] [--summary "..."] [--status <s>] [--phase soul|preview] [--note "..."])
  card launch <cardId>   Launch Herdr agent directly from a card [--note "..."] [--env <env>] [--worktree <wt>] [--branch <br>] [--force]
  card respond <cardId>  Submit card response --action <actionId> [--option o1,o2] [--text "..."] [--checked c1,c2]
  card open <cardId>     Open card in a dedicated native Zotero tab
  card delete <cardId>   Delete card and unlink from Plan node (alias: rm)

PDF Source Provenance & Revision Workflow (for AI):
  All generated PDF native sources (.tex + figures/*.svg) are stored under ~/Zotero/mind-sources/
  with index ~/Zotero/mind-sources/index.json (never overwrites historical PDFs or sources).
  1. New PDF:   Always archive native sources when importing:
                zmind item import <out.pdf> --collection "<cat>" --title "<title>" --source-dir <srcDir>
  2. Revise PDF: Check provenance first, then fork & edit original LaTeX/SVG instead of rewriting:
                zmind source get [key]          # or zmind context / zmind item get [key]
                zmind source fork [key]         # creates editable copy + prints compile & import cmds
                # edit .tex & figures/*.svg -> rebuild PDF -> import as v2/v3 with --based-on <oldKey>
`);
}

function parseArgs(argv) {
	const positionals = [];
	const flags = {};
	const repeatableFlags = new Set(['field', 'cond']);
	const booleanFlags = new Set([
		'json', 'help', 'fulltext', 'include-attachments', 'reindex',
		'permanent', 'standalone', 'html', 'stdin', 'tree', 'flat',
		'parents', 'if-not-exists', 'allow-duplicate', 'root',
		'delete-items', 'colored', 'include-orphans', 'any',
		'delete-files', 'clear', 'clear-time', 'clear-deliverable', 'clear-criteria',
		'clear-after', 'clear-parallel', 'clear-worktree', 'ready', 'blocked', 'waves', 'include-containers',
		'need-read', 'need-annotate', 'need-review', 'clear-human', 'now-only', 'open', 'all', 'upcoming',
		'keep-children', 'keep-pos', 'done', 'dry-run', 'no-subtree', 'rebuild', 'offline',
	]);

	function setFlag(k, v) {
		if (repeatableFlags.has(k)) {
			if (!Array.isArray(flags[k])) flags[k] = [];
			flags[k].push(v);
		}
		else {
			flags[k] = v;
		}
	}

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
				setFlag(k, v);
			}
			else {
				const k = arg.slice(2);
				const next = argv[i + 1];
				if (booleanFlags.has(k) || next === undefined || next.startsWith('-')) {
					setFlag(k, true);
				}
				else {
					setFlag(k, next);
					i++;
				}
			}
		}
		else if (arg === '-h') {
			flags.help = true;
		}
		else if (arg === '-p') {
			flags.parents = true;
		}
		else {
			positionals.push(arg);
		}
	}
	return { positionals, flags };
}

function parseKeyValueFlags(entries) {
	const out = {};
	for (const raw of (entries || [])) {
		if (!raw || raw === true) continue;
		const idx = String(raw).indexOf('=');
		if (idx <= 0) {
			throw new Error(`Invalid --field "${raw}". Expected key=value format.`);
		}
		const k = String(raw).slice(0, idx).trim();
		const v = String(raw).slice(idx + 1);
		out[k] = v;
	}
	return out;
}

function parseCondFlags(entries) {
	const out = [];
	for (const raw of (entries || [])) {
		if (!raw || raw === true) continue;
		const parts = String(raw).split(':');
		if (parts.length < 3) {
			throw new Error(`Invalid --cond "${raw}". Expected condition:operator:value (e.g. tag:is:AI or title:contains:Agent).`);
		}
		const condition = parts[0].trim();
		const operator = parts[1].trim();
		const value = parts.slice(2).join(':');
		out.push({ condition, operator, value });
	}
	return out;
}

function formatCollectionsTree(collections) {
	const byParent = new Map();
	for (const c of collections) {
		const p = c.parentKey || '__root__';
		if (!byParent.has(p)) byParent.set(p, []);
		byParent.get(p).push(c);
	}
	for (const list of byParent.values()) {
		list.sort((a, b) => a.name.localeCompare(b.name));
	}
	function walk(parentKey, depth) {
		const children = byParent.get(parentKey) || [];
		for (const c of children) {
			const indent = '  '.repeat(depth);
			console.log(`${indent}[${c.key}] ${c.name} (${c.itemCount})`);
			walk(c.key, depth + 1);
		}
	}
	walk('__root__', 0);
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

async function apiRequest(method, routePath, { query = null, body = null, port = DEFAULT_PORT, auth = true, retries = 3 } = {}) {
	const url = new URL(`http://127.0.0.1:${port}${routePath}`);
	if (query) {
		for (const [k, v] of Object.entries(query)) {
			if (v !== undefined && v !== null && v !== '') {
				url.searchParams.set(k, String(v));
			}
		}
	}

	const headers = {
		'User-Agent': 'zmind-cli/1.1',
	};
	if (auth) {
		const token = readToken();
		if (!token) {
			const e = new Error(`Token not found at ${TOKEN_PATH}. Make sure Zotero is running with the zotero-mind-bridge plugin enabled.`);
			e.code = 'ECONNREFUSED';
			throw e;
		}
		headers['X-Zmind-Token'] = token;
	}

	let payload;
	if (body !== null && body !== undefined) {
		headers['Content-Type'] = 'application/json';
		payload = JSON.stringify(body);
	}

	const backoffMs = [120, 260, 520];
	for (let attempt = 0; attempt <= retries; attempt++) {
		let res;
		try {
			res = await fetch(url, {
				method,
				headers,
				body: payload,
			});
		}
		catch (err) {
			const causeCode = String(err?.cause?.code || '');
			const msg = String(err?.message || '');
			if (causeCode === 'ECONNREFUSED' || /ECONNREFUSED/i.test(msg)) {
				const e = new Error(`Cannot connect to Zotero at http://127.0.0.1:${port} (ECONNREFUSED). Is Zotero running?`);
				e.code = 'ECONNREFUSED';
				throw e;
			}
			if (attempt < retries) {
				const delay = (backoffMs[attempt] || 520) + Math.floor(Math.random() * 60);
				await new Promise(r => setTimeout(r, delay));
				continue;
			}
			const e = new Error(`Transient connection failure to Zotero at http://127.0.0.1:${port} (${causeCode || msg}).`);
			e.code = causeCode || 'TRANSIENT_ERROR';
			throw e;
		}

		const raw = await res.text();
		let data;
		try {
			data = JSON.parse(raw);
		}
		catch (_) {
			if (res.status >= 500 && attempt < retries) {
				const delay = (backoffMs[attempt] || 520) + Math.floor(Math.random() * 60);
				await new Promise(r => setTimeout(r, delay));
				continue;
			}
			throw new Error(`Unexpected response (${res.status}) from ${routePath}: ${raw.slice(0, 200)}`);
		}

		if ((res.status === 503 || res.status === 429 || data?.code === 'BUSY' || /SQLITE_BUSY/i.test(data?.error || '')) && attempt < retries) {
			const delay = (backoffMs[attempt] || 520) + Math.floor(Math.random() * 60);
			await new Promise(r => setTimeout(r, delay));
			continue;
		}

		if (!res.ok || data.ok === false) {
			const err = new Error(data.error || `HTTP ${res.status} error from ${routePath}`);
			err.status = res.status;
			err.code = data.code || (res.status === 409 ? 'CONFLICT' : `HTTP_${res.status}`);
			err.data = data;
			throw err;
		}
		return data;
	}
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
		if (data.activeReader) {
			const src = findSourceByAnyKey([data.activeReader.itemKey, data.activeReader.parentItemKey]);
			if (src) {
				data.activeReader.source = {
					recordId: src.recordId,
					versionLabel: src.versionLabel,
					absSourceDir: src.absSourceDir,
					absMainTex: src.absMainTex,
					svgCount: src.svgCount,
					nextVersionLabel: src.nextVersionLabel,
				};
			}
		}
		outputResult(data, asJson, (d) => {
			if (d.activeReader) {
				const r = d.activeReader;
				console.log(`Active Reader: [${r.itemKey}] ${r.title}`);
				console.log(`  Page: ${r.currentPage || '?'}/${r.pagesCount || '?'} | Annotations: ${r.annotationCount} | Parent: ${r.parentItemKey || '-'}`);
				if (r.filePath) console.log(`  File: ${r.filePath}`);
				if (r.source) {
					console.log(`  Source: [${r.source.versionLabel}] ${r.source.absMainTex || r.source.absSourceDir} (${r.source.svgCount} SVG)`);
					console.log(`  Revise: zmind source fork ${r.itemKey}`);
				}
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

	if (cmd === 'collections' || cmd === 'collection' || cmd === 'col' || cmd === 'folder') {
		if (!sub || sub === 'list') {
			const data = await apiRequest('GET', '/mind/collections', { port });
			outputResult(data, asJson, (d) => {
				if (flags.tree) {
					formatCollectionsTree(d.collections);
				}
				else {
					for (const c of d.collections) {
						console.log(`[${c.key}] ${c.path} (${c.itemCount})`);
					}
				}
			});
			return;
		}
		if (sub === 'get') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind collection get <key|path> [--limit 50]');
			const data = await apiRequest('GET', '/mind/collections/get', {
				port,
				query: { ref, limit: flags.limit || 50 },
			});
			outputResult(data, asJson, (d) => {
				const c = d.collection;
				console.log(`[${c.key}] ${c.path} (${c.itemCount} items)`);
				if (c.parentKey) console.log(`  Parent: ${c.parentKey}`);
				if (c.subcollections?.length) {
					console.log(`  Subcollections (${c.subcollections.length}):`);
					for (const sc of c.subcollections) {
						console.log(`    - [${sc.key}] ${sc.name} (${sc.itemCount})`);
					}
				}
				if (c.items?.length) {
					console.log(`  Items (showing ${c.items.length}/${c.itemCount}):`);
					for (const it of c.items) {
						console.log(`    - [${it.key}] (${it.itemType}) ${truncate(it.title, 75)}`);
					}
				}
			});
			return;
		}
		if (sub === 'create' || sub === 'new' || sub === 'add' || sub === 'mkdir') {
			const nameOrPath = rest[0] || flags.name || flags.path;
			if (!nameOrPath || nameOrPath === true) {
				throw new Error('Usage: zmind collection create <name|path> [--parent <key|path>] [-p|--parents] [--if-not-exists]');
			}
			const data = await apiRequest('POST', '/mind/collections/create', {
				port,
				body: {
					name: String(nameOrPath),
					parent: flags.parent && flags.parent !== true ? String(flags.parent) : null,
					parents: Boolean(flags.parents),
					ifNotExists: Boolean(flags['if-not-exists']),
					allowDuplicate: Boolean(flags['allow-duplicate']),
				},
			});
			outputResult(data, asJson, (d) => {
				const verb = d.created ? 'Created' : 'Exists';
				console.log(`${verb} collection [${d.collection.key}] ${d.collection.path}`);
			});
			return;
		}
		if (sub === 'rename') {
			const ref = rest[0];
			const newName = rest[1] || (flags.name && flags.name !== true ? flags.name : null);
			if (!ref || !newName) {
				throw new Error('Usage: zmind collection rename <key|path> <newName>');
			}
			const data = await apiRequest('POST', '/mind/collections/rename', {
				port,
				body: { ref, name: String(newName) },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Renamed collection [${d.collection.key}] -> ${d.collection.path}`);
			});
			return;
		}
		if (sub === 'move') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind collection move <key|path> (--parent <key|path> | --root)');
			const data = await apiRequest('POST', '/mind/collections/move', {
				port,
				body: {
					ref,
					parent: flags.parent && flags.parent !== true ? String(flags.parent) : null,
					root: Boolean(flags.root),
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Moved collection [${d.collection.key}] -> ${d.collection.path}`);
			});
			return;
		}
		if (sub === 'delete' || sub === 'rm') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind collection delete <key|path> [--delete-items] [--permanent]');
			const data = await apiRequest('POST', '/mind/collections/delete', {
				port,
				body: {
					ref,
					deleteItems: Boolean(flags['delete-items']),
					permanent: Boolean(flags.permanent),
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Deleted collection [${d.deletedKey}] ${d.deletedPath} (${d.permanent ? 'permanent' : 'moved to trash'}${d.deleteItems ? ', items deleted' : ''})`);
			});
			return;
		}
		throw new Error(`Unknown collection subcommand: ${sub}`);
	}

	if (cmd === 'tag' || cmd === 'tags') {
		if (!sub || sub === 'list') {
			const data = await apiRequest('GET', '/mind/tags/list', {
				port,
				query: {
					query: flags.query && flags.query !== true ? String(flags.query) : '',
					colored: flags.colored ? 'true' : 'false',
					includeOrphans: flags['include-orphans'] ? 'true' : 'false',
				},
			});
			outputResult(data, asJson, (d) => {
				if (!d.tags.length) {
					console.log('No tags found.');
					return;
				}
				console.log(`Tags (${d.count}):`);
				for (const t of d.tags) {
					const colorMeta = t.color ? ` [${t.colorName || t.color}${t.position ? ` #${t.position}` : ''}]` : '';
					console.log(`  ${t.name}${colorMeta} (${t.itemCount})`);
				}
			});
			return;
		}
		if (sub === 'create' || sub === 'new' || sub === 'add') {
			const name = rest[0] || (flags.name && flags.name !== true ? flags.name : null);
			if (!name) throw new Error('Usage: zmind tag create <name> [--color <color|#hex>] [--position <1-9>] [--items k1,k2]');
			const data = await apiRequest('POST', '/mind/tags/create', {
				port,
				body: {
					name: String(name),
					color: flags.color && flags.color !== true ? String(flags.color) : null,
					position: flags.position && flags.position !== true ? parseInt(flags.position, 10) : null,
					items: splitCsv(flags.items),
				},
			});
			outputResult(data, asJson, (d) => {
				const t = d.tag;
				const colorMeta = t.color ? ` color=${t.colorName || t.color}${t.position ? ` (#${t.position})` : ''}` : '';
				const itemsMeta = t.attachedItems?.length ? ` attached=[${t.attachedItems.join(', ')}]` : '';
				console.log(`Created tag "${t.name}" (id=${t.id}${colorMeta}${itemsMeta})`);
			});
			return;
		}
		if (sub === 'color') {
			const name = rest[0];
			const color = rest[1] || (flags.color && flags.color !== true ? flags.color : null);
			if (!name || !color) throw new Error('Usage: zmind tag color <name> <color|#hex|none> [--position <1-9>]');
			const data = await apiRequest('POST', '/mind/tags/color', {
				port,
				body: {
					name: String(name),
					color: String(color),
					position: flags.position && flags.position !== true ? parseInt(flags.position, 10) : null,
				},
			});
			outputResult(data, asJson, (d) => {
				const t = d.tag;
				if (t.color) {
					console.log(`Set tag "${t.name}" color to ${t.colorName || t.color}${t.position ? ` (slot #${t.position})` : ''}`);
				}
				else {
					console.log(`Cleared color for tag "${t.name}"`);
				}
			});
			return;
		}
		if (sub === 'rename') {
			const oldName = rest[0];
			const newName = rest[1];
			if (!oldName || !newName) throw new Error('Usage: zmind tag rename <oldName> <newName>');
			const data = await apiRequest('POST', '/mind/tags/rename', {
				port,
				body: { oldName: String(oldName), newName: String(newName) },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Renamed tag "${d.oldName}" -> "${d.newName}"`);
			});
			return;
		}
		if (sub === 'delete' || sub === 'rm') {
			const name = rest[0];
			if (!name) throw new Error('Usage: zmind tag delete <name>');
			const data = await apiRequest('POST', '/mind/tags/delete', {
				port,
				body: { name: String(name) },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Deleted tag "${d.deletedTag}"`);
			});
			return;
		}
		if (sub === 'attach') {
			const name = rest[0];
			const items = splitCsv(rest.slice(1).join(',') || flags.items);
			if (!name || !items.length) throw new Error('Usage: zmind tag attach <name> <itemKey1,itemKey2,...>');
			const data = await apiRequest('POST', '/mind/tags/attach', {
				port,
				body: { name: String(name), items },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Attached tag "${d.tag}" to [${d.items.join(', ')}]`);
			});
			return;
		}
		if (sub === 'detach') {
			const name = rest[0];
			const items = splitCsv(rest.slice(1).join(',') || flags.items);
			if (!name || !items.length) throw new Error('Usage: zmind tag detach <name> <itemKey1,itemKey2,...>');
			const data = await apiRequest('POST', '/mind/tags/detach', {
				port,
				body: { name: String(name), items },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Detached tag "${d.tag}" from [${d.items.join(', ')}]`);
			});
			return;
		}
		throw new Error(`Unknown tag subcommand: ${sub}`);
	}

	if (cmd === 'smart' || cmd === 'saved-search') {
		if (!sub || sub === 'list') {
			const data = await apiRequest('GET', '/mind/searches/list', { port });
			outputResult(data, asJson, (d) => {
				if (!d.searches.length) {
					console.log('No saved searches found.');
					return;
				}
				console.log(`Saved Searches (${d.count}):`);
				for (const s of d.searches) {
					const conds = s.conditions
						.filter(c => c.condition !== 'joinMode')
						.map(c => `${c.condition} ${c.operator} "${c.value}"`)
						.join(', ');
					console.log(`  [${s.key}] ${s.name}${conds ? `  (${conds})` : ''}`);
				}
			});
			return;
		}
		if (sub === 'create' || sub === 'new' || sub === 'add') {
			const name = rest[0] || (flags.name && flags.name !== true ? flags.name : null);
			if (!name) {
				throw new Error('Usage: zmind smart create <name> [--tag <t>] [--collection <ref>] [--title <q>] [--type <type>] [--cond field:op:value] [--any]');
			}
			const conditions = parseCondFlags(flags.cond);
			if (flags.tag && flags.tag !== true) {
				for (const t of splitCsv(flags.tag)) {
					conditions.push({ condition: 'tag', operator: 'is', value: t });
				}
			}
			if (flags.collection && flags.collection !== true) {
				conditions.push({ condition: 'collection', operator: 'is', value: String(flags.collection) });
			}
			if (flags.title && flags.title !== true) {
				conditions.push({ condition: 'title', operator: 'contains', value: String(flags.title) });
			}
			if (flags.type && flags.type !== true) {
				conditions.push({ condition: 'itemType', operator: 'is', value: String(flags.type) });
			}
			if (!conditions.length) {
				throw new Error('At least one condition (--tag, --collection, --title, --type, or --cond) is required.');
			}
			const data = await apiRequest('POST', '/mind/searches/create', {
				port,
				body: {
					name: String(name),
					joinMode: flags.any ? 'any' : 'all',
					conditions,
				},
			});
			outputResult(data, asJson, (d) => {
				console.log(`Created saved search [${d.search.key}] "${d.search.name}"`);
			});
			return;
		}
		if (sub === 'delete' || sub === 'rm') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind smart delete <key|name> [--permanent]');
			const data = await apiRequest('POST', '/mind/searches/delete', {
				port,
				body: { ref: String(ref), permanent: Boolean(flags.permanent) },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Deleted saved search [${d.deletedKey}] "${d.deletedName}" (${d.permanent ? 'permanent' : 'moved to trash'})`);
			});
			return;
		}
		throw new Error(`Unknown smart subcommand: ${sub}`);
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
		if (sub === 'types') {
			const data = await apiRequest('GET', '/mind/items/types', { port });
			outputResult(data, asJson, (d) => {
				console.log(`Item Types (${d.count}):`);
				for (const t of d.itemTypes) {
					console.log(`  ${t.name}`);
				}
			});
			return;
		}
		if (sub === 'create' || sub === 'new' || sub === 'add') {
			const title = flags.title && flags.title !== true ? String(flags.title) : (rest[0] || '');
			const fields = parseKeyValueFlags(flags.field);
			if (!title && !fields.title) {
				throw new Error('Usage: zmind item create --title "..." [--type document] [--creators "A; B"] [--url "..."] [--date "..."] [--collection <ref>] [--tags a,b] [--field k=v]');
			}
			const data = await apiRequest('POST', '/mind/items/create', {
				port,
				body: {
					itemType: flags.type && flags.type !== true ? String(flags.type) : 'document',
					title,
					creators: flags.creators && flags.creators !== true ? String(flags.creators) : [],
					url: flags.url && flags.url !== true ? String(flags.url) : '',
					date: flags.date && flags.date !== true ? String(flags.date) : '',
					abstractNote: flags.abstract && flags.abstract !== true ? String(flags.abstract) : '',
					fields,
					collections: splitCsv(flags.collection),
					tags: splitCsv(flags.tags),
				},
			});
			outputResult(data, asJson, (d) => {
				const it = d.item;
				console.log(`Created item [${it.key}] (${it.itemType}) ${it.title}${it.collections.length ? ` -> ${it.collections.join(', ')}` : ''}`);
			});
			return;
		}
		if (sub === 'update') {
			const key = rest[0];
			if (!key) {
				throw new Error('Usage: zmind item update <key> [--title "..."] [--creators "..."] [--url "..."] [--date "..."] [--abstract "..."] [--field k=v] [--add-tag a,b] [--remove-tag c]');
			}
			const body = {
				key,
				fields: parseKeyValueFlags(flags.field),
				addTags: splitCsv(flags['add-tag']),
				removeTags: splitCsv(flags['remove-tag']),
			};
			if (flags.title !== undefined && flags.title !== true) body.title = String(flags.title);
			if (flags.url !== undefined && flags.url !== true) body.url = String(flags.url);
			if (flags.date !== undefined && flags.date !== true) body.date = String(flags.date);
			if (flags.abstract !== undefined && flags.abstract !== true) body.abstractNote = String(flags.abstract);
			if (flags.creators !== undefined && flags.creators !== true) body.creators = String(flags.creators);
			const data = await apiRequest('POST', '/mind/items/update', { port, body });
			outputResult(data, asJson, (d) => {
				const it = d.item;
				console.log(`Updated item [${it.key}] (${it.itemType}) ${it.title}`);
			});
			return;
		}
		if (sub === 'delete' || sub === 'rm') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind item delete <key> [--permanent]');
			const data = await apiRequest('POST', '/mind/items/delete', {
				port,
				body: { key, permanent: Boolean(flags.permanent) },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Deleted item [${d.deletedKey}] (${d.permanent ? 'permanent' : 'moved to trash'})`);
			});
			return;
		}
		if (sub === 'get') {
			const key = rest[0] || '';
			const data = await apiRequest('GET', '/mind/items/get', { port, query: { key } });
			const candidateKeys = [
				data.item?.key,
				data.item?.parentKey,
				...(data.item?.attachments || []).map(a => a.key),
			].filter(Boolean);
			const src = findSourceByAnyKey(candidateKeys);
			if (src) {
				data.item.source = src;
			}
			outputResult(data, asJson, (d) => {
				const it = d.item;
				console.log(`[${it.key}] (${it.itemType}) ${it.title}`);
				if (it.creators.length) console.log(`  Creators: ${it.creators.join(', ')}`);
				if (it.date) console.log(`  Date: ${it.date}`);
				if (it.collections.length) console.log(`  Collections: ${it.collections.join(', ')}`);
				if (it.tags.length) console.log(`  Tags: ${it.tags.join(', ')}`);
				if (it.filePath) console.log(`  File: ${it.filePath}`);
				if (it.source) {
					console.log(`  Source: [${it.source.versionLabel}] ${it.source.absMainTex || it.source.absSourceDir} (${it.source.svgCount} SVG)`);
					console.log(`  Revise: zmind source fork ${it.source.itemKey}   (next: ${it.source.nextVersionLabel})`);
				}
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
			if (!fileArg) throw new Error('Usage: zmind item import <filePath> [--collection <key|path>] [--title "..."] [--tags a,b] [--source-dir <dir>] [--tex <file.tex>] [--based-on <oldKey>]');
			const filePath = path.resolve(fileArg);
			const sourceDirFlag = flags['source-dir'] && flags['source-dir'] !== true ? String(flags['source-dir']) : null;
			const texFlag = flags.tex && flags.tex !== true ? String(flags.tex) : null;
			const basedOnFlag = flags['based-on'] && flags['based-on'] !== true ? String(flags['based-on']) : null;
			const noteFlag = flags.note && flags.note !== true ? String(flags.note) : '';

			const data = await apiRequest('POST', '/mind/items/import', {
				port,
				body: {
					filePath,
					collection: flags.collection || null,
					title: flags.title || null,
					tags: splitCsv(flags.tags),
					parentKey: flags.parent || null,
					basedOn: basedOnFlag || null,
				},
			});

			if (sourceDirFlag || texFlag) {
				const it = data.item || {};
				const attKey = it.attachments?.[0]?.key || it.key;
				const sourceRecord = archivePdfSource({
					sourceDir: sourceDirFlag,
					texFile: texFlag,
					itemKey: it.key,
					attachmentKey: attKey,
					parentItemKey: flags.parent && flags.parent !== true ? String(flags.parent) : (it.parentKey || null),
					title: it.title || (flags.title && flags.title !== true ? String(flags.title) : path.basename(filePath, path.extname(filePath))),
					collections: Array.isArray(it.collections) ? it.collections : (flags.collection ? [String(flags.collection)] : []),
					tags: Array.isArray(it.tags) ? it.tags : splitCsv(flags.tags),
					pdfPath: it.filePath || filePath,
					basedOn: basedOnFlag,
					note: noteFlag,
				});
				data.source = sourceRecord;
			}

			outputResult(data, asJson, (d) => {
				console.log(`Imported [${d.item.key}] ${d.item.title} -> ${d.item.collections.join(', ') || 'My Library'}`);
				if (d.source) {
					console.log(`Archived Source [${d.source.versionLabel}]: ${d.source.absSourceDir} (tex: ${d.source.mainTex}, ${d.source.svgCount} SVG)`);
					if (d.source.basedOnKey) {
						console.log(`  Lineage: based on [${d.source.basedOnKey}] -> ${d.source.recordId}`);
					}
				}
			});
			return;
		}
		throw new Error(`Unknown item subcommand: ${sub}`);
	}

	if (cmd === 'source' || cmd === 'sources' || cmd === 'src') {
		const resolveTargetKey = async (explicitRef) => {
			if (explicitRef) return String(explicitRef).trim();
			const ctx = await apiRequest('GET', '/mind/context', { port });
			if (ctx.activeReader?.itemKey) {
				return {
					primaryKey: ctx.activeReader.itemKey,
					fallbackKey: ctx.activeReader.parentItemKey || null,
				};
			}
			throw new Error('No key specified and no active Reader tab. Pass <itemKey|seriesId> or open a PDF in Zotero.');
		};

		if (!sub || sub === 'list' || sub === 'ls') {
			const data = listSourceRecords({
				query: flags.query && flags.query !== true ? String(flags.query) : '',
				series: flags.series && flags.series !== true ? String(flags.series) : '',
				limit: flags.limit ? parseInt(flags.limit, 10) : 50,
			});
			outputResult({ ok: true, ...data }, asJson, (d) => {
				console.log(`Archived PDF Sources (${d.count}/${d.total}) in ${d.sourcesRoot}:`);
				if (!d.sources.length) {
					console.log('  (none yet — import with: zmind item import <file.pdf> --source-dir <dir>)');
					return;
				}
				for (const s of d.sources) {
					const cols = s.collections?.length ? ` · ${s.collections.join(', ')}` : '';
					const lineage = s.basedOnKey ? ` (from ${s.basedOnKey})` : '';
					console.log(`[${s.itemKey}] ${s.versionLabel}  ${truncate(s.title, 72)}${cols}${lineage}`);
					console.log(`    Dir: ${s.absSourceDir}  (${s.mainTex}, ${s.svgCount} SVG${s.exists ? '' : ' — MISSING'})`);
				}
			});
			return;
		}

		if (sub === 'get' || sub === 'show' || sub === 'info') {
			const resolved = await resolveTargetKey(rest[0] || flags.key);
			let source = null;
			if (typeof resolved === 'string') {
				source = findSourceRecord(resolved);
				if (!source) {
					// Fallback: resolve item -> attachment/parent keys via Zotero bridge
					try {
						const itemData = await apiRequest('GET', '/mind/items/get', { port, query: { key: resolved } });
						const keys = [
							itemData.item?.key,
							itemData.item?.parentKey,
							...(itemData.item?.attachments || []).map(a => a.key),
						].filter(Boolean);
						source = findSourceByAnyKey(keys);
					}
					catch (_) {}
				}
			}
			else {
				source = findSourceByAnyKey([resolved.primaryKey, resolved.fallbackKey]);
			}

			if (!source) {
				const refLabel = typeof resolved === 'string' ? resolved : resolved.primaryKey;
				const missingRes = {
					ok: true,
					found: false,
					key: refLabel,
					source: null,
					hint: `No native LaTeX/SVG source archived for [${refLabel}]. Attach one with: zmind source attach ${refLabel} --source-dir <dir>`,
				};
				outputResult(missingRes, asJson, (d) => {
					console.log(d.hint);
				});
				return;
			}

			outputResult({ ok: true, found: true, source }, asJson, (d) => {
				const s = d.source;
				console.log(`[${s.itemKey}] ${s.versionLabel}  ${s.title}`);
				console.log(`  Series:      ${s.seriesId} (next: ${s.nextVersionLabel})`);
				if (s.collections?.length) console.log(`  Collections: ${s.collections.join(', ')}`);
				console.log(`  Source Dir:  ${s.absSourceDir}${s.exists ? '' : ' (MISSING ON DISK)'}`);
				console.log(`  Main TeX:    ${s.absMainTex}`);
				if (s.absSvgFiles.length) {
					console.log(`  SVG Figures (${s.absSvgFiles.length}):`);
					for (const f of s.absSvgFiles) {
						console.log(`    - ${f}`);
					}
				}
				if (s.seriesVersions.length > 1) {
					console.log(`  Version Chain (${s.seriesVersions.length}):`);
					for (const v of s.seriesVersions) {
						const mark = v.recordId === s.recordId ? '*' : ' ';
						console.log(`   ${mark} ${v.versionLabel} [${v.itemKey}] ${v.title}`);
					}
				}
				console.log(`  Revise Cmd:  zmind source fork ${s.itemKey}`);
			});
			return;
		}

		if (sub === 'fork' || sub === 'edit' || sub === 'revise') {
			const resolved = await resolveTargetKey(rest[0] || flags.key);
			let ref = typeof resolved === 'string' ? resolved : resolved.primaryKey;
			if (typeof resolved !== 'string' && !findSourceRecord(ref) && resolved.fallbackKey) {
				ref = resolved.fallbackKey;
			}
			else if (typeof resolved === 'string' && !findSourceRecord(ref)) {
				try {
					const itemData = await apiRequest('GET', '/mind/items/get', { port, query: { key: ref } });
					const keys = [
						itemData.item?.key,
						itemData.item?.parentKey,
						...(itemData.item?.attachments || []).map(a => a.key),
					].filter(Boolean);
					const hit = findSourceByAnyKey(keys);
					if (hit) ref = hit.itemKey;
				}
				catch (_) {}
			}

			const outDir = flags.out && flags.out !== true ? String(flags.out) : null;
			const forked = forkSourceToWorkDir(ref, { outDir });
			outputResult({ ok: true, ...forked }, asJson, (d) => {
				console.log(`Forked [${d.source.itemKey}] (${d.source.versionLabel}) -> editable workspace for ${d.nextVersionLabel}:`);
				console.log(`  Work Dir:     ${d.workDir}`);
				console.log(`  Main TeX:     ${d.mainTexPath}`);
				if (d.svgFiles.length) {
					console.log(`  SVG Figures:  ${d.svgFiles.length} file(s)`);
					for (const f of d.svgFiles) {
						console.log(`    - ${f}`);
					}
				}
				console.log(`  Next Title:   ${d.suggestedTitle}`);
				if (d.targetCollection) console.log(`  Collection:   ${d.targetCollection}`);
				console.log('\nNext steps:');
				console.log(`  1. Edit ${d.mainTexPath} and figures/*.svg`);
				console.log(`  2. Compile & QA:\n     ${d.commands.compile}`);
				console.log(`  3. Import ${d.nextVersionLabel} (preserves old PDF & archives new sources):\n     ${d.commands.import}`);
			});
			return;
		}

		if (sub === 'attach' || sub === 'bind' || sub === 'register') {
			const sourceDirFlag = flags['source-dir'] && flags['source-dir'] !== true ? String(flags['source-dir']) : null;
			const texFlag = flags.tex && flags.tex !== true ? String(flags.tex) : null;
			if (!sourceDirFlag && !texFlag) {
				throw new Error('Usage: zmind source attach [itemKey] (--source-dir <dir> | --tex <file.tex>) [--based-on <oldKey>] [--note "..."]');
			}
			const resolved = await resolveTargetKey(rest[0] || flags.key);
			const targetKey = typeof resolved === 'string' ? resolved : resolved.primaryKey;
			const itemData = await apiRequest('GET', '/mind/items/get', { port, query: { key: targetKey } });
			const it = itemData.item;
			const attKey = it.attachments?.[0]?.key || it.key;
			const source = archivePdfSource({
				sourceDir: sourceDirFlag,
				texFile: texFlag,
				itemKey: it.key,
				attachmentKey: attKey,
				parentItemKey: it.parentKey || null,
				title: flags.title && flags.title !== true ? String(flags.title) : it.title,
				collections: it.collections || [],
				tags: it.tags || [],
				pdfPath: it.filePath || it.attachments?.[0]?.filePath || null,
				basedOn: flags['based-on'] && flags['based-on'] !== true ? String(flags['based-on']) : null,
				note: flags.note && flags.note !== true ? String(flags.note) : '',
			});
			outputResult({ ok: true, source }, asJson, (d) => {
				console.log(`Attached native source [${d.source.versionLabel}] to [${d.source.itemKey}] ${d.source.title}`);
				console.log(`  Dir: ${d.source.absSourceDir} (${d.source.mainTex}, ${d.source.svgCount} SVG)`);
			});
			return;
		}

		if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind source remove <itemKey|recordId> [--delete-files]');
			const res = removeSourceRecord(ref, { deleteFiles: Boolean(flags['delete-files']) });
			outputResult({ ok: true, ...res }, asJson, (d) => {
				console.log(`Removed source record [${d.removedRecordId}] (item ${d.itemKey})${d.filesDeleted ? ' and deleted archived files' : ' (archived files kept on disk)'}`);
			});
			return;
		}

		throw new Error(`Unknown source subcommand: ${sub}. Try: list, get, fork, attach, remove`);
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
			const rawKey = rest[0] || null;
			const useActive = Boolean(flags.active);
			const posRaw = flags['position-json'] || flags.position || null;
			let position = null;
			if (posRaw && posRaw !== true) {
				try {
					position = JSON.parse(String(posRaw));
				}
				catch (err) {
					throw new Error(`Invalid --position-json: ${err.message}`);
				}
				if (!position || typeof position !== 'object' || !Array.isArray(position.rects) || position.rects.length === 0) {
					throw new Error('--position-json must be an object with non-empty rects: [[x0, y0, x1, y1], ...]');
				}
			}
			let key = null;
			if (rawKey) {
				const trimmed = String(rawKey).trim();
				if (/^(none|null|undefined|nan)$/i.test(trimmed) || !/^[A-Z0-9]{8}$/i.test(trimmed)) {
					throw new Error(`Invalid Zotero itemKey: "${rawKey}" (expected 8-character Zotero key).`);
				}
				key = trimmed.toUpperCase();
			}
			else if (!useActive) {
				throw new Error('Usage: zmind ann add <itemKey> [--type ...] [--position-json \'...\'] (explicit <itemKey> required; pass --active only for interactive active-tab notes without --position-json)');
			}
			else if (position) {
				throw new Error('Cannot combine --active with --position-json; pass explicit <itemKey>.');
			}
			const comment = flags.comment && flags.comment !== true
				? String(flags.comment)
				: (flags.file || flags.stdin ? readTextInput(flags) : '');
			const body = {
				key,
				useActive,
				type: flags.type || 'note',
				page: flags.page ? parseInt(flags.page, 10) : 1,
				pageLabel: flags['page-label'] || null,
				color: flags.color || 'yellow',
				text: flags.text && flags.text !== true ? String(flags.text) : '',
				comment,
				tags: splitCsv(flags.tags),
			};
			if (flags['page-index'] !== undefined && flags['page-index'] !== true) {
				body.pageIndex = parseInt(flags['page-index'], 10);
			}
			if (flags['sort-index'] && flags['sort-index'] !== true) {
				body.sortIndex = String(flags['sort-index']);
			}
			if (position) body.position = position;

			const data = await apiRequest('POST', '/mind/annotations/add', { port, body });
			outputResult(data, asJson, (d) => {
				const a = d.annotation;
				const titlePart = d.targetTitle ? ` "${truncate(d.targetTitle, 60)}"` : '';
				console.log(`Created annotation [${a.key}] on [${a.parentKey}]${titlePart} p.${a.pageLabel} (${a.type}/${a.colorName})`);
			});
			return;
		}
		if (sub === 'batch-add' || sub === 'batch') {
			const rawKey = rest[0] || '';
			const trimmed = String(rawKey).trim();
			if (!trimmed || /^(none|null|undefined|nan)$/i.test(trimmed) || !/^[A-Z0-9]{8}$/i.test(trimmed)) {
				throw new Error(`Usage: zmind ann batch-add <itemKey> (--file <annotations.json> | --stdin)\nInvalid or missing Zotero itemKey: "${rawKey}"`);
			}
			const key = trimmed.toUpperCase();
			if (!flags.file && !flags.stdin) {
				throw new Error('Usage: zmind ann batch-add <itemKey> (--file <annotations.json> | --stdin)');
			}
			const rawText = readTextInput(flags);
			let parsed;
			try {
				parsed = JSON.parse(rawText);
			}
			catch (err) {
				throw new Error(`Invalid JSON input for ann batch-add: ${err.message}`);
			}
			const annotations = Array.isArray(parsed)
				? parsed
				: (Array.isArray(parsed?.annotations) ? parsed.annotations : null);
			if (!annotations || annotations.length === 0) {
				throw new Error('JSON input must be a non-empty array of annotations (or { "annotations": [...] }).');
			}
			for (let i = 0; i < annotations.length; i++) {
				const entry = annotations[i];
				const t = entry?.type || 'note';
				if (['highlight', 'underline', 'image'].includes(t)) {
					const rects = entry?.position?.rects;
					if (!Array.isArray(rects) || rects.length === 0) {
						throw new Error(`Annotation[${i}] (type=${t}) is missing non-empty position.rects.`);
					}
				}
			}
			const data = await apiRequest('POST', '/mind/annotations/batch-add', {
				port,
				body: { key, annotations },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Created ${d.count} annotations on [${d.targetKey}] "${truncate(d.targetTitle || '', 70)}":`);
				for (const a of d.annotations || []) {
					console.log(`  [${a.key}] p.${a.pageLabel} (${a.type}/${a.colorName || a.color}) ${truncate(a.text || a.comment || '', 60)}`);
				}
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
			const keys = rest.flatMap(k => String(k).split(',')).map(s => s.trim()).filter(Boolean);
			if (keys.length === 0) throw new Error('Usage: zmind ann delete <annKey> [annKey2...] [--permanent]');
			const permanent = Boolean(flags.permanent);
			if (keys.length === 1) {
				const data = await apiRequest('POST', '/mind/annotations/delete', {
					port,
					body: { key: keys[0], permanent },
				});
				outputResult(data, asJson, (d) => {
					console.log(`Deleted annotation [${d.deletedKey}] (${d.permanent ? 'permanent' : 'moved to trash'})`);
				});
				return;
			}
			const results = [];
			for (const k of keys) {
				const data = await apiRequest('POST', '/mind/annotations/delete', {
					port,
					body: { key: k, permanent },
				});
				results.push(data);
			}
			outputResult({ ok: true, count: results.length, deleted: results }, asJson, (d) => {
				console.log(`Deleted ${d.count} annotations (${permanent ? 'permanent' : 'moved to trash'}): ${results.map(r => r.deletedKey).join(', ')}`);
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
			const rawParent = rest[0] || null;
			let parentKey = null;
			if (rawParent) {
				const trimmed = String(rawParent).trim();
				if (/^(none|null|undefined|nan)$/i.test(trimmed) || !/^[A-Z0-9]{8}$/i.test(trimmed)) {
					throw new Error(`Invalid parentKey: "${rawParent}" (expected 8-character Zotero key).`);
				}
				parentKey = trimmed.toUpperCase();
			}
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
					useActive: Boolean(flags.active),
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

	if (cmd === 'graph') {
		const action = sub || 'list';
		const tryBridge = async (method, routePath, opts = {}) => {
			try {
				return await apiRequest(method, routePath, { port, ...opts });
			}
			catch (err) {
				const msg = String(err?.message || '');
				if (/ECONNREFUSED|ECONNRESET|fetch failed|Cannot reach|connect/i.test(msg)) {
					return null;
				}
				throw err;
			}
		};

		if (action === 'categories') {
			const data = (await tryBridge('GET', '/mind/graph/categories')) || { ok: true, categories: loadGraphFile().categories };
			outputResult(data, asJson, (d) => {
				for (const c of d.categories) console.log(`${c.id.padEnd(14)} ${c.label.padEnd(8)} ${c.color}  ${c.description || ''}`);
			});
			return;
		}
		if (action === 'stats') {
			let data = await tryBridge('GET', '/mind/graph/stats');
			if (!data) {
				const g = loadGraphFile();
				const nodes = new Set();
				for (const r of g.relations) { nodes.add(r.sourceKey); nodes.add(r.targetKey); }
				data = { ok: true, graphPath: getGraphPath(), totalRelations: g.relations.length, connectedNodes: nodes.size, categories: g.categories.length, updatedAt: g.updatedAt };
			}
			outputResult(data, asJson, (d) => {
				console.log(`Graph: ${d.graphPath}\nRelations: ${d.totalRelations} | Connected nodes: ${d.connectedNodes} | Categories: ${d.categories}`);
			});
			return;
		}
		if (action === 'list') {
			const query = {};
			if (flags.key) query.key = String(flags.key);
			if (flags.type) query.type = String(flags.type);
			if (flags.origin) query.origin = String(flags.origin);
			let data = await tryBridge('GET', '/mind/graph/list', { query });
			if (!data) {
				const g = loadGraphFile();
				const relations = g.relations.filter(r =>
					(!query.key || r.sourceKey === query.key || r.targetKey === query.key)
					&& (!query.type || r.type === query.type)
					&& (!query.origin || r.origin === query.origin)
				);
				data = { ok: true, graphPath: getGraphPath(), relations, categories: g.categories };
			}
			outputResult(data, asJson, (d) => {
				if (!d.relations.length) { console.log('(no relations)'); return; }
				for (const r of d.relations) {
					console.log(`[${r.id}] ${r.sourceKey} --(${r.type}${r.label ? ':' + r.label : ''})--> ${r.targetKey} [${r.origin}]${r.snippet ? `  "${r.snippet}"` : ''}`);
				}
			});
			return;
		}
		if (action === 'get') {
			const key = rest[0];
			if (!key) throw new Error('Usage: zmind graph get <itemKey> [--depth 1|2]');
			const depth = flags.depth ? parseInt(flags.depth, 10) || 1 : 1;
			let data = await tryBridge('GET', '/mind/graph/get', { query: { key, depth } });
			if (!data) {
				const g = loadGraphFile();
				const outgoing = g.relations.filter(r => r.sourceKey === key);
				const incoming = g.relations.filter(r => r.targetKey === key);
				data = { ok: true, node: { key }, outgoing, incoming, categories: g.categories };
			}
			outputResult(data, asJson, (d) => {
				console.log(`Node: [${d.node?.key || key}] ${d.node?.title || ''}`);
				console.log(`Outgoing (${d.outgoing.length}):`);
				for (const r of d.outgoing) console.log(`  --> [${r.targetKey}] ${r.target?.title || ''} (${r.type}${r.label ? ': ' + r.label : ''}) [${r.id}]`);
				console.log(`Incoming (${d.incoming.length}):`);
				for (const r of d.incoming) console.log(`  <-- [${r.sourceKey}] ${r.source?.title || ''} (${r.type}${r.label ? ': ' + r.label : ''}) [${r.id}]`);
			});
			return;
		}
		if (action === 'add') {
			const [sourceKey, targetKey] = rest;
			if (!sourceKey || !targetKey) throw new Error('Usage: zmind graph add <sourceKey> <targetKey> [--type T] [--label "..."] [--snippet "..."]');
			const body = {
				sourceKey,
				targetKey,
				type: flags.type && flags.type !== true ? String(flags.type) : 'references',
				label: flags.label && flags.label !== true ? String(flags.label) : '',
				snippet: flags.snippet && flags.snippet !== true ? String(flags.snippet) : '',
				origin: flags.origin && flags.origin !== true ? String(flags.origin) : 'cli',
			};
			let data = await tryBridge('POST', '/mind/graph/add', { body });
			if (!data) data = { ok: true, relation: addGraphRelationLocal(body) };
			outputResult(data, asJson, (d) => {
				const r = d.relation;
				console.log(`Added relation [${r.id}]: ${r.sourceKey} --(${r.type})--> ${r.targetKey}`);
			});
			return;
		}
		if (action === 'update') {
			const id = rest[0];
			if (!id) throw new Error('Usage: zmind graph update <edgeId> [--type T] [--label "..."] [--snippet "..."]');
			const body = { id };
			if (flags.type && flags.type !== true) body.type = String(flags.type);
			if (flags.label !== undefined && flags.label !== true) body.label = String(flags.label);
			if (flags.snippet !== undefined && flags.snippet !== true) body.snippet = String(flags.snippet);
			let data = await tryBridge('POST', '/mind/graph/update', { body });
			if (!data) data = { ok: true, relation: updateGraphRelationLocal(id, body) };
			outputResult(data, asJson, (d) => {
				const r = d.relation;
				console.log(`Updated relation [${r.id}]: ${r.sourceKey} --(${r.type}${r.label ? ':' + r.label : ''})--> ${r.targetKey}`);
			});
			return;
		}
		if (action === 'delete' || action === 'rm') {
			const id = rest[0];
			if (!id) throw new Error('Usage: zmind graph delete <edgeId>');
			let data = await tryBridge('POST', '/mind/graph/delete', { body: { id } });
			if (!data) data = { ok: true, deleted: deleteGraphRelationLocal(id) };
			outputResult(data, asJson, (d) => {
				console.log(`Deleted relation [${d.deleted?.id || id}]`);
			});
			return;
		}
		throw new Error(`Unknown graph subcommand: ${action}`);
	}

	if (cmd === 'plan' || cmd === 'plans') {
		const action = sub || 'list';
		const actorName = (flags.actor && flags.actor !== true)
			? String(flags.actor).trim()
			: String(process.env.ZMIND_ACTOR || 'cli').trim();
		const ifRevVal = (flags['if-rev'] !== undefined && flags['if-rev'] !== true) ? Number(flags['if-rev']) : undefined;
		const opIdVal = (flags['op-id'] && flags['op-id'] !== true) ? String(flags['op-id']).trim() : '';
		const forceOffline = Boolean(flags.offline);

		const tryBridge = async (method, routePath, opts = {}) => {
			if (forceOffline) return null;
			try {
				return await apiRequest(method, routePath, { port, ...opts });
			}
			catch (err) {
				// Only fall back to local file when Zotero is genuinely not listening (ECONNREFUSED),
				// NEVER on transient ECONNRESET / timeout / 5xx (prevents split-brain overwrite)
				if (err?.code === 'ECONNREFUSED') {
					return null;
				}
				throw err;
			}
		};

		const statusIcon = (st) => {
			if (st === 'done') return '✓';
			if (st === 'active-now') return '●';
			if (st === 'overdue') return '!';
			if (st === 'in_progress') return '◐';
			if (st === 'paused') return '⏸';
			return '○';
		};

		const formatHumanGateTag = (gate, isDone = false) => {
			if (!gate) return '';
			if (isDone) {
				if (gate === 'reading') return '[✓已读] ';
				if (gate === 'annotate') return '[✓已批注] ';
				if (gate === 'review') return '[✓已确认] ';
			}
			if (gate === 'reading') return '[📖待我阅读] ';
			if (gate === 'annotate') return '[✍️待我批注] ';
			if (gate === 'review') return '[👤待我确认] ';
			return '';
		};

		const resolveHumanFlag = () => {
			if (flags['clear-human']) return '';
			if (flags['need-annotate']) return 'annotate';
			if (flags['need-read']) return 'reading';
			if (flags['need-review']) return 'review';
			if (flags.human !== undefined && flags.human !== true) return String(flags.human).trim();
			if (flags.gate !== undefined && flags.gate !== true) return String(flags.gate).trim();
			if (flags['need-human'] !== undefined && flags['need-human'] !== true) return String(flags['need-human']).trim();
			if (flags.human === true || flags['need-human'] === true) return 'review';
			return undefined;
		};

		const formatPlanLine = (n) => {
			const st = n.time?.effectiveState || n.status || 'todo';
			const kindTag = n.kind === 'deliverable' ? '[◆产物] ' : (n.kind === 'criterion' ? '[◎标准] ' : '');
			const humanTag = formatHumanGateTag(n.humanGate || n.execution?.humanGate, st === 'done');
			const prog = n.subtreeProgress?.total > 0 ? ` (${n.subtreeProgress.done}/${n.subtreeProgress.total})` : '';
			const wtPart = n.worktree ? `  [⎇ ${n.worktree}]` : '';
			const parPart = n.parallelGroup ? `  [∥ ${n.parallelGroup}]` : '';
			const exec = n.execution;
			let depPart = '';
			if (exec?.isBlocked) {
				depPart = `  [⏳等前置: ${exec.blockedBy.map(d => d.title).join(', ')}]`;
			}
			else if (exec?.isWaitingHuman) {
				depPart = '  [👤等你处理]';
			}
			else if (exec?.isReady && exec?.dependsOn?.length > 0) {
				depPart = '  [⚡前置就绪]';
			}
			const unbPart = (exec?.unblocks?.length > 0 && st !== 'done') ? `  [→解锁${exec.unblocks.length}]` : '';
			const timePart = n.time?.hasSchedule
				? `  [${n.time.rangeLabel}${n.time.badgeText && (n.time.isActiveNow || n.time.isOverdue) ? ` · ${n.time.badgeText}` : ''}]`
				: '';
			const delivPart = n.deliverable ? `  ◆产物:${n.deliverable}` : '';
			const critPart = n.criteria ? `  ◎标准:${n.criteria}` : '';
			const docsPart = n.docs?.length
				? `  ${n.docs.map(d => `<${d.format || 'DOC'}:${d.key} ${d.title}>`).join(' ')}`
				: '';
			return `${statusIcon(st)} ${kindTag}${humanTag}${n.title}${prog}  [${n.id}]${wtPart}${parPart}${depPart}${unbPart}${timePart}${delivPart}${critPart}${docsPart}`;
		};

		const buildScheduleUpdateFromFlags = () => {
			if (flags.clear || flags['clear-time']) {
				return { schedule: { date: '', endDate: '', startTime: '', endTime: '' } };
			}
			if (flags.preset && flags.preset !== true) {
				return { schedule: buildPresetSchedule(flags.preset) };
			}
			const patch = {};
			if (flags.date !== undefined && flags.date !== true) patch.date = String(flags.date);
			if (flags['end-date'] !== undefined && flags['end-date'] !== true) patch.endDate = String(flags['end-date']);
			if (flags.start !== undefined && flags.start !== true) patch.startTime = String(flags.start);
			if (flags.end !== undefined && flags.end !== true) patch.endTime = String(flags.end);
			if (!Object.keys(patch).length) return {};
			return { schedulePatch: patch };
		};

		const buildInitialScheduleFromFlags = () => {
			const res = buildScheduleUpdateFromFlags();
			if (res.schedule) return res.schedule;
			if (!res.schedulePatch) return null;
			const next = {
				date: res.schedulePatch.date || '',
				endDate: res.schedulePatch.endDate || '',
				startTime: res.schedulePatch.startTime || '',
				endTime: res.schedulePatch.endTime || '',
			};
			if (!next.date && (next.startTime || next.endTime)) {
				const d = new Date();
				const p = x => (x < 10 ? `0${x}` : String(x));
				next.date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
			}
			return next;
		};

		if (action === 'open') {
			const data = await apiRequest('POST', '/mind/plan/open', { port, body: {} });
			outputResult(data, asJson, () => console.log('Opened 「我的计划」 board in Zotero.'));
			return;
		}
		if (action === 'close') {
			const data = await apiRequest('POST', '/mind/plan/close', { port, body: {} });
			outputResult(data, asJson, () => console.log('Closed 「我的计划」 board in Zotero.'));
			return;
		}

		if (action === 'stats') {
			let data = await tryBridge('GET', '/mind/plan/stats');
			if (!data) {
				const listed = listPlansLocal();
				data = {
					ok: true,
					planPath: listed.planPath,
					updatedAt: listed.updatedAt,
					summary: listed.summary,
					activeNodes: listed.nodes.filter(n => n.time?.isActiveNow).map(n => ({ id: n.id, title: n.title, rangeLabel: n.time.rangeLabel, badgeText: n.time.badgeText })),
					overdueNodes: listed.nodes.filter(n => n.time?.isOverdue).map(n => ({ id: n.id, title: n.title, rangeLabel: n.time.rangeLabel, badgeText: n.time.badgeText })),
				};
			}
			outputResult(data, asJson, (d) => {
				const s = d.summary;
				console.log(`Plan file: ${d.planPath}`);
				console.log(`Total: ${s.total} | Done: ${s.done} | Waiting Human: ${s.waitingHuman ?? 0} (total pending: ${s.humanPending ?? 0}) | Ready: ${s.ready ?? 0} | Blocked: ${s.blocked ?? 0} | Active now: ${s.activeNow} | Overdue: ${s.overdue} | In progress: ${s.inProgress} | Todo: ${s.todo} | Paused: ${s.paused}${s.deliverables || s.criteria ? ` | Deliverables: ${s.deliverables || 0} | Criteria: ${s.criteria || 0}` : ''}`);
				if (d.activeNodes?.length) {
					console.log('\nActive now:');
					for (const n of d.activeNodes) console.log(`  ● ${n.title} [${n.id}]  (${n.rangeLabel} · ${n.badgeText})`);
				}
				if (d.overdueNodes?.length) {
					console.log('\nOverdue:');
					for (const n of d.overdueNodes) console.log(`  ! ${n.title} [${n.id}]  (${n.rangeLabel} · ${n.badgeText})`);
				}
			});
			return;
		}

		if (action === 'reading' || action === 'pdfs' || action === 'pdf' || action === 'inbox' || action === 'human' || action === 'review' || action === 'annotate') {
			const query = {};
			if (flags.parent && flags.parent !== true) query.parent = String(flags.parent);
			else if (rest[0] && !['reading', 'annotate', 'review'].includes(rest[0].toLowerCase())) query.parent = String(rest[0]);
			let gateVal = (flags.gate && flags.gate !== true)
				? String(flags.gate)
				: (action === 'annotate' ? 'annotate' : (rest[0] && ['reading', 'annotate', 'review'].includes(rest[0].toLowerCase()) ? rest[0] : ''));
			if (gateVal) query.gate = gateVal;
			const includeUpcoming = Boolean((flags.all || flags.upcoming) && !flags['now-only']);
			if (includeUpcoming) query.includeUpcoming = 'true';

			let data = await tryBridge('GET', '/mind/plan/reading', { query });
			if (!data) {
				data = getReadingQueueLocal({
					parent: query.parent || '',
					gate: query.gate || '',
					includeUpcoming,
				});
			}

			let openedDoc = null;
			if (flags.open && data.pdfs?.length) {
				const firstNow = data.pdfs.find(p => p.canStartNow) || data.pdfs[0];
				if (firstNow?.key) {
					try {
						await apiRequest('POST', '/mind/reader/open', { port, body: { key: firstNow.key } });
						openedDoc = firstNow;
					}
					catch (_) {}
				}
			}

			outputResult(openedDoc ? { ...data, opened: openedDoc } : data, asJson, (d) => {
				console.log(`待我阅读与批注清单 · 当前待处理 ${d.readyNowCount} 项${d.upcomingCount ? ` | 未来/等前置 ${d.upcomingCount} 项` : ''} | 涉及文档 ${d.pdfCount} 份`);
				const nowPdfs = (d.pdfs || []).filter(p => p.canStartNow);
				if (nowPdfs.length) {
					console.log('\n📄 当前立即可阅读 / 批注的 PDF 与文档:');
					for (const p of nowPdfs) {
						const tag = p.gate === 'annotate' ? '✍️ 待批注' : (p.gate === 'reading' ? '📖 待阅读' : '👤 待确认');
						const unb = p.unblocks?.length ? `  → 完成后解锁 ${p.unblocks.length} 项` : '';
						console.log(`  [${tag}] [${p.key}] (${p.format}) ${p.title}`);
						console.log(`      计划: ${p.planTitle} [${p.planId}]${p.parentTitle ? ` (${p.parentTitle})` : ''}${unb}`);
						console.log(`      打开: zmind reader open ${p.key}`);
					}
				}
				if (d.readyNow?.length) {
					const noDocNow = d.readyNow.filter(item => !(item.docs && item.docs.length));
					if (noDocNow.length) {
						console.log('\n👤 当前待我处理（尚未挂载 PDF/文档）:');
						for (const item of noDocNow) console.log(`  ${formatPlanLine(item)}`);
					}
				}
				else if (!nowPdfs.length) {
					console.log('\n(当前没有立即可阅读或批注的文档)');
				}
				if (d.upcoming?.length) {
					console.log(`\n⏳ 稍后需我阅读 / 批注（等待前置产出 · ${d.upcoming.length} 项）:`);
					for (const item of d.upcoming) console.log(`  ${formatPlanLine(item)}`);
				}
				if (openedDoc) {
					console.log(`\n↗ 已在 Zotero Reader 打开: [${openedDoc.key}] ${openedDoc.title}`);
				}
			});
			return;
		}

		if (action === 'ready' || action === 'parallel' || action === 'waves' || action === 'dag') {
			const wtFlag = (flags.worktree && flags.worktree !== true) ? String(flags.worktree) : ((flags.wt && flags.wt !== true) ? String(flags.wt) : '');
			const grpFlag = (flags.parallel && flags.parallel !== true) ? String(flags.parallel) : ((flags.group && flags.group !== true) ? String(flags.group) : '');
			const query = {};
			if (flags.parent && flags.parent !== true) query.parent = String(flags.parent);
			else if (rest[0]) query.parent = String(rest[0]);
			if (wtFlag) query.worktree = wtFlag;
			if (grpFlag) query.parallelGroup = grpFlag;
			if (flags['include-containers']) query.includeContainers = 'true';

			let data = await tryBridge('GET', '/mind/plan/ready', { query });
			if (!data) {
				data = getExecutionPlanLocal({
					parent: query.parent || '',
					worktree: query.worktree || '',
					parallelGroup: query.parallelGroup || '',
					includeContainers: Boolean(flags['include-containers']),
				});
			}

			const showWaves = Boolean(flags.waves || action === 'waves' || action === 'dag' || (data.waves?.length > 1));
			outputResult(data, asJson, (d) => {
				console.log(`并行执行视图 · 等待我参与 ${d.waitingHumanCount || 0} | 可立即并行 ${d.readyCount} | 等待前置 ${d.blockedCount} | 波次 ${d.waves?.length || 0}`);
				if (d.waitingHuman?.length) {
					console.log('\n👤 等待我参与（阅读 / 批注 / 确认 · 完成后将解锁下游）:');
					for (const n of d.waitingHuman) console.log(`  ${formatPlanLine(n)}`);
				}
				if (d.worktreeConflicts?.length) {
					console.log('\n⚠️  同 Worktree 并行冲突（建议拆到独立 worktree 或加前置依赖串行）:');
					for (const c of d.worktreeConflicts) {
						console.log(`  [⎇ ${c.worktree}] ${c.count} 个就绪任务冲突: ${c.nodes.map(x => `${x.title} [${x.id}]`).join('  /  ')}`);
					}
				}
				console.log('\n⚡ 可立即并行（按 Worktree 分组）:');
				const wtEntries = Object.entries(d.byWorktree || {});
				if (!wtEntries.length) {
					console.log('  (无立即可并行自动任务)');
				}
				else {
					for (const [wt, list] of wtEntries) {
						const conflictMark = (wt !== '(未指定 worktree)' && list.length > 1) ? '  ⚠️ 同 worktree' : '';
						console.log(`  ⎇ ${wt} (${list.length})${conflictMark}`);
						for (const n of list) console.log(`    ${formatPlanLine(n)}`);
					}
				}
				const grpEntries = Object.entries(d.byParallelGroup || {});
				if (grpEntries.length) {
					console.log('\n∥ 并行组就绪汇总:');
					for (const [grp, list] of grpEntries) {
						console.log(`  ∥ ${grp} (${list.length} 就绪): ${list.map(x => `${x.title}${x.worktree ? `[⎇${x.worktree}]` : ''}`).join('  |  ')}`);
					}
				}
				if (d.blocked?.length) {
					console.log(`\n⏳ 等待前置完成 (${d.blocked.length}):`);
					for (const n of d.blocked) console.log(`  ${formatPlanLine(n)}`);
				}
				if (showWaves && d.waves?.length) {
					console.log('\n🌊 DAG 执行波次（同波次内节点彼此无依赖，可并行推进）:');
					for (const w of d.waves) {
						const tag = w.canStartNow ? '可立即并行' : (w.externallyBlocked ? '受外部/暂停前置阻塞' : '前置波次完成后解锁');
						console.log(`  Wave ${w.wave} (${w.count} · ${tag}):`);
						for (const wn of w.nodes) {
							const hg = formatHumanGateTag(wn.humanGate, wn.status === 'done');
							const wt = wn.worktree ? ` [⎇ ${wn.worktree}]` : '';
							const grp = wn.parallelGroup ? ` [∥ ${wn.parallelGroup}]` : '';
							const deps = wn.execution?.blockedBy?.length
								? `  ← 等: ${wn.execution.blockedBy.map(x => x.title).join(', ')}`
								: '';
							console.log(`    - ${hg}${wn.title} [${wn.id}]${wt}${grp}${deps}`);
						}
					}
				}
			});
			return;
		}

		if (action === 'dep' || action === 'deps' || action === 'after') {
			const depAction = (action === 'after') ? 'add' : (rest[0] || 'list');
			const depArgs = (action === 'after') ? rest : rest.slice(1);

			if (depAction === 'list' || depAction === 'ls') {
				const ref = depArgs[0];
				if (!ref) throw new Error('Usage: zmind plan dep list <planRef>');
				let data = await tryBridge('GET', '/mind/plan/get', { query: { ref } });
				if (!data) data = getPlanLocal(ref);
				const exec = data.node.execution || {};
				const out = { ok: true, id: data.node.id, title: data.node.title, execution: exec };
				outputResult(out, asJson, () => {
					console.log(`${data.node.title} [${data.node.id}] · 状态: ${exec.state || 'ready'}${data.node.worktree ? ` · ⎇ ${data.node.worktree}` : ''}${data.node.parallelGroup ? ` · ∥ ${data.node.parallelGroup}` : ''}`);
					console.log(`前置依赖 (${exec.dependsOn?.length || 0}):`);
					if (!exec.dependsOn?.length) console.log('  (无前置，可直接并行)');
					else {
						for (const dep of exec.dependsOn) {
							console.log(`  ${dep.status === 'done' ? '✓' : '⏳'} ${dep.title} [${dep.id}]${dep.worktree ? ` [⎇ ${dep.worktree}]` : ''}`);
						}
					}
					console.log(`后续解锁 (${exec.unblocks?.length || 0}):`);
					if (!exec.unblocks?.length) console.log('  (无下游依赖)');
					else {
						for (const u of exec.unblocks) {
							console.log(`  → ${u.title} [${u.id}]${u.worktree ? ` [⎇ ${u.worktree}]` : ''}`);
						}
					}
				});
				return;
			}
			if (depAction === 'add') {
				const [ref, rawDeps] = depArgs;
				if (!ref || !rawDeps) throw new Error('Usage: zmind plan dep add <planRef> <prereq1[,prereq2,...]>');
				const deps = String(rawDeps).split(',').map(s => s.trim()).filter(Boolean);
				let data = await tryBridge('POST', '/mind/plan/dep/add', { body: { ref, deps, actor: actorName, ifRev: ifRevVal } });
				if (!data) data = addPlanDepsLocal(ref, deps, { actor: actorName, ifRev: ifRevVal });
				outputResult(data, asJson, (d) => console.log(`Added prerequisite(s): ${formatPlanLine(d.node)}`));
				return;
			}
			if (depAction === 'remove' || depAction === 'rm' || depAction === 'del') {
				const [ref, rawDeps] = depArgs;
				if (!ref || !rawDeps) throw new Error('Usage: zmind plan dep remove <planRef> <prereq1[,prereq2,...]>');
				const deps = String(rawDeps).split(',').map(s => s.trim()).filter(Boolean);
				let data = await tryBridge('POST', '/mind/plan/dep/remove', { body: { ref, deps, actor: actorName, ifRev: ifRevVal } });
				if (!data) data = removePlanDepsLocal(ref, deps, { actor: actorName, ifRev: ifRevVal });
				outputResult(data, asJson, (d) => console.log(`Removed prerequisite(s): ${formatPlanLine(d.node)}`));
				return;
			}
			throw new Error(`Unknown plan dep subcommand: ${depAction}`);
		}

		if (action === 'list' || action === 'ls') {
			const query = {};
			if (flags.status && flags.status !== true) query.status = String(flags.status);
			if (flags.kind && flags.kind !== true) query.kind = String(flags.kind);
			if (flags.query && flags.query !== true) query.query = String(flags.query);
			if (flags.parent && flags.parent !== true) query.parent = String(flags.parent);
			if (flags.doc && flags.doc !== true) query.doc = String(flags.doc);
			const wtFlag = (flags.worktree && flags.worktree !== true) ? String(flags.worktree) : ((flags.wt && flags.wt !== true) ? String(flags.wt) : '');
			const grpFlag = (flags.parallel && flags.parallel !== true) ? String(flags.parallel) : ((flags.group && flags.group !== true) ? String(flags.group) : '');
			if (wtFlag) query.worktree = wtFlag;
			if (grpFlag) query.parallelGroup = grpFlag;
			if (flags.ready) query.ready = 'true';
			if (flags.blocked) query.blocked = 'true';
			if (flags.human !== undefined) query.human = flags.human === true ? 'pending' : String(flags.human);
			let data = await tryBridge('GET', '/mind/plan/list', { query });
			if (!data) data = listPlansLocal({ ...query, ready: Boolean(flags.ready), blocked: Boolean(flags.blocked) });

			outputResult(data, asJson, (d) => {
				const s = d.summary;
				console.log(`我的计划 (${s.done}/${s.total} 已完成${s.waitingHuman ? ` · 待我参与 ${s.waitingHuman}` : ''}${s.ready ? ` · 可并行 ${s.ready}` : ''}${s.blocked ? ` · 等前置 ${s.blocked}` : ''}${s.activeNow ? ` · 当前时段 ${s.activeNow}` : ''}${s.overdue ? ` · 已逾期 ${s.overdue}` : ''})`);
				if (!d.nodes.length) {
					console.log('(no plan nodes)');
					return;
				}
				const isFiltered = Boolean(query.status || query.kind || query.query || query.parent || query.doc || query.worktree || query.parallelGroup || query.human || flags.ready || flags.blocked || flags.flat);
				if (isFiltered) {
					for (const n of d.nodes) console.log(`  ${formatPlanLine(n)}`);
					return;
				}
				const byParent = new Map();
				const idSet = new Set(d.nodes.map(n => n.id));
				for (const n of d.nodes) {
					const p = n.parentId && idSet.has(n.parentId) ? n.parentId : null;
					if (!byParent.has(p)) byParent.set(p, []);
					byParent.get(p).push(n);
				}
				for (const list of byParent.values()) list.sort((a, b) => (a.order - b.order) || (a.y - b.y));
				const printBranch = (parentId, prefix = '') => {
					const kids = byParent.get(parentId) || [];
					kids.forEach((n, idx) => {
						const isLast = idx === kids.length - 1;
						const branch = parentId === null ? '' : (isLast ? '└─ ' : '├─ ');
						console.log(`${prefix}${branch}${formatPlanLine(n)}`);
						const nextPrefix = parentId === null ? '  ' : `${prefix}${isLast ? '   ' : '│  '}`;
						printBranch(n.id, nextPrefix);
					});
				};
				printBranch(null, '');
			});
			return;
		}

		if (action === 'get') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind plan get <planId|title>');
			let data = await tryBridge('GET', '/mind/plan/get', { query: { ref } });
			if (!data) data = getPlanLocal(ref);
			outputResult(data, asJson, (d) => {
				const n = d.node;
				console.log(formatPlanLine(n));
				if (d.parent) console.log(`Parent:      ${d.parent.title} [${d.parent.id}]`);
				console.log(`Kind:        ${n.kind || 'plan'} | Status: ${n.status} (effective: ${n.time?.effectiveState || n.status}, exec: ${n.execution?.state || 'ready'}) | Rev: ${n.rev || 1} (${n.updatedBy || 'ui'}) | Pos: (${n.x}, ${n.y})`);
				if (n.worktree || n.parallelGroup) {
					console.log(`Parallel:    ${n.worktree ? `worktree=${n.worktree}` : 'worktree=(unset)'}${n.parallelGroup ? ` | group=${n.parallelGroup}` : ''}`);
				}
				if (n.humanGate || n.execution?.humanGate) {
					const hg = n.humanGate || n.execution?.humanGate;
					console.log(`Human Gate:  ${formatHumanGateTag(hg, n.status === 'done').trim()} (${hg})`);
				}
				const resolvedCol = n.resolvedDocCollection?.docCollection || n.docCollection || '';
				if (resolvedCol) {
					const inh = n.resolvedDocCollection?.inherited ? ` (inherited from ${n.resolvedDocCollection.sourceTitle || n.resolvedDocCollection.sourceNodeId})` : '';
					console.log(`Collection:  ${resolvedCol}${inh}`);
				}
				if (n.execution?.dependsOn?.length) {
					console.log(`Depends on (${n.execution.dependsOn.length}): ${n.execution.dependsOn.map(dep => `${dep.status === 'done' ? '✓' : '⏳'}${dep.title} [${dep.id}]`).join(', ')}`);
				}
				if (n.execution?.unblocks?.length) {
					console.log(`Unblocks (${n.execution.unblocks.length}):   ${n.execution.unblocks.map(u => `${u.title} [${u.id}]`).join(', ')}`);
				}
				if (n.deliverable) console.log(`Deliverable: ${n.deliverable}`);
				if (n.criteria) console.log(`Criteria:    ${n.criteria}`);
				if (n.note) console.log(`Note:        ${n.note}`);
				if (n.time?.hasSchedule) {
					console.log(`Schedule:    ${n.time.rangeLabel}${n.time.badgeText ? ` (${n.time.badgeText})` : ''}`);
				}
				if (n.docs?.length) {
					console.log(`Docs (${n.docs.length}):`);
					for (const doc of n.docs) console.log(`  - [${doc.key}] (${doc.format || 'DOC'}) ${doc.title}`);
				}
				if (d.children?.length) {
					console.log(`Children (${d.children.length}):`);
					for (const c of d.children) console.log(`  - ${formatPlanLine(c)}`);
				}
			});
			return;
		}

		if (action === 'create' || action === 'add') {
			const title = rest.join(' ').trim() || (flags.title && flags.title !== true ? String(flags.title).trim() : '');
			if (!title) throw new Error('Usage: zmind plan create <title> [--parent <ref>] [--date YYYY-MM-DD] [--start HH:mm] [--end HH:mm] [--doc k1,k2]');
			const docs = flags.doc && flags.doc !== true
				? String(flags.doc).split(',').map(s => s.trim()).filter(Boolean)
				: [];
			const delivVal = (flags.deliverable && flags.deliverable !== true)
				? String(flags.deliverable)
				: ((flags.output && flags.output !== true) ? String(flags.output) : '');
			const critVal = (flags.criteria && flags.criteria !== true)
				? String(flags.criteria)
				: ((flags.dod && flags.dod !== true) ? String(flags.dod) : '');
			const rawAfter = (flags.after && flags.after !== true)
				? String(flags.after)
				: ((flags['depends-on'] && flags['depends-on'] !== true) ? String(flags['depends-on']) : '');
			const dependsOn = rawAfter ? rawAfter.split(',').map(s => s.trim()).filter(Boolean) : [];
			const parallelGroup = (flags.parallel && flags.parallel !== true)
				? String(flags.parallel).trim()
				: ((flags.group && flags.group !== true) ? String(flags.group).trim() : '');
			const worktree = (flags.worktree && flags.worktree !== true)
				? String(flags.worktree).trim()
				: ((flags.wt && flags.wt !== true) ? String(flags.wt).trim() : '');
			const humanGate = resolveHumanFlag() || '';
			const docCollection = (flags['doc-collection'] && flags['doc-collection'] !== true)
				? String(flags['doc-collection']).trim()
				: ((flags.collection && flags.collection !== true) ? String(flags.collection).trim() : '');
			const body = {
				title,
				kind: flags.kind && flags.kind !== true ? String(flags.kind) : 'plan',
				parent: flags.parent && flags.parent !== true ? String(flags.parent) : null,
				note: flags.note && flags.note !== true ? String(flags.note) : '',
				deliverable: delivVal,
				criteria: critVal,
				status: flags.status && flags.status !== true ? String(flags.status) : 'todo',
				schedule: buildInitialScheduleFromFlags(),
				docs,
				dependsOn,
				parallelGroup,
				worktree,
				humanGate,
				docCollection,
				ensureCollection: Boolean(flags['ensure-collection']),
				actor: actorName,
				opId: opIdVal || undefined,
				allowOverlap: Boolean(flags['allow-overlap'] || flags.force),
				autoShift: Boolean(flags['auto-shift']),
				enforceDailyCap: Boolean(flags['enforce-daily-cap']),
			};
			if (flags.x !== undefined && flags.x !== true) body.x = Number(flags.x);
			if (flags.y !== undefined && flags.y !== true) body.y = Number(flags.y);
			let data = await tryBridge('POST', '/mind/plan/create', { body });
			if (!data) {
				data = createPlanLocal({ ...body, docs: docs.map(k => ({ key: k, title: k, format: 'DOC' })) });
			}
			outputResult(data, asJson, (d) => {
				console.log(`Created plan: ${formatPlanLine(d.node)}`);
				if (d.scheduleCheck?.autoShifted) {
					console.log(`  ↳ Auto-shifted humanGate slot -> ${d.node.schedule.date} ${d.node.schedule.startTime}–${d.node.schedule.endTime}`);
				}
				if (d.scheduleCheck?.exceedsDailyCap) {
					console.log(`  ⚠️ ${d.scheduleCheck.date} 人工门禁累计 ${d.scheduleCheck.dailyTotalMinutes}m（超过每日建议上限 ${d.scheduleCheck.dailyCapMinutes}m）`);
				}
			});
			return;
		}

		if (action === 'update') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind plan update <ref> [--title "..."] [--status S] [--note "..."] [--append-note "..."] [--date ...] [--start ...] [--end ...] [--clear-time] [--if-rev N]');
			const body = { ref, actor: actorName };
			if (ifRevVal !== undefined) body.ifRev = ifRevVal;
			if (flags.title !== undefined && flags.title !== true) body.title = String(flags.title);
			if (flags.kind !== undefined && flags.kind !== true) body.kind = String(flags.kind);
			if (flags.note !== undefined && flags.note !== true) body.note = String(flags.note);
			if (flags['append-note'] !== undefined && flags['append-note'] !== true) body.appendNote = String(flags['append-note']);
			if (flags['clear-deliverable']) body.deliverable = '';
			else if (flags.deliverable !== undefined && flags.deliverable !== true) body.deliverable = String(flags.deliverable);
			else if (flags.output !== undefined && flags.output !== true) body.deliverable = String(flags.output);
			if (flags['clear-criteria']) body.criteria = '';
			else if (flags.criteria !== undefined && flags.criteria !== true) body.criteria = String(flags.criteria);
			else if (flags.dod !== undefined && flags.dod !== true) body.criteria = String(flags.dod);
			if (flags.status !== undefined && flags.status !== true) body.status = String(flags.status);
			if (flags.collapsed !== undefined) body.collapsed = String(flags.collapsed) !== 'false';
			if (flags['add-doc'] && flags['add-doc'] !== true) {
				body.addDocs = String(flags['add-doc']).split(',').map(s => s.trim()).filter(Boolean);
			}
			if (flags['remove-doc'] && flags['remove-doc'] !== true) {
				body.removeDocs = String(flags['remove-doc']).split(',').map(s => s.trim()).filter(Boolean);
			}
			if (flags['clear-parallel']) body.parallelGroup = '';
			else if (flags.parallel !== undefined && flags.parallel !== true) body.parallelGroup = String(flags.parallel).trim();
			else if (flags.group !== undefined && flags.group !== true) body.parallelGroup = String(flags.group).trim();
			if (flags['clear-worktree']) body.worktree = '';
			else if (flags.worktree !== undefined && flags.worktree !== true) body.worktree = String(flags.worktree).trim();
			else if (flags.wt !== undefined && flags.wt !== true) body.worktree = String(flags.wt).trim();
			const humanGatePatch = resolveHumanFlag();
			if (humanGatePatch !== undefined) body.humanGate = humanGatePatch;
			if (flags['clear-doc-collection']) body.docCollection = '';
			else if (flags['doc-collection'] !== undefined && flags['doc-collection'] !== true) body.docCollection = String(flags['doc-collection']).trim();
			else if (flags.collection !== undefined && flags.collection !== true) body.docCollection = String(flags.collection).trim();
			if (flags['ensure-collection']) body.ensureCollection = true;
			if (flags['clear-after']) {
				body.dependsOn = [];
			}
			else {
				const rawSetAfter = (flags.after && flags.after !== true)
					? String(flags.after)
					: ((flags['depends-on'] && flags['depends-on'] !== true) ? String(flags['depends-on']) : '');
				if (rawSetAfter) body.dependsOn = rawSetAfter.split(',').map(s => s.trim()).filter(Boolean);
			}
			if (flags['add-after'] && flags['add-after'] !== true) {
				body.addDependsOn = String(flags['add-after']).split(',').map(s => s.trim()).filter(Boolean);
			}
			if (flags['remove-after'] && flags['remove-after'] !== true) {
				body.removeDependsOn = String(flags['remove-after']).split(',').map(s => s.trim()).filter(Boolean);
			}
			if (flags.x !== undefined && flags.x !== true) body.x = Number(flags.x);
			if (flags.y !== undefined && flags.y !== true) body.y = Number(flags.y);

			// Server-side atomic partial schedulePatch (no GET -> POST race!)
			const schedPatch = buildScheduleUpdateFromFlags();
			Object.assign(body, schedPatch);
			if (flags['allow-overlap'] || flags.force) body.allowOverlap = true;
			if (flags['auto-shift']) body.autoShift = true;
			if (flags['enforce-daily-cap']) body.enforceDailyCap = true;
			if (flags['no-relay']) body.noAutoRelay = true;

			let data = await tryBridge('POST', '/mind/plan/update', { body });
			if (!data) data = updatePlanLocal(ref, body);
			outputResult(data, asJson, (d) => {
				console.log(`Updated plan [rev:${d.node.rev || 1}]: ${formatPlanLine(d.node)}`);
				if (d.scheduleCheck?.autoShifted) {
					console.log(`  ↳ Auto-shifted humanGate slot -> ${d.node.schedule.date} ${d.node.schedule.startTime}–${d.node.schedule.endTime}`);
				}
				if (d.scheduleCheck?.exceedsDailyCap) {
					console.log(`  ⚠️ ${d.scheduleCheck.date} 人工门禁累计 ${d.scheduleCheck.dailyTotalMinutes}m（超过每日建议上限 ${d.scheduleCheck.dailyCapMinutes}m）`);
				}
			});
			return;
		}

		if (action === 'done') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind plan done <ref> [--if-rev N] [--no-relay]');
			const body = { ref, status: 'done', actor: actorName, ifRev: ifRevVal, noAutoRelay: Boolean(flags['no-relay']) };
			let data = await tryBridge('POST', '/mind/plan/update', { body });
			if (!data) data = updatePlanLocal(ref, body);
			outputResult(data, asJson, (d) => console.log(`Completed: ${formatPlanLine(d.node)}`));
			return;
		}

		if (action === 'undone' || action === 'reopen' || action === 'todo') {
			const ref = rest[0];
			if (!ref) throw new Error(`Usage: zmind plan ${action} <ref> [--if-rev N]`);
			const body = { ref, status: 'todo', actor: actorName, ifRev: ifRevVal };
			let data = await tryBridge('POST', '/mind/plan/update', { body });
			if (!data) data = updatePlanLocal(ref, body);
			outputResult(data, asJson, (d) => console.log(`Reopened: ${formatPlanLine(d.node)}`));
			return;
		}

		if (action === 'toggle') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind plan toggle <ref> [--if-rev N] [--no-relay]');
			const body = { ref, actor: actorName, ifRev: ifRevVal, noAutoRelay: Boolean(flags['no-relay']) };
			let data = await tryBridge('POST', '/mind/plan/toggle', { body });
			if (!data) data = togglePlanDoneLocal(ref, body);
			outputResult(data, asJson, (d) => console.log(`Toggled: ${formatPlanLine(d.node)}`));
			return;
		}

		if (action === 'status') {
			const [ref, nextStatus] = rest;
			if (!ref || !nextStatus) throw new Error('Usage: zmind plan status <ref> <todo|in_progress|done|paused> [--if-rev N] [--no-relay]');
			const body = { ref, status: nextStatus, actor: actorName, ifRev: ifRevVal, noAutoRelay: Boolean(flags['no-relay']) };
			let data = await tryBridge('POST', '/mind/plan/update', { body });
			if (!data) data = updatePlanLocal(ref, body);
			outputResult(data, asJson, (d) => console.log(`Updated status: ${formatPlanLine(d.node)}`));
			return;
		}

		if (action === 'schedule' || action === 'time') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind plan schedule <ref> [--date YYYY-MM-DD] [--end-date YYYY-MM-DD] [--start HH:mm] [--end HH:mm] [--preset now1h|today|tomorrow|weekend] [--clear] [--auto-shift] [--allow-overlap|--force] [--enforce-daily-cap] [--if-rev N]');
			const schedPatch = buildScheduleUpdateFromFlags();
			if (!schedPatch.schedule && !schedPatch.schedulePatch) {
				throw new Error('Provide at least one of --date, --end-date, --start, --end, --preset, or --clear.');
			}
			const body = {
				ref,
				actor: actorName,
				ifRev: ifRevVal,
				...schedPatch,
				allowOverlap: Boolean(flags['allow-overlap'] || flags.force),
				autoShift: Boolean(flags['auto-shift']),
				enforceDailyCap: Boolean(flags['enforce-daily-cap']),
			};
			let data = await tryBridge('POST', '/mind/plan/update', { body });
			if (!data) data = updatePlanLocal(ref, body);
			outputResult(data, asJson, (d) => {
				console.log(`Scheduled: ${formatPlanLine(d.node)}`);
				if (d.scheduleCheck?.autoShifted) {
					console.log(`  ↳ Auto-shifted humanGate slot -> ${d.node.schedule.date} ${d.node.schedule.startTime}–${d.node.schedule.endTime}`);
				}
				if (d.scheduleCheck?.exceedsDailyCap) {
					console.log(`  ⚠️ ${d.scheduleCheck.date} 人工门禁累计 ${d.scheduleCheck.dailyTotalMinutes}m（超过每日建议上限 ${d.scheduleCheck.dailyCapMinutes}m）`);
				}
			});
			return;
		}

		if (action === 'schedule-check' || action === 'check-schedule' || action === 'conflicts') {
			const date = flags.date && flags.date !== true ? String(flags.date) : (rest[0] && /^\d{4}-\d{2}-\d{2}$/.test(rest[0]) ? rest[0] : '');
			const cap = flags.cap && flags.cap !== true ? Number(flags.cap) : 90;
			let data = await tryBridge('GET', '/mind/plan/schedule-check', {
				query: { date, dailyCapMinutes: String(cap) },
			});
			if (!data) data = auditHumanGateSchedulesLocal({ date, dailyCapMinutes: cap });
			outputResult(data, asJson, (d) => {
				console.log(`HumanGate Schedule Audit: ${d.activeCount} active slot(s), ${d.overlapCount} overlap(s), ${d.overloadedDays.length} day(s) > ${d.dailyCapMinutes}m`);
				for (const o of (d.overlaps || [])) {
					console.log(`  ❌ [${o.date}] ${o.a.rangeLabel}「${o.a.title}」(${o.a.id})  <-->  ${o.b.rangeLabel}「${o.b.title}」(${o.b.id})`);
				}
				for (const day of (d.overloadedDays || [])) {
					console.log(`  ⚠️ [${day.date}] ${day.count} gates, total ${day.totalMinutes}m (> ${d.dailyCapMinutes}m cap)`);
				}
			});
			return;
		}

		if (action === 'move' || action === 'reparent') {
			const ref = rest[0];
			if (!ref || (!flags.parent && !flags.root)) {
				throw new Error('Usage: zmind plan move <ref> (--parent <newParentRef> | --root) [--keep-pos] [--if-rev N]');
			}
			const body = {
				ref,
				parent: flags.parent && flags.parent !== true ? String(flags.parent) : null,
				root: Boolean(flags.root),
				keepPos: Boolean(flags['keep-pos']),
				actor: actorName,
				ifRev: ifRevVal,
			};
			let data = await tryBridge('POST', '/mind/plan/move', { body });
			if (!data) data = movePlanLocal(ref, { parent: body.parent, root: body.root, autoPosition: !body.keepPos, ifRev: ifRevVal, actor: actorName });
			outputResult(data, asJson, (d) => console.log(`Moved plan: ${formatPlanLine(d.node)}`));
			return;
		}

		if (action === 'delete' || action === 'rm') {
			const ref = rest[0];
			if (!ref) throw new Error('Usage: zmind plan delete <ref> [--keep-children] [--if-rev N]');
			const body = { ref, keepChildren: Boolean(flags['keep-children']), actor: actorName, ifRev: ifRevVal };
			let data = await tryBridge('POST', '/mind/plan/delete', { body });
			if (!data) data = deletePlanLocal(ref, { keepChildren: body.keepChildren, ifRev: ifRevVal, actor: actorName });
			outputResult(data, asJson, (d) => console.log(`Deleted ${d.count} plan node(s): ${d.deletedIds.join(', ')}`));
			return;
		}

		if (action === 'batch') {
			let rawJson = '';
			if (flags.file && flags.file !== true) rawJson = fs.readFileSync(path.resolve(flags.file), 'utf8');
			else if (flags.stdin) rawJson = fs.readFileSync(0, 'utf8');
			else if (flags.ops && flags.ops !== true) rawJson = String(flags.ops);
			else if (rest[0]) rawJson = rest.join(' ');
			if (!rawJson.trim()) throw new Error('Usage: zmind plan batch (--file ops.json | --stdin | --ops \'[...]\') [--op-id <key>] [--actor <name>]');
			const parsed = JSON.parse(rawJson);
			const ops = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.ops) ? parsed.ops : null);
			if (!ops || !ops.length) throw new Error('batch payload must be a JSON array of ops or { "ops": [...] }.');
			const body = {
				ops,
				opId: opIdVal || parsed?.opId || '',
				actor: actorName || parsed?.actor || 'cli',
				noAutoRelay: Boolean(flags['no-relay']),
			};
			let data = await tryBridge('POST', '/mind/plan/batch', { body });
			if (!data) data = applyPlanBatchLocal(body);
			outputResult(data, asJson, (d) => {
				console.log(`Batch committed (${d.count} step(s), storeRev=${d.rev}${d.replayed ? ', replayed via opId' : ''}).`);
				if (d.aliases && Object.keys(d.aliases).length) {
					console.log(`Aliases: ${Object.entries(d.aliases).map(([k, v]) => `${k}=${v}`).join(', ')}`);
				}
			});
			return;
		}

		if (action === 'doc' || action === 'docs' || action === 'link' || action === 'unlink') {
			const docAction = (action === 'link') ? 'add' : ((action === 'unlink') ? 'remove' : (rest[0] || 'list'));
			const docArgs = (action === 'link' || action === 'unlink') ? rest : rest.slice(1);

			if (docAction === 'list' || docAction === 'ls') {
				const ref = docArgs[0];
				if (!ref) throw new Error('Usage: zmind plan doc list <planRef>');
				let data = await tryBridge('GET', '/mind/plan/get', { query: { ref } });
				if (!data) data = getPlanLocal(ref);
				const out = { ok: true, id: data.node.id, title: data.node.title, docs: data.node.docs || [] };
				outputResult(out, asJson, (d) => {
					if (!d.docs.length) { console.log('(no linked documents)'); return; }
					for (const doc of d.docs) console.log(`[${doc.key}] (${doc.format || 'DOC'}) ${doc.title}`);
				});
				return;
			}
			if (docAction === 'add' || docAction === 'link') {
				const [ref, rawKeys] = docArgs;
				if (!ref || !rawKeys) throw new Error('Usage: zmind plan doc add <planRef> <itemKey[,key2,...]>');
				const keys = String(rawKeys).split(',').map(s => s.trim()).filter(Boolean);
				let data = await tryBridge('POST', '/mind/plan/doc/add', { body: { ref, keys, actor: actorName, ifRev: ifRevVal } });
				if (!data) data = attachPlanDocsLocal(ref, keys.map(k => ({ key: k, title: k, format: 'DOC' })), { actor: actorName, ifRev: ifRevVal });
				outputResult(data, asJson, (d) => console.log(`Linked docs on plan: ${formatPlanLine(d.node)}`));
				return;
			}
			if (docAction === 'remove' || docAction === 'rm' || docAction === 'unlink') {
				const [ref, key] = docArgs;
				if (!ref || !key) throw new Error('Usage: zmind plan doc remove <planRef> <itemKey>');
				let data = await tryBridge('POST', '/mind/plan/doc/remove', { body: { ref, key, actor: actorName, ifRev: ifRevVal } });
				if (!data) data = detachPlanDocLocal(ref, key, { actor: actorName, ifRev: ifRevVal });
				outputResult(data, asJson, (d) => console.log(`Unlinked [${key}] from plan: ${formatPlanLine(d.node)}`));
				return;
			}
			throw new Error(`Unknown plan doc subcommand: ${docAction}`);
		}

		if (action === 'layout') {
			let data = await tryBridge('POST', '/mind/plan/layout', { body: { actor: actorName } });
			if (!data) data = autoLayoutLocal(actorName);
			outputResult(data, asJson, (d) => console.log(`Auto-laid out ${d.count} plan node(s).`));
			return;
		}

		if (action === 'archive') {
			const sub = (rest[0] || '').toLowerCase();
			if (sub === 'list' || sub === 'ls') {
				const query = {};
				if (flags.year && flags.year !== true) query.year = String(flags.year);
				if (flags.month && flags.month !== true) query.month = String(flags.month);
				if (flags.date && flags.date !== true) query.date = String(flags.date);
				else if (rest[1] && /^\d{4}-\d{2}-\d{2}$/.test(rest[1])) query.date = rest[1];
				if (flags.rebuild) query.rebuild = 'true';

				let data = await tryBridge('GET', '/mind/plan/archive/list', { query });
				if (!data) data = listArchiveLocal({ ...query, rebuild: Boolean(flags.rebuild) });
				outputResult(data, asJson, (d) => {
					if (d.date) {
						console.log(`Archive ${d.date} (${d.count} plan node(s)) — ${d.filePath || d.relPath}`);
						if (!d.nodes?.length) { console.log('(empty)'); return; }
						for (const n of d.nodes) {
							const st = n.status === 'done' ? '[✓]' : '[ ]';
							const kind = n.kind === 'deliverable' ? '◆ ' : (n.kind === 'criterion' ? '◎ ' : '');
							const parent = n.parentTitle ? `  (隶属: ${n.parentTitle})` : '';
							console.log(`  ${st} ${kind}${n.title} [${n.id}]${parent}`);
							if (n.deliverable) console.log(`      ◆ 产物: ${n.deliverable}`);
							if (n.criteria) console.log(`      ◎ 标准: ${n.criteria}`);
							if (n.docs?.length) console.log(`      📄 ${n.docs.map(doc => `[${doc.key}] ${doc.title}`).join(', ')}`);
						}
						return;
					}
					console.log(`Archive dir: ${d.archiveDir} (total ${d.totalNodes || 0} archived node(s))`);
					if (!d.days?.length) { console.log('(no archived plans yet)'); return; }
					let lastYm = '';
					for (const day of d.days) {
						const ym = `${day.year}/${day.month}`;
						if (ym !== lastYm) {
							console.log(`\n${day.year} 年 ${parseInt(day.month, 10)} 月 (${ym}/)`);
							lastYm = ym;
						}
						console.log(`  ${day.date}.json  — ${day.count} 条 (完成 ${day.doneCount || 0})`);
					}
				});
				return;
			}

			if (sub === 'restore') {
				const dateStr = rest[1] || (flags.date && flags.date !== true ? String(flags.date) : '');
				const nodeId = rest[2] || (flags.id && flags.id !== true ? String(flags.id) : null);
				if (!dateStr) throw new Error('Usage: zmind plan archive restore <YYYY-MM-DD> [nodeId]');
				let data = await tryBridge('POST', '/mind/plan/archive/restore', { body: { date: dateStr, id: nodeId } });
				if (!data) data = restoreArchiveLocal(dateStr, nodeId);
				outputResult(data, asJson, (d) => {
					console.log(`Restored ${d.count} plan node(s) from ${d.date} back onto active canvas.`);
				});
				return;
			}

			if (sub === 'config' || sub === 'settings') {
				const body = {};
				if (flags.auto !== undefined && flags.auto !== true) {
					const v = String(flags.auto).toLowerCase();
					body.autoArchiveEnabled = !(v === 'off' || v === 'false' || v === '0');
				}
				if (flags.days !== undefined && flags.days !== true) {
					body.autoArchiveDays = Number(flags.days);
				}
				let data = await tryBridge('POST', '/mind/plan/settings', { body });
				if (!data) data = updatePlanSettingsLocal(body);
				outputResult(data, asJson, (d) => {
					const s = d.settings || {};
					console.log(`Auto-archive: ${s.autoArchiveEnabled ? 'ON' : 'OFF'} (threshold: > ${s.autoArchiveDays || 3} days)`);
					if (d.autoResult?.count > 0) {
						console.log(`Auto-archived ${d.autoResult.count} expired plan node(s) into: ${d.autoResult.files.join(', ')}`);
					}
				});
				return;
			}

			// Default: run archive (expired / done / specific node)
			const nodeRef = (flags.node && flags.node !== true)
				? String(flags.node)
				: (rest[0] && !['expired', 'run'].includes(sub) ? rest[0] : null);
			const mode = flags.done ? 'done' : (nodeRef ? 'node' : 'expired');
			const body = {
				mode,
				days: flags.days !== undefined && flags.days !== true ? Number(flags.days) : undefined,
				ref: nodeRef || undefined,
				subtree: !flags['no-subtree'],
				dryRun: Boolean(flags['dry-run']),
			};
			let data = await tryBridge('POST', '/mind/plan/archive', { body });
			if (!data) data = archivePlansLocal(body);
			outputResult(data, asJson, (d) => {
				if (!d.count) {
					console.log('No plan nodes matched for archiving.');
					return;
				}
				console.log(`${d.dryRun ? '[DRY-RUN] Would archive' : 'Archived'} ${d.count} plan node(s) into ${d.files.length} daily file(s):`);
				for (const dt of (d.dates || [])) {
					const list = d.byDate?.[dt] || [];
					console.log(`  archive/${dt.slice(0, 4)}/${dt.slice(5, 7)}/${dt}.json (${list.length})`);
					for (const item of list) console.log(`    - ${item.title} [${item.id}]`);
				}
			});
			return;
		}

		throw new Error(`Unknown plan subcommand: ${action}`);
	}

	if (cmd === 'herdr' || cmd === 'orca') {
		const action = (sub || 'status').toLowerCase();
		const buildTargetFromFlags = () => {
			const t = {};
			if (flags.env && flags.env !== true) t.env = String(flags.env);
			if (flags['repo-id'] && flags['repo-id'] !== true) t.repoId = String(flags['repo-id']);
			if (flags.repo && flags.repo !== true) {
				const rv = String(flags.repo);
				if (/^(w[0-9A-Za-z]+|[0-9a-f-]{20,})$/i.test(rv)) t.repoId = rv;
				else t.repoName = rv;
			}
			if (flags['worktree-path'] && flags['worktree-path'] !== true) t.worktreePath = String(flags['worktree-path']);
			if (flags.agent && flags.agent !== true) t.agent = String(flags.agent);
			if (flags.model !== undefined && flags.model !== true) t.model = String(flags.model);
			if (flags.effort !== undefined && flags.effort !== true) t.effort = String(flags.effort);
			if (flags.surface && flags.surface !== true) t.surface = String(flags.surface);
			return t;
		};

		if (action === 'envs' || action === 'health') {
			const data = await apiRequest('GET', '/mind/herdr/health', { port });
			outputResult(data, asJson, (d) => {
				console.log(`Herdr CLI: ${d.herdrBin || d.orcaBin} (${d.ok ? `OK, ${d.latencyMs}ms` : `ERR: ${d.error}`})`);
				for (const e of (d.environments || [])) {
					console.log(`  - [${e.name}] ${e.kind} ${e.endpoint || ''}`);
				}
			});
			return;
		}

		if (action === 'config') {
			const cAct = (rest[0] || '').toLowerCase();
			const parseBoolFlag = (v) => {
				const s = String(v).trim().toLowerCase();
				return !(s === 'off' || s === 'false' || s === '0' || s === 'no');
			};
			const hasSetFlags = flags['auto-relay'] !== undefined
				|| flags['max-relay'] !== undefined
				|| flags['notify-gate'] !== undefined
				|| flags['click-mode'] !== undefined
				|| flags['focus-on-launch'] !== undefined
				|| flags['auto-close-hours'] !== undefined
				|| flags['stickiness-days'] !== undefined
				|| flags['pdf-protect-hours'] !== undefined
				|| flags['orphan-reclaim-hours'] !== undefined
				|| flags['worktree-auto-prune'] !== undefined;
			if (cAct === 'set' || hasSetFlags) {
				const patch = {};
				const ui = {};
				const autoRelay = {};
				if (flags['click-mode'] && flags['click-mode'] !== true) ui.clickMode = String(flags['click-mode']);
				if (flags['focus-on-launch'] !== undefined) ui.focusOrcaOnLaunch = parseBoolFlag(flags['focus-on-launch']);
				if (flags['auto-close-hours'] !== undefined && flags['auto-close-hours'] !== true) ui.autoCloseTabHours = Number(flags['auto-close-hours']);
				if (flags['stickiness-days'] !== undefined && flags['stickiness-days'] !== true) ui.sessionStickinessDays = Number(flags['stickiness-days']);
				if (flags['pdf-protect-hours'] !== undefined && flags['pdf-protect-hours'] !== true) ui.pdfProtectHours = Number(flags['pdf-protect-hours']);
				if (flags['orphan-reclaim-hours'] !== undefined && flags['orphan-reclaim-hours'] !== true) ui.orphanPdfReclaimHours = Number(flags['orphan-reclaim-hours']);
				if (flags['worktree-auto-prune'] !== undefined) ui.worktreeAutoPrune = parseBoolFlag(flags['worktree-auto-prune']);
				if (Object.keys(ui).length) patch.ui = ui;
				if (flags['auto-relay'] !== undefined) autoRelay.enabled = parseBoolFlag(flags['auto-relay']);
				if (flags['max-relay'] !== undefined && flags['max-relay'] !== true) autoRelay.maxConcurrentDispatch = Number(flags['max-relay']);
				if (flags['notify-gate'] !== undefined) autoRelay.notifyOnHumanGate = parseBoolFlag(flags['notify-gate']);
				if (Object.keys(autoRelay).length) patch.autoRelay = autoRelay;
				const data = await apiRequest('POST', '/mind/herdr/config', { port, body: patch });
				outputResult(data, asJson, (d) => console.log(JSON.stringify(d.config, null, 2)));
				return;
			}
			const data = await apiRequest('GET', '/mind/herdr/config', { port });
			outputResult(data, asJson, (d) => console.log(JSON.stringify(d.config, null, 2)));
			return;
		}

		if (action === 'bindings') {
			const scope = (flags.scope && flags.scope !== true) ? String(flags.scope) : (rest[0] || '');
			const data = await apiRequest('GET', '/mind/herdr/bindings', { port, query: { scope } });
			outputResult(data, asJson, (d) => {
				if (d.plans) {
					console.log(`Plan Node Bindings (${d.plans.length}):`);
					for (const p of d.plans) {
						console.log(`  [${p.id}] ${p.title} -> ${p.target.env || '-'}/${p.target.repoName || p.target.worktreePath || '-'}${p.target.model ? ` (${p.target.model}/${p.target.effort || '-'})` : ''}`);
					}
				}
				if (d.collections) {
					const entries = Object.entries(d.collections);
					console.log(`Collection Bindings (${entries.length}):`);
					for (const [k, v] of entries) {
						console.log(`  [${k}] -> ${v.env || '-'}/${v.repoName || v.worktreePath || '-'}${v.model ? ` (${v.model}/${v.effort || '-'})` : ''}`);
					}
				}
				if (d.series && Object.keys(d.series).length) {
					console.log(`Series Bindings (${Object.keys(d.series).length}):`);
					for (const [k, v] of Object.entries(d.series)) {
						console.log(`  [${k}] -> ${v.env || '-'}/${v.repoName || v.worktreePath || '-'}`);
					}
				}
				if (d.items && Object.keys(d.items).length) {
					console.log(`Item Bindings (${Object.keys(d.items).length}):`);
					for (const [k, v] of Object.entries(d.items)) {
						console.log(`  [${k}] -> ${v.env || '-'}/${v.repoName || v.worktreePath || '-'}`);
					}
				}
				if (d.presets) {
					console.log(`Presets (${Object.keys(d.presets).length}):`);
					for (const [k, v] of Object.entries(d.presets)) {
						console.log(`  [${k}] -> agent=${v.agent || 'default'} model=${v.model || 'default'} effort=${v.effort || 'default'}`);
					}
				}
			});
			return;
		}

		if (action === 'relay' || action === 'auto-relay') {
			const rAct = (rest[0] || 'status').toLowerCase();
			if (rAct === 'on' || rAct === 'enable' || rAct === 'off' || rAct === 'disable') {
				const enabled = rAct === 'on' || rAct === 'enable';
				const data = await apiRequest('POST', '/mind/herdr/relay', { port, body: { enabled } });
				outputResult(data, asJson, (d) => console.log(`Auto-Relay: ${d.config?.enabled ? 'ON' : 'OFF'} (maxConcurrentDispatch=${d.config?.maxConcurrentDispatch || 6})`));
				return;
			}
			if (rAct === 'run' || rAct === 'trigger') {
				const planId = rest[1] || (flags.plan && flags.plan !== true ? String(flags.plan) : '');
				if (!planId) throw new Error('Usage: zmind herdr relay run <planId> [--dry-run]');
				const data = await apiRequest('POST', '/mind/herdr/relay', {
					port,
					body: { planId, dryRun: Boolean(flags['dry-run']) },
				});
				outputResult(data, asJson, (d) => {
					console.log(`Auto-Relay (${d.dryRun ? 'dry-run' : d.reason}): dispatched=${d.dispatched?.length || 0}, stoppedAtGates=${d.stoppedAtGates?.length || 0}, skippedConflicts=${d.skippedConflicts?.length || 0}`);
					for (const x of (d.dispatched || [])) console.log(`  ▶ [${x.planId}] ${x.title}${x.runId ? ` (${x.runId})` : ''}`);
					for (const g of (d.stoppedAtGates || [])) console.log(`  🚧 [humanGate:${g.humanGate}] [${g.id}] ${g.title}`);
					for (const c of (d.skippedConflicts || [])) console.log(`  ⚠️ [skipped:${c.reason}] [${c.id}] ${c.title} (${c.worktree || '-'})`);
				});
				return;
			}
			const limit = flags.limit && flags.limit !== true ? String(flags.limit) : '20';
			const data = await apiRequest('GET', '/mind/herdr/relay', { port, query: { limit } });
			outputResult(data, asJson, (d) => {
				console.log(`Auto-Relay: ${d.config?.enabled ? 'ON' : 'OFF'} (maxConcurrent=${d.config?.maxConcurrentDispatch || 6}, notifyGate=${d.config?.notifyOnHumanGate !== false ? 'ON' : 'OFF'})`);
				if (!d.history?.length) {
					console.log('  (no relay events yet)');
					return;
				}
				for (const h of d.history) {
					console.log(`  [${h.ts}] ${h.reason} | trigger=${(h.triggerPlanIds || []).join(',')} | dispatched=${h.dispatched?.length || 0} | gates=${h.stoppedAtGates?.length || 0} | conflicts=${h.skippedConflicts?.length || 0}`);
				}
			});
			return;
		}

		if (action === 'sessions') {
			const data = await apiRequest('GET', '/mind/herdr/sessions', { port });
			outputResult(data, asJson, (d) => {
				const entries = Object.values(d.sessions?.entries || {});
				console.log(`Sticky Herdr Sessions (TTL ${d.sessions?.ttlDays || 7}d): ${entries.length} active`);
				for (const e of entries) {
					console.log(`  [${e.bindingKey}] ${e.env}/${e.repoName || '-'} | ${e.title || e.paneId || e.orcaSessionId} (reused ${e.reuseCount || 0}x, exp ${e.expiresAt?.slice(0, 10) || '-'})`);
				}
			});
			return;
		}

		if (action === 'wave') {
			const parentId = rest[0] || (flags.parent && flags.parent !== true ? String(flags.parent) : null);
			const body = {
				parentId,
				dryRun: Boolean(flags['dry-run']),
				note: flags.note && flags.note !== true ? String(flags.note) : '',
			};
			const data = await apiRequest('POST', '/mind/herdr/wave', { port, body });
			outputResult(data, asJson, (d) => {
				if (d.dryRun) {
					console.log(`Wave Dry-Run: ${d.candidates?.length || 0} ready, ${d.waitingHuman?.length || 0} humanGate, ${d.skippedConflicts?.length || 0} conflict(s)`);
					for (const c of (d.candidates || [])) console.log(`  ▶ [${c.id}] ${c.title}${c.worktree ? ` (wt:${c.worktree})` : ''}`);
					for (const g of (d.waitingHuman || [])) console.log(`  🚧 [${g.id}] ${g.title}`);
					return;
				}
				console.log(`Wave Dispatched: ${d.dispatched?.length || 0} launched, ${d.waitingHuman?.length || 0} humanGate, ${d.skippedConflicts?.length || 0} conflict(s)`);
				for (const x of (d.dispatched || [])) console.log(`  ▶ [${x.planId}] ${x.title} -> ${x.env}/${x.repoName || '-'} (${x.runId})`);
			});
			return;
		}

		if (action === 'projects' || action === 'repos' || action === 'workspaces' || action === 'discover') {
			const env = (flags.env && flags.env !== true) ? String(flags.env) : (rest[0] || '1002');
			const data = await apiRequest('GET', '/mind/herdr/discovery', {
				port,
				query: { env, refresh: flags.refresh ? '1' : '' },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Herdr Environment [${d.env}] — ${(d.repos || []).length} workspaces, ${(d.worktrees || []).length} worktrees, ${(d.agents || []).length} agents:`);
				for (const r of (d.repos || [])) {
					console.log(`  [ws] ${r.name} (${r.kind})  ${r.path}  id=${r.id}`);
				}
				if (d.agents?.length) {
					console.log(`  Agents: ${d.agents.map(a => a.id).join(', ')}`);
				}
			});
			return;
		}

		if (action === 'models') {
			const env = (flags.env && flags.env !== true) ? String(flags.env) : (rest[0] || '1002');
			const agent = (flags.agent && flags.agent !== true) ? String(flags.agent) : '';
			const data = await apiRequest('GET', '/mind/herdr/models', {
				port,
				query: { env, agent, refresh: flags.refresh ? '1' : '' },
			});
			outputResult(data, asJson, (d) => {
				console.log(`Herdr Models [${d.env}] (${d.cached ? 'cached' : 'live'}, fetched ${d.fetchedAt || 'now'}):`);
				for (const a of (d.agents || [])) {
					if (a.error) {
						console.log(`  ${a.agent}: (error: ${a.error})`);
						continue;
					}
					console.log(`  ${a.agent}:`);
					for (const m of (a.models || [])) {
						const efs = (m.efforts || []).map(x => x.value).join('/');
						console.log(`    - ${m.id}${m.isDefault ? ' [default]' : ''} (${m.label})${efs ? `  efforts: ${efs}` : ''}`);
					}
				}
			});
			return;
		}

		if (action === 'bind') {
			const scope = rest[0];
			const ref = rest[1] || '';
			if (!scope) throw new Error('Usage: zmind herdr bind <collection|plan|doc|preset|defaults> [ref] [--env 1002] [--repo name] [--agent a] [--model m] [--effort lvl]');
			const target = buildTargetFromFlags();
			const data = await apiRequest('POST', '/mind/herdr/bind', { port, body: { scope, ref, target } });
			outputResult(data, asJson, (d) => {
				console.log(`Bound [${d.scope}] ${d.ref || 'defaults'} -> ${JSON.stringify(d.target || d.defaults)}`);
			});
			return;
		}

		if (action === 'unbind') {
			const scope = rest[0];
			const ref = rest[1] || '';
			if (!scope || !ref) throw new Error('Usage: zmind herdr unbind <collection|plan|doc> <ref>');
			const data = await apiRequest('POST', '/mind/herdr/unbind', { port, body: { scope, ref } });
			outputResult(data, asJson, (d) => console.log(`Unbound [${d.scope}] ${d.ref}`));
			return;
		}

		if (action === 'resolve') {
			const ref = rest[0] || '';
			const isPlan = Boolean(flags.plan) || /^plan_/i.test(ref);
			const query = {
				docKey: isPlan ? '' : (flags.doc && flags.doc !== true ? String(flags.doc) : ref),
				planId: isPlan ? (flags.plan && flags.plan !== true ? String(flags.plan) : ref) : '',
				preset: flags.preset && flags.preset !== true ? String(flags.preset) : '',
			};
			const data = await apiRequest('GET', '/mind/herdr/resolve', { port, query });
			outputResult(data, asJson, (d) => {
				console.log(`Resolved [${d.tier}] ${d.reason}`);
				console.log(`  Target : ${d.target.env} / ${d.target.repoName || d.target.worktreePath} (ws=${d.target.repoId || '-'})`);
				console.log(`  Runtime: agent=${d.target.agent} surface=${d.target.surface} model=${d.target.model || 'default'} effort=${d.target.effort || 'default'}`);
				if (d.linkedPlan) console.log(`  Plan   : [${d.linkedPlan.id}] ${d.linkedPlan.title}`);
			});
			return;
		}

		if (action === 'trigger' || action === 'run' || action === 'launch') {
			const ref = rest[0] || '';
			const isPlan = Boolean(flags.plan && flags.plan === true) || /^plan_/i.test(ref);
			const docKey = !isPlan ? (flags.doc && flags.doc !== true ? String(flags.doc) : ref) : (flags.doc && flags.doc !== true ? String(flags.doc) : '');
			const planId = isPlan ? ref : (flags.plan && flags.plan !== true ? String(flags.plan) : '');
			const preset = flags.preset && flags.preset !== true ? String(flags.preset) : (planId && !docKey ? 'plan-execute' : 'pdf-revise');
			const body = {
				kind: planId && !docKey ? 'plan' : 'doc',
				docKey,
				planId,
				preset,
				target: buildTargetFromFlags(),
				title: flags.title && flags.title !== true ? String(flags.title) : '',
				note: flags.note && flags.note !== true ? String(flags.note) : '',
				focus: Boolean(flags.focus),
				forceNew: Boolean(flags.force),
				autoCloseGate: Boolean(flags['auto-close-gate']),
			};
			const data = await apiRequest('POST', '/mind/herdr/trigger', { port, body });
			outputResult(data, asJson, (d) => {
				const r = d.run;
				console.log(`Triggered [${r.runId}] -> ${r.env} / ${r.repoName || r.worktreePath}`);
				console.log(`  Title  : ${r.title}`);
				console.log(`  Runtime: ${r.agent} · ${r.model || 'default'} (${r.effort || 'default'}) · preset=${r.preset}`);
			});
			return;
		}

		if (action === 'status' || action === 'runs' || action === 'list') {
			const ref = rest[0] || (flags.ref && flags.ref !== true ? String(flags.ref) : '');
			const activeOnly = !ref && !flags.all && action === 'status';
			const limit = flags.limit && flags.limit !== true ? String(flags.limit) : '30';
			const data = await apiRequest('GET', '/mind/herdr/runs', {
				port,
				query: { activeOnly: activeOnly ? '1' : '', ref, limit },
			});
			outputResult(data, asJson, (d) => {
				if (!d.runs?.length) {
					console.log(activeOnly ? 'No active Herdr runs.' : 'No Herdr runs recorded.');
					return;
				}
				for (const r of d.runs) {
					console.log(`[${r.state}] ${r.runId} | ${r.env}/${r.repoName || '-'} | ${r.title} (${r.preset}${r.model ? `, ${r.model}/${r.effort || '-'}` : ''})`);
					if (r.error) console.log(`    error: ${r.error}`);
					else if (r.lastMessage) console.log(`    last : ${r.lastMessage.replace(/\s+/g, ' ').slice(0, 120)}`);
				}
			});
			return;
		}

		if (action === 'send') {
			const runId = rest[0];
			const text = rest.slice(1).join(' ').trim() || (flags.text && flags.text !== true ? String(flags.text) : '');
			if (!runId || !text) throw new Error('Usage: zmind herdr send <runId> "<message>" [--now]');
			const data = await apiRequest('POST', '/mind/herdr/send', { port, body: { runId, text, now: Boolean(flags.now) } });
			outputResult(data, asJson, (d) => console.log(`Sent message to [${d.run.runId}] (${d.run.state})`));
			return;
		}

		if (action === 'read') {
			const runId = rest[0];
			if (!runId) throw new Error('Usage: zmind herdr read <runId> [--limit 10]');
			const limit = flags.limit && flags.limit !== true ? String(flags.limit) : '10';
			const data = await apiRequest('GET', '/mind/herdr/read', { port, query: { runId, limit } });
			outputResult(data, asJson, (d) => {
				if (d.text) console.log(d.text);
				else if (d.rawText) console.log(d.rawText);
				else console.log(JSON.stringify(d.data, null, 2));
			});
			return;
		}

		if (action === 'radar-sync') {
			const cardId = rest[0] || flags.id || '';
			if (!cardId) throw new Error('Usage: zmind card radar-sync <cardId>');
			const data = await apiRequest('POST', '/mind/cards/radar-sync', { port, body: { cardId } });
			outputResult(data, asJson, (d) => {
				console.log(`已同步雷达状态：${d.card?.title || cardId} -> ${d.card?.radar?.syncNote || d.card?.radar?.stage || ''}`);
			});
			return;
		}
		if (action === 'boss-send') {
			const cardId = rest[0] || flags.id || '';
			const message = (flags.text && flags.text !== true) ? String(flags.text) : ((flags.message && flags.message !== true) ? String(flags.message) : '');
			if (!cardId || !message) throw new Error('Usage: zmind card boss-send <cardId> --text "<你的话术>" [--dry-run]');
			const data = await apiRequest('POST', '/mind/cards/boss-send', {
				port,
				body: { cardId, message, dryRun: Boolean(flags['dry-run']) },
			});
			outputResult(data, asJson, (d) => {
				console.log(d.dryRun ? `Boss 干跑检查通过：opp=${d.oppId} action=${d.bossAction}` : `Boss 发送结果 ok=${d.ok}: ${d.error || d.card?.radar?.syncNote || ''}`);
			});
			return;
		}

		if (action === 'sync') {
			const body = {
				env: flags.env && flags.env !== true ? String(flags.env) : null,
				runId: rest[0] || (flags.runId && flags.runId !== true ? String(flags.runId) : null),
			};
			const data = await apiRequest('POST', '/mind/herdr/sync', { port, body });
			outputResult(data, asJson, (d) => console.log(`Synced ${d.checked} run(s), ${d.changedCount} changed.`));
			return;
		}

		if (action === 'prompt' || action === 'prompts') {
			const pAct = (rest[0] || 'list').toLowerCase();
			if (pAct === 'list') {
				const data = await apiRequest('GET', '/mind/herdr/prompts', { port });
				outputResult(data, asJson, (d) => {
					for (const p of (d.prompts || [])) {
						console.log(`  - ${p.id} (${p.label})${p.modified ? ' [customized]' : ''}  ${p.path}`);
					}
				});
				return;
			}
			if (pAct === 'get') {
				const id = rest[1] || 'pdf-revise';
				const data = await apiRequest('GET', '/mind/herdr/prompts', { port, query: { id } });
				outputResult(data, asJson, (d) => console.log(d.content));
				return;
			}
			if (pAct === 'set') {
				const id = rest[1];
				if (!id) throw new Error('Usage: zmind herdr prompt set <presetId> (--file <path> | --content "...")');
				let content = '';
				if (flags.file && flags.file !== true) {
					content = fs.readFileSync(path.resolve(String(flags.file)), 'utf8');
				}
				else if (flags.content && flags.content !== true) {
					content = String(flags.content);
				}
				else {
					throw new Error('Provide --file <path> or --content "..."');
				}
				const data = await apiRequest('POST', '/mind/herdr/prompts', { port, body: { id, content } });
				outputResult(data, asJson, (d) => console.log(`Updated prompt [${d.id}] -> ${d.path} (${d.length} chars)`));
				return;
			}
			throw new Error(`Unknown prompt subcommand: ${pAct}`);
		}

		if (action === 'motion-reject') {
			const planId = rest[0] || (flags.plan && flags.plan !== true ? String(flags.plan) : '');
			const docKey = flags.doc && flags.doc !== true ? String(flags.doc) : '';
			if (!planId && !docKey) {
				throw new Error('Usage: zmind herdr motion-reject <planId> [--doc <key>] [--note "..."] [--dry-run] [--no-dispatch]');
			}
			const data = await apiRequest('POST', '/mind/herdr/motion-reject', {
				port,
				body: {
					planId,
					docKey,
					note: flags.note && flags.note !== true ? String(flags.note) : '',
					dryRun: Boolean(flags['dry-run']),
					dispatch: !flags['no-dispatch'],
				},
			});
			outputResult(data, asJson, (d) => {
				if (d.dryRun) {
					console.log(`[dry-run] Video reject v${d.fromVersion} -> v${d.toVersion}: edit="${d.editTitle}", gate="${d.nextGateTitle}", rewire=${(d.rewireDownstreamIds || []).length}`);
					return;
				}
				console.log(`Rejected v${d.fromVersion} [${d.rejectedGateId}] -> derived v${d.toVersion}:`);
				console.log(`  Edit Node : [${d.editNode?.id}] ${d.editNode?.title}`);
				console.log(`  Gate Node : [${d.nextGateNode?.id}] ${d.nextGateNode?.title} (${d.nextGateNode?.schedule?.date || ''} ${d.nextGateNode?.schedule?.startTime || ''}-${d.nextGateNode?.schedule?.endTime || ''})`);
				if (d.rewiredIds?.length) console.log(`  Rewired   : ${d.rewiredIds.join(', ')}`);
				if (d.run) console.log(`  Herdr Run : [${d.run.runId}] -> ${d.run.env}/${d.run.repoName || ''}`);
			});
			return;
		}

		if (action === 'gc' || action === 'prune') {
			const runLive = Boolean(flags.run && !flags['dry-run']);
			const body = {
				dryRun: !runLive,
				run: runLive,
				includeWorktrees: !flags['tabs-only'],
				includeTabs: !flags['worktrees-only'],
				includeUntrackedWorktrees: Boolean(flags['include-untracked']),
			};
			const data = await apiRequest('POST', '/mind/herdr/gc', { port, body });
			outputResult(data, asJson, (d) => {
				const mode = d.dryRun ? '预览（--dry-run，未执行改动；加 --run 立即执行）' : '已执行';
				console.log(`🧹 Herdr 生命周期回收 · ${mode}`);
				console.log(`   策略：PDF 绝对保护 ${d.policy?.pdfProtectHours}h · 孤立 PDF 兜底 ${d.policy?.orphanPdfReclaimHours}h · 执行卡冷却 ${d.policy?.planExecCooldownHours}h · Worktree 自动回收=${d.policy?.worktreeAutoPrune ? '开' : '关'}`);
				const wt = d.worktrees || {};
				console.log(`\nWorktree：可回收 ${wt.eligible?.length || 0} · 已移除 ${wt.removed?.length || 0} · 脏文件拦截 ${wt.dirtyBlocked?.length || 0} · 活跃跳过 ${wt.activeSkipped?.length || 0} · 无活跃 Plan 候选 ${wt.untrackedCandidates?.length || 0}`);
				for (const x of (wt.removed || [])) console.log(`  [✓ 已移除] ${x.env}/${x.worktreeSlug} (branch=${x.branchDeleteOutcome || '-'})`);
				for (const x of (d.dryRun ? (wt.eligible || []) : [])) console.log(`  [→ 可安全移除] ${x.env}/${x.worktreeSlug} (${x.branch}) ← 关联 Plan 均已 done`);
				for (const x of (wt.dirtyBlocked || [])) console.log(`  [⚠ 未提交拦截] ${x.env}/${x.worktreeSlug} — ${x.reason}`);
				for (const x of (wt.untrackedCandidates || [])) console.log(`  [? 历史/手工] ${x.env}/${x.worktreeSlug} (${x.branch}) — ${x.reason}`);
				const tb = d.tabs || {};
				console.log(`\nAgent Tab：24h 保护中 ${tb.protected24h?.length || 0} · 可回收 ${tb.eligible?.length || 0} · 已关 ${tb.closed?.length || 0} · 已软回收 ${tb.softReclaimed?.length || 0} · 运行顺延 ${tb.deferredWorking?.length || 0}`);
				for (const x of (tb.protected24h || []).slice(0, 8)) console.log(`  [🛡 24h保护] ${x.env} | ${x.title} (剩余 ~${x.remainingProtectHours}h)`);
				for (const x of (d.dryRun ? (tb.eligible || []) : [])) console.log(`  [→ 可回收] ${x.env} | ${x.title} — ${x.reason}`);
				for (const x of (tb.closed || [])) console.log(`  [✓ 已关闭] ${x.env} | ${x.title} — ${x.reason}`);
				for (const x of (tb.softReclaimed || [])) console.log(`  [✓ 已软回收] ${x.title} — ${x.reason}`);
			});
			return;
		}

		if (action === 'memory' || action === 'carryover') {
			const key = rest[0] || '';
			const data = await apiRequest('GET', '/mind/herdr/memory', { port, query: key ? { key } : null });
			outputResult(data, asJson, (d) => {
				if (key) {
					if (!d.found && !d.carryoverPreview) {
						console.log(`[${key}] 暂无跨会话修订记忆`);
						return;
					}
					console.log(`📚 跨 Tab 修订记忆 [${key}]：`);
					if (d.carryoverPreview) console.log(d.carryoverPreview);
					return;
				}
				console.log(`📚 跨 Tab 修订记忆库：共 ${d.count || 0} 篇文档`);
				for (const s of (d.series || []).slice(0, 20)) {
					console.log(`  [${s.docKey || '-'}] ${s.title || s.seriesId} · ${s.rounds?.length || 0} 轮 (更新 ${String(s.updatedAt || '').slice(0, 16)})`);
				}
			});
			return;
		}

		if (action === 'waiting') {
			const wAct = String(rest[0] || '').trim().toLowerCase();
			if (wAct === 'add' || wAct === 'push') {
				const targetRef = rest[1] || (flags.doc && flags.doc !== true ? String(flags.doc) : '') || (flags.plan && flags.plan !== true ? String(flags.plan) : '');
				if (!targetRef) {
					throw new Error('Usage: zmind herdr waiting add <docKey|planId> [--bucket review|annotate|reading] [--note "..."]');
				}
				const data = await apiRequest('POST', '/mind/herdr/waiting/add', {
					port,
					body: {
						ref: targetRef,
						docKey: flags.doc && flags.doc !== true ? String(flags.doc) : '',
						planId: flags.plan && flags.plan !== true ? String(flags.plan) : '',
						bucket: flags.bucket && flags.bucket !== true ? String(flags.bucket) : 'review',
						note: flags.note && flags.note !== true ? String(flags.note) : '',
					},
				});
				outputResult(data, asJson, (d) => {
					console.log(`已放回「等待处理」顶部：[${d.bucket}] ${d.title}${d.docKey ? ` (${d.docKey})` : ''}${d.planId ? ` [${d.planId}]` : ''}`);
				});
				return;
			}
			const data = await apiRequest('GET', '/mind/herdr/waiting', { port });
			outputResult(data, asJson, (d) => {
				console.log(`等待处理队列（仅今日与过期）：共 ${d.counts.total} 项（批注 ${d.counts.annotate} · 阅读 ${d.counts.reading} · 确认 ${d.counts.review} · Agent ${d.counts.agent}）`);
				for (const item of (d.items || [])) {
					const tag = item.justRevised ? '✨ ' : '';
					console.log(`  [${item.bucketLabel}] ${tag}${item.title}${item.scheduleLabel ? ` — ${item.scheduleLabel}` : ''}`);
				}
			});
			return;
		}

		throw new Error(`Unknown herdr subcommand: ${action}. Run "zmind --help" for usage.`);
	}

	// ---- card (Native Multi-Surface Interactive Cards) ----
	if (cmd === 'card' || cmd === 'cards') {
		const action = String(sub || 'list').toLowerCase();
		const kindIconMap = {
			'pr-launch': '⚡ PR 发射卡',
			decision: '🧭 方案拍板卡',
			'lead-outreach': '🎯 机会建联卡',
			'content-soul': '✍️ 灵魂创作卡',
			'publish-preview': '🚀 多平台终审卡',
			'daily-brief': '⚡ 每日作战卡',
		};

		if (action === 'list' || action === 'ls') {
			const query = {};
			if (flags.kind && flags.kind !== true) query.kind = String(flags.kind);
			if (flags.status && flags.status !== true) query.status = String(flags.status);
			if (flags.plan && flags.plan !== true) query.planId = String(flags.plan);
			const data = await apiRequest('GET', '/mind/cards', { port, query });
			outputResult(data, asJson, (d) => {
				console.log(`交互卡片共 ${d.count || 0} 张（目录：${d.cardsDir || '~/Zotero/mind-plan/cards'}）`);
				for (const c of (d.cards || [])) {
					const kLabel = kindIconMap[c.kind] || c.kind;
					console.log(`  [${c.status}] ${kLabel}  ${c.title}  (${c.id})${c.planId ? ` ← plan:${c.planId}` : ''}`);
				}
			});
			return;
		}

		if (action === 'get' || action === 'show') {
			const cardId = rest[0];
			if (!cardId) throw new Error('Usage: zmind card get <cardId>');
			const data = await apiRequest('GET', `/mind/cards/${encodeURIComponent(cardId)}`, { port });
			outputResult(data, asJson, (d) => {
				const c = d.card;
				console.log(`${kindIconMap[c.kind] || c.kind}  ${c.title}  [${c.status}]`);
				console.log(`  ID: ${c.id}${c.planId ? ` | Plan: ${c.planId}` : ''}`);
				if (c.subtitle) console.log(`  副标题: ${c.subtitle}`);
				if (c.summary) console.log(`  摘要: ${c.summary}`);
				if (c.options?.length) {
					console.log(`  选项: ${c.options.map(o => `${o.id}:${o.label}${o.recommended ? '(推荐)' : ''}`).join(' | ')}`);
				}
				if (c.actions?.length) {
					console.log(`  动作: ${c.actions.map(a => `${a.id}(${a.label})`).join(' · ')}`);
				}
				if (c.response?.respondedAt) {
					console.log(`  响应: action=${c.response.actionId} @ ${c.response.respondedAt}${c.response.selectedOptions?.length ? ` options=${c.response.selectedOptions.join(',')}` : ''}`);
					if (c.response.text) console.log(`  文本: ${c.response.text}`);
				}
			});
			return;
		}

		if (action === 'create' || action === 'add' || action === 'new') {
			let payload = {};
			if (flags.file || flags.stdin) {
				const rawText = readTextInput(flags);
				try {
					payload = JSON.parse(rawText);
				}
				catch (err) {
					throw new Error(`Invalid JSON input for card create: ${err.message}`);
				}
			}
			if (flags.title && flags.title !== true) payload.title = String(flags.title);
			else if (!payload.title && rest[0]) payload.title = String(rest[0]);
			if (flags.kind && flags.kind !== true) payload.kind = String(flags.kind);
			if (flags.plan && flags.plan !== true) payload.planId = String(flags.plan);
			if (flags.summary && flags.summary !== true) payload.summary = String(flags.summary);
			if (flags.subtitle && flags.subtitle !== true) payload.subtitle = String(flags.subtitle);
			if (flags.actor && flags.actor !== true) payload.actor = String(flags.actor);
			if (!payload.title) {
				throw new Error('Usage: zmind card create (--file <json> | --stdin | --title "..." --kind <k> [--plan <planId>] [--summary "..."])');
			}
			const data = await apiRequest('POST', '/mind/cards', { port, body: payload });
			outputResult(data, asJson, (d) => {
				const c = d.card;
				console.log(`已创建卡片：${kindIconMap[c.kind] || c.kind} ${c.title} (${c.id})${c.planId ? ` → 已关联 Plan ${c.planId}` : ''}`);
			});
			return;
		}

		if (action === 'update' || action === 'edit') {
			const cardId = rest[0];
			if (!cardId) throw new Error('Usage: zmind card update <cardId> (--file <json> | --stdin)');
			let patch = {};
			if (flags.file || flags.stdin) {
				const rawText = readTextInput(flags);
				try {
					patch = JSON.parse(rawText);
				}
				catch (err) {
					throw new Error(`Invalid JSON input for card update: ${err.message}`);
				}
			}
			if (flags.title && flags.title !== true) patch.title = String(flags.title);
			if (flags.subtitle && flags.subtitle !== true) patch.subtitle = String(flags.subtitle);
			if (flags.summary && flags.summary !== true) patch.summary = String(flags.summary);
			if (flags.status && flags.status !== true) patch.status = String(flags.status);
			if (flags.phase && flags.phase !== true) patch.phase = String(flags.phase);
			if (flags.note && flags.note !== true) patch.note = String(flags.note);
			if (flags.kind && flags.kind !== true) patch.kind = String(flags.kind);
			if (flags.plan && flags.plan !== true) patch.planId = String(flags.plan);
			if (flags.actor && flags.actor !== true) patch.actor = String(flags.actor);
			if (!Object.keys(patch).length) {
				throw new Error('Usage: zmind card update <cardId> (--file <json> | --stdin | [--title "..."] [--summary "..."] [--status <s>] [--phase soul|preview] [--note "..."])');
			}
			const data = await apiRequest('POST', '/mind/cards/update', { port, body: { cardId, ...patch } });
			outputResult(data, asJson, (d) => {
				console.log(`已更新卡片：${d.card.title} (${d.card.id}) [${d.card.status}]`);
			});
			return;
		}

		if (action === 'launch' || action === 'run' || action === 'fire') {
			const cardId = rest[0];
			if (!cardId) {
				throw new Error('Usage: zmind card launch <cardId> [--note "..."] [--env <env>] [--worktree <wt>] [--branch <br>] [--force]');
			}
			const body = { cardId };
			if (flags.action && flags.action !== true) body.actionId = String(flags.action);
			if (flags.note !== undefined && flags.note !== true) body.userConstraint = String(flags.note);
			if (flags.text !== undefined && flags.text !== true) body.text = String(flags.text);
			if (flags.option && flags.option !== true) {
				body.selectedOptions = String(flags.option).split(',').map(s => s.trim()).filter(Boolean);
			}
			else if (flags.options && flags.options !== true) {
				body.selectedOptions = String(flags.options).split(',').map(s => s.trim()).filter(Boolean);
			}
			const targetOverride = {};
			if (flags.env && flags.env !== true) targetOverride.env = String(flags.env);
			if (flags.worktree && flags.worktree !== true) targetOverride.worktree = String(flags.worktree);
			if (flags.branch && flags.branch !== true) targetOverride.branch = String(flags.branch);
			if (flags['worktree-path'] && flags['worktree-path'] !== true) targetOverride.worktreePath = String(flags['worktree-path']);
			if (Object.keys(targetOverride).length) body.targetOverride = targetOverride;
			if (flags.force) body.forceNew = true;
			const data = await apiRequest('POST', '/mind/cards/launch', { port, body });
			outputResult(data, asJson, (d) => {
				console.log(`已从卡片发射至 Herdr：${d.card?.title || cardId} (${d.card?.id || cardId}) -> run=${d.run?.runId || ''} env=${d.run?.env || ''}`);
			});
			return;
		}

		if (action === 'sync') {
			const cardId = rest[0] || flags.id || '';
			if (!cardId) throw new Error('Usage: zmind card sync <cardId>');
			const body = { cardId };
			const data = await apiRequest('POST', '/mind/cards/sync', { port, body });
			outputResult(data, asJson, (d) => {
				console.log(`已触发 Herdr 核对卡片最新状态：${d.card?.title || cardId} (${d.card?.id || cardId}) -> run=${d.run?.runId || ''} env=${d.run?.env || ''}`);
			});
			return;
		}

		if (action === 'respond' || action === 'reply' || action === 'submit') {
			const cardId = rest[0];
			const actionId = flags.action && flags.action !== true ? String(flags.action) : '';
			if (!cardId || !actionId) {
				throw new Error('Usage: zmind card respond <cardId> --action <actionId> [--option <o1,o2>] [--text "..."] [--checked <c1,c2>]');
			}
			const body = { actionId };
			if (flags.option && flags.option !== true) {
				body.selectedOptions = String(flags.option).split(',').map(s => s.trim()).filter(Boolean);
			}
			else if (flags.options && flags.options !== true) {
				body.selectedOptions = String(flags.options).split(',').map(s => s.trim()).filter(Boolean);
			}
			if (flags.text !== undefined && flags.text !== true) {
				body.text = String(flags.text);
			}
			if (flags.checked && flags.checked !== true) {
				body.checkedIds = String(flags.checked).split(',').map(s => s.trim()).filter(Boolean);
			}
			if (flags.actor && flags.actor !== true) {
				body.actor = String(flags.actor);
			}
			const data = await apiRequest('POST', `/mind/cards/${encodeURIComponent(cardId)}/respond`, { port, body });
			outputResult(data, asJson, (d) => {
				console.log(`已提交响应：${d.card.title} (${d.card.id}) -> ${d.card.status}${d.planCompleted ? `（已同步完成 Plan ${d.card.planId}）` : ''}`);
			});
			return;
		}

		if (action === 'open') {
			const cardId = rest[0];
			if (!cardId) throw new Error('Usage: zmind card open <cardId>');
			const data = await apiRequest('POST', `/mind/cards/${encodeURIComponent(cardId)}/open`, { port, body: {} });
			outputResult(data, asJson, (d) => {
				console.log(`已在 Zotero 标签页打开卡片：${d.cardId} (tab=${d.tabId})`);
			});
			return;
		}

		if (action === 'delete' || action === 'rm' || action === 'remove') {
			const cardId = rest[0];
			if (!cardId) throw new Error('Usage: zmind card delete <cardId>');
			const data = await apiRequest('DELETE', `/mind/cards/${encodeURIComponent(cardId)}`, { port });
			outputResult(data, asJson, (d) => {
				console.log(d.deleted ? `已删除卡片：${d.id}` : `卡片不存在（已清理关联）：${d.id}`);
			});
			return;
		}

		throw new Error(`Unknown card subcommand: ${action}. Run "zmind --help" for usage.`);
	}

	throw new Error(`Unknown command: ${cmd}. Run "zmind --help" for usage.`);
}

main().catch((err) => {
	const asJson = process.argv.includes('--json');
	if (asJson) {
		if (err?.data && typeof err.data === 'object') {
			console.error(JSON.stringify(err.data));
		}
		else {
			console.error(JSON.stringify({ ok: false, code: err?.code, error: err.message }));
		}
	}
	else {
		console.error(`Error: ${err.message}`);
	}
	process.exit(err?.status === 409 || err?.code === 'CONFLICT' || err?.code === 'SCHEDULE_CONFLICT' ? 2 : 1);
});
