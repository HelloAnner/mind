/* global Zotero, ZoteroPane, ZoteroMindGraph, Services, IOUtils, PathUtils */
'use strict';

/**
 * ZoteroMindPlan — Persistent Infinite-Canvas Mind-Map Plan Store
 *
 * Stored under ~/Zotero/mind-plan/plans.json (sibling to storage/, mind-graph/, mind-sources/).
 * Features:
 *   - Hierarchical parent -> child plan fission tree with free (x, y) coordinates on an infinite canvas
 *   - Fine-grained scheduling (date + startTime / endTime / optional endDate)
 *   - Live time evaluation: automatic overdue detection & current time-range active highlighting
 *   - Multi-document Zotero links per plan node with fast jump-to-document support
 *   - Clean Reingold-Tilford-style horizontal mind-map auto-layout
 */
var ZoteroMindPlan = window.ZoteroMindPlan = (function () {
	const SCHEMA_VERSION = 1;
	const VALID_STATUSES = new Set(['todo', 'in_progress', 'done', 'paused']);
	const VALID_KINDS = new Set(['plan', 'deliverable', 'criterion']);
	const VALID_HUMAN_GATES = new Set(['', 'reading', 'annotate', 'review', 'spaced']);
	const SRS_ROOT_TITLE = '📚 艾宾浩斯复习';
	const DEFAULT_SRS_INTERVALS = [1, 3, 7, 15, 30];
	const DEFAULT_SRS_DAILY_CAP = 3;

	const DEFAULT_NODE_W = 268;
	const DEFAULT_NODE_H = 104;
	const LAYOUT_H_GAP = 88;
	const LAYOUT_V_GAP = 28;
	const LAYOUT_BRANCH_GAP = 44;
	const LAYOUT_TREE_GAP = 80;
	const LAYOUT_TREE_H_GAP = 180;

	function normalizeKind(raw) {
		let k = String(raw || 'plan').trim().toLowerCase();
		if (k === 'output' || k === 'artifact' || k === 'deliverable' || k === '产物') return 'deliverable';
		if (k === 'dod' || k === 'standard' || k === 'acceptance' || k === 'criteria' || k === 'criterion' || k === '标准') return 'criterion';
		return VALID_KINDS.has(k) ? k : 'plan';
	}

	function normalizeHumanGate(raw) {
		if (raw === null || raw === undefined || raw === false) return '';
		let g = String(raw).trim().toLowerCase();
		if (!g || g === 'none' || g === 'off' || g === 'false' || g === '0' || g === 'clear') return '';
		if (g === 'read' || g === 'reading' || g === 'pdf' || g === 'doc' || g === '阅读' || g === '待阅读' || g === '待我阅读') return 'reading';
		if (g === 'annotate' || g === 'annotation' || g === 'comment' || g === 'mark' || g === '批注' || g === '待批注' || g === '待我批注') return 'annotate';
		if (g === 'review' || g === 'approve' || g === 'confirm' || g === 'check' || g === 'human' || g === '审阅' || g === '待审阅' || g === '确认' || g === '待确认' || g === '待我确认' || g === '人工') return 'review';
		if (g === 'spaced' || g === 'srs' || g === 'ebbinghaus' || g === 'memory' || g === '复习' || g === '待复习' || g === '待我复习' || g === '艾宾浩斯') return 'spaced';
		return VALID_HUMAN_GATES.has(g) ? g : '';
	}

	function normalizeDocCollection(raw) {
		if (!raw) return '';
		return String(raw)
			.trim()
			.split('/')
			.map(s => s.trim())
			.filter(Boolean)
			.join('/');
	}

	function resolveNodeDocCollection(nodeId, store = _store) {
		if (!store || !Array.isArray(store.nodes) || !nodeId) {
			return { docCollection: '', sourceNodeId: '', sourceTitle: '', inherited: false };
		}
		let cur = store.nodes.find(n => n.id === nodeId);
		let seen = new Set();
		let depth = 0;
		while (cur && !seen.has(cur.id)) {
			seen.add(cur.id);
			let col = normalizeDocCollection(cur.docCollection);
			if (col) {
				return {
					docCollection: col,
					sourceNodeId: cur.id,
					sourceTitle: cur.title || '',
					inherited: depth > 0,
				};
			}
			cur = cur.parentId ? store.nodes.find(n => n.id === cur.parentId) : null;
			depth++;
		}
		return { docCollection: '', sourceNodeId: '', sourceTitle: '', inherited: false };
	}

	function humanGateLabel(gate) {
		if (gate === 'reading') return '待我阅读';
		if (gate === 'annotate') return '待我批注';
		if (gate === 'review') return '待我确认';
		if (gate === 'spaced') return '待复习';
		return '';
	}

	function normalizeSrsIntervals(raw) {
		let arr = Array.isArray(raw)
			? raw
			: (typeof raw === 'string' ? raw.split(/[,，\s]+/) : []);
		let nums = arr
			.map(v => Math.round(Number(v)))
			.filter(n => Number.isFinite(n) && n >= 1 && n <= 365);
		return nums.length ? nums.slice(0, 12) : [...DEFAULT_SRS_INTERVALS];
	}

	function normalizeSrsMeta(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let role = ['root', 'doc', 'round'].includes(raw.role) ? raw.role : '';
		if (!role) return null;
		let intervals = normalizeSrsIntervals(raw.intervals);
		let out = {
			role,
			intervals,
		};
		if (role === 'root') {
			let cap = Math.round(Number(raw.dailyCap));
			out.dailyCap = Number.isFinite(cap) && cap >= 1 && cap <= 50 ? cap : DEFAULT_SRS_DAILY_CAP;
			return out;
		}
		out.docKey = String(raw.docKey || '').trim();
		out.seriesId = String(raw.seriesId || '').trim();
		out.totalRounds = Math.max(1, Math.round(Number(raw.totalRounds)) || intervals.length);
		if (role === 'doc') {
			out.currentRound = Math.max(1, Math.round(Number(raw.currentRound)) || 1);
			out.graduated = Boolean(raw.graduated);
			out.lapses = Math.max(0, Math.round(Number(raw.lapses)) || 0);
			out.history = Array.isArray(raw.history)
				? raw.history.slice(-30).map(h => ({
					round: Math.max(1, Math.round(Number(h?.round)) || 1),
					result: String(h?.result || 'remember'),
					date: String(h?.date || ''),
					nextDate: String(h?.nextDate || ''),
					at: String(h?.at || ''),
				}))
				: [];
		}
		else {
			out.round = Math.max(1, Math.round(Number(raw.round)) || 1);
			out.intervalDays = Math.max(1, Math.round(Number(raw.intervalDays)) || intervals[Math.min(out.round - 1, intervals.length - 1)] || 1);
			out.isConsolidation = Boolean(raw.isConsolidation);
			if (raw.outcome) out.outcome = String(raw.outcome);
		}
		return out;
	}

	let _store = null;
	let _loadPromise = null;
	let _saveTimer = null;
	let _persistChain = Promise.resolve();
	let _writeQueue = Promise.resolve();
	let _opIdCache = new Map(); // opId -> { ts, result }
	let _initialized = false;
	let _undoStack = [];
	let _redoStack = [];
	let _lastAutoArchive = null;
	let _archiveCheckTimer = null;
	const MAX_HISTORY = 50;
	const MAX_OP_CACHE = 200;
	const OP_CACHE_TTL_MS = 10 * 60 * 1000;
	const DEFAULT_AUTO_ARCHIVE_DAYS = 3;
	const LOCK_STALE_MS = 15000;
	const LOCK_TIMEOUT_MS = 5000;
	const MAX_OP_LOG_BYTES = 2 * 1024 * 1024;

	function makeConflictError(node, expectedRev) {
		let err = new Error(`Plan node rev mismatch: expected ${expectedRev}, current ${node.rev || 1}`);
		err.code = 'CONFLICT';
		err.status = 409;
		err.expectedRev = Number(expectedRev);
		err.currentRev = Number(node.rev || 1);
		err.currentNode = JSON.parse(JSON.stringify(node));
		return err;
	}

	function withWriteLock(fn) {
		let run = _writeQueue.then(() => fn());
		_writeQueue = run.catch(() => {});
		return run;
	}

	function uniqueTmpPath(filePath) {
		let rand = Math.random().toString(36).slice(2, 8);
		return `${filePath}.zotero.${Date.now().toString(36)}.${rand}.tmp`;
	}

	function getCachedOpResult(opId) {
		if (!opId) return null;
		let key = String(opId).trim();
		if (!key) return null;
		let entry = _opIdCache.get(key);
		if (!entry) return null;
		if (Date.now() - entry.ts > OP_CACHE_TTL_MS) {
			_opIdCache.delete(key);
			return null;
		}
		return entry.result;
	}

	function setCachedOpResult(opId, result) {
		if (!opId) return;
		let key = String(opId).trim();
		if (!key) return;
		_opIdCache.set(key, { ts: Date.now(), result });
		if (_opIdCache.size > MAX_OP_CACHE) {
			let oldestKey = _opIdCache.keys().next().value;
			if (oldestKey !== undefined) _opIdCache.delete(oldestKey);
		}
	}

	async function sleepMs(ms) {
		return new Promise(resolve => setTimeout(resolve, ms));
	}

	function getLockDir() {
		return PathUtils.join(getPlanDir(), '.lock');
	}

	function getOpLogPath() {
		return PathUtils.join(getPlanDir(), 'ops.jsonl');
	}

	async function withDiskLock(fn) {
		let planDir = getPlanDir();
		await IOUtils.makeDirectory(planDir, { ignoreExisting: true, createAncestors: true });
		let lockDir = getLockDir();
		let ownerPath = PathUtils.join(lockDir, 'owner.json');
		let deadline = Date.now() + LOCK_TIMEOUT_MS;
		let acquired = false;

		while (Date.now() < deadline) {
			try {
				await IOUtils.makeDirectory(lockDir, { ignoreExisting: false, createAncestors: false });
				acquired = true;
				try {
					let pid = 0;
					try { pid = Services?.appinfo?.processID || 0; } catch (_) {}
					await IOUtils.writeUTF8(ownerPath, JSON.stringify({
						pid,
						actor: 'zotero',
						createdAt: Date.now(),
					}));
				}
				catch (_) {}
				break;
			}
			catch (_) {
				// Check if lock is stale (> 15s)
				try {
					let stale = false;
					if (await IOUtils.exists(ownerPath)) {
						let info = JSON.parse(await IOUtils.readUTF8(ownerPath));
						if (info?.createdAt && (Date.now() - Number(info.createdAt)) > LOCK_STALE_MS) {
							stale = true;
						}
					}
					else if (await IOUtils.exists(lockDir)) {
						let stat = await IOUtils.stat(lockDir);
						if (stat?.lastModified && (Date.now() - Number(stat.lastModified)) > LOCK_STALE_MS) {
							stale = true;
						}
					}
					if (stale) {
						await IOUtils.remove(lockDir, { recursive: true, ignoreAbsent: true });
						continue;
					}
				}
				catch (_) {}
				await sleepMs(25 + Math.floor(Math.random() * 35));
			}
		}

		try {
			return await fn();
		}
		finally {
			if (acquired) {
				try {
					await IOUtils.remove(lockDir, { recursive: true, ignoreAbsent: true });
				}
				catch (_) {}
			}
		}
	}

	async function appendOpLog(entry) {
		try {
			let logPath = getOpLogPath();
			let line = JSON.stringify({
				ts: new Date().toISOString(),
				...entry,
			}) + '\n';
			let exists = await IOUtils.exists(logPath);
			if (exists) {
				let stat = await IOUtils.stat(logPath);
				if (stat?.size > MAX_OP_LOG_BYTES) {
					let old = await IOUtils.readUTF8(logPath);
					let lines = old.split('\n');
					let trimmed = lines.slice(Math.max(0, lines.length - 1000)).join('\n');
					await IOUtils.writeUTF8(logPath, trimmed + line);
					return;
				}
			}
			await IOUtils.writeUTF8(logPath, line, { mode: 'appendOrCreate' });
		}
		catch (_) {}
	}

	function cloneNodes(nodes) {
		return JSON.parse(JSON.stringify(nodes || []));
	}

	function recordUndoSnapshot() {
		if (!_store) return;
		let snap = JSON.stringify(_store.nodes);
		if (_undoStack.length && _undoStack[_undoStack.length - 1] === snap) return;
		_undoStack.push(snap);
		if (_undoStack.length > MAX_HISTORY) _undoStack.shift();
		_redoStack.length = 0;
	}

	async function undo() {
		if (!_store || !_undoStack.length) return false;
		let prevSnap = _undoStack.pop();
		_redoStack.push(JSON.stringify(_store.nodes));
		_store.nodes = cloneNodes(JSON.parse(prevSnap));
		void persistNow(false);
		emitUpdated('undo');
		return true;
	}

	async function redo() {
		if (!_store || !_redoStack.length) return false;
		let nextSnap = _redoStack.pop();
		_undoStack.push(JSON.stringify(_store.nodes));
		_store.nodes = cloneNodes(JSON.parse(nextSnap));
		void persistNow(false);
		emitUpdated('redo');
		return true;
	}

	function getPlanDir() {
		return PathUtils.join(Zotero.DataDirectory.dir, 'mind-plan');
	}

	function getPlanPath() {
		return PathUtils.join(getPlanDir(), 'plans.json');
	}

	function getArchiveDir() {
		return PathUtils.join(getPlanDir(), 'archive');
	}

	function getArchiveIndexPath() {
		return PathUtils.join(getArchiveDir(), 'index.json');
	}

	function getArchiveDayPath(dateStr) {
		let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
		if (!m) {
			let fallback = formatLocalDate(new Date());
			m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fallback);
		}
		return PathUtils.join(getArchiveDir(), m[1], m[2], `${m[1]}-${m[2]}-${m[3]}.json`);
	}

	function normalizeSettings(raw) {
		let s = raw && typeof raw === 'object' ? raw : {};
		let days = Number(s.autoArchiveDays);
		return {
			autoArchiveEnabled: s.autoArchiveEnabled !== false,
			autoArchiveDays: Number.isFinite(days) && days >= 1 && days <= 365 ? Math.round(days) : DEFAULT_AUTO_ARCHIVE_DAYS,
		};
	}

	function makeNodeID() {
		let rand = Math.random().toString(36).slice(2, 8);
		return `plan_${Date.now().toString(36)}_${rand}`;
	}

	function emptyStore() {
		return {
			version: SCHEMA_VERSION,
			rev: 1,
			updatedAt: new Date().toISOString(),
			viewport: { x: 0, y: 0, zoom: 1 },
			settings: normalizeSettings(null),
			nodes: [],
		};
	}

	function normalizeSchedule(raw) {
		if (!raw || typeof raw !== 'object') {
			return { date: '', startTime: '', endTime: '', endDate: '' };
		}
		let date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date.trim()) ? raw.date.trim() : '';
		let endDate = typeof raw.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.endDate.trim()) ? raw.endDate.trim() : '';
		let startTime = typeof raw.startTime === 'string' && /^\d{2}:\d{2}$/.test(raw.startTime.trim()) ? raw.startTime.trim() : '';
		let endTime = typeof raw.endTime === 'string' && /^\d{2}:\d{2}$/.test(raw.endTime.trim()) ? raw.endTime.trim() : '';
		if (endDate && date && endDate < date) endDate = date;
		return { date, startTime, endTime, endDate };
	}

	function normalizeDocs(raw) {
		if (!Array.isArray(raw)) return [];
		let seen = new Set();
		let out = [];
		for (let d of raw) {
			if (!d || typeof d !== 'object') continue;
			let key = String(d.key || '').trim();
			if (!key || seen.has(key)) continue;
			seen.add(key);
			out.push({
				key,
				title: String(d.title || key),
				format: String(d.format || 'DOC'),
				path: String(d.path || ''),
			});
		}
		return out;
	}

	function normalizeDependsOn(raw, selfId = null) {
		if (!Array.isArray(raw)) return [];
		let seen = new Set();
		let out = [];
		for (let item of raw) {
			let id = String(typeof item === 'string' ? item : (item?.id || '')).trim();
			if (!id || id === selfId || seen.has(id)) continue;
			seen.add(id);
			out.push(id);
		}
		return out;
	}

	function normalizeOrcaTarget(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let env = String(raw.env || '').trim();
		let repoId = String(raw.repoId || '').trim();
		let repoName = String(raw.repoName || '').trim();
		let worktreePath = String(raw.worktreePath || '').trim();
		let agent = String(raw.agent || '').trim();
		let model = String(raw.model || '').trim();
		let effort = String(raw.effort || '').trim();
		let surface = String(raw.surface || '').trim();
		if (!env && !repoId && !repoName && !worktreePath && !agent && !model && !effort && !surface) return null;
		let out = {};
		if (env) out.env = env;
		if (repoId) out.repoId = repoId;
		if (repoName) out.repoName = repoName;
		if (worktreePath) out.worktreePath = worktreePath;
		if (agent) out.agent = agent;
		if (model) out.model = model;
		if (effort) out.effort = effort;
		if (surface === 'chat' || surface === 'terminal') out.surface = surface;
		return out;
	}

	function normalizeOrcaRun(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let runId = String(raw.runId || '').trim();
		let orcaSessionId = String(raw.orcaSessionId || '').trim();
		let state = String(raw.state || '').trim();
		if (!runId && !orcaSessionId && !state) return null;
		return {
			runId,
			env: String(raw.env || '').trim(),
			orcaSessionId,
			worktreeId: String(raw.worktreeId || '').trim(),
			repoName: String(raw.repoName || '').trim(),
			preset: String(raw.preset || '').trim(),
			agent: String(raw.agent || '').trim(),
			model: String(raw.model || '').trim(),
			effort: String(raw.effort || '').trim(),
			state: ['idle', 'dispatching', 'working', 'waiting_input', 'done', 'error', 'stale'].includes(state) ? state : 'idle',
			title: String(raw.title || '').trim(),
			lastMessage: String(raw.lastMessage || '').slice(0, 600),
			error: String(raw.error || '').slice(0, 300),
			startedAt: raw.startedAt || null,
			updatedAt: raw.updatedAt || null,
		};
	}

	function normalizeNode(n, idx = 0) {
		if (!n || typeof n !== 'object' || !n.id) return null;
		let status = VALID_STATUSES.has(n.status) ? n.status : 'todo';
		let nowIso = new Date().toISOString();
		let id = String(n.id);
		return {
			id,
			parentId: n.parentId ? String(n.parentId) : null,
			kind: normalizeKind(n.kind),
			title: String(n.title ?? '').trim() || '未命名计划',
			note: String(n.note ?? ''),
			deliverable: String(n.deliverable ?? '').trim(),
			criteria: String(n.criteria ?? '').trim(),
			status,
			prevStatus: VALID_STATUSES.has(n.prevStatus) && n.prevStatus !== 'done' ? n.prevStatus : 'todo',
			x: Number.isFinite(Number(n.x)) ? Math.round(Number(n.x)) : 0,
			y: Number.isFinite(Number(n.y)) ? Math.round(Number(n.y)) : 0,
			collapsed: !!n.collapsed,
			schedule: normalizeSchedule(n.schedule),
			docs: normalizeDocs(n.docs),
			dependsOn: normalizeDependsOn(n.dependsOn, id),
			parallelGroup: String(n.parallelGroup ?? '').trim(),
			worktree: String(n.worktree ?? '').trim(),
			humanGate: normalizeHumanGate(n.humanGate),
			docCollection: normalizeDocCollection(n.docCollection),
			orcaTarget: normalizeOrcaTarget(n.orcaTarget),
			orcaRun: normalizeOrcaRun(n.orcaRun),
			srs: normalizeSrsMeta(n.srs),
			order: Number.isFinite(Number(n.order)) ? Number(n.order) : idx,
			rev: Number.isFinite(Number(n.rev)) && Number(n.rev) >= 1 ? Math.round(Number(n.rev)) : 1,
			updatedBy: String(n.updatedBy || 'ui'),
			createdAt: n.createdAt || nowIso,
			updatedAt: n.updatedAt || n.createdAt || nowIso,
			completedAt: status === 'done' ? (n.completedAt || nowIso) : null,
		};
	}

	function normalizeStore(parsed) {
		if (!parsed || typeof parsed !== 'object') return emptyStore();
		let nodes = Array.isArray(parsed.nodes)
			? parsed.nodes.map((n, i) => normalizeNode(n, i)).filter(Boolean)
			: [];
		// Clean up dangling parentId and dependsOn references
		let idSet = new Set(nodes.map(n => n.id));
		for (let n of nodes) {
			if (n.parentId && (!idSet.has(n.parentId) || n.parentId === n.id)) {
				n.parentId = null;
			}
			if (Array.isArray(n.dependsOn) && n.dependsOn.length) {
				n.dependsOn = n.dependsOn.filter(depId => depId !== n.id && idSet.has(depId));
			}
		}
		let vp = parsed.viewport && typeof parsed.viewport === 'object' ? parsed.viewport : {};
		let zoom = Number(vp.zoom);
		return {
			version: SCHEMA_VERSION,
			rev: Number.isFinite(Number(parsed.rev)) && Number(parsed.rev) >= 1 ? Math.round(Number(parsed.rev)) : 1,
			updatedAt: parsed.updatedAt || new Date().toISOString(),
			viewport: {
				x: Number.isFinite(Number(vp.x)) ? Number(vp.x) : 0,
				y: Number.isFinite(Number(vp.y)) ? Number(vp.y) : 0,
				zoom: Number.isFinite(zoom) && zoom >= 0.2 && zoom <= 3 ? zoom : 1,
			},
			settings: normalizeSettings(parsed.settings),
			nodes,
		};
	}

	function emitUpdated(reason = 'change') {
		try {
			window.dispatchEvent(new CustomEvent('zotero-mind-plan-updated', {
				detail: {
					reason,
					updatedAt: _store?.updatedAt || new Date().toISOString(),
				},
			}));
		}
		catch (_) {}
	}

	async function ensureLoaded() {
		if (_store) return _store;
		if (_loadPromise) return _loadPromise;
		_loadPromise = (async () => {
			try {
				await Zotero.initializationPromise;
				let dir = getPlanDir();
				await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
				let filePath = getPlanPath();
				if (await IOUtils.exists(filePath)) {
					let raw = await IOUtils.readUTF8(filePath);
					_store = normalizeStore(JSON.parse(raw));
				}
				else {
					_store = emptyStore();
					await IOUtils.writeUTF8(filePath, JSON.stringify(_store, null, 2));
				}
				if (_store.settings?.autoArchiveEnabled !== false) {
					try {
						let res = await archiveExpiredInternal(_store, {
							days: _store.settings?.autoArchiveDays || DEFAULT_AUTO_ARCHIVE_DAYS,
							reason: 'auto-expired',
							emit: false,
						});
						if (res?.count > 0) {
							_lastAutoArchive = res;
						}
					}
					catch (ae) {
						Zotero.logError(ae);
					}
				}
			}
			catch (e) {
				Zotero.logError(e);
				_store = emptyStore();
			}
			finally {
				_loadPromise = null;
			}
			return _store;
		})();
		return _loadPromise;
	}

	async function reload() {
		_store = null;
		let s = await ensureLoaded();
		emitUpdated('reload');
		return s;
	}

	function persistNow(emit = false) {
		if (!_store) return Promise.resolve();
		if (_saveTimer) {
			clearTimeout(_saveTimer);
			_saveTimer = null;
		}
		_store.updatedAt = new Date().toISOString();
		let snapshot = JSON.stringify(_store, null, 2);
		_persistChain = _persistChain.then(async () => {
			await withDiskLock(async () => {
				let tmpPath = null;
				try {
					let dir = getPlanDir();
					await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
					let filePath = getPlanPath();
					tmpPath = uniqueTmpPath(filePath);
					await IOUtils.writeUTF8(tmpPath, snapshot);
					await IOUtils.move(tmpPath, filePath);
					tmpPath = null;
					if (emit) emitUpdated('persist');
				}
				catch (e) {
					Zotero.logError(e);
				}
				finally {
					if (tmpPath) {
						try { await IOUtils.remove(tmpPath, { ignoreAbsent: true }); } catch (_) {}
					}
				}
			});
		});
		return _persistChain;
	}

	function schedulePersist(delayMs = 240) {
		if (_saveTimer) clearTimeout(_saveTimer);
		_saveTimer = setTimeout(() => {
			_saveTimer = null;
			void persistNow(false);
		}, delayMs);
	}

	// ---- Time & Schedule Evaluation ----

	function pad2(n) {
		return n < 10 ? `0${n}` : String(n);
	}

	function formatLocalDate(d) {
		return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
	}

	function parseLocalDateTime(dateStr, timeStr, endOfMinute = false) {
		if (!dateStr) return null;
		let dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
		if (!dm) return null;
		let y = parseInt(dm[1], 10);
		let mo = parseInt(dm[2], 10) - 1;
		let day = parseInt(dm[3], 10);
		let hh = 0;
		let mm = 0;
		let ss = 0;
		let ms = 0;
		if (timeStr) {
			let tm = /^(\d{2}):(\d{2})$/.exec(timeStr);
			if (tm) {
				hh = parseInt(tm[1], 10);
				mm = parseInt(tm[2], 10);
			}
		}
		if (endOfMinute) {
			ss = 59;
			ms = 999;
		}
		return new Date(y, mo, day, hh, mm, ss, ms).getTime();
	}

	function formatDurationCompact(ms) {
		let absMin = Math.max(1, Math.round(Math.abs(ms) / 60000));
		if (absMin < 60) return `${absMin}m`;
		let hours = Math.floor(absMin / 60);
		let mins = absMin % 60;
		if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
		let days = Math.floor(hours / 24);
		let remH = hours % 24;
		return remH > 0 ? `${days}天${remH}h` : `${days}天`;
	}

	const DEFAULT_HUMAN_DAILY_CAP_MINUTES = 90;
	const DEFAULT_HUMAN_SLOT_MINUTES = 45;

	function formatLocalTimeHHMM(ms) {
		let d = new Date(ms);
		return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	}

	function formatScheduleBrief(schedule) {
		let s = normalizeSchedule(schedule);
		if (!s.date) return '';
		let endD = s.endDate && s.endDate > s.date ? ` → ${s.endDate}` : '';
		if (s.startTime && s.endTime) return `${s.date}${endD} ${s.startTime}–${s.endTime}`;
		if (s.startTime) return `${s.date}${endD} ${s.startTime}+`;
		if (s.endTime) return `${s.date}${endD} ≤${s.endTime}`;
		return `${s.date}${endD} 全天`;
	}

	function computeHumanScheduleInterval(schedule) {
		let s = normalizeSchedule(schedule);
		if (!s.date) return null;
		let effEndDate = (s.endDate && s.endDate >= s.date) ? s.endDate : s.date;
		let startMs = null;
		let endMs = null;
		if (s.startTime && s.endTime) {
			startMs = parseLocalDateTime(s.date, s.startTime, false);
			endMs = parseLocalDateTime(effEndDate, s.endTime, false);
			if (startMs === null || endMs === null) return null;
			if (effEndDate === s.date) {
				if (endMs < startMs) endMs += 24 * 3600 * 1000;
				else if (endMs === startMs) endMs += 60000;
			}
		}
		else if (s.startTime) {
			startMs = parseLocalDateTime(s.date, s.startTime, false);
			if (startMs === null) return null;
			endMs = effEndDate > s.date
				? parseLocalDateTime(effEndDate, '23:59', false) + 60000
				: startMs + DEFAULT_HUMAN_SLOT_MINUTES * 60000;
		}
		else if (s.endTime) {
			endMs = parseLocalDateTime(effEndDate, s.endTime, false);
			if (endMs === null) return null;
			let dayStart = parseLocalDateTime(s.date, '00:00', false);
			startMs = effEndDate > s.date
				? dayStart
				: Math.max(dayStart, endMs - DEFAULT_HUMAN_SLOT_MINUTES * 60000);
			if (endMs <= startMs) endMs = startMs + 60000;
		}
		else {
			startMs = parseLocalDateTime(s.date, '00:00', false);
			endMs = parseLocalDateTime(effEndDate, '23:59', false) + 60000;
			if (startMs === null || endMs === null) return null;
		}
		return {
			date: s.date,
			endDate: effEndDate,
			startTime: s.startTime,
			endTime: s.endTime,
			startMs,
			endMs,
			durationMinutes: Math.max(1, Math.round((endMs - startMs) / 60000)),
			isAllDay: !s.startTime && !s.endTime,
		};
	}

	function intervalsOverlap(a, b) {
		return Boolean(a && b && a.startMs < b.endMs && b.startMs < a.endMs);
	}

	function getActiveHumanGateIntervals(store, excludeId = null) {
		let out = [];
		for (let n of (store?.nodes || [])) {
			if (!n || n.id === excludeId) continue;
			if (n.status === 'done' || n.status === 'paused') continue;
			let gate = normalizeHumanGate(n.humanGate);
			if (!gate || gate === 'spaced') continue;
			let iv = computeHumanScheduleInterval(n.schedule);
			if (!iv) continue;
			out.push({ node: n, gate, interval: iv });
		}
		return out;
	}

	function findNextAvailableHumanSlot(store, schedule, { excludeId = null, gapMinutes = 0, maxSearchDays = 14 } = {}) {
		let baseIv = computeHumanScheduleInterval(schedule);
		if (!baseIv) return null;
		let durMs = baseIv.isAllDay ? DEFAULT_HUMAN_SLOT_MINUTES * 60000 : Math.min(8 * 3600 * 1000, Math.max(60000, baseIv.endMs - baseIv.startMs));
		let active = getActiveHumanGateIntervals(store, excludeId);
		let dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIv.date);
		if (!dm) return null;
		let baseYear = parseInt(dm[1], 10);
		let baseMonth = parseInt(dm[2], 10) - 1;
		let baseDay = parseInt(dm[3], 10);
		let origStartHHMM = baseIv.startTime || '09:00';

		for (let offset = 0; offset <= maxSearchDays; offset++) {
			let dObj = new Date(baseYear, baseMonth, baseDay + offset);
			let dateStr = formatLocalDate(dObj);
			let dayStart = parseLocalDateTime(dateStr, offset === 0 ? (baseIv.startTime || '09:00') : origStartHHMM, false);
			let dayEnd = parseLocalDateTime(dateStr, '23:59', false) + 60000;
			if (dayStart === null || dayEnd === null) continue;
			let dayIntervals = active
				.filter(x => x.interval.startMs < dayEnd && x.interval.endMs > parseLocalDateTime(dateStr, '00:00', false))
				.map(x => x.interval)
				.sort((a, b) => a.startMs - b.startMs);

			let cursor = dayStart;
			let guard = 0;
			while (cursor + durMs <= dayEnd && guard++ < 200) {
				let cand = { startMs: cursor, endMs: cursor + durMs };
				let blocker = dayIntervals.find(iv => intervalsOverlap(cand, iv));
				if (!blocker) {
					return {
						date: dateStr,
						endDate: '',
						startTime: formatLocalTimeHHMM(cand.startMs),
						endTime: formatLocalTimeHHMM(cand.endMs),
					};
				}
				cursor = Math.max(cursor + 60000, blocker.endMs + gapMinutes * 60000);
			}
		}
		return null;
	}

	function checkHumanGateScheduleConflicts(store, {
		schedule = null,
		humanGate = '',
		status = 'todo',
		excludeId = null,
		dailyCapMinutes = DEFAULT_HUMAN_DAILY_CAP_MINUTES,
	} = {}) {
		let gate = normalizeHumanGate(humanGate);
		if (!gate || gate === 'spaced' || status === 'done' || status === 'paused') {
			return {
				hasConflict: false,
				conflicts: [],
				dailyTotalMinutes: 0,
				dailyCapMinutes,
				exceedsDailyCap: false,
				suggestedSlot: null,
			};
		}
		let cand = computeHumanScheduleInterval(schedule);
		if (!cand) {
			return {
				hasConflict: false,
				conflicts: [],
				dailyTotalMinutes: 0,
				dailyCapMinutes,
				exceedsDailyCap: false,
				suggestedSlot: null,
			};
		}
		let active = getActiveHumanGateIntervals(store, excludeId);
		let conflicts = [];
		let dailyTotalMinutes = cand.isAllDay ? 0 : cand.durationMinutes;
		for (let entry of active) {
			if (intervalsOverlap(cand, entry.interval)) {
				conflicts.push({
					id: entry.node.id,
					title: entry.node.title || '未命名计划',
					humanGate: entry.gate,
					humanGateLabel: humanGateLabel(entry.gate),
					schedule: entry.node.schedule,
					rangeLabel: formatScheduleBrief(entry.node.schedule),
				});
			}
			if (entry.interval.date === cand.date && !entry.interval.isAllDay) {
				dailyTotalMinutes += entry.interval.durationMinutes;
			}
		}
		let suggestedSlot = conflicts.length > 0
			? findNextAvailableHumanSlot(store, schedule, { excludeId })
			: null;
		return {
			hasConflict: conflicts.length > 0,
			conflicts,
			date: cand.date,
			dailyTotalMinutes,
			dailyCapMinutes,
			exceedsDailyCap: dailyTotalMinutes > dailyCapMinutes,
			suggestedSlot,
		};
	}

	function enforceHumanGateScheduleGuard(store, {
		schedule = null,
		humanGate = '',
		status = 'todo',
		excludeId = null,
		allowOverlap = false,
		autoShift = false,
		enforceDailyCap = false,
		dailyCapMinutes = DEFAULT_HUMAN_DAILY_CAP_MINUTES,
	} = {}) {
		let normSched = normalizeSchedule(schedule);
		let check = checkHumanGateScheduleConflicts(store, {
			schedule: normSched,
			humanGate,
			status,
			excludeId,
			dailyCapMinutes,
		});
		if (check.hasConflict && !allowOverlap) {
			if (autoShift && check.suggestedSlot) {
				let shifted = normalizeSchedule(check.suggestedSlot);
				let shiftedCheck = checkHumanGateScheduleConflicts(store, {
					schedule: shifted,
					humanGate,
					status,
					excludeId,
					dailyCapMinutes,
				});
				if (!shiftedCheck.hasConflict) {
					return {
						schedule: shifted,
						autoShifted: {
							from: normSched,
							to: shifted,
							conflicts: check.conflicts,
						},
						check: shiftedCheck,
					};
				}
			}
			let first = check.conflicts[0];
			let reqLabel = formatScheduleBrief(normSched);
			let sugText = check.suggestedSlot
				? ` 建议顺延至 ${formatScheduleBrief(check.suggestedSlot)}（或加 --auto-shift 自动顺延）。`
				: '';
			let err = new Error(
				`人工门禁排期冲突 (${reqLabel})：与 [${first.id}]「${first.title}」(${first.rangeLabel}) 时段重叠（共 ${check.conflicts.length} 项冲突）。${sugText}`
			);
			err.code = 'SCHEDULE_CONFLICT';
			err.status = 409;
			err.conflicts = check.conflicts;
			err.suggestedSlot = check.suggestedSlot;
			throw err;
		}
		if (enforceDailyCap && check.exceedsDailyCap && !allowOverlap) {
			let err = new Error(
				`人工门禁当日总时长超限 (${check.date})：当前累计 ${check.dailyTotalMinutes} 分钟，超过上限 ${dailyCapMinutes} 分钟。`
			);
			err.code = 'SCHEDULE_CONFLICT';
			err.status = 409;
			err.conflicts = [];
			err.suggestedSlot = findNextAvailableHumanSlot(store, normSched, { excludeId });
			throw err;
		}
		return { schedule: normSched, autoShifted: null, check };
	}

	function auditHumanGateScheduleConflicts(store = _store, { date = '', dailyCapMinutes = DEFAULT_HUMAN_DAILY_CAP_MINUTES } = {}) {
		let active = getActiveHumanGateIntervals(store, null);
		if (date) {
			active = active.filter(x => x.interval.date === date || (x.interval.date <= date && x.interval.endDate >= date));
		}
		let overlaps = [];
		for (let i = 0; i < active.length; i++) {
			for (let j = i + 1; j < active.length; j++) {
				if (intervalsOverlap(active[i].interval, active[j].interval)) {
					overlaps.push({
						date: active[i].interval.date,
						a: {
							id: active[i].node.id,
							title: active[i].node.title,
							humanGate: active[i].gate,
							schedule: active[i].node.schedule,
							rangeLabel: formatScheduleBrief(active[i].node.schedule),
						},
						b: {
							id: active[j].node.id,
							title: active[j].node.title,
							humanGate: active[j].gate,
							schedule: active[j].node.schedule,
							rangeLabel: formatScheduleBrief(active[j].node.schedule),
						},
					});
				}
			}
		}
		let byDate = {};
		for (let x of active) {
			let d = x.interval.date;
			if (!byDate[d]) byDate[d] = { date: d, count: 0, totalMinutes: 0, exceedsDailyCap: false, nodes: [] };
			byDate[d].count++;
			if (!x.interval.isAllDay) byDate[d].totalMinutes += x.interval.durationMinutes;
			byDate[d].exceedsDailyCap = byDate[d].totalMinutes > dailyCapMinutes;
			byDate[d].nodes.push({
				id: x.node.id,
				title: x.node.title,
				humanGate: x.gate,
				schedule: x.node.schedule,
				rangeLabel: formatScheduleBrief(x.node.schedule),
			});
		}
		let overloadedDays = Object.values(byDate).filter(d => d.exceedsDailyCap).sort((a, b) => a.date.localeCompare(b.date));
		return {
			ok: true,
			activeCount: active.length,
			overlapCount: overlaps.length,
			overlaps,
			dailyCapMinutes,
			overloadedDays,
			byDate,
		};
	}

	function formatShortDateLabel(dateStr, nowDate) {
		if (!dateStr) return '';
		let todayStr = formatLocalDate(nowDate);
		let tom = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1);
		let yes = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1);
		if (dateStr === todayStr) return '今天';
		if (dateStr === formatLocalDate(tom)) return '明天';
		if (dateStr === formatLocalDate(yes)) return '昨天';
		let dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
		if (!dm) return dateStr;
		let y = parseInt(dm[1], 10);
		let m = parseInt(dm[2], 10);
		let d = parseInt(dm[3], 10);
		if (y !== nowDate.getFullYear()) return `${y}/${m}/${d}`;
		return `${pad2(m)}-${pad2(d)}`;
	}

	function evaluateNodeTime(node, nowMs = Date.now()) {
		let sched = node?.schedule || {};
		let date = sched.date || '';
		let endDate = sched.endDate && sched.endDate >= date ? sched.endDate : '';
		let startTime = sched.startTime || '';
		let endTime = sched.endTime || '';
		let nowDate = new Date(nowMs);

		let hasSchedule = !!date;
		let startMs = null;
		let endMs = null;
		let rangeLabel = '';

		if (hasSchedule) {
			let effEndDate = endDate || date;
			let startDayLbl = formatShortDateLabel(date, nowDate);
			let endDayLbl = endDate && endDate !== date ? formatShortDateLabel(endDate, nowDate) : '';

			if (startTime && endTime) {
				startMs = parseLocalDateTime(date, startTime, false);
				endMs = parseLocalDateTime(effEndDate, endTime, true);
				if (endMs !== null && startMs !== null && endMs < startMs && !endDate) {
					// Overnight range (e.g. 22:00 - 01:00)
					endMs += 24 * 3600 * 1000;
				}
				rangeLabel = endDayLbl
					? `${startDayLbl} ${startTime} → ${endDayLbl} ${endTime}`
					: `${startDayLbl} ${startTime}–${endTime}`;
			}
			else if (endTime) {
				startMs = parseLocalDateTime(date, '00:00', false);
				endMs = parseLocalDateTime(effEndDate, endTime, true);
				rangeLabel = endDayLbl
					? `${startDayLbl} → ${endDayLbl} ${endTime} 截止`
					: `${startDayLbl} ${endTime} 截止`;
			}
			else if (startTime) {
				startMs = parseLocalDateTime(date, startTime, false);
				endMs = parseLocalDateTime(effEndDate, '23:59', true);
				rangeLabel = endDayLbl
					? `${startDayLbl} ${startTime} → ${endDayLbl}`
					: `${startDayLbl} ${startTime} 开始`;
			}
			else {
				startMs = parseLocalDateTime(date, '00:00', false);
				endMs = parseLocalDateTime(effEndDate, '23:59', true);
				rangeLabel = endDayLbl ? `${startDayLbl} → ${endDayLbl}` : `${startDayLbl} 全天`;
			}
		}

		let status = node?.status || 'todo';
		let isDone = status === 'done';
		let isPaused = status === 'paused';
		let isOverdue = !isDone && !isPaused && endMs !== null && nowMs > endMs;
		let isActiveNow = !isDone && !isPaused && !isOverdue && startMs !== null && endMs !== null && nowMs >= startMs && nowMs <= endMs;

		let effectiveState = status;
		if (isDone) effectiveState = 'done';
		else if (isOverdue) effectiveState = 'overdue';
		else if (isActiveNow) effectiveState = 'active-now';
		else if (isPaused) effectiveState = 'paused';
		else if (status === 'in_progress') effectiveState = 'in_progress';
		else effectiveState = 'todo';

		let progress = null;
		let remainingMs = null;
		let badgeText = '';

		if (isDone) {
			badgeText = '已完成';
		}
		else if (isOverdue) {
			remainingMs = endMs - nowMs;
			badgeText = `已逾期 · 超 ${formatDurationCompact(nowMs - endMs)}`;
		}
		else if (isActiveNow) {
			remainingMs = Math.max(0, endMs - nowMs);
			let span = Math.max(1, endMs - startMs);
			progress = Math.max(0, Math.min(1, (nowMs - startMs) / span));
			badgeText = `进行中 · 剩 ${formatDurationCompact(remainingMs)}`;
		}
		else if (hasSchedule && startMs !== null && startMs > nowMs) {
			remainingMs = startMs - nowMs;
			if (remainingMs <= 24 * 3600 * 1000) {
				badgeText = `${formatDurationCompact(remainingMs)}后`;
			}
			else {
				let days = Math.ceil(remainingMs / (24 * 3600 * 1000));
				badgeText = `${days}天后`;
			}
		}

		return {
			effectiveState,
			isActiveNow,
			isOverdue,
			hasSchedule,
			startMs,
			endMs,
			progress,
			remainingMs,
			rangeLabel,
			badgeText,
		};
	}

	// ---- Tree & Query Helpers ----

	function getChildren(parentId) {
		if (!_store) return [];
		return _store.nodes
			.filter(n => (n.parentId || null) === (parentId || null))
			.sort((a, b) => (a.order - b.order) || (a.y - b.y));
	}

	function getDescendantIDs(rootId) {
		if (!_store) return new Set();
		let byParent = new Map();
		for (let n of _store.nodes) {
			let p = n.parentId || null;
			if (!byParent.has(p)) byParent.set(p, []);
			byParent.get(p).push(n.id);
		}
		let visited = new Set();
		let stack = [...(byParent.get(rootId) || [])];
		while (stack.length) {
			let cur = stack.pop();
			if (visited.has(cur)) continue;
			visited.add(cur);
			let kids = byParent.get(cur);
			if (kids) stack.push(...kids);
		}
		return visited;
	}

	function getSubtreeProgress(nodeId) {
		if (!_store) return { total: 0, done: 0 };
		let desc = getDescendantIDs(nodeId);
		if (!desc.size) return { total: 0, done: 0 };
		let done = 0;
		for (let n of _store.nodes) {
			if (desc.has(n.id) && n.status === 'done') done++;
		}
		return { total: desc.size, done };
	}

	function wouldCreateDepCycle(store, nodeId, candidateDepId) {
		if (!store || !nodeId || !candidateDepId) return false;
		if (nodeId === candidateDepId) return true;
		let byId = new Map(store.nodes.map(n => [n.id, n]));
		let visited = new Set();
		let stack = [candidateDepId];
		while (stack.length) {
			let cur = stack.pop();
			if (cur === nodeId) return true;
			if (visited.has(cur)) continue;
			visited.add(cur);
			let n = byId.get(cur);
			if (n && Array.isArray(n.dependsOn)) {
				for (let d of n.dependsOn) stack.push(d);
			}
		}
		return false;
	}

	function evaluateNodeExecution(node, store = _store) {
		let s = store || _store;
		let byId = new Map((s?.nodes || []).map(n => [n.id, n]));
		let depIds = Array.isArray(node?.dependsOn) ? node.dependsOn : [];
		let deps = [];
		let blockedBy = [];
		for (let depId of depIds) {
			let dNode = byId.get(depId);
			if (!dNode) continue;
			let info = {
				id: dNode.id,
				title: dNode.title || '未命名计划',
				status: dNode.status || 'todo',
				worktree: dNode.worktree || '',
				parallelGroup: dNode.parallelGroup || '',
			};
			deps.push(info);
			if (dNode.status !== 'done') blockedBy.push(info);
		}
		let unblocks = [];
		for (let other of (s?.nodes || [])) {
			if (other.id === node?.id) continue;
			if (Array.isArray(other.dependsOn) && other.dependsOn.includes(node.id)) {
				unblocks.push({
					id: other.id,
					title: other.title || '未命名计划',
					status: other.status || 'todo',
					worktree: other.worktree || '',
					parallelGroup: other.parallelGroup || '',
				});
			}
		}
		let status = node?.status || 'todo';
		let humanGate = normalizeHumanGate(node?.humanGate);
		let needsHuman = Boolean(humanGate && status !== 'done' && status !== 'paused');
		let state = 'ready';
		if (status === 'done') state = 'done';
		else if (status === 'paused') state = 'paused';
		else if (blockedBy.length > 0) state = 'blocked';
		else if (needsHuman) state = 'waiting_human';
		else state = 'ready';

		return {
			state,
			isReady: state === 'ready',
			isWaitingHuman: state === 'waiting_human',
			needsHuman,
			humanGate,
			humanGateLabel: humanGateLabel(humanGate),
			isBlocked: state === 'blocked',
			dependsOn: deps,
			blockedBy,
			unblocks,
			parallelGroup: node?.parallelGroup || '',
			worktree: node?.worktree || '',
		};
	}

	function getExecutionPlan({ parentId = null, worktree = '', parallelGroup = '', includeContainers = false } = {}) {
		let store = _store;
		if (!store || !store.nodes.length) {
			return {
				ok: true,
				readyCount: 0,
				waitingHumanCount: 0,
				blockedCount: 0,
				ready: [],
				waitingHuman: [],
				blocked: [],
				waves: [],
				byWorktree: {},
				byParallelGroup: {},
				worktreeConflicts: [],
			};
		}
		let scopeSet = null;
		if (parentId) {
			scopeSet = new Set([parentId, ...getDescendantIDs(parentId)]);
		}
		let hasChildrenSet = new Set();
		for (let n of store.nodes) {
			if (n.parentId) hasChildrenSet.add(n.parentId);
		}
		let nowMs = Date.now();
		let candidates = store.nodes.filter((n) => {
			if (scopeSet && !scopeSet.has(n.id)) return false;
			if (n.status === 'done' || n.status === 'paused') return false;
			if (worktree && (n.worktree || '').toLowerCase() !== worktree.toLowerCase()) return false;
			if (parallelGroup && (n.parallelGroup || '').toLowerCase() !== parallelGroup.toLowerCase()) return false;
			// By default focus on actionable leaf tasks (or explicitly tagged/dependent/human-gate containers)
			let isContainer = hasChildrenSet.has(n.id);
			if (!includeContainers && isContainer && !(n.dependsOn?.length) && !n.worktree && !n.parallelGroup && !n.humanGate) {
				return false;
			}
			return true;
		});

		let ready = [];
		let waitingHuman = [];
		let blocked = [];
		for (let n of candidates) {
			let exec = evaluateNodeExecution(n, store);
			let rec = {
				...n,
				time: evaluateNodeTime(n, nowMs),
				execution: exec,
			};
			if (exec.isReady) ready.push(rec);
			else if (exec.isWaitingHuman) waitingHuman.push(rec);
			else if (exec.isBlocked) blocked.push(rec);
		}

		// Group ready tasks by worktree and parallelGroup
		let byWorktree = {};
		let byParallelGroup = {};
		for (let r of ready) {
			let wt = r.worktree || '(未指定 worktree)';
			if (!byWorktree[wt]) byWorktree[wt] = [];
			byWorktree[wt].push(r);
			if (r.parallelGroup) {
				if (!byParallelGroup[r.parallelGroup]) byParallelGroup[r.parallelGroup] = [];
				byParallelGroup[r.parallelGroup].push(r);
			}
		}
		let worktreeConflicts = [];
		for (let [wt, list] of Object.entries(byWorktree)) {
			if (wt !== '(未指定 worktree)' && list.length > 1) {
				worktreeConflicts.push({
					worktree: wt,
					count: list.length,
					nodes: list.map(x => ({ id: x.id, title: x.title })),
				});
			}
		}

		// Compute topological execution waves (Wave 1 = Ready now, Wave 2 = Unblocked after Wave 1, ...)
		let doneIds = new Set(store.nodes.filter(n => n.status === 'done').map(n => n.id));
		let remaining = new Map(candidates.map(n => [n.id, n]));
		let waves = [];
		let guard = 0;
		while (remaining.size > 0 && guard++ < 32) {
			let waveNodes = [];
			for (let n of remaining.values()) {
				let deps = Array.isArray(n.dependsOn) ? n.dependsOn : [];
				let allSatisfied = deps.every(d => doneIds.has(d));
				if (allSatisfied) waveNodes.push(n);
			}
			let externallyBlocked = false;
			if (!waveNodes.length) {
				// Remaining nodes depend on out-of-scope or paused prerequisites
				externallyBlocked = true;
				waveNodes = [...remaining.values()];
			}
			waves.push({
				wave: waves.length + 1,
				canStartNow: waves.length === 0 && !externallyBlocked,
				externallyBlocked,
				count: waveNodes.length,
				nodes: waveNodes.map(n => ({
					id: n.id,
					title: n.title,
					kind: n.kind || 'plan',
					status: n.status,
					worktree: n.worktree || '',
					parallelGroup: n.parallelGroup || '',
					humanGate: normalizeHumanGate(n.humanGate),
					dependsOn: n.dependsOn || [],
					execution: evaluateNodeExecution(n, store),
				})),
			});
			for (let n of waveNodes) {
				remaining.delete(n.id);
				doneIds.add(n.id);
			}
		}

		return {
			ok: true,
			readyCount: ready.length,
			waitingHumanCount: waitingHuman.length,
			blockedCount: blocked.length,
			ready,
			waitingHuman,
			blocked,
			byWorktree,
			byParallelGroup,
			worktreeConflicts,
			waves,
		};
	}

	function getReadingQueue({ parentId = null, gate = '', includeUpcoming = false, nowMs = Date.now() } = {}) {
		let store = _store;
		if (!store || !store.nodes.length) {
			return {
				ok: true,
				readyNowCount: 0,
				upcomingCount: 0,
				pdfCount: 0,
				readyNow: [],
				upcoming: [],
				pdfs: [],
			};
		}
		let scopeSet = null;
		if (parentId) {
			scopeSet = new Set([parentId, ...getDescendantIDs(parentId)]);
		}
		let normGate = gate ? normalizeHumanGate(gate) : '';
		let byId = new Map(store.nodes.map(n => [n.id, n]));
		let todayStr = formatLocalDate(new Date(nowMs));
		let gatePriority = { annotate: 0, reading: 1, review: 2, spaced: 3 };

		let readyNow = [];
		let upcoming = [];
		for (let n of store.nodes) {
			if (scopeSet && !scopeSet.has(n.id)) continue;
			if (n.status === 'done' || n.status === 'paused') continue;
			let g = normalizeHumanGate(n.humanGate);
			if (!g) continue;
			if (normGate && g !== normGate) continue;
			let exec = evaluateNodeExecution(n, store);
			let ev = evaluateNodeTime(n, nowMs);
			let schedDate = n.schedule?.date || '';
			let isTodayOrOverdue = !schedDate || schedDate <= todayStr || ev.isOverdue;
			let parent = n.parentId ? byId.get(n.parentId) : null;
			let rec = {
				...n,
				humanGate: g,
				humanGateLabel: humanGateLabel(g),
				parentTitle: parent ? parent.title : '',
				time: ev,
				execution: exec,
			};
			if (exec.isWaitingHuman && isTodayOrOverdue) {
				readyNow.push(rec);
			}
			else if (includeUpcoming && (exec.isBlocked || !isTodayOrOverdue)) {
				upcoming.push(rec);
			}
		}

		const sortFn = (a, b) => {
			let aOver = a.time?.isOverdue || (a.schedule?.date && a.schedule.date < todayStr) ? 0 : 1;
			let bOver = b.time?.isOverdue || (b.schedule?.date && b.schedule.date < todayStr) ? 0 : 1;
			if (aOver !== bOver) return aOver - bOver;
			let aDate = a.schedule?.date || '9999-99-99';
			let bDate = b.schedule?.date || '9999-99-99';
			if (aDate !== bDate) return aDate.localeCompare(bDate);
			let aTime = a.schedule?.startTime || '99:99';
			let bTime = b.schedule?.startTime || '99:99';
			if (aTime !== bTime) return aTime.localeCompare(bTime);
			let pa = gatePriority[a.humanGate] ?? 9;
			let pb = gatePriority[b.humanGate] ?? 9;
			if (pa !== pb) return pa - pb;
			let ua = b.execution?.unblocks?.length || 0;
			let ub = a.execution?.unblocks?.length || 0;
			if (ua !== ub) return ua - ub;
			return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
		};
		readyNow.sort(sortFn);
		upcoming.sort(sortFn);

		let pdfs = [];
		let seenDocPlan = new Set();
		for (let bucket of [
			{ list: readyNow, canStartNow: true },
			{ list: upcoming, canStartNow: false },
		]) {
			for (let item of bucket.list) {
				for (let doc of (item.docs || [])) {
					let k = `${doc.key}:${item.id}`;
					if (seenDocPlan.has(k)) continue;
					seenDocPlan.add(k);
					pdfs.push({
						key: doc.key,
						title: doc.title || doc.key,
						format: doc.format || 'DOC',
						gate: item.humanGate,
						gateLabel: item.humanGateLabel,
						canStartNow: bucket.canStartNow,
						planId: item.id,
						planTitle: item.title,
						parentTitle: item.parentTitle,
						blockedBy: item.execution?.blockedBy || [],
						unblocks: item.execution?.unblocks || [],
					});
				}
			}
		}

		return {
			ok: true,
			readyNowCount: readyNow.length,
			upcomingCount: upcoming.length,
			pdfCount: pdfs.length,
			readyNow,
			upcoming,
			pdfs,
		};
	}

	function getSummary(nowMs = Date.now()) {
		let counts = { total: 0, done: 0, activeNow: 0, overdue: 0, inProgress: 0, todo: 0, paused: 0, deliverables: 0, criteria: 0, ready: 0, waitingHuman: 0, humanPending: 0, blocked: 0 };
		if (!_store) return counts;
		counts.total = _store.nodes.length;
		let todayStr = formatLocalDate(new Date(nowMs));
		let hasChildren = new Set();
		for (let n of _store.nodes) if (n.parentId) hasChildren.add(n.parentId);
		for (let n of _store.nodes) {
			if (n.kind === 'deliverable') counts.deliverables++;
			else if (n.kind === 'criterion') counts.criteria++;
			let ev = evaluateNodeTime(n, nowMs);
			if (ev.effectiveState === 'done') counts.done++;
			else if (ev.effectiveState === 'overdue') counts.overdue++;
			else if (ev.effectiveState === 'active-now') counts.activeNow++;
			else if (ev.effectiveState === 'in_progress') counts.inProgress++;
			else if (ev.effectiveState === 'paused') counts.paused++;
			else counts.todo++;

			if (n.status !== 'done' && n.status !== 'paused') {
				let exec = evaluateNodeExecution(n, _store);
				let schedDate = n.schedule?.date || '';
				let isTodayOrOverdue = !schedDate || schedDate <= todayStr || ev.isOverdue;
				if (exec.needsHuman) counts.humanPending++;
				let actionable = !hasChildren.has(n.id) || (n.dependsOn?.length > 0) || !!n.worktree || !!n.parallelGroup;
				if (exec.isBlocked) counts.blocked++;
				else if (exec.isWaitingHuman && isTodayOrOverdue) counts.waitingHuman++;
				else if (actionable && exec.isReady) counts.ready++;
			}
		}
		return counts;
	}

	function estimateNodeSize(node) {
		let title = String(node?.title || '');
		let textPx = 0;
		for (let ch of title) {
			textPx += ch.charCodeAt(0) > 127 ? 13.5 : 7.5;
		}
		let kindPad = (node?.kind === 'deliverable' || node?.kind === 'criterion') ? 46 : 0;
		let humanPad = node?.humanGate ? 72 : 0;
		let rawCardW = Math.max(176, textPx + 66 + kindPad + humanPad);
		let cardW = Math.min(500, rawCardW);
		let titleLines = Math.max(1, Math.ceil((textPx + kindPad) / 410));
		let cardH = titleLines * 21 + 22;

		// Estimate under-node satellite shelf rows conservatively matching Gecko flex-wrap width
		let chips = [];
		if (node?.schedule?.date) chips.push(148);
		if (node?.worktree) chips.push(Math.min(180, 42 + node.worktree.length * 8));
		if (node?.parallelGroup) chips.push(Math.min(180, 54 + node.parallelGroup.length * 8));
		if (Array.isArray(node?.dependsOn) && node.dependsOn.length) chips.push(118);
		if (node?.deliverable) chips.push(Math.min(280, 74 + Math.min(22, node.deliverable.length) * 10));
		if (node?.criteria) chips.push(Math.min(280, 74 + Math.min(22, node.criteria.length) * 10));
		for (let d of (node?.docs || [])) {
			chips.push(Math.min(208, 62 + Math.min(18, String(d.title || '').length) * 9.5));
		}
		// Gecko shrinks .zmp-node-shelf inside .zmp-node-wrap to ~cardW (capped at 460px)
		let shelfW = Math.min(460, Math.max(176, cardW));
		let shelfRows = 1;
		let maxRowW = 0;
		if (chips.length) {
			let curW = 0;
			shelfRows = 1;
			for (let cw of chips) {
				if (curW > 0 && curW + 5 + cw > shelfW) {
					if (curW > maxRowW) maxRowW = curW;
					shelfRows++;
					curW = cw;
				}
				else {
					curW = curW > 0 ? (curW + 5 + cw) : cw;
				}
			}
			if (curW > maxRowW) maxRowW = curW;
		}
		let shelfH = 6 + shelfRows * 27;
		return {
			cardW: Math.round(cardW),
			w: Math.round(Math.max(cardW, maxRowW)),
			h: Math.round(cardH + shelfH + 8),
		};
	}

	function getMeasuredBox(node, measuredSizes) {
		let est = estimateNodeSize(node);
		let m = measuredSizes?.get?.(node.id);
		let cardW = m?.cardW ? Math.max(168, m.cardW) : est.cardW;
		let w = m?.w ? Math.max(cardW, m.w) : Math.max(cardW, est.w);
		let h = m?.h ? Math.max(est.h, m.h + 6) : est.h;
		return { cardW, w, h };
	}

	function avoidCollisions(x, y, candW, candH, measuredSizes, ignoreIds = null) {
		if (!_store || !_store.nodes.length) return { x: Math.round(x), y: Math.round(y) };
		const PAD_X = 24;
		const PAD_Y = 22;
		let curY = Math.round(y);
		for (let iter = 0; iter < 30; iter++) {
			let hitBottom = null;
			for (let n of _store.nodes) {
				if (ignoreIds && ignoreIds.has(n.id)) continue;
				let b = getMeasuredBox(n, measuredSizes);
				let overlapX = x < (n.x + b.w + PAD_X) && (x + candW + PAD_X) > n.x;
				let overlapY = curY < (n.y + b.h + PAD_Y) && (curY + candH + PAD_Y) > n.y;
				if (overlapX && overlapY) {
					let nextBottom = n.y + b.h + LAYOUT_V_GAP;
					if (hitBottom === null || nextBottom > hitBottom) {
						hitBottom = nextBottom;
					}
				}
			}
			if (hitBottom === null) break;
			curY = Math.round(hitBottom);
		}
		return { x: Math.round(x), y: curY };
	}

	function computeNextPosition(parentId, measuredSizes = null) {
		if (!_store) return { x: -120, y: -40 };
		if (parentId) {
			let parent = _store.nodes.find(n => n.id === parentId);
			if (parent) {
				let pBox = getMeasuredBox(parent, measuredSizes);
				let siblings = getChildren(parentId);
				let x = Math.round(parent.x + pBox.cardW + LAYOUT_H_GAP);
				let y = parent.y;
				if (siblings.length) {
					let maxBottom = -Infinity;
					for (let s of siblings) {
						let subIds = [s.id, ...getDescendantIDs(s.id)];
						for (let sid of subIds) {
							let sn = _store.nodes.find(item => item.id === sid);
							if (!sn) continue;
							let sb = getMeasuredBox(sn, measuredSizes);
							if (sn.y + sb.h > maxBottom) maxBottom = sn.y + sb.h;
						}
					}
					y = Math.round(maxBottom + LAYOUT_V_GAP);
				}
				return avoidCollisions(x, y, 220, 82, measuredSizes);
			}
		}
		let roots = getChildren(null);
		if (!roots.length) {
			return { x: -240, y: -60 };
		}
		let maxRight = -Infinity;
		for (let n of _store.nodes) {
			let nb = getMeasuredBox(n, measuredSizes);
			if (n.x + nb.w > maxRight) maxRight = n.x + nb.w;
		}
		let baseY = roots.length ? Math.round(roots[0].y) : -40;
		return avoidCollisions(Math.round(maxRight + LAYOUT_TREE_H_GAP), baseY, 220, 82, measuredSizes);
	}

	// ---- Mutations (Serialized via withWriteLock) ----

	function bumpStoreAndNodeRev(node, actor = 'ui') {
		if (_store) _store.rev = (Number(_store.rev) || 1) + 1;
		if (node) {
			node.rev = (Number(node.rev) || 1) + 1;
			node.updatedBy = String(actor || 'ui');
			node.updatedAt = new Date().toISOString();
		}
	}

	function resolveNodeInStore(store, ref) {
		let q = String(ref || '').trim();
		if (!q) return null;
		let exact = store.nodes.find(n => n.id === q);
		if (exact) return exact;
		let ql = q.toLowerCase();
		let byPrefix = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql));
		if (byPrefix.length === 1) return byPrefix[0];
		let byTitleExact = store.nodes.filter(n => (n.title || '').toLowerCase() === ql);
		if (byTitleExact.length === 1) return byTitleExact[0];
		let byTitleSub = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql));
		if (byTitleSub.length === 1) return byTitleSub[0];
		if (byTitleSub.length > 1) throw new Error(`Ambiguous plan reference "${q}" (${byTitleSub.length} matches).`);
		return null;
	}

	function createNodeUnlocked(store, {
		parentId = null,
		kind = 'plan',
		title = '',
		note = '',
		deliverable = '',
		criteria = '',
		status = 'todo',
		x = null,
		y = null,
		schedule = null,
		docs = [],
		dependsOn = [],
		parallelGroup = '',
		worktree = '',
		humanGate = '',
		docCollection = '',
		orcaTarget = null,
		orcaRun = null,
		srs = null,
		collapsed = false,
		preserveParentCollapsed = false,
		measuredSizes = null,
		origin = 'ui',
		actor = 'ui',
		skipUndo = false,
		skipPersist = false,
		silent = false,
		allowOverlap = false,
		autoShift = false,
		enforceDailyCap = false,
	} = {}) {
		let cleanStatus = VALID_STATUSES.has(status) ? status : 'todo';
		let cleanHumanGate = normalizeHumanGate(humanGate);
		let guarded = enforceHumanGateScheduleGuard(store, {
			schedule,
			humanGate: cleanHumanGate,
			status: cleanStatus,
			excludeId: null,
			allowOverlap: Boolean(allowOverlap || origin === 'ui'),
			autoShift: Boolean(autoShift),
			enforceDailyCap: Boolean(enforceDailyCap),
		});
		if (origin === 'ui' && !skipUndo) recordUndoSnapshot();
		let pId = parentId && store.nodes.some(n => n.id === parentId) ? parentId : null;
		let siblings = getChildren(pId);
		let nextOrder = siblings.length ? Math.max(...siblings.map(s => s.order)) + 1 : 0;
		let hasExplicitPos = x !== null && x !== undefined && y !== null && y !== undefined
			&& Number.isFinite(Number(x)) && Number.isFinite(Number(y));
		let pos = hasExplicitPos
			? { x: Math.round(Number(x)), y: Math.round(Number(y)) }
			: computeNextPosition(pId, measuredSizes);

		// Auto-expand parent if collapsed so new child is immediately visible (unless caller preserves collapsed)
		if (pId && !preserveParentCollapsed) {
			let parent = store.nodes.find(n => n.id === pId);
			if (parent && parent.collapsed) parent.collapsed = false;
		}

		let nowIso = new Date().toISOString();
		let cleanKind = normalizeKind(kind);
		let newId = makeNodeID();
		let idSet = new Set(store.nodes.map(n => n.id));
		let cleanDeps = normalizeDependsOn(dependsOn, newId).filter(d => idSet.has(d));
		let node = {
			id: newId,
			parentId: pId,
			kind: cleanKind,
			title: title === '' ? '' : (String(title || '').trim() || (pId ? '新子计划' : '新计划')),
			note: String(note || ''),
			deliverable: String(deliverable || '').trim(),
			criteria: String(criteria || '').trim(),
			status: cleanStatus,
			prevStatus: cleanStatus === 'done' ? 'todo' : cleanStatus,
			x: pos.x,
			y: pos.y,
			collapsed: Boolean(collapsed),
			schedule: guarded.schedule,
			docs: normalizeDocs(docs),
			dependsOn: cleanDeps,
			parallelGroup: String(parallelGroup || '').trim(),
			worktree: String(worktree || '').trim(),
			humanGate: cleanHumanGate,
			docCollection: normalizeDocCollection(docCollection),
			orcaTarget: normalizeOrcaTarget(orcaTarget),
			orcaRun: normalizeOrcaRun(orcaRun),
			srs: normalizeSrsMeta(srs),
			order: nextOrder,
			rev: 1,
			updatedBy: String(actor || (origin === 'ui' ? 'ui' : 'cli')),
			createdAt: nowIso,
			updatedAt: nowIso,
			completedAt: cleanStatus === 'done' ? nowIso : null,
		};
		store.nodes.push(node);
		store.rev = (Number(store.rev) || 1) + 1;
		if (!skipPersist) {
			schedulePersist();
		}
		if (!silent) emitUpdated('create');
		return node;
	}

	async function createNode(opts = {}) {
		let opId = opts?.opId ? String(opts.opId).trim() : '';
		return withWriteLock(async () => {
			if (opId) {
				let cached = getCachedOpResult(`create:${opId}`);
				if (cached) return cached;
			}
			let store = _store || await ensureLoaded();
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let node = createNodeUnlocked(store, {
				...opts,
				origin,
				actor,
				skipPersist: origin !== 'ui',
			});
			if (origin !== 'ui') {
				await persistNow(false);
				void appendOpLog({ actor, origin, op: 'create', nodeId: node.id, rev: node.rev, title: node.title });
			}
			if (opId) setCachedOpResult(`create:${opId}`, node);
			return node;
		});
	}

	function updateNodeSync(id, patch = {}, {
		silent = false,
		immediatePersist = false,
		origin = 'ui',
		actor = null,
		ifRev = undefined,
		skipPersist = false,
		allowOverlap = false,
		autoShift = false,
		enforceDailyCap = false,
	} = {}) {
		if (!_store) return null;
		let node = _store.nodes.find(n => n.id === id);
		if (!node) return null;

		let expectedRev = ifRev !== undefined && ifRev !== null ? ifRev : patch.ifRev;
		if (expectedRev !== undefined && expectedRev !== null && expectedRev !== '') {
			if (Number(node.rev || 1) !== Number(expectedRev)) {
				throw makeConflictError(node, expectedRev);
			}
		}

		// Pre-validate humanGate schedule mutual exclusion BEFORE mutating node in-place
		let nextStatusPreview = (patch.status !== undefined && VALID_STATUSES.has(patch.status)) ? patch.status : node.status;
		let nextGatePreview = patch.humanGate !== undefined ? normalizeHumanGate(patch.humanGate) : normalizeHumanGate(node.humanGate);
		let nextSchedulePreview = node.schedule;
		let touchesScheduleOrGate = patch.schedule !== undefined
			|| (patch.schedulePatch && typeof patch.schedulePatch === 'object')
			|| patch.humanGate !== undefined
			|| (patch.status !== undefined && nextStatusPreview !== 'done' && nextStatusPreview !== 'paused' && (node.status === 'done' || node.status === 'paused'));
		if (patch.schedule !== undefined) {
			nextSchedulePreview = normalizeSchedule(patch.schedule);
		}
		else if (patch.schedulePatch && typeof patch.schedulePatch === 'object') {
			let cur = node.schedule || { date: '', endDate: '', startTime: '', endTime: '' };
			let merged = { ...cur };
			for (let k of ['date', 'endDate', 'startTime', 'endTime']) {
				if (patch.schedulePatch[k] !== undefined) {
					merged[k] = patch.schedulePatch[k] === null ? '' : String(patch.schedulePatch[k]);
				}
			}
			if (!merged.date && (merged.startTime || merged.endTime)) {
				merged.date = formatLocalDate(new Date());
			}
			nextSchedulePreview = normalizeSchedule(merged);
		}
		let guardedSchedule = null;
		if (touchesScheduleOrGate && nextGatePreview && nextStatusPreview !== 'done' && nextStatusPreview !== 'paused' && nextSchedulePreview?.date) {
			guardedSchedule = enforceHumanGateScheduleGuard(_store, {
				schedule: nextSchedulePreview,
				humanGate: nextGatePreview,
				status: nextStatusPreview,
				excludeId: node.id,
				allowOverlap: Boolean(allowOverlap || patch.allowOverlap || origin === 'ui'),
				autoShift: Boolean(autoShift || patch.autoShift),
				enforceDailyCap: Boolean(enforceDailyCap || patch.enforceDailyCap),
			});
		}

		if (patch.title !== undefined) {
			node.title = String(patch.title).trim() || '未命名计划';
		}
		if (patch.kind !== undefined) {
			node.kind = normalizeKind(patch.kind);
		}
		if (patch.note !== undefined) {
			node.note = String(patch.note);
		}
		if (patch.appendNote !== undefined && patch.appendNote !== null && String(patch.appendNote).trim()) {
			let extra = String(patch.appendNote).trim();
			node.note = node.note ? `${node.note}\n${extra}` : extra;
		}
		if (patch.deliverable !== undefined) {
			node.deliverable = String(patch.deliverable || '').trim();
		}
		if (patch.criteria !== undefined) {
			node.criteria = String(patch.criteria || '').trim();
		}
		let transitionedToDone = false;
		if (patch.status !== undefined && VALID_STATUSES.has(patch.status)) {
			if (patch.status === 'done' && node.status !== 'done') {
				node.prevStatus = node.status;
				node.completedAt = new Date().toISOString();
				transitionedToDone = true;
			}
			else if (patch.status !== 'done') {
				node.prevStatus = patch.status;
				node.completedAt = null;
			}
			node.status = patch.status;
		}
		if (transitionedToDone) {
			if (patch.orcaRun === undefined && node.orcaRun && (node.orcaRun.state === 'dispatching' || node.orcaRun.state === 'working' || node.orcaRun.state === 'waiting_input')) {
				node.orcaRun = {
					...node.orcaRun,
					state: 'done',
					updatedAt: node.completedAt || new Date().toISOString(),
				};
			}
			let doneDocKeys = (node.docs || []).map(d => d?.key).filter(Boolean);
			try {
				let mh = typeof window !== 'undefined' ? (window.ZoteroMindHerdr || window.ZoteroMindOrca) : null;
				if (mh?.removeStickySessionForPlan) {
					void mh.removeStickySessionForPlan(node.id, {
						docKeys: doneDocKeys,
						reason: 'plan-done',
					});
				}
			}
			catch (_) {}
		}
		if (patch.x !== undefined && patch.x !== null && Number.isFinite(Number(patch.x))) {
			node.x = Math.round(Number(patch.x));
		}
		if (patch.y !== undefined && patch.y !== null && Number.isFinite(Number(patch.y))) {
			node.y = Math.round(Number(patch.y));
		}
		if (patch.collapsed !== undefined) {
			node.collapsed = !!patch.collapsed;
		}
		if (guardedSchedule) {
			node.schedule = guardedSchedule.schedule;
		}
		else if (patch.schedule !== undefined) {
			node.schedule = normalizeSchedule(patch.schedule);
		}
		else if (patch.schedulePatch && typeof patch.schedulePatch === 'object') {
			node.schedule = nextSchedulePreview;
		}
		if (patch.docs !== undefined) {
			node.docs = normalizeDocs(patch.docs);
		}
		if (Array.isArray(patch.addDocs) && patch.addDocs.length) {
			for (let d of patch.addDocs) {
				if (!d?.key) continue;
				let k = String(d.key).trim();
				if (k && !node.docs.some(x => x.key === k)) {
					node.docs.push({
						key: k,
						title: String(d.title || k),
						format: String(d.format || 'DOC'),
						path: String(d.path || ''),
					});
				}
			}
		}
		if (Array.isArray(patch.removeDocs) && patch.removeDocs.length) {
			let rmSet = new Set(patch.removeDocs.map(k => String(k || '').trim()).filter(Boolean));
			if (rmSet.size) node.docs = node.docs.filter(d => !rmSet.has(d.key));
		}
		if (patch.parallelGroup !== undefined) {
			node.parallelGroup = String(patch.parallelGroup || '').trim();
		}
		if (patch.worktree !== undefined) {
			node.worktree = String(patch.worktree || '').trim();
		}
		if (patch.humanGate !== undefined) {
			node.humanGate = normalizeHumanGate(patch.humanGate);
		}
		if (patch.docCollection !== undefined) {
			node.docCollection = normalizeDocCollection(patch.docCollection);
		}
		if (patch.orcaTarget !== undefined) {
			node.orcaTarget = normalizeOrcaTarget(patch.orcaTarget);
		}
		if (patch.orcaRun !== undefined) {
			node.orcaRun = normalizeOrcaRun(patch.orcaRun);
		}
		if (patch.srs !== undefined) {
			node.srs = normalizeSrsMeta(patch.srs);
		}
		if (patch.dependsOn !== undefined) {
			let idSet = new Set(_store.nodes.map(n => n.id));
			let nextDeps = normalizeDependsOn(patch.dependsOn, node.id).filter(d => idSet.has(d));
			for (let depId of nextDeps) {
				if (wouldCreateDepCycle(_store, node.id, depId)) {
					throw new Error(`Dependency cycle detected between "${node.id}" and "${depId}".`);
				}
			}
			node.dependsOn = nextDeps;
		}
		if (Array.isArray(patch.addDependsOn) && patch.addDependsOn.length) {
			if (!Array.isArray(node.dependsOn)) node.dependsOn = [];
			let idSet = new Set(_store.nodes.map(n => n.id));
			for (let rawDep of patch.addDependsOn) {
				let depId = String(rawDep || '').trim();
				if (!depId || depId === node.id || !idSet.has(depId)) continue;
				if (wouldCreateDepCycle(_store, node.id, depId)) {
					throw new Error(`Dependency cycle detected between "${node.id}" and "${depId}".`);
				}
				if (!node.dependsOn.includes(depId)) node.dependsOn.push(depId);
			}
		}
		if (Array.isArray(patch.removeDependsOn) && patch.removeDependsOn.length) {
			let rmDepSet = new Set(patch.removeDependsOn.map(k => String(k || '').trim()).filter(Boolean));
			if (rmDepSet.size && Array.isArray(node.dependsOn)) {
				node.dependsOn = node.dependsOn.filter(d => !rmDepSet.has(d));
			}
		}
		if (patch.parentId !== undefined) {
			let nextParent = patch.parentId ? String(patch.parentId) : null;
			if (nextParent !== node.id) {
				let desc = getDescendantIDs(node.id);
				if (!nextParent || (!desc.has(nextParent) && _store.nodes.some(n => n.id === nextParent))) {
					node.parentId = nextParent;
				}
			}
		}

		let effActor = actor || (origin === 'ui' ? 'ui' : 'cli');
		bumpStoreAndNodeRev(node, effActor);
		if (!skipPersist) {
			if (immediatePersist) void persistNow(false);
			else schedulePersist();
		}
		if (!silent) emitUpdated('update');
		return node;
	}

	async function updateNode(id, patch = {}, opts = {}) {
		return withWriteLock(async () => {
			if (!_store) await ensureLoaded();
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let updated = updateNodeSync(id, patch, {
				...opts,
				origin,
				actor,
				skipPersist: origin !== 'ui',
			});
			if (updated && origin !== 'ui') {
				await persistNow(false);
				void appendOpLog({
					actor,
					origin,
					op: 'update',
					nodeId: updated.id,
					rev: updated.rev,
					fields: Object.keys(patch || {}).filter(k => k !== 'ifRev'),
				});
			}
			return updated;
		});
	}

	async function toggleDone(id, opts = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let node = store.nodes.find(n => n.id === id);
			if (!node) return null;
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let nextStatus = node.status === 'done'
				? (VALID_STATUSES.has(node.prevStatus) && node.prevStatus !== 'done' ? node.prevStatus : 'todo')
				: 'done';
			let updated = updateNodeSync(id, { status: nextStatus }, {
				...opts,
				origin,
				actor,
				skipPersist: origin !== 'ui',
			});
			if (updated && origin !== 'ui') {
				await persistNow(false);
				void appendOpLog({ actor, origin, op: 'toggle', nodeId: updated.id, rev: updated.rev, status: updated.status });
			}
			return updated;
		});
	}

	function reparentNodeUnlocked(store, id, newParentId = null, {
		autoPosition = true,
		shiftSubtree = true,
		measuredSizes = null,
		origin = 'ui',
		actor = 'ui',
		ifRev = undefined,
		skipUndo = false,
		skipPersist = false,
		silent = false,
	} = {}) {
		let node = store.nodes.find(n => n.id === id);
		if (!node) return null;
		if (ifRev !== undefined && ifRev !== null && ifRev !== '' && Number(node.rev || 1) !== Number(ifRev)) {
			throw makeConflictError(node, ifRev);
		}

		let nextParentId = newParentId ? String(newParentId) : null;
		if (nextParentId === node.id) return null;

		let desc = getDescendantIDs(node.id);
		if (nextParentId) {
			if (desc.has(nextParentId)) return null; // Prevent cycle
			let newParent = store.nodes.find(n => n.id === nextParentId);
			if (!newParent) return null;
			if (newParent.collapsed) newParent.collapsed = false;
		}

		let prevParentId = node.parentId || null;
		if (prevParentId === nextParentId) return node;
		if (origin === 'ui' && !skipUndo) recordUndoSnapshot();

		let existingSiblings = getChildren(nextParentId).filter(s => s.id !== node.id);
		node.parentId = nextParentId;
		node.order = existingSiblings.length ? Math.max(...existingSiblings.map(s => s.order)) + 1 : 0;

		if (autoPosition && nextParentId) {
			let newParent = store.nodes.find(n => n.id === nextParentId);
			let pBox = getMeasuredBox(newParent, measuredSizes);
			let selfBox = getMeasuredBox(node, measuredSizes);
			let rawX = Math.round(newParent.x + pBox.cardW + LAYOUT_H_GAP);
			let rawY = newParent.y;
			if (existingSiblings.length) {
				let maxBottom = -Infinity;
				for (let s of existingSiblings) {
					let subIds = [s.id, ...getDescendantIDs(s.id)];
					for (let sid of subIds) {
						let sn = store.nodes.find(item => item.id === sid);
						if (!sn) continue;
						let sb = getMeasuredBox(sn, measuredSizes);
						if (sn.y + sb.h > maxBottom) maxBottom = sn.y + sb.h;
					}
				}
				rawY = Math.round(maxBottom + LAYOUT_V_GAP);
			}
			let ignoreSet = new Set([node.id, ...desc]);
			let safePos = avoidCollisions(rawX, rawY, selfBox.w, selfBox.h, measuredSizes, ignoreSet);
			let dx = safePos.x - node.x;
			let dy = safePos.y - node.y;
			node.x = safePos.x;
			node.y = safePos.y;
			if (shiftSubtree && (dx || dy)) {
				for (let n of store.nodes) {
					if (desc.has(n.id)) {
						n.x += dx;
						n.y += dy;
					}
				}
			}
		}

		bumpStoreAndNodeRev(node, actor || (origin === 'ui' ? 'ui' : 'cli'));
		if (!skipPersist) void persistNow(false);
		if (!silent) emitUpdated('reparent');
		return node;
	}

	async function reparentNode(id, newParentId = null, opts = {}) {
		return withWriteLock(async () => {
			let store = _store || await ensureLoaded();
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let moved = reparentNodeUnlocked(store, id, newParentId, {
				...opts,
				origin,
				actor,
				skipPersist: origin !== 'ui',
			});
			if (moved && origin !== 'ui') {
				await persistNow(false);
				void appendOpLog({ actor, origin, op: 'move', nodeId: moved.id, rev: moved.rev, parentId: moved.parentId });
			}
			return moved;
		});
	}

	async function moveNodeDelta(id, dx, dy, moveSubtree = true) {
		let store = await ensureLoaded();
		let node = store.nodes.find(n => n.id === id);
		if (!node) return;
		let rdx = Math.round(dx);
		let rdy = Math.round(dy);
		if (!rdx && !rdy) return;
		node.x += rdx;
		node.y += rdy;
		if (moveSubtree) {
			let desc = getDescendantIDs(id);
			for (let n of store.nodes) {
				if (desc.has(n.id)) {
					n.x += rdx;
					n.y += rdy;
				}
			}
		}
		schedulePersist(320);
	}

	async function attachDoc(nodeId, docInfo, opts = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let node = store.nodes.find(n => n.id === nodeId);
			if (!node || !docInfo?.key) return null;
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let key = String(docInfo.key).trim();
			if (!key) return null;
			if (!node.docs.some(d => d.key === key)) {
				node.docs.push({
					key,
					title: String(docInfo.title || key),
					format: String(docInfo.format || 'DOC'),
					path: String(docInfo.path || ''),
				});
				bumpStoreAndNodeRev(node, actor);
				if (origin !== 'ui') {
					await persistNow(false);
					void appendOpLog({ actor, origin, op: 'doc.add', nodeId: node.id, rev: node.rev, docKey: key });
				}
				else {
					schedulePersist();
				}
				emitUpdated('attach-doc');
			}
			return node;
		});
	}

	async function detachDoc(nodeId, docKey, opts = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let node = store.nodes.find(n => n.id === nodeId);
			if (!node) return null;
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let prevLen = node.docs.length;
			node.docs = node.docs.filter(d => d.key !== docKey);
			if (node.docs.length !== prevLen) {
				bumpStoreAndNodeRev(node, actor);
				if (origin !== 'ui') {
					await persistNow(false);
					void appendOpLog({ actor, origin, op: 'doc.remove', nodeId: node.id, rev: node.rev, docKey });
				}
				else {
					schedulePersist();
				}
				emitUpdated('detach-doc');
			}
			return node;
		});
	}

	function deleteNodeUnlocked(store, id, deleteSubtree = true, {
		origin = 'ui',
		ifRev = undefined,
		skipUndo = false,
		skipPersist = false,
		silent = false,
	} = {}) {
		let target = store.nodes.find(n => n.id === id);
		if (!target) return [];
		if (ifRev !== undefined && ifRev !== null && ifRev !== '' && Number(target.rev || 1) !== Number(ifRev)) {
			throw makeConflictError(target, ifRev);
		}
		if (origin === 'ui' && !skipUndo) recordUndoSnapshot();
		let removeIDs = new Set([id]);
		if (deleteSubtree) {
			for (let cid of getDescendantIDs(id)) removeIDs.add(cid);
		}
		else {
			for (let n of store.nodes) {
				if (n.parentId === id) n.parentId = target.parentId || null;
			}
		}
		store.nodes = store.nodes.filter(n => !removeIDs.has(n.id));
		// Remove deleted nodes from remaining nodes' dependsOn lists
		for (let n of store.nodes) {
			if (Array.isArray(n.dependsOn) && n.dependsOn.some(d => removeIDs.has(d))) {
				n.dependsOn = n.dependsOn.filter(d => !removeIDs.has(d));
			}
		}
		store.rev = (Number(store.rev) || 1) + 1;
		if (!skipPersist) schedulePersist();
		if (!silent) emitUpdated('delete');
		return [...removeIDs];
	}

	async function deleteNode(id, deleteSubtree = true, opts = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let ids = deleteNodeUnlocked(store, id, deleteSubtree, {
				...opts,
				origin,
				skipPersist: origin !== 'ui',
			});
			if (ids.length && origin !== 'ui') {
				await persistNow(false);
				void appendOpLog({ actor, origin, op: 'delete', nodeId: id, deletedIds: ids });
			}
			return ids;
		});
	}

	function autoLayoutUnlocked(store, measuredSizes = null, { origin = 'ui', skipUndo = false, skipPersist = false, silent = false } = {}) {
		if (!store.nodes.length) return;
		if (origin === 'ui' && !skipUndo) recordUndoSnapshot();

		let childrenMap = new Map();
		for (let n of store.nodes) {
			let p = n.parentId || null;
			if (!childrenMap.has(p)) childrenMap.set(p, []);
			childrenMap.get(p).push(n);
		}
		for (let list of childrenMap.values()) {
			list.sort((a, b) => (a.order - b.order) || (a.y - b.y));
		}

		const getSize = (n) => getMeasuredBox(n, measuredSizes);

		const getChildGap = (prevKid, nextKid) => {
			let prevHasKids = !prevKid.collapsed && (childrenMap.get(prevKid.id)?.length > 0);
			let nextHasKids = !nextKid.collapsed && (childrenMap.get(nextKid.id)?.length > 0);
			return (prevHasKids || nextHasKids) ? LAYOUT_BRANCH_GAP : LAYOUT_V_GAP;
		};

		let subtreeHeight = new Map();
		const measureHeight = (node) => {
			let sz = getSize(node);
			let kids = node.collapsed ? [] : (childrenMap.get(node.id) || []);
			if (!kids.length) {
				subtreeHeight.set(node.id, sz.h);
				return sz.h;
			}
			let totalKidsH = 0;
			for (let i = 0; i < kids.length; i++) {
				if (i > 0) totalKidsH += getChildGap(kids[i - 1], kids[i]);
				totalKidsH += measureHeight(kids[i]);
			}
			let h = Math.max(sz.h, totalKidsH);
			subtreeHeight.set(node.id, h);
			return h;
		};

		let subtreeWidth = new Map();
		const measureWidth = (node) => {
			let sz = getSize(node);
			let kids = node.collapsed ? [] : (childrenMap.get(node.id) || []);
			if (!kids.length) {
				subtreeWidth.set(node.id, sz.w);
				return sz.w;
			}
			let maxKidW = 0;
			for (let kid of kids) {
				let kw = measureWidth(kid);
				if (kw > maxKidW) maxKidW = kw;
			}
			let w = sz.w + LAYOUT_H_GAP + maxKidW;
			subtreeWidth.set(node.id, w);
			return w;
		};

		const placeSubtree = (node, x, topY) => {
			let sz = getSize(node);
			let totalH = subtreeHeight.get(node.id) || sz.h;
			let kids = node.collapsed ? [] : (childrenMap.get(node.id) || []);
			if (!kids.length) {
				node.x = Math.round(x);
				node.y = Math.round(topY + (totalH - sz.h) / 2);
				return;
			}
			let kidsTotalH = 0;
			for (let i = 0; i < kids.length; i++) {
				if (i > 0) kidsTotalH += getChildGap(kids[i - 1], kids[i]);
				kidsTotalH += subtreeHeight.get(kids[i].id) || DEFAULT_NODE_H;
			}
			let curY = topY + (totalH - kidsTotalH) / 2;
			let childX = Math.round(x + sz.w + LAYOUT_H_GAP);
			let firstMid = null;
			let lastMid = null;
			for (let i = 0; i < kids.length; i++) {
				let kid = kids[i];
				let kh = subtreeHeight.get(kid.id) || DEFAULT_NODE_H;
				placeSubtree(kid, childX, curY);
				let kidSz = getSize(kid);
				let mid = kid.y + Math.min(46, kidSz.h) / 2;
				if (firstMid === null) firstMid = mid;
				lastMid = mid;
				if (i < kids.length - 1) {
					curY += kh + getChildGap(kid, kids[i + 1]);
				}
			}
			node.x = Math.round(x);
			let idealY = Math.round(((firstMid + lastMid) / 2) - Math.min(46, sz.h) / 2);
			let minY = Math.round(topY);
			let maxY = Math.round(topY + totalH - sz.h);
			node.y = Math.max(minY, Math.min(maxY, idealY));
		};

		// Arrange top-level root plan trees horizontally side-by-side (left -> right)
		let roots = childrenMap.get(null) || [];
		let totalAllW = 0;
		for (let i = 0; i < roots.length; i++) {
			if (i > 0) totalAllW += LAYOUT_TREE_H_GAP;
			measureHeight(roots[i]);
			totalAllW += measureWidth(roots[i]);
		}
		let cursorX = Math.round(-totalAllW / 2);
		for (let i = 0; i < roots.length; i++) {
			let r = roots[i];
			let rh = subtreeHeight.get(r.id) || DEFAULT_NODE_H;
			let rw = subtreeWidth.get(r.id) || DEFAULT_NODE_W;
			placeSubtree(r, cursorX, Math.round(-rh / 2));
			cursorX += rw + LAYOUT_TREE_H_GAP;
		}

		store.rev = (Number(store.rev) || 1) + 1;
		if (!skipPersist) schedulePersist(150);
		if (!silent) emitUpdated('layout');
	}

	async function autoLayout(measuredSizes = null, opts = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			autoLayoutUnlocked(store, measuredSizes, {
				...opts,
				origin,
				skipPersist: origin !== 'ui',
			});
			if (origin !== 'ui') {
				await persistNow(false);
				void appendOpLog({ actor, origin, op: 'layout', count: store.nodes.length });
			}
		});
	}

	async function applyBatch({
		ops = [],
		opId = '',
		actor = 'cli',
		origin = 'api',
		measuredSizes = null,
		resolveDocs = null,
	} = {}) {
		if (!Array.isArray(ops) || !ops.length) {
			throw new Error('batch ops must be a non-empty array.');
		}
		let cleanOpId = opId ? String(opId).trim() : '';
		return withWriteLock(async () => {
			if (cleanOpId) {
				let cached = getCachedOpResult(`batch:${cleanOpId}`);
				if (cached) return { ...cached, replayed: true };
			}
			let store = await ensureLoaded();
			let prevNodesSnap = cloneNodes(store.nodes);
			let prevRev = store.rev;
			let aliases = {};
			let results = [];

			const resolveRef = (raw) => {
				if (!raw) return null;
				let s = String(raw).trim();
				if (aliases[s]) return aliases[s];
				let found = resolveNodeInStore(store, s);
				return found ? found.id : null;
			};

			try {
				for (let i = 0; i < ops.length; i++) {
					let step = ops[i];
					if (!step || typeof step !== 'object') {
						throw new Error(`Invalid batch step at index ${i}`);
					}
					let op = String(step.op || '').trim().toLowerCase();
					if (op === 'create' || op === 'add') {
						let title = String(step.title || '').trim();
						if (!title) throw new Error(`Batch step ${i} (create): title is required.`);
						let parentId = null;
						if (step.parent) {
							parentId = resolveRef(step.parent);
							if (!parentId) throw new Error(`Batch step ${i} (create): parent not found "${step.parent}"`);
						}
						let docs = Array.isArray(step.docs) ? step.docs : [];
						if (docs.length && typeof resolveDocs === 'function') {
							docs = await resolveDocs(docs);
						}
						let sched = step.schedule || null;
						if (!sched && (step.date || step.endDate || step.startTime || step.endTime)) {
							sched = {
								date: step.date || '',
								endDate: step.endDate || '',
								startTime: step.startTime || '',
								endTime: step.endTime || '',
							};
						}
						let depIds = [];
						if (Array.isArray(step.dependsOn) && step.dependsOn.length) {
							for (let rawDep of step.dependsOn) {
								let resolvedDep = resolveRef(rawDep);
								if (!resolvedDep) throw new Error(`Batch step ${i} (create): dependency not found "${rawDep}"`);
								depIds.push(resolvedDep);
							}
						}
						let node = createNodeUnlocked(store, {
							parentId,
							kind: step.kind || 'plan',
							title,
							note: step.note || '',
							deliverable: step.deliverable || '',
							criteria: step.criteria || '',
							status: step.status || 'todo',
							schedule: sched,
							docs,
							dependsOn: depIds,
							parallelGroup: step.parallelGroup || '',
							worktree: step.worktree || '',
							humanGate: step.humanGate || '',
							docCollection: step.docCollection || '',
							x: step.x !== undefined ? step.x : null,
							y: step.y !== undefined ? step.y : null,
							measuredSizes,
							origin,
							actor,
							skipUndo: true,
							skipPersist: true,
							silent: true,
							allowOverlap: Boolean(step.allowOverlap),
							autoShift: Boolean(step.autoShift),
							enforceDailyCap: Boolean(step.enforceDailyCap),
						});
						if (step.as) aliases[String(step.as).trim()] = node.id;
						results.push({ index: i, op: 'create', id: node.id, rev: node.rev, title: node.title });
					}
					else if (op === 'update' || op === 'done' || op === 'undone' || op === 'toggle' || op === 'status') {
						let targetId = resolveRef(step.id || step.ref);
						if (!targetId) throw new Error(`Batch step ${i} (${op}): plan node not found "${step.id || step.ref}"`);
						let patch = { ...(step.patch || {}) };
						for (let k of ['title', 'kind', 'note', 'appendNote', 'deliverable', 'criteria', 'status', 'schedule', 'schedulePatch', 'parallelGroup', 'worktree', 'humanGate', 'docCollection', 'collapsed', 'x', 'y']) {
							if (step[k] !== undefined) patch[k] = step[k];
						}
						if (Array.isArray(step.dependsOn)) {
							patch.dependsOn = step.dependsOn.map(rawDep => {
								let rid = resolveRef(rawDep);
								if (!rid) throw new Error(`Batch step ${i} (${op}): dependency not found "${rawDep}"`);
								return rid;
							});
						}
						if (Array.isArray(step.addDependsOn) && step.addDependsOn.length) {
							patch.addDependsOn = step.addDependsOn.map(rawDep => {
								let rid = resolveRef(rawDep);
								if (!rid) throw new Error(`Batch step ${i} (${op}): dependency not found "${rawDep}"`);
								return rid;
							});
						}
						if (Array.isArray(step.removeDependsOn) && step.removeDependsOn.length) {
							patch.removeDependsOn = step.removeDependsOn.map(rawDep => resolveRef(rawDep) || String(rawDep));
						}
						if (op === 'done') patch.status = 'done';
						else if (op === 'undone') patch.status = 'todo';
						else if (op === 'toggle') {
							let cur = store.nodes.find(n => n.id === targetId);
							patch.status = cur?.status === 'done' ? 'todo' : 'done';
						}
						if (Array.isArray(step.addDocs) && step.addDocs.length) {
							patch.addDocs = typeof resolveDocs === 'function' ? await resolveDocs(step.addDocs) : step.addDocs;
						}
						if (Array.isArray(step.removeDocs) && step.removeDocs.length) {
							patch.removeDocs = step.removeDocs;
						}
						let updated = updateNodeSync(targetId, patch, {
							origin,
							actor,
							ifRev: step.ifRev,
							skipPersist: true,
							silent: true,
							allowOverlap: Boolean(step.allowOverlap),
							autoShift: Boolean(step.autoShift),
							enforceDailyCap: Boolean(step.enforceDailyCap),
						});
						results.push({ index: i, op, id: updated.id, rev: updated.rev, status: updated.status });
					}
					else if (op === 'dep.add' || op === 'dep_add') {
						let targetId = resolveRef(step.id || step.ref);
						if (!targetId) throw new Error(`Batch step ${i} (dep.add): plan node not found "${step.id || step.ref}"`);
						let rawDeps = Array.isArray(step.after) ? step.after : (Array.isArray(step.dependsOn) ? step.dependsOn : (step.dep ? [step.dep] : []));
						let depIds = rawDeps.map(rawDep => {
							let rid = resolveRef(rawDep);
							if (!rid) throw new Error(`Batch step ${i} (dep.add): dependency not found "${rawDep}"`);
							return rid;
						});
						let updated = updateNodeSync(targetId, { addDependsOn: depIds }, {
							origin,
							actor,
							ifRev: step.ifRev,
							skipPersist: true,
							silent: true,
						});
						results.push({ index: i, op: 'dep.add', id: updated.id, rev: updated.rev, dependsOn: updated.dependsOn });
					}
					else if (op === 'dep.remove' || op === 'dep_remove') {
						let targetId = resolveRef(step.id || step.ref);
						if (!targetId) throw new Error(`Batch step ${i} (dep.remove): plan node not found "${step.id || step.ref}"`);
						let rawDeps = Array.isArray(step.after) ? step.after : (Array.isArray(step.dependsOn) ? step.dependsOn : (step.dep ? [step.dep] : []));
						let depIds = rawDeps.map(rawDep => resolveRef(rawDep) || String(rawDep));
						let updated = updateNodeSync(targetId, { removeDependsOn: depIds }, {
							origin,
							actor,
							ifRev: step.ifRev,
							skipPersist: true,
							silent: true,
						});
						results.push({ index: i, op: 'dep.remove', id: updated.id, rev: updated.rev, dependsOn: updated.dependsOn });
					}
					else if (op === 'doc.add' || op === 'doc_add') {
						let targetId = resolveRef(step.id || step.ref);
						if (!targetId) throw new Error(`Batch step ${i} (doc.add): plan node not found "${step.id || step.ref}"`);
						let rawKeys = Array.isArray(step.keys) ? step.keys : (step.key ? [step.key] : []);
						let resolved = typeof resolveDocs === 'function'
							? await resolveDocs(rawKeys)
							: rawKeys.map(k => (typeof k === 'string' ? { key: k, title: k, format: 'DOC' } : k));
						let updated = updateNodeSync(targetId, { addDocs: resolved }, {
							origin,
							actor,
							ifRev: step.ifRev,
							skipPersist: true,
							silent: true,
						});
						results.push({ index: i, op: 'doc.add', id: updated.id, rev: updated.rev, docsCount: updated.docs.length });
					}
					else if (op === 'doc.remove' || op === 'doc_remove') {
						let targetId = resolveRef(step.id || step.ref);
						if (!targetId) throw new Error(`Batch step ${i} (doc.remove): plan node not found "${step.id || step.ref}"`);
						let rawKeys = Array.isArray(step.keys) ? step.keys : (step.key ? [step.key] : []);
						let updated = updateNodeSync(targetId, { removeDocs: rawKeys }, {
							origin,
							actor,
							ifRev: step.ifRev,
							skipPersist: true,
							silent: true,
						});
						results.push({ index: i, op: 'doc.remove', id: updated.id, rev: updated.rev, docsCount: updated.docs.length });
					}
					else if (op === 'move' || op === 'reparent') {
						let targetId = resolveRef(step.id || step.ref);
						if (!targetId) throw new Error(`Batch step ${i} (move): plan node not found "${step.id || step.ref}"`);
						let nextParentId = step.root ? null : (step.parent ? resolveRef(step.parent) : null);
						if (step.parent && !step.root && !nextParentId) {
							throw new Error(`Batch step ${i} (move): parent not found "${step.parent}"`);
						}
						let moved = reparentNodeUnlocked(store, targetId, nextParentId, {
							autoPosition: !step.keepPos,
							shiftSubtree: true,
							measuredSizes,
							origin,
							actor,
							ifRev: step.ifRev,
							skipUndo: true,
							skipPersist: true,
							silent: true,
						});
						if (!moved) throw new Error(`Batch step ${i} (move): invalid reparent (cycle or self).`);
						results.push({ index: i, op: 'move', id: moved.id, rev: moved.rev, parentId: moved.parentId });
					}
					else if (op === 'delete' || op === 'rm') {
						let targetId = resolveRef(step.id || step.ref);
						if (!targetId) throw new Error(`Batch step ${i} (delete): plan node not found "${step.id || step.ref}"`);
						let deletedIds = deleteNodeUnlocked(store, targetId, !step.keepChildren, {
							origin,
							ifRev: step.ifRev,
							skipUndo: true,
							skipPersist: true,
							silent: true,
						});
						results.push({ index: i, op: 'delete', deletedIds, count: deletedIds.length });
					}
					else if (op === 'layout') {
						autoLayoutUnlocked(store, measuredSizes, {
							origin,
							skipUndo: true,
							skipPersist: true,
							silent: true,
						});
						results.push({ index: i, op: 'layout', count: store.nodes.length });
					}
					else {
						throw new Error(`Unknown batch op at index ${i}: "${step.op}"`);
					}
				}
			}
			catch (err) {
				// Atomic rollback on any error
				store.nodes = prevNodesSnap;
				store.rev = prevRev;
				throw err;
			}

			await persistNow(false);
			emitUpdated('batch');
			void appendOpLog({ actor, origin, op: 'batch', opId: cleanOpId || undefined, steps: ops.length, storeRev: store.rev });
			let out = { ok: true, rev: store.rev, count: results.length, results, aliases };
			if (cleanOpId) setCachedOpResult(`batch:${cleanOpId}`, out);
			return out;
		});
	}

	async function setViewport(vp) {
		let store = await ensureLoaded();
		if (!vp) return;
		store.viewport = {
			x: Number.isFinite(Number(vp.x)) ? Math.round(Number(vp.x) * 10) / 10 : store.viewport.x,
			y: Number.isFinite(Number(vp.y)) ? Math.round(Number(vp.y) * 10) / 10 : store.viewport.y,
			zoom: Number.isFinite(Number(vp.zoom)) ? Math.round(Number(vp.zoom) * 1000) / 1000 : store.viewport.zoom,
		};
		schedulePersist(500);
	}

	// ---- Daily Archive Storage (archive/YYYY/MM/YYYY-MM-DD.json) ----

	async function writeJsonAtomic(filePath, payload) {
		await withDiskLock(async () => {
			let dir = PathUtils.parent(filePath);
			await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
			let tmpPath = uniqueTmpPath(filePath);
			try {
				await IOUtils.writeUTF8(tmpPath, JSON.stringify(payload, null, 2));
				await IOUtils.move(tmpPath, filePath);
				tmpPath = null;
			}
			finally {
				if (tmpPath) {
					try { await IOUtils.remove(tmpPath, { ignoreAbsent: true }); } catch (_) {}
				}
			}
		});
	}

	async function readJsonSafe(filePath) {
		try {
			if (await IOUtils.exists(filePath)) {
				return JSON.parse(await IOUtils.readUTF8(filePath));
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
		return null;
	}

	function isValidDateStr(s) {
		return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.trim());
	}

	function resolveNodeArchiveDate(node, nodeById, nowMs = Date.now()) {
		if (isValidDateStr(node?.schedule?.endDate)) return node.schedule.endDate.trim();
		if (isValidDateStr(node?.schedule?.date)) return node.schedule.date.trim();
		// Inherit nearest scheduled ancestor's date so unscheduled subtasks stay with their plan day
		let cur = node?.parentId ? nodeById.get(node.parentId) : null;
		let seen = new Set([node?.id]);
		while (cur && !seen.has(cur.id)) {
			seen.add(cur.id);
			if (isValidDateStr(cur.schedule?.endDate)) return cur.schedule.endDate.trim();
			if (isValidDateStr(cur.schedule?.date)) return cur.schedule.date.trim();
			cur = cur.parentId ? nodeById.get(cur.parentId) : null;
		}
		for (let iso of [node?.completedAt, node?.updatedAt, node?.createdAt]) {
			if (typeof iso === 'string' && isValidDateStr(iso.slice(0, 10))) {
				return iso.slice(0, 10);
			}
		}
		return formatLocalDate(new Date(nowMs));
	}

	function buildAncestorsChain(node, nodeById) {
		let chain = [];
		let seen = new Set([node.id]);
		let cur = node.parentId ? nodeById.get(node.parentId) : null;
		while (cur && !seen.has(cur.id)) {
			seen.add(cur.id);
			chain.unshift({ id: cur.id, title: cur.title || '未命名计划' });
			cur = cur.parentId ? nodeById.get(cur.parentId) : null;
		}
		return chain;
	}

	function isExpiredBeyondDays(node, days = DEFAULT_AUTO_ARCHIVE_DAYS, nowMs = Date.now()) {
		let ev = evaluateNodeTime(node, nowMs);
		if (!ev.hasSchedule || ev.endMs === null) return false;
		let thresholdMs = Math.max(1, Number(days) || DEFAULT_AUTO_ARCHIVE_DAYS) * 24 * 3600 * 1000;
		return (nowMs - ev.endMs) > thresholdMs;
	}

	function collectExpiredArchiveIDs(store, days = DEFAULT_AUTO_ARCHIVE_DAYS, nowMs = Date.now()) {
		if (!store?.nodes?.length) return new Set();
		let nodeById = new Map(store.nodes.map(n => [n.id, n]));
		let childrenMap = new Map();
		for (let n of store.nodes) {
			let p = n.parentId && nodeById.has(n.parentId) ? n.parentId : null;
			if (!childrenMap.has(p)) childrenMap.set(p, []);
			childrenMap.get(p).push(n);
		}
		let expiredDirect = new Set();
		let activeDirect = new Set();
		for (let n of store.nodes) {
			if (n.schedule?.date) {
				if (isExpiredBeyondDays(n, days, nowMs)) expiredDirect.add(n.id);
				else activeDirect.add(n.id);
			}
		}
		if (!expiredDirect.size) return new Set();

		let hasActiveDescendantCache = new Map();
		const hasActiveDescendant = (id, stack = new Set()) => {
			if (hasActiveDescendantCache.has(id)) return hasActiveDescendantCache.get(id);
			if (stack.has(id)) return false;
			stack.add(id);
			let kids = childrenMap.get(id) || [];
			let res = false;
			for (let k of kids) {
				if (activeDirect.has(k.id) || hasActiveDescendant(k.id, stack)) {
					res = true;
					break;
				}
			}
			hasActiveDescendantCache.set(id, res);
			return res;
		};

		let archiveIDs = new Set(expiredDirect);
		// Include unscheduled descendants of expired nodes as long as they don't hold active/future schedules
		let changed = true;
		while (changed) {
			changed = false;
			for (let n of store.nodes) {
				if (archiveIDs.has(n.id) || activeDirect.has(n.id)) continue;
				if (n.parentId && archiveIDs.has(n.parentId) && !hasActiveDescendant(n.id)) {
					archiveIDs.add(n.id);
					changed = true;
				}
			}
		}
		return archiveIDs;
	}

	function countArchiveEligible(days = null, nowMs = Date.now()) {
		if (!_store) return { expiredCount: 0, doneCount: 0 };
		let d = days ?? (_store.settings?.autoArchiveDays || DEFAULT_AUTO_ARCHIVE_DAYS);
		let expiredIDs = collectExpiredArchiveIDs(_store, d, nowMs);
		let doneCount = 0;
		for (let n of _store.nodes) {
			if (n.status === 'done') doneCount++;
		}
		return { expiredCount: expiredIDs.size, doneCount };
	}

	async function scanArchiveDiskIndex() {
		let archiveDir = getArchiveDir();
		let days = [];
		if (!(await IOUtils.exists(archiveDir))) {
			return { version: SCHEMA_VERSION, updatedAt: new Date().toISOString(), totalNodes: 0, days: [] };
		}
		let yearEntries = [];
		try { yearEntries = await IOUtils.getChildren(archiveDir); } catch (_) {}
		for (let yp of yearEntries) {
			let yName = PathUtils.filename(yp);
			if (!/^\d{4}$/.test(yName)) continue;
			let monthEntries = [];
			try { monthEntries = await IOUtils.getChildren(yp); } catch (_) {}
			for (let mp of monthEntries) {
				let mName = PathUtils.filename(mp);
				if (!/^\d{2}$/.test(mName)) continue;
				let fileEntries = [];
				try { fileEntries = await IOUtils.getChildren(mp); } catch (_) {}
				for (let fp of fileEntries) {
					let fName = PathUtils.filename(fp);
					let dm = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(fName);
					if (!dm) continue;
					let parsed = await readJsonSafe(fp);
					let list = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
					if (!list.length) continue;
					let doneCount = list.filter(n => n.status === 'done').length;
					let overdueCount = list.filter(n => n.status !== 'done').length;
					days.push({
						date: dm[1],
						year: yName,
						month: mName,
						count: list.length,
						doneCount,
						overdueCount,
						updatedAt: parsed.updatedAt || new Date().toISOString(),
						relPath: `${yName}/${mName}/${fName}`,
					});
				}
			}
		}
		days.sort((a, b) => b.date.localeCompare(a.date));
		let totalNodes = days.reduce((acc, d) => acc + d.count, 0);
		return {
			version: SCHEMA_VERSION,
			updatedAt: new Date().toISOString(),
			totalNodes,
			days,
		};
	}

	async function getArchiveIndex({ rebuild = false } = {}) {
		await ensureLoaded();
		let idxPath = getArchiveIndexPath();
		if (!rebuild) {
			let cached = await readJsonSafe(idxPath);
			if (cached && Array.isArray(cached.days)) return cached;
		}
		let rebuilt = await scanArchiveDiskIndex();
		if (rebuilt.days.length || await IOUtils.exists(getArchiveDir())) {
			try { await writeJsonAtomic(idxPath, rebuilt); } catch (_) {}
		}
		return rebuilt;
	}

	async function updateArchiveIndexEntries(dayUpdates, removedDates = []) {
		let idx = await getArchiveIndex({ rebuild: false });
		let map = new Map((idx.days || []).map(d => [d.date, d]));
		for (let dt of removedDates) map.delete(dt);
		for (let entry of dayUpdates) {
			if (entry.count > 0) map.set(entry.date, entry);
			else map.delete(entry.date);
		}
		let days = [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
		let next = {
			version: SCHEMA_VERSION,
			updatedAt: new Date().toISOString(),
			totalNodes: days.reduce((acc, d) => acc + d.count, 0),
			days,
		};
		await writeJsonAtomic(getArchiveIndexPath(), next);
		return next;
	}

	async function getArchiveDay(dateStr) {
		await ensureLoaded();
		if (!isValidDateStr(dateStr)) return { version: SCHEMA_VERSION, date: String(dateStr || ''), count: 0, nodes: [] };
		let fp = getArchiveDayPath(dateStr);
		let parsed = await readJsonSafe(fp);
		let nodes = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
		let [year, month] = dateStr.split('-');
		return {
			version: SCHEMA_VERSION,
			date: dateStr,
			year,
			month,
			filePath: fp,
			relPath: `${year}/${month}/${dateStr}.json`,
			updatedAt: parsed?.updatedAt || null,
			count: nodes.length,
			nodes,
		};
	}

	async function archiveNodesInternal(store, targetIdSet, { reason = 'manual-node', nowMs = Date.now(), dryRun = false, emit = true } = {}) {
		if (!store?.nodes?.length || !targetIdSet?.size) {
			return { ok: true, count: 0, archivedIds: [], dates: [], files: [], byDate: {} };
		}
		let nodeById = new Map(store.nodes.map(n => [n.id, n]));
		let targets = store.nodes.filter(n => targetIdSet.has(n.id));
		if (!targets.length) {
			return { ok: true, count: 0, archivedIds: [], dates: [], files: [], byDate: {} };
		}

		let nowIso = new Date(nowMs).toISOString();
		let byDateMap = new Map();
		for (let n of targets) {
			let archiveDate = resolveNodeArchiveDate(n, nodeById, nowMs);
			let ancestors = buildAncestorsChain(n, nodeById);
			let rec = {
				...JSON.parse(JSON.stringify(n)),
				archiveDate,
				archivedAt: nowIso,
				archiveReason: reason,
				parentTitle: ancestors.length ? ancestors[ancestors.length - 1].title : '',
				rootTitle: ancestors.length ? ancestors[0].title : (n.title || ''),
				ancestors,
			};
			if (!byDateMap.has(archiveDate)) byDateMap.set(archiveDate, []);
			byDateMap.get(archiveDate).push(rec);
		}

		let dates = [...byDateMap.keys()].sort((a, b) => b.localeCompare(a));
		let byDateSummary = {};
		for (let dt of dates) {
			byDateSummary[dt] = byDateMap.get(dt).map(r => ({ id: r.id, title: r.title, status: r.status, kind: r.kind || 'plan' }));
		}
		if (dryRun) {
			return {
				ok: true,
				dryRun: true,
				count: targets.length,
				archivedIds: targets.map(t => t.id),
				dates,
				files: dates.map(dt => `${dt.slice(0, 4)}/${dt.slice(5, 7)}/${dt}.json`),
				byDate: byDateSummary,
			};
		}

		if (reason !== 'auto-expired') recordUndoSnapshot();

		let dayUpdates = [];
		let files = [];
		for (let dt of dates) {
			let fp = getArchiveDayPath(dt);
			let [year, month] = dt.split('-');
			let existing = await readJsonSafe(fp);
			let mergedMap = new Map();
			for (let old of (Array.isArray(existing?.nodes) ? existing.nodes : [])) {
				if (old?.id) mergedMap.set(old.id, old);
			}
			for (let rec of byDateMap.get(dt)) {
				mergedMap.set(rec.id, rec);
			}
			let mergedNodes = [...mergedMap.values()].sort((a, b) => {
				let ta = a.schedule?.startTime || '99:99';
				let tb = b.schedule?.startTime || '99:99';
				if (ta !== tb) return ta.localeCompare(tb);
				return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
			});
			let dayPayload = {
				version: SCHEMA_VERSION,
				date: dt,
				year,
				month,
				updatedAt: nowIso,
				count: mergedNodes.length,
				nodes: mergedNodes,
			};
			await writeJsonAtomic(fp, dayPayload);
			let relPath = `${year}/${month}/${dt}.json`;
			files.push(relPath);
			dayUpdates.push({
				date: dt,
				year,
				month,
				count: mergedNodes.length,
				doneCount: mergedNodes.filter(n => n.status === 'done').length,
				overdueCount: mergedNodes.filter(n => n.status !== 'done').length,
				updatedAt: nowIso,
				relPath,
			});
		}

		await updateArchiveIndexEntries(dayUpdates);

		// Promote any surviving children whose parent was archived to nearest surviving ancestor
		for (let n of store.nodes) {
			if (targetIdSet.has(n.id)) continue;
			if (n.parentId && targetIdSet.has(n.parentId)) {
				let cur = nodeById.get(n.parentId);
				let seen = new Set([n.id]);
				while (cur && targetIdSet.has(cur.id) && !seen.has(cur.id)) {
					seen.add(cur.id);
					cur = cur.parentId ? nodeById.get(cur.parentId) : null;
				}
				n.parentId = cur && !targetIdSet.has(cur.id) ? cur.id : null;
			}
		}

		store.nodes = store.nodes.filter(n => !targetIdSet.has(n.id));
		// Archived prerequisites are satisfied / no longer blocking active canvas nodes
		for (let n of store.nodes) {
			if (Array.isArray(n.dependsOn) && n.dependsOn.some(d => targetIdSet.has(d))) {
				n.dependsOn = n.dependsOn.filter(d => !targetIdSet.has(d));
			}
		}
		await persistNow(false);
		if (emit) emitUpdated('archive');
		return {
			ok: true,
			count: targets.length,
			archivedIds: targets.map(t => t.id),
			dates,
			files,
			byDate: byDateSummary,
		};
	}

	async function archiveExpiredInternal(store, { days = null, reason = 'manual-expired', dryRun = false, emit = true, nowMs = Date.now() } = {}) {
		let d = days ?? (store?.settings?.autoArchiveDays || DEFAULT_AUTO_ARCHIVE_DAYS);
		let ids = collectExpiredArchiveIDs(store, d, nowMs);
		return archiveNodesInternal(store, ids, { reason, nowMs, dryRun, emit });
	}

	async function archiveExpired({ days = null, reason = 'manual-expired', dryRun = false, origin = 'ui', actor = 'ui' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let res = await archiveExpiredInternal(store, { days, reason, dryRun, emit: true });
			if (!dryRun && res?.count > 0 && origin !== 'ui') {
				void appendOpLog({ actor, origin, op: 'archive.expired', count: res.count, files: res.files });
			}
			return res;
		});
	}

	async function archiveCompleted({ dryRun = false, origin = 'ui', actor = 'ui' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let ids = new Set(store.nodes.filter(n => n.status === 'done').map(n => n.id));
			let res = await archiveNodesInternal(store, ids, { reason: 'manual-done', dryRun, emit: true });
			if (!dryRun && res?.count > 0 && origin !== 'ui') {
				void appendOpLog({ actor, origin, op: 'archive.done', count: res.count, files: res.files });
			}
			return res;
		});
	}

	async function archiveNode(id, { includeSubtree = true, dryRun = false, origin = 'ui', actor = 'ui' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let target = store.nodes.find(n => n.id === id);
			if (!target) return { ok: true, count: 0, archivedIds: [], dates: [], files: [], byDate: {} };
			let ids = new Set([target.id]);
			if (includeSubtree) {
				for (let cid of getDescendantIDs(target.id)) ids.add(cid);
			}
			let res = await archiveNodesInternal(store, ids, { reason: 'manual-node', dryRun, emit: true });
			if (!dryRun && res?.count > 0 && origin !== 'ui') {
				void appendOpLog({ actor, origin, op: 'archive.node', nodeId: id, count: res.count, files: res.files });
			}
			return res;
		});
	}

	async function restoreArchived(dateStr, nodeId = null, measuredSizes = null, { origin = 'ui', actor = 'ui' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			if (!isValidDateStr(dateStr)) throw new Error(`Invalid archive date: "${dateStr}"`);
			let fp = getArchiveDayPath(dateStr);
			let parsed = await readJsonSafe(fp);
			let list = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
			if (!list.length) return { ok: true, restored: [], count: 0 };

			let toRestore = nodeId ? list.filter(n => n.id === nodeId) : [...list];
			if (!toRestore.length) return { ok: true, restored: [], count: 0 };
			let restoreSet = new Set(toRestore.map(n => n.id));
			let remaining = list.filter(n => !restoreSet.has(n.id));

			if (origin === 'ui') recordUndoSnapshot();
			let existingIds = new Set(store.nodes.map(n => n.id));
			let restored = [];
			// Restore parents before children when restoring a whole day
			let sortedRestore = [...toRestore].sort((a, b) => (a.ancestors?.length || 0) - (b.ancestors?.length || 0));
			for (let raw of sortedRestore) {
				if (existingIds.has(raw.id)) continue;
				let clean = normalizeNode(raw, store.nodes.length);
				if (!clean) continue;
				let validParent = clean.parentId && existingIds.has(clean.parentId) ? clean.parentId : null;
				clean.parentId = validParent;
				let pos = computeNextPosition(validParent, measuredSizes);
				clean.x = pos.x;
				clean.y = pos.y;
				clean.updatedAt = new Date().toISOString();
				clean.rev = (Number(clean.rev) || 1) + 1;
				clean.updatedBy = String(actor || (origin === 'ui' ? 'ui' : 'cli'));
				store.nodes.push(clean);
				existingIds.add(clean.id);
				restored.push(clean);
			}
			store.rev = (Number(store.rev) || 1) + 1;

			let nowIso = new Date().toISOString();
			let [year, month] = dateStr.split('-');
			if (remaining.length) {
				await writeJsonAtomic(fp, {
					version: SCHEMA_VERSION,
					date: dateStr,
					year,
					month,
					updatedAt: nowIso,
					count: remaining.length,
					nodes: remaining,
				});
				await updateArchiveIndexEntries([{
					date: dateStr,
					year,
					month,
					count: remaining.length,
					doneCount: remaining.filter(n => n.status === 'done').length,
					overdueCount: remaining.filter(n => n.status !== 'done').length,
					updatedAt: nowIso,
					relPath: `${year}/${month}/${dateStr}.json`,
				}]);
			}
			else {
				try { await IOUtils.remove(fp, { ignoreAbsent: true }); } catch (_) {}
				await updateArchiveIndexEntries([], [dateStr]);
			}

			await persistNow(false);
			emitUpdated('restore');
			if (origin !== 'ui' && restored.length > 0) {
				void appendOpLog({ actor, origin, op: 'archive.restore', date: dateStr, count: restored.length });
			}
			return { ok: true, restored, count: restored.length, date: dateStr };
		});
	}

	async function updateSettings(patch = {}, { origin = 'ui', actor = 'ui' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let next = normalizeSettings({ ...(store.settings || {}), ...patch });
			store.settings = next;
			store.rev = (Number(store.rev) || 1) + 1;
			await persistNow(false);
			let autoResult = null;
			if (next.autoArchiveEnabled) {
				autoResult = await archiveExpiredInternal(store, {
					days: next.autoArchiveDays,
					reason: 'auto-expired',
					emit: false,
				});
			}
			emitUpdated('settings');
			if (origin !== 'ui') {
				void appendOpLog({ actor, origin, op: 'settings', settings: next });
			}
			return { settings: next, autoResult };
		});
	}

	function consumeLastAutoArchive() {
		let res = _lastAutoArchive;
		_lastAutoArchive = null;
		return res;
	}

	async function revealArchiveDir() {
		let dir = getArchiveDir();
		await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
		try {
			let f = Zotero.File.pathToFile(dir);
			if (f?.exists()) {
				f.reveal();
				return true;
			}
		}
		catch (e) {
			Zotero.logError(e);
		}
		return false;
	}

	// ---- Zotero Document Search & Jump ----

	async function searchDocuments(query = '', limit = 18) {
		let q = String(query || '').trim().toLowerCase();
		let results = [];
		if (window.ZoteroMindGraph?.searchMentionCandidates) {
			try {
				results = await ZoteroMindGraph.searchMentionCandidates(query, '', limit);
			}
			catch (_) {}
		}
		if (!results.length) {
			// Standalone fallback
			try {
				let items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, true, false, false);
				for (let it of items) {
					if (!it || it.deleted || it.isAnnotation?.()) continue;
					if (it.isAttachment?.() && it.parentItemID) continue;
					if (it.isNote?.() && it.parentItemID) continue;
					let title = it.isNote?.() ? (it.getNoteTitle?.() || '(未命名笔记)') : (it.getField?.('title') || '(未命名文档)');
					let format = it.isNote?.() ? 'NOTE' : 'DOC';
					let rec = { key: it.key, title, format, path: '' };
					if (!q || title.toLowerCase().includes(q) || it.key.toLowerCase().includes(q)) {
						results.push(rec);
					}
				}
				results = results.slice(0, limit);
			}
			catch (e) {
				Zotero.logError(e);
				return [];
			}
		}

		// When query is empty, bubble currently-open Reader documents to the very top for 1-click linking
		if (!q && window.Zotero_Tabs?._tabs?.length) {
			let openKeys = [];
			let openSeen = new Set();
			for (let tab of window.Zotero_Tabs._tabs) {
				if (tab?.type !== 'reader' || !tab.data?.itemID) continue;
				try {
					let att = Zotero.Items.get(tab.data.itemID);
					if (!att || att.deleted) continue;
					let owner = (att.parentItem && !att.parentItem.deleted) ? att.parentItem : att;
					if (openSeen.has(owner.key)) continue;
					openSeen.add(owner.key);
					let fmt = att.isPDFAttachment?.() ? 'PDF' : (att.isEPUBAttachment?.() ? 'EPUB' : 'DOC');
					openKeys.push({
						key: owner.key,
						title: owner.getField?.('title') || att.getField?.('title') || owner.key,
						format: fmt,
						path: '正在阅读',
					});
				}
				catch (_) {}
			}
			if (openKeys.length) {
				let rest = results.filter(r => !openSeen.has(r.key));
				return [...openKeys, ...rest].slice(0, limit);
			}
		}
		return results;
	}

	// ---- Ebbinghaus Spaced Repetition (SRS · 「待复习」) Engine ----

	function addDaysToLocalDate(dateStr, offsetDays) {
		let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
		let base = m
			? new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10))
			: new Date();
		base.setDate(base.getDate() + Math.round(Number(offsetDays) || 0));
		return formatLocalDate(base);
	}

	function compactSrsDocTitle(rawTitle, maxLen = 34) {
		let t = String(rawTitle || '').trim().replace(/^\d{4}-\d{2}-\d{2}\s+/, '');
		if (!t) t = String(rawTitle || '未命名文档').trim();
		return t.length > maxLen ? `${t.slice(0, maxLen)}…` : t;
	}

	function findSrsRootNode(store) {
		if (!store || !Array.isArray(store.nodes)) return null;
		return store.nodes.find(n => n.srs?.role === 'root')
			|| store.nodes.find(n => !n.parentId && String(n.title || '').trim() === SRS_ROOT_TITLE)
			|| null;
	}

	function getSrsSettings(store) {
		let root = findSrsRootNode(store);
		let cap = Math.round(Number(root?.srs?.dailyCap));
		return {
			dailyCap: Number.isFinite(cap) && cap >= 1 && cap <= 50 ? cap : DEFAULT_SRS_DAILY_CAP,
			intervals: normalizeSrsIntervals(root?.srs?.intervals),
		};
	}

	function countActiveSrsOnDate(store, dateStr, excludeNodeId = null) {
		let count = 0;
		for (let n of (store?.nodes || [])) {
			if (!n || n.id === excludeNodeId) continue;
			if (n.status === 'done' || n.status === 'paused') continue;
			if (normalizeHumanGate(n.humanGate) !== 'spaced') continue;
			if ((n.schedule?.date || '') === dateStr) count++;
		}
		return count;
	}

	function findNextAvailableSrsDate(store, baseDateStr, offsetDays, dailyCap = DEFAULT_SRS_DAILY_CAP, excludeNodeId = null) {
		let cap = Math.max(1, Math.round(Number(dailyCap) || DEFAULT_SRS_DAILY_CAP));
		let idealDate = addDaysToLocalDate(baseDateStr, offsetDays);
		for (let shift = 0; shift <= 90; shift++) {
			let cand = addDaysToLocalDate(idealDate, shift);
			let cnt = countActiveSrsOnDate(store, cand, excludeNodeId);
			if (cnt < cap) {
				return { date: cand, idealDate, shiftedDays: shift, countOnDate: cnt };
			}
		}
		return { date: idealDate, idealDate, shiftedDays: 0, countOnDate: countActiveSrsOnDate(store, idealDate, excludeNodeId) };
	}

	function ensureSrsRootInStore(store, { dailyCap = null, intervals = null, actor = 'ui' } = {}) {
		let root = findSrsRootNode(store);
		if (root) {
			if (!root.srs || root.srs.role !== 'root') {
				root.srs = normalizeSrsMeta({
					role: 'root',
					dailyCap: dailyCap || DEFAULT_SRS_DAILY_CAP,
					intervals: intervals || DEFAULT_SRS_INTERVALS,
				});
			}
			return root;
		}
		let cap = Number.isFinite(Number(dailyCap)) && Number(dailyCap) >= 1
			? Math.min(50, Math.round(Number(dailyCap)))
			: DEFAULT_SRS_DAILY_CAP;
		let ivs = normalizeSrsIntervals(intervals);
		return createNodeUnlocked(store, {
			title: SRS_ROOT_TITLE,
			kind: 'plan',
			parentId: null,
			status: 'in_progress',
			collapsed: true,
			note: '艾宾浩斯间隔复习总池（默认曲线 1→3→7→15→30 天，每日软上限 3 篇，按需懒裂变 R1→R5）。平时保持折叠，到期当天自动浮现于左侧「等待处理 → 复习」。',
			deliverable: `默认曲线 ${ivs.join('→')} 天 · 每日上限 ${cap} 篇`,
			srs: { role: 'root', dailyCap: cap, intervals: ivs },
			origin: 'system',
			actor,
			skipUndo: true,
			skipPersist: true,
			silent: true,
		});
	}

	function nodeMatchesSrsDoc(node, docKey, seriesId = '') {
		if (!node) return false;
		if (docKey) {
			if (node.srs?.docKey === docKey) return true;
			if (Array.isArray(node.docs) && node.docs.some(d => d?.key === docKey)) return true;
		}
		if (seriesId && node.srs?.seriesId && node.srs.seriesId === seriesId) return true;
		return false;
	}

	function findSrsDocNode(store, docKey, seriesId = '') {
		if (!store || !Array.isArray(store.nodes)) return null;
		let root = findSrsRootNode(store);
		let rootId = root?.id || '';
		let candidates = store.nodes.filter(n =>
			(n.srs?.role === 'doc' || (rootId && n.parentId === rootId))
			&& nodeMatchesSrsDoc(n, docKey, seriesId)
		);
		if (!candidates.length) return null;
		return candidates.find(n => n.status !== 'done' && !n.srs?.graduated) || candidates[0];
	}

	function findActiveSrsRoundNode(store, { nodeId = '', docKey = '', seriesId = '' } = {}) {
		if (!store || !Array.isArray(store.nodes)) return null;
		if (nodeId) {
			let direct = store.nodes.find(n => n.id === nodeId);
			if (direct && normalizeHumanGate(direct.humanGate) === 'spaced' && direct.status !== 'done' && direct.status !== 'paused') {
				return direct;
			}
		}
		let docNode = (docKey || seriesId) ? findSrsDocNode(store, docKey, seriesId) : null;
		if (docNode) {
			let childRound = store.nodes.find(n =>
				n.parentId === docNode.id
				&& normalizeHumanGate(n.humanGate) === 'spaced'
				&& n.status !== 'done'
				&& n.status !== 'paused'
			);
			if (childRound) return childRound;
		}
		return store.nodes.find(n =>
			normalizeHumanGate(n.humanGate) === 'spaced'
			&& n.status !== 'done'
			&& n.status !== 'paused'
			&& nodeMatchesSrsDoc(n, docKey, seriesId)
		) || null;
	}

	function getSrsStatus({ docKey = '', seriesId = '', nowMs = Date.now() } = {}) {
		let store = _store;
		let settings = getSrsSettings(store);
		if (!store || (!docKey && !seriesId)) {
			return {
				enrolled: false,
				active: false,
				graduated: false,
				dueNow: false,
				overdue: false,
				docKey: docKey || '',
				docNode: null,
				activeRoundNode: null,
				round: 0,
				totalRounds: settings.intervals.length,
				intervalDays: 0,
				isConsolidation: false,
				nextDate: '',
				intervals: settings.intervals,
				dailyCap: settings.dailyCap,
				lapses: 0,
				history: [],
			};
		}
		let todayStr = formatLocalDate(new Date(nowMs));
		let docNode = findSrsDocNode(store, docKey, seriesId);
		let activeRoundNode = findActiveSrsRoundNode(store, { docKey, seriesId });
		let enrolled = Boolean(docNode || activeRoundNode);
		let active = Boolean(activeRoundNode);
		let graduated = Boolean(docNode && !activeRoundNode && (docNode.srs?.graduated || docNode.status === 'done'));
		let nextDate = activeRoundNode?.schedule?.date || '';
		let dueNow = Boolean(activeRoundNode && (!nextDate || nextDate <= todayStr));
		let overdue = Boolean(activeRoundNode && nextDate && nextDate < todayStr);
		let intervals = normalizeSrsIntervals(activeRoundNode?.srs?.intervals || docNode?.srs?.intervals || settings.intervals);
		let round = activeRoundNode?.srs?.round || docNode?.srs?.currentRound || 0;
		let totalRounds = activeRoundNode?.srs?.totalRounds || docNode?.srs?.totalRounds || intervals.length;
		let intervalDays = activeRoundNode?.srs?.intervalDays || intervals[Math.max(0, Math.min(round - 1, intervals.length - 1))] || 1;
		return {
			enrolled,
			active,
			graduated,
			dueNow,
			overdue,
			docKey: activeRoundNode?.srs?.docKey || docNode?.srs?.docKey || docKey || '',
			seriesId: activeRoundNode?.srs?.seriesId || docNode?.srs?.seriesId || seriesId || '',
			docNode,
			activeRoundNode,
			round,
			totalRounds,
			intervalDays,
			isConsolidation: Boolean(activeRoundNode?.srs?.isConsolidation),
			nextDate,
			intervals,
			dailyCap: settings.dailyCap,
			lapses: docNode?.srs?.lapses || 0,
			history: docNode?.srs?.history || [],
		};
	}

	function getSrsOverview({ nowMs = Date.now() } = {}) {
		let store = _store;
		let settings = getSrsSettings(store);
		let root = findSrsRootNode(store);
		if (!store || !root) {
			return {
				ok: true,
				rootId: '',
				dailyCap: settings.dailyCap,
				intervals: settings.intervals,
				totalEnrolled: 0,
				activeCount: 0,
				graduatedCount: 0,
				dueTodayCount: 0,
				upcomingCount: 0,
				dueNow: [],
				upcoming: [],
				graduated: [],
			};
		}
		let docNodes = store.nodes.filter(n => n.parentId === root.id || n.srs?.role === 'doc');
		let dueNow = [];
		let upcoming = [];
		let graduated = [];
		for (let dn of docNodes) {
			let dk = dn.srs?.docKey || dn.docs?.[0]?.key || '';
			let st = getSrsStatus({ docKey: dk, seriesId: dn.srs?.seriesId || '', nowMs });
			let entry = {
				docNodeId: dn.id,
				roundNodeId: st.activeRoundNode?.id || '',
				docKey: dk,
				title: dn.docs?.[0]?.title || dn.title,
				round: st.round,
				totalRounds: st.totalRounds,
				intervalDays: st.intervalDays,
				isConsolidation: st.isConsolidation,
				nextDate: st.nextDate,
				dueNow: st.dueNow,
				overdue: st.overdue,
				graduated: st.graduated,
				lapses: st.lapses,
				historyCount: (st.history || []).length,
			};
			if (st.graduated) {
				graduated.push(entry);
			}
			else if (st.active && st.dueNow) {
				dueNow.push(entry);
			}
			else if (st.active) {
				upcoming.push(entry);
			}
		}
		dueNow.sort((a, b) => String(a.nextDate || '').localeCompare(String(b.nextDate || '')));
		upcoming.sort((a, b) => String(a.nextDate || '9999-99-99').localeCompare(String(b.nextDate || '9999-99-99')));
		return {
			ok: true,
			rootId: root.id,
			dailyCap: settings.dailyCap,
			intervals: settings.intervals,
			totalEnrolled: docNodes.length,
			activeCount: dueNow.length + upcoming.length,
			graduatedCount: graduated.length,
			dueTodayCount: dueNow.length,
			upcomingCount: upcoming.length,
			dueNow,
			upcoming,
			graduated,
		};
	}

	async function enrollSrsDocument({
		docKey = '',
		title = '',
		format = 'PDF',
		seriesId = '',
		intervals = null,
		dailyCap = null,
		startOffsetDays = null,
		actor = 'ui',
	} = {}) {
		let cleanKey = String(docKey || '').trim();
		if (!cleanKey) throw new Error('docKey is required to enroll in Ebbinghaus SRS.');
		return withWriteLock(async () => {
			let store = _store || await ensureLoaded();
			let root = ensureSrsRootInStore(store, { dailyCap, intervals, actor });
			let settings = getSrsSettings(store);
			let effIntervals = intervals ? normalizeSrsIntervals(intervals) : settings.intervals;
			let effCap = Number.isFinite(Number(dailyCap)) && Number(dailyCap) >= 1
				? Math.min(50, Math.round(Number(dailyCap)))
				: settings.dailyCap;
			let todayStr = formatLocalDate(new Date());

			let docTitle = String(title || '').trim();
			let docFormat = String(format || 'PDF').trim() || 'PDF';
			if (!docTitle && typeof Zotero !== 'undefined' && Zotero.Items) {
				try {
					let zItem = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, cleanKey);
					if (zItem) {
						docTitle = String(zItem.parentItem?.getField?.('title') || zItem.getField?.('title') || zItem.attachmentFilename || cleanKey).trim();
						if (zItem.attachmentContentType === 'application/epub+zip') docFormat = 'EPUB';
					}
				}
				catch (_) {}
			}
			if (!docTitle) docTitle = cleanKey;

			let existingActive = findActiveSrsRoundNode(store, { docKey: cleanKey, seriesId });
			let existingDoc = findSrsDocNode(store, cleanKey, seriesId);
			if (existingActive && existingDoc) {
				return {
					ok: true,
					alreadyEnrolled: true,
					docNode: existingDoc,
					roundNode: existingActive,
					nextDate: existingActive.schedule?.date || '',
					round: existingActive.srs?.round || 1,
					totalRounds: existingActive.srs?.totalRounds || effIntervals.length,
					intervalDays: existingActive.srs?.intervalDays || effIntervals[0],
					dailyCap: effCap,
					intervals: effIntervals,
				};
			}

			let firstOffset = Number.isFinite(Number(startOffsetDays)) && Number(startOffsetDays) >= 0
				? Math.round(Number(startOffsetDays))
				: effIntervals[0];
			let slot = findNextAvailableSrsDate(store, todayStr, firstOffset, effCap);
			let docRef = [{ key: cleanKey, title: docTitle, format: docFormat, path: '' }];
			let nowIso = new Date().toISOString();

			let docNode = existingDoc;
			if (!docNode) {
				docNode = createNodeUnlocked(store, {
					title: docTitle,
					kind: 'plan',
					parentId: root.id,
					status: 'in_progress',
					collapsed: false,
					preserveParentCollapsed: true,
					docs: docRef,
					deliverable: `R1/${effIntervals.length} (+${effIntervals[0]}天) · 排期 ${slot.date}`,
					criteria: `完成全部 ${effIntervals.length} 轮间隔复习（${effIntervals.join('→')} 天）后毕业`,
					srs: {
						role: 'doc',
						docKey: cleanKey,
						seriesId: String(seriesId || ''),
						intervals: effIntervals,
						totalRounds: effIntervals.length,
						currentRound: 1,
						graduated: false,
						lapses: 0,
						history: [],
					},
					origin: 'system',
					actor,
					skipUndo: true,
					skipPersist: true,
					silent: true,
				});
			}
			else {
				docNode.status = 'in_progress';
				docNode.completedAt = null;
				docNode.docs = docRef;
				docNode.deliverable = `R1/${effIntervals.length} (+${effIntervals[0]}天) · 排期 ${slot.date}`;
				docNode.srs = normalizeSrsMeta({
					...(docNode.srs || {}),
					role: 'doc',
					docKey: cleanKey,
					seriesId: String(seriesId || docNode.srs?.seriesId || ''),
					intervals: effIntervals,
					totalRounds: effIntervals.length,
					currentRound: 1,
					graduated: false,
				});
				docNode.rev = (Number(docNode.rev) || 1) + 1;
				docNode.updatedAt = nowIso;
				docNode.updatedBy = actor;
			}

			let shortTitle = compactSrsDocTitle(docTitle);
			let roundNode = createNodeUnlocked(store, {
				title: `R1 (+${effIntervals[0]}天) · ${shortTitle}`,
				kind: 'plan',
				parentId: docNode.id,
				status: 'todo',
				humanGate: 'spaced',
				preserveParentCollapsed: true,
				schedule: { date: slot.date },
				docs: docRef,
				deliverable: `完成第 1/${effIntervals.length} 轮艾宾浩斯复习（+${effIntervals[0]} 天）`,
				criteria: '5–10 分钟速览核心高亮与关键图表，验证能否脱稿复述核心结论与关键取舍',
				srs: {
					role: 'round',
					docKey: cleanKey,
					seriesId: String(seriesId || ''),
					round: 1,
					totalRounds: effIntervals.length,
					intervals: effIntervals,
					intervalDays: effIntervals[0],
					isConsolidation: false,
				},
				origin: 'system',
				actor,
				skipUndo: true,
				skipPersist: true,
				silent: true,
			});

			store.rev = (Number(store.rev) || 1) + 1;
			store.updatedAt = nowIso;
			await persistNow({ op: { type: 'srs.enroll', actor, docKey: cleanKey, docNodeId: docNode.id, roundNodeId: roundNode.id, nextDate: slot.date } });
			emitUpdated('srs-enroll');
			return {
				ok: true,
				alreadyEnrolled: false,
				docNode,
				roundNode,
				nextDate: slot.date,
				shiftedDays: slot.shiftedDays,
				round: 1,
				totalRounds: effIntervals.length,
				intervalDays: effIntervals[0],
				dailyCap: effCap,
				intervals: effIntervals,
			};
		});
	}

	async function completeSrsRound({
		nodeId = '',
		docKey = '',
		seriesId = '',
		outcome = 'remember',
		note = '',
		actor = 'ui',
	} = {}) {
		let cleanOutcome = String(outcome || 'remember').trim().toLowerCase();
		if (cleanOutcome === 'good' || cleanOutcome === 'pass' || cleanOutcome === 'ok' || cleanOutcome === '记住了') cleanOutcome = 'remember';
		if (cleanOutcome === 'hard' || cleanOutcome === 'again' || cleanOutcome === 'forgot' || cleanOutcome === '模糊') cleanOutcome = 'fuzzy';
		if (cleanOutcome === 'done' || cleanOutcome === 'end' || cleanOutcome === 'stop' || cleanOutcome === '结束复习') cleanOutcome = 'graduate';
		if (!['remember', 'fuzzy', 'graduate'].includes(cleanOutcome)) {
			throw new Error(`Invalid SRS outcome: "${outcome}" (expected remember, fuzzy, or graduate).`);
		}

		return withWriteLock(async () => {
			let store = _store || await ensureLoaded();
			let roundNode = findActiveSrsRoundNode(store, { nodeId, docKey, seriesId });
			if (!roundNode) {
				throw new Error(`No active spaced-review round found for ${nodeId || docKey || seriesId}.`);
			}
			let settings = getSrsSettings(store);
			let effDocKey = roundNode.srs?.docKey || roundNode.docs?.[0]?.key || docKey || '';
			let effSeriesId = roundNode.srs?.seriesId || seriesId || '';
			let docNode = (roundNode.parentId ? store.nodes.find(n => n.id === roundNode.parentId) : null)
				|| findSrsDocNode(store, effDocKey, effSeriesId);
			let intervals = normalizeSrsIntervals(roundNode.srs?.intervals || docNode?.srs?.intervals || settings.intervals);
			let totalRounds = roundNode.srs?.totalRounds || docNode?.srs?.totalRounds || intervals.length;
			let curRound = Math.max(1, roundNode.srs?.round || 1);
			let nowIso = new Date().toISOString();
			let todayStr = formatLocalDate(new Date());
			let tsLabel = nowIso.slice(0, 16).replace('T', ' ');

			let outcomeLabel = cleanOutcome === 'remember'
				? '✓ 记住了'
				: (cleanOutcome === 'fuzzy' ? '↻ 模糊（+1天巩固）' : '🎓 提前毕业 / 结束复习');

			roundNode.status = 'done';
			roundNode.completedAt = nowIso;
			roundNode.updatedAt = nowIso;
			roundNode.updatedBy = actor;
			roundNode.rev = (Number(roundNode.rev) || 1) + 1;
			roundNode.srs = normalizeSrsMeta({
				...(roundNode.srs || { role: 'round', docKey: effDocKey, seriesId: effSeriesId, round: curRound, totalRounds, intervals }),
				outcome: cleanOutcome,
			});
			let noteLine = `[${tsLabel}] ${outcomeLabel}${note ? ` — ${String(note).trim()}` : ''}`;
			roundNode.note = roundNode.note ? `${roundNode.note}\n${noteLine}` : noteLine;

			let nextNode = null;
			let graduated = false;
			let nextDate = '';
			let shiftedDays = 0;
			let nextRound = curRound;
			let nextInterval = intervals[0] || 1;
			let docTitle = docNode?.docs?.[0]?.title || roundNode.docs?.[0]?.title || docNode?.title || effDocKey;
			let shortTitle = compactSrsDocTitle(docTitle);
			let docRefs = roundNode.docs?.length ? roundNode.docs : (docNode?.docs || (effDocKey ? [{ key: effDocKey, title: docTitle, format: 'PDF', path: '' }] : []));

			if (cleanOutcome === 'graduate' || (cleanOutcome === 'remember' && curRound >= totalRounds)) {
				graduated = true;
				if (docNode) {
					let hist = [...(docNode.srs?.history || []), { round: curRound, result: cleanOutcome, date: todayStr, nextDate: '', at: nowIso }];
					docNode.status = 'done';
					docNode.completedAt = nowIso;
					docNode.updatedAt = nowIso;
					docNode.updatedBy = actor;
					docNode.rev = (Number(docNode.rev) || 1) + 1;
					docNode.deliverable = cleanOutcome === 'graduate'
						? `第 ${curRound}/${totalRounds} 轮提前毕业（${todayStr}）`
						: `已完成全部 ${totalRounds} 轮艾宾浩斯复习 · 正式毕业（${todayStr}）`;
					docNode.srs = normalizeSrsMeta({
						...(docNode.srs || { role: 'doc', docKey: effDocKey, seriesId: effSeriesId, intervals, totalRounds }),
						currentRound: curRound,
						graduated: true,
						history: hist,
					});
				}
			}
			else {
				let isConsolidation = cleanOutcome === 'fuzzy';
				if (isConsolidation) {
					nextRound = Math.max(1, curRound - 1);
					nextInterval = intervals[0] || 1;
				}
				else {
					nextRound = curRound + 1;
					nextInterval = intervals[Math.min(nextRound - 1, intervals.length - 1)] || 30;
				}
				let slot = findNextAvailableSrsDate(store, todayStr, nextInterval, settings.dailyCap, roundNode.id);
				nextDate = slot.date;
				shiftedDays = slot.shiftedDays;

				let nextTitle = isConsolidation
					? `R${nextRound} 巩固 (+${nextInterval}天) · ${shortTitle}`
					: `R${nextRound} (+${nextInterval}天) · ${shortTitle}`;
				nextNode = createNodeUnlocked(store, {
					title: nextTitle,
					kind: 'plan',
					parentId: docNode ? docNode.id : roundNode.parentId,
					status: 'todo',
					humanGate: 'spaced',
					preserveParentCollapsed: true,
					dependsOn: [roundNode.id],
					schedule: { date: nextDate },
					docs: docRefs,
					deliverable: isConsolidation
						? `巩固第 ${nextRound}/${totalRounds} 轮（+${nextInterval} 天）`
						: `完成第 ${nextRound}/${totalRounds} 轮艾宾浩斯复习（+${nextInterval} 天）`,
					criteria: '5–10 分钟速览核心高亮与关键图表，验证能否脱稿复述核心结论与关键取舍',
					srs: {
						role: 'round',
						docKey: effDocKey,
						seriesId: effSeriesId,
						round: nextRound,
						totalRounds,
						intervals,
						intervalDays: nextInterval,
						isConsolidation,
					},
					origin: 'system',
					actor,
					skipUndo: true,
					skipPersist: true,
					silent: true,
				});

				if (docNode) {
					let hist = [...(docNode.srs?.history || []), { round: curRound, result: cleanOutcome, date: todayStr, nextDate, at: nowIso }];
					docNode.status = 'in_progress';
					docNode.completedAt = null;
					docNode.updatedAt = nowIso;
					docNode.updatedBy = actor;
					docNode.rev = (Number(docNode.rev) || 1) + 1;
					docNode.deliverable = isConsolidation
						? `R${nextRound} 巩固 (+${nextInterval}天) · 排期 ${nextDate}`
						: `R${nextRound}/${totalRounds} (+${nextInterval}天) · 排期 ${nextDate}`;
					docNode.srs = normalizeSrsMeta({
						...(docNode.srs || { role: 'doc', docKey: effDocKey, seriesId: effSeriesId, intervals, totalRounds }),
						currentRound: nextRound,
						graduated: false,
						lapses: (docNode.srs?.lapses || 0) + (isConsolidation ? 1 : 0),
						history: hist,
					});
				}
			}

			store.rev = (Number(store.rev) || 1) + 1;
			store.updatedAt = nowIso;
			await persistNow({
				op: {
					type: 'srs.review',
					actor,
					outcome: cleanOutcome,
					completedNodeId: roundNode.id,
					nextNodeId: nextNode?.id || null,
					graduated,
					nextDate,
				},
			});
			emitUpdated('srs-review');
			return {
				ok: true,
				outcome: cleanOutcome,
				completedNode: roundNode,
				docNode,
				nextNode,
				graduated,
				nextRound,
				totalRounds,
				nextInterval,
				nextDate,
				shiftedDays,
			};
		});
	}

	async function updateSrsConfig({ dailyCap = null, intervals = null, actor = 'ui' } = {}) {
		return withWriteLock(async () => {
			let store = _store || await ensureLoaded();
			let root = ensureSrsRootInStore(store, { actor });
			let cur = getSrsSettings(store);
			let nextCap = Number.isFinite(Number(dailyCap)) && Number(dailyCap) >= 1
				? Math.min(50, Math.round(Number(dailyCap)))
				: cur.dailyCap;
			let nextIntervals = intervals ? normalizeSrsIntervals(intervals) : cur.intervals;
			let nowIso = new Date().toISOString();
			root.srs = normalizeSrsMeta({
				role: 'root',
				dailyCap: nextCap,
				intervals: nextIntervals,
			});
			root.deliverable = `默认曲线 ${nextIntervals.join('→')} 天 · 每日上限 ${nextCap} 篇`;
			root.rev = (Number(root.rev) || 1) + 1;
			root.updatedAt = nowIso;
			root.updatedBy = actor;
			store.rev = (Number(store.rev) || 1) + 1;
			store.updatedAt = nowIso;
			await persistNow({ op: { type: 'srs.config', actor, dailyCap: nextCap, intervals: nextIntervals } });
			emitUpdated('srs-config');
			return { ok: true, rootId: root.id, dailyCap: nextCap, intervals: nextIntervals };
		});
	}

	async function openDocument(key) {
		if (!key) return false;
		if (window.ZoteroMindGraph?.openItemByKey) {
			try {
				return await ZoteroMindGraph.openItemByKey(key);
			}
			catch (_) {}
		}
		try {
			let item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key);
			if (!item || item.deleted) return false;
			if (item.isNote?.()) {
				await Zotero.Notes.open(item.id);
				return true;
			}
			let att = item.isAttachment?.() ? item : (await item.getBestAttachment?.());
			if (att && (att.isPDFAttachment?.() || att.isEPUBAttachment?.() || att.isSnapshotAttachment?.())) {
				await Zotero.Reader.open(att.id);
				return true;
			}
			await ZoteroPane.selectItem(item.id);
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
		// Periodically sweep newly >3-day-expired plans every 30 minutes
		if (_archiveCheckTimer) clearInterval(_archiveCheckTimer);
		_archiveCheckTimer = setInterval(() => {
			if (!_store || _store.settings?.autoArchiveEnabled === false) return;
			void archiveExpired({
				days: _store.settings?.autoArchiveDays || DEFAULT_AUTO_ARCHIVE_DAYS,
				reason: 'auto-expired',
				origin: 'auto',
				actor: 'auto-archive',
			}).then(res => {
				if (res?.count > 0) _lastAutoArchive = res;
			}).catch(e => Zotero.logError(e));
		}, 30 * 60 * 1000);
		window.addEventListener('unload', () => {
			if (_saveTimer) {
				clearTimeout(_saveTimer);
				_saveTimer = null;
			}
			if (_archiveCheckTimer) {
				clearInterval(_archiveCheckTimer);
				_archiveCheckTimer = null;
			}
		});
	}

	if (document.readyState === 'loading') {
		window.addEventListener('DOMContentLoaded', () => init(), { once: true });
	}
	else {
		init();
	}

	return {
		getPlanDir,
		getPlanPath,
		getArchiveDir,
		getArchiveIndexPath,
		getArchiveDayPath,
		ensureLoaded,
		reload,
		persistNow,
		getState: async () => await ensureLoaded(),
		getCachedState: () => _store,
		evaluateNodeTime,
		evaluateNodeExecution,
		getExecutionPlan,
		getReadingQueue,
		checkHumanGateScheduleConflicts,
		findNextAvailableHumanSlot,
		auditHumanGateScheduleConflicts,
		normalizeHumanGate,
		humanGateLabel,
		normalizeSrsIntervals,
		getSrsStatus,
		getSrsOverview,
		enrollSrsDocument,
		completeSrsRound,
		updateSrsConfig,
		normalizeDocCollection,
		resolveNodeDocCollection,
		getChildren,
		getDescendantIDs,
		getSubtreeProgress,
		getSummary,
		createNode,
		updateNode,
		updateNodeSync,
		toggleDone,
		reparentNode,
		moveNodeDelta,
		attachDoc,
		detachDoc,
		deleteNode,
		autoLayout,
		applyBatch,
		withWriteLock,
		getOpLogPath,
		estimateNodeSize,
		normalizeKind,
		countArchiveEligible,
		archiveExpired,
		archiveCompleted,
		archiveNode,
		getArchiveIndex,
		getArchiveDay,
		restoreArchived,
		updateSettings,
		consumeLastAutoArchive,
		revealArchiveDir,
		recordUndoSnapshot,
		undo,
		redo,
		setViewport,
		searchDocuments,
		openDocument,
	};
})();
