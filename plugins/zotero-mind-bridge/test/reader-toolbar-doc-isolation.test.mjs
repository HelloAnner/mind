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

function createHarness() {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-doc-iso-test-'));
	const dataDir = path.join(tmpDir, 'Zotero');
	fs.mkdirSync(path.join(dataDir, 'mind-sources'), { recursive: true });

	// Seed mind-sources/index.json using the real { records, byKey } schema with two distinct PDF series
	fs.writeFileSync(
		path.join(dataDir, 'mind-sources', 'index.json'),
		JSON.stringify({
			version: 1,
			records: {
				'series-doc-a/v2': {
					seriesId: 'series-doc-a',
					version: 2,
					itemKey: 'DOC_A',
					attachmentKey: 'DOC_A',
					sourceDir: 'series-doc-a/v2',
					mainTex: 'main.tex',
				},
				'series-doc-a/v1': {
					seriesId: 'series-doc-a',
					version: 1,
					itemKey: 'DOC_A_OLD',
					attachmentKey: 'DOC_A_OLD',
					sourceDir: 'series-doc-a/v1',
					mainTex: 'main.tex',
				},
				'series-doc-b/v1': {
					seriesId: 'series-doc-b',
					version: 1,
					itemKey: 'DOC_B',
					attachmentKey: 'DOC_B',
					sourceDir: 'series-doc-b/v1',
					mainTex: 'main.tex',
				},
			},
			byKey: {
				DOC_A: 'series-doc-a/v2',
				DOC_A_OLD: 'series-doc-a/v1',
				DOC_B: 'series-doc-b/v1',
			},
		}, null, 2),
		'utf8'
	);

	const herdrCalls = [];
	const activeTimers = new Set();
	let sessionCounter = 1;

	const PathUtils = {
		join: (...parts) => path.join(...parts),
		parent: p => path.dirname(p),
		filename: p => path.basename(p),
	};

	const IOUtils = {
		async exists(p) {
			if (p === '/usr/local/bin/herdr' || p === '/opt/homebrew/bin/herdr' || p.endsWith('/.local/bin/herdr')) return true;
			return fs.existsSync(p);
		},
		async makeDirectory(p, opts = {}) {
			if (opts.ignoreExisting === false && fs.existsSync(p)) throw new Error(`EEXIST: ${p}`);
			fs.mkdirSync(p, { recursive: true });
		},
		async readUTF8(p) { return fs.readFileSync(p, 'utf8'); },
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

	const makeDoc = (id, key, title) => ({
		id,
		key,
		deleted: false,
		isAttachment: () => true,
		isNote: () => false,
		isRegularItem: () => false,
		attachmentContentType: 'application/pdf',
		getField: (f) => (f === 'title' ? title : ''),
		getCollections: () => [],
		getAnnotations: () => [],
	});

	const mockDocs = new Map([
		['DOC_A', makeDoc(101, 'DOC_A', 'fx-agent ToolRuntime 架构与全链路设计规格')],
		['DOC_A_OLD', makeDoc(100, 'DOC_A_OLD', 'fx-agent ToolRuntime 架构与全链路设计规格')],
		['DOC_B', makeDoc(102, 'DOC_B', '2026-12-21 悟帆（Wufan）企业级 Agent 沙箱架构设计')],
		['DOC_C', makeDoc(103, 'DOC_C', '2026-12-28 独立外部 PDF（无归档源码）')],
	]);

	const Subprocess = {
		async call({ command, arguments: rawArgs }) {
			const isSshRemote = command === '/bin/sh' && rawArgs.some(a => String(a).includes('/usr/bin/ssh'));
			let stdinBuf = '';
			let resolvePayload = null;
			let payloadReady = new Promise(r => { resolvePayload = r; });

			const computePayload = (args, envOverride = null) => {
				const machineIdx = args.indexOf('--machine');
				const env = envOverride || (machineIdx >= 0 ? args[machineIdx + 1] : 'local');
				const cleanArgs = machineIdx >= 0
					? [...args.slice(0, machineIdx), ...args.slice(machineIdx + 2)]
					: [...args];
				herdrCalls.push({ command, args: cleanArgs, env });

				if (cleanArgs[0] === 'status') return 'server:\n  status: running\n';
				if (cleanArgs[0] === 'machine' && cleanArgs[1] === 'list') {
					return JSON.stringify([{ id: 'm-1002', label: '1002', host: '1002' }]);
				}
				if (cleanArgs[0] === 'workspace' && cleanArgs[1] === 'list') {
					return JSON.stringify({
						result: {
							type: 'workspaces',
							workspaces: [{ workspace_id: 'w27', label: '~', cwd: '/Users/anner' }],
						},
					});
				}
				if (cleanArgs[0] === 'pane' && cleanArgs[1] === 'list') {
					return JSON.stringify({ result: { type: 'panes', panes: [] } });
				}
				if (cleanArgs[0] === 'tab' && cleanArgs[1] === 'create') {
					const n = sessionCounter++;
					return JSON.stringify({
						result: {
							type: 'tab_created',
							tab: { tab_id: `w27:t${n}` },
							root_pane: { pane_id: `w27:p${n}` },
						},
					});
				}
				if (cleanArgs[0] === 'pane' && cleanArgs[1] === 'run') return '';
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'wait') {
					const paneId = cleanArgs[2] || 'w27:p1';
					return JSON.stringify({ result: { type: 'agent', agent: { pane_id: paneId, agent: 'agy', agent_status: 'idle' } } });
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'prompt') {
					const paneId = cleanArgs[2] || 'w27:p1';
					return JSON.stringify({ result: { type: 'ok', pane_id: paneId } });
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'get') {
					const paneId = cleanArgs[2] || 'w27:p1';
					return JSON.stringify({ result: { type: 'agent', agent: { pane_id: paneId, agent: 'agy', agent_status: 'working' } } });
				}
				return JSON.stringify({ result: { type: 'ok' } });
			};

			if (!isSshRemote) {
				payloadReady = Promise.resolve(computePayload(rawArgs, null));
			}

			let readOnce = false;
			return {
				stdin: {
					async write(chunk) { stdinBuf += String(chunk || ''); },
					async close() {
						if (isSshRemote) {
							let parsedArgs = [];
							try { parsedArgs = JSON.parse(stdinBuf); } catch (_) {}
							const sshHost = rawArgs[rawArgs.length - 2] || '1002';
							resolvePayload(computePayload(parsedArgs, sshHost));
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
				stderr: { async readString() { return ''; } },
				async wait() { await payloadReady; return { exitCode: 0 }; },
				kill() {},
			};
		},
	};

	const makeFakeEl = () => ({
		className: '',
		textContent: '',
		style: {},
		dataset: {},
		setAttribute() {},
		appendChild() {},
		remove() {},
		classList: { toggle() {}, remove() {}, add() {} },
	});
	const win = {
		document: {
			hidden: false,
			addEventListener() {},
			createElementNS: () => makeFakeEl(),
			createElement: () => makeFakeEl(),
			getElementById: () => null,
			querySelector: () => null,
			documentElement: makeFakeEl(),
			body: makeFakeEl(),
		},
		addEventListener() {},
		dispatchEvent() {},
		Zotero_Tabs: { selectedID: 'zotero-pane' },
	};

	const Zotero = {
		version: '11.0.TEST',
		DataDirectory: { dir: dataDir },
		Libraries: { userLibraryID: 1 },
		debug() {},
		logError() {},
		getMainWindow: () => win,
		Server: { Endpoints: {} },
		Items: {
			async getByLibraryAndKeyAsync(_libID, key) {
				return mockDocs.get(key) || null;
			},
			getByLibraryAndKey(_libID, key) {
				return mockDocs.get(key) || null;
			},
		},
		Collections: { get() { return null; } },
	};

	const sandbox = {
		window: win,
		document: win.document,
		CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
		Zotero,
		ZoteroPane: null,
		Services: {
			obs: { notifyObservers() {} },
			dirsvc: { get: () => ({ path: tmpDir }) },
		},
		Ci: { nsIFile: {} },
		crypto: globalThis.crypto,
		IOUtils,
		PathUtils,
		ChromeUtils: {
			importESModule: () => ({ Subprocess }),
			import: () => ({ Subprocess }),
		},
		Components: { utils: { cloneInto: v => v } },
		URLSearchParams,
		console,
		setTimeout: (fn, ms) => {
			const t = setTimeout(() => { activeTimers.delete(t); fn(); }, ms);
			if (typeof t.unref === 'function') t.unref();
			activeTimers.add(t);
			return t;
		},
		clearTimeout: (t) => { activeTimers.delete(t); clearTimeout(t); },
		setInterval: () => 999,
		clearInterval: () => {},
		Date,
		Math,
		JSON,
		Promise,
		Map,
		Set,
		Array,
		Object,
		String,
		Number,
		Boolean,
		RegExp,
		Error,
		parseInt,
		parseFloat,
		isNaN,
		isFinite,
		process,
	};

	const ctx = vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(MIND_PLAN_PATH, 'utf8'), ctx, { filename: 'mindPlan.js' });
	sandbox.ZoteroMindPlan = win.ZoteroMindPlan;
	vm.runInContext(fs.readFileSync(MIND_HERDR_PATH, 'utf8'), ctx, { filename: 'mindHerdr.js' });
	sandbox.ZoteroMindHerdr = win.ZoteroMindHerdr;
	sandbox.ZoteroMindOrca = win.ZoteroMindOrca;

	return {
		tmpDir,
		dataDir,
		herdrCalls,
		mp: win.ZoteroMindPlan,
		mo: win.ZoteroMindHerdr,
		async init() {
			await win.ZoteroMindPlan.ensureLoaded();
			await win.ZoteroMindHerdr.ensureLoaded();
		},
		cleanup() {
			for (const t of activeTimers) clearTimeout(t);
			fs.rmSync(tmpDir, { recursive: true, force: true });
		},
	};
}

async function waitFor(predicate, timeoutMs = 2000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await predicate()) return;
		await new Promise(r => setTimeout(r, 20));
	}
	throw new Error('Timed out waiting for condition');
}

