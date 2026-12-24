import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PLAN_ROOT = process.env.ZMIND_PLAN_DIR
	|| path.join(os.homedir(), 'Zotero', 'mind-plan');

const VALID_STATUSES = new Set(['todo', 'in_progress', 'done', 'paused']);
const VALID_KINDS = new Set(['plan', 'deliverable', 'criterion']);
const DEFAULT_NODE_W = 268;
const DEFAULT_NODE_H = 104;
const LAYOUT_H_GAP = 88;
const LAYOUT_V_GAP = 28;
const LAYOUT_BRANCH_GAP = 44;
const LAYOUT_TREE_GAP = 80;

export function normalizeKind(raw) {
	const k = String(raw || 'plan').trim().toLowerCase();
	if (k === 'output' || k === 'artifact' || k === 'deliverable' || k === '产物') return 'deliverable';
	if (k === 'dod' || k === 'standard' || k === 'acceptance' || k === 'criteria' || k === 'criterion' || k === '标准') return 'criterion';
	return VALID_KINDS.has(k) ? k : 'plan';
}

function estimateNodeSizeLocal(node) {
	const title = String(node?.title || '');
	let textPx = 0;
	for (const ch of title) textPx += ch.charCodeAt(0) > 127 ? 13.5 : 7.5;
	const kindPad = (node?.kind === 'deliverable' || node?.kind === 'criterion') ? 46 : 0;
	const cardW = Math.min(500, Math.max(176, textPx + 66 + kindPad));
	const titleLines = Math.max(1, Math.ceil((textPx + kindPad) / 410));
	const cardH = titleLines * 21 + 22;
	const chips = [];
	if (node?.schedule?.date) chips.push(148);
	if (node?.deliverable) chips.push(Math.min(280, 74 + Math.min(22, node.deliverable.length) * 10));
	if (node?.criteria) chips.push(Math.min(280, 74 + Math.min(22, node.criteria.length) * 10));
	for (const d of (node?.docs || [])) chips.push(Math.min(208, 62 + Math.min(18, String(d.title || '').length) * 9.5));
	const shelfW = Math.min(460, Math.max(176, cardW));
	let shelfRows = 1;
	let maxRowW = 0;
	if (chips.length) {
		let curW = 0;
		for (const cw of chips) {
			if (curW > 0 && curW + 5 + cw > shelfW) {
				if (curW > maxRowW) maxRowW = curW;
				shelfRows++;
				curW = cw;
			}
			else curW = curW > 0 ? (curW + 5 + cw) : cw;
		}
		if (curW > maxRowW) maxRowW = curW;
	}
	return {
		w: Math.round(Math.max(cardW, maxRowW)),
		h: Math.round(cardH + 6 + shelfRows * 27 + 8),
	};
}

export function getPlanPath() {
	return path.join(DEFAULT_PLAN_ROOT, 'plans.json');
}

export function getArchiveDir() {
	return path.join(DEFAULT_PLAN_ROOT, 'archive');
}

export function getArchiveIndexPath() {
	return path.join(getArchiveDir(), 'index.json');
}

export function getArchiveDayPath(dateStr) {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
	if (!m) {
		const fb = formatLocalDate(new Date());
		const fm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fb);
		return path.join(getArchiveDir(), fm[1], fm[2], `${fb}.json`);
	}
	return path.join(getArchiveDir(), m[1], m[2], `${m[1]}-${m[2]}-${m[3]}.json`);
}

function normalizeSettingsLocal(raw) {
	const s = raw && typeof raw === 'object' ? raw : {};
	const days = Number(s.autoArchiveDays);
	return {
		autoArchiveEnabled: s.autoArchiveEnabled !== false,
		autoArchiveDays: Number.isFinite(days) && days >= 1 && days <= 365 ? Math.round(days) : 3,
	};
}

