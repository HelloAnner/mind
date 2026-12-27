import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const MIND_PLAN_PATH = path.join(REPO_ROOT, 'zotero/chrome/content/zotero/mindPlan.js');
const MIND_HERDR_PATH = path.join(REPO_ROOT, 'zotero/chrome/content/zotero/mindHerdr.js');
const BRIDGE_PATH = path.join(REPO_ROOT, 'plugins/zotero-mind-bridge/src/bridge.js');

function createHarness({ agentShowDelayMs = 0, agentShowStateResolver = null } = {}) {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-autorelay-test-'));
	const dataDir = path.join(tmpDir, 'Zotero');
	fs.mkdirSync(dataDir, { recursive: true });
	const tokenDir = path.join(tmpDir, '.config', 'zmind');
	fs.mkdirSync(tokenDir, { recursive: true });

	const endpoints = new Map();
	const orcaCalls = [];
	const toasts = [];
	const activeTimers = new Set();
	const activeIntervals = new Set();
	let intervalCalls = 0;
	let sessionCounter = 1;

	const PathUtils = {
		join: (...parts) => path.join(...parts),
		parent: p => path.dirname(p),
		filename: p => path.basename(p),
	};

	const IOUtils = {
		async exists(p) {
			if (p === '/usr/local/bin/herdr' || p === '/opt/homebrew/bin/herdr') return true;
			return fs.existsSync(p);
		},
		async makeDirectory(p, opts = {}) {
			if (opts.ignoreExisting === false && fs.existsSync(p)) {
				throw new Error(`EEXIST: ${p}`);
			}
			fs.mkdirSync(p, { recursive: true });
		},
		async readUTF8(p) {
			return fs.readFileSync(p, 'utf8');
		},
		async writeUTF8(p, content) {
			fs.mkdirSync(path.dirname(p), { recursive: true });
			fs.writeFileSync(p, content, 'utf8');
		},
		async move(src, dst) {
			fs.mkdirSync(path.dirname(dst), { recursive: true });
			fs.renameSync(src, dst);
		},
		async remove(p, opts = {}) {
			if (!fs.existsSync(p)) {
				if (opts.ignoreAbsent) return;
				throw new Error(`ENOENT: ${p}`);
			}
			fs.rmSync(p, { recursive: Boolean(opts.recursive), force: Boolean(opts.ignoreAbsent) });
		},
		async stat(p) {
			const st = fs.statSync(p);
			return { size: st.size, lastModified: st.mtimeMs };
		},
		async getChildren(p) {
			if (!fs.existsSync(p)) return [];
			return fs.readdirSync(p).map(name => path.join(p, name));
		},
		async setPermissions() {},
	};

	// Mock Zotero items (shared reference PDF MBG7M8E5 with archived seriesId)
	const mockDocs = new Map([
		['MBG7M8E5', {
			id: 1001,
			key: 'MBG7M8E5',
			deleted: false,
			isAttachment: () => true,
			isNote: () => false,
			isRegularItem: () => false,
			getField: (f) => (f === 'title' ? '2026-12-25 年入百万三线飞轮与每日驱动作战总纲' : ''),
			getCollections: () => [],
			getAnnotations: () => [
				{
					key: 'ANN00001',
					annotationType: 'highlight',
					annotationColor: '#ffd400',
					annotationPageLabel: '2',
					annotationText: '脱敏红线：撤下现公司内部代号',
					annotationComment: '务必严格遵守',
				},
			],
		}],
		['42E62UV3', {
			id: 1002,
			key: '42E62UV3',
			deleted: false,
			isAttachment: () => true,
			isNote: () => false,
			isRegularItem: () => false,
			getField: (f) => (f === 'title' ? '2026-12-25 Mind 驱动 Orca 协同控制面架构设计' : ''),
			getCollections: () => [],
			getAnnotations: () => [],
		}],
	]);

	// Write mind-sources/index.json so MBG7M8E5 has a stable seriesId
	const sourcesDir = path.join(dataDir, 'mind-sources');
	fs.mkdirSync(sourcesDir, { recursive: true });
	fs.writeFileSync(path.join(sourcesDir, 'index.json'), JSON.stringify({
		version: 1,
		records: [
			{
				seriesId: '2026-12-25-million-plan-series',
				itemKey: 'MBG7M8E5',
				attachmentKey: 'MBG7M8E5',
				version: 2,
				sourceDir: '2026-12-25-million-plan-series/v2',
				mainTex: 'monograph.tex',
			},
		],
	}, null, 2));

	const Subprocess = {
		async call({ command, arguments: rawArgs }) {
			const isSshRemote = command === '/bin/sh' && rawArgs.some(a => String(a).includes('/usr/bin/ssh'));
			let stdinBuf = '';
			let resolvePayload = null;
			let payloadReady = new Promise(r => { resolvePayload = r; });

			const computePayload = async (args, envOverride = null) => {
				const machineIdx = args.indexOf('--machine');
				const env = envOverride || (machineIdx >= 0 ? args[machineIdx + 1] : 'local');
				const cleanArgs = machineIdx >= 0
					? [...args.slice(0, machineIdx), ...args.slice(machineIdx + 2)]
					: [...args];
				orcaCalls.push({ command, args: [...args], env });

				if (cleanArgs[0] === 'status') {
					return 'server:\n  status: running\n';
				}
				if (cleanArgs[0] === 'machine' && cleanArgs[1] === 'list') {
					return JSON.stringify([{ id: 'm-1002', label: '1002', host: '1002' }]);
				}
				if (cleanArgs[0] === 'workspace' && cleanArgs[1] === 'list') {
					return JSON.stringify({
						result: {
							type: 'workspaces',
							workspaces: [
								{ workspace_id: 'w-mind', label: 'mind', cwd: '/Users/anner/mind' },
								{ workspace_id: 'w-cv', label: 'cv', cwd: '/Users/anner/notes/cv' },
								{ workspace_id: 'w-cnpc', label: 'cnpc', cwd: '/Users/anner/cnpc' },
								{ workspace_id: 'w-radar', label: 'opportunity-radar-system', cwd: '/Users/anner/opportunity-radar-system' },
							],
						},
					});
				}
				if (cleanArgs[0] === 'workspace' && cleanArgs[1] === 'create') {
					const wid = `w${sessionCounter++}`;
					return JSON.stringify({
						result: {
							type: 'workspace_created',
							workspace: { workspace_id: wid, label: 'new', cwd: '/Users/anner' },
							tab: { tab_id: `${wid}:t1` },
							root_pane: { pane_id: `${wid}:p1` },
						},
					});
				}
				if (cleanArgs[0] === 'pane' && cleanArgs[1] === 'list') {
					return JSON.stringify({ result: { type: 'panes', panes: [] } });
				}
				if (cleanArgs[0] === 'tab' && cleanArgs[1] === 'create') {
					const wsIdx = cleanArgs.indexOf('--workspace');
					const wid = wsIdx >= 0 ? cleanArgs[wsIdx + 1] : 'w-mind';
					const n = sessionCounter++;
					return JSON.stringify({
						result: {
							type: 'tab_created',
							tab: { tab_id: `${wid}:t${n}` },
							root_pane: { pane_id: `${wid}:p${n}` },
						},
					});
				}
				if (cleanArgs[0] === 'worktree' && cleanArgs[1] === 'create') {
					const n = sessionCounter++;
					const wid = `wt${n}`;
					return JSON.stringify({
						result: {
							type: 'worktree_created',
							workspace: { workspace_id: wid, cwd: `/Users/anner/.worktrees/wt-${n}` },
							tab: { tab_id: `${wid}:t1` },
							root_pane: { pane_id: `${wid}:p1` },
						},
					});
				}
				if (cleanArgs[0] === 'pane' && cleanArgs[1] === 'run') {
					return '';
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'wait') {
					const paneId = cleanArgs[2] || 'w-mind:p1';
					return JSON.stringify({ result: { type: 'agent', agent: { pane_id: paneId, agent: 'agy', agent_status: 'idle' } } });
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'prompt') {
					return JSON.stringify({ result: { type: 'ok' } });
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'get') {
					const paneId = cleanArgs[2] || '';
					if (agentShowDelayMs > 0) {
						await new Promise(r => setTimeout(r, agentShowDelayMs));
					}
					const resolved = typeof agentShowStateResolver === 'function'
						? agentShowStateResolver(paneId, env)
						: null;
					if (resolved?.closed) {
						return JSON.stringify({ error: { code: 'agent_not_found', message: `agent target ${paneId} not found` } });
					}
					const placeState = resolved?.state || 'working';
					return JSON.stringify({
						result: {
							type: 'agent',
							agent: {
								pane_id: paneId,
								agent: 'agy',
								agent_status: placeState,
								lastAssistantMessage: resolved?.lastAssistantMessage || '',
							},
						},
					});
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'read') {
					const paneId = cleanArgs[2] || '';
					const resolved = typeof agentShowStateResolver === 'function'
						? agentShowStateResolver(paneId, env)
						: null;
					return String(resolved?.lastAssistantMessage || 'OK');
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'list') {
					const resolvedAgents = typeof agentShowStateResolver === 'function'
						? (agentShowStateResolver('*', env)?.agents || [])
						: [];
					return JSON.stringify({ result: { type: 'agents', agents: resolvedAgents } });
				}
				return JSON.stringify({ result: { type: 'ok' } });
			};

			if (!isSshRemote) {
				payloadReady = computePayload(rawArgs, null);
			}

			let readOnce = false;
			return {
				stdin: {
					async write(chunk) {
						stdinBuf += String(chunk || '');
					},
					async close() {
						if (isSshRemote) {
							let parsedArgs = [];
							try { parsedArgs = JSON.parse(stdinBuf); } catch (_) {}
							const sshHost = rawArgs[rawArgs.length - 2] || '1002';
							const outStr = await computePayload(parsedArgs, sshHost);
							resolvePayload(outStr);
						}
					},
				},
				stdout: {
					async readString() {
						if (readOnce) return '';
						readOnce = true;
						return await payloadReady;
					},
				},
				stderr: {
					async readString() {
						return '';
					},
				},
				async wait() {
					await payloadReady;
					return { exitCode: 0 };
				},
				async kill() {},
			};
		},
	};

	const win = {
		addEventListener() {},
		removeEventListener() {},
		Zotero_Tabs: { selectedID: 'zotero-pane' },
		ZoteroMindPlanView: { isOpen: false },
	};

	const makeMockEl = () => ({
		style: {},
		textContent: '',
		className: '',
		classList: { add() {}, remove() {}, toggle() {} },
		appendChild() {},
		append() {},
		remove() {},
		setAttribute() {},
		addEventListener() {},
	});
	const documentMock = {
		readyState: 'complete',
		hidden: false,
		hasFocus: () => true,
		addEventListener() {},
		getElementById: () => null,
		createElement: makeMockEl,
		createElementNS: () => makeMockEl(),
		head: { appendChild() {} },
		body: { appendChild() {}, classList: { toggle() {}, remove() {} } },
		documentElement: { appendChild() {} },
	};

	const Zotero = {
		DataDirectory: { dir: dataDir },
		Libraries: { userLibraryID: 1 },
		Items: {
			async getByLibraryAndKeyAsync(_libID, key) {
				return mockDocs.get(key) || null;
			},
		},
		Collections: {
			get() { return null; },
		},
		Server: {
			Endpoints: {},
		},
		Prefs: {
			get() { return null; },
		},
		getMainWindow: () => win,
		debug() {},
		logError(e) {
			if (process.env.DEBUG_TEST_ERRORS) console.error('[Zotero.logError]', e);
		},
	};

	const trackedSetTimeout = (fn, ms) => {
		const t = setTimeout(() => {
			activeTimers.delete(t);
			fn();
		}, ms);
		t.unref?.();
		activeTimers.add(t);
		return t;
	};
	const trackedClearTimeout = (t) => {
		activeTimers.delete(t);
		clearTimeout(t);
	};
	const trackedSetInterval = (...args) => {
		intervalCalls++;
		const id = setInterval(...args);
		id.unref?.();
		activeIntervals.add(id);
		return id;
	};
	const trackedClearInterval = (id) => {
		activeIntervals.delete(id);
		clearInterval(id);
	};

	const sandbox = {
		window: win,
		document: documentMock,
		Zotero,
		Services: {
			obs: {
				notifyObservers() {},
			},
			env: {
				get(name) {
					if (name === 'HOME') return tmpDir;
					return process.env[name] || '';
				},
			},
			appinfo: { processID: process.pid },
			dirsvc: {
				get() {
					return { path: tmpDir };
				},
			},
		},
		Cc: {},
		Ci: { nsIFile: {} },
		Components: {
			classes: {},
			interfaces: { nsIFile: {} },
			utils: {
				importGlobalProperties() {},
			},
		},
		Uint8Array,
		ChromeUtils: {
			importESModule(uri) {
				if (uri.includes('Subprocess')) return { Subprocess };
				return {};
			},
		},
		PathUtils,
		IOUtils,
		Subprocess,
		crypto: globalThis.crypto,
		URL,
		URLSearchParams,
		setTimeout: trackedSetTimeout,
		clearTimeout: trackedClearTimeout,
		setInterval: trackedSetInterval,
		clearInterval: trackedClearInterval,
		console,
		Date,
		Math,
		JSON,
		Set,
		Map,
		Promise,
		Error,
		Object,
		Array,
		Number,
		String,
		Boolean,
		RegExp,
	};
	win.window = win;
	win.document = documentMock;

	const ctx = vm.createContext(sandbox);

	// 1. Load real mindPlan.js
	vm.runInContext(fs.readFileSync(MIND_PLAN_PATH, 'utf8'), ctx, { filename: MIND_PLAN_PATH });
	win.ZoteroMindPlan = ctx.ZoteroMindPlan;
	// Reset interval counter so we assert mindOrca.js + bridge.js create ZERO setIntervals
	intervalCalls = 0;

	// 2. Load real mindHerdr.js (also registers ZoteroMindOrca alias on window)
	vm.runInContext(fs.readFileSync(MIND_HERDR_PATH, 'utf8'), ctx, { filename: MIND_HERDR_PATH });
	ctx.ZoteroMindHerdr = win.ZoteroMindHerdr;
	ctx.ZoteroMindOrca = win.ZoteroMindOrca;

	// 3. Load real bridge.js and start it
	vm.runInContext(fs.readFileSync(BRIDGE_PATH, 'utf8'), ctx, { filename: BRIDGE_PATH });
	const bridge = Zotero.MindBridge;

	async function start() {
		await win.ZoteroMindPlan.ensureLoaded();
		await win.ZoteroMindOrca.ensureLoaded();
		await bridge.startup();
		const token = fs.readFileSync(path.join(tokenDir, 'token'), 'utf8').trim();
		for (const [routePath, Ctor] of Object.entries(Zotero.Server.Endpoints)) {
			endpoints.set(routePath, Ctor);
		}
		return token;
	}

	async function callBridge(token, method, routePath, { body = {}, query = {} } = {}) {
		const Ctor = endpoints.get(routePath);
		assert.ok(Ctor, `Endpoint not registered: ${routePath}`);
		const ep = new Ctor();
		const sp = new URLSearchParams(query);
		const [status, _contentType, rawBody] = await ep.init({
			method,
			headers: { 'x-zmind-token': token },
			data: body,
			searchParams: sp,
		});
		return { status, body: JSON.parse(rawBody) };
	}

	function flushAsync(ms = 60) {
		return new Promise(resolve => setTimeout(resolve, ms));
	}

	function cleanup() {
		for (const t of Array.from(activeTimers)) clearTimeout(t);
		activeTimers.clear();
		for (const iv of Array.from(activeIntervals)) clearInterval(iv);
		activeIntervals.clear();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}

	return {
		tmpDir,
		dataDir,
		Zotero,
		win,
		mp: win.ZoteroMindPlan,
		mo: win.ZoteroMindOrca,
		orcaCalls,
		toasts,
		getActiveTimerCount: () => activeTimers.size,
		getIntervalCallCount: () => intervalCalls,
		start,
		callBridge,
		flushAsync,
		cleanup,
	};
}

