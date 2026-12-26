import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PLAN_ROOT = process.env.ZMIND_PLAN_DIR
	|| path.join(os.homedir(), 'Zotero', 'mind-plan');

const VALID_STATUSES = new Set(['todo', 'in_progress', 'done', 'paused']);
const VALID_KINDS = new Set(['plan', 'deliverable', 'criterion']);
const VALID_HUMAN_GATES = new Set(['', 'reading', 'annotate', 'review', 'spaced']);

export function normalizeHumanGate(raw) {
	if (raw === null || raw === undefined || raw === false) return '';
	const g = String(raw).trim().toLowerCase();
	if (!g || g === 'none' || g === 'off' || g === 'false' || g === '0' || g === 'clear') return '';
	if (g === 'read' || g === 'reading' || g === 'pdf' || g === 'doc' || g === '阅读' || g === '待阅读' || g === '待我阅读') return 'reading';
	if (g === 'annotate' || g === 'annotation' || g === 'comment' || g === 'mark' || g === '批注' || g === '待批注' || g === '待我批注') return 'annotate';
	if (g === 'review' || g === 'approve' || g === 'confirm' || g === 'check' || g === 'human' || g === '审阅' || g === '待审阅' || g === '确认' || g === '待确认' || g === '待我确认' || g === '人工') return 'review';
	if (g === 'spaced' || g === 'srs' || g === 'ebbinghaus' || g === 'memory' || g === '复习' || g === '待复习' || g === '待我复习' || g === '艾宾浩斯') return 'spaced';
	return VALID_HUMAN_GATES.has(g) ? g : '';
}

export function humanGateLabel(gate) {
	if (gate === 'reading') return '待我阅读';
	if (gate === 'annotate') return '待我批注';
	if (gate === 'review') return '待我确认';
	if (gate === 'spaced') return '待复习';
	return '';
}
const DEFAULT_NODE_W = 268;
const DEFAULT_NODE_H = 104;
const LAYOUT_H_GAP = 88;
const LAYOUT_V_GAP = 28;
const LAYOUT_BRANCH_GAP = 44;
const LAYOUT_TREE_GAP = 80;
const LAYOUT_TREE_H_GAP = 180;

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
	const humanPad = node?.humanGate ? 72 : 0;
	const cardW = Math.min(500, Math.max(176, textPx + 66 + kindPad + humanPad));
	const titleLines = Math.max(1, Math.ceil((textPx + kindPad) / 410));
	const cardH = titleLines * 21 + 22;
	const chips = [];
	if (node?.schedule?.date) chips.push(148);
	if (node?.worktree) chips.push(Math.min(168, 34 + node.worktree.length * 7.5));
	if (node?.parallelGroup) chips.push(Math.min(168, 34 + node.parallelGroup.length * 8.5));
	if (Array.isArray(node?.dependsOn) && node.dependsOn.length) chips.push(106);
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

const LOCK_STALE_MS = 15000;
const LOCK_TIMEOUT_MS = 5000;
const MAX_OP_LOG_BYTES = 2 * 1024 * 1024;
let _lockDepth = 0;

function sleepSync(ms) {
	try {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
	}
	catch (_) {
		const end = Date.now() + ms;
		while (Date.now() < end) {}
	}
}

