/* global module, fetch, AbortController, setTimeout, clearTimeout */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexModules = root.ZoteroMindIndexModules || {});

	const MAX_INPUT_CHARS = 6000;

	function sleep(ms) {
		return new Promise(resolve => setTimeout(resolve, ms));
	}

	function sanitizeInputText(text) {
		const s = String(text || '').trim();
		if (!s) return ' ';
		return s.length > MAX_INPUT_CHARS ? s.slice(0, MAX_INPUT_CHARS) : s;
	}

	const FATAL_BILLING_OR_AUTH_RE = /Arrearage|InsufficientBalance|InvalidApiKey|Invalid API-key|QuotaExhausted|AccessDenied|Account.*overdue/i;

	class EmbeddingClient {
		constructor(config = {}, options = {}) {
			this.fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
			this._rateChain = Promise.resolve();
			this._lastRequestAt = 0;
			this.updateConfig(config);
		}

		updateConfig(embeddingConfig = {}) {
			this.endpoint = String(embeddingConfig.endpoint || 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings').trim();
			this.apiKey = String(embeddingConfig.apiKey || '').trim();
			this.model = String(embeddingConfig.model || 'text-embedding-v4').trim();
			this.dimensions = Number(embeddingConfig.dimensions) || 1024;
			this.batchSize = Math.max(1, Math.min(10, Number(embeddingConfig.batchSize) || 10));
			this.minIntervalMs = Math.max(0, Number(embeddingConfig.minIntervalMs ?? 250));
			this.timeoutMs = Math.max(3000, Number(embeddingConfig.timeoutMs) || 30000);
		}

		async _waitRateSlot() {
			if (!this.minIntervalMs || this.minIntervalMs <= 0) return;
			let release;
			const prev = this._rateChain;
			this._rateChain = new Promise(resolve => {
				release = resolve;
			});
			await prev;
			try {
				const now = Date.now();
				const waitMs = Math.max(0, (this._lastRequestAt + this.minIntervalMs) - now);
				if (waitMs > 0) {
					await sleep(waitMs);
				}
				this._lastRequestAt = Date.now();
			}
			finally {
				release();
			}
		}

		isConfigured() {
			return Boolean(this.endpoint && this.apiKey && this.model && this.dimensions > 0);
		}

		async _requestBatch(texts, attempt = 0) {
			if (!this.fetchImpl) {
				const err = new Error('fetch() is not available in this runtime');
				err.nonRetryable = true;
				throw err;
			}
			if (!this.isConfigured()) {
				const err = new Error('Embedding API key or endpoint is not configured');
				err.nonRetryable = true;
				throw err;
			}

			await this._waitRateSlot();

			const controller = typeof AbortController === 'function' ? new AbortController() : null;
			const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;

			try {
				const payload = {
					model: this.model,
					input: texts.map(sanitizeInputText),
					dimensions: this.dimensions,
					encoding_format: 'float',
				};

				const res = await this.fetchImpl(this.endpoint, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'Authorization': `Bearer ${this.apiKey}`,
					},
					body: JSON.stringify(payload),
					signal: controller ? controller.signal : undefined,
				});

				const rawText = await res.text();
				let json = null;
				try {
					json = JSON.parse(rawText);
				}
				catch (_) {
					json = null;
				}

				if (!res.ok) {
					const apiMsg = json?.error?.message || json?.message || rawText.slice(0, 300) || `HTTP ${res.status}`;
					const err = new Error(`Embedding API error (${res.status}): ${apiMsg}`);
					err.status = res.status;
					// Retry on 429 or 5xx; fail fast on 4xx auth/config errors
					if (res.status === 429 || res.status >= 500) {
						if (attempt < 3) {
							const retryAfter = Number(res.headers?.get?.('retry-after')) || 0;
							const delay = Math.max(retryAfter * 1000, 1200 * Math.pow(2, attempt));
							await sleep(delay);
							return this._requestBatch(texts, attempt + 1);
						}
					}
					else {
						err.nonRetryable = true;
						if (res.status === 401 || res.status === 402 || res.status === 403 || FATAL_BILLING_OR_AUTH_RE.test(apiMsg)) {
							err.circuitBreak = true;
						}
					}
					throw err;
				}

				const data = json?.data;
				if (!Array.isArray(data) || data.length !== texts.length) {
					throw new Error(`Unexpected embedding response count: expected ${texts.length}, got ${Array.isArray(data) ? data.length : 0}`);
				}

				const sorted = data.slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
				const vectors = sorted.map((entry, idx) => {
					const emb = entry?.embedding;
					if (!Array.isArray(emb) || emb.length !== this.dimensions) {
						throw new Error(`Vector dimension mismatch at item ${idx}: expected ${this.dimensions}, got ${Array.isArray(emb) ? emb.length : 0}`);
					}
					return emb;
				});

				return {
					vectors,
					usage: json?.usage || null,
				};
			}
			catch (err) {
				if (err?.name === 'AbortError') {
					const timeoutErr = new Error(`Embedding API request timed out after ${this.timeoutMs}ms`);
					if (attempt < 2) {
						await sleep(1000 * (attempt + 1));
						return this._requestBatch(texts, attempt + 1);
					}
					throw timeoutErr;
				}
				if (!err?.nonRetryable && !err?.status && attempt < 2) {
					await sleep(1000 * Math.pow(2, attempt));
					return this._requestBatch(texts, attempt + 1);
				}
				throw err;
			}
			finally {
				if (timer) clearTimeout(timer);
			}
		}

		async embedQuery(queryText) {
			const res = await this._requestBatch([queryText]);
			return res.vectors[0];
		}

		async embedTexts(texts, options = {}) {
			const { onProgress, onBatchComplete, isCancelled } = options;
			const allVectors = [];
			const total = texts.length;
			let totalTokens = 0;
			let apiCalls = 0;

			for (let offset = 0; offset < total; offset += this.batchSize) {
				if (typeof isCancelled === 'function' && isCancelled()) {
					const err = new Error('Embedding cancelled');
					err.cancelled = true;
					err.nonRetryable = true;
					throw err;
				}
				const batch = texts.slice(offset, offset + this.batchSize);
				const res = await this._requestBatch(batch);
				apiCalls++;
				for (const v of res.vectors) {
					allVectors.push(v);
				}
				if (res.usage?.total_tokens) {
					totalTokens += res.usage.total_tokens;
				}
				if (typeof onBatchComplete === 'function') {
					await onBatchComplete({
						offset,
						batchVectors: res.vectors,
						embeddedChunks: allVectors.length,
						totalChunks: total,
					});
				}
				if (typeof onProgress === 'function') {
					onProgress({
						embeddedChunks: allVectors.length,
						totalChunks: total,
					});
				}
			}

			return {
				vectors: allVectors,
				apiCalls,
				totalTokens,
				model: this.model,
				dimensions: this.dimensions,
			};
		}

		async testConnection() {
			const t0 = Date.now();
			const vec = await this.embedQuery('Zotero Mind Index connection test');
			return {
				ok: true,
				model: this.model,
				dimensions: vec.length,
				latencyMs: Date.now() - t0,
			};
		}
	}

	ns.embedder = { EmbeddingClient };
	if (typeof module === 'object' && module.exports) {
		module.exports = { EmbeddingClient };
	}
})(globalThis);