test('Auto-Relay: remote plan done auto-dispatches newly unlocked non-humanGate tasks, stops at humanGate, guards worktree conflicts, and keeps zero idle timers', async () => {
	const h = createHarness();
	try {
		const token = await h.start();

		// Build DAG:
		// Root (bound to 1002/cv)
		//  ├─ UnrelatedReady (todo, no deps — already ready BEFORE P finishes, must NOT be auto-relayed!)
		//  ├─ BusyRunning (in_progress, worktree=wt-busy)
		//  ├─ P (in_progress, has active Orca run)
		//  ├─ B1 (todo, dependsOn=[P], worktree=wt-b1) -> SHOULD auto-relay
		//  ├─ B2 (todo, dependsOn=[P], worktree=wt-b2) -> SHOULD auto-relay
		//  ├─ B3_DupWt (todo, dependsOn=[P], worktree=wt-b1) -> SKIPPED (intra-wave worktree conflict with B1)
		//  ├─ B4_BusyWt (todo, dependsOn=[P], worktree=wt-busy) -> SKIPPED (worktree held by BusyRunning)
		//  ├─ Gate1 (todo, dependsOn=[P], humanGate=annotate) -> HARD STOP into waiting queue
		//  └─ AfterGate (todo, dependsOn=[Gate1]) -> MUST STAY BLOCKED
		const root = await h.mp.createNode({ title: 'Root Project', origin: 'api' });
		await h.mo.bindTarget({ scope: 'plan', ref: root.id, target: { env: '1002', repoId: 'repo-cv', repoName: 'cv', worktreePath: '/Users/anner/notes/cv' } });

		const unrelated = await h.mp.createNode({ parentId: root.id, title: 'Unrelated Already Ready', origin: 'api' });
		await h.mp.createNode({ parentId: root.id, title: 'Already Busy Card', status: 'in_progress', worktree: 'wt-busy', origin: 'api' });
		const pNode = await h.mp.createNode({ parentId: root.id, title: 'P: Upstream Task', status: 'in_progress', deliverable: 'commit abc1234', origin: 'api' });
		const b1 = await h.mp.createNode({ parentId: root.id, title: 'B1: Downstream 1', dependsOn: [pNode.id], worktree: 'wt-b1', origin: 'api' });
		const b2 = await h.mp.createNode({ parentId: root.id, title: 'B2: Downstream 2', dependsOn: [pNode.id], worktree: 'wt-b2', origin: 'api' });
		const b3 = await h.mp.createNode({ parentId: root.id, title: 'B3: Same WT as B1', dependsOn: [pNode.id], worktree: 'wt-b1', origin: 'api' });
		const b4 = await h.mp.createNode({ parentId: root.id, title: 'B4: Busy WT', dependsOn: [pNode.id], worktree: 'wt-busy', origin: 'api' });
		const gate1 = await h.mp.createNode({ parentId: root.id, title: 'Gate1: Human Review', dependsOn: [pNode.id], humanGate: 'annotate', origin: 'api' });
		const afterGate = await h.mp.createNode({ parentId: root.id, title: 'AfterGate: Must Not Run', dependsOn: [gate1.id], origin: 'api' });

		// Simulate P having an active Orca run
		const pRunRes = await h.mo.trigger({ kind: 'plan', planId: pNode.id, preset: 'plan-execute' });
		await h.flushAsync(40);
		assert.equal(pRunRes.run.state, 'working');

		// Remote agent sends `zmind plan done <P>` via bridge.js
		const doneResp = await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: { ref: pNode.id, status: 'done', deliverable: 'commit deadbeef', actor: 'remote-1002' },
		});
		assert.equal(doneResp.status, 200);
		assert.equal(doneResp.body.ok, true);
		assert.equal(doneResp.body.autoRelay?.scheduled, true);
		assert.deepEqual(doneResp.body.autoRelay?.newlyDoneIds, [pNode.id]);

		// Allow async Auto-Relay microtask + mocked Orca launches to settle
		await h.flushAsync(120);

		// 1. P's own Orca run immediately transitioned to `done`
		const pRuns = await h.mo.getRuns({ ref: pNode.id });
		assert.equal(pRuns[0].state, 'done');

		// 2. Inspect Auto-Relay history via HTTP endpoint
		const relayResp = await h.callBridge(token, 'GET', '/mind/orca/relay');
		assert.equal(relayResp.status, 200);
		assert.ok(relayResp.body.history.length >= 1);
		const latest = relayResp.body.history[0];
		const dispatchedIds = latest.dispatched.map(x => x.planId).sort();
		assert.deepEqual(dispatchedIds, [b1.id, b2.id].sort(), 'Only B1 and B2 should be auto-relayed');

		// 3. Unrelated pre-existing ready card was NOT triggered
		assert.equal((await h.mo.getRuns({ ref: unrelated.id })).length, 0);

		// 4. Worktree conflicts (B3 & B4) were skipped with worktree_busy
		const conflictIds = latest.skippedConflicts.map(x => x.id).sort();
		assert.deepEqual(conflictIds, [b3.id, b4.id].sort());

		// 5. Gate1 hit hard stop and surfaced in waiting queue; AfterGate never ran
		assert.deepEqual(latest.stoppedAtGates.map(g => g.id), [gate1.id]);
		assert.equal((await h.mo.getRuns({ ref: gate1.id })).length, 0);
		assert.equal((await h.mo.getRuns({ ref: afterGate.id })).length, 0);
		const waitingResp = await h.callBridge(token, 'GET', '/mind/orca/waiting');
		assert.ok(waitingResp.body.items.some(item => item.planId === gate1.id));

		// 6. Zero setInterval calls & zero focus poller spinning when view is 'other'
		assert.equal(h.getIntervalCallCount(), 0, 'Must never use setInterval');
		assert.equal(h.mo.getCurrentFocusScope().view, 'other');
	}
	finally {
		h.cleanup();
	}
});