test('1. Two PDFs sharing the same Plan node isolate Reader toolbar status, dedup, and sticky Herdr sessions', async () => {
	const h = createHarness();
	try {
		await h.init();

		// Create a Plan node referencing BOTH DOC_A and DOC_B (plus DOC_C without mind-sources seriesId)
		const created = await h.mp.createNode({
			title: '[灵魂日更] 共享 Plan 节点',
			status: 'in_progress',
			humanGate: 'review',
			docs: [
				{ key: 'DOC_A', title: 'fx-agent ToolRuntime 架构与全链路设计规格', format: 'PDF' },
				{ key: 'DOC_B', title: '2026-12-21 悟帆（Wufan）企业级 Agent 沙箱架构设计', format: 'PDF' },
				{ key: 'DOC_C', title: '2026-12-28 独立外部 PDF', format: 'PDF' },
			],
		});
		const sharedPlanId = created.id;

		// Trigger pdf-revise for DOC_A
		const resA = await h.mo.trigger({
			kind: 'doc',
			docKey: 'DOC_A',
			planId: sharedPlanId,
			preset: 'pdf-revise',
		});
		assert.equal(resA.ok, true);
		await waitFor(async () => {
			const r = (await h.mo.getRuns()).find(x => x.runId === resA.run.runId);
			return r && r.state === 'working' && r.paneId;
		});
		const runA = (await h.mo.getRuns()).find(x => x.runId === resA.run.runId);

		// DOC_A toolbar MUST show working; DOC_A_OLD (same series) MUST also match via seriesId
		const stA = await h.mo.getReaderToolbarState('DOC_A');
		assert.equal(stA.state, 'working');
		assert.equal(stA.runId, runA.runId);

		const stAOld = await h.mo.getReaderToolbarState('DOC_A_OLD');
		assert.equal(stAOld.state, 'working');
		assert.equal(stAOld.runId, runA.runId);

		// DOC_B and DOC_C share the same Plan node, so their toolbars MUST remain idle (NOT "Herdr 修订中")!
		const stB = await h.mo.getReaderToolbarState('DOC_B');
		assert.equal(stB.state, 'idle', 'DOC_B must NOT inherit DOC_A active pdf-revise status via shared planId');
		assert.equal(stB.runId, '');

		const stC = await h.mo.getReaderToolbarState('DOC_C');
		assert.equal(stC.state, 'idle', 'DOC_C (no seriesId) must NOT inherit DOC_A active status via shared planId');
		assert.equal(stC.runId, '');

		// Same-doc dedup MUST still block re-triggering DOC_A while it is active
		await assert.rejects(
			() => h.mo.trigger({ kind: 'doc', docKey: 'DOC_A', planId: sharedPlanId, preset: 'pdf-revise' }),
			(err) => err?.code === 'ACTIVE_RUN_EXISTS'
		);

		// Triggering pdf-revise for DOC_B MUST succeed in parallel and allocate a SEPARATE Herdr pane!
		const resB = await h.mo.trigger({
			kind: 'doc',
			docKey: 'DOC_B',
			planId: sharedPlanId,
			preset: 'pdf-revise',
		});
		assert.equal(resB.ok, true);
		await waitFor(async () => {
			const r = (await h.mo.getRuns()).find(x => x.runId === resB.run.runId);
			return r && r.state === 'working' && r.paneId;
		});
		const runB = (await h.mo.getRuns()).find(x => x.runId === resB.run.runId);
		assert.notEqual(runB.paneId, runA.paneId, 'DOC_B MUST get its own Herdr pane instead of hijacking DOC_A sticky session');

		// Verify sessions.json does NOT cross-bind doc runs under plan:<sharedPlanId>
		const sessions = JSON.parse(fs.readFileSync(path.join(h.dataDir, 'mind-herdr', 'sessions.json'), 'utf8'));
		assert.equal(sessions.entries[`plan:${sharedPlanId}`], undefined, 'Doc runs must not write plan:* sticky bindings');
		assert.equal(sessions.entries['series:series-doc-a']?.paneId, runA.paneId);
		assert.equal(sessions.entries['series:series-doc-b']?.paneId, runB.paneId);

		// Now both DOC_A and DOC_B show their own independent working run, while DOC_C is still idle
		const stA2 = await h.mo.getReaderToolbarState('DOC_A');
		const stB2 = await h.mo.getReaderToolbarState('DOC_B');
		const stC2 = await h.mo.getReaderToolbarState('DOC_C');
		assert.equal(stA2.runId, runA.runId);
		assert.equal(stB2.runId, runB.runId);
		assert.equal(stC2.state, 'idle');
	}
	finally {
		h.cleanup();
	}
});