function isPidAlive(pid) {
	if (!pid || !Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
	try {
		process.kill(Number(pid), 0);
		return true;
	}
	catch (e) {
		return e?.code === 'EPERM';
	}
}

export function withPlanFileLock(fn, actor = 'cli') {
	if (_lockDepth > 0) {
		return fn();
	}
	fs.mkdirSync(DEFAULT_PLAN_ROOT, { recursive: true });
	const lockDir = path.join(DEFAULT_PLAN_ROOT, '.lock');
	const ownerPath = path.join(lockDir, 'owner.json');
	const deadline = Date.now() + LOCK_TIMEOUT_MS;
	let acquired = false;

	while (Date.now() < deadline) {
		try {
			fs.mkdirSync(lockDir);
			acquired = true;
			try {
				fs.writeFileSync(ownerPath, JSON.stringify({
					pid: process.pid,
					host: os.hostname(),
					actor: String(actor || 'cli'),
					createdAt: Date.now(),
				}), 'utf8');
			}
			catch (_) {}
			break;
		}
		catch (err) {
			if (err?.code !== 'EEXIST') throw err;
			// Check stale lock (>15s and dead PID)
			try {
				let stale = false;
				if (fs.existsSync(ownerPath)) {
					const info = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
					const age = Date.now() - Number(info?.createdAt || 0);
					if (age > LOCK_STALE_MS && (!info?.pid || !isPidAlive(info.pid))) {
						stale = true;
					}
				}
				else if (fs.existsSync(lockDir)) {
					const stat = fs.statSync(lockDir);
					if ((Date.now() - stat.mtimeMs) > LOCK_STALE_MS) stale = true;
				}
				if (stale) {
					fs.rmSync(lockDir, { recursive: true, force: true });
					continue;
				}
			}
			catch (_) {}
			sleepSync(25 + Math.floor(Math.random() * 35));
		}
	}

	if (!acquired) {
		throw new Error(`Timed out waiting for plan file lock at ${lockDir} (${LOCK_TIMEOUT_MS}ms).`);
	}

	_lockDepth++;
	try {
		return fn();
	}
	finally {
		_lockDepth--;
		try { fs.rmSync(lockDir, { recursive: true, force: true }); } catch (_) {}
	}
}

function uniqueTmpPathLocal(filePath) {
	return `${filePath}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
}

function makeConflictErrorLocal(node, expectedRev) {
	const err = new Error(`Plan node rev mismatch: expected ${expectedRev}, current ${node.rev || 1}`);
	err.code = 'CONFLICT';
	err.status = 409;
	err.data = {
		ok: false,
		code: 'CONFLICT',
		error: err.message,
		expectedRev: Number(expectedRev),
		currentRev: Number(node.rev || 1),
		currentNode: JSON.parse(JSON.stringify(node)),
	};
	return err;
}

function appendOpLogLocal(entry) {
	try {
		fs.mkdirSync(DEFAULT_PLAN_ROOT, { recursive: true });
		const logPath = path.join(DEFAULT_PLAN_ROOT, 'ops.jsonl');
		const line = `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`;
		if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_OP_LOG_BYTES) {
			const lines = fs.readFileSync(logPath, 'utf8').split('\n');
			fs.writeFileSync(logPath, lines.slice(Math.max(0, lines.length - 1000)).join('\n') + line, 'utf8');
			return;
		}
		fs.appendFileSync(logPath, line, 'utf8');
	}
	catch (_) {}
}

function normalizeDependsOnLocal(raw, selfId = null) {
	if (!Array.isArray(raw)) return [];
	const seen = new Set();
	const out = [];
	for (const item of raw) {
		const id = String(typeof item === 'string' ? item : (item?.id || '')).trim();
		if (!id || id === selfId || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out;
}

export function loadPlanFile() {
	const filePath = getPlanPath();
	try {
		if (fs.existsSync(filePath)) {
			const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
			const nodes = Array.isArray(parsed.nodes)
				? parsed.nodes.filter(n => n && n.id).map(n => ({
					...n,
					dependsOn: normalizeDependsOnLocal(n.dependsOn, n.id),
					parallelGroup: String(n.parallelGroup ?? '').trim(),
					worktree: String(n.worktree ?? '').trim(),
					humanGate: normalizeHumanGate(n.humanGate),
					docCollection: String(n.docCollection ?? '').trim().split('/').map(s => s.trim()).filter(Boolean).join('/'),
					orcaTarget: n.orcaTarget && typeof n.orcaTarget === 'object' ? n.orcaTarget : null,
					orcaRun: n.orcaRun && typeof n.orcaRun === 'object' ? n.orcaRun : null,
					rev: Number.isFinite(Number(n.rev)) && Number(n.rev) >= 1 ? Math.round(Number(n.rev)) : 1,
					updatedBy: String(n.updatedBy || 'ui'),
				}))
				: [];
			return {
				version: 1,
				rev: Number.isFinite(Number(parsed.rev)) && Number(parsed.rev) >= 1 ? Math.round(Number(parsed.rev)) : 1,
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
		rev: 1,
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
	const tmpPath = uniqueTmpPathLocal(filePath);
	try {
		fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
		fs.renameSync(tmpPath, filePath);
	}
	catch (err) {
		try { fs.unlinkSync(tmpPath); } catch (_) {}
		throw err;
	}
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

export const DEFAULT_HUMAN_DAILY_CAP_MINUTES = 90;
const DEFAULT_HUMAN_SLOT_MINUTES = 45;

function formatLocalTimeHHMM(ms) {
	const d = new Date(ms);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatScheduleBrief(schedule) {
	const s = normalizeSchedule(schedule);
	if (!s.date) return '';
	const endD = s.endDate && s.endDate > s.date ? ` → ${s.endDate}` : '';
	if (s.startTime && s.endTime) return `${s.date}${endD} ${s.startTime}–${s.endTime}`;
	if (s.startTime) return `${s.date}${endD} ${s.startTime}+`;
	if (s.endTime) return `${s.date}${endD} ≤${s.endTime}`;
	return `${s.date}${endD} 全天`;
}

export function computeHumanScheduleInterval(schedule) {
	const s = normalizeSchedule(schedule);
	if (!s.date) return null;
	const effEndDate = (s.endDate && s.endDate >= s.date) ? s.endDate : s.date;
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
		const dayStart = parseLocalDateTime(s.date, '00:00', false);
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

function getActiveHumanGateIntervalsLocal(store, excludeId = null) {
	const out = [];
	for (const n of (store?.nodes || [])) {
		if (!n || n.id === excludeId) continue;
		if (n.status === 'done' || n.status === 'paused') continue;
		const gate = normalizeHumanGate(n.humanGate);
		if (!gate || gate === 'spaced') continue;
		const iv = computeHumanScheduleInterval(n.schedule);
		if (!iv) continue;
		out.push({ node: n, gate, interval: iv });
	}
	return out;
}

export function findNextAvailableHumanSlotLocal(store, schedule, { excludeId = null, gapMinutes = 0, maxSearchDays = 14 } = {}) {
	const baseIv = computeHumanScheduleInterval(schedule);
	if (!baseIv) return null;
	const durMs = baseIv.isAllDay ? DEFAULT_HUMAN_SLOT_MINUTES * 60000 : Math.min(8 * 3600 * 1000, Math.max(60000, baseIv.endMs - baseIv.startMs));
	const active = getActiveHumanGateIntervalsLocal(store, excludeId);
	const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIv.date);
	if (!dm) return null;
	const baseYear = parseInt(dm[1], 10);
	const baseMonth = parseInt(dm[2], 10) - 1;
	const baseDay = parseInt(dm[3], 10);
	const origStartHHMM = baseIv.startTime || '09:00';

	for (let offset = 0; offset <= maxSearchDays; offset++) {
		const dObj = new Date(baseYear, baseMonth, baseDay + offset);
		const dateStr = formatLocalDate(dObj);
		const dayStart = parseLocalDateTime(dateStr, offset === 0 ? (baseIv.startTime || '09:00') : origStartHHMM, false);
		const dayEnd = parseLocalDateTime(dateStr, '23:59', false) + 60000;
		if (dayStart === null || dayEnd === null) continue;
		const dayZero = parseLocalDateTime(dateStr, '00:00', false);
		const dayIntervals = active
			.filter(x => x.interval.startMs < dayEnd && x.interval.endMs > dayZero)
			.map(x => x.interval)
			.sort((a, b) => a.startMs - b.startMs);

		let cursor = dayStart;
		let guard = 0;
		while (cursor + durMs <= dayEnd && guard++ < 200) {
			const cand = { startMs: cursor, endMs: cursor + durMs };
			const blocker = dayIntervals.find(iv => intervalsOverlap(cand, iv));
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

export function checkHumanGateScheduleConflictsLocal(store, {
	schedule = null,
	humanGate = '',
	status = 'todo',
	excludeId = null,
	dailyCapMinutes = DEFAULT_HUMAN_DAILY_CAP_MINUTES,
} = {}) {
	const gate = normalizeHumanGate(humanGate);
	if (!gate || gate === 'spaced' || status === 'done' || status === 'paused') {
		return { hasConflict: false, conflicts: [], dailyTotalMinutes: 0, dailyCapMinutes, exceedsDailyCap: false, suggestedSlot: null };
	}
	const cand = computeHumanScheduleInterval(schedule);
	if (!cand) {
		return { hasConflict: false, conflicts: [], dailyTotalMinutes: 0, dailyCapMinutes, exceedsDailyCap: false, suggestedSlot: null };
	}
	const active = getActiveHumanGateIntervalsLocal(store, excludeId);
	const conflicts = [];
	let dailyTotalMinutes = cand.isAllDay ? 0 : cand.durationMinutes;
	for (const entry of active) {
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
	const suggestedSlot = conflicts.length > 0
		? findNextAvailableHumanSlotLocal(store, schedule, { excludeId })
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

function enforceHumanGateScheduleGuardLocal(store, {
	schedule = null,
	humanGate = '',
	status = 'todo',
	excludeId = null,
	allowOverlap = false,
	autoShift = false,
	enforceDailyCap = false,
	dailyCapMinutes = DEFAULT_HUMAN_DAILY_CAP_MINUTES,
} = {}) {
	const normSched = normalizeSchedule(schedule);
	const check = checkHumanGateScheduleConflictsLocal(store, {
		schedule: normSched,
		humanGate,
		status,
		excludeId,
		dailyCapMinutes,
	});
	if (check.hasConflict && !allowOverlap) {
		if (autoShift && check.suggestedSlot) {
			const shifted = normalizeSchedule(check.suggestedSlot);
			const shiftedCheck = checkHumanGateScheduleConflictsLocal(store, {
				schedule: shifted,
				humanGate,
				status,
				excludeId,
				dailyCapMinutes,
			});
			if (!shiftedCheck.hasConflict) {
				return {
					schedule: shifted,
					autoShifted: { from: normSched, to: shifted, conflicts: check.conflicts },
					check: shiftedCheck,
				};
			}
		}
		const first = check.conflicts[0];
		const reqLabel = formatScheduleBrief(normSched);
		const sugText = check.suggestedSlot
			? ` 建议顺延至 ${formatScheduleBrief(check.suggestedSlot)}（或加 --auto-shift 自动顺延）。`
			: '';
		const err = new Error(
			`人工门禁排期冲突 (${reqLabel})：与 [${first.id}]「${first.title}」(${first.rangeLabel}) 时段重叠（共 ${check.conflicts.length} 项冲突）。${sugText}`
		);
		err.code = 'SCHEDULE_CONFLICT';
		err.status = 409;
		err.conflicts = check.conflicts;
		err.suggestedSlot = check.suggestedSlot;
		err.data = { ok: false, code: 'SCHEDULE_CONFLICT', error: err.message, conflicts: check.conflicts, suggestedSlot: check.suggestedSlot };
		throw err;
	}
	if (enforceDailyCap && check.exceedsDailyCap && !allowOverlap) {
		const err = new Error(
			`人工门禁当日总时长超限 (${check.date})：当前累计 ${check.dailyTotalMinutes} 分钟，超过上限 ${dailyCapMinutes} 分钟。`
		);
		err.code = 'SCHEDULE_CONFLICT';
		err.status = 409;
		err.conflicts = [];
		err.suggestedSlot = findNextAvailableHumanSlotLocal(store, normSched, { excludeId });
		err.data = { ok: false, code: 'SCHEDULE_CONFLICT', error: err.message, conflicts: [], suggestedSlot: err.suggestedSlot };
		throw err;
	}
	return { schedule: normSched, autoShifted: null, check };
}

export function auditHumanGateSchedulesLocal({ date = '', dailyCapMinutes = DEFAULT_HUMAN_DAILY_CAP_MINUTES } = {}) {
	const store = loadPlanFile();
	let active = getActiveHumanGateIntervalsLocal(store, null);
	if (date) {
		active = active.filter(x => x.interval.date === date || (x.interval.date <= date && x.interval.endDate >= date));
	}
	const overlaps = [];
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
	const byDate = {};
	for (const x of active) {
		const d = x.interval.date;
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
	const overloadedDays = Object.values(byDate).filter(d => d.exceedsDailyCap).sort((a, b) => a.date.localeCompare(b.date));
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

function wouldCreateDepCycleLocal(store, nodeId, candidateDepId) {
	if (!store || !nodeId || !candidateDepId) return false;
	if (nodeId === candidateDepId) return true;
	const byId = new Map(store.nodes.map(n => [n.id, n]));
	const visited = new Set();
	const stack = [candidateDepId];
	while (stack.length) {
		const cur = stack.pop();
		if (cur === nodeId) return true;
		if (visited.has(cur)) continue;
		visited.add(cur);
		const n = byId.get(cur);
		if (n && Array.isArray(n.dependsOn)) {
			for (const d of n.dependsOn) stack.push(d);
		}
	}
	return false;
}

export function evaluateNodeExecutionLocal(store, node) {
	const byId = new Map((store?.nodes || []).map(n => [n.id, n]));
	const depIds = Array.isArray(node?.dependsOn) ? node.dependsOn : [];
	const deps = [];
	const blockedBy = [];
	for (const depId of depIds) {
		const dNode = byId.get(depId);
		if (!dNode) continue;
		const info = {
			id: dNode.id,
			title: dNode.title || '未命名计划',
			status: dNode.status || 'todo',
			worktree: dNode.worktree || '',
			parallelGroup: dNode.parallelGroup || '',
		};
		deps.push(info);
		if (dNode.status !== 'done') blockedBy.push(info);
	}
	const unblocks = [];
	for (const other of (store?.nodes || [])) {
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
	const status = node?.status || 'todo';
	const humanGate = normalizeHumanGate(node?.humanGate);
	const needsHuman = Boolean(humanGate && status !== 'done' && status !== 'paused');
	let state = 'ready';
	if (status === 'done') state = 'done';
	else if (status === 'paused') state = 'paused';
	else if (blockedBy.length > 0) state = 'blocked';
	else if (needsHuman) state = 'waiting_human';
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

function enrichNode(store, node, nowMs = Date.now()) {
	const desc = getDescendantIDs(store, node.id);
	let done = 0;
	for (const n of store.nodes) {
		if (desc.has(n.id) && n.status === 'done') done++;
	}
	return {
		...node,
		time: evaluateNodeTime(node, nowMs),
		execution: evaluateNodeExecutionLocal(store, node),
		subtreeProgress: { total: desc.size, done },
	};
}

export function getPlanSummaryLocal(store = null, nowMs = Date.now()) {
	const s = store || loadPlanFile();
	const counts = { total: s.nodes.length, done: 0, activeNow: 0, overdue: 0, inProgress: 0, todo: 0, paused: 0, deliverables: 0, criteria: 0, ready: 0, waitingHuman: 0, humanPending: 0, blocked: 0 };
	const todayStr = formatLocalDate(new Date(nowMs));
	const hasChildren = new Set();
	for (const n of s.nodes) if (n.parentId) hasChildren.add(n.parentId);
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

		if (n.status !== 'done' && n.status !== 'paused') {
			const exec = evaluateNodeExecutionLocal(s, n);
			const schedDate = n.schedule?.date || '';
			const isTodayOrOverdue = !schedDate || schedDate <= todayStr || ev.isOverdue;
			if (exec.needsHuman) counts.humanPending++;
			const actionable = !hasChildren.has(n.id) || (n.dependsOn?.length > 0) || !!n.worktree || !!n.parallelGroup;
			if (exec.isBlocked) counts.blocked++;
			else if (exec.isWaitingHuman && isTodayOrOverdue) counts.waitingHuman++;
			else if (actionable && exec.isReady) counts.ready++;
		}
	}
	return counts;
}

export function listPlansLocal({ status = '', kind = '', query = '', parent = '', doc = '', worktree = '', parallelGroup = '', human = '', ready = false, blocked = false } = {}) {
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
	const wt = String(worktree || '').trim().toLowerCase();
	const grp = String(parallelGroup || '').trim().toLowerCase();
	const humanFilter = String(human || '').trim().toLowerCase();

	const enriched = store.nodes.map(n => enrichNode(store, n, nowMs)).filter((n) => {
		if (parent && (n.parentId || null) !== parentIdFilter) return false;
		if (st && n.time.effectiveState !== st && n.status !== st) return false;
		if (normKind && (n.kind || 'plan') !== normKind) return false;
		if (docKey && !(n.docs || []).some(d => d.key === docKey)) return false;
		if (wt && (n.worktree || '').toLowerCase() !== wt) return false;
		if (grp && (n.parallelGroup || '').toLowerCase() !== grp) return false;
		if (ready && !n.execution?.isReady) return false;
		if (blocked && !n.execution?.isBlocked) return false;
		if (humanFilter) {
			if (humanFilter === 'true' || humanFilter === '1' || humanFilter === 'any') {
				if (!n.execution?.humanGate) return false;
			}
			else if (humanFilter === 'pending') {
				if (!n.execution?.needsHuman) return false;
			}
			else if (humanFilter === 'now') {
				if (!n.execution?.isWaitingHuman) return false;
			}
			else if (n.execution?.humanGate !== normalizeHumanGate(humanFilter)) {
				return false;
			}
		}
		if (q) {
			const hit = (n.title || '').toLowerCase().includes(q)
				|| (n.note || '').toLowerCase().includes(q)
				|| (n.deliverable || '').toLowerCase().includes(q)
				|| (n.criteria || '').toLowerCase().includes(q)
				|| (n.worktree || '').toLowerCase().includes(q)
				|| (n.parallelGroup || '').toLowerCase().includes(q)
				|| (n.docs || []).some(d => (d.title || '').toLowerCase().includes(q));
			if (!hit) return false;
		}
		return true;
	});
	return { ok: true, planPath: getPlanPath(), storeRev: store.rev || 1, updatedAt: store.updatedAt, summary, nodes: enriched };
}

export function getExecutionPlanLocal({ parent = '', worktree = '', parallelGroup = '', includeContainers = false } = {}) {
	const store = loadPlanFile();
	const nowMs = Date.now();
	let scopeSet = null;
	if (parent) {
		const pNode = resolvePlanNodeRef(store, parent);
		scopeSet = new Set([pNode.id, ...getDescendantIDs(store, pNode.id)]);
	}
	const hasChildrenSet = new Set();
	for (const n of store.nodes) if (n.parentId) hasChildrenSet.add(n.parentId);

	const candidates = store.nodes.filter((n) => {
		if (scopeSet && !scopeSet.has(n.id)) return false;
		if (n.status === 'done' || n.status === 'paused') return false;
		if (worktree && (n.worktree || '').toLowerCase() !== String(worktree).toLowerCase()) return false;
		if (parallelGroup && (n.parallelGroup || '').toLowerCase() !== String(parallelGroup).toLowerCase()) return false;
		const isContainer = hasChildrenSet.has(n.id);
		if (!includeContainers && isContainer && !(n.dependsOn?.length) && !n.worktree && !n.parallelGroup && !n.humanGate) {
			return false;
		}
		return true;
	});

	const ready = [];
	const waitingHuman = [];
	const blocked = [];
	for (const n of candidates) {
		const rec = enrichNode(store, n, nowMs);
		if (rec.execution.isReady) ready.push(rec);
		else if (rec.execution.isWaitingHuman) waitingHuman.push(rec);
		else if (rec.execution.isBlocked) blocked.push(rec);
	}

	const byWorktree = {};
	const byParallelGroup = {};
	for (const r of ready) {
		const wt = r.worktree || '(未指定 worktree)';
		if (!byWorktree[wt]) byWorktree[wt] = [];
		byWorktree[wt].push(r);
		if (r.parallelGroup) {
			if (!byParallelGroup[r.parallelGroup]) byParallelGroup[r.parallelGroup] = [];
			byParallelGroup[r.parallelGroup].push(r);
		}
	}
	const worktreeConflicts = [];
	for (const [wt, list] of Object.entries(byWorktree)) {
		if (wt !== '(未指定 worktree)' && list.length > 1) {
			worktreeConflicts.push({
				worktree: wt,
				count: list.length,
				nodes: list.map(x => ({ id: x.id, title: x.title })),
			});
		}
	}

	const doneIds = new Set(store.nodes.filter(n => n.status === 'done').map(n => n.id));
	const remaining = new Map(candidates.map(n => [n.id, n]));
	const waves = [];
	let guard = 0;
	while (remaining.size > 0 && guard++ < 32) {
		let waveNodes = [];
		for (const n of remaining.values()) {
			const deps = Array.isArray(n.dependsOn) ? n.dependsOn : [];
			if (deps.every(d => doneIds.has(d))) waveNodes.push(n);
		}
		let externallyBlocked = false;
		if (!waveNodes.length) {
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
				execution: evaluateNodeExecutionLocal(store, n),
			})),
		});
		for (const n of waveNodes) {
			remaining.delete(n.id);
			doneIds.add(n.id);
		}
	}

	return {
		ok: true,
		planPath: getPlanPath(),
		storeRev: store.rev || 1,
		updatedAt: store.updatedAt,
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

export function getReadingQueueLocal({ parent = '', gate = '', includeUpcoming = false, nowMs = Date.now() } = {}) {
	const store = loadPlanFile();
	let scopeSet = null;
	if (parent) {
		const pNode = resolvePlanNodeRef(store, parent);
		scopeSet = new Set([pNode.id, ...getDescendantIDs(store, pNode.id)]);
	}
	const normGate = gate ? normalizeHumanGate(gate) : '';
	const byId = new Map(store.nodes.map(n => [n.id, n]));
	const todayStr = formatLocalDate(new Date(nowMs));
	const gatePriority = { annotate: 0, reading: 1, review: 2 };

	const readyNow = [];
	const upcoming = [];
	for (const n of store.nodes) {
		if (scopeSet && !scopeSet.has(n.id)) continue;
		if (n.status === 'done' || n.status === 'paused') continue;
		const g = normalizeHumanGate(n.humanGate);
		if (!g) continue;
		if (normGate && g !== normGate) continue;
		const exec = evaluateNodeExecutionLocal(store, n);
		const ev = evaluateNodeTime(n, nowMs);
		const schedDate = n.schedule?.date || '';
		const isTodayOrOverdue = !schedDate || schedDate <= todayStr || ev.isOverdue;
		const p = n.parentId ? byId.get(n.parentId) : null;
		const rec = {
			...n,
			humanGate: g,
			humanGateLabel: humanGateLabel(g),
			parentTitle: p ? p.title : '',
			time: ev,
			execution: exec,
		};
		if (exec.isWaitingHuman && isTodayOrOverdue) readyNow.push(rec);
		else if (includeUpcoming && (exec.isBlocked || !isTodayOrOverdue)) upcoming.push(rec);
	}
	const sortFn = (a, b) => {
		const aOver = a.time?.isOverdue || (a.schedule?.date && a.schedule.date < todayStr) ? 0 : 1;
		const bOver = b.time?.isOverdue || (b.schedule?.date && b.schedule.date < todayStr) ? 0 : 1;
		if (aOver !== bOver) return aOver - bOver;
		const aDate = a.schedule?.date || '9999-99-99';
		const bDate = b.schedule?.date || '9999-99-99';
		if (aDate !== bDate) return aDate.localeCompare(bDate);
		const aTime = a.schedule?.startTime || '99:99';
		const bTime = b.schedule?.startTime || '99:99';
		if (aTime !== bTime) return aTime.localeCompare(bTime);
		const pa = gatePriority[a.humanGate] ?? 9;
		const pb = gatePriority[b.humanGate] ?? 9;
		if (pa !== pb) return pa - pb;
		const ua = b.execution?.unblocks?.length || 0;
		const ub = a.execution?.unblocks?.length || 0;
		if (ua !== ub) return ua - ub;
		return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
	};
	readyNow.sort(sortFn);
	upcoming.sort(sortFn);

	const pdfs = [];
	const seen = new Set();
	for (const bucket of [
		{ list: readyNow, canStartNow: true },
		{ list: upcoming, canStartNow: false },
	]) {
		for (const item of bucket.list) {
			for (const doc of (item.docs || [])) {
				const k = `${doc.key}:${item.id}`;
				if (seen.has(k)) continue;
				seen.add(k);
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
		planPath: getPlanPath(),
		storeRev: store.rev || 1,
		updatedAt: store.updatedAt,
		readyNowCount: readyNow.length,
		upcomingCount: upcoming.length,
		pdfCount: pdfs.length,
		readyNow,
		upcoming,
		pdfs,
	};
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
	const maxRight = Math.max(...store.nodes.map(n => n.x + estimateNodeSizeLocal(n).w));
	const baseY = roots.length ? Math.round(roots[0].y) : -40;
	return avoidCollisionsLocal(store, Math.round(maxRight + LAYOUT_TREE_H_GAP), baseY);
}

function createNodeInStoreLocal(store, { title, kind = 'plan', parent = null, note = '', deliverable = '', criteria = '', status = 'todo', schedule = null, docs = [], dependsOn = [], parallelGroup = '', worktree = '', humanGate = '', docCollection = '', x = null, y = null, actor = 'cli', allowOverlap = false, autoShift = false, enforceDailyCap = false }) {
	const cleanStatus = VALID_STATUSES.has(status) ? status : 'todo';
	const cleanHumanGate = normalizeHumanGate(humanGate);
	const guarded = enforceHumanGateScheduleGuardLocal(store, {
		schedule,
		humanGate: cleanHumanGate,
		status: cleanStatus,
		excludeId: null,
		allowOverlap: Boolean(allowOverlap),
		autoShift: Boolean(autoShift),
		enforceDailyCap: Boolean(enforceDailyCap),
	});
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
	const newId = makeNodeID();
	const resolvedDeps = [];
	for (const rawDep of (Array.isArray(dependsOn) ? dependsOn : [])) {
		const dId = resolvePlanNodeRef(store, rawDep).id;
		if (dId && dId !== newId && !resolvedDeps.includes(dId)) resolvedDeps.push(dId);
	}
	const node = {
		id: newId,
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
		schedule: guarded.schedule,
		docs: normalizeDocs(docs),
		dependsOn: resolvedDeps,
		parallelGroup: String(parallelGroup || '').trim(),
		worktree: String(worktree || '').trim(),
		humanGate: cleanHumanGate,
		docCollection: String(docCollection || '').trim().split('/').map(s => s.trim()).filter(Boolean).join('/'),
		order: nextOrder,
		rev: 1,
		updatedBy: String(actor || 'cli'),
		createdAt: nowIso,
		updatedAt: nowIso,
		completedAt: cleanStatus === 'done' ? nowIso : null,
	};
	store.nodes.push(node);
	store.rev = (Number(store.rev) || 1) + 1;
	return node;
}

function updateNodeInStoreLocal(store, ref, patch = {}) {
	const node = resolvePlanNodeRef(store, ref);
	if (patch.ifRev !== undefined && patch.ifRev !== null && patch.ifRev !== '') {
		if (Number(node.rev || 1) !== Number(patch.ifRev)) {
			throw makeConflictErrorLocal(node, patch.ifRev);
		}
	}
	// Pre-validate humanGate schedule mutual exclusion BEFORE mutating node in-place
	if (patch.status !== undefined && !VALID_STATUSES.has(patch.status)) {
		throw new Error(`Invalid status "${patch.status}". Valid: todo, in_progress, done, paused`);
	}
	const nextStatusPreview = patch.status !== undefined ? patch.status : node.status;
	const nextGatePreview = patch.humanGate !== undefined ? normalizeHumanGate(patch.humanGate) : normalizeHumanGate(node.humanGate);
	let nextSchedulePreview = node.schedule;
	const touchesScheduleOrGate = patch.schedule !== undefined
		|| (patch.schedulePatch && typeof patch.schedulePatch === 'object')
		|| patch.humanGate !== undefined
		|| (patch.status !== undefined && nextStatusPreview !== 'done' && nextStatusPreview !== 'paused' && (node.status === 'done' || node.status === 'paused'));
	if (patch.schedule !== undefined) {
		nextSchedulePreview = normalizeSchedule(patch.schedule);
	}
	else if (patch.schedulePatch && typeof patch.schedulePatch === 'object') {
		const cur = node.schedule || { date: '', endDate: '', startTime: '', endTime: '' };
		const merged = { ...cur };
		for (const k of ['date', 'endDate', 'startTime', 'endTime']) {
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
		guardedSchedule = enforceHumanGateScheduleGuardLocal(store, {
			schedule: nextSchedulePreview,
			humanGate: nextGatePreview,
			status: nextStatusPreview,
			excludeId: node.id,
			allowOverlap: Boolean(patch.allowOverlap),
			autoShift: Boolean(patch.autoShift),
			enforceDailyCap: Boolean(patch.enforceDailyCap),
		});
	}
	if (patch.title !== undefined) node.title = String(patch.title).trim() || '未命名计划';
	if (patch.kind !== undefined) node.kind = normalizeKind(patch.kind);
	if (patch.note !== undefined) node.note = String(patch.note);
	if (patch.appendNote !== undefined && patch.appendNote !== null && String(patch.appendNote).trim()) {
		const extra = String(patch.appendNote).trim();
		node.note = node.note ? `${node.note}\n${extra}` : extra;
	}
	if (patch.deliverable !== undefined) node.deliverable = String(patch.deliverable || '').trim();
	if (patch.criteria !== undefined) node.criteria = String(patch.criteria || '').trim();
	if (patch.status !== undefined) {
		if (!VALID_STATUSES.has(patch.status)) {
			throw new Error(`Invalid status "${patch.status}". Valid: todo, in_progress, done, paused`);
		}
		if (patch.status === 'done' && node.status !== 'done') {
			node.prevStatus = node.status;
			node.completedAt = new Date().toISOString();
			if (node.orcaRun && (node.orcaRun.state === 'dispatching' || node.orcaRun.state === 'working' || node.orcaRun.state === 'waiting_input')) {
				node.orcaRun = { ...node.orcaRun, state: 'done', updatedAt: node.completedAt };
			}
		}
		else if (patch.status !== 'done') {
			node.prevStatus = patch.status;
			node.completedAt = null;
		}
		node.status = patch.status;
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
	if (Array.isArray(patch.addDocs) && patch.addDocs.length) {
		if (!Array.isArray(node.docs)) node.docs = [];
		for (const d of patch.addDocs) {
			const k = String(typeof d === 'string' ? d : (d?.key || '')).trim();
			if (k && !node.docs.some(x => x.key === k)) {
				node.docs.push({
					key: k,
					title: String((typeof d === 'object' && d?.title) ? d.title : k),
					format: String((typeof d === 'object' && d?.format) ? d.format : 'DOC'),
					path: String((typeof d === 'object' && d?.path) ? d.path : ''),
				});
			}
		}
	}
	if (Array.isArray(patch.removeDocs) && patch.removeDocs.length) {
		const rmSet = new Set(patch.removeDocs.map(k => String(k || '').trim()).filter(Boolean));
		if (rmSet.size) node.docs = (node.docs || []).filter(d => !rmSet.has(d.key));
	}
	if (patch.parallelGroup !== undefined) node.parallelGroup = String(patch.parallelGroup || '').trim();
	if (patch.worktree !== undefined) node.worktree = String(patch.worktree || '').trim();
	if (patch.humanGate !== undefined) node.humanGate = normalizeHumanGate(patch.humanGate);
	if (patch.docCollection !== undefined) node.docCollection = String(patch.docCollection || '').trim().split('/').map(s => s.trim()).filter(Boolean).join('/');
	if (Array.isArray(patch.dependsOn)) {
		const nextDeps = [];
		for (const rawDep of patch.dependsOn) {
			const depId = resolvePlanNodeRef(store, rawDep).id;
			if (!depId || depId === node.id || nextDeps.includes(depId)) continue;
			if (wouldCreateDepCycleLocal(store, node.id, depId)) {
				throw new Error(`Dependency cycle detected between "${node.id}" and "${depId}".`);
			}
			nextDeps.push(depId);
		}
		node.dependsOn = nextDeps;
	}
	if (Array.isArray(patch.addDependsOn) && patch.addDependsOn.length) {
		if (!Array.isArray(node.dependsOn)) node.dependsOn = [];
		for (const rawDep of patch.addDependsOn) {
			const depId = resolvePlanNodeRef(store, rawDep).id;
			if (!depId || depId === node.id) continue;
			if (wouldCreateDepCycleLocal(store, node.id, depId)) {
				throw new Error(`Dependency cycle detected between "${node.id}" and "${depId}".`);
			}
			if (!node.dependsOn.includes(depId)) node.dependsOn.push(depId);
		}
	}
	if (Array.isArray(patch.removeDependsOn) && patch.removeDependsOn.length) {
		const rmDepSet = new Set(patch.removeDependsOn.map((rawDep) => {
			try { return resolvePlanNodeRef(store, rawDep).id; }
			catch (_) { return String(rawDep || '').trim(); }
		}).filter(Boolean));
		if (rmDepSet.size && Array.isArray(node.dependsOn)) {
			node.dependsOn = node.dependsOn.filter(d => !rmDepSet.has(d));
		}
	}
	if (patch.collapsed !== undefined) node.collapsed = Boolean(patch.collapsed);
	if (patch.x !== undefined && patch.x !== null && Number.isFinite(Number(patch.x))) node.x = Math.round(Number(patch.x));
	if (patch.y !== undefined && patch.y !== null && Number.isFinite(Number(patch.y))) node.y = Math.round(Number(patch.y));
	node.rev = (Number(node.rev) || 1) + 1;
	node.updatedBy = String(patch.actor || 'cli');
	node.updatedAt = new Date().toISOString();
	store.rev = (Number(store.rev) || 1) + 1;
	return node;
}

export function createPlanLocal(opts = {}) {
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		const node = createNodeInStoreLocal(store, opts);
		savePlanFile(store);
		appendOpLogLocal({ actor: opts.actor || 'cli', origin: 'offline', op: 'create', nodeId: node.id, rev: node.rev, title: node.title });
		return { ok: true, storeRev: store.rev, node: enrichNode(store, node) };
	}, opts.actor || 'cli');
}

export function updatePlanLocal(ref, patch = {}) {
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		const node = updateNodeInStoreLocal(store, ref, patch);
		savePlanFile(store);
		appendOpLogLocal({ actor: patch.actor || 'cli', origin: 'offline', op: 'update', nodeId: node.id, rev: node.rev });
		return { ok: true, storeRev: store.rev, node: enrichNode(store, node) };
	}, patch.actor || 'cli');
}

export function togglePlanDoneLocal(ref, opts = {}) {
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		const node = resolvePlanNodeRef(store, ref);
		const nextStatus = node.status === 'done'
			? (VALID_STATUSES.has(node.prevStatus) && node.prevStatus !== 'done' ? node.prevStatus : 'todo')
			: 'done';
		return updatePlanLocal(node.id, { status: nextStatus, ifRev: opts.ifRev, actor: opts.actor || 'cli' });
	}, opts.actor || 'cli');
}

export function movePlanLocal(ref, { parent = null, root = false, autoPosition = true, ifRev = undefined, actor = 'cli' } = {}) {
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		const node = resolvePlanNodeRef(store, ref);
		if (ifRev !== undefined && ifRev !== null && ifRev !== '' && Number(node.rev || 1) !== Number(ifRev)) {
			throw makeConflictErrorLocal(node, ifRev);
		}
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
		node.rev = (Number(node.rev) || 1) + 1;
		node.updatedBy = String(actor || 'cli');
		node.updatedAt = new Date().toISOString();
		store.rev = (Number(store.rev) || 1) + 1;
		savePlanFile(store);
		appendOpLogLocal({ actor, origin: 'offline', op: 'move', nodeId: node.id, rev: node.rev, parentId: node.parentId });
		return { ok: true, storeRev: store.rev, node: enrichNode(store, node) };
	}, actor);
}

export function deletePlanLocal(ref, { keepChildren = false, ifRev = undefined, actor = 'cli' } = {}) {
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		const node = resolvePlanNodeRef(store, ref);
		if (ifRev !== undefined && ifRev !== null && ifRev !== '' && Number(node.rev || 1) !== Number(ifRev)) {
			throw makeConflictErrorLocal(node, ifRev);
		}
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
		for (const n of store.nodes) {
			if (Array.isArray(n.dependsOn) && n.dependsOn.length) {
				n.dependsOn = n.dependsOn.filter(d => !removeIDs.has(d));
			}
		}
		store.rev = (Number(store.rev) || 1) + 1;
		savePlanFile(store);
		appendOpLogLocal({ actor, origin: 'offline', op: 'delete', nodeId: node.id, deletedIds: [...removeIDs] });
		return { ok: true, storeRev: store.rev, deletedIds: [...removeIDs], count: removeIDs.size };
	}, actor);
}

export function attachPlanDocsLocal(ref, docs = [], opts = {}) {
	return withPlanFileLock(() => {
		const res = updatePlanLocal(ref, { addDocs: docs, ifRev: opts.ifRev, actor: opts.actor || 'cli' });
		return { ok: true, storeRev: res.storeRev, added: docs, node: res.node };
	}, opts.actor || 'cli');
}

export function detachPlanDocLocal(ref, docKey, opts = {}) {
	return withPlanFileLock(() => {
		const res = updatePlanLocal(ref, { removeDocs: [docKey], ifRev: opts.ifRev, actor: opts.actor || 'cli' });
		return { ok: true, storeRev: res.storeRev, removedKey: docKey, node: res.node };
	}, opts.actor || 'cli');
}

export function addPlanDepsLocal(ref, deps = [], opts = {}) {
	return withPlanFileLock(() => {
		const res = updatePlanLocal(ref, { addDependsOn: deps, ifRev: opts.ifRev, actor: opts.actor || 'cli' });
		return { ok: true, storeRev: res.storeRev, addedDeps: deps, node: res.node };
	}, opts.actor || 'cli');
}

export function removePlanDepsLocal(ref, deps = [], opts = {}) {
	return withPlanFileLock(() => {
		const res = updatePlanLocal(ref, { removeDependsOn: deps, ifRev: opts.ifRev, actor: opts.actor || 'cli' });
		return { ok: true, storeRev: res.storeRev, removedDeps: deps, node: res.node };
	}, opts.actor || 'cli');
}

function autoLayoutStoreLocal(store) {
	if (!store.nodes.length) return;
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
	const subtreeW = new Map();
	const measureW = (node) => {
		const sz = sizeMap.get(node.id);
		const kids = node.collapsed ? [] : (childrenMap.get(node.id) || []);
		if (!kids.length) { subtreeW.set(node.id, sz.w); return sz.w; }
		let maxKW = 0;
		for (const kid of kids) {
			const kw = measureW(kid);
			if (kw > maxKW) maxKW = kw;
		}
		const w = sz.w + LAYOUT_H_GAP + maxKW;
		subtreeW.set(node.id, w);
		return w;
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
	let allW = 0;
	for (let i = 0; i < roots.length; i++) {
		if (i > 0) allW += LAYOUT_TREE_H_GAP;
		measure(roots[i]);
		allW += measureW(roots[i]);
	}
	let curX = Math.round(-allW / 2);
	for (const r of roots) {
		const rh = subtreeH.get(r.id) || DEFAULT_NODE_H;
		const rw = subtreeW.get(r.id) || DEFAULT_NODE_W;
		place(r, curX, Math.round(-rh / 2));
		curX += rw + LAYOUT_TREE_H_GAP;
	}
	store.rev = (Number(store.rev) || 1) + 1;
}

export function autoLayoutLocal(actor = 'cli') {
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		if (!store.nodes.length) return { ok: true, storeRev: store.rev, count: 0 };
		autoLayoutStoreLocal(store);
		savePlanFile(store);
		return { ok: true, storeRev: store.rev, count: store.nodes.length };
	}, actor);
}

export function applyPlanBatchLocal({ ops = [], actor = 'cli' } = {}) {
	if (!Array.isArray(ops) || !ops.length) throw new Error('batch ops must be a non-empty array.');
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		const aliases = {};
		const results = [];
		const resolveRef = (raw) => {
			if (!raw) return null;
			const s = String(raw).trim();
			if (aliases[s]) return aliases[s];
			return resolvePlanNodeRef(store, s).id;
		};
		for (let i = 0; i < ops.length; i++) {
			const step = ops[i];
			const op = String(step?.op || '').trim().toLowerCase();
			if (op === 'create' || op === 'add') {
				const sched = step.schedule || ((step.date || step.endDate || step.startTime || step.endTime)
					? { date: step.date || '', endDate: step.endDate || '', startTime: step.startTime || '', endTime: step.endTime || '' }
					: null);
				const node = createNodeInStoreLocal(store, {
					title: step.title,
					kind: step.kind || 'plan',
					parent: step.parent ? resolveRef(step.parent) : null,
					note: step.note || '',
					deliverable: step.deliverable || '',
					criteria: step.criteria || '',
					status: step.status || 'todo',
					schedule: sched,
					docs: (step.docs || []).map(d => (typeof d === 'string' ? { key: d, title: d, format: 'DOC' } : d)),
					dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn.map(d => resolveRef(d)).filter(Boolean) : [],
					parallelGroup: step.parallelGroup || '',
					worktree: step.worktree || '',
					humanGate: step.humanGate || '',
					docCollection: step.docCollection || '',
					x: step.x !== undefined ? step.x : null,
					y: step.y !== undefined ? step.y : null,
					actor,
					allowOverlap: Boolean(step.allowOverlap),
					autoShift: Boolean(step.autoShift),
					enforceDailyCap: Boolean(step.enforceDailyCap),
				});
				if (step.as) aliases[String(step.as).trim()] = node.id;
				results.push({ index: i, op: 'create', id: node.id, rev: node.rev, title: node.title });
			}
			else if (op === 'update' || op === 'done' || op === 'undone' || op === 'toggle' || op === 'status') {
				const targetId = resolveRef(step.id || step.ref);
				const patch = { ...(step.patch || {}), actor, ifRev: step.ifRev };
				for (const k of ['title', 'kind', 'note', 'appendNote', 'deliverable', 'criteria', 'status', 'schedule', 'schedulePatch', 'addDocs', 'removeDocs', 'parallelGroup', 'worktree', 'humanGate', 'docCollection', 'collapsed', 'x', 'y', 'allowOverlap', 'autoShift', 'enforceDailyCap']) {
					if (step[k] !== undefined) patch[k] = step[k];
				}
				if (Array.isArray(step.dependsOn)) patch.dependsOn = step.dependsOn.map(d => resolveRef(d)).filter(Boolean);
				if (Array.isArray(step.addDependsOn)) patch.addDependsOn = step.addDependsOn.map(d => resolveRef(d)).filter(Boolean);
				if (Array.isArray(step.removeDependsOn)) patch.removeDependsOn = step.removeDependsOn.map(d => resolveRef(d)).filter(Boolean);
				if (op === 'done') patch.status = 'done';
				else if (op === 'undone') patch.status = 'todo';
				else if (op === 'toggle') {
					const cur = store.nodes.find(n => n.id === targetId);
					patch.status = cur?.status === 'done' ? 'todo' : 'done';
				}
				const updated = updateNodeInStoreLocal(store, targetId, patch);
				results.push({ index: i, op, id: updated.id, rev: updated.rev, status: updated.status });
			}
			else if (op === 'dep.add' || op === 'dep_add') {
				const targetId = resolveRef(step.id || step.ref);
				const rawDeps = Array.isArray(step.deps) ? step.deps : (Array.isArray(step.after) ? step.after : (step.dep ? [step.dep] : []));
				const depIds = rawDeps.map(d => resolveRef(d)).filter(Boolean);
				const updated = updateNodeInStoreLocal(store, targetId, { addDependsOn: depIds, ifRev: step.ifRev, actor });
				results.push({ index: i, op: 'dep.add', id: updated.id, rev: updated.rev, dependsOn: updated.dependsOn });
			}
			else if (op === 'dep.remove' || op === 'dep_remove') {
				const targetId = resolveRef(step.id || step.ref);
				const rawDeps = Array.isArray(step.deps) ? step.deps : (Array.isArray(step.after) ? step.after : (step.dep ? [step.dep] : []));
				const depIds = rawDeps.map(d => resolveRef(d)).filter(Boolean);
				const updated = updateNodeInStoreLocal(store, targetId, { removeDependsOn: depIds, ifRev: step.ifRev, actor });
				results.push({ index: i, op: 'dep.remove', id: updated.id, rev: updated.rev, dependsOn: updated.dependsOn });
			}
			else if (op === 'doc.add' || op === 'doc_add') {
				const targetId = resolveRef(step.id || step.ref);
				const keys = Array.isArray(step.keys) ? step.keys : (step.key ? [step.key] : []);
				const updated = updateNodeInStoreLocal(store, targetId, { addDocs: keys, ifRev: step.ifRev, actor });
				results.push({ index: i, op: 'doc.add', id: updated.id, rev: updated.rev, docsCount: updated.docs.length });
			}
			else if (op === 'doc.remove' || op === 'doc_remove') {
				const targetId = resolveRef(step.id || step.ref);
				const keys = Array.isArray(step.keys) ? step.keys : (step.key ? [step.key] : []);
				const updated = updateNodeInStoreLocal(store, targetId, { removeDocs: keys, ifRev: step.ifRev, actor });
				results.push({ index: i, op: 'doc.remove', id: updated.id, rev: updated.rev, docsCount: updated.docs.length });
			}
			else if (op === 'layout') {
				autoLayoutStoreLocal(store);
				results.push({ index: i, op: 'layout', count: store.nodes.length });
			}
			else {
				throw new Error(`Unsupported offline batch op at index ${i}: "${step?.op}"`);
			}
		}
		savePlanFile(store);
		appendOpLogLocal({ actor, origin: 'offline', op: 'batch', steps: ops.length, storeRev: store.rev });
		return { ok: true, rev: store.rev, count: results.length, results, aliases };
	}, actor);
}

// ---- Local Daily Archive Operations (archive/YYYY/MM/YYYY-MM-DD.json) ----

function writeJsonAtomicLocal(filePath, payload) {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = uniqueTmpPathLocal(filePath);
	try {
		fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
		fs.renameSync(tmp, filePath);
	}
	catch (err) {
		try { fs.unlinkSync(tmp); } catch (_) {}
		throw err;
	}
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

export function archivePlansLocal(opts = {}) {
	return withPlanFileLock(() => archivePlansLocalUnlocked(opts), opts.actor || 'cli');
}

function archivePlansLocalUnlocked({ mode = 'expired', days = null, ref = null, subtree = true, dryRun = false } = {}) {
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
	for (const n of store.nodes) {
		if (Array.isArray(n.dependsOn) && n.dependsOn.length) {
			n.dependsOn = n.dependsOn.filter(d => !targetIdSet.has(d));
		}
	}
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

export function restoreArchiveLocal(dateStr, nodeId = null, actor = 'cli') {
	return withPlanFileLock(() => restoreArchiveLocalUnlocked(dateStr, nodeId, actor), actor);
}

function restoreArchiveLocalUnlocked(dateStr, nodeId = null, actor = 'cli') {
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
			dependsOn: normalizeDependsOnLocal(raw.dependsOn, raw.id).filter(d => existingIds.has(d)),
			parallelGroup: String(raw.parallelGroup || '').trim(),
			worktree: String(raw.worktree || '').trim(),
			humanGate: normalizeHumanGate(raw.humanGate),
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

export function updatePlanSettingsLocal(patch = {}, actor = 'cli') {
	return withPlanFileLock(() => {
		const store = loadPlanFile();
		store.settings = normalizeSettingsLocal({ ...(store.settings || {}), ...patch });
		store.rev = (Number(store.rev) || 1) + 1;
		savePlanFile(store);
		let autoResult = null;
		if (store.settings.autoArchiveEnabled) {
			autoResult = archivePlansLocalUnlocked({ mode: 'expired', days: store.settings.autoArchiveDays });
		}
		return { ok: true, settings: store.settings, autoResult };
	}, actor);
}