test('Auto-Relay: batch & toggle plan-done hooks, opt-out (--no-relay), and config toggle', async () => {
	const h = createHarness();
	try {
		const token = await h.start();
		const root = await h.mp.createNode({ title: 'Batch Relay Root', origin: 'api' });
		const p1 = await h.mp.createNode({ parentId: root.id, title: 'Step 1', origin: 'api' });
		const c1 = await h.mp.createNode({ parentId: root.id, title: 'Step 2 (via toggle)', dependsOn: [p1.id], origin: 'api' });
		const p2 = await h.mp.createNode({ parentId: root.id, title: 'Batch Parent', origin: 'api' });
		const c2 = await h.mp.createNode({ parentId: root.id, title: 'Batch Child', dependsOn: [p2.id], origin: 'api' });

		// Disable Auto-Relay via POST /mind/orca/relay
		const offRes = await h.callBridge(token, 'POST', '/mind/orca/relay', { body: { enabled: false } });
		assert.equal(offRes.status, 200);
		assert.equal(offRes.body.config.enabled, false);

		// Toggle p1 -> done while disabled: c1 MUST NOT launch
		const togRes = await h.callBridge(token, 'POST', '/mind/plan/toggle', { body: { ref: p1.id } });
		assert.equal(togRes.status, 200);
		await h.flushAsync(80);
		assert.equal((await h.mo.getRuns({ ref: c1.id })).length, 0);

		// Re-enable Auto-Relay via POST /mind/orca/config
		const cfgRes = await h.callBridge(token, 'POST', '/mind/orca/config', { body: { autoRelay: { enabled: true } } });
		assert.equal(cfgRes.status, 200);
		assert.equal(cfgRes.body.config.autoRelay.enabled, true);

		// Batch mark p2 -> done: c2 MUST auto-dispatch
		const batchRes = await h.callBridge(token, 'POST', '/mind/plan/batch', {
			body: { ops: [{ op: 'done', ref: p2.id }] },
		});
		assert.equal(batchRes.status, 200);
		await h.flushAsync(100);
		const c2Runs = await h.mo.getRuns({ ref: c2.id });
		assert.equal(c2Runs.length, 1);
		assert.equal(c2Runs[0].state, 'working');

		// Verify GET /mind/orca/bindings includes plan node orcaTarget bindings
		await h.mo.bindTarget({ scope: 'plan', ref: root.id, target: { env: '1002', repoId: 'repo-radar', repoName: 'opportunity-radar-system' } });
		const bindRes = await h.callBridge(token, 'GET', '/mind/orca/bindings', { query: { scope: 'plan' } });
		assert.equal(bindRes.status, 200);
		assert.ok(bindRes.body.plans.some(p => p.id === root.id && p.target.repoName === 'opportunity-radar-system'));
	}
	finally {
		h.cleanup();
	}
});

