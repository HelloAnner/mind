/* global Zotero, ZoteroPane, ZoteroMindGraph, IOUtils, PathUtils */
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

	const DEFAULT_NODE_W = 268;
	const DEFAULT_NODE_H = 104;
	const LAYOUT_H_GAP = 88;
	const LAYOUT_V_GAP = 28;
	const LAYOUT_BRANCH_GAP = 44;
	const LAYOUT_TREE_GAP = 80;

	function normalizeKind(raw) {
		let k = String(raw || 'plan').trim().toLowerCase();
		if (k === 'output' || k === 'artifact' || k === 'deliverable' || k === '产物') return 'deliverable';
		if (k === 'dod' || k === 'standard' || k === 'acceptance' || k === 'criteria' || k === 'criterion' || k === '标准') return 'criterion';
		return VALID_KINDS.has(k) ? k : 'plan';
	}

	let _store = null;
	let _loadPromise = null;
	let _saveTimer = null;
	let _persistChain = Promise.resolve();
	let _initialized = false;
	let _undoStack = [];
	let _redoStack = [];
	let _lastAutoArchive = null;
	let _archiveCheckTimer = null;
	const MAX_HISTORY = 50;
	const DEFAULT_AUTO_ARCHIVE_DAYS = 3;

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

	function normalizeNode(n, idx = 0) {
		if (!n || typeof n !== 'object' || !n.id) return null;
		let status = VALID_STATUSES.has(n.status) ? n.status : 'todo';
		let nowIso = new Date().toISOString();
		return {
			id: String(n.id),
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
			order: Number.isFinite(Number(n.order)) ? Number(n.order) : idx,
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
		// Clean up dangling parentId references
		let idSet = new Set(nodes.map(n => n.id));
		for (let n of nodes) {
			if (n.parentId && (!idSet.has(n.parentId) || n.parentId === n.id)) {
				n.parentId = null;
			}
		}
		let vp = parsed.viewport && typeof parsed.viewport === 'object' ? parsed.viewport : {};
		let zoom = Number(vp.zoom);
		return {
			version: SCHEMA_VERSION,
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
			try {
				let dir = getPlanDir();
				await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
				let filePath = getPlanPath();
				let tmpPath = `${filePath}.tmp`;
				await IOUtils.writeUTF8(tmpPath, snapshot);
				await IOUtils.move(tmpPath, filePath);
				if (emit) emitUpdated('persist');
			}
			catch (e) {
				Zotero.logError(e);
			}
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

	function getSummary(nowMs = Date.now()) {
		let counts = { total: 0, done: 0, activeNow: 0, overdue: 0, inProgress: 0, todo: 0, paused: 0, deliverables: 0, criteria: 0 };
		if (!_store) return counts;
		counts.total = _store.nodes.length;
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
		let rawCardW = Math.max(176, textPx + 66 + kindPad);
		let cardW = Math.min(500, rawCardW);
		let titleLines = Math.max(1, Math.ceil((textPx + kindPad) / 410));
		let cardH = titleLines * 21 + 22;

		// Estimate under-node satellite shelf rows conservatively matching Gecko flex-wrap width
		let chips = [];
		if (node?.schedule?.date) chips.push(148);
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
		let maxBottom = -Infinity;
		for (let n of _store.nodes) {
			let nb = getMeasuredBox(n, measuredSizes);
			if (n.y + nb.h > maxBottom) maxBottom = n.y + nb.h;
		}
		let minRootX = Math.min(...roots.map(r => r.x));
		return avoidCollisions(minRootX, maxBottom + LAYOUT_TREE_GAP, 220, 82, measuredSizes);
	}

	// ---- Mutations ----

	async function createNode({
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
		measuredSizes = null,
	} = {}) {
		let store = _store || await ensureLoaded();
		recordUndoSnapshot();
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
		let cleanStatus = VALID_STATUSES.has(status) ? status : 'todo';
		let cleanKind = normalizeKind(kind);
		let node = {
			id: makeNodeID(),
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
			schedule: normalizeSchedule(schedule),
			docs: normalizeDocs(docs),
			order: nextOrder,
			createdAt: nowIso,
			updatedAt: nowIso,
			completedAt: cleanStatus === 'done' ? nowIso : null,
		};
		store.nodes.push(node);
		schedulePersist();
		emitUpdated('create');
		return node;
	}

	function updateNodeSync(id, patch = {}, { silent = false, immediatePersist = false } = {}) {
		if (!_store) return null;
		let node = _store.nodes.find(n => n.id === id);
		if (!node) return null;

		if (patch.title !== undefined) {
			node.title = String(patch.title).trim() || '未命名计划';
		}
		if (patch.kind !== undefined) {
			node.kind = normalizeKind(patch.kind);
		}
		if (patch.note !== undefined) {
			node.note = String(patch.note);
		}
		if (patch.deliverable !== undefined) {
			node.deliverable = String(patch.deliverable || '').trim();
		}
		if (patch.criteria !== undefined) {
			node.criteria = String(patch.criteria || '').trim();
		}
		if (patch.status !== undefined && VALID_STATUSES.has(patch.status)) {
			if (patch.status === 'done' && node.status !== 'done') {
				node.prevStatus = node.status;
				node.completedAt = new Date().toISOString();
			}
			else if (patch.status !== 'done') {
				node.prevStatus = patch.status;
				node.completedAt = null;
			}
			node.status = patch.status;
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
		if (patch.schedule !== undefined) {
			node.schedule = normalizeSchedule(patch.schedule);
		}
		if (patch.docs !== undefined) {
			node.docs = normalizeDocs(patch.docs);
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

		node.updatedAt = new Date().toISOString();
		if (immediatePersist) void persistNow(false);
		else schedulePersist();
		if (!silent) emitUpdated('update');
		return node;
	}

	async function updateNode(id, patch = {}, opts = {}) {
		if (!_store) await ensureLoaded();
		return updateNodeSync(id, patch, opts);
	}

	async function toggleDone(id) {
		let store = await ensureLoaded();
		let node = store.nodes.find(n => n.id === id);
		if (!node) return null;
		let nextStatus = node.status === 'done'
			? (VALID_STATUSES.has(node.prevStatus) && node.prevStatus !== 'done' ? node.prevStatus : 'todo')
			: 'done';
		return updateNode(id, { status: nextStatus });
	}

	async function reparentNode(id, newParentId = null, { autoPosition = true, shiftSubtree = true, measuredSizes = null } = {}) {
		let store = _store || await ensureLoaded();
		let node = store.nodes.find(n => n.id === id);
		if (!node) return null;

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
		recordUndoSnapshot();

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

		node.updatedAt = new Date().toISOString();
		void persistNow(false);
		emitUpdated('reparent');
		return node;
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

	async function attachDoc(nodeId, docInfo) {
		let store = await ensureLoaded();
		let node = store.nodes.find(n => n.id === nodeId);
		if (!node || !docInfo?.key) return null;
		let key = String(docInfo.key).trim();
		if (!key) return null;
		if (!node.docs.some(d => d.key === key)) {
			node.docs.push({
				key,
				title: String(docInfo.title || key),
				format: String(docInfo.format || 'DOC'),
				path: String(docInfo.path || ''),
			});
			node.updatedAt = new Date().toISOString();
			schedulePersist();
			emitUpdated('attach-doc');
		}
		return node;
	}

	async function detachDoc(nodeId, docKey) {
		let store = await ensureLoaded();
		let node = store.nodes.find(n => n.id === nodeId);
		if (!node) return null;
		let prevLen = node.docs.length;
		node.docs = node.docs.filter(d => d.key !== docKey);
		if (node.docs.length !== prevLen) {
			node.updatedAt = new Date().toISOString();
			schedulePersist();
			emitUpdated('detach-doc');
		}
		return node;
	}

	async function deleteNode(id, deleteSubtree = true) {
		let store = await ensureLoaded();
		let target = store.nodes.find(n => n.id === id);
		if (!target) return [];
		recordUndoSnapshot();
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
		schedulePersist();
		emitUpdated('delete');
		return [...removeIDs];
	}

	async function autoLayout(measuredSizes = null) {
		let store = await ensureLoaded();
		if (!store.nodes.length) return;
		recordUndoSnapshot();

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

		let roots = childrenMap.get(null) || [];
		let totalAllH = 0;
		for (let i = 0; i < roots.length; i++) {
			if (i > 0) totalAllH += LAYOUT_TREE_GAP;
			totalAllH += measureHeight(roots[i]);
		}
		let cursorY = -totalAllH / 2;
		for (let i = 0; i < roots.length; i++) {
			let r = roots[i];
			let rh = subtreeHeight.get(r.id) || DEFAULT_NODE_H;
			placeSubtree(r, -280, cursorY);
			cursorY += rh + LAYOUT_TREE_GAP;
		}

		schedulePersist(150);
		emitUpdated('layout');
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
		let dir = PathUtils.parent(filePath);
		await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
		let tmpPath = `${filePath}.tmp`;
		await IOUtils.writeUTF8(tmpPath, JSON.stringify(payload, null, 2));
		await IOUtils.move(tmpPath, filePath);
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

	async function archiveExpired({ days = null, reason = 'manual-expired', dryRun = false } = {}) {
		let store = await ensureLoaded();
		return archiveExpiredInternal(store, { days, reason, dryRun, emit: true });
	}

	async function archiveCompleted({ dryRun = false } = {}) {
		let store = await ensureLoaded();
		let ids = new Set(store.nodes.filter(n => n.status === 'done').map(n => n.id));
		return archiveNodesInternal(store, ids, { reason: 'manual-done', dryRun, emit: true });
	}

	async function archiveNode(id, { includeSubtree = true, dryRun = false } = {}) {
		let store = await ensureLoaded();
		let target = store.nodes.find(n => n.id === id);
		if (!target) return { ok: true, count: 0, archivedIds: [], dates: [], files: [], byDate: {} };
		let ids = new Set([target.id]);
		if (includeSubtree) {
			for (let cid of getDescendantIDs(target.id)) ids.add(cid);
		}
		return archiveNodesInternal(store, ids, { reason: 'manual-node', dryRun, emit: true });
	}

	async function restoreArchived(dateStr, nodeId = null, measuredSizes = null) {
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

		recordUndoSnapshot();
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
			store.nodes.push(clean);
			existingIds.add(clean.id);
			restored.push(clean);
		}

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
		return { ok: true, restored, count: restored.length, date: dateStr };
	}

	async function updateSettings(patch = {}) {
		let store = await ensureLoaded();
		let next = normalizeSettings({ ...(store.settings || {}), ...patch });
		store.settings = next;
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
		return { settings: next, autoResult };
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

	function init() {
		if (_initialized) return;
		_initialized = true;
		void ensureLoaded();
		// Periodically sweep newly >3-day-expired plans every 30 minutes
		if (_archiveCheckTimer) clearInterval(_archiveCheckTimer);
		_archiveCheckTimer = setInterval(() => {
			if (!_store || _store.settings?.autoArchiveEnabled === false) return;
			void archiveExpiredInternal(_store, {
				days: _store.settings?.autoArchiveDays || DEFAULT_AUTO_ARCHIVE_DAYS,
				reason: 'auto-expired',
				emit: true,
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