test('2. plan-execute run on a Plan node does NOT lock or bleed into attached PDF Reader toolbars', async () => {
	const h = createHarness();
	try {
		await h.init();

		const created = await h.mp.createNode({
			title: 'PR-G2：接入知识库读写',
			status: 'todo',
			docs: [
				{ key: 'DOC_A', title: 'fx-agent ToolRuntime 架构与全链路设计规格', format: 'PDF' },
				{ key: 'DOC_B', title: '2026-12-21 悟帆（Wufan）企业级 Agent 沙箱架构设计', format: 'PDF' },
			],
		});

		const resPlan = await h.mo.trigger({
			kind: 'plan',
			planId: created.id,
			preset: 'plan-execute',
		});
		assert.equal(resPlan.ok, true);
		await waitFor(async () => {
			const r = (await h.mo.getRuns()).find(x => x.runId === resPlan.run.runId);
			return r && r.state === 'working';
		});

		const stA = await h.mo.getReaderToolbarState('DOC_A');
		const stB = await h.mo.getReaderToolbarState('DOC_B');
		assert.equal(stA.state, 'idle', 'plan-execute must not lock DOC_A reader toolbar');
		assert.equal(stB.state, 'idle', 'plan-execute must not lock DOC_B reader toolbar');
	}
	finally {
		h.cleanup();
	}
});