test('Parallel Multi-Card Launch Fix: confirming 1 gate unlocks N cards sharing the same reference PDF without 409 ACTIVE_RUN_EXISTS or sticky session collision', async () => {
	const h = createHarness();
	try {
		const token = await h.start();

		const root = await h.mp.createNode({ title: '年入百万计划', origin: 'api' });
		const gate0 = await h.mp.createNode({
			parentId: root.id,
			title: 'Gate-0 拍板总纲解锁全线',
			humanGate: 'annotate',
			docs: [{ key: 'MBG7M8E5', title: '2026-12-25 年入百万三线飞轮与每日驱动作战总纲', format: 'PDF' }],
			origin: 'api',
		});

		// 4 downstream cards ALL sharing the same prerequisite/reference PDF MBG7M8E5
		const sharedDoc = [{ key: 'MBG7M8E5', title: '2026-12-25 年入百万三线飞轮与每日驱动作战总纲', format: 'PDF' }];
		const a1 = await h.mp.createNode({ parentId: root.id, title: 'A1 雷达 CLI', dependsOn: [gate0.id], worktree: 'wt-a1', docs: sharedDoc, origin: 'api' });
		const a2 = await h.mp.createNode({ parentId: root.id, title: 'A2 双语简历', dependsOn: [gate0.id], worktree: 'wt-a2', docs: sharedDoc, origin: 'api' });
		const b0 = await h.mp.createNode({ parentId: root.id, title: 'B0 微信尾栏', dependsOn: [gate0.id], worktree: 'wt-b0', docs: sharedDoc, origin: 'api' });
		const b1 = await h.mp.createNode({ parentId: root.id, title: 'B1 博客脱敏', dependsOn: [gate0.id], worktree: 'wt-b1', docs: sharedDoc, origin: 'api' });

		// User clicks 「已确认」 on MBG7M8E5 -> must launch ALL 4 cards in parallel!
		const decRes = await h.mo.handleReaderDecision({
			docKey: 'MBG7M8E5',
			planId: gate0.id,
			decision: 'confirmed',
		});
		assert.equal(decRes.ok, true);
		assert.equal(decRes.unlockedCount, 4);
		assert.equal(decRes.unlockedRuns.length, 4, 'All 4 cards sharing MBG7M8E5 MUST launch in parallel');

		await h.flushAsync(120);

		// Verify all 4 got DISTINCT Orca session IDs (no sticky session hijacking via seriesId/docKey!)
		const runSessionIds = new Set();
		for (const card of [a1, a2, b0, b1]) {
			const runs = await h.mo.getRuns({ ref: card.id });
			assert.equal(runs.length, 1, `Expected 1 run for ${card.title}`);
			assert.equal(runs[0].state, 'working');
			assert.ok(runs[0].orcaSessionId, `Expected orcaSessionId for ${card.title}`);
			runSessionIds.add(runs[0].orcaSessionId);
		}
		assert.equal(runSessionIds.size, 4, 'Each parallel card must have its own distinct Orca Chat session');

		// Verify sticky sessions are isolated strictly under plan:<id> and did NOT pollute series:* or doc:MBG7M8E5
		const sessRes = await h.callBridge(token, 'GET', '/mind/orca/sessions');
		const keys = Object.keys(sessRes.body.sessions.entries);
		assert.ok(keys.includes(`plan:${a1.id}`));
		assert.ok(keys.includes(`plan:${a2.id}`));
		assert.ok(keys.includes(`plan:${b0.id}`));
		assert.ok(keys.includes(`plan:${b1.id}`));
		assert.ok(!keys.includes('series:2026-12-25-million-plan-series'), 'plan-execute must NOT write series sticky key');
		assert.ok(!keys.includes('doc:MBG7M8E5'), 'plan-execute must NOT write doc sticky key');

		// Re-triggering the SAME card A1 must STILL reject with 409 ACTIVE_RUN_EXISTS
		await assert.rejects(
			() => h.mo.trigger({ kind: 'plan', planId: a1.id, preset: 'plan-execute' }),
			err => err.code === 'ACTIVE_RUN_EXISTS' && err.status === 409
		);

		// Meanwhile, doc-level pdf-revise on MBG7M8E5 is NOT falsely blocked by read-only plan-execute runs,
		// but a SECOND concurrent pdf-revise on MBG7M8E5 IS blocked with 409!
		const rev1 = await h.mo.trigger({ kind: 'doc', docKey: 'MBG7M8E5', preset: 'pdf-revise' });
		assert.equal(rev1.ok, true);
		await assert.rejects(
			() => h.mo.trigger({ kind: 'doc', docKey: 'MBG7M8E5', preset: 'pdf-revise' }),
			err => err.code === 'ACTIVE_RUN_EXISTS' && err.status === 409
		);

		// Also verify headless Wave dispatch launches multiple ready cards sharing a PDF concurrently!
		const waveParent = await h.mp.createNode({ title: 'Wave Multi-Card Root', origin: 'api' });
		await h.mp.createNode({ parentId: waveParent.id, title: 'W1', worktree: 'wt-w1', docs: sharedDoc, origin: 'api' });
		await h.mp.createNode({ parentId: waveParent.id, title: 'W2', worktree: 'wt-w2', docs: sharedDoc, origin: 'api' });
		await h.mp.createNode({ parentId: waveParent.id, title: 'W3', worktree: 'wt-w3', docs: sharedDoc, origin: 'api' });

		const waveRes = await h.callBridge(token, 'POST', '/mind/orca/wave', { body: { parentId: waveParent.id } });
		assert.equal(waveRes.status, 200);
		assert.equal(waveRes.body.dispatched.length, 3, 'Wave must launch all 3 cards sharing MBG7M8E5 concurrently');
	}
	finally {
		h.cleanup();
	}
});

