/* global Zotero, Zotero_Tabs, ZoteroMindPlan, ZoteroMindHerdr, Components, PathUtils */
'use strict';

/**
 * ZoteroMindCardView — Mind Card V2 Warm-Stone Wide Dual-Column Cockpit
 *
 * Renders interactive native atomic cards (pr-launch, decision, lead-outreach,
 * content-soul two-phase + legacy daily-brief/publish-preview aliases) inside a
 * dedicated Zotero tab (`type: 'mindcard'`).
 *
 * Invariants:
 *   - Pure DOM construction only (zero innerHTML).
 *   - NEVER auto-closes card tabs on respond, launch, mark-done, or "next pending".
 *   - Directly wired into ZoteroMindHerdr for launch, live status, open-in-Herdr, and follow-ups.
 */
var ZoteroMindCardView = window.ZoteroMindCardView = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';

	const STATUS_META = {
		pending: { label: '待拍板', dot: '●', cls: 'is-pending' },
		running: { label: 'Herdr 运行中', dot: '●', cls: 'is-running', pulse: true },
		submitted: { label: '已提交', dot: '✓', cls: 'is-submitted' },
		approved: { label: '已确认', dot: '✓', cls: 'is-approved' },
		done: { label: '已完成', dot: '✓', cls: 'is-done' },
		skipped: { label: '已跳过', dot: '–', cls: 'is-skipped' },
		deferred: { label: '已暂缓', dot: '◐', cls: 'is-deferred' },
	};

	const RUN_STATE_META = {
		dispatching: { label: '启动中', cls: 'is-working', pulse: true },
		working: { label: 'Herdr 运行中', cls: 'is-working', pulse: true },
		waiting_input: { label: '等待你回复', cls: 'is-waiting', pulse: true },
		idle: { label: '空闲待命', cls: 'is-idle', pulse: false },
		done: { label: '本轮已完成', cls: 'is-done', pulse: false },
		error: { label: '运行异常', cls: 'is-error', pulse: false },
		blocked: { label: '已阻塞', cls: 'is-error', pulse: false },
		stale: { label: '会话已结束', cls: 'is-idle', pulse: false },
	};

	// cardId -> { tabId, container, rootEl, card, draft, lightboxEl, _lightboxKeyHandler, toastTimer, _primaryHandler }
	let _openTabs = new Map();
	let _hooksRegistered = false;
	let _eventsBound = false;

	function h(tag, attrs = null, ...children) {
		let el = document.createElementNS(HTML_NS, tag);
		if (attrs) {
			for (let [k, v] of Object.entries(attrs)) {
				if (v === null || v === undefined || v === false) continue;
				if (k === 'className') el.className = v;
				else if (k === 'style' && typeof v === 'object') {
					for (let [sk, sv] of Object.entries(v)) {
						if (sk.startsWith('--')) el.style.setProperty(sk, sv);
						else el.style[sk] = sv;
					}
				}
				else if (k === 'dataset' && typeof v === 'object') {
					for (let [dk, dv] of Object.entries(v)) el.dataset[dk] = String(dv);
				}
				else if (k === 'value') el.value = String(v);
				else if (k === 'checked') el.checked = !!v;
				else if (v === true) el.setAttribute(k, k);
				else el.setAttribute(k, String(v));
			}
		}
		for (let c of children) {
			if (c === null || c === undefined || c === false) continue;
			if (Array.isArray(c)) {
				for (let sub of c) {
					if (sub !== null && sub !== undefined && sub !== false) {
						el.appendChild(typeof sub === 'string' || typeof sub === 'number'
							? document.createTextNode(String(sub))
							: sub);
					}
				}
			}
			else {
				el.appendChild(typeof c === 'string' || typeof c === 'number'
					? document.createTextNode(String(c))
					: c);
			}
		}
		return el;
	}

	function toSafeFileUrl(rawPath) {
		let p = String(rawPath || '').trim();
		if (!p) return '';
		if (/^https?:\/\//i.test(p) || p.startsWith('file://') || p.startsWith('data:image/')) {
			return p;
		}
		try {
			if (typeof PathUtils !== 'undefined' && PathUtils.toFileURI) {
				return PathUtils.toFileURI(p);
			}
		}
		catch (_) {}
		let normalized = p.startsWith('/') ? p : `/${p}`;
		return `file://${encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
	}

	async function copyTextToClipboard(text) {
		let str = String(text ?? '');
		try {
			if (typeof Components !== 'undefined' && Components.classes?.['@mozilla.org/widget/clipboardhelper;1']) {
				let helper = Components.classes['@mozilla.org/widget/clipboardhelper;1']
					.getService(Components.interfaces.nsIClipboardHelper);
				helper.copyString(str);
				return true;
			}
		}
		catch (_) {}
		try {
			if (navigator?.clipboard?.writeText) {
				await navigator.clipboard.writeText(str);
				return true;
			}
		}
		catch (_) {}
		return false;
	}

	function formatTimeShort(iso) {
		if (!iso) return '';
		try {
			let d = new Date(iso);
			if (Number.isNaN(d.getTime())) return '';
			let mm = String(d.getMonth() + 1).padStart(2, '0');
			let dd = String(d.getDate()).padStart(2, '0');
			let hh = String(d.getHours()).padStart(2, '0');
			let mi = String(d.getMinutes()).padStart(2, '0');
			return `${mm}-${dd} ${hh}:${mi}`;
		}
		catch (_) {
			return '';
		}
	}

	function formatElapsed(iso) {
		if (!iso) return '';
		let ts = Date.parse(iso);
		if (!Number.isFinite(ts)) return '';
		let sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
		if (sec < 60) return `${sec}s`;
		let min = Math.floor(sec / 60);
		if (min < 60) return `${min}m`;
		let hr = Math.floor(min / 60);
		return `${hr}h${min % 60}m`;
	}

	function getLiveRunState(card) {
		try {
			let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
			if (mh?.getCardRunState) {
				return mh.getCardRunState(card.id, card);
			}
		}
		catch (_) {}
		let hr = card?.herdrRun;
		if (hr && (hr.runId || hr.paneId || hr.sessionId || hr.status)) {
			return {
				hasRun: true,
				runId: hr.runId || '',
				sessionId: hr.sessionId || '',
				status: hr.status || 'working',
				env: hr.env || card.herdr?.env || '',
				workspaceId: hr.workspaceId || '',
				tabId: hr.tabId || '',
				paneId: hr.paneId || '',
				worktreePath: hr.worktreePath || card.herdr?.worktreePath || '',
				lastSnippet: hr.lastSnippet || '',
				error: '',
				startedAt: hr.launchedAt || '',
				updatedAt: hr.updatedAt || '',
			};
		}
		return { hasRun: false };
	}

	function ensureTabHooks() {
		if (_hooksRegistered) return;
		if (!window.Zotero_Tabs?.tabHooks) return;
		_hooksRegistered = true;
		if (Zotero_Tabs.tabHooks.restoreState && !Zotero_Tabs.tabHooks.restoreState.mindcard) {
			Zotero_Tabs.tabHooks.restoreState.mindcard = async () => ({});
		}
	}

	function updateLiveRunDomInPlace(entry) {
		if (!entry?.rootEl || !entry?.card) return;
		let runState = getLiveRunState(entry.card);
		let statusPill = entry.rootEl.querySelector('.zmc-header .zmc-status-pill');
		if (statusPill) {
			let stInfo = STATUS_META[entry.card.status] || STATUS_META.pending;
			statusPill.className = `zmc-status-pill ${stInfo.cls}${stInfo.pulse ? ' is-pulsing' : ''}`;
			statusPill.textContent = `${stInfo.dot} ${stInfo.label}`;
		}
		let runBox = entry.rootEl.querySelector('.zmc-herdr-live');
		if (runBox && runState.hasRun) {
			let rMeta = RUN_STATE_META[runState.status] || RUN_STATE_META.working;
			let badge = runBox.querySelector('.zmc-live-state');
			if (badge) {
				badge.className = `zmc-live-state ${rMeta.cls}${rMeta.pulse ? ' is-pulsing' : ''}`;
				badge.textContent = rMeta.label;
			}
			let elapsedEl = runBox.querySelector('.zmc-live-elapsed');
			if (elapsedEl) {
				elapsedEl.textContent = formatElapsed(runState.startedAt || runState.updatedAt);
			}
			let snippetEl = runBox.querySelector('.zmc-live-snippet');
			if (snippetEl) {
				let sn = String(runState.lastSnippet || runState.error || '').trim();
				snippetEl.textContent = sn || (rMeta.pulse ? 'Agent 正在执行，等待输出摘要…' : '暂无最新输出摘要');
			}
		}
	}

	function ensureGlobalEvents() {
		if (_eventsBound) return;
		_eventsBound = true;

		window.addEventListener('zotero-mind-plan-updated', () => {
			for (let [cid, entry] of _openTabs.entries()) {
				if (!entry?.card?.planId) continue;
				let activeEl = document.activeElement;
				let isEditingHere = activeEl && entry.rootEl?.contains(activeEl)
					&& (activeEl.tagName === 'TEXTAREA' || (activeEl.tagName === 'INPUT' && activeEl.type === 'text'));
				void ZoteroMindPlan.getCard(cid).then((fresh) => {
					if (!fresh || !_openTabs.has(cid)) return;
					entry.card = fresh;
					if (!isEditingHere) {
						syncDraftFromCard(entry, fresh, { preserveUiState: true });
						void findNextPendingCard(cid).then((nxt) => {
							entry.draft.nextPendingCard = nxt;
							renderCardIntoEntry(entry);
						});
					}
				});
			}
		});

		window.addEventListener('zotero-mind-card-changed', (ev) => {
			let detail = ev.detail || {};
			let cid = detail.cardId;
			if (!cid || !_openTabs.has(cid)) return;
			if (detail.reason === 'delete') {
				closeCard(cid);
				return;
			}
			let entry = _openTabs.get(cid);
			if (!entry) return;
			let activeEl = document.activeElement;
			let isEditingHere = activeEl && entry.rootEl?.contains(activeEl)
				&& (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT');
			void ZoteroMindPlan.getCard(cid).then(async (fresh) => {
				if (!fresh || !_openTabs.has(cid)) return;
				entry.card = fresh;
				entry.draft.nextPendingCard = await findNextPendingCard(cid);
				if (isEditingHere) {
					updateLiveRunDomInPlace(entry);
				}
				else {
					syncDraftFromCard(entry, fresh, { preserveUiState: true });
					renderCardIntoEntry(entry);
				}
			}).catch(() => {});
		});

		// Subscribe to ZoteroMindHerdr live updates so open card tabs tick smoothly
		try {
			let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
			if (mh?.subscribe) {
				mh.subscribe((evt) => {
					let activeId = getActiveCardId();
					if (!activeId || !_openTabs.has(activeId)) return;
					let entry = _openTabs.get(activeId);
					if (!entry) return;
					if (evt?.reason === 'tick') {
						updateLiveRunDomInPlace(entry);
						return;
					}
					let changedRuns = evt?.changed || (evt?.run ? [evt.run] : []);
					let touchesActive = changedRuns.some(r =>
						(r.cardId && r.cardId === activeId)
						|| (entry.card.herdrRun?.runId && r.runId === entry.card.herdrRun.runId)
						|| (entry.card.planId && r.planId === entry.card.planId)
					);
					if (touchesActive) {
						let activeEl = document.activeElement;
						let isEditingHere = activeEl && entry.rootEl?.contains(activeEl)
							&& (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT');
						if (isEditingHere) {
							updateLiveRunDomInPlace(entry);
						}
						else {
							renderCardIntoEntry(entry);
						}
					}
				});
			}
		}
		catch (_) {}

		// Global keyboard shortcuts when a Mind Card tab is active
		window.addEventListener('keydown', (e) => {
			if (!e.metaKey && !e.ctrlKey) return;
			if (e.altKey || e.shiftKey) return;
			let activeId = getActiveCardId();
			if (!activeId) return;
			let entry = _openTabs.get(activeId);
			if (!entry || entry.lightboxEl) return;

			if (e.key === 'Enter') {
				let activeEl = document.activeElement;
				if (activeEl && activeEl.classList?.contains('zmc-followup-input')) {
					e.preventDefault();
					e.stopPropagation();
					let sendBtn = entry.rootEl?.querySelector('.zmc-followup-send');
					sendBtn?.click?.();
					return;
				}
				if (typeof entry._primaryHandler === 'function') {
					e.preventDefault();
					e.stopPropagation();
					void entry._primaryHandler();
				}
				return;
			}
			if (e.key === 'o' || e.key === 'O') {
				let runState = getLiveRunState(entry.card);
				if (runState.hasRun) {
					e.preventDefault();
					e.stopPropagation();
					void handleOpenInHerdr(entry);
				}
			}
		}, true);
	}

	function syncDraftFromCard(entry, card, { preserveUiState = false } = {}) {
		let prev = preserveUiState ? (entry.draft || {}) : {};
		let checked = new Set(card.response?.checkedIds || []);
		for (let sec of (card.sections || [])) {
			if (sec.type === 'checklist') {
				for (let it of (sec.items || [])) {
					if (it.checked) checked.add(it.id);
				}
			}
		}
		let dodChecked = new Set((card.dod || []).filter(d => d.checked).map(d => d.id));
		let soulMap = new Map();
		for (let sf of (card.soulFields || [])) {
			let prevVal = prev.soulValues?.get?.(sf.id);
			soulMap.set(sf.id, prevVal !== undefined ? prevVal : (sf.value || ''));
		}
		let defaultPhase = card.kind === 'publish-preview' ? 'preview' : (card.phase || 'soul');
		let defaultPlat = (card.platforms || [])[0]?.id || '';
		entry.draft = {
			selectedOptions: prev.selectedOptions?.size ? prev.selectedOptions : new Set(card.response?.selectedOptions || []),
			text: prev.textDirty ? (prev.text ?? '') : (card.response?.text || card.editor?.initialText || ''),
			textDirty: Boolean(prev.textDirty),
			checkedIds: checked,
			dodCheckedIds: dodChecked,
			soulValues: soulMap,
			activePhase: prev.activePhase || defaultPhase,
			activePlatformId: prev.activePlatformId && (card.platforms || []).some(p => p.id === prev.activePlatformId)
				? prev.activePlatformId
				: defaultPlat,
			showTargetEdit: Boolean(prev.showTargetEdit),
			targetOverride: prev.targetOverride || {
				env: card.herdr?.env || '',
				worktree: card.herdr?.worktree || '',
				branch: card.herdr?.branch || card.pr?.targetBranch || '',
				worktreePath: card.herdr?.worktreePath || card.herdr?.repoPath || '',
			},
			followupText: prev.followupText || '',
			submitting: false,
			sendingFollowup: false,
			nextPendingCard: prev.nextPendingCard || null,
		};
	}

	function showToast(entry, message, duration = 2800) {
		if (!entry?.rootEl) return;
		let toastEl = entry.rootEl.querySelector('.zmc-toast');
		if (!toastEl) {
			toastEl = h('div', { className: 'zmc-toast' });
			entry.rootEl.appendChild(toastEl);
		}
		toastEl.textContent = message;
		toastEl.classList.add('is-visible');
		if (entry.toastTimer) clearTimeout(entry.toastTimer);
		entry.toastTimer = setTimeout(() => {
			toastEl.classList.remove('is-visible');
		}, duration);
	}

	function openLightbox(entry, imgUrl, caption = '') {
		closeLightbox(entry);
		let overlay = h('div', { className: 'zmc-lightbox' });
		let closeBtn = h('button', {
			type: 'button',
			className: 'zmc-lightbox-close',
			title: '关闭预览 (Esc)',
		}, '×');
		let imgEl = h('img', { className: 'zmc-lightbox-img', src: imgUrl, alt: caption || '预览图' });
		let capEl = caption ? h('div', { className: 'zmc-lightbox-caption' }, caption) : null;
		let box = h('div', { className: 'zmc-lightbox-box' }, closeBtn, imgEl, capEl);
		overlay.appendChild(box);
		overlay.addEventListener('click', (e) => {
			if (e.target === overlay || e.target === closeBtn) {
				closeLightbox(entry);
			}
		});
		let onKey = (e) => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				closeLightbox(entry);
			}
		};
		window.addEventListener('keydown', onKey, true);
		entry.lightboxEl = overlay;
		entry._lightboxKeyHandler = onKey;
		entry.rootEl.appendChild(overlay);
	}

	function closeLightbox(entry) {
		if (!entry) return;
		if (entry._lightboxKeyHandler) {
			window.removeEventListener('keydown', entry._lightboxKeyHandler, true);
			entry._lightboxKeyHandler = null;
		}
		if (entry.lightboxEl) {
			entry.lightboxEl.remove();
			entry.lightboxEl = null;
		}
	}

	async function findNextPendingCard(excludeCardId) {
		try {
			let pending = await ZoteroMindPlan.listCards({ status: 'pending' });
			return pending.find(c => c.id !== excludeCardId) || null;
		}
		catch (_) {
			return null;
		}
	}

	function collectSoulValuesArray(entry) {
		let fields = entry.card.soulFields || [];
		return fields.map(sf => ({
			...sf,
			value: entry.draft.soulValues.get(sf.id) ?? sf.value ?? '',
		}));
	}

	function getCleanTargetOverride(entry) {
		let ov = entry.draft.targetOverride || {};
		let out = {};
		for (let k of ['env', 'worktree', 'branch', 'worktreePath']) {
			let v = String(ov[k] || '').trim();
			if (v) out[k] = v;
		}
		return Object.keys(out).length ? out : null;
	}

	async function handleLaunchHerdr(entry, { actionId = 'launch', forceNew = false } = {}) {
		if (entry.draft.submitting) return;
		let card = entry.card;
		let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
		if (!mh?.launchFromCard) {
			showToast(entry, 'ZoteroMindHerdr 不可用，请检查运行状态', 3400);
			return;
		}
		// Enforce required soul fields when in content-soul soul phase
		if (card.kind === 'content-soul' && entry.draft.activePhase === 'soul' && card.soulFields?.length) {
			let missing = card.soulFields.find(sf => sf.required && !String(entry.draft.soulValues.get(sf.id) || '').trim());
			if (missing) {
				showToast(entry, `请先填写必填项：${missing.label}`, 3000);
				return;
			}
		}
		entry.draft.submitting = true;
		renderCardIntoEntry(entry);
		try {
			let res = await mh.launchFromCard(card.id, {
				actionId,
				userConstraint: entry.draft.text,
				selectedOptions: [...entry.draft.selectedOptions],
				text: entry.draft.text,
				soulValues: card.soulFields?.length ? collectSoulValuesArray(entry) : null,
				targetOverride: getCleanTargetOverride(entry),
				forceNew,
			});
			entry.card = res.card;
			entry.draft.textDirty = false;
			syncDraftFromCard(entry, res.card, { preserveUiState: true });
			entry.draft.nextPendingCard = await findNextPendingCard(card.id);
			renderCardIntoEntry(entry);
			showToast(entry, `已发射至 Herdr (${res.run?.env || card.herdr?.env || '1002'}) · 可在此页实时观察进度`, 3400);
		}
		catch (err) {
			Zotero.logError(err);
			entry.draft.submitting = false;
			renderCardIntoEntry(entry);
			showToast(entry, `启动 Herdr 失败：${err.message || err}`, 4200);
		}
	}

	async function handleSyncRadar(entry) {
		if (entry.draft.syncing) return;
		let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
		if (!mh?.syncCardWithRadar) {
			showToast(entry, '当前版本未启用机会雷达同步接口', 3000);
			return;
		}
		entry.draft.syncing = true;
		renderCardIntoEntry(entry);
		try {
			let res = await mh.syncCardWithRadar(entry.card.id);
			entry.draft.syncing = false;
			if (res?.card) {
				entry.card = res.card;
				syncDraftFromCard(entry, res.card, { preserveUiState: true });
			}
			renderCardIntoEntry(entry);
			showToast(entry, res?.card?.radar?.syncNote || '已同步最新机会雷达状态', 3200);
		}
		catch (err) {
			Zotero.logError(err);
			entry.draft.syncing = false;
			renderCardIntoEntry(entry);
			showToast(entry, `同步雷达失败：${err.message || err}`, 4200);
		}
	}

	async function handleBossSend(entry, { textareaEl = null } = {}) {
		if (entry.draft.submitting) return;
		let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
		if (!mh?.sendBossMessageFromCard) {
			showToast(entry, '当前版本未启用 Boss 直发接口', 3000);
			return;
		}
		let msg = String(entry.draft.text || '').trim();
		if (!msg) {
			showToast(entry, '请先写好你自己的破冰话术再发送', 3000);
			textareaEl?.focus?.();
			return;
		}
		entry.draft.submitting = true;
		renderCardIntoEntry(entry);
		showToast(entry, '正在通过 1002 Ego Lite 用你的原话发送 Boss…', 4500);
		try {
			let res = await mh.sendBossMessageFromCard(entry.card.id, {
				action: 'auto',
				message: msg,
			});
			entry.draft.submitting = false;
			if (res?.card) {
				entry.card = res.card;
				syncDraftFromCard(entry, res.card, { preserveUiState: true });
			}
			entry.draft.nextPendingCard = await findNextPendingCard(entry.card.id);
			renderCardIntoEntry(entry);
			if (res?.ok) {
				showToast(entry, '已通过 Boss 发出你的原话，并同步移入雷达跟进池与勾选 Plan', 4200);
			}
			else {
				showToast(entry, `Boss 发送未完成：${res?.error || '请检查 Ego Lite'}`, 5200);
			}
		}
		catch (err) {
			Zotero.logError(err);
			entry.draft.submitting = false;
			renderCardIntoEntry(entry);
			showToast(entry, `Boss 发送失败：${err.message || err}`, 4800);
		}
	}

	async function handleSyncCardStatus(entry) {
		if (entry.draft.syncing) return;
		let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
		if (!mh?.syncCardStatus) {
			showToast(entry, '当前版本未启用 Herdr 状态核对接口', 3200);
			return;
		}
		entry.draft.syncing = true;
		renderCardIntoEntry(entry);
		try {
			let res = await mh.syncCardStatus(entry.card.id, {
				targetOverride: getCleanTargetOverride(entry),
			});
			entry.draft.syncing = false;
			if (res?.card) {
				entry.card = res.card;
				syncDraftFromCard(entry, res.card, { preserveUiState: true });
			}
			renderCardIntoEntry(entry);
			showToast(entry, '已触发 Herdr 核对最新 PR 与 Plan，完成后原地刷新', 3600);
		}
		catch (err) {
			Zotero.logError(err);
			entry.draft.syncing = false;
			renderCardIntoEntry(entry);
			showToast(entry, `核对启动失败：${err.message || err}`, 4200);
		}
	}

	async function handleOpenSyncInHerdr(entry) {
		let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
		if (!mh?.openCardSyncInHerdr) return;
		let res = await mh.openCardSyncInHerdr(entry.card.id);
		if (res?.ok) showToast(entry, '已跳转到 Herdr 核对会话', 2200);
		else showToast(entry, res?.error || '无法打开核对会话', 3000);
	}

	function renderFreshnessBadge(card) {
		if (card.kind === 'lead-outreach' && card.radar?.oppId) {
			let r = card.radar;
			let stLabel = r.stage || 'radar';
			if (r.syncStatus === 'sent') {
				return h('span', { className: 'zmc-fresh-badge is-fresh', title: r.syncNote || '已通过 Boss 发送并同步雷达' },
					`✓ Boss 已发 · ${stLabel}${r.lastSyncAt ? ` · ${formatTimeShort(r.lastSyncAt)}` : ''}`
				);
			}
			if (r.syncStatus === 'synced') {
				return h('span', { className: 'zmc-fresh-badge is-fresh', title: r.syncNote || '已与机会雷达同步' },
					`✓ 雷达已同步 · ${stLabel}${r.lastSyncAt ? ` · ${formatTimeShort(r.lastSyncAt)}` : ''}`
				);
			}
			if (r.syncStatus === 'error') {
				return h('span', { className: 'zmc-fresh-badge is-error', title: r.syncNote || '雷达同步失败' }, '! 雷达同步异常');
			}
			return h('span', { className: 'zmc-fresh-badge is-unchecked', title: `机会雷达 ${r.oppId} (${r.provider || 'radar'})` },
				`📡 雷达 ${r.oppId} · ${stLabel}`
			);
		}
		if (card.kind !== 'pr-launch' && !card.syncState) return null;
		let ss = card.syncState;
		if (!ss || ss.status === 'idle') {
			return h('span', { className: 'zmc-fresh-badge is-unchecked', title: '尚未通过 Herdr 核对最新仓库与 Plan 状态' }, '○ 未核对最新状态');
		}
		if (ss.status === 'checking') {
			let el = formatElapsed(ss.startedAt);
			return h('span', { className: 'zmc-fresh-badge is-checking is-pulsing', title: ss.lastSnippet || ss.summary || 'Herdr 正在检查最新状态' },
				`● Herdr 核对中${el ? ` · ${el}` : ''}`
			);
		}
		if (ss.status === 'error') {
			return h('span', { className: 'zmc-fresh-badge is-error', title: ss.summary || ss.lastSnippet || '核对失败' }, '! 核对失败');
		}
		let timeStr = ss.checkedAt ? formatTimeShort(ss.checkedAt) : '';
		let commitStr = ss.baseCommit ? ` · ${ss.baseCommit.slice(0, 7)}` : '';
		let label = ss.status === 'updated'
			? `✓ 已同步最新${timeStr ? ` · ${timeStr}` : ''}${commitStr}`
			: `✓ 已是最新${timeStr ? ` · ${timeStr}` : ''}${commitStr}`;
		return h('span', {
			className: 'zmc-fresh-badge is-fresh',
			title: ss.summary || '已与最新代码仓及 Plan 核对一致',
		}, label);
	}

	async function handleOpenInHerdr(entry) {
		let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
		if (!mh?.openCardRunInHerdr) {
			showToast(entry, 'Herdr 控制面不可用');
			return;
		}
		try {
			await mh.openCardRunInHerdr(entry.card.id);
			showToast(entry, '已切换至 Herdr 会话窗口', 2000);
		}
		catch (err) {
			Zotero.logError(err);
			showToast(entry, `打开 Herdr 失败：${err.message || err}`, 3400);
		}
	}

	async function handleSendFollowup(entry) {
		if (entry.draft.sendingFollowup) return;
		let msg = String(entry.draft.followupText || '').trim();
		if (!msg) {
			showToast(entry, '请输入要发给 Herdr 的补充指令');
			return;
		}
		let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
		if (!mh?.sendFollowupToCardRun) {
			showToast(entry, 'Herdr 控制面不可用');
			return;
		}
		entry.draft.sendingFollowup = true;
		renderCardIntoEntry(entry);
		try {
			await mh.sendFollowupToCardRun(entry.card.id, msg);
			entry.draft.followupText = '';
			entry.draft.sendingFollowup = false;
			let fresh = await ZoteroMindPlan.getCard(entry.card.id);
			if (fresh) entry.card = fresh;
			renderCardIntoEntry(entry);
			showToast(entry, '已向运行中的 Herdr 发送补充指令', 2600);
		}
		catch (err) {
			Zotero.logError(err);
			entry.draft.sendingFollowup = false;
			renderCardIntoEntry(entry);
			showToast(entry, `发送失败：${err.message || err}`, 3600);
		}
	}

	async function handleMarkCardDone(entry) {
		if (entry.draft.submitting) return;
		entry.draft.submitting = true;
		renderCardIntoEntry(entry);
		try {
			let updated = await ZoteroMindPlan.updateCard(entry.card.id, {
				status: 'done',
			}, { actor: 'ui', origin: 'ui', reason: 'mark-done' });
			if (updated.planId) {
				try {
					let st = await ZoteroMindPlan.ensureLoaded();
					let pn = st?.nodes?.find(n => n.id === updated.planId);
					if (pn && pn.status !== 'done') {
						await ZoteroMindPlan.updateNode(pn.id, {
							status: 'done',
							appendNote: `[${new Date().toISOString().slice(0, 16).replace('T', ' ')}] 在卡片 ${updated.id} 标记完成`,
						}, { origin: 'ui', actor: 'ui', immediatePersist: true });
					}
				}
				catch (e) {
					Zotero.logError(e);
				}
			}
			entry.card = updated;
			syncDraftFromCard(entry, updated, { preserveUiState: true });
			entry.draft.nextPendingCard = await findNextPendingCard(updated.id);
			renderCardIntoEntry(entry);
			showToast(entry, updated.planId ? '已标记卡片及关联 Plan 完成（标签页保持打开）' : '已标记卡片完成', 3200);
		}
		catch (err) {
			Zotero.logError(err);
			entry.draft.submitting = false;
			renderCardIntoEntry(entry);
			showToast(entry, `标记完成失败：${err.message || err}`, 3600);
		}
	}

	async function handleRespondAction(entry, act, { textareaEl = null } = {}) {
		if (entry.draft.submitting) return;
		let card = entry.card;

		// Primary launch on pr-launch (or decision/content-soul configured with herdr & launch action)
		if (act.id === 'launch' || (card.kind === 'pr-launch' && act.style === 'primary')) {
			return handleLaunchHerdr(entry, { actionId: act.id });
		}

		// Save soulFields if present on content-soul
		if (card.kind === 'content-soul' && entry.draft.activePhase === 'soul' && card.soulFields?.length && act.style === 'primary') {
			let missing = card.soulFields.find(sf => sf.required && !String(entry.draft.soulValues.get(sf.id) || '').trim());
			if (missing) {
				showToast(entry, `请先填写必填项：${missing.label}`, 3000);
				return;
			}
		}

		let isRequireEnforced = card.editor?.required && act.style === 'primary' && !(card.soulFields?.length);
		if (isRequireEnforced && !String(entry.draft.text || '').trim()) {
			showToast(entry, '请先填写必填内容再提交');
			textareaEl?.focus?.();
			return;
		}

		entry.draft.submitting = true;
		renderCardIntoEntry(entry);
		try {
			// Persist soulFields first when present
			if (card.soulFields?.length) {
				let nextSoul = collectSoulValuesArray(entry);
				await ZoteroMindPlan.updateCard(card.id, {
					soulFields: nextSoul,
				}, { actor: 'ui', origin: 'ui', reason: 'soul-save' });
			}
			let combinedText = entry.draft.text;
			if (!String(combinedText || '').trim() && card.soulFields?.length) {
				combinedText = collectSoulValuesArray(entry)
					.filter(f => String(f.value || '').trim())
					.map(f => `${f.label}：${String(f.value).trim()}`)
					.join('\n');
			}
			let res = await ZoteroMindPlan.respondCard(card.id, {
				actionId: act.id,
				selectedOptions: [...entry.draft.selectedOptions],
				text: combinedText,
				checkedIds: [...entry.draft.checkedIds],
			}, { actor: 'ui', origin: 'ui' });
			entry.card = res.card;
			entry.draft.textDirty = false;
			syncDraftFromCard(entry, res.card, { preserveUiState: true });
			entry.draft.nextPendingCard = await findNextPendingCard(card.id);
			renderCardIntoEntry(entry);

			let radarNote = '';
			let mh = window.ZoteroMindHerdr || window.ZoteroMindOrca;
			if (res.card?.radar?.oppId && mh?.pushCardDecisionToRadar) {
				let pushRes = await mh.pushCardDecisionToRadar(res.card.id, {
					actionId: act.id,
					text: combinedText,
				});
				if (pushRes?.card) {
					entry.card = pushRes.card;
					syncDraftFromCard(entry, pushRes.card, { preserveUiState: true });
					renderCardIntoEntry(entry);
				}
				if (pushRes?.ok && !pushRes.skipped) {
					radarNote = ' · 已同步机会雷达';
				}
				else if (pushRes && !pushRes.ok) {
					radarNote = ` · 雷达同步失败(${pushRes.error || '请稍后重试'})`;
				}
			}

			let msg = act.id === 'done'
				? (res.planCompleted ? '已标记完成并直接勾选关联 Plan' : '已标记本卡片为已完成')
				: (res.planCompleted
					? `已提交「${act.label}」并同步完成关联 Plan`
					: `已保存「${act.label}」`);
			showToast(entry, msg + radarNote, 3600);
		}
		catch (err) {
			Zotero.logError(err);
			entry.draft.submitting = false;
			renderCardIntoEntry(entry);
			showToast(entry, `提交失败：${err.message || err}`, 3600);
		}
	}

	// ---- Header & Telemetry Strip ----

	function buildTelemetryText(card) {
		let parts = [];
		if (card.herdr?.env) parts.push(card.herdr.env);
		if (card.herdr?.repoName) parts.push(card.herdr.repoName);
		if (card.herdr?.worktree) parts.push(card.herdr.worktree);
		if (card.pr?.baseBranch || card.pr?.baseCommit) {
			parts.push(`基于 ${card.pr.baseBranch || ''}${card.pr.baseCommit ? `@${card.pr.baseCommit}` : ''}`);
		}
		if (card.herdr?.agent) parts.push(card.herdr.agent);
		return parts.join(' · ');
	}

	function renderHeader(entry) {
		let card = entry.card;
		let meta = ZoteroMindPlan.getCardKindMeta(card.kind);
		let statusInfo = STATUS_META[card.status] || STATUS_META.pending;
		let codeLabel = card.pr?.code ? card.pr.code : meta.shortLabel;

		let topLeft = h('div', { className: 'zmc-eyebrow-left' },
			h('span', { className: `zmc-code-tag is-kind-${card.kind}` }, codeLabel),
			h('span', {
				className: `zmc-status-pill ${statusInfo.cls}${statusInfo.pulse ? ' is-pulsing' : ''}`,
			}, `${statusInfo.dot} ${statusInfo.label}`),
			renderFreshnessBadge(card),
			card.planProjection?.overriddenFromPlan
				? h('span', {
					className: 'zmc-fresh-badge is-fresh',
					title: `已自动投影 Plan 最新改动 (${card.planProjection.planUpdatedAt})`,
				}, `↻ 已同步 Plan · ${formatTimeShort(card.planProjection.planUpdatedAt)}`)
				: null,
			card.updatedAt ? h('span', { className: 'zmc-eyebrow-time' }, formatTimeShort(card.updatedAt)) : null
		);

		let topRight = h('div', { className: 'zmc-eyebrow-tools' });
		if (card.pr?.prUrl) {
			let prBtn = h('button', { type: 'button', className: 'zmc-text-link', title: card.pr.prUrl }, 'PR ↗');
			prBtn.addEventListener('click', () => { try { Zotero.launchURL(card.pr.prUrl); } catch (_) {} });
			topRight.appendChild(prBtn);
		}
		if (card.externalUrl) {
			let extBtn = h('button', { type: 'button', className: 'zmc-text-link', title: card.externalUrl }, `${card.externalLabel || '原帖'} ↗`);
			extBtn.addEventListener('click', () => { try { Zotero.launchURL(card.externalUrl); } catch (_) {} });
			topRight.appendChild(extBtn);
		}
		if (card.planId) {
			let planBtn = h('button', {
				type: 'button',
				className: 'zmc-text-link',
				title: `在「我的计划」定位节点 (${card.planId})`,
			}, '查看 Plan ↗');
			planBtn.addEventListener('click', () => {
				void window.ZoteroMindPlanView?.open?.({ focusNodeId: card.planId });
			});
			topRight.appendChild(planBtn);
		}
		if (entry.draft.nextPendingCard) {
			let nextCard = entry.draft.nextPendingCard;
			let nextBtn = h('button', {
				type: 'button',
				className: 'zmc-text-link is-accent',
				title: `打开下一张待处理卡片（不关闭当前页）：${nextCard.title}`,
			}, '下一张 →');
			nextBtn.addEventListener('click', () => {
				void openCard(nextCard.id);
			});
			topRight.appendChild(nextBtn);
		}

		let eyebrow = h('div', { className: 'zmc-eyebrow' }, topLeft, topRight);
		let titleEl = h('h1', { className: 'zmc-title' }, card.title);
		let leadEl = card.summary ? h('p', { className: 'zmc-lead' }, card.summary) : null;

		// Subtle single-line meta + linked docs bar (zero stacked boxes)
		let metaItems = [];
		for (let m of (card.metrics || [])) {
			metaItems.push(
				h('span', { className: `zmc-meta-item${m.tone ? ` is-tone-${m.tone}` : ''}` },
					m.label ? h('span', { className: 'zmc-meta-k' }, `${m.label} `) : null,
					h('span', { className: 'zmc-meta-v' }, m.value)
				)
			);
		}
		for (let m of (card.meta || [])) {
			metaItems.push(
				h('span', { className: 'zmc-meta-item' },
					m.label ? h('span', { className: 'zmc-meta-k' }, `${m.label} `) : null,
					h('span', { className: 'zmc-meta-v' }, m.value)
				)
			);
		}
		for (let d of (card.linkedDocs || [])) {
			let docLink = h('button', {
				type: 'button',
				className: 'zmc-inline-doc-link',
				title: `打开 Zotero 文档：${d.title} (${d.key})`,
			}, `📄 ${d.title || d.key} ↗`);
			docLink.addEventListener('click', () => {
				void ZoteroMindPlan.openDocument(d.key);
			});
			metaItems.push(docLink);
		}

		let metaRow = metaItems.length ? h('div', { className: 'zmc-header-meta' }, metaItems) : null;
		return h('header', { className: 'zmc-header' }, eyebrow, titleEl, leadEl, metaRow);
	}

	// ---- Editorial Vertical Content Sections (Flat, Zero Nested Boxes) ----

	function renderBaselineBlock(card) {
		let prereqs = card.planProjection?.prereqs || [];
		let staticItems = card.completedBaseline || [];
		if (!prereqs.length && !staticItems.length) return null;
		let statusIcon = (st) => (st === 'merged' || st === 'done' ? '✓' : (st === 'in_flight' || st === 'in_progress' ? '●' : '○'));
		let statusCls = (st) => (st === 'merged' || st === 'done' ? 'merged' : (st === 'in_flight' || st === 'in_progress' ? 'in_flight' : 'ready'));

		let rows = [];
		for (let p of prereqs) {
			let cls = statusCls(p.status);
			let jumpBtn = h('button', {
				type: 'button',
				className: 'zmc-rel-link',
				title: p.cardId ? '打开该前置任务卡片' : '在 Plan 中查看该前置节点',
			}, p.title);
			jumpBtn.addEventListener('click', () => {
				if (p.cardId) void openCard(p.cardId);
				else void window.ZoteroMindPlanView?.open?.({ focusNodeId: p.id });
			});
			rows.push(
				h('li', { className: `zmc-baseline-item is-${cls}` },
					h('span', { className: `zmc-base-mark is-${cls}` }, statusIcon(p.status)),
					h('span', { className: 'zmc-base-id' }, p.isDone ? '前置已完成' : (p.status === 'in_progress' ? '前置进行中' : '前置待开始')),
					h('span', { className: 'zmc-base-text' },
						jumpBtn,
						p.deliverable ? ` — ${p.deliverable}` : ''
					)
				)
			);
		}
		for (let b of staticItems) {
			let cls = statusCls(b.status || 'merged');
			rows.push(
				h('li', { className: `zmc-baseline-item is-${cls}` },
					h('span', { className: `zmc-base-mark is-${cls}` }, statusIcon(b.status || 'merged')),
					h('span', { className: 'zmc-base-id' }, b.id),
					h('span', { className: 'zmc-base-text' }, b.summary)
				)
			);
		}

		return h('section', { className: 'zmc-section zmc-baseline-section' },
			h('h2', { className: 'zmc-sec-heading' }, prereqs.length ? '之前做完了什么 & 前置依赖（实时同步 Plan）' : '之前做完了什么'),
			h('ul', { className: 'zmc-baseline-list' }, rows)
		);
	}

	function renderPlanRelationsFooter(card) {
		let proj = card.planProjection;
		if (!proj) return null;
		let hasUnblocks = Array.isArray(proj.unblocks) && proj.unblocks.length > 0;
		let hasDeliv = Boolean(proj.deliverable);
		if (!hasUnblocks && !hasDeliv) return null;

		let children = [];
		if (hasDeliv) {
			children.push(
				h('div', { className: 'zmc-rel-row' },
					h('span', { className: 'zmc-rel-k' }, '预期产物'),
					h('span', { className: 'zmc-rel-v' }, proj.deliverable)
				)
			);
		}
		if (hasUnblocks) {
			children.push(
				h('div', { className: 'zmc-rel-row' },
					h('span', { className: 'zmc-rel-k' }, '完成后解锁'),
					h('div', { className: 'zmc-rel-chips' },
						proj.unblocks.map(u => {
							let chip = h('button', {
								type: 'button',
								className: `zmc-rel-chip${u.isDone ? ' is-done' : ''}`,
								title: u.cardId ? '打开下游卡片' : '在 Plan 中定位下游节点',
							}, `${u.isDone ? '✓ ' : ''}${u.title} ↗`);
							chip.addEventListener('click', () => {
								if (u.cardId) void openCard(u.cardId);
								else void window.ZoteroMindPlanView?.open?.({ focusNodeId: u.id });
							});
							return chip;
						})
					)
				)
			);
		}
		return h('section', { className: 'zmc-section zmc-relations-section' }, children);
	}

	function renderInScopeBlock(card) {
		let items = card.scope?.inScope || [];
		if (!items.length) return null;
		return h('section', { className: 'zmc-section zmc-inscope-section' },
			h('h2', { className: 'zmc-sec-heading' }, '这次要做什么'),
			h('ol', { className: 'zmc-do-list' },
				items.map((item, idx) => {
					let docLink = null;
					if (item.docKey || item.docSection) {
						docLink = h('button', {
							type: 'button',
							className: 'zmc-subtle-ref',
							title: item.docKey ? `打开参考文档 (${item.docKey})` : item.docSection,
						}, `${item.docSection || item.docKey} ↗`);
						if (item.docKey) {
							docLink.addEventListener('click', () => {
								void ZoteroMindPlan.openDocument(item.docKey);
							});
						}
					}
					return h('li', { className: 'zmc-do-item' },
						h('div', { className: 'zmc-do-num' }, String(idx + 1)),
						h('div', { className: 'zmc-do-body' },
							h('div', { className: 'zmc-do-head' },
								h('span', { className: 'zmc-do-title' }, item.title || '改动项'),
								docLink
							),
							item.detail ? h('p', { className: 'zmc-do-detail' }, item.detail) : null,
							item.paths?.length
								? h('div', { className: 'zmc-path-row' },
									item.paths.map(p => h('code', { className: 'zmc-path-tag' }, p))
								)
								: null
						)
					);
				})
			)
		);
	}

	function renderOutOfScopeBlock(card) {
		let items = card.scope?.outOfScope || [];
		if (!items.length) return null;
		return h('section', { className: 'zmc-section zmc-outscope-section' },
			h('h2', { className: 'zmc-sec-heading is-warn' }, '这次明确不做（边界）'),
			h('div', { className: 'zmc-redline-callout' },
				h('ul', { className: 'zmc-redline-list' },
					items.map(red =>
						h('li', { className: 'zmc-redline-item' },
							h('span', { className: 'zmc-redline-x' }, '×'),
							h('span', { className: 'zmc-redline-text' }, red)
						)
					)
				)
			)
		);
	}

	function renderDodBlock(entry, { title = '怎么算做完' } = {}) {
		let dod = entry.card.dod || [];
		if (!dod.length) return null;
		let total = dod.length;
		let doneCount = dod.filter(d => entry.draft.dodCheckedIds.has(d.id)).length;
		let countEl = h('span', { className: 'zmc-sec-count' }, `${doneCount} / ${total}`);

		let listEl = h('div', { className: 'zmc-dod-list' },
			dod.map(item => {
				let checked = entry.draft.dodCheckedIds.has(item.id);
				let cb = h('input', {
					type: 'checkbox',
					className: 'zmc-dod-checkbox',
					checked,
				});
				let row = h('label', { className: `zmc-dod-row${checked ? ' is-checked' : ''}` },
					cb,
					h('div', { className: 'zmc-dod-body' },
						h('span', { className: 'zmc-dod-text' }, item.text),
						item.command ? h('code', { className: 'zmc-dod-cmd' }, item.command) : null
					)
				);
				cb.addEventListener('change', async () => {
					if (cb.checked) entry.draft.dodCheckedIds.add(item.id);
					else entry.draft.dodCheckedIds.delete(item.id);
					row.classList.toggle('is-checked', cb.checked);
					let cur = dod.filter(x => entry.draft.dodCheckedIds.has(x.id)).length;
					countEl.textContent = `${cur} / ${total}`;
					try {
						await ZoteroMindPlan.updateCard(entry.card.id, {
							dodCheckedIds: [...entry.draft.dodCheckedIds],
						}, { actor: 'ui', origin: 'ui', reason: 'dod-toggle' });
					}
					catch (err) {
						Zotero.logError(err);
						showToast(entry, `保存勾选失败：${err.message || err}`);
					}
				});
				return row;
			})
		);

		return h('section', { className: 'zmc-section zmc-dod-section' },
			h('div', { className: 'zmc-sec-head-row' },
				h('h2', { className: 'zmc-sec-heading' }, title),
				countEl
			),
			listEl
		);
	}

	function renderComparisonMatrix(card) {
		let cm = card.comparisonMatrix;
		if (!cm || (!cm.columns?.length && !cm.rows?.length)) return null;
		return h('section', { className: 'zmc-panel' },
			h('div', { className: 'zmc-panel-head' },
				h('h2', { className: 'zmc-panel-title' }, '方案对比矩阵')
			),
			h('div', { className: 'zmc-table-wrap' },
				h('table', { className: 'zmc-table' },
					cm.columns?.length
						? h('thead', null, h('tr', null, cm.columns.map(col => h('th', null, col))))
						: null,
					h('tbody', null,
						(cm.rows || []).map(row =>
							h('tr', null, row.map((cell, ci) => h('td', { className: ci === 0 ? 'is-dim-col' : '' }, cell)))
						)
					)
				)
			)
		);
	}

	function renderOptionsPanel(entry) {
		let card = entry.card;
		if (!card.options?.length) return null;
		let listEl = h('div', { className: 'zmc-options-list' });
		let paint = () => {
			listEl.replaceChildren(...card.options.map(opt => {
				let selected = entry.draft.selectedOptions.has(opt.id);
				let btn = h('button', {
					type: 'button',
					className: `zmc-option-card${selected ? ' is-selected' : ''}${opt.recommended ? ' is-recommended' : ''}`,
				},
					h('span', { className: `zmc-option-ind${card.multiSelect ? ' is-multi' : ''}` }, selected ? '✓' : ''),
					h('div', { className: 'zmc-option-body' },
						h('div', { className: 'zmc-option-head' },
							h('span', { className: 'zmc-option-label' }, opt.label),
							opt.recommended ? h('span', { className: 'zmc-option-rec' }, '推荐') : null
						),
						opt.desc ? h('div', { className: 'zmc-option-desc' }, opt.desc) : null
					)
				);
				btn.addEventListener('click', () => {
					if (card.multiSelect) {
						if (entry.draft.selectedOptions.has(opt.id)) entry.draft.selectedOptions.delete(opt.id);
						else entry.draft.selectedOptions.add(opt.id);
					}
					else {
						entry.draft.selectedOptions.clear();
						entry.draft.selectedOptions.add(opt.id);
					}
					paint();
				});
				return btn;
			}));
		};
		paint();
		return h('section', { className: 'zmc-panel' },
			h('div', { className: 'zmc-panel-head' },
				h('h2', { className: 'zmc-panel-title' }, card.multiSelect ? '备选方案（可多选）' : '备选方案（单选拍板）')
			),
			listEl
		);
	}

	function renderPlatformsPreview(entry) {
		let platforms = entry.card.platforms || [];
		if (!platforms.length) {
			return h('section', { className: 'zmc-panel' },
				h('div', { className: 'zmc-panel-head' },
					h('h2', { className: 'zmc-panel-title' }, '多平台终审预览')
				),
				h('div', { className: 'zmc-empty-note' }, '当前尚未生成多平台预览文案；可先在「阶段 1：写入灵魂」填写核心观点并派发排版。')
			);
		}
		let activePlat = platforms.find(p => p.id === entry.draft.activePlatformId) || platforms[0];
		entry.draft.activePlatformId = activePlat.id;

		let tabsEl = h('div', { className: 'zmc-platform-tabs' },
			platforms.map(p => {
				let isAct = p.id === activePlat.id;
				let tab = h('button', {
					type: 'button',
					className: `zmc-plat-tab${isAct ? ' is-active' : ''}`,
				}, p.name);
				tab.addEventListener('click', () => {
					entry.draft.activePlatformId = p.id;
					renderCardIntoEntry(entry);
				});
				return tab;
			})
		);

		let copyPlatBtn = h('button', {
			type: 'button',
			className: 'zmc-ghost-btn',
			title: '复制当前平台完整文案与标签',
		}, '📋 复制正文');
		copyPlatBtn.addEventListener('click', async () => {
			let full = [
				activePlat.title || '',
				activePlat.body || '',
				activePlat.tags?.length ? activePlat.tags.map(t => (t.startsWith('#') ? t : `#${t}`)).join(' ') : '',
			].filter(Boolean).join('\n\n');
			let ok = await copyTextToClipboard(full);
			showToast(entry, ok ? `已复制「${activePlat.name}」正文` : '复制失败，请手动 Cmd+C');
		});

		return h('section', { className: 'zmc-panel zmc-platform-panel' },
			h('div', { className: 'zmc-panel-head' },
				tabsEl,
				copyPlatBtn
			),
			activePlat.title ? h('div', { className: 'zmc-plat-title' }, activePlat.title) : null,
			h('div', { className: 'zmc-plat-body' }, activePlat.body || '（暂无正文）'),
			activePlat.tags?.length
				? h('div', { className: 'zmc-plat-tags' },
					activePlat.tags.map(t => h('span', { className: 'zmc-plat-tag' }, t.startsWith('#') ? t : `#${t}`))
				)
				: null,
			activePlat.note ? h('div', { className: 'zmc-plat-note' }, `备注：${activePlat.note}`) : null
		);
	}

	function renderSection(entry, sec) {
		if (!sec || !sec.type) return null;

		if (sec.type === 'bullets') {
			if (!sec.items?.length) return null;
			return h('section', { className: 'zmc-panel' },
				sec.title ? h('div', { className: 'zmc-panel-head' }, h('h2', { className: 'zmc-panel-title' }, sec.title)) : null,
				h('ul', { className: 'zmc-bullets' },
					sec.items.map(item => h('li', { className: 'zmc-bullet-item' }, item))
				)
			);
		}

		if (sec.type === 'table') {
			if (!sec.headers?.length && !sec.rows?.length) return null;
			return h('section', { className: 'zmc-panel' },
				sec.title ? h('div', { className: 'zmc-panel-head' }, h('h2', { className: 'zmc-panel-title' }, sec.title)) : null,
				h('div', { className: 'zmc-table-wrap' },
					h('table', { className: 'zmc-table' },
						sec.headers?.length
							? h('thead', null, h('tr', null, sec.headers.map(hdr => h('th', null, hdr))))
							: null,
						h('tbody', null,
							(sec.rows || []).map(row =>
								h('tr', null, row.map(cell => h('td', null, cell)))
							)
						)
					)
				)
			);
		}

		if (sec.type === 'checklist') {
			if (!sec.items?.length) return null;
			let total = sec.items.length;
			let doneCount = sec.items.filter(it => entry.draft.checkedIds.has(it.id)).length;
			let counterEl = h('span', { className: 'zmc-panel-badge is-mono' }, `${doneCount}/${total}`);

			let listEl = h('div', { className: 'zmc-dod-list' },
				sec.items.map((it) => {
					let isChecked = entry.draft.checkedIds.has(it.id);
					let checkbox = h('input', {
						type: 'checkbox',
						className: 'zmc-dod-checkbox',
						checked: isChecked,
					});
					let rowEl = h('div', {
						className: `zmc-check-row${isChecked ? ' is-checked' : ''}`,
					});
					checkbox.addEventListener('change', async () => {
						if (checkbox.checked) entry.draft.checkedIds.add(it.id);
						else entry.draft.checkedIds.delete(it.id);
						rowEl.classList.toggle('is-checked', checkbox.checked);
						let curDone = sec.items.filter(x => entry.draft.checkedIds.has(x.id)).length;
						counterEl.textContent = `${curDone}/${total}`;
						try {
							await ZoteroMindPlan.updateCard(entry.card.id, {
								checkedIds: [...entry.draft.checkedIds],
							}, { actor: 'ui', origin: 'ui', reason: 'check-toggle' });
						}
						catch (err) {
							Zotero.logError(err);
							showToast(entry, `保存勾选项失败：${err.message || err}`);
						}
					});

					let labelEl = h('label', { className: 'zmc-check-label' },
						checkbox,
						h('span', { className: 'zmc-dod-text' }, it.text)
					);
					rowEl.appendChild(labelEl);

					let rightBadges = [];
					if (it.tag) rightBadges.push(h('span', { className: 'zmc-check-tag' }, it.tag));
					if (it.docKey) {
						let docBtn = h('button', {
							type: 'button',
							className: 'zmc-doc-ref-chip',
							title: `在 Zotero Reader 中打开文档 (${it.docKey})`,
						}, `${it.docKey} ↗`);
						docBtn.addEventListener('click', (e) => {
							e.stopPropagation();
							void ZoteroMindPlan.openDocument(it.docKey);
						});
						rightBadges.push(docBtn);
					}
					if (rightBadges.length) {
						rowEl.appendChild(h('div', { className: 'zmc-check-actions' }, rightBadges));
					}
					return rowEl;
				})
			);

			return h('section', { className: 'zmc-panel' },
				h('div', { className: 'zmc-panel-head' },
					h('h2', { className: 'zmc-panel-title' }, sec.title || '核验清单'),
					counterEl
				),
				listEl
			);
		}

		if (sec.type === 'media') {
			if (!sec.items?.length) return null;
			return h('section', { className: 'zmc-panel' },
				sec.title ? h('div', { className: 'zmc-panel-head' }, h('h2', { className: 'zmc-panel-title' }, sec.title)) : null,
				h('div', { className: 'zmc-media-grid' },
					sec.items.map((m) => {
						let imgUrl = toSafeFileUrl(m.path);
						let img = h('img', {
							className: 'zmc-media-thumb',
							src: imgUrl,
							alt: m.caption || '配图',
							loading: 'lazy',
						});
						let fig = h('figure', {
							className: 'zmc-media-item',
							title: '点击查看大图',
						},
							h('div', { className: 'zmc-media-frame' }, img),
							m.caption ? h('figcaption', { className: 'zmc-media-caption' }, m.caption) : null
						);
						fig.addEventListener('click', () => openLightbox(entry, imgUrl, m.caption || ''));
						return fig;
					})
				)
			);
		}

		if (sec.type === 'link') {
			if (!sec.url) return null;
			let linkBtn = h('button', {
				type: 'button',
				className: 'zmc-link-btn',
				title: sec.url,
			},
				h('span', null, '🔗'),
				h('span', null, sec.label || sec.url),
				h('span', { className: 'zmc-link-arrow' }, '↗')
			);
			linkBtn.addEventListener('click', () => {
				try { Zotero.launchURL(sec.url); }
				catch (err) {
					Zotero.logError(err);
					showToast(entry, `无法打开链接：${sec.url}`);
				}
			});
			return h('section', { className: 'zmc-panel' },
				sec.title ? h('div', { className: 'zmc-panel-head' }, h('h2', { className: 'zmc-panel-title' }, sec.title)) : null,
				linkBtn
			);
		}

		return null;
	}

	function renderBodyFlow(entry) {
		let card = entry.card;
		let body = h('main', { className: 'zmc-flow' });

		// Phase Switcher for content-soul (and legacy publish-preview)
		if (card.kind === 'content-soul' || card.kind === 'publish-preview') {
			let curPhase = entry.draft.activePhase || (card.kind === 'publish-preview' ? 'preview' : 'soul');
			let phaseBar = h('div', { className: 'zmc-phase-switcher' },
				[
					{ id: 'soul', label: '阶段 1 · 写核心观点' },
					{ id: 'preview', label: `阶段 2 · 多平台终审${card.platforms?.length ? ` (${card.platforms.length})` : ''}` },
				].map(ph => {
					let btn = h('button', {
						type: 'button',
						className: `zmc-phase-pill${curPhase === ph.id ? ' is-active' : ''}`,
					}, ph.label);
					btn.addEventListener('click', () => {
						entry.draft.activePhase = ph.id;
						renderCardIntoEntry(entry);
					});
					return btn;
				})
			);
			body.appendChild(phaseBar);
		}

		let baseBlock = renderBaselineBlock(card);
		if (baseBlock) body.appendChild(baseBlock);

		let inScopeBlock = renderInScopeBlock(card);
		if (inScopeBlock) body.appendChild(inScopeBlock);

		let outScopeBlock = renderOutOfScopeBlock(card);
		if (outScopeBlock) body.appendChild(outScopeBlock);

		let matrixBlock = renderComparisonMatrix(card);
		if (matrixBlock) body.appendChild(matrixBlock);

		let optBlock = renderOptionsPanel(entry);
		if (optBlock) body.appendChild(optBlock);

		if ((card.kind === 'content-soul' || card.kind === 'publish-preview') && entry.draft.activePhase === 'preview') {
			body.appendChild(renderPlatformsPreview(entry));
		}

		let dodBlock = renderDodBlock(entry, { title: '怎么算做完' });
		if (dodBlock) body.appendChild(dodBlock);

		let relBlock = renderPlanRelationsFooter(card);
		if (relBlock) body.appendChild(relBlock);

		for (let sec of (card.sections || [])) {
			let rendered = renderSection(entry, sec);
			if (rendered) body.appendChild(rendered);
		}

		return body;
	}

	// ---- Bottom Decision & Execution Dock (Always at Bottom, Spacious, Zero Truncation) ----

	function renderCompactTargetStrip(entry) {
		let card = entry.card;
		if (!card.herdr) return null;
		let ov = entry.draft.targetOverride || {};
		let effEnv = ov.env || card.herdr.env || '1002';
		let effRepo = card.herdr.repoName || '';
		let effWt = ov.worktree || card.herdr.worktree || '';
		let effBranch = ov.branch || card.herdr.branch || card.pr?.targetBranch || '';
		let effAgent = card.herdr.agent || 'agy';

		let summaryParts = [effEnv, effRepo, effWt, effBranch, effAgent].filter(Boolean);

		let toggleBtn = h('button', {
			type: 'button',
			className: 'zmc-text-link',
		}, entry.draft.showTargetEdit ? '收起配置 ▴' : '修改目标 ▾');
		toggleBtn.addEventListener('click', () => {
			entry.draft.showTargetEdit = !entry.draft.showTargetEdit;
			renderCardIntoEntry(entry);
		});

		let editPanel = null;
		if (entry.draft.showTargetEdit) {
			let makeInput = (label, key, placeholder) => {
				let inp = h('input', {
					type: 'text',
					className: 'zmc-target-input',
					placeholder,
					value: entry.draft.targetOverride[key] || '',
				});
				inp.addEventListener('input', () => {
					entry.draft.targetOverride[key] = inp.value;
				});
				return h('label', { className: 'zmc-target-field' },
					h('span', { className: 'zmc-target-field-label' }, label),
					inp
				);
			};
			editPanel = h('div', { className: 'zmc-target-edit-grid' },
				makeInput('机器环境', 'env', '1002 / local'),
				makeInput('Worktree', 'worktree', 'wt-fx-pr-g1'),
				makeInput('目标分支', 'branch', 'feat/...'),
				makeInput('目录路径', 'worktreePath', '/Users/anner/...')
			);
		}

		return h('div', { className: 'zmc-dock-target' },
			h('div', { className: 'zmc-dock-target-line' },
				h('span', { className: 'zmc-dock-target-k' }, '执行环境'),
				h('code', { className: 'zmc-dock-target-v', title: summaryParts.join(' · ') }, summaryParts.join(' · ')),
				toggleBtn
			),
			editPanel
		);
	}

	function renderLiveHerdrStrip(entry, runState) {
		let rMeta = RUN_STATE_META[runState.status] || RUN_STATE_META.working;
		let locParts = [runState.env || entry.card.herdr?.env || '1002'];
		if (runState.workspaceId) locParts.push(runState.workspaceId);
		if (runState.tabId) locParts.push(runState.tabId);
		else if (runState.paneId) locParts.push(runState.paneId);
		let elapsed = formatElapsed(runState.startedAt || runState.updatedAt);

		let openBtn = h('button', {
			type: 'button',
			className: 'zmc-btn-primary is-herdr',
		},
			h('span', null, '↗ 在 Herdr 中打开'),
			h('kbd', { className: 'zmc-kbd' }, '⌘O')
		);
		openBtn.addEventListener('click', () => void handleOpenInHerdr(entry));

		let followInput = h('input', {
			type: 'text',
			className: 'zmc-followup-input',
			placeholder: '直接给运行中的 Herdr 发一句补充指示…',
			value: entry.draft.followupText || '',
			disabled: !!entry.draft.sendingFollowup,
		});
		followInput.addEventListener('input', () => {
			entry.draft.followupText = followInput.value;
		});
		followInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				void handleSendFollowup(entry);
			}
		});

		let sendBtn = h('button', {
			type: 'button',
			className: 'zmc-btn-subtle',
			disabled: !!entry.draft.sendingFollowup,
		}, entry.draft.sendingFollowup ? '发送中…' : '发送');
		sendBtn.addEventListener('click', () => void handleSendFollowup(entry));

		let relaunchBtn = h('button', {
			type: 'button',
			className: 'zmc-btn-ghost',
			disabled: !!entry.draft.submitting,
		}, '重新发射');
		relaunchBtn.addEventListener('click', () => void handleLaunchHerdr(entry, { actionId: 'launch', forceNew: true }));

		let doneBtn = h('button', {
			type: 'button',
			className: 'zmc-btn-done',
			disabled: !!entry.draft.submitting || entry.card.status === 'done',
		}, entry.card.status === 'done' ? '✓ 已完成' : '✓ 已完成并勾 Plan');
		doneBtn.addEventListener('click', () => void handleMarkCardDone(entry));

		let snippetText = String(runState.lastSnippet || runState.error || '').trim()
			|| (rMeta.pulse ? 'Agent 正在执行中…' : '会话运行就绪，可发追问或打开 Herdr 查看');

		return h('div', { className: `zmc-herdr-live ${rMeta.cls}` },
			h('div', { className: 'zmc-live-top' },
				h('div', { className: 'zmc-live-status-wrap' },
					h('span', { className: `zmc-live-dot ${rMeta.cls}${rMeta.pulse ? ' is-pulsing' : ''}` }),
					h('span', { className: `zmc-live-state ${rMeta.cls}` }, rMeta.label),
					h('span', { className: 'zmc-live-loc' }, locParts.join(' · '))
				),
				elapsed ? h('span', { className: 'zmc-live-elapsed' }, elapsed) : null
			),
			h('div', { className: 'zmc-live-snippet', title: snippetText }, snippetText),
			h('div', { className: 'zmc-live-controls' },
				openBtn,
				doneBtn,
				(() => {
					let isChk = entry.draft.syncing || entry.card.syncState?.status === 'checking';
					let sb = h('button', {
						type: 'button',
						className: `zmc-btn-sync${isChk ? ' is-checking' : ''}`,
						disabled: !!entry.draft.submitting || isChk,
					}, isChk ? '↻ 正在核对…' : '↻ 核对最新状态');
					sb.addEventListener('click', () => void handleSyncCardStatus(entry));
					return sb;
				})(),
				relaunchBtn
			),
			h('div', { className: 'zmc-followup-row' }, followInput, sendBtn)
		);
	}

	function renderBottomDecisionDock(entry) {
		let card = entry.card;
		let runState = getLiveRunState(card);
		let isSoulPhase = (card.kind === 'content-soul' || card.kind === 'publish-preview') && entry.draft.activePhase === 'soul';
		let isPreviewPhase = (card.kind === 'content-soul' || card.kind === 'publish-preview') && entry.draft.activePhase === 'preview';

		let dock = h('footer', { className: 'zmc-decision-dock' });

		// Compact 1-line Herdr target strip (collapsed by default)
		let targetStrip = renderCompactTargetStrip(entry);
		if (targetStrip) dock.appendChild(targetStrip);

		// Opportunity Radar live channel strip on lead-outreach cards
		if (card.kind === 'lead-outreach' && card.radar?.oppId) {
			let r = card.radar;
			let infoBits = [
				`雷达 ${r.oppId}`,
				r.company || '',
				r.bossName ? `${r.bossName}${r.bossTitle ? ` (${r.bossTitle})` : ''}` : (r.provider || ''),
				r.stage || '',
				r.greeted ? '已打招呼' : (r.canBossSend ? '未打招呼' : ''),
			].filter(Boolean);
			let rBarCls = r.syncStatus === 'error' ? 'is-error' : (r.syncStatus === 'sent' || r.syncStatus === 'synced' ? 'is-up_to_date' : '');
			let rMsg = r.syncNote || (r.awaitingReply && r.lastMsg ? `对方最新消息：「${r.lastMsg}」` : infoBits.join(' · '));
			dock.appendChild(
				h('div', { className: `zmc-sync-bar ${rBarCls}` },
					h('span', { className: `zmc-sync-dot ${rBarCls}` }),
					h('span', { className: 'zmc-sync-msg', title: infoBits.join(' · ') }, rMsg),
					h('div', { className: 'zmc-sync-bar-right' },
						h('span', { className: 'zmc-eyebrow-time' }, r.canBossSend ? 'Boss 通道就绪' : '手动原帖通道')
					)
				)
			);
		}

		// Live / Latest Sync Status strip (when Herdr is checking or has a sync summary)
		let ss = card.syncState;
		if (ss && (ss.status === 'checking' || ss.status === 'updated' || ss.status === 'up_to_date' || ss.status === 'error')) {
			let isChecking = ss.status === 'checking';
			let syncRight = h('div', { className: 'zmc-sync-bar-right' });
			if (ss.runId && isChecking) {
				let viewBtn = h('button', { type: 'button', className: 'zmc-text-link is-accent' }, '查看 Herdr ↗');
				viewBtn.addEventListener('click', () => void handleOpenSyncInHerdr(entry));
				syncRight.appendChild(viewBtn);
			}
			else if (ss.checkedAt) {
				syncRight.appendChild(h('span', { className: 'zmc-eyebrow-time' }, formatTimeShort(ss.checkedAt)));
			}
			let syncMsg = isChecking
				? (ss.lastSnippet || ss.summary || '正在通过 Herdr 检查最新 PR 与 Plan…')
				: (ss.summary || (ss.status === 'error' ? '核对失败，可重新核对' : '已核对最新代码仓与 Plan，当前卡片已是最新'));
			dock.appendChild(
				h('div', { className: `zmc-sync-bar is-${ss.status}` },
					h('span', { className: `zmc-sync-dot is-${ss.status}${isChecking ? ' is-pulsing' : ''}` }),
					h('span', { className: 'zmc-sync-msg', title: syncMsg }, syncMsg),
					syncRight
				)
			);
		}

		// Live Herdr status & follow-up controls if active
		if (runState.hasRun) {
			dock.appendChild(renderLiveHerdrStrip(entry, runState));
		}

		// Show pre-launch / decision / soul / outreach inputs & action bar
		if (!runState.hasRun || card.kind !== 'pr-launch') {
			// Soul multi-field editor
			if (isSoulPhase && card.soulFields?.length) {
				dock.appendChild(h('div', { className: 'zmc-soul-note' }, '写下你自己的原话，AI 排版时一字不改'));
				for (let sf of card.soulFields) {
					let curVal = entry.draft.soulValues.get(sf.id) ?? sf.value ?? '';
					let cnt = h('span', { className: 'zmc-char-cnt' }, `${curVal.length} 字`);
					let ta = h('textarea', {
						className: 'zmc-textarea',
						rows: 3,
						placeholder: sf.placeholder || `填写 ${sf.label}…`,
						value: curVal,
					});
					ta.value = curVal;
					ta.addEventListener('input', () => {
						entry.draft.soulValues.set(sf.id, ta.value);
						cnt.textContent = `${ta.value.length} 字`;
					});
					dock.appendChild(
						h('div', { className: 'zmc-field-group' },
							h('div', { className: 'zmc-field-head' },
								h('label', { className: 'zmc-field-label' }, sf.label, sf.required ? h('span', { className: 'zmc-req' }, ' *') : null),
								cnt
							),
							ta
						)
					);
				}
			}

			// Single spacious editor
			let showSingleEditor = !(isSoulPhase && card.soulFields?.length) && (card.editor || card.kind === 'pr-launch');
			let textareaEl = null;
			if (showSingleEditor) {
				let labelText = card.kind === 'pr-launch'
					? '补充要求或完成备注（可选）'
					: (card.editor?.label || '补充说明（可选）');
				let placeholderText = card.kind === 'pr-launch'
					? '要发给 Herdr 的额外要求，或者已完成时的 PR 链接 / 备注…'
					: (card.editor?.placeholder || '写下你的备注…');
				let charCountEl = h('span', { className: 'zmc-char-cnt' }, `${(entry.draft.text || '').length} 字`);
				textareaEl = h('textarea', {
					className: 'zmc-textarea',
					rows: card.kind === 'lead-outreach' ? 5 : 3,
					placeholder: placeholderText,
					value: entry.draft.text || '',
				});
				textareaEl.value = entry.draft.text || '';
				textareaEl.addEventListener('input', () => {
					entry.draft.text = textareaEl.value;
					entry.draft.textDirty = true;
					charCountEl.textContent = `${textareaEl.value.length} 字`;
				});

				let headRight = h('div', { className: 'zmc-field-head-right' }, charCountEl);
				if (card.kind === 'lead-outreach' || card.editor?.copyable) {
					let copyBtn = h('button', { type: 'button', className: 'zmc-text-link' }, card.externalUrl ? '📋 复制并打开原帖 ↗' : '📋 复制话术');
					copyBtn.addEventListener('click', async () => {
						let txt = String(textareaEl.value || '').trim();
						if (txt) await copyTextToClipboard(txt);
						if (card.externalUrl) { try { Zotero.launchURL(card.externalUrl); } catch (_) {} }
						showToast(entry, txt ? '已复制内容' : '暂无可复制内容');
					});
					headRight.appendChild(copyBtn);
				}
				if (isPreviewPhase && card.platforms?.length) {
					let copyCurBtn = h('button', { type: 'button', className: 'zmc-text-link' }, '📋 复制当前平台正文');
					copyCurBtn.addEventListener('click', async () => {
						let p = card.platforms.find(x => x.id === entry.draft.activePlatformId) || card.platforms[0];
						if (!p) return;
						let full = [p.title, p.body, p.tags?.map(t => (t.startsWith('#') ? t : `#${t}`)).join(' ')].filter(Boolean).join('\n\n');
						let ok = await copyTextToClipboard(full);
						showToast(entry, ok ? `已复制「${p.name}」正文` : '复制失败');
					});
					headRight.appendChild(copyCurBtn);
				}

				dock.appendChild(
					h('div', { className: 'zmc-field-group' },
						h('div', { className: 'zmc-field-head' },
							h('label', { className: 'zmc-field-label' }, labelText),
							headRight
						),
						textareaEl
					)
				);
			}

			// Actions bar: Left = [Primary CTA] + [✓ 已完成并勾 Plan] | Right = [仅确认] [暂缓] [跳过]
			let actions = card.actions || [];
			let primaryAct = actions.find(a => a.style === 'primary') || actions[0] || null;
			let otherActs = actions.filter(a => a !== primaryAct && a.id !== 'done' && a.style !== 'done');
			let doneAct = actions.find(a => a.id === 'done' || a.style === 'done')
				|| { id: 'done', label: '✓ 已完成并勾 Plan', style: 'done', status: 'done', completesPlan: true };

			let primaryLabel = primaryAct?.label || '确认';
			let primaryFn = null;
			if (card.kind === 'pr-launch') {
				primaryLabel = '⚡ 确认并在 Herdr 启动';
				primaryFn = () => handleLaunchHerdr(entry, { actionId: primaryAct?.id || 'launch' });
			}
			else if (card.kind === 'decision') {
				if (card.herdr) {
					primaryLabel = '⚡ 拍板并在 Herdr 启动';
					primaryFn = () => handleLaunchHerdr(entry, { actionId: primaryAct?.id || 'approve' });
				}
				else {
					primaryLabel = `✓ ${primaryAct?.label || '拍板确认'}`;
					primaryFn = () => handleRespondAction(entry, primaryAct || { id: 'approve', label: '拍板确认', style: 'primary', status: 'approved', completesPlan: true }, { textareaEl });
				}
			}
			else if (card.kind === 'lead-outreach') {
				if (card.radar?.canBossSend) {
					primaryLabel = card.radar.greeted || card.radar.sourceKind === 'chat_inbox'
						? '⚡ 用我的原话在 Boss 回复'
						: '⚡ 用我的原话在 Boss 打招呼';
					primaryFn = () => handleBossSend(entry, { textareaEl });
				}
				else {
					primaryLabel = card.radar?.oppId ? '✓ 已建联并同步雷达' : `✓ ${primaryAct?.label || '标记已建联'}`;
					primaryFn = () => handleRespondAction(entry, primaryAct || { id: 'contacted', label: '标记已建联', style: 'primary', status: 'approved', completesPlan: true }, { textareaEl });
				}
			}
			else if (isSoulPhase) {
				primaryLabel = card.herdr ? '⚡ 锁定观点并派发排版' : '✓ 锁定观点';
				primaryFn = card.herdr
					? () => handleLaunchHerdr(entry, { actionId: primaryAct?.id || 'submit' })
					: () => handleRespondAction(entry, primaryAct || { id: 'submit', label: '锁定观点', style: 'primary', status: 'submitted', completesPlan: true }, { textareaEl });
			}
			else if (isPreviewPhase) {
				primaryLabel = '🚀 确认零改写发布';
				primaryFn = () => handleRespondAction(entry, primaryAct || { id: 'approve', label: '确认零改写发布', style: 'primary', status: 'approved', completesPlan: true }, { textareaEl });
			}
			else if (primaryAct) {
				primaryFn = () => handleRespondAction(entry, primaryAct, { textareaEl });
			}

			if (!runState.hasRun && primaryFn) entry._primaryHandler = primaryFn;

			let leftBtns = [];
			if (primaryFn) {
				let pBtn = h('button', {
					type: 'button',
					className: 'zmc-btn-primary',
					disabled: !!entry.draft.submitting,
				},
					h('span', null, entry.draft.submitting ? '正在处理…' : primaryLabel),
					h('kbd', { className: 'zmc-kbd' }, '⌘↵')
				);
				pBtn.addEventListener('click', () => void primaryFn());
				leftBtns.push(pBtn);
			}

			let doneBtn = h('button', {
				type: 'button',
				className: 'zmc-btn-done',
				title: '任务已完成：标记本卡完成并直接勾选关联 Plan（不关闭本页）',
				disabled: !!entry.draft.submitting || card.status === 'done',
			}, card.status === 'done' ? '✓ 已完成' : '✓ 已完成并勾 Plan');
			doneBtn.addEventListener('click', () => void handleRespondAction(entry, doneAct, { textareaEl }));
			leftBtns.push(doneBtn);

			if (card.kind === 'lead-outreach' && card.radar?.oppId) {
				let isSyncingR = !!entry.draft.syncing;
				let syncRadarBtn = h('button', {
					type: 'button',
					className: `zmc-btn-sync${isSyncingR ? ' is-checking' : ''}`,
					title: '从 1002 机会雷达拉取最新阶段、对方消息与可发简历状态',
					disabled: !!entry.draft.submitting || isSyncingR,
				}, isSyncingR ? '↻ 同步中…' : '↻ 同步雷达状态');
				syncRadarBtn.addEventListener('click', () => void handleSyncRadar(entry));
				leftBtns.push(syncRadarBtn);
			}
			else if (card.kind === 'pr-launch' || card.herdr) {
				let isCheckingSync = entry.draft.syncing || card.syncState?.status === 'checking';
				let syncBtn = h('button', {
					type: 'button',
					className: `zmc-btn-sync${isCheckingSync ? ' is-checking' : ''}`,
					title: '触发 Herdr 检查最新 PR 与代码仓情况，自动同步 Plan 与卡片并确认是否最新',
					disabled: !!entry.draft.submitting || isCheckingSync,
				}, isCheckingSync ? '↻ 正在核对…' : '↻ 核对最新状态');
				syncBtn.addEventListener('click', () => void handleSyncCardStatus(entry));
				leftBtns.push(syncBtn);
			}

			let rightBtns = otherActs.map(act => {
				let shortLabel = act.label === '仅确认不启动' ? '仅确认' : act.label;
				let sBtn = h('button', {
					type: 'button',
					className: `zmc-btn-ghost${act.style === 'danger' ? ' is-danger' : ''}`,
					disabled: !!entry.draft.submitting,
				}, shortLabel);
				sBtn.addEventListener('click', () => void handleRespondAction(entry, act, { textareaEl }));
				return sBtn;
			});

			dock.appendChild(
				h('div', { className: 'zmc-dock-actions' },
					h('div', { className: 'zmc-dock-actions-left' }, leftBtns),
					rightBtns.length ? h('div', { className: 'zmc-dock-actions-right' }, rightBtns) : null
				)
			);

			if (card.response?.respondedAt) {
				let actObj = actions.find(a => a.id === card.response.actionId);
				let statusInfo = STATUS_META[card.status] || STATUS_META.pending;
				dock.appendChild(
					h('div', { className: 'zmc-receipt' },
						`上次记录：${actObj ? actObj.label : (card.response.actionId === 'done' ? '已完成' : statusInfo.label)} · ${formatTimeShort(card.response.respondedAt)}`
					)
				);
			}
		}

		return dock;
	}

	function renderCardIntoEntry(entry) {
		let card = entry.card;
		let meta = ZoteroMindPlan.getCardKindMeta(card.kind);
		entry._primaryHandler = null;

		try {
			let tabObj = window.Zotero_Tabs?._tabs?.find(t => t.id === entry.tabId);
			if (tabObj) {
				let tabPrefix = card.pr?.code ? `${meta.icon} ${card.pr.code} · ` : `${meta.icon} `;
				tabObj.title = `${tabPrefix}${card.title}`;
			}
		}
		catch (_) {}

		let page = h('article', {
			className: `zmc-page is-kind-${card.kind} is-status-${card.status}`,
			style: { '--zmc-kind-accent': meta.color },
		},
			renderHeader(entry),
			renderBodyFlow(entry),
			renderBottomDecisionDock(entry)
		);

		let existingToast = entry.rootEl.querySelector('.zmc-toast');
		entry.rootEl.replaceChildren(page);
		if (existingToast) entry.rootEl.appendChild(existingToast);
	}

	async function openCard(cardId) {
		ensureTabHooks();
		ensureGlobalEvents();

		let card = await ZoteroMindPlan.getCard(cardId);
		if (!card) {
			throw new Error(`Card not found: "${cardId}"`);
		}

		// Close full-window overlays so the native tab is immediately visible
		if (window.ZoteroMindPlanView?.isOpen) {
			try { window.ZoteroMindPlanView.close(); } catch (_) {}
		}
		if (window.ZoteroMindGraphView?.isOpen) {
			try { window.ZoteroMindGraphView.close(); } catch (_) {}
		}

		let nextPending = await findNextPendingCard(card.id);

		// Reuse already open tab if still alive in Zotero_Tabs
		let existing = _openTabs.get(card.id);
		if (existing && window.Zotero_Tabs?._tabs?.some(t => t.id === existing.tabId)) {
			existing.card = card;
			syncDraftFromCard(existing, card, { preserveUiState: true });
			existing.draft.nextPendingCard = nextPending;
			renderCardIntoEntry(existing);
			Zotero_Tabs.select(existing.tabId);
			try { window.ZoteroMindHerdr?.onFocusChanged?.(); } catch (_) {}
			return { ok: true, cardId: card.id, tabId: existing.tabId, reused: true };
		}

		let meta = ZoteroMindPlan.getCardKindMeta(card.kind);
		let tabId = `mindcard-${card.id}`;
		let tabTitle = card.pr?.code ? `${meta.icon} ${card.pr.code} · ${card.title}` : `${meta.icon} ${card.title}`;
		let { id, container } = Zotero_Tabs.add({
			id: tabId,
			type: 'mindcard',
			title: tabTitle,
			data: { cardId: card.id },
			select: true,
			onClose: () => {
				let ent = _openTabs.get(card.id);
				if (ent) {
					closeLightbox(ent);
					if (ent.toastTimer) clearTimeout(ent.toastTimer);
				}
				_openTabs.delete(card.id);
			},
		});

		let rootEl = h('div', { className: 'zmc-root', dataset: { cardId: card.id } });
		container.replaceChildren(rootEl);

		let entry = {
			tabId: id,
			container,
			rootEl,
			card,
			draft: null,
			lightboxEl: null,
			_lightboxKeyHandler: null,
			toastTimer: null,
			_primaryHandler: null,
		};
		syncDraftFromCard(entry, card);
		entry.draft.nextPendingCard = nextPending;
		_openTabs.set(card.id, entry);
		renderCardIntoEntry(entry);
		try { window.ZoteroMindHerdr?.onFocusChanged?.(); } catch (_) {}

		return { ok: true, cardId: card.id, tabId: id, reused: false };
	}

	function closeCard(cardId) {
		let entry = _openTabs.get(cardId);
		if (!entry) return false;
		closeLightbox(entry);
		if (entry.toastTimer) clearTimeout(entry.toastTimer);
		_openTabs.delete(cardId);
		if (window.Zotero_Tabs?._tabs?.some(t => t.id === entry.tabId)) {
			try { Zotero_Tabs.close(entry.tabId); } catch (_) {}
		}
		return true;
	}

	function getActiveCardId() {
		let selId = window.Zotero_Tabs?.selectedID;
		if (!selId) return null;
		let tab = Zotero_Tabs._tabs?.find(t => t.id === selId);
		if (tab?.type === 'mindcard') {
			return tab.data?.cardId || null;
		}
		return null;
	}

	function isCardTabActive() {
		return Boolean(getActiveCardId());
	}

	return {
		openCard,
		closeCard,
		getActiveCardId,
		isCardTabActive,
	};
})();