function makeNodeID() {
	return `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function pad2(n) {
	return n < 10 ? `0${n}` : String(n);
}

export function formatLocalDate(d) {
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatLocalTime(d) {
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function normalizeSchedule(raw) {
	if (!raw || typeof raw !== 'object') {
		return { date: '', startTime: '', endTime: '', endDate: '' };
	}
	const date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date.trim()) ? raw.date.trim() : '';
	let endDate = typeof raw.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.endDate.trim()) ? raw.endDate.trim() : '';
	const startTime = typeof raw.startTime === 'string' && /^\d{2}:\d{2}$/.test(raw.startTime.trim()) ? raw.startTime.trim() : '';
	const endTime = typeof raw.endTime === 'string' && /^\d{2}:\d{2}$/.test(raw.endTime.trim()) ? raw.endTime.trim() : '';
	if (endDate && date && endDate < date) endDate = date;
	return { date, startTime, endTime, endDate };
}

export function buildPresetSchedule(preset) {
	const p = String(preset || '').trim().toLowerCase();
	const now = new Date();
	if (p === 'now1h' || p === 'now') {
		const end = new Date(now.getTime() + 60 * 60 * 1000);
		const d1 = formatLocalDate(now);
		const d2 = formatLocalDate(end);
		return { date: d1, endDate: d2 !== d1 ? d2 : '', startTime: formatLocalTime(now), endTime: formatLocalTime(end) };
	}
	if (p === 'today') {
		return { date: formatLocalDate(now), endDate: '', startTime: '', endTime: '' };
	}
	if (p === 'tomorrow') {
		const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
		return { date: formatLocalDate(d), endDate: '', startTime: '09:00', endTime: '18:00' };
	}
	if (p === 'weekend') {
		const day = now.getDay();
		const daysToSat = (6 - day + 7) % 7;
		const sat = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysToSat);
		const sun = new Date(sat.getFullYear(), sat.getMonth(), sat.getDate() + 1);
		return { date: formatLocalDate(sat), endDate: formatLocalDate(sun), startTime: '09:00', endTime: '21:00' };
	}
	throw new Error(`Unknown schedule preset "${preset}". Valid: now1h, today, tomorrow, weekend`);
}

function normalizeDocs(raw) {
	if (!Array.isArray(raw)) return [];
	const seen = new Set();
	const out = [];
	for (const d of raw) {
		if (!d || typeof d !== 'object') continue;
		const key = String(d.key || '').trim();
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

export function loadPlanFile() {
	const filePath = getPlanPath();
	try {
		if (fs.existsSync(filePath)) {
			const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
			const nodes = Array.isArray(parsed.nodes) ? parsed.nodes.filter(n => n && n.id) : [];
			return {
				version: 1,
				updatedAt: parsed.updatedAt || new Date().toISOString(),
				viewport: parsed.viewport || { x: 0, y: 0, zoom: 1 },
				settings: normalizeSettingsLocal(parsed.settings),
				nodes,
			};
		}
	}
	catch (_) {}
	return {
		version: 1,
		updatedAt: new Date().toISOString(),
		viewport: { x: 0, y: 0, zoom: 1 },
		settings: normalizeSettingsLocal(null),
		nodes: [],
	};
}

export function savePlanFile(store) {
	fs.mkdirSync(DEFAULT_PLAN_ROOT, { recursive: true });
	const filePath = getPlanPath();
	store.updatedAt = new Date().toISOString();
	const tmpPath = `${filePath}.tmp`;
	fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
	fs.renameSync(tmpPath, filePath);
	return store;
}

// ---- Time Evaluation (mirrors mindPlan.js) ----

function parseLocalDateTime(dateStr, timeStr, endOfMinute = false) {
	if (!dateStr) return null;
	const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
	if (!dm) return null;
	const y = parseInt(dm[1], 10);
	const mo = parseInt(dm[2], 10) - 1;
	const day = parseInt(dm[3], 10);
	let hh = 0;
	let mm = 0;
	if (timeStr) {
		const tm = /^(\d{2}):(\d{2})$/.exec(timeStr);
		if (tm) {
			hh = parseInt(tm[1], 10);
			mm = parseInt(tm[2], 10);
		}
	}
	return new Date(y, mo, day, hh, mm, endOfMinute ? 59 : 0, endOfMinute ? 999 : 0).getTime();
}

function formatDurationCompact(ms) {
	const absMin = Math.max(1, Math.round(Math.abs(ms) / 60000));
	if (absMin < 60) return `${absMin}m`;
	const hours = Math.floor(absMin / 60);
	const mins = absMin % 60;
	if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
	const days = Math.floor(hours / 24);
	const remH = hours % 24;
	return remH > 0 ? `${days}天${remH}h` : `${days}天`;
}

function formatShortDateLabel(dateStr, nowDate) {
	if (!dateStr) return '';
	const todayStr = formatLocalDate(nowDate);
	const tom = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1);
	const yes = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1);
	if (dateStr === todayStr) return '今天';
	if (dateStr === formatLocalDate(tom)) return '明天';
	if (dateStr === formatLocalDate(yes)) return '昨天';
	const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
	if (!dm) return dateStr;
	const y = parseInt(dm[1], 10);
	const m = parseInt(dm[2], 10);
	const d = parseInt(dm[3], 10);
	return y !== nowDate.getFullYear() ? `${y}/${m}/${d}` : `${pad2(m)}-${pad2(d)}`;
}

export function evaluateNodeTime(node, nowMs = Date.now()) {
	const sched = node?.schedule || {};
	const date = sched.date || '';
	const endDate = sched.endDate && sched.endDate >= date ? sched.endDate : '';
	const startTime = sched.startTime || '';
	const endTime = sched.endTime || '';
	const nowDate = new Date(nowMs);
	const hasSchedule = !!date;
	let startMs = null;
	let endMs = null;
	let rangeLabel = '';

	if (hasSchedule) {
		const effEndDate = endDate || date;
		const startDayLbl = formatShortDateLabel(date, nowDate);
		const endDayLbl = endDate && endDate !== date ? formatShortDateLabel(endDate, nowDate) : '';
		if (startTime && endTime) {
			startMs = parseLocalDateTime(date, startTime, false);
			endMs = parseLocalDateTime(effEndDate, endTime, true);
			if (endMs !== null && startMs !== null && endMs < startMs && !endDate) endMs += 24 * 3600 * 1000;
			rangeLabel = endDayLbl ? `${startDayLbl} ${startTime} → ${endDayLbl} ${endTime}` : `${startDayLbl} ${startTime}–${endTime}`;
		}
		else if (endTime) {
			startMs = parseLocalDateTime(date, '00:00', false);
			endMs = parseLocalDateTime(effEndDate, endTime, true);
			rangeLabel = endDayLbl ? `${startDayLbl} → ${endDayLbl} ${endTime} 截止` : `${startDayLbl} ${endTime} 截止`;
		}
		else if (startTime) {
			startMs = parseLocalDateTime(date, startTime, false);
			endMs = parseLocalDateTime(effEndDate, '23:59', true);
			rangeLabel = endDayLbl ? `${startDayLbl} ${startTime} → ${endDayLbl}` : `${startDayLbl} ${startTime} 开始`;
		}
		else {
			startMs = parseLocalDateTime(date, '00:00', false);
			endMs = parseLocalDateTime(effEndDate, '23:59', true);
			rangeLabel = endDayLbl ? `${startDayLbl} → ${endDayLbl}` : `${startDayLbl} 全天`;
		}
	}

	const status = node?.status || 'todo';
	const isDone = status === 'done';
	const isPaused = status === 'paused';
	const isOverdue = !isDone && !isPaused && endMs !== null && nowMs > endMs;
	const isActiveNow = !isDone && !isPaused && !isOverdue && startMs !== null && endMs !== null && nowMs >= startMs && nowMs <= endMs;

	let effectiveState = status;
	if (isDone) effectiveState = 'done';
	else if (isOverdue) effectiveState = 'overdue';
	else if (isActiveNow) effectiveState = 'active-now';
	else if (isPaused) effectiveState = 'paused';
	else if (status === 'in_progress') effectiveState = 'in_progress';
	else effectiveState = 'todo';

	let progress = null;
	let badgeText = '';
	if (isDone) badgeText = '已完成';
	else if (isOverdue) badgeText = `已逾期 · 超 ${formatDurationCompact(nowMs - endMs)}`;
	else if (isActiveNow) {
		progress = Math.max(0, Math.min(1, (nowMs - startMs) / Math.max(1, endMs - startMs)));
		badgeText = `进行中 · 剩 ${formatDurationCompact(Math.max(0, endMs - nowMs))}`;
	}
	else if (hasSchedule && startMs !== null && startMs > nowMs) {
		const rem = startMs - nowMs;
		badgeText = rem <= 24 * 3600 * 1000 ? `${formatDurationCompact(rem)}后` : `${Math.ceil(rem / (24 * 3600 * 1000))}天后`;
	}

	return { effectiveState, isActiveNow, isOverdue, hasSchedule, startMs, endMs, progress, rangeLabel, badgeText };
}

function getChildren(store, parentId) {
	return store.nodes
		.filter(n => (n.parentId || null) === (parentId || null))
		.sort((a, b) => (a.order - b.order) || (a.y - b.y));
}

function getDescendantIDs(store, rootId) {
	const byParent = new Map();
	for (const n of store.nodes) {
		const p = n.parentId || null;
		if (!byParent.has(p)) byParent.set(p, []);
		byParent.get(p).push(n.id);
	}
	const visited = new Set();
	const stack = [...(byParent.get(rootId) || [])];
	while (stack.length) {
		const cur = stack.pop();
		if (visited.has(cur)) continue;
		visited.add(cur);
		const kids = byParent.get(cur);
		if (kids) stack.push(...kids);
	}
	return visited;
}

export function resolvePlanNodeRef(store, ref) {
	const q = String(ref || '').trim();
	if (!q) throw new Error('Plan node ID or title is required.');
	let exact = store.nodes.find(n => n.id === q);
	if (exact) return exact;
	const ql = q.toLowerCase();
	const byPrefix = store.nodes.filter(n => n.id.toLowerCase().startsWith(ql));
	if (byPrefix.length === 1) return byPrefix[0];
	const byExactTitle = store.nodes.filter(n => (n.title || '').toLowerCase() === ql);
	if (byExactTitle.length === 1) return byExactTitle[0];
	const bySubTitle = store.nodes.filter(n => (n.title || '').toLowerCase().includes(ql));
	if (bySubTitle.length === 1) return bySubTitle[0];
	if (bySubTitle.length > 1) {
		throw new Error(`Ambiguous plan reference "${q}" matched ${bySubTitle.length} nodes: ${bySubTitle.map(n => `[${n.id}] ${n.title}`).join(', ')}`);
	}
	throw new Error(`Plan node not found: "${q}"`);
}

function enrichNode(store, node, nowMs = Date.now()) {
	const desc = getDescendantIDs(store, node.id);
	let done = 0;
	for (const n of store.nodes) {
		if (desc.has(n.id) && n.status === 'done') done++;
	}
	return {
		...node,
		time: evaluateNodeTime(node, nowMs),
		subtreeProgress: { total: desc.size, done },
	};
}

export function getPlanSummaryLocal(store = null, nowMs = Date.now()) {
	const s = store || loadPlanFile();
	const counts = { total: s.nodes.length, done: 0, activeNow: 0, overdue: 0, inProgress: 0, todo: 0, paused: 0, deliverables: 0, criteria: 0 };
	for (const n of s.nodes) {
		if (n.kind === 'deliverable') counts.deliverables++;
		else if (n.kind === 'criterion') counts.criteria++;
		const ev = evaluateNodeTime(n, nowMs);
		if (ev.effectiveState === 'done') counts.done++;
		else if (ev.effectiveState === 'overdue') counts.overdue++;
		else if (ev.effectiveState === 'active-now') counts.activeNow++;
		else if (ev.effectiveState === 'in_progress') counts.inProgress++;
		else if (ev.effectiveState === 'paused') counts.paused++;
		else counts.todo++;
	}
	return counts;
}

export function listPlansLocal({ status = '', kind = '', query = '', parent = '', doc = '' } = {}) {
	const store = loadPlanFile();
	const nowMs = Date.now();
	const summary = getPlanSummaryLocal(store, nowMs);
	let parentIdFilter = null;
	if (parent) {
		parentIdFilter = parent === 'root' ? null : resolvePlanNodeRef(store, parent).id;
	}
	const q = String(query || '').trim().toLowerCase();
	const st = String(status || '').trim().toLowerCase();
	const normKind = kind ? normalizeKind(kind) : '';
	const docKey = String(doc || '').trim();

	const enriched = store.nodes.map(n => enrichNode(store, n, nowMs)).filter((n) => {
		if (parent && (n.parentId || null) !== parentIdFilter) return false;
		if (st && n.time.effectiveState !== st && n.status !== st) return false;
		if (normKind && (n.kind || 'plan') !== normKind) return false;
		if (docKey && !(n.docs || []).some(d => d.key === docKey)) return false;
		if (q) {
			const hit = (n.title || '').toLowerCase().includes(q)
				|| (n.note || '').toLowerCase().includes(q)
				|| (n.deliverable || '').toLowerCase().includes(q)
				|| (n.criteria || '').toLowerCase().includes(q)
				|| (n.docs || []).some(d => (d.title || '').toLowerCase().includes(q));
			if (!hit) return false;
		}
		return true;
	});
	return { ok: true, planPath: getPlanPath(), updatedAt: store.updatedAt, summary, nodes: enriched };
}

export function getPlanLocal(ref) {
	const store = loadPlanFile();
	const nowMs = Date.now();
	const node = resolvePlanNodeRef(store, ref);
	const parent = node.parentId ? store.nodes.find(n => n.id === node.parentId) : null;
	const children = getChildren(store, node.id).map(c => enrichNode(store, c, nowMs));
	return {
		ok: true,
		planPath: getPlanPath(),
		node: enrichNode(store, node, nowMs),
		parent: parent ? enrichNode(store, parent, nowMs) : null,
		children,
	};
}

function avoidCollisionsLocal(store, x, y, candW = 220, candH = 82, ignoreIds = null) {
	let curY = Math.round(y);
	for (let iter = 0; iter < 30; iter++) {
		let hitBottom = null;
		for (const n of store.nodes) {
			if (ignoreIds && ignoreIds.has(n.id)) continue;
			const overlapX = x < (n.x + DEFAULT_NODE_W + 24) && (x + candW + 24) > n.x;
			const overlapY = curY < (n.y + DEFAULT_NODE_H + 22) && (curY + candH + 22) > n.y;
			if (overlapX && overlapY) {
				const nextBottom = n.y + DEFAULT_NODE_H + LAYOUT_V_GAP;
				if (hitBottom === null || nextBottom > hitBottom) hitBottom = nextBottom;
			}
		}
		if (hitBottom === null) break;
		curY = Math.round(hitBottom);
	}
	return { x: Math.round(x), y: curY };
}

function computeNextPosLocal(store, parentId) {
	if (parentId) {
		const parent = store.nodes.find(n => n.id === parentId);
		if (parent) {
			const siblings = getChildren(store, parentId);
			const x = Math.round(parent.x + DEFAULT_NODE_W + LAYOUT_H_GAP);
			let y = parent.y;
			if (siblings.length) {
				let maxBottom = -Infinity;
				for (const s of siblings) {
					const subIds = [s.id, ...getDescendantIDs(store, s.id)];
					for (const sid of subIds) {
						const sn = store.nodes.find(item => item.id === sid);
						if (sn && sn.y + DEFAULT_NODE_H > maxBottom) maxBottom = sn.y + DEFAULT_NODE_H;
					}
				}
				y = Math.round(maxBottom + LAYOUT_V_GAP);
			}
			return avoidCollisionsLocal(store, x, y);
		}
	}
	const roots = getChildren(store, null);
	if (!roots.length) return { x: -240, y: -60 };
	const maxY = Math.max(...store.nodes.map(n => n.y + DEFAULT_NODE_H));
	const minRootX = Math.min(...roots.map(r => r.x));
	return avoidCollisionsLocal(store, minRootX, maxY + LAYOUT_TREE_GAP);
}

export function createPlanLocal({ title, kind = 'plan', parent = null, note = '', deliverable = '', criteria = '', status = 'todo', schedule = null, docs = [], x = null, y = null }) {
	const store = loadPlanFile();
	const pId = parent ? resolvePlanNodeRef(store, parent).id : null;
	if (pId) {
		const pNode = store.nodes.find(n => n.id === pId);
		if (pNode && pNode.collapsed) pNode.collapsed = false;
	}
	const siblings = getChildren(store, pId);
	const nextOrder = siblings.length ? Math.max(...siblings.map(s => s.order || 0)) + 1 : 0;
	const hasExplicit = x !== null && x !== undefined && y !== null && y !== undefined
		&& Number.isFinite(Number(x)) && Number.isFinite(Number(y));
	const pos = hasExplicit ? { x: Math.round(Number(x)), y: Math.round(Number(y)) } : computeNextPosLocal(store, pId);
	const nowIso = new Date().toISOString();
	const cleanStatus = VALID_STATUSES.has(status) ? status : 'todo';
	const node = {
		id: makeNodeID(),
		parentId: pId,
		kind: normalizeKind(kind),
		title: String(title || '').trim() || '未命名计划',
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
	savePlanFile(store);
	return { ok: true, node: enrichNode(store, node) };
}

export function updatePlanLocal(ref, patch = {}) {
	const store = loadPlanFile();
	const node = resolvePlanNodeRef(store, ref);
	if (patch.title !== undefined) node.title = String(patch.title).trim() || '未命名计划';
	if (patch.kind !== undefined) node.kind = normalizeKind(patch.kind);
	if (patch.note !== undefined) node.note = String(patch.note);
	if (patch.deliverable !== undefined) node.deliverable = String(patch.deliverable || '').trim();
	if (patch.criteria !== undefined) node.criteria = String(patch.criteria || '').trim();
	if (patch.status !== undefined) {
		if (!VALID_STATUSES.has(patch.status)) {
			throw new Error(`Invalid status "${patch.status}". Valid: todo, in_progress, done, paused`);
		}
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
	if (patch.schedule !== undefined) node.schedule = normalizeSchedule(patch.schedule);
	if (patch.collapsed !== undefined) node.collapsed = Boolean(patch.collapsed);
	if (patch.x !== undefined && patch.x !== null && Number.isFinite(Number(patch.x))) node.x = Math.round(Number(patch.x));
	if (patch.y !== undefined && patch.y !== null && Number.isFinite(Number(patch.y))) node.y = Math.round(Number(patch.y));
	node.updatedAt = new Date().toISOString();
	savePlanFile(store);
	return { ok: true, node: enrichNode(store, node) };
}

export function togglePlanDoneLocal(ref) {
	const store = loadPlanFile();
	const node = resolvePlanNodeRef(store, ref);
	const nextStatus = node.status === 'done'
		? (VALID_STATUSES.has(node.prevStatus) && node.prevStatus !== 'done' ? node.prevStatus : 'todo')
		: 'done';
	return updatePlanLocal(node.id, { status: nextStatus });
}

export function movePlanLocal(ref, { parent = null, root = false, autoPosition = true } = {}) {
	const store = loadPlanFile();
	const node = resolvePlanNodeRef(store, ref);
	const nextParentId = root ? null : (parent ? resolvePlanNodeRef(store, parent).id : null);
	if (nextParentId === node.id) throw new Error('Cannot set a plan node as its own parent.');
	const desc = getDescendantIDs(store, node.id);
	if (nextParentId && desc.has(nextParentId)) throw new Error('Cannot move a plan node under its own descendant.');

	const existingSiblings = getChildren(store, nextParentId).filter(s => s.id !== node.id);
	node.parentId = nextParentId;
	node.order = existingSiblings.length ? Math.max(...existingSiblings.map(s => s.order || 0)) + 1 : 0;
	if (nextParentId) {
		const p = store.nodes.find(n => n.id === nextParentId);
		if (p && p.collapsed) p.collapsed = false;
	}
	if (autoPosition && nextParentId) {
		const pos = computeNextPosLocal(store, nextParentId);
		const dx = pos.x - node.x;
		const dy = pos.y - node.y;
		node.x = pos.x;
		node.y = pos.y;
		for (const n of store.nodes) {
			if (desc.has(n.id)) {
				n.x += dx;
				n.y += dy;
			}
		}
	}
	node.updatedAt = new Date().toISOString();
	savePlanFile(store);
	return { ok: true, node: enrichNode(store, node) };
}

export function deletePlanLocal(ref, { keepChildren = false } = {}) {
	const store = loadPlanFile();
	const node = resolvePlanNodeRef(store, ref);
	const removeIDs = new Set([node.id]);
	if (!keepChildren) {
		for (const cid of getDescendantIDs(store, node.id)) removeIDs.add(cid);
	}
	else {
		for (const n of store.nodes) {
			if (n.parentId === node.id) n.parentId = node.parentId || null;
		}
	}
	store.nodes = store.nodes.filter(n => !removeIDs.has(n.id));
	savePlanFile(store);
	return { ok: true, deletedIds: [...removeIDs], count: removeIDs.size };
}

export function attachPlanDocsLocal(ref, docs = []) {
	const store = loadPlanFile();
	const node = resolvePlanNodeRef(store, ref);
	if (!Array.isArray(node.docs)) node.docs = [];
	const added = [];
	for (const d of docs) {
		const key = String(d?.key || d || '').trim();
		if (!key) continue;
		if (!node.docs.some(x => x.key === key)) {
			const rec = {
				key,
				title: String(d?.title || key),
				format: String(d?.format || 'DOC'),
				path: String(d?.path || ''),
			};
			node.docs.push(rec);
			added.push(rec);
		}
	}
	node.updatedAt = new Date().toISOString();
	savePlanFile(store);
	return { ok: true, added, node: enrichNode(store, node) };
}

export function detachPlanDocLocal(ref, docKey) {
	const store = loadPlanFile();
	const node = resolvePlanNodeRef(store, ref);
	const prev = (node.docs || []).length;
	node.docs = (node.docs || []).filter(d => d.key !== docKey);
	node.updatedAt = new Date().toISOString();
	savePlanFile(store);
	return { ok: true, removed: prev !== node.docs.length, node: enrichNode(store, node) };
}

export function autoLayoutLocal() {
	const store = loadPlanFile();
	if (!store.nodes.length) return { ok: true, count: 0 };
	const childrenMap = new Map();
	for (const n of store.nodes) {
		const p = n.parentId || null;
		if (!childrenMap.has(p)) childrenMap.set(p, []);
		childrenMap.get(p).push(n);
	}
	for (const list of childrenMap.values()) list.sort((a, b) => (a.order - b.order) || (a.y - b.y));
	const sizeMap = new Map(store.nodes.map(n => [n.id, estimateNodeSizeLocal(n)]));
	const getGap = (a, b) => {
		const aKids = !a.collapsed && (childrenMap.get(a.id)?.length > 0);
		const bKids = !b.collapsed && (childrenMap.get(b.id)?.length > 0);
		return (aKids || bKids) ? LAYOUT_BRANCH_GAP : LAYOUT_V_GAP;
	};
	const subtreeH = new Map();
	const measure = (node) => {
		const sz = sizeMap.get(node.id);
		const kids = node.collapsed ? [] : (childrenMap.get(node.id) || []);
		if (!kids.length) { subtreeH.set(node.id, sz.h); return sz.h; }
		let sum = 0;
		for (let i = 0; i < kids.length; i++) sum += (i > 0 ? getGap(kids[i - 1], kids[i]) : 0) + measure(kids[i]);
		const h = Math.max(sz.h, sum);
		subtreeH.set(node.id, h);
		return h;
	};
	const place = (node, x, topY) => {
		const sz = sizeMap.get(node.id);
		const totalH = subtreeH.get(node.id) || sz.h;
		const kids = node.collapsed ? [] : (childrenMap.get(node.id) || []);
		if (!kids.length) {
			node.x = Math.round(x);
			node.y = Math.round(topY + (totalH - sz.h) / 2);
			return;
		}
		let kidsH = 0;
		for (let i = 0; i < kids.length; i++) kidsH += (i > 0 ? getGap(kids[i - 1], kids[i]) : 0) + (subtreeH.get(kids[i].id) || DEFAULT_NODE_H);
		let curY = topY + (totalH - kidsH) / 2;
		const childX = Math.round(x + sz.w + LAYOUT_H_GAP);
		let firstMid = null;
		let lastMid = null;
		for (let i = 0; i < kids.length; i++) {
			const kid = kids[i];
			const kh = subtreeH.get(kid.id) || DEFAULT_NODE_H;
			place(kid, childX, curY);
			const kidSz = sizeMap.get(kid.id);
			const mid = kid.y + Math.min(46, kidSz.h) / 2;
			if (firstMid === null) firstMid = mid;
			lastMid = mid;
			if (i < kids.length - 1) curY += kh + getGap(kid, kids[i + 1]);
		}
		node.x = Math.round(x);
		const idealY = Math.round(((firstMid + lastMid) / 2) - Math.min(46, sz.h) / 2);
		node.y = Math.max(Math.round(topY), Math.min(Math.round(topY + totalH - sz.h), idealY));
	};
	const roots = childrenMap.get(null) || [];
	let allH = 0;
	for (let i = 0; i < roots.length; i++) allH += (i > 0 ? LAYOUT_TREE_GAP : 0) + measure(roots[i]);
	let curY = -allH / 2;
	for (const r of roots) {
		const rh = subtreeH.get(r.id) || DEFAULT_NODE_H;
		place(r, -280, curY);
		curY += rh + LAYOUT_TREE_GAP;
	}
	savePlanFile(store);
	return { ok: true, count: store.nodes.length };
}

// ---- Local Daily Archive Operations (archive/YYYY/MM/YYYY-MM-DD.json) ----

function writeJsonAtomicLocal(filePath, payload) {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
	fs.renameSync(tmp, filePath);
}

function readJsonSafeLocal(filePath) {
	try {
		if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
	}
	catch (_) {}
	return null;
}

function isValidDateStr(s) {
	return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.trim());
}

function resolveNodeArchiveDateLocal(node, nodeById, nowMs = Date.now()) {
	if (isValidDateStr(node?.schedule?.endDate)) return node.schedule.endDate.trim();
	if (isValidDateStr(node?.schedule?.date)) return node.schedule.date.trim();
	let cur = node?.parentId ? nodeById.get(node.parentId) : null;
	const seen = new Set([node?.id]);
	while (cur && !seen.has(cur.id)) {
		seen.add(cur.id);
		if (isValidDateStr(cur.schedule?.endDate)) return cur.schedule.endDate.trim();
		if (isValidDateStr(cur.schedule?.date)) return cur.schedule.date.trim();
		cur = cur.parentId ? nodeById.get(cur.parentId) : null;
	}
	for (const iso of [node?.completedAt, node?.updatedAt, node?.createdAt]) {
		if (typeof iso === 'string' && isValidDateStr(iso.slice(0, 10))) return iso.slice(0, 10);
	}
	return formatLocalDate(new Date(nowMs));
}

function buildAncestorsLocal(node, nodeById) {
	const chain = [];
	const seen = new Set([node.id]);
	let cur = node.parentId ? nodeById.get(node.parentId) : null;
	while (cur && !seen.has(cur.id)) {
		seen.add(cur.id);
		chain.unshift({ id: cur.id, title: cur.title || '未命名计划' });
		cur = cur.parentId ? nodeById.get(cur.parentId) : null;
	}
	return chain;
}

function isExpiredBeyondDaysLocal(node, days = 3, nowMs = Date.now()) {
	const ev = evaluateNodeTime(node, nowMs);
	if (!ev.hasSchedule || ev.endMs === null) return false;
	return (nowMs - ev.endMs) > Math.max(1, Number(days) || 3) * 24 * 3600 * 1000;
}

function collectExpiredIDsLocal(store, days = 3, nowMs = Date.now()) {
	if (!store.nodes.length) return new Set();
	const nodeById = new Map(store.nodes.map(n => [n.id, n]));
	const childrenMap = new Map();
	for (const n of store.nodes) {
		const p = n.parentId && nodeById.has(n.parentId) ? n.parentId : null;
		if (!childrenMap.has(p)) childrenMap.set(p, []);
		childrenMap.get(p).push(n);
	}
	const expiredDirect = new Set();
	const activeDirect = new Set();
	for (const n of store.nodes) {
		if (n.schedule?.date) {
			if (isExpiredBeyondDaysLocal(n, days, nowMs)) expiredDirect.add(n.id);
			else activeDirect.add(n.id);
		}
	}
	if (!expiredDirect.size) return new Set();
	const cache = new Map();
	const hasActiveDesc = (id, stack = new Set()) => {
		if (cache.has(id)) return cache.get(id);
		if (stack.has(id)) return false;
		stack.add(id);
		let res = false;
		for (const k of (childrenMap.get(id) || [])) {
			if (activeDirect.has(k.id) || hasActiveDesc(k.id, stack)) { res = true; break; }
		}
		cache.set(id, res);
		return res;
	};
	const ids = new Set(expiredDirect);
	let changed = true;
	while (changed) {
		changed = false;
		for (const n of store.nodes) {
			if (ids.has(n.id) || activeDirect.has(n.id)) continue;
			if (n.parentId && ids.has(n.parentId) && !hasActiveDesc(n.id)) {
				ids.add(n.id);
				changed = true;
			}
		}
	}
	return ids;
}

function scanArchiveDiskLocal() {
	const root = getArchiveDir();
	const days = [];
	if (!fs.existsSync(root)) return { version: 1, updatedAt: new Date().toISOString(), totalNodes: 0, days: [] };
	for (const yName of fs.readdirSync(root)) {
		if (!/^\d{4}$/.test(yName)) continue;
		const yp = path.join(root, yName);
		if (!fs.statSync(yp).isDirectory()) continue;
		for (const mName of fs.readdirSync(yp)) {
			if (!/^\d{2}$/.test(mName)) continue;
			const mp = path.join(yp, mName);
			if (!fs.statSync(mp).isDirectory()) continue;
			for (const fName of fs.readdirSync(mp)) {
				const dm = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(fName);
				if (!dm) continue;
				const parsed = readJsonSafeLocal(path.join(mp, fName));
				const list = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
				if (!list.length) continue;
				days.push({
					date: dm[1],
					year: yName,
					month: mName,
					count: list.length,
					doneCount: list.filter(n => n.status === 'done').length,
					overdueCount: list.filter(n => n.status !== 'done').length,
					updatedAt: parsed.updatedAt || new Date().toISOString(),
					relPath: `${yName}/${mName}/${fName}`,
				});
			}
		}
	}
	days.sort((a, b) => b.date.localeCompare(a.date));
	return { version: 1, updatedAt: new Date().toISOString(), totalNodes: days.reduce((a, d) => a + d.count, 0), days };
}

function updateArchiveIndexLocal(dayUpdates, removedDates = []) {
	const idxPath = getArchiveIndexPath();
	const cached = readJsonSafeLocal(idxPath);
	const base = (cached && Array.isArray(cached.days)) ? cached : scanArchiveDiskLocal();
	const map = new Map(base.days.map(d => [d.date, d]));
	for (const dt of removedDates) map.delete(dt);
	for (const e of dayUpdates) {
		if (e.count > 0) map.set(e.date, e);
		else map.delete(e.date);
	}
	const days = [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
	const next = { version: 1, updatedAt: new Date().toISOString(), totalNodes: days.reduce((a, d) => a + d.count, 0), days };
	writeJsonAtomicLocal(idxPath, next);
	return next;
}

export function archivePlansLocal({ mode = 'expired', days = null, ref = null, subtree = true, dryRun = false } = {}) {
	const store = loadPlanFile();
	const nowMs = Date.now();
	let targetIdSet;
	let reason = 'manual-expired';
	if (mode === 'done') {
		targetIdSet = new Set(store.nodes.filter(n => n.status === 'done').map(n => n.id));
		reason = 'manual-done';
	}
	else if (mode === 'node') {
		const target = resolvePlanNodeRef(store, ref);
		targetIdSet = new Set([target.id]);
		if (subtree) for (const cid of getDescendantIDs(store, target.id)) targetIdSet.add(cid);
		reason = 'manual-node';
	}
	else {
		const d = days ?? (store.settings?.autoArchiveDays || 3);
		targetIdSet = collectExpiredIDsLocal(store, d, nowMs);
		reason = 'manual-expired';
	}

	if (!targetIdSet.size) return { ok: true, count: 0, archivedIds: [], dates: [], files: [], byDate: {} };
	const nodeById = new Map(store.nodes.map(n => [n.id, n]));
	const targets = store.nodes.filter(n => targetIdSet.has(n.id));
	const nowIso = new Date(nowMs).toISOString();
	const byDateMap = new Map();
	for (const n of targets) {
		const archiveDate = resolveNodeArchiveDateLocal(n, nodeById, nowMs);
		const ancestors = buildAncestorsLocal(n, nodeById);
		const rec = {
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
	const dates = [...byDateMap.keys()].sort((a, b) => b.localeCompare(a));
	const byDate = {};
	for (const dt of dates) {
		byDate[dt] = byDateMap.get(dt).map(r => ({ id: r.id, title: r.title, status: r.status, kind: r.kind || 'plan' }));
	}
	if (dryRun) {
		return {
			ok: true,
			dryRun: true,
			count: targets.length,
			archivedIds: targets.map(t => t.id),
			dates,
			files: dates.map(dt => `${dt.slice(0, 4)}/${dt.slice(5, 7)}/${dt}.json`),
			byDate,
		};
	}

	const dayUpdates = [];
	const files = [];
	for (const dt of dates) {
		const fp = getArchiveDayPath(dt);
		const [year, month] = dt.split('-');
		const existing = readJsonSafeLocal(fp);
		const merged = new Map();
		for (const old of (Array.isArray(existing?.nodes) ? existing.nodes : [])) if (old?.id) merged.set(old.id, old);
		for (const rec of byDateMap.get(dt)) merged.set(rec.id, rec);
		const nodes = [...merged.values()].sort((a, b) => {
			const ta = a.schedule?.startTime || '99:99';
			const tb = b.schedule?.startTime || '99:99';
			return ta !== tb ? ta.localeCompare(tb) : String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
		});
		writeJsonAtomicLocal(fp, { version: 1, date: dt, year, month, updatedAt: nowIso, count: nodes.length, nodes });
		const relPath = `${year}/${month}/${dt}.json`;
		files.push(relPath);
		dayUpdates.push({
			date: dt,
			year,
			month,
			count: nodes.length,
			doneCount: nodes.filter(n => n.status === 'done').length,
			overdueCount: nodes.filter(n => n.status !== 'done').length,
			updatedAt: nowIso,
			relPath,
		});
	}
	updateArchiveIndexLocal(dayUpdates);

	for (const n of store.nodes) {
		if (targetIdSet.has(n.id)) continue;
		if (n.parentId && targetIdSet.has(n.parentId)) {
			let cur = nodeById.get(n.parentId);
			const seen = new Set([n.id]);
			while (cur && targetIdSet.has(cur.id) && !seen.has(cur.id)) {
				seen.add(cur.id);
				cur = cur.parentId ? nodeById.get(cur.parentId) : null;
			}
			n.parentId = cur && !targetIdSet.has(cur.id) ? cur.id : null;
		}
	}
	store.nodes = store.nodes.filter(n => !targetIdSet.has(n.id));
	savePlanFile(store);
	return { ok: true, count: targets.length, archivedIds: targets.map(t => t.id), dates, files, byDate };
}

export function listArchiveLocal({ year = '', month = '', date = '', rebuild = false } = {}) {
	if (date) {
		const fp = getArchiveDayPath(date);
		const parsed = readJsonSafeLocal(fp);
		const nodes = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
		const [y, m] = String(date).split('-');
		return {
			ok: true,
			archiveDir: getArchiveDir(),
			date,
			year: y || '',
			month: m || '',
			filePath: fp,
			relPath: `${y}/${m}/${date}.json`,
			updatedAt: parsed?.updatedAt || null,
			count: nodes.length,
			nodes,
		};
	}
	const idxPath = getArchiveIndexPath();
	let idx = !rebuild ? readJsonSafeLocal(idxPath) : null;
	if (!idx || !Array.isArray(idx.days)) {
		idx = scanArchiveDiskLocal();
		if (idx.days.length || fs.existsSync(getArchiveDir())) writeJsonAtomicLocal(idxPath, idx);
	}
	let days = idx.days || [];
	if (year) days = days.filter(d => d.year === String(year));
	if (month) {
		const mStr = String(month);
		days = days.filter(d => (mStr.includes('-') ? `${d.year}-${d.month}` === mStr : d.month === mStr.padStart(2, '0')));
	}
	return { ok: true, archiveDir: getArchiveDir(), totalNodes: days.reduce((a, d) => a + d.count, 0), days };
}

export function restoreArchiveLocal(dateStr, nodeId = null) {
	if (!isValidDateStr(dateStr)) throw new Error(`Invalid archive date: "${dateStr}"`);
	const fp = getArchiveDayPath(dateStr);
	const parsed = readJsonSafeLocal(fp);
	const list = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
	if (!list.length) return { ok: true, restored: [], count: 0, date: dateStr };
	const toRestore = nodeId ? list.filter(n => n.id === nodeId) : [...list];
	if (!toRestore.length) return { ok: true, restored: [], count: 0, date: dateStr };

	const store = loadPlanFile();
	const existingIds = new Set(store.nodes.map(n => n.id));
	const restored = [];
	const sorted = [...toRestore].sort((a, b) => (a.ancestors?.length || 0) - (b.ancestors?.length || 0));
	for (const raw of sorted) {
		if (existingIds.has(raw.id)) continue;
		const validParent = raw.parentId && existingIds.has(raw.parentId) ? raw.parentId : null;
		const pos = computeNextPosLocal(store, validParent);
		const clean = {
			id: raw.id,
			parentId: validParent,
			kind: normalizeKind(raw.kind),
			title: raw.title || '未命名计划',
			note: raw.note || '',
			deliverable: raw.deliverable || '',
			criteria: raw.criteria || '',
			status: VALID_STATUSES.has(raw.status) ? raw.status : 'todo',
			prevStatus: VALID_STATUSES.has(raw.prevStatus) && raw.prevStatus !== 'done' ? raw.prevStatus : 'todo',
			x: pos.x,
			y: pos.y,
			collapsed: false,
			schedule: normalizeSchedule(raw.schedule),
			docs: normalizeDocs(raw.docs),
			order: store.nodes.length,
			createdAt: raw.createdAt || new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			completedAt: raw.status === 'done' ? (raw.completedAt || new Date().toISOString()) : null,
		};
		store.nodes.push(clean);
		existingIds.add(clean.id);
		restored.push(clean);
	}
	savePlanFile(store);

	const restoreSet = new Set(toRestore.map(n => n.id));
	const remaining = list.filter(n => !restoreSet.has(n.id));
	const nowIso = new Date().toISOString();
	const [year, month] = dateStr.split('-');
	if (remaining.length) {
		writeJsonAtomicLocal(fp, { version: 1, date: dateStr, year, month, updatedAt: nowIso, count: remaining.length, nodes: remaining });
		updateArchiveIndexLocal([{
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
		try { fs.unlinkSync(fp); } catch (_) {}
		updateArchiveIndexLocal([], [dateStr]);
	}
	return { ok: true, restored, count: restored.length, date: dateStr };
}

export function updatePlanSettingsLocal(patch = {}) {
	const store = loadPlanFile();
	store.settings = normalizeSettingsLocal({ ...(store.settings || {}), ...patch });
	savePlanFile(store);
	let autoResult = null;
	if (store.settings.autoArchiveEnabled) {
		autoResult = archivePlansLocal({ mode: 'expired', days: store.settings.autoArchiveDays });
	}
	return { ok: true, settings: store.settings, autoResult };
}