test('HumanGate Schedule Mutual-Exclusion Lock: bridge.js + mindPlan.js reject overlap (409), allow adjacent slots & agent overlap, support auto-shift & audit', async () => {
	const h = createHarness();
	try {
		const token = await h.start();

		// Create first active humanGate: 2026-12-28 21:00–21:50
		const g1 = await h.callBridge(token, 'POST', '/mind/plan/create', {
			body: {
				title: 'Gate-A1 核准双轨简历',
				humanGate: 'annotate',
				schedule: { date: '2026-12-28', startTime: '21:00', endTime: '21:50' },
			},
		});
		assert.equal(g1.status, 200);

		// 1. Overlapping humanGate (2026-12-28 21:30–22:15) MUST return 409 SCHEDULE_CONFLICT with suggestedSlot
		const g2Conflict = await h.callBridge(token, 'POST', '/mind/plan/create', {
			body: {
				title: 'Gate-X 冲突门禁',
				humanGate: 'review',
				schedule: { date: '2026-12-28', startTime: '21:30', endTime: '22:15' },
			},
		});
		assert.equal(g2Conflict.status, 409);
		assert.equal(g2Conflict.body.code, 'SCHEDULE_CONFLICT');
		assert.equal(g2Conflict.body.conflicts.length, 1);
		assert.equal(g2Conflict.body.conflicts[0].id, g1.body.node.id);
		assert.deepEqual(g2Conflict.body.suggestedSlot, {
			date: '2026-12-28',
			endDate: '',
			startTime: '21:50',
			endTime: '22:35',
		});

		// 2. Exact back-to-back adjacent slot (2026-12-28 21:50–22:35) MUST succeed!
		const g2Adj = await h.callBridge(token, 'POST', '/mind/plan/create', {
			body: {
				title: 'Gate-B 紧邻无冲突',
				humanGate: 'reading',
				schedule: { date: '2026-12-28', startTime: '21:50', endTime: '22:35' },
			},
		});
		assert.equal(g2Adj.status, 200);
		assert.equal(g2Adj.body.scheduleCheck.dailyTotalMinutes, 95);
		assert.equal(g2Adj.body.scheduleCheck.exceedsDailyCap, true);

		// 3. Updating existing unscheduled humanGate via `zmind plan schedule` into overlapping slot -> 409, node unchanged
		const g3 = await h.callBridge(token, 'POST', '/mind/plan/create', {
			body: { title: 'Gate-C 待排期', humanGate: 'review' },
		});
		assert.equal(g3.status, 200);
		const badSched = await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: {
				ref: g3.body.node.id,
				schedulePatch: { date: '2026-12-28', startTime: '21:10', endTime: '21:40' },
			},
		});
		assert.equal(badSched.status, 409);
		assert.equal(badSched.body.code, 'SCHEDULE_CONFLICT');

		// 4. Same update with autoShift: true -> shifts cleanly to 22:35–23:05!
		const shiftedSched = await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: {
				ref: g3.body.node.id,
				schedulePatch: { date: '2026-12-28', startTime: '21:10', endTime: '21:40' },
				autoShift: true,
			},
		});
		assert.equal(shiftedSched.status, 200);
		assert.equal(shiftedSched.body.node.schedule.startTime, '22:35');
		assert.equal(shiftedSched.body.node.schedule.endTime, '23:05');
		assert.ok(shiftedSched.body.scheduleCheck?.autoShifted);

		// 5. Non-humanGate (Agent) tasks CAN freely overlap the exact same slot!
		const agentTask = await h.callBridge(token, 'POST', '/mind/plan/create', {
			body: {
				title: 'Agent 并发任务（允许重叠）',
				schedule: { date: '2026-12-28', startTime: '21:00', endTime: '21:50' },
			},
		});
		assert.equal(agentTask.status, 200);

		// 6. Marking Gate-A1 done frees its slot 21:00–21:50 for a new humanGate!
		await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: { ref: g1.body.node.id, status: 'done', noAutoRelay: true },
		});
		const g4 = await h.callBridge(token, 'POST', '/mind/plan/create', {
			body: {
				title: 'Gate-D 复用已完工槽位',
				humanGate: 'annotate',
				schedule: { date: '2026-12-28', startTime: '21:00', endTime: '21:45' },
			},
		});
		assert.equal(g4.status, 200);

		// 7. Audit endpoint reports 0 overlaps and tracks daily load
		const audit = await h.callBridge(token, 'GET', '/mind/plan/schedule-check', { query: { date: '2026-12-28' } });
		assert.equal(audit.status, 200);
		assert.equal(audit.body.overlapCount, 0);
		assert.equal(audit.body.activeCount, 3);
	}
	finally {
		h.cleanup();
	}
});

