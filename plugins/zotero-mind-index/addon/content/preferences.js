/* global Zotero, window, setInterval, clearInterval */
'use strict';

window.ZoteroMindIndexPrefs = (function () {
	let _win = null;
	let _doc = null;
	let _unsubscribe = null;
	let _pollTimer = null;
	let _refreshing = false;
	let _initialized = false;

	function $(id) {
		return _doc ? _doc.getElementById(id) : null;
	}

	function setFeedback(text, kind = '') {
		const el = $('mi-save-feedback');
		if (!el) return;
		el.textContent = text || '';
		el.className = 'mi-feedback' + (kind === 'ok' ? ' mi-feedback-ok' : kind === 'err' ? ' mi-feedback-err' : '');
	}

	function getController() {
		return Zotero.MindIndex || null;
	}

	function populateForm(cfg) {
		if (!cfg) return;
		$('mi-endpoint').value = cfg.embedding?.endpoint || 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings';
		$('mi-apikey').value = cfg.embedding?.apiKey || '';
		$('mi-model').value = cfg.embedding?.model || 'text-embedding-v4';
		$('mi-dimensions').value = String(cfg.embedding?.dimensions || 1024);
		$('mi-batch').value = String(cfg.embedding?.batchSize || 10);
		$('mi-concurrency').value = String(cfg.concurrency || 2);
		$('mi-ft-pdf').checked = cfg.fileTypes ? Boolean(cfg.fileTypes.pdf) : true;
		$('mi-ft-annotations').checked = cfg.fileTypes ? Boolean(cfg.fileTypes.annotations) : true;
		$('mi-ft-notes').checked = cfg.fileTypes ? Boolean(cfg.fileTypes.notes) : true;
		$('mi-ft-epub').checked = cfg.fileTypes ? Boolean(cfg.fileTypes.epub) : false;
		$('mi-ft-snapshot').checked = cfg.fileTypes ? Boolean(cfg.fileTypes.snapshot) : false;
		$('mi-auto-index').checked = Boolean(cfg.autoIndex);
		$('mi-auto-embed').checked = Boolean(cfg.autoEmbed);
		$('mi-scan-startup').checked = Boolean(cfg.scanOnStartup);
		$('mi-default-mode').value = cfg.search?.defaultMode || 'hybrid';
		$('mi-w-lex').value = String(cfg.search?.lexicalWeight ?? 0.45);
		$('mi-w-vec').value = String(cfg.search?.vectorWeight ?? 0.55);
		$('mi-http-enabled').checked = Boolean(cfg.httpEnabled);
		$('mi-http-port').value = String(cfg.httpPort || 23121);
		$('mi-require-auth').checked = Boolean(cfg.requireAuth);
		$('mi-auth-token').value = cfg.authToken || '';
	}

	function collectFormConfig() {
		return {
			httpEnabled: $('mi-http-enabled').checked,
			httpPort: parseInt($('mi-http-port').value, 10) || 23121,
			requireAuth: $('mi-require-auth').checked,
			authToken: $('mi-auth-token').value.trim(),
			autoIndex: $('mi-auto-index').checked,
			autoEmbed: $('mi-auto-embed').checked,
			scanOnStartup: $('mi-scan-startup').checked,
			concurrency: parseInt($('mi-concurrency').value, 10) || 2,
			fileTypes: {
				pdf: $('mi-ft-pdf').checked,
				annotations: $('mi-ft-annotations').checked,
				notes: $('mi-ft-notes').checked,
				epub: $('mi-ft-epub').checked,
				snapshot: $('mi-ft-snapshot').checked,
			},
			embedding: {
				provider: 'qwen-dashscope',
				endpoint: $('mi-endpoint').value.trim(),
				apiKey: $('mi-apikey').value.trim(),
				model: $('mi-model').value.trim() || 'text-embedding-v4',
				dimensions: parseInt($('mi-dimensions').value, 10) || 1024,
				batchSize: parseInt($('mi-batch').value, 10) || 10,
				timeoutMs: 30000,
			},
			search: {
				defaultMode: $('mi-default-mode').value || 'hybrid',
				lexicalWeight: parseFloat($('mi-w-lex').value),
				vectorWeight: parseFloat($('mi-w-vec').value),
				rrfK: 60,
			},
		};
	}

	function renderStatus(status) {
		if (!status || !_doc) return;
		const { server, stats, queue, embedding, dataDir } = status;

		$('mi-data-dir').textContent = dataDir || '';

		const badge = $('mi-server-badge');
		if (server?.running) {
			badge.textContent = `HTTP 运行中 :${server.port}`;
			badge.className = 'mi-badge mi-badge-ok';
			$('mi-http-url').textContent = server.baseUrl || '';
		}
		else if (server?.lastError) {
			badge.textContent = `HTTP 启动失败`;
			badge.className = 'mi-badge mi-badge-err';
			$('mi-http-url').textContent = server.lastError;
		}
		else {
			badge.textContent = 'HTTP 未启用';
			badge.className = 'mi-badge mi-badge-neutral';
			$('mi-http-url').textContent = '';
		}

		$('mi-embed-status').textContent = embedding?.configured
			? `已配置：${embedding.model} (${embedding.dimensions} 维)`
			: '未配置 API Key（当前仅运行 BM25 倒排检索）';

		$('mi-stat-lib').textContent = stats.libraryNotes > 0
			? `${stats.libraryAttachments} PDF + ${stats.libraryNotes} 笔记`
			: String(stats.libraryAttachments ?? 0);
		$('mi-stat-parsed').textContent = String(stats.parsedDocs ?? 0);
		$('mi-stat-embedded').textContent = stats.outdatedVectorDocs > 0
			? `${stats.embeddedDocs}（${stats.outdatedVectorDocs} 需重建）`
			: String(stats.embeddedDocs ?? 0);
		$('mi-stat-chunks').textContent = `${stats.totalChunks ?? 0} 块 / ${stats.vectorMemoryMB ?? 0} MB`;

		// Registry deduplication & API usage telemetry
		const regMetrics = status.registry?.metrics;
		if (regMetrics && $('mi-registry-metrics')) {
			$('mi-registry-metrics').textContent =
				`关系表记录 ${status.registry.totalRecords || 0} 条 · `
				+ `跳过重复 ${regMetrics.skippedDuplicateDocs || 0} 次 · `
				+ `复用向量块 ${regMetrics.reusedVectorChunks || 0} 个 · `
				+ `累计 API 调用 ${regMetrics.totalApiCalls || 0} 次 (${regMetrics.totalTokensUsed || 0} tokens)`;
		}

		// Circuit breaker banner
		const cbBanner = $('mi-circuit-banner');
		if (cbBanner) {
			if (queue.circuitBrokenReason) {
				cbBanner.style.display = '';
				$('mi-circuit-msg').textContent = `自动保护熔断（已暂停队列）：${queue.circuitBrokenReason}`;
			}
			else {
				cbBanner.style.display = 'none';
			}
		}

		// Progress bar computation
		const totalTarget = Math.max(stats.libraryAttachments || 0, stats.manifestDocs || 0);
		const completedMetric = embedding?.configured ? stats.embeddedDocs : stats.parsedDocs;
		const pct = totalTarget > 0 ? Math.min(100, Math.round((completedMetric / totalTarget) * 100)) : 0;
		$('mi-progress-bar').style.width = `${pct}%`;
		$('mi-queue-percent').textContent = `${pct}%`;

		const qParts = [];
		if (queue.paused) qParts.push('已暂停');
		if (queue.activeCount > 0) qParts.push(`处理中 ${queue.activeCount}`);
		if (queue.pendingCount > 0) qParts.push(`排队 ${queue.pendingCount}`);
		if (queue.retryingCount > 0) qParts.push(`等待重试 ${queue.retryingCount}`);
		if (queue.failedCount > 0) qParts.push(`失败 ${queue.failedCount}`);
		$('mi-queue-summary').textContent = qParts.length > 0
			? `队列状态：${qParts.join(' · ')}`
			: `队列空闲（本次会话已完成 ${queue.completedCount || 0} 篇）`;

		$('mi-btn-pause').textContent = queue.paused ? '继续队列' : '暂停队列';
		$('mi-btn-retry').disabled = (queue.failedCount || 0) === 0;
		$('mi-btn-clear-queue').disabled = (queue.pendingCount || 0) === 0 && (queue.retryingCount || 0) === 0;

		// Active jobs list
		const activeEl = $('mi-active-jobs');
		activeEl.textContent = '';
		for (const job of queue.activeJobs || []) {
			const row = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
			row.className = 'mi-job-row';

			const titleSpan = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'span');
			titleSpan.className = 'mi-job-title';
			titleSpan.textContent = job.title || job.attKey;

			const stageSpan = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'span');
			stageSpan.className = 'mi-mono';
			if (job.stage === 'embedding' && job.totalChunks > 0) {
				stageSpan.textContent = `向量化 ${job.embeddedChunks}/${job.totalChunks}`;
			}
			else if (job.stage === 'saving') {
				stageSpan.textContent = '落盘中...';
			}
			else {
				stageSpan.textContent = '解析分块中...';
			}

			row.appendChild(titleSpan);
			row.appendChild(stageSpan);
			activeEl.appendChild(row);
		}

		// Failed jobs list
		const failedBox = $('mi-failed-box');
		const failedList = $('mi-failed-list');
		if (queue.failedJobs && queue.failedJobs.length > 0) {
			failedBox.style.display = '';
			$('mi-failed-title').textContent = `失败任务（${queue.failedJobs.length}）`;
			failedList.textContent = '';
			for (const f of queue.failedJobs) {
				const item = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
				item.className = 'mi-failed-item';

				const t = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'strong');
				t.textContent = `${f.title || f.attKey}（重试 ${f.attempts} 次）`;

				const e = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'span');
				e.textContent = f.error;

				item.appendChild(t);
				item.appendChild(e);
				failedList.appendChild(item);
			}
		}
		else {
			failedBox.style.display = 'none';
		}
	}

	async function refreshStatus(refreshLibraryCount = false) {
		if (_refreshing) return;
		const ctrl = getController();
		if (!ctrl) return;
		_refreshing = true;
		try {
			const status = await ctrl.getStatus({ refreshLibraryCount });
			renderStatus(status);
		}
		catch (e) {
			Zotero.logError(e);
		}
		finally {
			_refreshing = false;
		}
	}

	async function runSearchTest() {
		const ctrl = getController();
		if (!ctrl) return;
		const query = $('mi-search-query').value.trim();
		const mode = $('mi-search-mode').value || 'hybrid';
		if (!query) return;

		$('mi-search-meta').textContent = '检索中...';
		const container = $('mi-search-results');
		container.textContent = '';

		try {
			const res = await ctrl.search({ query, mode, topK: 8, includeText: false });
			const fallbackNote = res.vectorFallbackReason ? `（已降级：${res.vectorFallbackReason}）` : '';
			const cacheNote = res.queryCacheHit ? ' · 命中查询缓存' : '';
			$('mi-search-meta').textContent = `模式：${res.effectiveMode}${fallbackNote} · 命中 ${res.totalHits} 条 · ${res.tookMs}ms${cacheNote}`;

			if (!res.hits || res.hits.length === 0) {
				const empty = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
				empty.className = 'mi-muted';
				empty.textContent = '没有匹配到相关段落，请先点击“增量扫描并索引”。';
				container.appendChild(empty);
				return;
			}

			for (const hit of res.hits) {
				const card = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
				card.className = 'mi-hit';
				card.addEventListener('click', () => {
					ctrl.locateInReader({
						annKey: hit.annKey || undefined,
						attKey: hit.linkedAttKey || hit.attKey,
						page: hit.page,
					}).catch(e => Zotero.logError(e));
				});

				const head = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
				head.className = 'mi-hit-head';
				const titleSpan = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'span');
				titleSpan.textContent = `${hit.title} (P.${hit.page})`;
				const scoreSpan = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'span');
				scoreSpan.className = 'mi-mono mi-muted';
				scoreSpan.textContent = `[${hit.matchType} | ${hit.type}] score=${hit.score}`;
				head.appendChild(titleSpan);
				head.appendChild(scoreSpan);

				const meta = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
				meta.className = 'mi-hit-meta';
				const sec = (hit.sectionPath || []).join(' > ');
				meta.textContent = [sec, hit.lexicalScore !== null ? `BM25:${hit.lexicalScore}` : '', hit.vectorScore !== null ? `Vec:${hit.vectorScore}` : '']
					.filter(Boolean)
					.join('  ·  ');

				const snippet = _doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
				snippet.className = 'mi-hit-snippet';
				snippet.textContent = hit.snippet || '';

				card.appendChild(head);
				if (meta.textContent) card.appendChild(meta);
				card.appendChild(snippet);
				container.appendChild(card);
			}
		}
		catch (err) {
			$('mi-search-meta').textContent = `检索失败：${err.message}`;
		}
	}

	function bindEvents() {
		const ctrl = getController();
		if (!ctrl) return;

		$('mi-btn-open-dir').addEventListener('click', () => {
			try {
				if (ctrl.storage?.baseDir) {
					Zotero.File.reveal(ctrl.storage.baseDir);
				}
			}
			catch (e) {
				Zotero.logError(e);
			}
		});

		$('mi-btn-toggle-key').addEventListener('click', () => {
			const input = $('mi-apikey');
			const isPass = input.type === 'password';
			input.type = isPass ? 'text' : 'password';
			$('mi-btn-toggle-key').textContent = isPass ? '隐藏' : '显示';
		});

		$('mi-btn-gen-token').addEventListener('click', () => {
			$('mi-auth-token').value = ctrl.generateToken();
			$('mi-require-auth').checked = true;
		});

		$('mi-btn-test-api').addEventListener('click', async () => {
			const btn = $('mi-btn-test-api');
			btn.disabled = true;
			setFeedback('正在测试千问向量 API...', '');
			try {
				const form = collectFormConfig();
				const res = await ctrl.testEmbedding(form.embedding);
				if (res.ok) {
					setFeedback(`连接成功：${res.model} 返回 ${res.dimensions} 维向量（${res.latencyMs}ms）`, 'ok');
				}
				else {
					setFeedback(`测试失败：${res.error}`, 'err');
				}
			}
			catch (e) {
				setFeedback(`测试异常：${e.message}`, 'err');
			}
			finally {
				btn.disabled = false;
			}
		});

		$('mi-btn-save').addEventListener('click', async () => {
			const btn = $('mi-btn-save');
			btn.disabled = true;
			try {
				const nextCfg = collectFormConfig();
				const res = await ctrl.updateConfig(nextCfg);
				populateForm(res.config);
				if (nextCfg.httpEnabled && !res.server?.running) {
					setFeedback(`配置已保存，但端口 ${nextCfg.httpPort} 启动失败：${res.server?.lastError || '端口可能被占用'}`, 'err');
				}
				else {
					const portMsg = res.server?.running ? `，HTTP 已监听 :${res.server.port}` : '';
					setFeedback(`配置已保存至 ~/Zotero/mind-index/config.json${portMsg}`, 'ok');
				}
				await refreshStatus(false);
			}
			catch (e) {
				setFeedback(`保存失败：${e.message}`, 'err');
			}
			finally {
				btn.disabled = false;
			}
		});

		$('mi-btn-scan').addEventListener('click', async () => {
			setFeedback('正在扫描库内附件并加入索引队列...', '');
			const res = await ctrl.triggerReindex({ missingOnly: true });
			setFeedback(`扫描完成：共 ${res.libraryAttachments} 个附件，入队 ${res.enqueued} 个任务`, 'ok');
			await refreshStatus(false);
		});

		$('mi-btn-embed-missing').addEventListener('click', async () => {
			if (!ctrl.embedder.isConfigured()) {
				setFeedback('请先填写并保存千问 API Key 后再执行向量化', 'err');
				return;
			}
			const res = await ctrl.triggerReindex({ embedOnly: true });
			setFeedback(`已加入 ${res.enqueued} 篇待补全向量的文档`, 'ok');
			await refreshStatus(false);
		});

		$('mi-btn-rebuild').addEventListener('click', async () => {
			const ok = _win.confirm('确定全量重新解析并重算所有文档的索引与向量吗？这可能会消耗一定的千问 API 额度。');
			if (!ok) return;
			const res = await ctrl.triggerReindex({ forceParse: true, forceEmbed: true });
			setFeedback(`已触发全量重建：入队 ${res.enqueued} 篇文档`, 'ok');
			await refreshStatus(false);
		});

		$('mi-btn-pause').addEventListener('click', () => {
			if (ctrl.queue.paused) ctrl.resumeQueue();
			else ctrl.pauseQueue();
			refreshStatus(false);
		});

		$('mi-btn-retry').addEventListener('click', () => {
			const count = ctrl.retryFailed();
			setFeedback(`已重新入队 ${count} 个失败任务`, 'ok');
			refreshStatus(false);
		});

		$('mi-btn-clear-queue').addEventListener('click', () => {
			ctrl.clearQueue();
			setFeedback('已清空待处理队列', 'ok');
			refreshStatus(false);
		});

		$('mi-btn-clear-failed').addEventListener('click', () => {
			ctrl.clearFailed();
			refreshStatus(false);
		});

		$('mi-btn-clear-vectors').addEventListener('click', async () => {
			const ok = _win.confirm('确定清空本地已保存的所有向量文件（保留已解析段落与 BM25 索引）吗？');
			if (!ok) return;
			await ctrl.clearAllVectors();
			setFeedback('已清空全部向量文件', 'ok');
			await refreshStatus(false);
		});

		$('mi-btn-search').addEventListener('click', () => runSearchTest());
		$('mi-search-query').addEventListener('keydown', (ev) => {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				runSearchTest();
			}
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
	}

	function init(win) {
		if (_initialized && _win === win) {
			refreshStatus(false);
			return;
		}
		cleanup();
		_win = win;
		_doc = win.document;
		_initialized = true;

		const ctrl = getController();
		if (!ctrl) {
			setFeedback('Zotero.MindIndex 尚未初始化', 'err');
			return;
		}

		populateForm(ctrl.config);
		bindEvents();
		refreshStatus(true);

		const rootEl = $('zotero-prefpane-mind-index');
		if (rootEl) {
			rootEl.addEventListener('showing', () => {
				populateForm(ctrl.config);
				refreshStatus(false);
			});
		}

		_unsubscribe = ctrl.subscribe(() => {
			refreshStatus(false);
		});
		_pollTimer = setInterval(() => {
			if (!_win || _win.closed) {
				cleanup();
				return;
			}
			refreshStatus(false);
		}, 1500);

		_win.addEventListener('unload', () => {
			_initialized = false;
			cleanup();
		}, { once: true });
	}

	return { init };
})();
