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
			let msg = act.id === 'done'
				? (res.planCompleted ? '已标记完成并直接勾选关联 Plan' : '已标记本卡片为已完成')
				: (res.planCompleted
					? `已提交「${act.label}」并同步完成关联 Plan`
					: `已保存「${act.label}」`);
			showToast(entry, msg, 3200);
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
			parts.push(`base ${card.pr.baseBranch || ''}${card.pr.baseCommit ? `@${card.pr.baseCommit}` : ''}`);
		}
		if (card.pr?.targetBranch) parts.push(`→ ${card.pr.targetBranch}`);
		if (card.herdr?.agent) parts.push(card.herdr.agent);
		if (card.herdr?.model) parts.push(card.herdr.model);
		return parts.join(' · ');
	}

	function renderHeader(entry) {
		let card = entry.card;
		let meta = ZoteroMindPlan.getCardKindMeta(card.kind);
		let statusInfo = STATUS_META[card.status] || STATUS_META.pending;
		let codeLabel = card.pr?.code ? `${meta.icon} ${card.pr.code}` : `${meta.icon} ${meta.shortLabel}`;

		let leftGroup = h('div', { className: 'zmc-cmd-left' },
			h('span', { className: `zmc-code-badge is-kind-${card.kind}` }, codeLabel),
			h('h1', { className: 'zmc-cmd-title', title: card.title }, card.title),
			h('span', {
				className: `zmc-status-pill ${statusInfo.cls}${statusInfo.pulse ? ' is-pulsing' : ''}`,
			}, `${statusInfo.dot} ${statusInfo.label}`)
		);

		let rightTools = h('div', { className: 'zmc-cmd-tools' });
		if (card.pr?.prUrl) {
			let prBtn = h('button', {
				type: 'button',
				className: 'zmc-ghost-btn',
				title: card.pr.prUrl,
			}, 'PR ↗');
			prBtn.addEventListener('click', () => {
				try { Zotero.launchURL(card.pr.prUrl); } catch (_) {}
			});
			rightTools.appendChild(prBtn);
		}
		if (card.externalUrl) {
			let extBtn = h('button', {
				type: 'button',
				className: 'zmc-ghost-btn',
				title: card.externalUrl,
			}, `${card.externalLabel || '原帖'} ↗`);
			extBtn.addEventListener('click', () => {
				try { Zotero.launchURL(card.externalUrl); } catch (_) {}
			});
			rightTools.appendChild(extBtn);
		}
		if (card.planId) {
			let planBtn = h('button', {
				type: 'button',
				className: 'zmc-ghost-btn',
				title: `在「我的计划」画布定位节点 (${card.planId})`,
			}, 'Plan ↗');
			planBtn.addEventListener('click', () => {
				void window.ZoteroMindPlanView?.open?.({ focusNodeId: card.planId });
			});
			rightTools.appendChild(planBtn);
		}
		if (entry.draft.nextPendingCard) {
			let nextCard = entry.draft.nextPendingCard;
			let nextMeta = ZoteroMindPlan.getCardKindMeta(nextCard.kind);
			let nextBtn = h('button', {
				type: 'button',
				className: 'zmc-ghost-btn is-next',
				title: `打开下一张待处理卡片（不关闭当前页）：${nextMeta.icon} ${nextCard.title}`,
			}, '下一张待处理 →');
			nextBtn.addEventListener('click', () => {
				// NEVER call closeCard(curId) — open next card while keeping current tab intact!
				void openCard(nextCard.id);
			});
			rightTools.appendChild(nextBtn);
		}

		let row1 = h('div', { className: 'zmc-cmd-row1' }, leftGroup, rightTools);

		// Row 2: Monospace telemetry + metrics/meta chips
		let telemetry = buildTelemetryText(card);
		let metricsChips = [];
		for (let m of (card.metrics || [])) {
			metricsChips.push(
				h('span', { className: `zmc-metric-chip${m.tone ? ` is-tone-${m.tone}` : ''}` },
					m.label ? h('span', { className: 'zmc-metric-k' }, m.label) : null,
					h('span', { className: 'zmc-metric-v' }, m.value)
				)
			);
		}
		for (let m of (card.meta || [])) {
			metricsChips.push(
				h('span', { className: 'zmc-metric-chip' },
					m.label ? h('span', { className: 'zmc-metric-k' }, m.label) : null,
					h('span', { className: 'zmc-metric-v' }, m.value)
				)
			);
		}

		let row2Children = [];
		if (telemetry) {
			row2Children.push(h('span', { className: 'zmc-telemetry-line' }, telemetry));
		}
		else if (card.subtitle) {
			row2Children.push(h('span', { className: 'zmc-subtitle-inline' }, card.subtitle));
		}
		if (metricsChips.length) {
			row2Children.push(h('div', { className: 'zmc-metrics-inline' }, metricsChips));
		}
		if (card.updatedAt) {
			row2Children.push(h('span', { className: 'zmc-cmd-time' }, formatTimeShort(card.updatedAt)));
		}

		let row2 = row2Children.length ? h('div', { className: 'zmc-cmd-row2' }, row2Children) : null;
		return h('header', { className: 'zmc-header' }, row1, row2);
	}

	// ---- Left Column Blocks ----

	function renderBaselineBlock(card) {
		if (!card.completedBaseline?.length) return null;
		let statusIcon = (st) => (st === 'merged' ? '✓' : (st === 'in_flight' ? '●' : '○'));
		return h('section', { className: 'zmc-panel zmc-baseline-panel' },
			h('div', { className: 'zmc-panel-head' },
				h('h2', { className: 'zmc-panel-title' }, '① 之前已完成（上游基线）'),
				h('span', { className: 'zmc-panel-badge' }, `${card.completedBaseline.length} 项`)
			),
			h('div', { className: 'zmc-baseline-grid' },
				card.completedBaseline.map(b =>
					h('div', { className: `zmc-baseline-row is-${b.status || 'merged'}` },
						h('span', { className: `zmc-base-mark is-${b.status || 'merged'}` }, statusIcon(b.status)),
						h('span', { className: 'zmc-base-id' }, b.id),
						h('span', { className: 'zmc-base-summary' }, b.summary)
					)
				)
			)
		);
	}

	function renderScopeContrastBlock(card) {
		let scope = card.scope;
		if (!scope || (!scope.inScope?.length && !scope.outOfScope?.length)) return null;

		let inPanel = h('div', { className: 'zmc-scope-col is-in-scope' },
			h('div', { className: 'zmc-scope-head' },
				h('span', { className: 'zmc-scope-title' }, '本次要做 · In-Scope'),
				h('span', { className: 'zmc-scope-count' }, String(scope.inScope?.length || 0))
			),
			h('div', { className: 'zmc-inscope-list' },
				(scope.inScope || []).map(item => {
					let docChip = null;
					if (item.docKey || item.docSection) {
						docChip = h('button', {
							type: 'button',
							className: 'zmc-doc-ref-chip',
							title: item.docKey ? `打开架构母本 (${item.docKey})` : item.docSection,
						}, `${item.docSection || item.docKey} ↗`);
						if (item.docKey) {
							docChip.addEventListener('click', () => {
								void ZoteroMindPlan.openDocument(item.docKey);
							});
						}
					}
					return h('div', { className: 'zmc-inscope-item' },
						h('div', { className: 'zmc-inscope-top' },
							h('span', { className: 'zmc-inscope-title' }, item.title || '范围项'),
							docChip
						),
						item.paths?.length
							? h('div', { className: 'zmc-path-list' },
								item.paths.map(p => h('code', { className: 'zmc-path-pill' }, p))
							)
							: null,
						item.detail ? h('div', { className: 'zmc-inscope-detail' }, item.detail) : null
					);
				})
			)
		);

		let outPanel = h('div', { className: 'zmc-scope-col is-out-scope' },
			h('div', { className: 'zmc-scope-head' },
				h('span', { className: 'zmc-scope-title' }, '严格边界 · 绝不做红线'),
				h('span', { className: 'zmc-scope-count' }, String(scope.outOfScope?.length || 0))
			),
			h('ul', { className: 'zmc-redline-list' },
				(scope.outOfScope || []).map(red =>
					h('li', { className: 'zmc-redline-item' },
						h('span', { className: 'zmc-redline-x' }, '✗'),
						h('span', { className: 'zmc-redline-text' }, red)
					)
				)
			)
		);

		return h('section', { className: 'zmc-panel zmc-scope-panel' },
			h('div', { className: 'zmc-panel-head' },
				h('h2', { className: 'zmc-panel-title' }, '② 本次范围 vs 严格边界红线')
			),
			h('div', { className: 'zmc-scope-contrast' }, inPanel, outPanel)
		);
	}

	function renderDodBlock(entry, { title = '③ 验收门槛（DoD）', compact = false } = {}) {
		let dod = entry.card.dod || [];
		if (!dod.length) return null;
		let total = dod.length;
		let doneCount = dod.filter(d => entry.draft.dodCheckedIds.has(d.id)).length;
		let countEl = h('span', { className: 'zmc-panel-badge is-mono' }, `${doneCount}/${total}`);

		let listEl = h('div', { className: `zmc-dod-list${compact ? ' is-compact' : ''}` },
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
					countEl.textContent = `${cur}/${total}`;
					try {
						await ZoteroMindPlan.updateCard(entry.card.id, {
							dodCheckedIds: [...entry.draft.dodCheckedIds],
						}, { actor: 'ui', origin: 'ui', reason: 'dod-toggle' });
					}
					catch (err) {
						Zotero.logError(err);
						showToast(entry, `保存 DoD 勾选失败：${err.message || err}`);
					}
				});
				return row;
			})
		);

		return h('section', { className: `zmc-panel zmc-dod-panel${compact ? ' is-compact' : ''}` },
			h('div', { className: 'zmc-panel-head' },
				h('h2', { className: 'zmc-panel-title' }, title),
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

	function renderLeftColumn(entry) {
		let card = entry.card;
		let col = h('main', { className: 'zmc-main' });

		// Phase Switcher for content-soul (and legacy publish-preview)
		if (card.kind === 'content-soul' || card.kind === 'publish-preview') {
			let curPhase = entry.draft.activePhase || (card.kind === 'publish-preview' ? 'preview' : 'soul');
			let phaseBar = h('div', { className: 'zmc-phase-switcher' },
				[
					{ id: 'soul', label: '阶段 1：写入灵魂' },
					{ id: 'preview', label: `阶段 2：多平台终审${card.platforms?.length ? ` (${card.platforms.length})` : ''}` },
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
			col.appendChild(phaseBar);
		}

		if (card.summary) {
			col.appendChild(h('div', { className: 'zmc-summary' }, card.summary));
		}

		// PR-Launch signature blocks
		let baseBlock = renderBaselineBlock(card);
		if (baseBlock) col.appendChild(baseBlock);

		let scopeBlock = renderScopeContrastBlock(card);
		if (scopeBlock) col.appendChild(scopeBlock);

		// Decision comparison matrix + interactive options
		let matrixBlock = renderComparisonMatrix(card);
		if (matrixBlock) col.appendChild(matrixBlock);

		let optBlock = renderOptionsPanel(entry);
		if (optBlock) col.appendChild(optBlock);

		// Content-Soul Phase 2 multi-platform preview
		if ((card.kind === 'content-soul' || card.kind === 'publish-preview') && entry.draft.activePhase === 'preview') {
			col.appendChild(renderPlatformsPreview(entry));
		}

		// Lead-outreach direct external action callout
		if (card.kind === 'lead-outreach' && card.externalUrl) {
			let openExtBtn = h('button', {
				type: 'button',
				className: 'zmc-link-btn',
				title: card.externalUrl,
			}, `↗ ${card.externalLabel || '打开原帖 / 机会页面'}`);
			openExtBtn.addEventListener('click', () => {
				try { Zotero.launchURL(card.externalUrl); } catch (_) {}
			});
			col.appendChild(openExtBtn);
		}

		// DoD block (in left column for pr-launch & general cards; in preview phase also shown compactly on right)
		if (card.dod?.length && !((card.kind === 'content-soul' || card.kind === 'publish-preview') && entry.draft.activePhase === 'preview')) {
			let dodTitle = card.kind === 'pr-launch' ? '③ 验收门槛（DoD）' : '验收门槛（DoD）';
			let dodBlock = renderDodBlock(entry, { title: dodTitle });
			if (dodBlock) col.appendChild(dodBlock);
		}

		// Generic sections (bullets / tables / checklist / media / links)
		for (let sec of (card.sections || [])) {
			let rendered = renderSection(entry, sec);
			if (rendered) col.appendChild(rendered);
		}

		if (!col.childElementCount) {
			col.appendChild(h('div', { className: 'zmc-empty-note' }, '此卡片暂无额外正文区，请在右侧操作台完成确认或发射。'));
		}
		return col;
	}

	// ---- Right Sticky Column (Mission Control & Live Herdr Panel) ----

	function renderTargetBox(entry) {
		let card = entry.card;
		if (!card.herdr) return null;
		let ov = entry.draft.targetOverride || {};
		let effEnv = ov.env || card.herdr.env || '1002';
		let effRepo = card.herdr.repoName || '—';
		let effWt = ov.worktree || card.herdr.worktree || '—';
		let effBranch = ov.branch || card.herdr.branch || card.pr?.targetBranch || '—';
		let effAgent = card.herdr.agent || 'agy';
		let effModel = card.herdr.model ? `${effAgent} · ${card.herdr.model}` : effAgent;

		let toggleBtn = h('button', {
			type: 'button',
			className: 'zmc-mini-link',
		}, entry.draft.showTargetEdit ? '收起' : '微调');
		toggleBtn.addEventListener('click', () => {
			entry.draft.showTargetEdit = !entry.draft.showTargetEdit;
			renderCardIntoEntry(entry);
		});

		let kvRows = [
			['环境', effEnv],
			['仓库', effRepo],
			['工作树', effWt],
			['分支', effBranch],
			['Agent', effModel],
		];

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
			editPanel = h('div', { className: 'zmc-target-edit' },
				makeInput('环境 (env)', 'env', '1002 / local'),
				makeInput('工作树 (worktree)', 'worktree', 'wt-fx-pr-e'),
				makeInput('分支 (branch)', 'branch', 'feat/pr-e'),
				makeInput('路径 (worktreePath)', 'worktreePath', '/Users/anner/...')
			);
		}

		return h('div', { className: 'zmc-rail-card zmc-target-box' },
			h('div', { className: 'zmc-rail-head' },
				h('span', { className: 'zmc-rail-title' }, '执行目标'),
				toggleBtn
			),
			h('div', { className: 'zmc-kv-grid' },
				kvRows.map(([k, v]) =>
					h('div', { className: 'zmc-kv-cell' },
						h('span', { className: 'zmc-kv-k' }, k),
						h('span', { className: 'zmc-kv-v', title: v }, v)
					)
				)
			),
			editPanel
		);
	}

	function renderLiveHerdrPanel(entry, runState) {
		let rMeta = RUN_STATE_META[runState.status] || RUN_STATE_META.working;
		let locParts = [runState.env || entry.card.herdr?.env || '1002'];
		if (runState.workspaceId) locParts.push(`ws:${runState.workspaceId.slice(0, 8)}`);
		if (runState.tabId) locParts.push(`tab:${runState.tabId.slice(0, 8)}`);
		else if (runState.paneId) locParts.push(`pane:${runState.paneId.slice(0, 8)}`);
		let elapsed = formatElapsed(runState.startedAt || runState.updatedAt);

		let openBtn = h('button', {
			type: 'button',
			className: 'zmc-primary-btn is-herdr-open',
			title: '聚焦 Herdr 会话标签页 (⌘O)',
		},
			h('span', null, '↗ 在 Herdr 中打开'),
			h('kbd', { className: 'zmc-kbd' }, '⌘O')
		);
		openBtn.addEventListener('click', () => void handleOpenInHerdr(entry));

		let followInput = h('input', {
			type: 'text',
			className: 'zmc-followup-input',
			placeholder: '给运行中的 Herdr 发一句补充指令…',
			value: entry.draft.followupText || '',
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
			className: 'zmc-followup-send',
			disabled: !!entry.draft.sendingFollowup,
		}, entry.draft.sendingFollowup ? '发送中…' : '发送');
		sendBtn.addEventListener('click', () => void handleSendFollowup(entry));

		let relaunchBtn = h('button', {
			type: 'button',
			className: 'zmc-sec-btn',
			disabled: !!entry.draft.submitting,
			title: '开启全新 Herdr 会话重新发射本卡片',
		}, '↻ 重新发射');
		relaunchBtn.addEventListener('click', () => void handleLaunchHerdr(entry, { actionId: 'launch', forceNew: true }));

		let doneBtn = h('button', {
			type: 'button',
			className: 'zmc-sec-btn is-done-btn',
			disabled: !!entry.draft.submitting || entry.card.status === 'done',
			title: '标记卡片与关联 Plan 已完成（不会关闭本标签页）',
		}, entry.card.status === 'done' ? '✓ 已完成' : '✓ 标记卡片完成');
		doneBtn.addEventListener('click', () => void handleMarkCardDone(entry));

		let snippetText = String(runState.lastSnippet || runState.error || '').trim()
			|| (rMeta.pulse ? 'Agent 正在执行，等待输出摘要…' : '本轮会话已就绪，可发追问或打开 Herdr 查看详情');

		return h('div', { className: `zmc-rail-card zmc-herdr-live ${rMeta.cls}` },
			h('div', { className: 'zmc-live-head' },
				h('div', { className: 'zmc-live-status-wrap' },
					h('span', { className: `zmc-live-dot ${rMeta.cls}${rMeta.pulse ? ' is-pulsing' : ''}` }),
					h('span', { className: `zmc-live-state ${rMeta.cls}` }, rMeta.label)
				),
				elapsed ? h('span', { className: 'zmc-live-elapsed' }, elapsed) : null
			),
			h('div', { className: 'zmc-live-loc' }, locParts.join(' · ')),
			h('div', { className: 'zmc-live-snippet', title: snippetText }, snippetText),
			openBtn,
			h('div', { className: 'zmc-followup-row' }, followInput, sendBtn),
			h('div', { className: 'zmc-sec-row' }, relaunchBtn, doneBtn)
		);
	}

	function renderControlsCard(entry, runState) {
		let card = entry.card;
		let isSoulPhase = (card.kind === 'content-soul' || card.kind === 'publish-preview') && entry.draft.activePhase === 'soul';
		let isPreviewPhase = (card.kind === 'content-soul' || card.kind === 'publish-preview') && entry.draft.activePhase === 'preview';

		let box = h('div', { className: 'zmc-rail-card zmc-controls-box' });

		// Multi-field human soul inputs for content-soul phase 1
		if (isSoulPhase && card.soulFields?.length) {
			box.appendChild(
				h('div', { className: 'zmc-soul-banner' }, '✨ 灵魂直出：原文交付，严禁 AI 改写或洗稿')
			);
			for (let sf of card.soulFields) {
				let curVal = entry.draft.soulValues.get(sf.id) ?? sf.value ?? '';
				let cnt = h('span', { className: 'zmc-char-cnt' }, `${curVal.length} 字`);
				let ta = h('textarea', {
					className: 'zmc-textarea is-soul-field',
					rows: 3,
					placeholder: sf.placeholder || `填写 ${sf.label}…`,
					value: curVal,
				});
				ta.addEventListener('input', () => {
					entry.draft.soulValues.set(sf.id, ta.value);
					cnt.textContent = `${ta.value.length} 字`;
				});
				box.appendChild(
					h('div', { className: 'zmc-field-group' },
						h('div', { className: 'zmc-field-head' },
							h('label', { className: 'zmc-field-label' },
								sf.label,
								sf.required ? h('span', { className: 'zmc-req' }, ' *') : null
							),
							cnt
						),
						ta
					)
				);
			}
		}

		// Preview phase compact DoD checklist
		if (isPreviewPhase && card.dod?.length) {
			let compactDod = renderDodBlock(entry, { title: '发布前终审核对', compact: true });
			if (compactDod) box.appendChild(compactDod);
		}

		// Main textarea (for pr-launch constraints, lead-outreach draft, decision note, or content-soul fallback)
		let textareaEl = null;
		let showTextarea = Boolean(card.editor)
			|| card.kind === 'pr-launch'
			|| card.kind === 'decision'
			|| card.kind === 'lead-outreach'
			|| (isSoulPhase && !card.soulFields?.length);

		if (showTextarea && !isPreviewPhase) {
			let labelText = card.editor?.label
				|| (card.kind === 'pr-launch'
					? '补充约束 / 边界微调'
					: (card.kind === 'lead-outreach'
						? '真人建联话术'
						: (card.kind === 'decision' ? '拍板附言 / 补充约束' : '你的核心观点（原声直出）')));
			let placeholderText = card.editor?.placeholder
				|| (card.kind === 'pr-launch'
					? '补充约束 / 边界微调（可选，自动拼入 Herdr Prompt）'
					: (card.kind === 'lead-outreach'
						? '手写破冰话术（严禁 AI 群发）…'
						: '可选：写下补充约束或理由…'));

			let charCnt = h('span', { className: 'zmc-char-cnt' }, `${entry.draft.text.length} 字`);
			textareaEl = h('textarea', {
				className: 'zmc-textarea',
				rows: card.kind === 'lead-outreach' || isSoulPhase ? 5 : 3,
				placeholder: placeholderText,
				value: entry.draft.text,
			});
			textareaEl.addEventListener('input', () => {
				entry.draft.text = textareaEl.value;
				entry.draft.textDirty = true;
				charCnt.textContent = `${entry.draft.text.length} 字`;
			});

			let headRight = h('div', { className: 'zmc-field-tools' }, charCnt);
			if (card.editor?.copyable || card.kind === 'lead-outreach') {
				let copyBtn = h('button', {
					type: 'button',
					className: 'zmc-mini-link',
					title: '复制话术到剪贴板',
				}, '📋 复制');
				copyBtn.addEventListener('click', async () => {
					if (!textareaEl.value.trim()) {
						showToast(entry, '暂无可复制文本');
						return;
					}
					let ok = await copyTextToClipboard(textareaEl.value);
					showToast(entry, ok ? '已复制到剪贴板' : '复制失败');
				});
				headRight.appendChild(copyBtn);
			}

			box.appendChild(
				h('div', { className: 'zmc-field-group' },
					h('div', { className: 'zmc-field-head' },
						h('label', { className: 'zmc-field-label' },
							labelText,
							card.editor?.required ? h('span', { className: 'zmc-req' }, ' *') : null
						),
						headRight
					),
					textareaEl
				)
			);
		}

		// Primary & secondary actions (tailored by kind & phase)
		let actions = card.actions || [];
		let primaryAct = actions.find(a => a.style === 'primary') || actions[0] || null;
		let secondaryActs = actions.filter(a => a !== primaryAct);
		if (!secondaryActs.some(a => a.id === 'done') && primaryAct?.id !== 'done') {
			secondaryActs = [
				...secondaryActs,
				{ id: 'done', label: '✓ 已完成', style: 'done', status: 'done', completesPlan: true },
			];
		}

		// Determine primary action label + handler
		let primaryLabel = primaryAct?.label || '确认';
		let primaryFn = null;

		if (card.kind === 'pr-launch') {
			primaryLabel = '⚡ 确认边界并在 Herdr 启动';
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
			primaryLabel = `✓ ${primaryAct?.label || '标记已建联'}`;
			primaryFn = () => handleRespondAction(entry, primaryAct || { id: 'contacted', label: '标记已建联', style: 'primary', status: 'approved', completesPlan: true }, { textareaEl });
		}
		else if (isSoulPhase) {
			if (card.herdr) {
				primaryLabel = '⚡ 锁定灵魂并派发排版';
				primaryFn = () => handleLaunchHerdr(entry, { actionId: primaryAct?.id || 'submit' });
			}
			else {
				primaryLabel = `✓ ${primaryAct?.label || '锁定灵魂'}`;
				primaryFn = () => handleRespondAction(entry, primaryAct || { id: 'submit', label: '锁定灵魂', style: 'primary', status: 'submitted', completesPlan: true }, { textareaEl });
			}
		}
		else if (isPreviewPhase) {
			primaryLabel = '🚀 确认零改写发布/预填';
			primaryFn = () => handleRespondAction(entry, primaryAct || { id: 'approve', label: '确认零改写发布/预填', style: 'primary', status: 'approved', completesPlan: true }, { textareaEl });
		}
		else if (primaryAct) {
			primaryFn = () => handleRespondAction(entry, primaryAct, { textareaEl });
		}

		// Register Cmd+Enter primary handler on entry (unless a live Herdr panel already owns it)
		if (!runState.hasRun && primaryFn) {
			entry._primaryHandler = primaryFn;
		}
		else if (!entry._primaryHandler && primaryFn) {
			entry._primaryHandler = primaryFn;
		}

		// Lead-outreach quick copy & open URL combo button
		if (card.kind === 'lead-outreach') {
			let comboBtn = h('button', {
				type: 'button',
				className: 'zmc-sec-btn is-full',
			}, card.externalUrl ? '📋 复制话术并打开原帖 ↗' : '📋 复制建联话术');
			comboBtn.addEventListener('click', async () => {
				let txt = String(entry.draft.text || '').trim();
				if (txt) await copyTextToClipboard(txt);
				if (card.externalUrl) {
					try { Zotero.launchURL(card.externalUrl); } catch (_) {}
				}
				showToast(entry, txt ? '已复制话术' + (card.externalUrl ? '并打开原帖' : '') : '已打开原帖');
			});
			box.appendChild(comboBtn);
		}

		// Preview phase quick copy active platform body
		if (isPreviewPhase && card.platforms?.length) {
			let copyCurBtn = h('button', {
				type: 'button',
				className: 'zmc-sec-btn is-full',
			}, '📋 复制当前平台正文');
			copyCurBtn.addEventListener('click', async () => {
				let p = card.platforms.find(x => x.id === entry.draft.activePlatformId) || card.platforms[0];
				if (!p) return;
				let full = [p.title, p.body, p.tags?.map(t => (t.startsWith('#') ? t : `#${t}`)).join(' ')].filter(Boolean).join('\n\n');
				let ok = await copyTextToClipboard(full);
				showToast(entry, ok ? `已复制「${p.name}」正文` : '复制失败');
			});
			box.appendChild(copyCurBtn);
		}

		// Full-width Anthropic Clay primary CTA
		if (primaryFn) {
			let pBtn = h('button', {
				type: 'button',
				className: 'zmc-primary-btn',
				disabled: !!entry.draft.submitting,
			},
				h('span', null, entry.draft.submitting ? '正在提交…' : primaryLabel),
				h('kbd', { className: 'zmc-kbd' }, '⌘↵')
			);
			pBtn.addEventListener('click', () => void primaryFn());
			box.appendChild(pBtn);
		}

		// Secondary compact row
		if (secondaryActs.length) {
			box.appendChild(
				h('div', { className: 'zmc-sec-row' },
					secondaryActs.map(act => {
						let isDoneAct = act.id === 'done' || act.style === 'done';
						let extraCls = act.style === 'danger'
							? ' is-danger'
							: (isDoneAct ? ' is-done-btn' : '');
						let sBtn = h('button', {
							type: 'button',
							className: `zmc-sec-btn${extraCls}`,
							title: isDoneAct
								? '任务已完成：标记本卡片完成并直接勾选关联 Plan（不关闭本页）'
								: undefined,
							disabled: !!entry.draft.submitting || (isDoneAct && card.status === 'done'),
						}, isDoneAct && card.status === 'done' ? '✓ 已完成' : act.label);
						sBtn.addEventListener('click', () => void handleRespondAction(entry, act, { textareaEl }));
						return sBtn;
					})
				)
			);
		}

		// Receipt of last response
		if (card.response?.respondedAt) {
			let actObj = actions.find(a => a.id === card.response.actionId);
			let statusInfo = STATUS_META[card.status] || STATUS_META.pending;
			box.appendChild(
				h('div', { className: 'zmc-receipt' },
					`上次记录：${actObj ? actObj.label : (card.response.actionId || statusInfo.label)} · ${formatTimeShort(card.response.respondedAt)}`
				)
			);
		}

		return box;
	}

	function renderLinkedDocsFooter(card) {
		if (!card.linkedDocs?.length) return null;
		return h('div', { className: 'zmc-rail-card zmc-docs-footer' },
			h('div', { className: 'zmc-rail-head' },
				h('span', { className: 'zmc-rail-title' }, '关联支撑文档'),
				h('span', { className: 'zmc-panel-badge is-mono' }, String(card.linkedDocs.length))
			),
			h('div', { className: 'zmc-docs-list' },
				card.linkedDocs.map(d => {
					let btn = h('button', {
						type: 'button',
						className: 'zmc-doc-row-btn',
						title: `打开 Zotero 文档：${d.title} (${d.key})`,
					},
						h('span', { className: 'zmc-doc-row-icon' }, '📄'),
						h('span', { className: 'zmc-doc-row-title' }, d.title || d.key),
						h('span', { className: 'zmc-doc-row-arrow' }, '↗')
					);
					btn.addEventListener('click', () => {
						void ZoteroMindPlan.openDocument(d.key);
					});
					return btn;
				})
			)
		);
	}

	function renderRightRail(entry) {
		let card = entry.card;
		let runState = getLiveRunState(card);
		let rail = h('aside', { className: 'zmc-rail' });

		let targetBox = renderTargetBox(entry);
		if (targetBox) rail.appendChild(targetBox);

		if (runState.hasRun) {
			rail.appendChild(renderLiveHerdrPanel(entry, runState));
		}

		// Show controls card when not yet launched, OR for non-PR cards / re-decision / soul editing
		if (!runState.hasRun || card.kind !== 'pr-launch') {
			rail.appendChild(renderControlsCard(entry, runState));
		}

		let docsFooter = renderLinkedDocsFooter(card);
		if (docsFooter) rail.appendChild(docsFooter);

		return rail;
	}

	function renderCardIntoEntry(entry) {
		let card = entry.card;
		let meta = ZoteroMindPlan.getCardKindMeta(card.kind);
		entry._primaryHandler = null;

		// Keep Zotero tab title synchronized
		try {
			let tabObj = window.Zotero_Tabs?._tabs?.find(t => t.id === entry.tabId);
			if (tabObj) {
				let tabPrefix = card.pr?.code ? `${meta.icon} ${card.pr.code} · ` : `${meta.icon} `;
				tabObj.title = `${tabPrefix}${card.title}`;
			}
		}
		catch (_) {}

		let cockpit = h('article', {
			className: `zmc-cockpit is-kind-${card.kind} is-status-${card.status}`,
			style: { '--zmc-kind-accent': meta.color },
		},
			renderHeader(entry),
			h('div', { className: 'zmc-grid' },
				renderLeftColumn(entry),
				renderRightRail(entry)
			)
		);

		let existingToast = entry.rootEl.querySelector('.zmc-toast');
		entry.rootEl.replaceChildren(cockpit);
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
