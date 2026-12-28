/* global Zotero, Zotero_Tabs, ZoteroMindPlan, Components, PathUtils */
'use strict';

/**
 * ZoteroMindCardView — Native Multi-Surface Editorial Card Tab View
 *
 * Renders interactive native cards (decision, content-soul, publish-preview,
 * lead-outreach, daily-brief) inside a dedicated Zotero tab (`type: 'mindcard'`).
 * Pure DOM construction (zero innerHTML).
 */
var ZoteroMindCardView = window.ZoteroMindCardView = (function () {
	const HTML_NS = 'http://www.w3.org/1999/xhtml';

	const STATUS_META = {
		pending: { label: '待处理', cls: 'is-pending' },
		submitted: { label: '已提交', cls: 'is-submitted' },
		approved: { label: '已确认', cls: 'is-approved' },
		skipped: { label: '已跳过', cls: 'is-skipped' },
		deferred: { label: '已暂缓', cls: 'is-deferred' },
	};

	// cardId -> { tabId, container, rootEl, card, draft, lightboxEl, toastTimer }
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

	function ensureTabHooks() {
		if (_hooksRegistered) return;
		if (!window.Zotero_Tabs?.tabHooks) return;
		_hooksRegistered = true;
		if (Zotero_Tabs.tabHooks.restoreState && !Zotero_Tabs.tabHooks.restoreState.mindcard) {
			Zotero_Tabs.tabHooks.restoreState.mindcard = async () => ({});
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
			// Do not clobber textarea if user is currently editing it
			let activeEl = document.activeElement;
			let isEditingHere = activeEl && entry.rootEl?.contains(activeEl) && activeEl.tagName === 'TEXTAREA';
			void ZoteroMindPlan.getCard(cid).then((fresh) => {
				if (!fresh || !_openTabs.has(cid)) return;
				entry.card = fresh;
				if (!isEditingHere) {
					syncDraftFromCard(entry, fresh);
					renderCardIntoEntry(entry);
				}
			}).catch(() => {});
		});
	}

	function syncDraftFromCard(entry, card) {
		let checked = new Set(card.response?.checkedIds || []);
		for (let sec of (card.sections || [])) {
			if (sec.type === 'checklist') {
				for (let it of (sec.items || [])) {
					if (it.checked) checked.add(it.id);
				}
			}
		}
		entry.draft = {
			selectedOptions: new Set(card.response?.selectedOptions || []),
			text: card.response?.text || card.editor?.initialText || '',
			checkedIds: checked,
			submitting: false,
			nextPendingCard: entry.draft?.nextPendingCard || null,
		};
	}

	function showToast(entry, message, duration = 2600) {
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

	function renderSection(entry, sec) {
		if (!sec || !sec.type) return null;

		if (sec.type === 'bullets') {
			if (!sec.items?.length) return null;
			return h('section', { className: 'zmc-section' },
				sec.title ? h('h3', { className: 'zmc-section-title' }, sec.title) : null,
				h('ul', { className: 'zmc-bullets' },
					sec.items.map(item => h('li', { className: 'zmc-bullet-item' }, item))
				)
			);
		}

		if (sec.type === 'table') {
			if (!sec.headers?.length && !sec.rows?.length) return null;
			return h('section', { className: 'zmc-section' },
				sec.title ? h('h3', { className: 'zmc-section-title' }, sec.title) : null,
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
			let counterEl = h('span', { className: 'zmc-checklist-count' }, `${doneCount}/${total}`);

			let listEl = h('div', { className: 'zmc-checklist' },
				sec.items.map((it) => {
					let isChecked = entry.draft.checkedIds.has(it.id);
					let checkbox = h('input', {
						type: 'checkbox',
						className: 'zmc-check-input',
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
							}, { actor: 'ui', origin: 'ui' });
						}
						catch (err) {
							Zotero.logError(err);
							showToast(entry, `保存勾选项失败：${err.message || err}`);
						}
					});

					let labelEl = h('label', { className: 'zmc-check-label' },
						checkbox,
						h('span', { className: 'zmc-check-text' }, it.text)
					);
					rowEl.appendChild(labelEl);

					let rightBadges = [];
					if (it.tag) {
						rightBadges.push(h('span', { className: 'zmc-check-tag' }, it.tag));
					}
					if (it.docKey) {
						let docBtn = h('button', {
							type: 'button',
							className: 'zmc-check-doc-btn',
							title: `在 Zotero Reader 中打开文档 (${it.docKey})`,
						}, '📄 打开 ↗');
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

			return h('section', { className: 'zmc-section' },
				h('div', { className: 'zmc-section-head' },
					sec.title ? h('h3', { className: 'zmc-section-title' }, sec.title) : h('h3', { className: 'zmc-section-title' }, '清单'),
					counterEl
				),
				listEl
			);
		}

		if (sec.type === 'media') {
			if (!sec.items?.length) return null;
			return h('section', { className: 'zmc-section' },
				sec.title ? h('h3', { className: 'zmc-section-title' }, sec.title) : null,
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
				h('span', { className: 'zmc-link-icon' }, '🔗'),
				h('span', { className: 'zmc-link-label' }, sec.label || sec.url),
				h('span', { className: 'zmc-link-arrow' }, '↗')
			);
			linkBtn.addEventListener('click', () => {
				try {
					Zotero.launchURL(sec.url);
				}
				catch (err) {
					Zotero.logError(err);
					showToast(entry, `无法打开链接：${sec.url}`);
				}
			});
			return h('section', { className: 'zmc-section zmc-section-link' },
				sec.title ? h('h3', { className: 'zmc-section-title' }, sec.title) : null,
				linkBtn
			);
		}

		return null;
	}

	function renderCardIntoEntry(entry) {
		let card = entry.card;
		let meta = ZoteroMindPlan.getCardKindMeta(card.kind);
		let statusInfo = STATUS_META[card.status] || STATUS_META.pending;

		// Update Zotero tab title cleanly
		try {
			if (window.Zotero_Tabs?.rename) {
				let tabObj = Zotero_Tabs._tabs?.find(t => t.id === entry.tabId);
				if (tabObj) {
					tabObj.title = `${meta.icon} ${card.title}`;
				}
			}
		}
		catch (_) {}

		let canvas = h('article', {
			className: `zmc-canvas is-kind-${card.kind}`,
			style: { '--zmc-kind-accent': meta.color },
		});

		// ---- 1. Editorial Header ----
		let topBarLeft = h('div', { className: 'zmc-header-badges' },
			h('span', { className: `zmc-kind-pill is-kind-${card.kind}` },
				h('span', { className: 'zmc-kind-icon' }, meta.icon),
				h('span', null, meta.label)
			),
			h('span', { className: `zmc-status-pill ${statusInfo.cls}` }, statusInfo.label),
			card.updatedAt ? h('span', { className: 'zmc-timestamp' }, `更新 ${formatTimeShort(card.updatedAt)}`) : null
		);

		let topBarRight = h('div', { className: 'zmc-header-tools' });
		if (card.planId) {
			let planJumpBtn = h('button', {
				type: 'button',
				className: 'zmc-tool-btn',
				title: `在「我的计划」画布中定位节点 (${card.planId})`,
			}, '🗺️ 跳转 Plan 节点 ↗');
			planJumpBtn.addEventListener('click', () => {
				void window.ZoteroMindPlanView?.open?.({ focusNodeId: card.planId });
			});
			topBarRight.appendChild(planJumpBtn);
		}
		let closeBtn = h('button', {
			type: 'button',
			className: 'zmc-tool-btn zmc-close-btn',
			title: '关闭卡片标签页 (Cmd+W)',
		}, '关闭 ×');
		closeBtn.addEventListener('click', () => closeCard(card.id));
		topBarRight.appendChild(closeBtn);

		let header = h('header', { className: 'zmc-header' },
			h('div', { className: 'zmc-header-top' }, topBarLeft, topBarRight),
			h('h1', { className: 'zmc-title' }, card.title),
			card.subtitle ? h('div', { className: 'zmc-subtitle' }, card.subtitle) : null
		);

		if (card.linkedDocs?.length) {
			let docsBar = h('div', { className: 'zmc-linked-docs' },
				card.linkedDocs.map((d) => {
					let pill = h('button', {
						type: 'button',
						className: 'zmc-doc-pill',
						title: `打开关联文档：${d.title} (${d.key})`,
					},
						h('span', { className: 'zmc-doc-pill-icon' }, '📄'),
						h('span', { className: 'zmc-doc-pill-title' }, d.title || d.key),
						h('span', { className: 'zmc-doc-pill-arrow' }, '↗')
					);
					pill.addEventListener('click', () => {
						void ZoteroMindPlan.openDocument(d.key);
					});
					return pill;
				})
			);
			header.appendChild(docsBar);
		}

		canvas.appendChild(header);

		// ---- 2. Lead Summary + Meta Strip ----
		if (card.summary) {
			canvas.appendChild(
				h('div', { className: 'zmc-summary' }, card.summary)
			);
		}
		if (card.meta?.length) {
			canvas.appendChild(
				h('div', { className: 'zmc-meta-strip' },
					card.meta.map(m =>
						h('div', { className: 'zmc-meta-chip' },
							m.label ? h('span', { className: 'zmc-meta-label' }, m.label) : null,
							h('span', { className: 'zmc-meta-value' }, m.value)
						)
					)
				)
			);
		}

		// ---- 3. Body Sections ----
		if (card.sections?.length) {
			let bodyWrap = h('div', { className: 'zmc-sections' });
			for (let sec of card.sections) {
				let rendered = renderSection(entry, sec);
				if (rendered) bodyWrap.appendChild(rendered);
			}
			if (bodyWrap.childElementCount) {
				canvas.appendChild(bodyWrap);
			}
		}

		// ---- 4. Interactive Decision / Soul / Outreach Footer ----
		let footer = h('footer', { className: 'zmc-footer' });

		// 4a. Options selector
		if (card.options?.length) {
			let optList = h('div', { className: 'zmc-options-list' });
			let renderOptions = () => {
				optList.replaceChildren(...card.options.map((opt) => {
					let selected = entry.draft.selectedOptions.has(opt.id);
					let optBtn = h('button', {
						type: 'button',
						className: `zmc-option-card${selected ? ' is-selected' : ''}${opt.recommended ? ' is-recommended' : ''}`,
					},
						h('span', {
							className: `zmc-option-indicator${card.multiSelect ? ' is-multi' : ''}`,
						}, selected ? '✓' : ''),
						h('div', { className: 'zmc-option-body' },
							h('div', { className: 'zmc-option-head' },
								h('span', { className: 'zmc-option-label' }, opt.label),
								opt.recommended ? h('span', { className: 'zmc-option-rec' }, '推荐') : null
							),
							opt.desc ? h('div', { className: 'zmc-option-desc' }, opt.desc) : null
						)
					);
					optBtn.addEventListener('click', () => {
						if (card.multiSelect) {
							if (entry.draft.selectedOptions.has(opt.id)) entry.draft.selectedOptions.delete(opt.id);
							else entry.draft.selectedOptions.add(opt.id);
						}
						else {
							entry.draft.selectedOptions.clear();
							entry.draft.selectedOptions.add(opt.id);
						}
						renderOptions();
					});
					return optBtn;
				}));
			};
			renderOptions();
			footer.appendChild(
				h('div', { className: 'zmc-options-block' },
					h('div', { className: 'zmc-block-label' }, card.multiSelect ? '选择方案（可多选）' : '选择方案（单选）'),
					optList
				)
			);
		}

		// 4b. Editor textarea
		let textareaEl = null;
		if (card.editor) {
			let charCountEl = h('span', { className: 'zmc-char-count' }, `${entry.draft.text.length} 字`);
			textareaEl = h('textarea', {
				className: 'zmc-textarea',
				rows: card.kind === 'content-soul' ? 7 : 5,
				placeholder: card.editor.placeholder || '输入内容…',
				value: entry.draft.text,
			});
			textareaEl.addEventListener('input', () => {
				entry.draft.text = textareaEl.value;
				charCountEl.textContent = `${entry.draft.text.length} 字`;
			});

			let editorHeaderRight = h('div', { className: 'zmc-editor-tools' }, charCountEl);
			if (card.editor.copyable) {
				let copyBtn = h('button', {
					type: 'button',
					className: 'zmc-copy-btn',
					title: '一键复制当前文本到系统剪贴板',
				}, '📋 复制文本');
				copyBtn.addEventListener('click', async () => {
					let txt = textareaEl.value || '';
					if (!txt.trim()) {
						showToast(entry, '暂无可复制文本');
						return;
					}
					let ok = await copyTextToClipboard(txt);
					showToast(entry, ok ? '已复制到剪贴板' : '复制失败，请手动 Cmd+C');
				});
				editorHeaderRight.appendChild(copyBtn);
			}

			let soulHint = card.kind === 'content-soul'
				? h('div', { className: 'zmc-soul-hint' }, '✨ 原生灵魂直出区：此处文字将原封不动交付下游 Agent，严禁 AI 润色或改写你的真实口吻')
				: null;

			footer.appendChild(
				h('div', { className: 'zmc-editor-block' },
					h('div', { className: 'zmc-editor-head' },
						h('label', { className: 'zmc-block-label' },
							card.editor.label || '补充说明',
							card.editor.required ? h('span', { className: 'zmc-required-mark' }, ' *') : null
						),
						editorHeaderRight
					),
					soulHint,
					textareaEl
				)
			);
		}

		// 4c. Previous response receipt (if already responded)
		if (card.response?.respondedAt) {
			let actObj = card.actions.find(a => a.id === card.response.actionId);
			footer.appendChild(
				h('div', { className: 'zmc-receipt' },
					`上次响应：${actObj ? actObj.label : (card.response.actionId || statusInfo.label)}`,
					card.response.respondedAt ? ` · ${formatTimeShort(card.response.respondedAt)}` : '',
					card.response.actor ? ` · by ${card.response.actor}` : ''
				)
			);
		}

		// 4d. Action buttons bar
		let actionsBar = h('div', { className: 'zmc-actions-bar' },
			(card.actions || []).map((act) => {
				let btn = h('button', {
					type: 'button',
					className: `zmc-action-btn is-${act.style || 'secondary'}`,
					disabled: !!entry.draft.submitting,
				}, act.label);
				btn.addEventListener('click', async () => {
					if (entry.draft.submitting) return;
					let isRequireEnforced = card.editor?.required && act.style === 'primary';
					if (isRequireEnforced && !String(entry.draft.text || '').trim()) {
						showToast(entry, '请先填写必填内容再提交');
						textareaEl?.focus?.();
						return;
					}
					entry.draft.submitting = true;
					btn.disabled = true;
					try {
						let res = await ZoteroMindPlan.respondCard(card.id, {
							actionId: act.id,
							selectedOptions: [...entry.draft.selectedOptions],
							text: entry.draft.text,
							checkedIds: [...entry.draft.checkedIds],
						}, { actor: 'ui', origin: 'ui' });
						entry.card = res.card;
						syncDraftFromCard(entry, res.card);
						entry.draft.nextPendingCard = await findNextPendingCard(card.id);
						renderCardIntoEntry(entry);
						let msg = res.planCompleted
							? `已提交「${act.label}」并同步完成关联 Plan`
							: `已保存「${act.label}」`;
						showToast(entry, msg, 3200);
					}
					catch (err) {
						Zotero.logError(err);
						entry.draft.submitting = false;
						btn.disabled = false;
						showToast(entry, `提交失败：${err.message || err}`, 3600);
					}
				});
				return btn;
			})
		);
		footer.appendChild(actionsBar);

		// 4e. Instant jump to next pending card if available (shown after responding or whenever another pending card waits)
		if (card.status !== 'pending' && entry.draft.nextPendingCard) {
			let nextCard = entry.draft.nextPendingCard;
			let nextMeta = ZoteroMindPlan.getCardKindMeta(nextCard.kind);
			let nextBtn = h('button', {
				type: 'button',
				className: 'zmc-next-btn',
			}, `下一张待处理：${nextMeta.icon} ${nextCard.title} →`);
			nextBtn.addEventListener('click', () => {
				let curId = card.id;
				void openCard(nextCard.id).then(() => {
					closeCard(curId);
				});
			});
			footer.appendChild(
				h('div', { className: 'zmc-next-banner' },
					h('span', { className: 'zmc-next-hint' }, '还有待处理卡片在队列中'),
					nextBtn
				)
			);
		}

		canvas.appendChild(footer);

		let existingToast = entry.rootEl.querySelector('.zmc-toast');
		entry.rootEl.replaceChildren(canvas);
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

		// Reuse already open tab if still alive in Zotero_Tabs
		let existing = _openTabs.get(card.id);
		if (existing && window.Zotero_Tabs?._tabs?.some(t => t.id === existing.tabId)) {
			existing.card = card;
			syncDraftFromCard(existing, card);
			renderCardIntoEntry(existing);
			Zotero_Tabs.select(existing.tabId);
			return { ok: true, cardId: card.id, tabId: existing.tabId, reused: true };
		}

		let meta = ZoteroMindPlan.getCardKindMeta(card.kind);
		let tabId = `mindcard-${card.id}`;
		let { id, container } = Zotero_Tabs.add({
			id: tabId,
			type: 'mindcard',
			title: `${meta.icon} ${card.title}`,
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
		};
		syncDraftFromCard(entry, card);
		_openTabs.set(card.id, entry);
		renderCardIntoEntry(entry);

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