test('HumanGate Schedule Mutual-Exclusion Lock: offline cli/mind-plan.mjs fallback matches online rules', async () => {
	const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-plan-offline-test-'));
	const origHome = process.env.HOME;
	try {
		process.env.HOME = tmpHome;
		const mod = await import(`../../../cli/mind-plan.mjs?t=${Date.now()}`);
		const n1 = mod.createPlanLocal({
			title: 'Offline Gate 1',
			humanGate: 'annotate',
			schedule: { date: '2026-12-29', startTime: '21:00', endTime: '21:45' },
		});
		assert.equal(n1.ok, true);

		assert.throws(
			() => mod.createPlanLocal({
				title: 'Offline Gate Conflict',
				humanGate: 'review',
				schedule: { date: '2026-12-29', startTime: '21:20', endTime: '22:00' },
			}),
			err => err.code === 'SCHEDULE_CONFLICT' && err.status === 409 && err.suggestedSlot?.startTime === '21:45'
		);

		const shifted = mod.createPlanLocal({
			title: 'Offline Gate Auto-Shifted',
			humanGate: 'review',
			schedule: { date: '2026-12-29', startTime: '21:20', endTime: '22:00' },
			autoShift: true,
		});
		assert.equal(shifted.ok, true);
		assert.equal(shifted.node.schedule.startTime, '21:45');
		assert.equal(shifted.node.schedule.endTime, '22:25');

		const audit = mod.auditHumanGateSchedulesLocal({ date: '2026-12-29' });
		assert.equal(audit.overlapCount, 0);
		assert.equal(audit.activeCount, 2);
	}
	finally {
		process.env.HOME = origHome;
		fs.rmSync(tmpHome, { recursive: true, force: true });
	}
});

