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
	const VALID_HUMAN_GATES = new Set(['', 'reading', 'annotate', 'review']);
	const VALID_CARD_STATUSES = new Set(['pending', 'running', 'submitted', 'approved', 'skipped', 'deferred', 'done']);
	const CARD_KINDS = ['pr-launch', 'decision', 'lead-outreach', 'content-soul'];
	const CARD_KIND_META = {
		'pr-launch': {
			kind: 'pr-launch',
			icon: '⚡',
			label: 'PR 发射卡',
			shortLabel: 'PR发射',
			tone: 'amber',
			color: '#B47222',
			defaultGate: 'review',
		},
		decision: {
			kind: 'decision',
			icon: '🧭',
			label: '方案拍板卡',
			shortLabel: '拍板',
			tone: 'clay',
			color: '#D97757',
			defaultGate: 'review',
		},
		'lead-outreach': {
			kind: 'lead-outreach',
			icon: '🎯',
			label: '机会建联卡',
			shortLabel: '建联',
			tone: 'sage',
			color: '#5E8A6A',
			defaultGate: 'review',
		},
		'content-soul': {
			kind: 'content-soul',
			icon: '✍️',
			label: '灵魂创作卡',
			shortLabel: '灵魂',
			tone: 'cobalt',
			color: '#3987E5',
			defaultGate: 'review',
		},
		// Backward-compatible legacy aliases
		'publish-preview': {
			kind: 'publish-preview',
			icon: '🚀',
			label: '多平台终审卡',
			shortLabel: '终审',
			tone: 'cobalt',
			color: '#3987E5',
			defaultGate: 'review',
			legacy: true,
		},
		'daily-brief': {
			kind: 'daily-brief',
			icon: '⚡',
			label: '每日作战卡',
			shortLabel: '作战',
			tone: 'amber',
			color: '#B47222',
			defaultGate: 'review',
			legacy: true,
		},
	};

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
		return '';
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

	function getCardsDir() {
		return PathUtils.join(getPlanDir(), 'cards');
	}

	function normalizeCardKind(raw) {
		let k = String(raw || '').trim().toLowerCase();
		if (k === 'pr-launch' || k === 'pr' || k === 'launch' || k === 'pr发射' || k === 'pr发射卡') return 'pr-launch';
		if (k === 'decision' || k === 'decide' || k === '决策' || k === '决策卡' || k === '拍板' || k === '方案拍板卡') return 'decision';
		if (k === 'content-soul' || k === 'soul' || k === 'content' || k === '创作灵魂' || k === '创作灵魂卡' || k === '灵魂创作卡' || k === '灵魂') return 'content-soul';
		if (k === 'publish-preview' || k === 'publish' || k === 'preview' || k === '发布' || k === '发布确认' || k === '发布确认卡' || k === '多平台终审卡') return 'publish-preview';
		if (k === 'lead-outreach' || k === 'outreach' || k === 'lead' || k === '建联' || k === '机会建联' || k === '机会建联卡' || k === '机会与建联卡') return 'lead-outreach';
		if (k === 'daily-brief' || k === 'daily' || k === 'brief' || k === '作战' || k === '每日作战' || k === '每日作战卡') return 'daily-brief';
		return 'decision';
	}

	function getCardKindMeta(kind) {
		let norm = normalizeCardKind(kind);
		return { ...(CARD_KIND_META[norm] || CARD_KIND_META.decision) };
	}

	function normalizeCardStatus(raw) {
		let s = String(raw || '').trim().toLowerCase();
		return VALID_CARD_STATUSES.has(s) ? s : 'pending';
	}

	function normalizeCardPointer(raw) {
		if (!raw || typeof raw !== 'object' || !raw.id) return null;
		let id = String(raw.id).trim();
		if (!id) return null;
		return {
			id,
			kind: normalizeCardKind(raw.kind),
			title: String(raw.title || '').trim() || '未命名卡片',
			status: normalizeCardStatus(raw.status),
			updatedAt: raw.updatedAt || new Date().toISOString(),
		};
	}

	function makeCardPointer(card) {
		if (!card || !card.id) return null;
		return {
			id: card.id,
			kind: normalizeCardKind(card.kind),
			title: String(card.title || '').trim() || '未命名卡片',
			status: normalizeCardStatus(card.status),
			updatedAt: card.updatedAt || new Date().toISOString(),
		};
	}

	function sanitizeCardId(rawId) {
		let id = String(rawId || '').trim();
		if (!id || !/^[a-zA-Z0-9_-]{3,96}$/.test(id)) {
			throw new Error(`Invalid card id: "${rawId}"`);
		}
		return id;
	}

	function makeCardID() {
		return `card_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
	}

	function getCardPath(id) {
		return PathUtils.join(getCardsDir(), `${sanitizeCardId(id)}.json`);
	}

	function defaultCardActions(kind) {
		let norm = normalizeCardKind(kind);
		if (norm === 'pr-launch') {
			return [
				{ id: 'launch', label: '确认边界并在 Herdr 启动', style: 'primary', status: 'running', completesPlan: false },
				{ id: 'approve', label: '仅确认不启动', style: 'secondary', status: 'approved', completesPlan: false },
				{ id: 'defer', label: '暂缓', style: 'secondary', status: 'deferred', completesPlan: false },
				{ id: 'skip', label: '跳过', style: 'danger', status: 'skipped', completesPlan: true },
				{ id: 'done', label: '✓ 已完成', style: 'done', status: 'done', completesPlan: true },
			];
		}
		if (norm === 'content-soul') {
			return [
				{ id: 'submit', label: '锁定灵魂并派发排版', style: 'primary', status: 'submitted', completesPlan: true },
				{ id: 'defer', label: '延后', style: 'secondary', status: 'deferred', completesPlan: false },
				{ id: 'skip', label: '换选题', style: 'danger', status: 'skipped', completesPlan: true },
			];
		}
		if (norm === 'publish-preview') {
			return [
				{ id: 'approve', label: '确认零改写发布/预填', style: 'primary', status: 'approved', completesPlan: true },
				{ id: 'revise', label: '打回微调', style: 'secondary', status: 'deferred', completesPlan: false },
				{ id: 'skip', label: '取消发布', style: 'danger', status: 'skipped', completesPlan: true },
			];
		}
		if (norm === 'lead-outreach') {
			return [
				{ id: 'contacted', label: '标记已建联', style: 'primary', status: 'approved', completesPlan: true },
				{ id: 'followup', label: '3天后跟进', style: 'secondary', status: 'deferred', completesPlan: false },
				{ id: 'skip', label: '淘汰', style: 'danger', status: 'skipped', completesPlan: true },
			];
		}
		if (norm === 'daily-brief') {
			return [
				{ id: 'approve', label: '今日已对齐', style: 'primary', status: 'approved', completesPlan: true },
				{ id: 'defer', label: '稍后再看', style: 'secondary', status: 'deferred', completesPlan: false },
			];
		}
		return [
			{ id: 'approve', label: '拍板确认', style: 'primary', status: 'approved', completesPlan: true },
			{ id: 'defer', label: '暂缓', style: 'secondary', status: 'deferred', completesPlan: false },
		];
	}

	function defaultCardEditor(kind) {
		let norm = normalizeCardKind(kind);
		if (norm === 'pr-launch') {
			return {
				label: '补充约束 / 边界微调（可选，自动拼入 Herdr Prompt）',
				placeholder: '补充约束 / 边界微调（可选，自动拼入 Herdr Prompt）…',
				initialText: '',
				copyable: false,
				required: false,
			};
		}
		if (norm === 'content-soul') {
			return {
				label: '你的核心观点 / 原生大白话（AI 严禁润色改写）',
				placeholder: '写下你的真实看法、踩坑细节或核心金句…',
				initialText: '',
				copyable: true,
				required: false,
			};
		}
		if (norm === 'lead-outreach') {
			return {
				label: '真人建联话术（点击复制后可直接发送）',
				placeholder: '编辑你的建联开场白或跟进记录…',
				initialText: '',
				copyable: true,
				required: false,
			};
		}
		return null;
	}

	function normalizeCardSections(raw) {
		if (!Array.isArray(raw)) return [];
		let out = [];
		for (let sec of raw) {
			if (!sec || typeof sec !== 'object') continue;
			let type = String(sec.type || '').trim().toLowerCase();
			let title = String(sec.title || '').trim();
			if (type === 'bullets') {
				let items = Array.isArray(sec.items) ? sec.items.map(x => String(x ?? '').trim()).filter(Boolean) : [];
				out.push({ type: 'bullets', title, items });
			}
			else if (type === 'table') {
				let headers = Array.isArray(sec.headers) ? sec.headers.map(x => String(x ?? '')) : [];
				let rows = Array.isArray(sec.rows)
					? sec.rows.filter(Array.isArray).map(r => r.map(cell => String(cell ?? '')))
					: [];
				out.push({ type: 'table', title, headers, rows });
			}
			else if (type === 'checklist') {
				let items = Array.isArray(sec.items)
					? sec.items.map((it, i) => {
						if (typeof it === 'string') {
							return { id: `c${i + 1}`, text: it, checked: false, tag: '', docKey: '' };
						}
						if (!it || typeof it !== 'object') return null;
						return {
							id: String(it.id || `c${i + 1}`).trim(),
							text: String(it.text || '').trim(),
							checked: !!it.checked,
							tag: String(it.tag || '').trim(),
							docKey: String(it.docKey || '').trim(),
						};
					}).filter(Boolean)
					: [];
				out.push({ type: 'checklist', title, items });
			}
			else if (type === 'media') {
				let items = Array.isArray(sec.items)
					? sec.items.map(it => {
						if (typeof it === 'string') return { path: it.trim(), caption: '' };
						if (!it || typeof it !== 'object' || !it.path) return null;
						return {
							path: String(it.path).trim(),
							caption: String(it.caption || '').trim(),
						};
					}).filter(Boolean)
					: [];
				out.push({ type: 'media', title, items });
			}
			else if (type === 'link') {
				let url = String(sec.url || '').trim();
				if (url) {
					out.push({
						type: 'link',
						title,
						url,
						label: String(sec.label || url).trim(),
					});
				}
			}
		}
		return out;
	}

	function normalizeCardOptions(raw) {
		if (!Array.isArray(raw)) return [];
		return raw.map((opt, idx) => {
			if (typeof opt === 'string') {
				return { id: `opt_${idx + 1}`, label: opt.trim(), desc: '', recommended: false };
			}
			if (!opt || typeof opt !== 'object') return null;
			let label = String(opt.label || opt.title || '').trim();
			if (!label) return null;
			return {
				id: String(opt.id || `opt_${idx + 1}`).trim(),
				label,
				desc: String(opt.desc || opt.description || '').trim(),
				recommended: !!opt.recommended,
			};
		}).filter(Boolean);
	}

	function normalizeCardEditor(raw, kind) {
		if (raw === false || raw === null) return null;
		if (raw === undefined) return defaultCardEditor(kind);
		if (typeof raw !== 'object') return defaultCardEditor(kind);
		let def = defaultCardEditor(kind) || {
			label: '补充意见 / 备注',
			placeholder: '输入内容…',
			initialText: '',
			copyable: false,
			required: false,
		};
		return {
			label: raw.label !== undefined ? String(raw.label) : def.label,
			placeholder: raw.placeholder !== undefined ? String(raw.placeholder) : def.placeholder,
			initialText: raw.initialText !== undefined ? String(raw.initialText) : def.initialText,
			copyable: raw.copyable !== undefined ? !!raw.copyable : !!def.copyable,
			required: raw.required !== undefined ? !!raw.required : !!def.required,
		};
	}

	function normalizeCardActions(raw, kind) {
		if (!Array.isArray(raw) || !raw.length) return defaultCardActions(kind);
		let out = [];
		for (let a of raw) {
			if (!a || typeof a !== 'object' || !a.id) continue;
			let style = ['primary', 'secondary', 'danger', 'done'].includes(a.style) ? a.style : 'secondary';
			out.push({
				id: String(a.id).trim(),
				label: String(a.label || a.id).trim(),
				style,
				status: normalizeCardStatus(a.status),
				completesPlan: !!a.completesPlan,
			});
		}
		return out.length ? out : defaultCardActions(kind);
	}

	function normalizeCardResponse(raw) {
		let r = raw && typeof raw === 'object' ? raw : {};
		return {
			actionId: String(r.actionId || '').trim(),
			selectedOptions: Array.isArray(r.selectedOptions)
				? [...new Set(r.selectedOptions.map(x => String(x || '').trim()).filter(Boolean))]
				: [],
			text: String(r.text ?? ''),
			checkedIds: Array.isArray(r.checkedIds)
				? [...new Set(r.checkedIds.map(x => String(x || '').trim()).filter(Boolean))]
				: [],
			respondedAt: String(r.respondedAt || ''),
			actor: String(r.actor || ''),
		};
	}

	function normalizeCardPr(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let code = String(raw.code || '').trim();
		let title = String(raw.title || '').trim();
		let baseBranch = String(raw.baseBranch || '').trim();
		let baseCommit = String(raw.baseCommit || '').trim();
		let targetBranch = String(raw.targetBranch || '').trim();
		let prUrl = String(raw.prUrl || '').trim();
		if (!code && !title && !baseBranch && !baseCommit && !targetBranch && !prUrl) return null;
		return { code, title, baseBranch, baseCommit, targetBranch, prUrl };
	}

	function normalizeCompletedBaseline(raw) {
		if (!Array.isArray(raw)) return [];
		return raw.map((item, idx) => {
			if (typeof item === 'string') {
				let s = item.trim();
				return s ? { id: `B${idx + 1}`, summary: s, status: 'merged' } : null;
			}
			if (!item || typeof item !== 'object') return null;
			let id = String(item.id || `B${idx + 1}`).trim();
			let summary = String(item.summary || item.text || item.title || '').trim();
			if (!id && !summary) return null;
			let st = String(item.status || 'merged').trim().toLowerCase();
			if (!['merged', 'in_flight', 'ready'].includes(st)) st = 'merged';
			return { id, summary, status: st };
		}).filter(Boolean);
	}

	function normalizeCardScope(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let inScope = Array.isArray(raw.inScope)
			? raw.inScope.map(item => {
				if (typeof item === 'string') {
					let t = item.trim();
					return t ? { title: t, paths: [], detail: '', docKey: '', docSection: '' } : null;
				}
				if (!item || typeof item !== 'object') return null;
				let title = String(item.title || item.name || '').trim();
				let paths = Array.isArray(item.paths)
					? item.paths.map(p => String(p || '').trim()).filter(Boolean)
					: (typeof item.path === 'string' && item.path.trim() ? [item.path.trim()] : []);
				let detail = String(item.detail || item.desc || item.description || '').trim();
				let docKey = String(item.docKey || '').trim();
				let docSection = String(item.docSection || '').trim();
				if (!title && !paths.length && !detail) return null;
				return { title, paths, detail, docKey, docSection };
			}).filter(Boolean)
			: [];
		let outOfScope = Array.isArray(raw.outOfScope)
			? raw.outOfScope.map(x => String(x ?? '').trim()).filter(Boolean)
			: [];
		if (!inScope.length && !outOfScope.length) return null;
		return { inScope, outOfScope };
	}

	function normalizeCardDod(raw) {
		if (!Array.isArray(raw)) return [];
		return raw.map((item, idx) => {
			if (typeof item === 'string') {
				let t = item.trim();
				return t ? { id: `dod_${idx + 1}`, text: t, command: '', checked: false } : null;
			}
			if (!item || typeof item !== 'object') return null;
			let text = String(item.text || item.title || '').trim();
			let command = String(item.command || item.cmd || '').trim();
			if (!text && !command) return null;
			return {
				id: String(item.id || `dod_${idx + 1}`).trim(),
				text,
				command,
				checked: !!item.checked,
			};
		}).filter(Boolean);
	}

	function normalizeCardHerdr(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let env = String(raw.env || '').trim();
		let repoName = String(raw.repoName || '').trim();
		let repoPath = String(raw.repoPath || '').trim();
		let worktree = String(raw.worktree || '').trim();
		let worktreePath = String(raw.worktreePath || '').trim();
		let branch = String(raw.branch || '').trim();
		let agent = String(raw.agent || '').trim();
		let model = String(raw.model || '').trim();
		let effort = String(raw.effort || '').trim();
		let promptHint = String(raw.promptHint || '').trim();
		let autoLaunch = !!raw.autoLaunch;
		if (!env && !repoName && !repoPath && !worktree && !worktreePath && !branch && !agent && !model && !effort && !promptHint && !autoLaunch) {
			return null;
		}
		return {
			env,
			repoName,
			repoPath,
			worktree,
			worktreePath,
			branch,
			agent,
			model,
			effort,
			promptHint,
			autoLaunch,
		};
	}

	function normalizeCardRadar(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let oppId = String(raw.oppId || raw.id || '').trim();
		if (!oppId) return null;
		let provider = String(raw.provider || '').trim();
		let canBossSend = raw.canBossSend !== undefined
			? !!raw.canBossSend
			: (provider.startsWith('boss') || !!raw.bossName);
		let syncStatus = String(raw.syncStatus || 'idle').trim().toLowerCase();
		if (!['idle', 'syncing', 'synced', 'sent', 'error'].includes(syncStatus)) syncStatus = 'idle';
		return {
			oppId,
			env: String(raw.env || '1002').trim() || '1002',
			port: Number.isFinite(Number(raw.port)) && Number(raw.port) > 0 ? Number(raw.port) : 4318,
			provider,
			stage: String(raw.stage || '').trim(),
			status: String(raw.status || '').trim(),
			score: Number.isFinite(Number(raw.score)) ? Number(raw.score) : null,
			company: String(raw.company || '').trim(),
			sourceKind: String(raw.sourceKind || '').trim(),
			bossName: String(raw.bossName || '').trim(),
			bossTitle: String(raw.bossTitle || '').trim(),
			greeted: !!raw.greeted,
			awaitingReply: !!raw.awaitingReply,
			lastMsg: String(raw.lastMsg || '').trim(),
			canBossSend,
			canSendResume: !!raw.canSendResume,
			canExchangeWechat: !!raw.canExchangeWechat,
			lastSyncAt: String(raw.lastSyncAt || '').trim(),
			syncStatus,
			syncNote: String(raw.syncNote || '').trim(),
		};
	}

	function normalizeCardSyncState(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let st = String(raw.status || '').trim().toLowerCase();
		if (!['idle', 'checking', 'up_to_date', 'updated', 'error'].includes(st)) {
			st = raw.checkedAt ? 'up_to_date' : 'idle';
		}
		let out = {
			status: st,
			runId: String(raw.runId || '').trim(),
			env: String(raw.env || '').trim(),
			workspaceId: String(raw.workspaceId || '').trim(),
			tabId: String(raw.tabId || '').trim(),
			paneId: String(raw.paneId || '').trim(),
			startedAt: String(raw.startedAt || '').trim(),
			checkedAt: String(raw.checkedAt || '').trim(),
			baseCommit: String(raw.baseCommit || '').trim(),
			summary: String(raw.summary || '').trim(),
			lastSnippet: String(raw.lastSnippet || '').trim(),
			upToDate: raw.upToDate !== undefined ? !!raw.upToDate : (st === 'up_to_date' || st === 'updated'),
		};
		return (out.status !== 'idle' || out.checkedAt || out.runId || out.summary) ? out : null;
	}

	function normalizeCardHerdrRun(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let runId = String(raw.runId || '').trim();
		let sessionId = String(raw.sessionId || raw.orcaSessionId || '').trim();
		let env = String(raw.env || '').trim();
		let workspaceId = String(raw.workspaceId || '').trim();
		let tabId = String(raw.tabId || '').trim();
		let paneId = String(raw.paneId || '').trim();
		let worktreePath = String(raw.worktreePath || '').trim();
		let status = String(raw.status || raw.state || '').trim();
		let lastSnippet = String(raw.lastSnippet || raw.lastMessage || '').slice(0, 600);
		let launchedAt = String(raw.launchedAt || raw.startedAt || '').trim();
		let updatedAt = String(raw.updatedAt || '').trim();
		if (!runId && !sessionId && !paneId && !tabId && !status) return null;
		return {
			runId,
			sessionId,
			env,
			workspaceId,
			tabId,
			paneId,
			worktreePath,
			status: status || 'working',
			lastSnippet,
			launchedAt,
			updatedAt,
		};
	}

	function normalizeComparisonMatrix(raw) {
		if (!raw || typeof raw !== 'object') return null;
		let columns = Array.isArray(raw.columns)
			? raw.columns.map(c => String(c ?? ''))
			: (Array.isArray(raw.headers) ? raw.headers.map(c => String(c ?? '')) : []);
		let rows = Array.isArray(raw.rows)
			? raw.rows.filter(Array.isArray).map(r => r.map(cell => String(cell ?? '')))
			: [];
		if (!columns.length && !rows.length) return null;
		return { columns, rows };
	}

	function normalizeSoulFields(raw) {
		if (!Array.isArray(raw)) return [];
		return raw.map((f, idx) => {
			if (!f || typeof f !== 'object') return null;
			let label = String(f.label || f.title || '').trim();
			if (!label && !f.id) return null;
			return {
				id: String(f.id || `soul_${idx + 1}`).trim(),
				label: label || `要点 ${idx + 1}`,
				placeholder: String(f.placeholder || '').trim(),
				value: String(f.value ?? ''),
				required: !!f.required,
			};
		}).filter(Boolean);
	}

	function normalizeCardPhase(raw, kind) {
		let p = String(raw || '').trim().toLowerCase();
		if (p === 'soul' || p === 'preview') return p;
		if (kind === 'publish-preview') return 'preview';
		if (kind === 'content-soul') return 'soul';
		return '';
	}

	function normalizeCardPlatforms(raw) {
		if (!Array.isArray(raw)) return [];
		return raw.map((p, idx) => {
			if (!p || typeof p !== 'object') return null;
			let name = String(p.name || p.platform || '').trim();
			let id = String(p.id || name || `plat_${idx + 1}`).trim();
			if (!id && !name) return null;
			return {
				id,
				name: name || id,
				title: String(p.title || '').trim(),
				body: String(p.body || p.content || ''),
				tags: Array.isArray(p.tags) ? p.tags.map(t => String(t || '').trim()).filter(Boolean) : [],
				note: String(p.note || '').trim(),
			};
		}).filter(Boolean);
	}

	function normalizeCardMetrics(raw) {
		if (!Array.isArray(raw)) return [];
		return raw.map(m => {
			if (!m || typeof m !== 'object') return null;
			let label = String(m.label || '').trim();
			let value = String(m.value ?? '').trim();
			if (!label && !value) return null;
			let tone = String(m.tone || '').trim().toLowerCase();
			if (!['', 'amber', 'clay', 'sage', 'cobalt', 'danger', 'muted'].includes(tone)) tone = '';
			return { label, value, tone };
		}).filter(Boolean);
	}

	function normalizeCard(raw, existing = null) {
		let nowIso = new Date().toISOString();
		let kind = normalizeCardKind(raw?.kind ?? existing?.kind ?? 'decision');
		let id = existing?.id || (raw?.id ? sanitizeCardId(raw.id) : makeCardID());
		let metaRaw = raw?.meta !== undefined ? raw.meta : existing?.meta;
		let meta = Array.isArray(metaRaw)
			? metaRaw.map(m => (m && typeof m === 'object'
				? { label: String(m.label || '').trim(), value: String(m.value ?? '').trim() }
				: null)).filter(m => m && (m.label || m.value))
			: [];
		let docsRaw = raw?.linkedDocs !== undefined ? raw.linkedDocs : existing?.linkedDocs;
		let linkedDocs = Array.isArray(docsRaw)
			? docsRaw.map(d => {
				if (typeof d === 'string') return { key: d.trim(), title: d.trim() };
				if (!d || typeof d !== 'object' || !d.key) return null;
				return { key: String(d.key).trim(), title: String(d.title || d.key).trim() };
			}).filter(Boolean)
			: [];
		let sections = raw?.sections !== undefined
			? normalizeCardSections(raw.sections)
			: (existing?.sections ? normalizeCardSections(existing.sections) : []);
		let options = raw?.options !== undefined
			? normalizeCardOptions(raw.options)
			: (existing?.options ? normalizeCardOptions(existing.options) : []);
		let editor = raw?.editor !== undefined
			? normalizeCardEditor(raw.editor, kind)
			: (existing ? existing.editor : defaultCardEditor(kind));
		let actions = raw?.actions !== undefined
			? normalizeCardActions(raw.actions, kind)
			: (existing?.actions ? normalizeCardActions(existing.actions, kind) : defaultCardActions(kind));
		let response = normalizeCardResponse(raw?.response !== undefined ? raw.response : existing?.response);
		// Keep checkedIds and checklist items in sync
		if (!response.checkedIds.length && sections.length) {
			let checked = [];
			for (let sec of sections) {
				if (sec.type === 'checklist') {
					for (let it of sec.items) {
						if (it.checked) checked.push(it.id);
					}
				}
			}
			response.checkedIds = [...new Set(checked)];
		}

		// V2 structured fields (all optional, cleanly preserved)
		let pr = raw?.pr !== undefined
			? normalizeCardPr(raw.pr)
			: (existing?.pr ? normalizeCardPr(existing.pr) : null);
		let completedBaseline = raw?.completedBaseline !== undefined
			? normalizeCompletedBaseline(raw.completedBaseline)
			: (existing?.completedBaseline ? normalizeCompletedBaseline(existing.completedBaseline) : []);
		let scope = raw?.scope !== undefined
			? normalizeCardScope(raw.scope)
			: (existing?.scope ? normalizeCardScope(existing.scope) : null);
		let dod = raw?.dod !== undefined
			? normalizeCardDod(raw.dod)
			: (existing?.dod ? normalizeCardDod(existing.dod) : []);
		let herdr = raw?.herdr !== undefined
			? normalizeCardHerdr(raw.herdr)
			: (existing?.herdr ? normalizeCardHerdr(existing.herdr) : null);
		let herdrRun = raw?.herdrRun !== undefined
			? normalizeCardHerdrRun(raw.herdrRun)
			: (existing?.herdrRun ? normalizeCardHerdrRun(existing.herdrRun) : null);
		let syncState = raw?.syncState !== undefined
			? normalizeCardSyncState(raw.syncState)
			: (existing?.syncState ? normalizeCardSyncState(existing.syncState) : null);
		let radar = raw?.radar !== undefined
			? normalizeCardRadar(raw.radar)
			: (existing?.radar ? normalizeCardRadar(existing.radar) : null);
		let comparisonMatrix = raw?.comparisonMatrix !== undefined
			? normalizeComparisonMatrix(raw.comparisonMatrix)
			: (existing?.comparisonMatrix ? normalizeComparisonMatrix(existing.comparisonMatrix) : null);
		let soulFields = raw?.soulFields !== undefined
			? normalizeSoulFields(raw.soulFields)
			: (existing?.soulFields ? normalizeSoulFields(existing.soulFields) : []);
		let phase = raw?.phase !== undefined
			? normalizeCardPhase(raw.phase, kind)
			: normalizeCardPhase(existing?.phase, kind);
		let platforms = raw?.platforms !== undefined
			? normalizeCardPlatforms(raw.platforms)
			: (existing?.platforms ? normalizeCardPlatforms(existing.platforms) : []);
		let metrics = raw?.metrics !== undefined
			? normalizeCardMetrics(raw.metrics)
			: (existing?.metrics ? normalizeCardMetrics(existing.metrics) : []);
		let externalUrl = String(raw?.externalUrl !== undefined ? (raw.externalUrl || '') : (existing?.externalUrl || '')).trim();
		let externalLabel = String(raw?.externalLabel !== undefined ? (raw.externalLabel || '') : (existing?.externalLabel || '')).trim();
		let note = String(raw?.note !== undefined ? (raw.note || '') : (existing?.note || '')).trim();

		let card = {
			id,
			planId: String(raw?.planId !== undefined ? (raw.planId || '') : (existing?.planId || '')).trim(),
			kind,
			title: String(raw?.title !== undefined ? raw.title : (existing?.title || '')).trim() || '未命名卡片',
			subtitle: String(raw?.subtitle !== undefined ? (raw.subtitle || '') : (existing?.subtitle || '')).trim(),
			status: normalizeCardStatus(raw?.status !== undefined ? raw.status : (existing?.status || 'pending')),
			summary: String(raw?.summary !== undefined ? (raw.summary || '') : (existing?.summary || '')).trim(),
			note,
			meta,
			linkedDocs,
			sections,
			options,
			multiSelect: raw?.multiSelect !== undefined ? !!raw.multiSelect : !!(existing?.multiSelect),
			editor,
			actions,
			response,
			createdAt: existing?.createdAt || raw?.createdAt || nowIso,
			updatedAt: nowIso,
		};
		if (pr) card.pr = pr;
		if (completedBaseline.length) card.completedBaseline = completedBaseline;
		if (scope) card.scope = scope;
		if (dod.length) card.dod = dod;
		if (herdr) card.herdr = herdr;
		if (herdrRun) card.herdrRun = herdrRun;
		if (syncState) card.syncState = syncState;
		if (radar) card.radar = radar;
		if (comparisonMatrix) card.comparisonMatrix = comparisonMatrix;
		if (soulFields.length) card.soulFields = soulFields;
		if (phase) card.phase = phase;
		if (platforms.length) card.platforms = platforms;
		if (metrics.length) card.metrics = metrics;
		if (externalUrl) card.externalUrl = externalUrl;
		if (externalLabel) card.externalLabel = externalLabel;
		return card;
	}

	function splitPlanBulletItems(rawText) {
		let text = String(rawText || '').trim();
		if (!text) return [];
		// First try splitting by circled numbers ①②③... or explicit newlines
		if (/[①②③④⑤⑥⑦⑧⑨⑩]/.test(text)) {
			return text
				.split(/(?=[①②③④⑤⑥⑦⑧⑨⑩])/)
				.map(s => s.replace(/^[①②③④⑤⑥⑦⑧⑨⑩\s.、:：-]+/, '').replace(/[；;。\s]+$/, '').trim())
				.filter(Boolean);
		}
		let lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
		if (lines.length > 1) {
			return lines
				.map(s => s.replace(/^[-*•✗×✓\d.)、\s]+/, '').replace(/[；;\s]+$/, '').trim())
				.filter(Boolean);
		}
		return text
			.split(/[；;]/)
			.map(s => s.replace(/^[-*•✗×✓\d.)、\s]+/, '').replace(/[。\s]+$/, '').trim())
			.filter(Boolean);
	}

	function parsePlanNoteForCard(note) {
		let raw = String(note || '').trim();
		if (!raw) return { why: '', doItems: [], dontItems: [], hasSections: false };

		let sections = [];
		let re = /【([^】]{1,20})】/g;
		let match;
		let matches = [];
		while ((match = re.exec(raw)) !== null) {
			matches.push({ tag: match[1].trim(), idx: match.index, end: re.lastIndex });
		}
		if (!matches.length) {
			return { why: raw, doItems: [], dontItems: [], hasSections: false };
		}
		let preamble = raw.slice(0, matches[0].idx).trim();
		for (let i = 0; i < matches.length; i++) {
			let cur = matches[i];
			let nextIdx = (i + 1 < matches.length) ? matches[i + 1].idx : raw.length;
			let body = raw.slice(cur.end, nextIdx).trim();
			sections.push({ tag: cur.tag, body });
		}

		let whyParts = preamble ? [preamble] : [];
		let doItems = [];
		let dontItems = [];
		for (let sec of sections) {
			let t = sec.tag;
			if (/为什么|背景|全局定位|目标|说明|简介/.test(t)) {
				if (sec.body) whyParts.push(sec.body);
			}
			else if (/不做|边界|红线|禁止|限制/.test(t)) {
				dontItems.push(...splitPlanBulletItems(sec.body));
			}
			else if (/做什么|改动|范围|内容|步骤|实现/.test(t)) {
				doItems.push(...splitPlanBulletItems(sec.body));
			}
		}
		return {
			why: whyParts.join(' ').trim(),
			doItems,
			dontItems,
			hasSections: true,
		};
	}

	function buildAncestorTitles(store, node) {
		let out = [];
		let seen = new Set();
		let curParentId = node?.parentId || null;
		while (curParentId && !seen.has(curParentId)) {
			seen.add(curParentId);
			let p = store?.nodes?.find(n => n.id === curParentId);
			if (!p) break;
			out.unshift(p.title || p.id);
			curParentId = p.parentId || null;
		}
		return out;
	}

	function projectCardWithPlan(card, store) {
		if (!card || !card.planId || !store?.nodes?.length) return card;
		let node = store.nodes.find(n => n.id === card.planId);
		if (!node) return card;

		let projected = {
			...card,
			herdr: card.herdr ? { ...card.herdr } : card.herdr,
			scope: card.scope
				? {
					inScope: Array.isArray(card.scope.inScope) ? card.scope.inScope.map(x => ({ ...x })) : [],
					outOfScope: Array.isArray(card.scope.outOfScope) ? [...card.scope.outOfScope] : [],
				}
				: null,
			dod: Array.isArray(card.dod) ? card.dod.map(x => ({ ...x })) : [],
			linkedDocs: Array.isArray(card.linkedDocs) ? card.linkedDocs.map(x => ({ ...x })) : [],
		};

		// 1. Always live SSOT fields from Plan: title, status, worktree, docs, DAG relations
		if (node.title && String(node.title).trim()) {
			projected.title = String(node.title).trim();
		}
		if (node.status === 'done' && projected.status !== 'skipped') {
			projected.status = 'done';
		}
		else if (node.status === 'todo' && projected.status === 'done') {
			projected.status = 'pending';
		}
		if (node.worktree && projected.herdr) {
			let oldWt = projected.herdr.worktree;
			projected.herdr.worktree = node.worktree;
			if (projected.herdr.worktreePath && oldWt && oldWt !== node.worktree && projected.herdr.worktreePath.endsWith(`/${oldWt}`)) {
				projected.herdr.worktreePath = `${projected.herdr.worktreePath.slice(0, -oldWt.length)}${node.worktree}`;
			}
			else if (!projected.herdr.worktreePath && projected.herdr.repoPath) {
				projected.herdr.worktreePath = `${projected.herdr.repoPath}/.worktrees/${node.worktree}`;
			}
		}

		// Merge docs (Plan docs first, deduplicated by key)
		let mergedDocs = [];
		let seenDocKeys = new Set();
		for (let d of (node.docs || [])) {
			let k = String(d?.key || '').trim();
			if (!k || seenDocKeys.has(k)) continue;
			seenDocKeys.add(k);
			mergedDocs.push({ key: k, title: String(d.title || k).trim() });
		}
		for (let d of projected.linkedDocs) {
			let k = String(d?.key || '').trim();
			if (!k || seenDocKeys.has(k)) continue;
			seenDocKeys.add(k);
			mergedDocs.push(d);
		}
		projected.linkedDocs = mergedDocs;

		// Live DAG prereqs & unblocks
		let prereqs = [];
		for (let depId of (node.dependsOn || [])) {
			let dn = store.nodes.find(n => n.id === depId);
			if (!dn) continue;
			prereqs.push({
				id: dn.id,
				title: dn.title || dn.id,
				status: dn.status || 'todo',
				deliverable: String(dn.deliverable || '').trim(),
				cardId: dn.card?.id || '',
				isDone: dn.status === 'done',
			});
		}
		let unblocks = [];
		for (let un of store.nodes) {
			if (Array.isArray(un.dependsOn) && un.dependsOn.includes(node.id)) {
				unblocks.push({
					id: un.id,
					title: un.title || un.id,
					status: un.status || 'todo',
					cardId: un.card?.id || '',
					isDone: un.status === 'done',
				});
			}
		}

		// 2. Live content projection when Plan was modified more recently than the card, or when card fields are empty
		let planMs = Date.parse(node.updatedAt || '') || 0;
		let cardMs = Date.parse(card.updatedAt || '') || 0;
		let planIsNewer = Boolean(planMs > 0 && (cardMs === 0 || planMs > cardMs + 2000));
		let overriddenFromPlan = false;
		let parsed = parsePlanNoteForCard(node.note);

		if ((planIsNewer || !projected.summary) && parsed.why) {
			projected.summary = parsed.why;
			if (planIsNewer) overriddenFromPlan = true;
		}
		if ((planIsNewer || !(projected.scope?.inScope?.length)) && parsed.doItems.length) {
			let prevIn = projected.scope?.inScope || [];
			let nextIn = parsed.doItems.map((txt, idx) => {
				let prevMatch = prevIn[idx] || null;
				// Split "Title：detail" or "Title: detail" cleanly if present
				let m = txt.match(/^([^：:]{2,36})[：:]\s*(.+)$/);
				let title = m ? m[1].trim() : txt;
				let detail = m ? m[2].trim() : '';
				return {
					title,
					detail,
					paths: prevMatch?.paths ? [...prevMatch.paths] : [],
					docKey: prevMatch?.docKey || '',
					docSection: prevMatch?.docSection || '',
				};
			});
			projected.scope = {
				inScope: nextIn,
				outOfScope: projected.scope?.outOfScope || [],
			};
			if (planIsNewer) overriddenFromPlan = true;
		}
		if ((planIsNewer || !(projected.scope?.outOfScope?.length)) && parsed.dontItems.length) {
			projected.scope = {
				inScope: projected.scope?.inScope || [],
				outOfScope: parsed.dontItems,
			};
			if (planIsNewer) overriddenFromPlan = true;
		}
		if ((planIsNewer || !projected.dod.length) && node.criteria && String(node.criteria).trim()) {
			let critItems = splitPlanBulletItems(node.criteria);
			if (critItems.length) {
				let prevDod = projected.dod || [];
				projected.dod = critItems.map((txt, idx) => {
					let prev = prevDod[idx] || null;
					return {
						id: prev?.id || `plan_dod_${idx + 1}`,
						text: txt,
						command: prev?.command || '',
						checked: projected.status === 'done' ? true : Boolean(prev?.checked),
					};
				});
				if (planIsNewer) overriddenFromPlan = true;
			}
		}

		projected.planProjection = {
			planId: node.id,
			planUpdatedAt: node.updatedAt || '',
			planStatus: node.status || 'todo',
			deliverable: String(node.deliverable || '').trim(),
			criteria: String(node.criteria || '').trim(),
			worktree: String(node.worktree || '').trim(),
			scheduleDate: node.schedule?.date || '',
			parentPath: buildAncestorTitles(store, node),
			prereqs,
			unblocks,
			planIsNewer,
			overriddenFromPlan,
		};

		return projected;
	}

	function emitCardChanged(reason = 'change', card = null, cardId = '') {
		try {
			window.dispatchEvent(new CustomEvent('zotero-mind-card-changed', {
				detail: {
					reason,
					cardId: card?.id || cardId || '',
					planId: card?.planId || '',
					status: card?.status || '',
					kind: card?.kind || '',
					updatedAt: card?.updatedAt || new Date().toISOString(),
				},
			}));
		}
		catch (_) {}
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
			card: normalizeCardPointer(n.card),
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
			if (!gate) continue;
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
		if (!gate || status === 'done' || status === 'paused') {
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
		let gatePriority = { annotate: 0, reading: 1, review: 2 };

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

		// Auto-expand parent if collapsed so new child is immediately visible
		if (pId) {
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
			collapsed: false,
			schedule: guarded.schedule,
			docs: normalizeDocs(docs),
			dependsOn: cleanDeps,
			parallelGroup: String(parallelGroup || '').trim(),
			worktree: String(worktree || '').trim(),
			humanGate: cleanHumanGate,
			docCollection: normalizeDocCollection(docCollection),
			orcaTarget: normalizeOrcaTarget(orcaTarget),
			orcaRun: normalizeOrcaRun(orcaRun),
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
		if (patch.card !== undefined) {
			node.card = normalizeCardPointer(patch.card);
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
		if (node.card && typeof node.card === 'object' && node.card.id) {
			if (node.title) node.card.title = node.title;
			if (node.status === 'done' && node.card.status !== 'skipped') node.card.status = 'done';
			else if (node.status === 'todo' && node.card.status === 'done') node.card.status = 'pending';
			node.card.updatedAt = node.updatedAt || new Date().toISOString();
		}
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
		let ownedCards = [];
		let ids = await withWriteLock(async () => {
			let store = await ensureLoaded();
			let origin = opts.origin || 'ui';
			let actor = opts.actor || (origin === 'ui' ? 'ui' : 'cli');
			let removePreview = new Set([id]);
			if (deleteSubtree) {
				for (let cid of getDescendantIDs(id)) removePreview.add(cid);
			}
			for (let n of store.nodes) {
				if (removePreview.has(n.id) && n.card?.id) {
					ownedCards.push({ cardId: n.card.id, planId: n.id });
				}
			}
			let deletedIds = deleteNodeUnlocked(store, id, deleteSubtree, {
				...opts,
				origin,
				skipPersist: origin !== 'ui',
			});
			if (deletedIds.length && origin !== 'ui') {
				await persistNow(false);
				void appendOpLog({ actor, origin, op: 'delete', nodeId: id, deletedIds });
			}
			return deletedIds;
		});
		if (ids.length && ownedCards.length) {
			let deletedSet = new Set(ids);
			for (let ref of ownedCards) {
				if (!deletedSet.has(ref.planId)) continue;
				try {
					let fp = getCardPath(ref.cardId);
					let existing = await readJsonSafe(fp);
					if (existing && (!existing.planId || deletedSet.has(existing.planId))) {
						await IOUtils.remove(fp, { ignoreAbsent: true });
						emitCardChanged('delete', null, ref.cardId);
					}
				}
				catch (_) {}
			}
		}
		return ids;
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

	// ---- Native Multi-Surface Cards (~/Zotero/mind-plan/cards/<id>.json) ----

	async function listCards({ kind = '', status = '', planId = '' } = {}) {
		await ensureLoaded();
		let cardsDir = getCardsDir();
		if (!(await IOUtils.exists(cardsDir))) return [];
		let entries = [];
		try {
			entries = await IOUtils.getChildren(cardsDir);
		}
		catch (_) {
			return [];
		}
		let normKind = kind ? normalizeCardKind(kind) : '';
		let normStatus = status ? normalizeCardStatus(status) : '';
		let targetPlanId = String(planId || '').trim();
		let out = [];
		for (let fp of entries) {
			if (!fp.endsWith('.json')) continue;
			let raw = await readJsonSafe(fp);
			if (!raw || typeof raw !== 'object' || !raw.id) continue;
			let card;
			try {
				card = normalizeCard(raw, raw);
				card.updatedAt = raw.updatedAt || card.updatedAt;
				card = projectCardWithPlan(card, _store);
			}
			catch (_) {
				continue;
			}
			if (normKind && card.kind !== normKind) continue;
			if (normStatus && card.status !== normStatus) continue;
			if (targetPlanId && card.planId !== targetPlanId) continue;
			out.push(card);
		}
		out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
		return out;
	}

	async function getCard(id) {
		await ensureLoaded();
		let fp;
		try {
			fp = getCardPath(id);
		}
		catch (_) {
			return null;
		}
		let raw = await readJsonSafe(fp);
		if (!raw || typeof raw !== 'object' || !raw.id) return null;
		let card = normalizeCard(raw, raw);
		card.updatedAt = raw.updatedAt || card.updatedAt;
		return projectCardWithPlan(card, _store);
	}

	async function createCard(payload = {}, { actor = 'cli', origin = 'api' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let card = normalizeCard(payload || {}, null);
			let linkedNode = null;
			if (card.planId) {
				linkedNode = resolveNodeInStore(store, card.planId);
				if (!linkedNode) {
					throw new Error(`Plan node not found: "${card.planId}"`);
				}
				card.planId = linkedNode.id;
			}
			await IOUtils.makeDirectory(getCardsDir(), { ignoreExisting: true, createAncestors: true });
			await writeJsonAtomic(getCardPath(card.id), card);

			if (linkedNode) {
				let patch = { card: makeCardPointer(card) };
				if (card.kind !== 'pr-launch' && !linkedNode.humanGate && payload.humanGate !== '') {
					patch.humanGate = payload.humanGate ? normalizeHumanGate(payload.humanGate) : 'review';
				}
				else if (payload.humanGate !== undefined && payload.humanGate !== '') {
					patch.humanGate = normalizeHumanGate(payload.humanGate);
				}
				updateNodeSync(linkedNode.id, patch, {
					origin,
					actor,
					skipPersist: true,
					silent: true,
					allowOverlap: true,
				});
				await persistNow(false);
				emitUpdated('card-attach');
			}
			void appendOpLog({ actor, origin, op: 'card-create', cardId: card.id, planId: card.planId, kind: card.kind });
			emitCardChanged('create', card);
			return card;
		});
	}

	async function updateCard(id, patch = {}, { actor = 'cli', origin = 'api', reason = 'update' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let fp = getCardPath(id);
			let raw = await readJsonSafe(fp);
			if (!raw || typeof raw !== 'object' || !raw.id) {
				throw new Error(`Card not found: "${id}"`);
			}
			let existing = normalizeCard(raw, raw);
			existing.updatedAt = raw.updatedAt || existing.updatedAt;
			let prevPlanId = existing.planId || '';

			let mergedInput = { ...patch };
			if (patch.herdr && typeof patch.herdr === 'object' && existing.herdr) {
				mergedInput.herdr = { ...existing.herdr, ...patch.herdr };
			}
			if (patch.herdrRun && typeof patch.herdrRun === 'object' && existing.herdrRun) {
				mergedInput.herdrRun = { ...existing.herdrRun, ...patch.herdrRun };
			}
			if (patch.pr && typeof patch.pr === 'object' && existing.pr) {
				mergedInput.pr = { ...existing.pr, ...patch.pr };
			}
			if (patch.scope && typeof patch.scope === 'object' && existing.scope) {
				mergedInput.scope = {
					inScope: patch.scope.inScope !== undefined ? patch.scope.inScope : existing.scope.inScope,
					outOfScope: patch.scope.outOfScope !== undefined ? patch.scope.outOfScope : existing.scope.outOfScope,
				};
			}
			if (Array.isArray(patch.dodCheckedIds)) {
				let dodSet = new Set(patch.dodCheckedIds.map(x => String(x || '').trim()).filter(Boolean));
				let baseDod = patch.dod !== undefined ? normalizeCardDod(patch.dod) : (existing.dod || []);
				mergedInput.dod = baseDod.map(item => ({ ...item, checked: dodSet.has(item.id) }));
			}
			if (Array.isArray(patch.checkedIds)) {
				let checkedSet = new Set(patch.checkedIds.map(x => String(x || '').trim()).filter(Boolean));
				let baseSections = patch.sections !== undefined ? normalizeCardSections(patch.sections) : existing.sections;
				mergedInput.sections = baseSections.map(sec => {
					if (sec.type !== 'checklist') return sec;
					return {
						...sec,
						items: sec.items.map(it => ({ ...it, checked: checkedSet.has(it.id) })),
					};
				});
				mergedInput.response = {
					...existing.response,
					...(patch.response && typeof patch.response === 'object' ? patch.response : {}),
					checkedIds: [...checkedSet],
				};
			}

			let updated = normalizeCard(mergedInput, existing);
			let linkedNode = null;
			if (updated.planId) {
				linkedNode = resolveNodeInStore(store, updated.planId);
				if (linkedNode) updated.planId = linkedNode.id;
			}
			await writeJsonAtomic(fp, updated);

			let planMutated = false;
			if (prevPlanId && prevPlanId !== updated.planId) {
				let oldNode = store.nodes.find(n => n.id === prevPlanId);
				if (oldNode && oldNode.card?.id === updated.id) {
					updateNodeSync(oldNode.id, { card: null }, { origin, actor, skipPersist: true, silent: true, allowOverlap: true });
					planMutated = true;
				}
			}
			if (linkedNode) {
				updateNodeSync(linkedNode.id, { card: makeCardPointer(updated) }, {
					origin,
					actor,
					skipPersist: true,
					silent: true,
					allowOverlap: true,
				});
				planMutated = true;
			}
			if (planMutated) {
				await persistNow(false);
				emitUpdated('card-update');
			}
			void appendOpLog({ actor, origin, op: 'card-update', cardId: updated.id, status: updated.status });
			emitCardChanged(reason || 'update', updated);
			return updated;
		});
	}

	async function respondCard(id, responsePayload = {}, { actor = 'ui', origin = 'ui' } = {}) {
		let res = await withWriteLock(async () => {
			let store = await ensureLoaded();
			let fp = getCardPath(id);
			let raw = await readJsonSafe(fp);
			if (!raw || typeof raw !== 'object' || !raw.id) {
				throw new Error(`Card not found: "${id}"`);
			}
			let card = normalizeCard(raw, raw);
			let actionId = String(responsePayload?.actionId || responsePayload?.action || '').trim();
			let action = actionId
				? card.actions.find(a => a.id === actionId)
				: (card.actions.find(a => a.style === 'primary') || card.actions[0] || null);
			if (!action && actionId === 'done') {
				action = { id: 'done', label: '已完成', style: 'done', status: 'done', completesPlan: true };
			}
			if (actionId && !action) {
				throw new Error(`Unknown action "${actionId}" for card "${card.id}". Valid actions: ${card.actions.map(a => a.id).join(', ')}`);
			}
			let nowIso = new Date().toISOString();
			let effActor = String(responsePayload?.actor || actor || (origin === 'ui' ? 'ui' : 'cli')).trim();
			let selectedOptions = Array.isArray(responsePayload?.selectedOptions)
				? [...new Set(responsePayload.selectedOptions.map(x => String(x || '').trim()).filter(Boolean))]
				: (Array.isArray(responsePayload?.options)
					? [...new Set(responsePayload.options.map(x => String(x || '').trim()).filter(Boolean))]
					: (card.response?.selectedOptions || []));
			let text = responsePayload?.text !== undefined
				? String(responsePayload.text)
				: (card.response?.text || '');
			let checkedIds = Array.isArray(responsePayload?.checkedIds)
				? [...new Set(responsePayload.checkedIds.map(x => String(x || '').trim()).filter(Boolean))]
				: (card.response?.checkedIds || []);

			if (Array.isArray(responsePayload?.checkedIds)) {
				let checkedSet = new Set(checkedIds);
				card.sections = card.sections.map(sec => {
					if (sec.type !== 'checklist') return sec;
					return {
						...sec,
						items: sec.items.map(it => ({ ...it, checked: checkedSet.has(it.id) })),
					};
				});
			}

			card.response = {
				actionId: action?.id || actionId,
				selectedOptions,
				text,
				checkedIds,
				respondedAt: nowIso,
				actor: effActor,
			};
			if (action?.id === 'done' && Array.isArray(card.dod) && card.dod.length) {
				card.dod = card.dod.map(it => ({ ...it, checked: true }));
			}
			card.status = action?.status
				|| (responsePayload?.status ? normalizeCardStatus(responsePayload.status) : card.status);
			card.updatedAt = nowIso;
			await writeJsonAtomic(fp, card);

			let planCompleted = false;
			let planNode = null;
			let autoRelayEvent = null;
			if (card.planId) {
				let target = store.nodes.find(n => n.id === card.planId);
				if (target) {
					let pointer = makeCardPointer(card);
					let patch = { card: pointer };
					if (action?.completesPlan) {
						let chosenLabels = selectedOptions.map(oid => {
							let o = card.options.find(x => x.id === oid);
							return o ? o.label : oid;
						});
						let parts = [`[卡片响应 · ${action.label}]`];
						if (chosenLabels.length) parts.push(`选择: ${chosenLabels.join(' / ')}`);
						let trimmedText = text.trim();
						if (trimmedText) {
							let snippet = (card.kind === 'content-soul' || card.kind === 'lead-outreach')
								? trimmedText
								: (trimmedText.length > 320 ? `${trimmedText.slice(0, 320)}…` : trimmedText);
							parts.push(`内容: ${snippet}`);
						}
						let noteLine = parts.join(' | ');
						let wasDone = target.status === 'done';
						patch.status = 'done';
						patch.appendNote = noteLine;
						if (!target.deliverable) {
							let shortDeliv = `Card:${card.id} (${action.label}${chosenLabels.length ? ` · ${chosenLabels.join('/')}` : ''})`;
							patch.deliverable = shortDeliv;
						}
						planCompleted = true;
						if (!wasDone) {
							autoRelayEvent = {
								type: 'plan-done',
								planId: target.id,
								nodeStatus: 'done',
								cardId: card.id,
							};
						}
					}
					planNode = updateNodeSync(target.id, patch, {
						origin,
						actor: effActor,
						skipPersist: true,
						silent: true,
						allowOverlap: true,
					});
					await persistNow(false);
					emitUpdated(planCompleted ? 'card-complete' : 'card-respond');
				}
			}
			void appendOpLog({
				actor: effActor,
				origin,
				op: 'card-respond',
				cardId: card.id,
				actionId: card.response.actionId,
				status: card.status,
				planCompleted,
			});
			emitCardChanged('respond', card);
			return {
				ok: true,
				card,
				planCompleted,
				planNode: planNode ? { id: planNode.id, title: planNode.title, status: planNode.status } : null,
				_autoRelayEvent: autoRelayEvent,
			};
		});
		if (origin === 'ui' && res._autoRelayEvent) {
			try {
				let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
				if (mh?.notifyExternalWrite) {
					void Promise.resolve().then(() => mh.notifyExternalWrite(res._autoRelayEvent)).catch(e => Zotero.logError(e));
				}
			}
			catch (_) {}
		}
		return res;
	}

	async function deleteCard(id, { actor = 'cli', origin = 'api' } = {}) {
		return withWriteLock(async () => {
			let store = await ensureLoaded();
			let cleanId = sanitizeCardId(id);
			let fp = getCardPath(cleanId);
			let existed = await IOUtils.exists(fp);
			if (existed) {
				await IOUtils.remove(fp, { ignoreAbsent: true });
			}
			let planMutated = false;
			for (let n of store.nodes) {
				if (n.card?.id === cleanId) {
					updateNodeSync(n.id, { card: null }, {
						origin,
						actor,
						skipPersist: true,
						silent: true,
						allowOverlap: true,
					});
					planMutated = true;
				}
			}
			if (planMutated) {
				await persistNow(false);
				emitUpdated('card-delete');
			}
			if (existed || planMutated) {
				void appendOpLog({ actor, origin, op: 'card-delete', cardId: cleanId });
				emitCardChanged('delete', null, cleanId);
			}
			return { ok: true, id: cleanId, deleted: existed };
		});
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
		getCardsDir,
		getArchiveDir,
		getArchiveIndexPath,
		getArchiveDayPath,
		CARD_KINDS,
		CARD_KIND_META,
		normalizeCardKind,
		getCardKindMeta,
		listCards,
		getCard,
		createCard,
		updateCard,
		patchCard: updateCard,
		respondCard,
		deleteCard,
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
