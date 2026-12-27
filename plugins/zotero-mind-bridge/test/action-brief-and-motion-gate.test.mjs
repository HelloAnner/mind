import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
	buildGateMetaBlock,
	buildLatexSource,
	formatDuration,
	parseSrt,
	parseVersionFromFilename,
	scanRedLines,
} from '../../../scripts/motion-version-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const MIND_PLAN_PATH = path.join(REPO_ROOT, 'zotero/chrome/content/zotero/mindPlan.js');
const MIND_HERDR_PATH = path.join(REPO_ROOT, 'zotero/chrome/content/zotero/mindHerdr.js');
const BRIDGE_PATH = path.join(REPO_ROOT, 'plugins/zotero-mind-bridge/src/bridge.js');

function createHarness() {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-m2-test-'));
	const dataDir = path.join(tmpDir, 'Zotero');
	fs.mkdirSync(dataDir, { recursive: true });
	const tokenDir = path.join(tmpDir, '.config', 'zmind');
	fs.mkdirSync(tokenDir, { recursive: true });

	const endpoints = new Map();
	const orcaCalls = [];
	const activeTimers = new Set();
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

	const mockDocs = new Map([
		['VIDPDFV5', {
			id: 2005,
			key: 'VIDPDFV5',
			deleted: false,
			isAttachment: () => true,
			isNote: () => false,
			isRegularItem: () => false,
			getField: (f) => (f === 'title' ? '2026-12-26 Moot_产研协作发布片 v5 成片核验单' : ''),
			getCollections: () => [],
			getAnnotations: () => [
				{
					key: 'ANNV5001',
					annotationType: 'highlight',
					annotationColor: '#ff6666',
					annotationPageLabel: '2',
					annotationText: '00:22 场景 3',
					annotationComment: '第 22 秒字幕字体偏小且右侧图标被遮挡，请放大 15% 并重剪 v6',
				},
				{
					key: 'ANNV5002',
					annotationType: 'highlight',
					annotationColor: '#ffd400',
					annotationPageLabel: '2',
					annotationText: '00:05 场景 1',
					annotationComment: '',
				},
			],
		}],
		['CVAUD26A', {
			id: 2006,
			key: 'CVAUD26A',
			deleted: false,
			isAttachment: () => true,
			isNote: () => false,
			isRegularItem: () => false,
			attachmentContentType: 'application/pdf',
			getField: (f) => (f === 'title' ? '2026-12-26 双语简历重铸与量化指标审计单' : ''),
			getCollections: () => [],
			getAnnotations: () => [],
		}],
		['CVSUP26B', {
			id: 2007,
			key: 'CVSUP26B',
			deleted: false,
			isAttachment: () => true,
			isNote: () => false,
			isRegularItem: () => false,
			attachmentContentType: 'application/pdf',
			getField: (f) => (f === 'title' ? '2026-12-26 Target 30 投递作战表' : ''),
			getCollections: () => [],
			getAnnotations: () => [],
		}],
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
				orcaCalls.push({ command, args: [...args, ...(envOverride ? ['--machine', envOverride] : [])], env });

				if (cleanArgs[0] === 'status') {
					return 'server:\n  status: running\n';
				}
				if (cleanArgs[0] === 'machine' && cleanArgs[1] === 'list') {
					return JSON.stringify([
						{ id: 'm-1002', label: '1002', host: '1002' },
						{ id: 'm-1003', label: '1003', host: '1003' },
					]);
				}
				if (cleanArgs[0] === 'workspace' && cleanArgs[1] === 'list') {
					const workspaces = env === '1003'
						? [{ workspace_id: 'w1003m', label: 'motion', cwd: '/Users/anner/motion' }]
						: [
							{ workspace_id: 'w1', label: 'mind', cwd: '/Users/anner/mind' },
							{ workspace_id: 'w2', label: '~', cwd: '/Users/anner' },
						];
					return JSON.stringify({ result: { type: 'workspaces', workspaces } });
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
					const wid = wsIdx >= 0 ? cleanArgs[wsIdx + 1] : 'w1';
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
					const paneId = cleanArgs[2] || 'w1:p1';
					return JSON.stringify({ result: { type: 'agent', agent: { pane_id: paneId, agent: 'agy', agent_status: 'idle' } } });
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'prompt') {
					const paneId = cleanArgs[2] || 'w1:p1';
					return JSON.stringify({ result: { type: 'ok', pane_id: paneId } });
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'get') {
					const paneId = cleanArgs[2] || 'w1:p1';
					return JSON.stringify({ result: { type: 'agent', agent: { pane_id: paneId, agent: 'agy', agent_status: 'working' } } });
				}
				if (cleanArgs[0] === 'agent' && cleanArgs[1] === 'read') {
					return 'OK\n';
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
	vm.runInContext(fs.readFileSync(BRIDGE_PATH, 'utf8'), ctx, { filename: 'bridge.js' });

	return {
		tmpDir,
		dataDir,
		orcaCalls,
		mp: win.ZoteroMindPlan,
		mo: win.ZoteroMindOrca,
		bridge: Zotero.MindBridge,
		async init() {
			await win.ZoteroMindPlan.ensureLoaded();
			await win.ZoteroMindOrca.ensureLoaded();
			await Zotero.MindBridge.startup();
			for (const [k, v] of Object.entries(Zotero.Server.Endpoints)) endpoints.set(k, v);
		},
		cleanup() {
			for (const t of activeTimers) clearTimeout(t);
			activeTimers.clear();
			fs.rmSync(tmpDir, { recursive: true, force: true });
		},
	};
}

test('1. action-brief-pdf preset: prompt materialized, rendered & auto-routed away from 1001 local to 1002', async () => {
	const h = createHarness();
	try {
		await h.init();

		// Verify materialized prompt file exists on disk
		const promptPath = path.join(h.dataDir, 'mind-herdr', 'prompts', 'action-brief-pdf.md');
		assert.ok(fs.existsSync(promptPath), 'action-brief-pdf.md must be materialized automatically');
		const tpl = await h.mo.getPromptTemplate('action-brief-pdf');
		assert.match(tpl, /2–4 页/);
		assert.match(tpl, /Warm-Stone/);
		assert.match(tpl, /humanGate/);

		// Create a plan card bound to local (1001)
		const rootLocal = await h.mp.createNode({
			title: 'Mind 控制面底座树',
			orcaTarget: { env: 'local', repoId: '51d665e7-5f69-4bbd-95c7-ac687449c419', repoName: 'mind', worktreePath: '/Users/anner/mind' },
			origin: 'cli',
		});
		const taskCard = await h.mp.createNode({
			parentId: rootLocal.id,
			title: '非文档代码改造卡',
			deliverable: 'commit SHA + 核验 PDF',
			criteria: '输出 2-4 页核验 PDF 挂接门禁',
			origin: 'cli',
		});

		// Normal plan-execute stays on local (1001)
		const rExec = await h.mo.resolveTarget({ planId: taskCard.id, preset: 'plan-execute' });
		assert.equal(rExec.target.env, 'local');

		// action-brief-pdf automatically routes off local (1001) -> 1002 compute host!
		const rBrief = await h.mo.resolveTarget({ planId: taskCard.id, preset: 'action-brief-pdf' });
		assert.equal(rBrief.target.env, '1002');
		assert.match(rBrief.reason, /action-brief-pdf 自动路由至 1002/);

		// Explicit env override (e.g. 1003) is still respected
		const rExplicit = await h.mo.resolveTarget({ planId: taskCard.id, preset: 'action-brief-pdf', overrides: { env: '1003' } });
		assert.equal(rExplicit.target.env, '1003');
	}
	finally {
		h.cleanup();
	}
});

test('2. parseMotionGateMeta detects [vN 成片确认] & metadata blocks and ignores non-gate/edit nodes', async () => {
	const h = createHarness();
	try {
		await h.init();

		const m1 = h.mo.parseMotionGateMeta({
			id: 'plan_g1',
			title: '[v5 成片确认] Moot_产研协作发布片（00:56 · 1920x1080）',
			humanGate: 'review',
			note: buildGateMetaBlock({
				role: 'gate',
				version: 5,
				project: 'Moot_产研协作发布片',
				baseName: 'Moot_产研协作发布片',
				episodeDir: 'projects/moot/D-product-launch-pv_产品发布片_产研协作工作台',
				mp4Path: 'projects/moot/D-product-launch-pv_产品发布片_产研协作工作台/04-交付/Moot_产研协作发布片_v5.mp4',
				parentPlanId: 'plan_parent',
			}),
		});
		assert.equal(m1.isVideoGate, true);
		assert.equal(m1.version, 5);
		assert.equal(m1.nextVersion, 6);
		assert.equal(m1.env, '1003');
		assert.equal(m1.episodeDir, 'projects/moot/D-product-launch-pv_产品发布片_产研协作工作台');

		// Also matches existing Gate-B1b style title without metadata block
		const m2 = h.mo.parseMotionGateMeta({
			id: 'plan_g2',
			title: 'Gate-B1b [01-03 晚 · ToolRuntime v8 成片确认节点] 审阅《企业级 ToolRuntime 科普片 v8 核验单》PDF',
			humanGate: 'review',
			note: '',
		});
		assert.equal(m2.isVideoGate, true);
		assert.equal(m2.version, 8);
		assert.equal(m2.nextVersion, 9);

		// Rejects edit node (role=edit) & regular non-video PDF gate
		assert.equal(h.mo.parseMotionGateMeta({
			id: 'plan_e6',
			title: '[v6 重剪] Moot_产研协作发布片（按 v5 批注修订）',
			humanGate: '',
			note: '[motion-version-gate]\nrole=edit\nversion=6',
		}), null);

		assert.equal(h.mo.parseMotionGateMeta({
			id: 'plan_doc',
			title: 'Gate-A1 审阅双语简历 PDF',
			humanGate: 'annotate',
			note: '',
		}), null);
	}
	finally {
		h.cleanup();
	}
});

test('3. Rejecting [v5 成片确认] via Reader「已批注」auto-derives v6 edit + auto-shifted v6 gate, rewires Publish & dispatches 1003', async () => {
	const h = createHarness();
	try {
		await h.init();

		const parent = await h.mp.createNode({
			title: 'B2.1 Moot 产研协作发布片',
			orcaTarget: { env: '1003', repoId: 'e450bad6-d980-4e8d-972c-5aa5ceed8391', repoName: 'motion', worktreePath: '/Users/anner/motion' },
			origin: 'cli',
		});

		// Pre-occupy 2026-12-27 21:00-21:45 with another humanGate to verify autoShift collision protection
		await h.mp.createNode({
			title: 'Other Evening Reading Gate',
			humanGate: 'reading',
			schedule: { date: '2026-12-27', startTime: '21:00', endTime: '21:45' },
			origin: 'cli',
		});

		// Create [v5 成片确认] gate at 2026-12-27 21:50-22:35 with VIDPDFV5 attached
		const v5Gate = await h.mp.createNode({
			parentId: parent.id,
			title: '[v5 成片确认] Moot_产研协作发布片（00:56 · 1920x1080）',
			humanGate: 'review',
			schedule: { date: '2026-12-27', startTime: '21:50', endTime: '22:35' },
			docs: [{ key: 'VIDPDFV5', title: '2026-12-26 Moot_产研协作发布片 v5 成片核验单', format: 'PDF' }],
			note: buildGateMetaBlock({
				role: 'gate',
				version: 5,
				project: 'Moot_产研协作发布片',
				baseName: 'Moot_产研协作发布片',
				episodeDir: 'projects/moot/D-product-launch-pv_产品发布片_产研协作工作台',
				mp4Path: 'projects/moot/D-product-launch-pv_产品发布片_产研协作工作台/04-交付/Moot_产研协作发布片_v5.mp4',
				parentPlanId: parent.id,
			}),
			origin: 'cli',
		});

		// Create downstream Publish node depending on v5Gate
		const publishNode = await h.mp.createNode({
			parentId: parent.id,
			title: 'B3 正式发布 Moot 成片',
			dependsOn: [v5Gate.id],
			origin: 'cli',
		});

		// Simulate user clicking「已批注」in Reader on VIDPDFV5
		const res = await h.mo.handleReaderDecision({
			docKey: 'VIDPDFV5',
			planId: v5Gate.id,
			decision: 'annotated',
		});
		assert.equal(res.ok, true);
		assert.equal(res.motionDerived.fromVersion, 5);
		assert.equal(res.motionDerived.toVersion, 6);
		assert.ok(res.motionDerived.editNode.id);
		assert.ok(res.motionDerived.nextGateNode.id);
		assert.deepEqual([...res.motionDerived.rewiredIds], [publishNode.id]);

		// Allow async Orca launch to run
		await new Promise(r => setTimeout(r, 40));

		const store = await h.mp.ensureLoaded();
		const updatedV5 = store.nodes.find(n => n.id === v5Gate.id);
		const v6Edit = store.nodes.find(n => n.id === res.motionDerived.editNode.id);
		const v6Gate = store.nodes.find(n => n.id === res.motionDerived.nextGateNode.id);
		const updatedPub = store.nodes.find(n => n.id === publishNode.id);

		// 1. v5 gate marked done (superseded)
		assert.equal(updatedV5.status, 'done');
		// 2. v6 edit node created with 1003:motion, empty worktree, depends on v5Gate, and dispatched
		assert.match(v6Edit.title, /^\[v6 重剪\]/);
		assert.equal(v6Edit.worktree, '');
		assert.equal(v6Edit.humanGate, '');
		assert.deepEqual([...v6Edit.dependsOn], [v5Gate.id]);
		assert.equal(v6Edit.orcaTarget.env, '1003');
		assert.equal(v6Edit.status, 'in_progress');
		// 3. v6 gate created with humanGate=review, depends on v6Edit, non-overlapping schedule
		assert.match(v6Gate.title, /^\[v6 成片确认\]/);
		assert.equal(v6Gate.humanGate, 'review');
		assert.deepEqual([...v6Gate.dependsOn], [v6Edit.id]);
		assert.notEqual(`${v6Gate.schedule.date} ${v6Gate.schedule.startTime}`, '2026-12-27 21:00');
		// 4. Publish node rewired from v5Gate -> v6Gate so it stays blocked!
		assert.deepEqual([...updatedPub.dependsOn], [v6Gate.id]);
		// 5. Herdr prompt went to --machine 1003 with v5 annotation comment & hook command
		const promptCall = h.orcaCalls.find(c => c.args.includes('agent') && c.args.includes('prompt') && c.env === '1003');
		assert.ok(promptCall, 'Expected Herdr agent prompt on env 1003');
		const pIdx = promptCall.args.indexOf('prompt');
		const sentPrompt = promptCall.args[pIdx + 2];
		assert.match(sentPrompt, /第 22 秒字幕字体偏小/);
		assert.match(sentPrompt, /motion_version_gate\.mjs/);

		// 6. Bridge endpoint POST /mind/herdr/motion-reject & legacy /mind/orca/motion-reject dry-run & idempotency
		const dry = await h.bridge.invoke('POST', '/mind/herdr/motion-reject', {
			data: { planId: v5Gate.id, dryRun: true },
		});
		assert.equal(dry.ok, true);
		assert.equal(dry.wouldCreateEdit, false, 'v6 edit node already exists (idempotent)');
		assert.equal(dry.wouldCreateNextGate, false, 'v6 gate node already exists (idempotent)');
		const dryAlias = await h.bridge.invoke('POST', '/mind/orca/motion-reject', {
			data: { planId: v5Gate.id, dryRun: true },
		});
		assert.equal(dryAlias.ok, true);
	}
	finally {
		h.cleanup();
	}
});

test('4. motion-version-gate pure helpers: filename parser, SRT parser, red-line scanner & LaTeX generator', () => {
	assert.deepEqual(parseVersionFromFilename('Moot_产研协作发布片_v5.mp4'), {
		version: 5,
		stem: 'Moot_产研协作发布片',
		filename: 'Moot_产研协作发布片_v5.mp4',
	});
	assert.deepEqual(parseVersionFromFilename('GPT-6.3-Astra-导演版-v4.mp4'), {
		version: 4,
		stem: 'GPT-6.3-Astra-导演版',
		filename: 'GPT-6.3-Astra-导演版-v4.mp4',
	});
	assert.equal(parseVersionFromFilename('clip_v12_202612261530.mp4').version, 12);
	assert.equal(parseVersionFromFilename('intro-no-version.mp4'), null);
	assert.equal(formatDuration(125.7), '02:05');

	const cues = parseSrt(`1\n00:00:01,200 --> 00:00:04,500\n今天演示三机协同控制面\n\n2\n00:00:05,000 --> 00:00:08,100\n测试地址 192.168.101.203 和 demo.fineres.com\n`);
	assert.equal(cues.length, 2);
	assert.equal(cues[0].startLabel, '00:01');

	const findings = scanRedLines(cues, '安全标题', ['内部机密词']);
	assert.equal(findings.length, 2);
	assert.equal(findings[0].match, '192.168.101.203');
	assert.equal(findings[1].match, 'demo.fineres.com');

	const tex = buildLatexSource({
		dateStr: '2026-12-26',
		baseName: 'Moot_100%_发布片',
		version: 5,
		mp4RelPath: 'projects/moot/04-交付/Moot_v5.mp4',
		probe: { durationSec: 56, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', audioCodec: 'aac', bitrateKbps: 4200, fileSizeMB: 31.2 },
		keyframes: [{ index: 1, sec: 10, timeLabel: '00:10', caption: '首屏', relPath: 'figures/kf-01.png' }],
		chapters: [{ startSec: 0, endSec: 56, title: '主流程' }],
		cues,
		redlineFindings: findings,
		parentPlanId: 'plan_abc',
		episodeRelDir: 'projects/moot',
	});
	assert.match(tex, /Moot\\_100\\%\\_发布片/);
	assert.match(tex, /\\includegraphics\[width=\\linewidth\]\{figures\/kf-01\.png\}/);
	assert.match(tex, /192\.168\.101\.203/);
	assert.match(tex, /已批注/);
});

test('5. Auto-Relay hitting a newly unlocked humanGate auto-inherits upstream deliverable PDFs (from deliverable key + docs) into gate.docs', async () => {
	const h = createHarness();
	try {
		await h.init();

		const root = await h.mp.createNode({
			title: '大厂求职泳道',
			origin: 'cli',
		});

		// Upstream execution card A2: has CVSUP26B attached in docs AND outputs CVAUD26A in deliverable (plus a git SHA D111FC15 that is NOT a Zotero item)
		const a2 = await h.mp.createNode({
			parentId: root.id,
			title: 'A2 编译双语简历审计 PDF',
			status: 'in_progress',
			deliverable: 'commit d111fc15 (D111FC15) | PDF: CVAUD26A《双语简历重铸与量化指标审计单》',
			docs: [{ key: 'CVSUP26B', title: '2026-12-26 Target 30 投递作战表', format: 'PDF' }],
			origin: 'cli',
		});

		// Downstream humanGate card Gate-A1: initially has NO docs attached! (scheduled today so Inbox Zero surfaces it immediately)
		const todayStr = new Date().toISOString().slice(0, 10);
		const gateA1 = await h.mp.createNode({
			parentId: root.id,
			title: 'Gate-A1 核准双语简历与投递作战表',
			humanGate: 'annotate',
			dependsOn: [a2.id],
			schedule: { date: todayStr, startTime: '21:00', endTime: '21:50' },
			docs: [],
			origin: 'cli',
		});

		// Mark A2 done and trigger handlePlanDoneAutoRelay
		const beforeWaiting = h.mp.getExecutionPlan().waitingHuman.map(n => n.id);
		await h.mp.updateNode(a2.id, { status: 'done' }, { origin: 'cli', actor: 'test', immediatePersist: true });
		const relayRes = await h.mo.handlePlanDoneAutoRelay({
			newlyDoneIds: [a2.id],
			beforeWaitingHumanIds: beforeWaiting,
			actor: 'test',
		});

		assert.equal(relayRes.ok, true);
		assert.equal(relayRes.dispatched.length, 0, 'Must stop at humanGate and not dispatch');
		assert.equal(relayRes.stoppedAtGates.length, 1);
		assert.equal(relayRes.stoppedAtGates[0].id, gateA1.id);
		assert.deepEqual(
			[...relayRes.stoppedAtGates[0].inheritedDocs.map(d => d.key)],
			['CVAUD26A', 'CVSUP26B'],
			'Must inherit deliverable PDF first (CVAUD26A), then upstream docs (CVSUP26B), and ignore fake git SHA D111FC15'
		);

		// Verify persisted Gate-A1.docs and Waiting Queue point straight to the newly delivered PDF!
		const store = await h.mp.ensureLoaded();
		const updatedGate = store.nodes.find(n => n.id === gateA1.id);
		assert.deepEqual(
			[...updatedGate.docs.map(d => d.key)],
			['CVAUD26A', 'CVSUP26B']
		);

		const wq = await h.mo.getWaitingQueue();
		const gateRow = wq.items.find(x => x.planId === gateA1.id);
		assert.ok(gateRow, 'Gate-A1 must surface in「等待处理」');
		assert.equal(gateRow.docKey, 'CVAUD26A', 'Primary doc in Waiting Queue must be the newly produced deliverable PDF');

		// Verify plan-execute prompt template explicitly mentions zmind plan doc add <gateId> <pdfKey>
		const planExecTpl = await h.mo.getPromptTemplate('plan-execute');
		assert.match(planExecTpl, /zmind plan doc add <gateId> <pdfKey>/);
	}
	finally {
		h.cleanup();
	}
});