test('Auto-Relay Same-Worktree Chain Race: slow in-flight agent show after plan update must NOT revert done->working or block downstream relay (D3.2 -> D4.2 -> D5.2)', async () => {
	// Reproduce exact production race:
	// 1. Agent runs `plan update --deliverable ...` -> triggers slow async `agent show` returning `working`
	// 2. Agent runs `plan done` 5ms later -> closes run & relays next same-worktree card
	// 3. Slow `agent show` resolves 60ms later with `working` -> MUST NOT revert run.state back to `working`
	// 4. Next card finishes (`plan update` + `plan done`) -> third same-worktree card MUST relay cleanly!
	const h = createHarness({
		agentShowDelayMs: 60,
		agentShowStateResolver: () => ({ state: 'working', lastAssistantMessage: '仍在输出最后一段收尾总结…' }),
	});
	try {
		const token = await h.start();

		const root = await h.mp.createNode({ title: 'CNPC Northline 特性①', origin: 'api' });
		await h.mo.bindTarget({
			scope: 'plan',
			ref: root.id,
			target: { env: '1002', repoId: 'repo-cnpc', repoName: 'cnpc', worktreePath: '/Users/anner/cnpc' },
		});

		const d32 = await h.mp.createNode({ parentId: root.id, title: 'D3.2 后端一期', status: 'in_progress', worktree: 'wt-cnpc-feature', origin: 'api' });
		const d42 = await h.mp.createNode({ parentId: root.id, title: 'D4.2 前端一期', dependsOn: [d32.id], worktree: 'wt-cnpc-feature', origin: 'api' });
		const d52 = await h.mp.createNode({ parentId: root.id, title: 'D5.2 收官验收', dependsOn: [d42.id], worktree: 'wt-cnpc-feature', origin: 'api' });

		// Start D3.2 active run
		await h.mo.trigger({ kind: 'plan', planId: d32.id, preset: 'plan-execute' });
		await h.flushAsync(40);
		assert.equal((await h.mo.getRuns({ ref: d32.id }))[0].state, 'working');

		// Step 1: D3.2 calls `plan update` (kicks off 60ms in-flight `agent show` returning `working`)
		const upd32 = await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: { ref: d32.id, deliverable: 'commit aaa111', appendNote: '后端验证通过', actor: `orca-${d32.id}` },
		});
		assert.equal(upd32.status, 200);

		// Step 2: 5ms later D3.2 calls `plan done` BEFORE the 60ms `agent show` returns!
		await h.flushAsync(5);
		const done32 = await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: { ref: d32.id, status: 'done', actor: `orca-${d32.id}` },
		});
		assert.equal(done32.status, 200);
		assert.equal(done32.body.autoRelay?.scheduled, true);

		// Wait long enough for both Auto-Relay AND the slow 60ms `agent show` to finish
		await h.flushAsync(140);

		// Assert D3.2 run STAYS `done` in both runs.json and plans.json (NOT regressed to `working`!)
		const d32RunAfter = (await h.mo.getRuns({ ref: d32.id }))[0];
		assert.equal(d32RunAfter.state, 'done', 'D3.2 run must stay done even after slow in-flight agent show returns working');
		const d32NodeAfter = (await h.mp.ensureLoaded()).nodes.find(n => n.id === d32.id);
		assert.equal(d32NodeAfter.orcaRun?.state, 'done', 'D3.2 plan.orcaRun must stay done');

		// Assert D4.2 was auto-relayed and is now working
		const d42Runs = await h.mo.getRuns({ ref: d42.id });
		assert.equal(d42Runs.length, 1, 'D4.2 must be auto-relayed on wt-cnpc-feature');
		assert.equal(d42Runs[0].state, 'working');

		// Step 3: Now D4.2 calls `plan update` then `plan done` under the exact same race!
		await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: { ref: d42.id, deliverable: 'commit bbb222', appendNote: '前端验证通过', actor: `orca-${d42.id}` },
		});
		await h.flushAsync(5);
		const done42 = await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: { ref: d42.id, status: 'done', actor: `orca-${d42.id}` },
		});
		assert.equal(done42.status, 200);

		await h.flushAsync(140);

		// Assert D4.2 run stays `done` AND D5.2 WAS auto-relayed (NOT dropped with worktree_busy!)
		const d42RunAfter = (await h.mo.getRuns({ ref: d42.id }))[0];
		assert.equal(d42RunAfter.state, 'done', 'D4.2 run must stay done after slow in-flight agent show returns working');
		const d42NodeAfter = (await h.mp.ensureLoaded()).nodes.find(n => n.id === d42.id);
		assert.equal(d42NodeAfter.orcaRun?.state, 'done');

		const d52Runs = await h.mo.getRuns({ ref: d52.id });
		assert.equal(d52Runs.length, 1, 'D5.2 MUST be auto-relayed on wt-cnpc-feature without worktree_busy drop');
		assert.equal(d52Runs[0].state, 'working');
	}
	finally {
		h.cleanup();
	}
});