test('3. Legacy plan:* sticky session in sessions.json is NOT hijacked when revising a sibling PDF', async () => {
	const h = createHarness();
	try {
		await h.init();

		const created = await h.mp.createNode({
			title: '遗留会话兼容测试',
			status: 'in_progress',
			humanGate: 'review',
			docs: [
				{ key: 'DOC_A', title: 'fx-agent ToolRuntime 架构与全链路设计规格', format: 'PDF' },
				{ key: 'DOC_B', title: '2026-12-21 悟帆（Wufan）企业级 Agent 沙箱架构设计', format: 'PDF' },
			],
		});

		// Simulate pre-fix sessions.json containing plan:<nodeId> pointing to DOC_A's pane w27:pJ
		const h2 = createHarness();
		try {
			const nowIso = new Date().toISOString();
			const expIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
			const sharedPlanId = 'plan_legacy_shared_1';
			fs.mkdirSync(path.join(h2.dataDir, 'mind-plan'), { recursive: true });
			fs.writeFileSync(path.join(h2.dataDir, 'mind-plan', 'plans.json'), JSON.stringify({
				version: 1,
				rev: 1,
				nodes: [{
					id: sharedPlanId,
					parentId: null,
					kind: 'plan',
					title: '遗留会话兼容测试',
					status: 'in_progress',
					humanGate: 'review',
					docs: [
						{ key: 'DOC_A', title: 'fx-agent ToolRuntime', format: 'PDF' },
						{ key: 'DOC_B', title: 'Wufan Sandbox', format: 'PDF' },
					],
				}],
			}, null, 2), 'utf8');
			fs.mkdirSync(path.join(h2.dataDir, 'mind-herdr'), { recursive: true });
			fs.writeFileSync(path.join(h2.dataDir, 'mind-herdr', 'sessions.json'), JSON.stringify({
				version: 1,
				ttlDays: 7,
				updatedAt: nowIso,
				entries: {
					'series:series-doc-a': {
						bindingKey: 'series:series-doc-a',
						orcaSessionId: 'w27:pJ',
						paneId: 'w27:pJ',
						env: '1002',
						docKey: 'DOC_A',
						seriesId: 'series-doc-a',
						planId: sharedPlanId,
						createdAt: nowIso,
						lastUsedAt: nowIso,
						expiresAt: expIso,
					},
					[`plan:${sharedPlanId}`]: {
						bindingKey: `plan:${sharedPlanId}`,
						orcaSessionId: 'w27:pJ',
						paneId: 'w27:pJ',
						env: '1002',
						docKey: 'DOC_A',
						seriesId: 'series-doc-a',
						planId: sharedPlanId,
						createdAt: nowIso,
						lastUsedAt: nowIso,
						expiresAt: expIso,
					},
				},
			}, null, 2), 'utf8');

			await h2.init();
			const resB = await h2.mo.trigger({
				kind: 'doc',
				docKey: 'DOC_B',
				planId: sharedPlanId,
				preset: 'pdf-revise',
			});
			await waitFor(async () => {
				const r = (await h2.mo.getRuns()).find(x => x.runId === resB.run.runId);
				return r && r.state === 'working' && r.paneId;
			});
			const runB = (await h2.mo.getRuns()).find(x => x.runId === resB.run.runId);
			assert.notEqual(runB.paneId, 'w27:pJ', 'DOC_B must NOT reuse legacy plan:* pane w27:pJ belonging to DOC_A');
		}
		finally {
			h2.cleanup();
		}
	}
	finally {
		h.cleanup();
	}
});
