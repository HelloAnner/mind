/* global Zotero, Cc, Ci, window, setInterval, clearInterval, setTimeout, clearTimeout, fetch */
'use strict';

window.ZoteroMindMCPPrefs = (function () {
	let _win = null;
	let _doc = null;
	let _unsubscribe = null;
	let _pollTimer = null;
	let _throttleTimer = null;
	let _pendingRefresh = false;
	let _lastRefreshAt = 0;
	let _lastTokenSig = '';
	let _lastSnippetSig = '';
	let _initialized = false;
	let _revealedTokens = new Set();
	let _lastSnap = null;

	const UI_THROTTLE_MS = 250;

	function $(id) {
		return _doc ? _doc.getElementById(id) : null;
	}

	function el(tag, attrs = {}, text = '') {
		const node = _doc.createElement(tag);
		for (const [k, v] of Object.entries(attrs || {})) {
			if (k === 'className') node.className = v;
			else if (k === 'onClick' && typeof v === 'function') node.addEventListener('click', v);
			else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
		}
		if (text) node.textContent = text;
		return node;
	}

	function getController() {
		return Zotero.MindMCP || null;
	}

	function copyToClipboard(text) {
		if (!text) return false;
		try {
			const helper = Cc['@mozilla.org/widget/clipboardhelper;1'].getService(Ci.nsIClipboardHelper);
			helper.copyString(String(text));
			return true;
		}
		catch (e) {
			Zotero.logError(e);
			return false;
		}
	}

	function setFeedback(id, text, kind = '') {
		const node = $(id);
		if (!node) return;
		node.textContent = text || '';
		node.className = 'mm-feedback' + (kind === 'ok' ? ' mm-feedback-ok' : kind === 'err' ? ' mm-feedback-err' : '');
		if (text) {
			setTimeout(() => {
				if (node && node.textContent === text) {
					node.textContent = '';
				}
			}, 3500);
		}
	}

	function formatTime(ts) {
		if (!ts) return '—';
		const d = new Date(ts);
		const pad = n => String(n).padStart(2, '0');
		return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
	}

	function formatRelative(ts) {
		if (!ts) return '从未使用';
		const diffSec = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
		if (diffSec < 10) return '刚刚';
		if (diffSec < 60) return `${diffSec} 秒前`;
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
		return `${Math.floor(diffSec / 86400)} 天前`;
	}

	function computeTokenSig(snap) {
		const toks = (snap.tokens || []).map(t =>
			`${t.id}:${t.name}:${t.allowWrite}:${t.enabled}:${t.useCount}:${t.lastUsedAt || ''}:${_revealedTokens.has(t.id)}:${t.token.slice(-6)}`
		);
		return toks.join('|');
	}

	function computeSnippetSig(snap) {
		const hostVal = $('mm-snippet-host')?.value || '';
		const tokVal = $('mm-snippet-token')?.value || '';
		const tokList = (snap.tokens || []).map(t => `${t.id}:${t.name}:${t.enabled}:${t.token.slice(-6)}`).join(',');
		return `${hostVal}|${tokVal}|${snap.config?.requireAuth}|${snap.endpoints?.tailscaleIp}|${snap.endpoints?.tailscaleDns}|${snap.endpoints?.local}|${tokList}`;
	}

	function scheduleThrottledRefresh() {
		const now = Date.now();
		const elapsed = now - _lastRefreshAt;
		if (elapsed >= UI_THROTTLE_MS && !_throttleTimer) {
			_lastRefreshAt = now;
			refreshView(false);
			return;
		}
		_pendingRefresh = true;
		if (!_throttleTimer) {
			_throttleTimer = setTimeout(() => {
				_throttleTimer = null;
				if (_pendingRefresh) {
					_pendingRefresh = false;
					_lastRefreshAt = Date.now();
					refreshView(false);
				}
			}, Math.max(20, UI_THROTTLE_MS - elapsed));
		}
	}

	function bindModeLabel(mode) {
		if (mode === 'tailscale') return 'Tailscale + 本机';
		if (mode === 'all') return '全部网卡';
		return '仅本机';
	}

	function populateForm(cfg) {
		if (!cfg) return;
		$('mm-enabled').checked = Boolean(cfg.enabled);
		$('mm-port').value = String(cfg.port || 23120);
		$('mm-bind-mode').value = cfg.bindMode || 'tailscale';
		$('mm-require-auth').checked = Boolean(cfg.requireAuth);
		$('mm-allow-write').checked = Boolean(cfg.allowWrite);
		$('mm-timeout').value = String(cfg.sessionTimeoutMin || 30);
		$('mm-wiki-dir').value = cfg.wikiDir || '';
	}

	function buildClientSnippet(snap) {
		if (!snap) return '';
		const hostSelect = $('mm-snippet-host');
		const tokenSelect = $('mm-snippet-token');
		const hostChoice = hostSelect?.value || 'tailscaleIp';
		const url = snap.endpoints?.[hostChoice]
			|| snap.endpoints?.tailscaleIp
			|| snap.endpoints?.tailscaleDns
			|| snap.endpoints?.local
			|| `http://127.0.0.1:${snap.config?.port || 23120}/mcp`;

		const selectedTokenId = tokenSelect?.value || '';
		const tokenObj = (snap.tokens || []).find(t => t.id === selectedTokenId)
			|| (snap.tokens || []).find(t => t.enabled)
			|| (snap.tokens || [])[0];

		const headers = {};
		if (snap.config?.requireAuth !== false && tokenObj?.token) {
			headers.Authorization = `Bearer ${tokenObj.token}`;
		}

		const configObj = {
			mcpServers: {
				'zotero-mind': {
					type: 'streamable-http',
					url,
					...(Object.keys(headers).length ? { headers } : {}),
				},
			},
		};
		return JSON.stringify(configObj, null, 2);
	}

	function renderSnippet(snap) {
		const tokenSelect = $('mm-snippet-token');
		if (tokenSelect) {
			const prevVal = tokenSelect.value;
			tokenSelect.replaceChildren();
			for (const t of snap.tokens || []) {
				const opt = el('option', { value: t.id }, `${t.name}${t.enabled ? '' : '（已禁用）'}`);
				tokenSelect.appendChild(opt);
			}
			if (prevVal && (snap.tokens || []).some(t => t.id === prevVal)) {
				tokenSelect.value = prevVal;
			}
		}
		const preview = $('mm-snippet-preview');
		if (preview) {
			preview.textContent = buildClientSnippet(snap);
		}
	}

	function renderTokens(snap) {
		const container = $('mm-token-list');
		if (!container) return;
		container.replaceChildren();

		const ctrl = getController();
		const tokens = snap.tokens || [];
		if (tokens.length === 0) {
			container.appendChild(el('div', { className: 'mm-empty' }, '暂无 Token，请在上方输入备注并生成一个访问 Token。'));
			return;
		}

		for (const tok of tokens) {
			const revealed = _revealedTokens.has(tok.id);
			const card = el('div', { className: 'mm-row-card' });

			const main = el('div', { className: 'mm-row-main' });
			const titleLine = el('div', { className: 'mm-row-title-line' });
			titleLine.appendChild(el('span', { className: 'mm-row-title' }, tok.name));
			titleLine.appendChild(el('span', { className: tok.allowWrite ? 'mm-tag' : 'mm-tag mm-tag-ro' }, tok.allowWrite ? '读写' : '只读'));
			if (!tok.enabled) {
				titleLine.appendChild(el('span', { className: 'mm-tag mm-tag-off' }, '已禁用'));
			}
			main.appendChild(titleLine);

			const meta = el('div', { className: 'mm-row-meta' });
			meta.appendChild(el('span', { className: 'mm-mono' }, revealed ? tok.token : tok.masked));
			meta.appendChild(el('span', {}, `调用 ${tok.useCount || 0} 次`));
			meta.appendChild(el('span', {}, `最近使用：${formatRelative(tok.lastUsedAt)}`));
			main.appendChild(meta);

			const actions = el('div', { className: 'mm-row-actions' });
			actions.appendChild(el('button', {
				type: 'button',
				className: 'mm-btn mm-btn-sm',
				onClick: () => {
					if (copyToClipboard(tok.token)) {
						setFeedback('mm-connect-feedback', `已复制 Token「${tok.name}」`, 'ok');
					}
				},
			}, '复制'));
			actions.appendChild(el('button', {
				type: 'button',
				className: 'mm-btn mm-btn-sm mm-btn-ghost',
				onClick: () => {
					if (_revealedTokens.has(tok.id)) _revealedTokens.delete(tok.id);
					else _revealedTokens.add(tok.id);
					refreshView();
				},
			}, revealed ? '隐藏' : '显示'));
			actions.appendChild(el('button', {
				type: 'button',
				className: 'mm-btn mm-btn-sm mm-btn-ghost',
				onClick: async () => {
					await ctrl.updateToken(tok.id, { allowWrite: !tok.allowWrite });
					refreshView();
				},
			}, tok.allowWrite ? '改只读' : '改读写'));
			actions.appendChild(el('button', {
				type: 'button',
				className: 'mm-btn mm-btn-sm mm-btn-ghost',
				onClick: async () => {
					await ctrl.updateToken(tok.id, { enabled: !tok.enabled });
					refreshView();
				},
			}, tok.enabled ? '禁用' : '启用'));
			actions.appendChild(el('button', {
				type: 'button',
				className: 'mm-btn mm-btn-sm mm-btn-ghost',
				onClick: async () => {
					await ctrl.rotateToken(tok.id);
					setFeedback('mm-connect-feedback', `已重置「${tok.name}」密钥并断开旧会话`, 'ok');
					refreshView();
				},
			}, '重置'));
			actions.appendChild(el('button', {
				type: 'button',
				className: 'mm-btn mm-btn-sm mm-btn-danger-ghost',
				onClick: async () => {
					await ctrl.deleteToken(tok.id);
					refreshView();
				},
			}, '删除'));

			card.appendChild(main);
			card.appendChild(actions);
			container.appendChild(card);
		}
	}

	function renderSessions(snap) {
		const container = $('mm-session-list');
		if (!container) return;
		container.replaceChildren();

		const ctrl = getController();
		const list = snap.sessions?.sessions || [];
		if (list.length === 0) {
			container.appendChild(el('div', { className: 'mm-empty' }, '暂无已连接的 MCP 客户端。其他设备通过 Tailscale 发起 initialize 后将实时显示在此。'));
			return;
		}

		for (const s of list) {
			const card = el('div', { className: 'mm-row-card' });
			const main = el('div', { className: 'mm-row-main' });

			const titleLine = el('div', { className: 'mm-row-title-line' });
			const clientLabel = `${s.clientName}${s.clientVersion ? ' ' + s.clientVersion : ''}`;
			titleLine.appendChild(el('span', { className: 'mm-row-title' }, clientLabel));
			titleLine.appendChild(el('span', { className: s.active ? 'mm-tag mm-tag-active' : 'mm-tag mm-tag-off' }, s.active ? '活跃' : '空闲'));
			titleLine.appendChild(el('span', { className: 'mm-mono mm-muted' }, s.remoteAddr || '—'));
			main.appendChild(titleLine);

			const meta = el('div', { className: 'mm-row-meta' });
			meta.appendChild(el('span', {}, `Token：${s.tokenName || '—'}`));
			meta.appendChild(el('span', {}, `请求：${s.requestCount} 次（失败 ${s.errorCount}）`));
			meta.appendChild(el('span', {}, `最近活动：${formatRelative(s.lastSeenAt)}`));
			if (s.lastTool) {
				meta.appendChild(el('span', { className: 'mm-mono' }, `最近工具：${s.lastTool}`));
			}
			main.appendChild(meta);

			const actions = el('div', { className: 'mm-row-actions' });
			actions.appendChild(el('button', {
				type: 'button',
				className: 'mm-btn mm-btn-sm mm-btn-danger-ghost',
				onClick: () => {
					ctrl.revokeSession(s.id);
					refreshView();
				},
			}, '断开'));

			card.appendChild(main);
			card.appendChild(actions);
			container.appendChild(card);
		}
	}

	function renderCallLogs(snap) {
		const container = $('mm-call-logs');
		if (!container) return;
		container.replaceChildren();

		const logs = snap.sessions?.recentCalls || [];
		if (logs.length === 0) {
			container.appendChild(el('div', { className: 'mm-empty' }, '暂无调用记录。'));
			return;
		}

		for (const item of logs.slice(0, 30)) {
			const row = el('div', { className: 'mm-log-row' });
			row.appendChild(el('span', { className: 'mm-mono mm-muted' }, formatTime(item.timestamp)));
			row.appendChild(el('span', { className: 'mm-mono mm-muted', title: item.remoteAddr }, `${item.remoteAddr || '—'}`));
			const actionText = item.tool ? `${item.method} · ${item.tool}` : item.method;
			row.appendChild(el('span', { className: 'mm-mono', title: item.error || actionText }, item.error ? `${actionText} (${item.error})` : actionText));
			row.appendChild(el('span', { className: 'mm-mono mm-muted' }, `${item.durationMs}ms`));
			row.appendChild(el('span', { className: item.ok ? 'mm-log-ok' : 'mm-log-err' }, item.ok ? 'OK' : 'ERR'));
			container.appendChild(row);
		}
	}

	function refreshView(updateForm = false) {
		const ctrl = getController();
		if (!ctrl || !_doc) return;
		const snap = ctrl.getStatusSnapshot();
		_lastSnap = snap;

		if (updateForm) {
			populateForm(snap.config);
		}

		// Header badge & toggle button
		const badge = $('mm-server-badge');
		const toggleBtn = $('mm-btn-toggle-server');
		if (snap.server.running) {
			badge.textContent = `运行中 · :${snap.server.port}`;
			badge.className = 'mm-badge mm-badge-ok';
			toggleBtn.textContent = '停止';
		}
		else if (snap.server.lastError) {
			badge.textContent = '启动失败';
			badge.className = 'mm-badge mm-badge-err';
			toggleBtn.textContent = '重试启动';
		}
		else {
			badge.textContent = '已停止';
			badge.className = 'mm-badge mm-badge-neutral';
			toggleBtn.textContent = '启动';
		}

		const errBanner = $('mm-error-banner');
		if (snap.server.lastError) {
			errBanner.style.display = 'block';
			errBanner.textContent = `服务异常：${snap.server.lastError}`;
		}
		else {
			errBanner.style.display = 'none';
		}

		// Dependencies
		const depBridge = $('mm-dep-bridge');
		depBridge.className = 'mm-pill ' + (snap.dependencies.mindBridge ? 'mm-pill-ok' : 'mm-pill-warn');
		depBridge.textContent = snap.dependencies.mindBridge ? 'MindBridge 就绪' : 'MindBridge 未加载';

		const depWiki = $('mm-dep-wiki');
		depWiki.className = 'mm-pill ' + (snap.dependencies.wikiReady ? 'mm-pill-ok' : 'mm-pill-warn');
		depWiki.textContent = snap.dependencies.wikiReady
			? `LLM Wiki (${snap.wiki?.contentPages || 0} 页)`
			: 'LLM Wiki 未就绪';

		const depTs = $('mm-dep-tailscale');
		depTs.className = 'mm-pill ' + (snap.tailscale.online ? 'mm-pill-ok' : 'mm-pill-warn');
		depTs.textContent = snap.tailscale.online
			? `Tailscale 在线 (${snap.tailscale.ipv4 || snap.tailscale.dnsName || 'OK'})`
			: `Tailscale ${snap.tailscale.backendState || '未检测'}`;

		// Stats
		$('mm-stat-listen').textContent = `:${snap.config.port} · ${bindModeLabel(snap.config.bindMode)}`;
		$('mm-stat-sessions').textContent = `${snap.sessions.activeSessionCount} 活跃 / ${snap.sessions.sessionCount} 会话`;
		$('mm-stat-calls').textContent = `${snap.sessions.totalRequests} / ${snap.sessions.totalErrors}`;
		$('mm-stat-tools').textContent = `${snap.toolsCount} 工具 · ${snap.config.allowWrite ? '全部读写' : '仅只读'}`;
		$('mm-data-dir').textContent = snap.dataDir || '';

		// Endpoints
		$('mm-url-ts-ip').textContent = snap.endpoints.tailscaleIp || '未检测到 Tailscale IPv4';
		$('mm-copy-ts-ip').disabled = !snap.endpoints.tailscaleIp;

		$('mm-url-ts-dns').textContent = snap.endpoints.tailscaleDns || '未检测到 MagicDNS';
		$('mm-copy-ts-dns').disabled = !snap.endpoints.tailscaleDns;

		$('mm-url-local').textContent = snap.endpoints.local;

		const snippetSig = computeSnippetSig(snap);
		if (updateForm || snippetSig !== _lastSnippetSig) {
			_lastSnippetSig = snippetSig;
			renderSnippet(snap);
		}
		const tokenSig = computeTokenSig(snap);
		if (updateForm || tokenSig !== _lastTokenSig) {
			_lastTokenSig = tokenSig;
			renderTokens(snap);
		}
		renderSessions(snap);
		renderCallLogs(snap);
	}

	function bindEvents() {
		const ctrl = getController();
		if (!ctrl) return;

		$('mm-btn-toggle-server').addEventListener('click', async () => {
			await ctrl.toggleServer();
			refreshView(true);
		});

		$('mm-btn-restart').addEventListener('click', async () => {
			await ctrl.restartServer();
			setFeedback('mm-save-feedback', 'MCP 服务已重启', 'ok');
			refreshView(true);
		});

		$('mm-btn-open-wiki').addEventListener('click', () => {
			if (ctrl.wikiStore?.wikiDir) {
				Zotero.File.reveal(ctrl.wikiStore.wikiDir);
			}
		});

		$('mm-btn-open-dir').addEventListener('click', () => {
			if (ctrl.storage?.baseDir) {
				Zotero.File.reveal(ctrl.storage.baseDir);
			}
		});

		$('mm-btn-refresh-ts').addEventListener('click', async () => {
			setFeedback('mm-connect-feedback', '正在检测 Tailscale 状态...');
			await ctrl.refreshTailscale();
			refreshView();
			setFeedback('mm-connect-feedback', ctrl.tailscale.online ? 'Tailscale 状态已更新' : '未检测到在线的 Tailscale', ctrl.tailscale.online ? 'ok' : 'err');
		});

		$('mm-btn-test-health').addEventListener('click', async () => {
			const url = _lastSnap?.endpoints?.local?.replace(/\/mcp$/, '/health') || `http://127.0.0.1:${ctrl.config.port}/health`;
			try {
				const resp = await fetch(url);
				const data = await resp.json();
				if (resp.ok && data.ok) {
					setFeedback('mm-connect-feedback', `连通正常：${data.service} v${data.version}（${data.toolsCount} 工具，${data.allowWrite ? '全部读写' : '仅只读'}）`, 'ok');
				}
				else {
					setFeedback('mm-connect-feedback', `响应异常：HTTP ${resp.status}`, 'err');
				}
			}
			catch (e) {
				setFeedback('mm-connect-feedback', `连接失败：${e.message}`, 'err');
			}
		});

		$('mm-copy-ts-ip').addEventListener('click', () => {
			if (_lastSnap?.endpoints?.tailscaleIp && copyToClipboard(_lastSnap.endpoints.tailscaleIp)) {
				setFeedback('mm-connect-feedback', '已复制 Tailscale IP 接入地址', 'ok');
			}
		});

		$('mm-copy-ts-dns').addEventListener('click', () => {
			if (_lastSnap?.endpoints?.tailscaleDns && copyToClipboard(_lastSnap.endpoints.tailscaleDns)) {
				setFeedback('mm-connect-feedback', '已复制 MagicDNS 接入地址', 'ok');
			}
		});

		$('mm-copy-local').addEventListener('click', () => {
			if (_lastSnap?.endpoints?.local && copyToClipboard(_lastSnap.endpoints.local)) {
				setFeedback('mm-connect-feedback', '已复制本机接入地址', 'ok');
			}
		});

		$('mm-snippet-host').addEventListener('change', () => {
			if (_lastSnap) $('mm-snippet-preview').textContent = buildClientSnippet(_lastSnap);
		});

		$('mm-snippet-token').addEventListener('change', () => {
			if (_lastSnap) $('mm-snippet-preview').textContent = buildClientSnippet(_lastSnap);
		});

		$('mm-btn-copy-snippet').addEventListener('click', () => {
			const txt = $('mm-snippet-preview')?.textContent || '';
			if (copyToClipboard(txt)) {
				setFeedback('mm-connect-feedback', '已复制 MCP 客户端配置 JSON，可直接粘贴到其他设备的 AI 客户端', 'ok');
			}
		});

		$('mm-btn-save').addEventListener('click', async () => {
			try {
				await ctrl.updateSettings({
					enabled: $('mm-enabled').checked,
					port: parseInt($('mm-port').value, 10) || 23120,
					bindMode: $('mm-bind-mode').value,
					requireAuth: $('mm-require-auth').checked,
					allowWrite: $('mm-allow-write').checked,
					sessionTimeoutMin: parseInt($('mm-timeout').value, 10) || 30,
					wikiDir: $('mm-wiki-dir').value.trim(),
				});
				setFeedback('mm-save-feedback', '配置已保存并生效', 'ok');
				refreshView(true);
			}
			catch (e) {
				setFeedback('mm-save-feedback', `保存失败：${e.message}`, 'err');
			}
		});

		$('mm-btn-add-token').addEventListener('click', async () => {
			const nameInput = $('mm-new-token-name');
			const permSelect = $('mm-new-token-perm');
			const name = nameInput.value.trim() || `客户端 ${(ctrl.config.tokens?.length || 0) + 1}`;
			const allowWrite = permSelect.value !== 'ro';
			const created = await ctrl.createToken({ name, allowWrite });
			nameInput.value = '';
			_revealedTokens.add(created.id);
			copyToClipboard(created.token);
			setFeedback('mm-connect-feedback', `已生成并复制新 Token「${created.name}」`, 'ok');
			refreshView();
		});

		$('mm-btn-revoke-all').addEventListener('click', () => {
			const count = ctrl.revokeAllSessions();
			setFeedback('mm-connect-feedback', `已断开 ${count} 个活跃会话`, 'ok');
			refreshView();
		});

		$('mm-btn-clear-logs').addEventListener('click', () => {
			ctrl.clearCallLogs();
			refreshView();
		});
	}

	function cleanup() {
		if (_unsubscribe) {
			_unsubscribe();
			_unsubscribe = null;
		}
		if (_pollTimer) {
			clearInterval(_pollTimer);
			_pollTimer = null;
		}
		if (_throttleTimer) {
			clearTimeout(_throttleTimer);
			_throttleTimer = null;
		}
		_pendingRefresh = false;
		_lastTokenSig = '';
		_lastSnippetSig = '';
		_initialized = false;
	}

	function init(win) {
		if (_initialized) {
			refreshView(true);
			return;
		}
		_win = win || window;
		_doc = _win.document;
		_initialized = true;

		bindEvents();
		refreshView(true);

		const ctrl = getController();
		if (ctrl) {
			_unsubscribe = ctrl.subscribe(() => scheduleThrottledRefresh());
			ctrl.refreshTailscale().catch(() => {});
		}
		_pollTimer = setInterval(() => scheduleThrottledRefresh(), 4000);
		_win.addEventListener('unload', cleanup, { once: true });
	}

	return { init };
})();