test('Auto-Relay Legacy Zombie Run Self-Healing: a pre-existing done plan whose orcaRun is stuck in working must self-heal and never block same-worktree relay', async () => {
	const h = createHarness();
	try {
		const token = await h.start();

		const root = await h.mp.createNode({ title: 'Zombie Healing Root', origin: 'api' });
		const oldDone = await h.mp.createNode({ parentId: root.id, title: 'Old Done Card', status: 'in_progress', worktree: 'wt-heal', origin: 'api' });
		const curNode = await h.mp.createNode({ parentId: root.id, title: 'Current Card', status: 'in_progress', worktree: 'wt-heal', origin: 'api' });
		const nextNode = await h.mp.createNode({ parentId: root.id, title: 'Next Card', dependsOn: [curNode.id], worktree: 'wt-heal', origin: 'api' });

		// Launch run for oldDone so it is `working` in runs.json, then flip oldDone to `done` directly
		// (simulating legacy pre-fix zombie state where plan=done while runs.json still says working)
		await h.mo.trigger({ kind: 'plan', planId: oldDone.id, preset: 'plan-execute' });
		await h.flushAsync(40);
		await h.mp.updateNode(oldDone.id, { status: 'done' }, { origin: 'api', actor: 'legacy' });
		// Verify legacy zombie state exists in runs.json before curNode finishes
		assert.equal((await h.mo.getRuns({ ref: oldDone.id }))[0].state, 'working');

		// Now curNode finishes -> Auto-Relay MUST self-heal oldDone's zombie run to `done` AND dispatch nextNode!
		const doneCur = await h.callBridge(token, 'POST', '/mind/plan/update', {
			body: { ref: curNode.id, status: 'done', actor: 'test' },
		});
		assert.equal(doneCur.status, 200);
		await h.flushAsync(120);

		assert.equal((await h.mo.getRuns({ ref: oldDone.id }))[0].state, 'done', 'Legacy zombie run must self-heal to done');
		const nextRuns = await h.mo.getRuns({ ref: nextNode.id });
		assert.equal(nextRuns.length, 1, 'Next card on wt-heal must be dispatched without being blocked by legacy done card');
		assert.equal(nextRuns[0].state, 'working');
	}
	finally {
		h.cleanup();
	}
});

test('Auto-Relay Deferred Worktree Re-Sweep: prevents same-worktree concurrent collision AND automatically dispatches deferred tasks when worktree frees via plan-done OR syncActiveRuns', async () => {
	const sessionStates = new Map();
	const h = createHarness({
		agentShowStateResolver: (sid) => ({
			state: sessionStates.get(sid) || 'working',
			lastAssistantMessage: sessionStates.get(sid) === 'done' ? '已完工' : '运行中',
		}),
	});
	try {
		const token = await h.start();
		const root = await h.mp.createNode({ title: 'Deferred Sweep Root', origin: 'api' });

		// Part 1: Intra-wave same-worktree serialization (P unlocks S1 & S2 on wt-serial)
		const p = await h.mp.createNode({ parentId: root.id, title: 'P: Unlock Pair', status: 'in_progress', origin: 'api' });
		const s1 = await h.mp.createNode({ parentId: root.id, title: 'S1: First on wt-serial', dependsOn: [p.id], worktree: 'wt-serial', origin: 'api' });
		const s2 = await h.mp.createNode({ parentId: root.id, title: 'S2: Second on wt-serial', dependsOn: [p.id], worktree: 'wt-serial', origin: 'api' });

		await h.callBridge(token, 'POST', '/mind/plan/update', { body: { ref: p.id, status: 'done' } });
		await h.flushAsync(100);

		// Only S1 is running; S2 MUST NOT collide concurrently into wt-serial, and MUST be queued in deferredWorktrees!
		assert.equal((await h.mo.getRuns({ ref: s1.id })).length, 1);
		assert.equal((await h.mo.getRuns({ ref: s1.id }))[0].state, 'working');
		assert.equal((await h.mo.getRuns({ ref: s2.id })).length, 0, 'S2 must not collide concurrently with active S1 on wt-serial');

		const relayMid = await h.callBridge(token, 'GET', '/mind/orca/relay');
		assert.ok(relayMid.body.deferredWorktrees?.['wt-serial']?.some(x => x.planId === s2.id), 'S2 must be recorded in deferredWorktrees');

		// Now S1 finishes (`plan done S1`) -> wt-serial frees up -> S2 MUST automatically re-sweep and dispatch!
		await h.callBridge(token, 'POST', '/mind/plan/update', { body: { ref: s1.id, status: 'done' } });
		await h.flushAsync(120);

		assert.equal((await h.mo.getRuns({ ref: s1.id }))[0].state, 'done');
		const s2Runs = await h.mo.getRuns({ ref: s2.id });
		assert.equal(s2Runs.length, 1, 'S2 must be automatically dispatched once S1 frees wt-serial');
		assert.equal(s2Runs[0].state, 'working');
		const relayAfterS1 = await h.callBridge(token, 'GET', '/mind/orca/relay');
		assert.equal(relayAfterS1.body.deferredWorktrees?.['wt-serial'], undefined, 'Deferred queue for wt-serial should be empty after S2 dispatches');

		// Part 2: Worktree held by a standalone/non-in_progress active run -> when `syncActiveRuns` sees it transition `working -> done`, deferred task re-sweeps!
		const holder = await h.mp.createNode({ parentId: root.id, title: 'Holder Card (read-only/non-in_progress)', status: 'todo', worktree: 'wt-ext', origin: 'api' });
		const holderRunRes = await h.mo.trigger({ kind: 'plan', planId: holder.id, preset: 'plan-execute', markInProgress: false });
		await h.flushAsync(50);
		assert.equal(holderRunRes.run.state, 'working');
		const holderSid = holderRunRes.run.orcaSessionId;
		sessionStates.set(holderSid, 'working');

		const q = await h.mp.createNode({ parentId: root.id, title: 'Q: Unlock AfterExt', status: 'in_progress', origin: 'api' });
		const afterExt = await h.mp.createNode({ parentId: root.id, title: 'AfterExt on wt-ext', dependsOn: [q.id], worktree: 'wt-ext', origin: 'api' });

		await h.callBridge(token, 'POST', '/mind/plan/update', { body: { ref: q.id, status: 'done' } });
		await h.flushAsync(100);
		assert.equal((await h.mo.getRuns({ ref: afterExt.id })).length, 0, 'AfterExt must wait while holder run is working on wt-ext');

		// Now Orca reports holder run finished (`done`) during `syncActiveRuns`!
		sessionStates.set(holderSid, 'done');
		await h.mo.syncActiveRuns({ runId: holderRunRes.run.runId });
		await h.flushAsync(120);

		assert.equal((await h.mo.getRuns({ ref: holder.id }))[0].state, 'done');
		const afterExtRuns = await h.mo.getRuns({ ref: afterExt.id });
		assert.equal(afterExtRuns.length, 1, 'AfterExt must automatically dispatch when syncActiveRuns transitions holder run from working -> done');
		assert.equal(afterExtRuns[0].state, 'working');
	}
	finally {
		h.cleanup();
	}
});
