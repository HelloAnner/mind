/* global module */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexCore = root.ZoteroMindIndexCore || {});

	class IndexQueue {
		constructor(options = {}) {
			this.worker = options.worker; // async (job, reportProgress) => void
			this.concurrency = Math.max(1, Number(options.concurrency) || 1);
			this.maxRetries = Math.max(0, Number(options.maxRetries ?? 3));
			this.baseRetryDelayMs = Number(options.baseRetryDelayMs ?? 1500);
			this.onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;

			this.paused = false;
			this.stopped = false;
			this.circuitBrokenReason = null;
			this._consecutiveFatalErrors = 0;
			this.pending = []; // Array<job>
			this.pendingMap = new Map(); // attKey -> job
			this.active = new Map(); // attKey -> { job, stage, embeddedChunks, totalChunks, startedAt, dirtyRequeue }
			this.failed = new Map(); // attKey -> { attKey, title, error, attempts, failedAt, lastJob }
			this.retryTimers = new Map(); // attKey -> timerId

			this.completedCount = 0;
			this.totalEnqueued = 0;
			this._idleResolvers = [];
		}

		setConcurrency(n) {
			this.concurrency = Math.max(1, Number(n) || 1);
			this._pump();
		}

		enqueue(job) {
			if (this.stopped || !job || !job.attKey) return false;
			const key = job.attKey;
			const priority = Number(job.priority) || 0;

			// Cancel any pending retry timer for this key
			if (this.retryTimers.has(key)) {
				clearTimeout(this.retryTimers.get(key));
				this.retryTimers.delete(key);
			}
			this.failed.delete(key);

			// If currently running, mark for re-run after completion
			const running = this.active.get(key);
			if (running) {
				running.dirtyRequeue = {
					...job,
					priority: Math.max(priority, running.dirtyRequeue?.priority || 0),
					forceParse: Boolean(job.forceParse || running.dirtyRequeue?.forceParse),
					forceEmbed: Boolean(job.forceEmbed || running.dirtyRequeue?.forceEmbed),
				};
				this._emit();
				return true;
			}

			// If already queued, merge flags & upgrade priority
			const existing = this.pendingMap.get(key);
			if (existing) {
				existing.priority = Math.max(existing.priority || 0, priority);
				existing.forceParse = Boolean(existing.forceParse || job.forceParse);
				existing.forceEmbed = Boolean(existing.forceEmbed || job.forceEmbed);
				existing.embedOnly = Boolean(existing.embedOnly && job.embedOnly);
				if (job.title) existing.title = job.title;
				this._sortPending();
				this._emit();
				return false;
			}

			const normalized = {
				attKey: key,
				itemKey: job.itemKey || null,
				title: job.title || key,
				priority,
				forceParse: Boolean(job.forceParse),
				forceEmbed: Boolean(job.forceEmbed),
				embedOnly: Boolean(job.embedOnly),
				attempts: 0,
				enqueuedAt: Date.now(),
			};

			this.pending.push(normalized);
			this.pendingMap.set(key, normalized);
			this.totalEnqueued++;
			this._sortPending();
			this._emit();
			this._pump();
			return true;
		}

		enqueueBatch(jobs) {
			let added = 0;
			for (const job of jobs) {
				if (this.enqueue(job)) added++;
			}
			return added;
		}

		remove(attKey) {
			if (this.retryTimers.has(attKey)) {
				clearTimeout(this.retryTimers.get(attKey));
				this.retryTimers.delete(attKey);
			}
			this.failed.delete(attKey);
			if (this.pendingMap.has(attKey)) {
				this.pendingMap.delete(attKey);
				this.pending = this.pending.filter(j => j.attKey !== attKey);
				this._emit();
			}
		}

		pause() {
			this.paused = true;
			this._emit();
		}

		resume() {
			this.paused = false;
			this.circuitBrokenReason = null;
			this._consecutiveFatalErrors = 0;
			this._emit();
			this._pump();
		}

		clearPending() {
			for (const timer of this.retryTimers.values()) {
				clearTimeout(timer);
			}
			this.retryTimers.clear();
			this.pending = [];
			this.pendingMap.clear();
			this._emit();
			this._checkIdle();
		}

		clearFailed() {
			this.failed.clear();
			this._emit();
		}

		retryFailed() {
			const toRetry = Array.from(this.failed.values());
			this.failed.clear();
			let count = 0;
			for (const entry of toRetry) {
				if (entry.lastJob) {
					this.enqueue({ ...entry.lastJob, attempts: 0 });
					count++;
				}
			}
			this._emit();
			return count;
		}

		stop() {
			this.stopped = true;
			this.paused = true;
			for (const timer of this.retryTimers.values()) {
				clearTimeout(timer);
			}
			this.retryTimers.clear();
			this.pending = [];
			this.pendingMap.clear();
			this._emit();
			this._checkIdle();
		}

		whenIdle() {
			if (this.active.size === 0 && this.pending.length === 0 && this.retryTimers.size === 0) {
				return Promise.resolve();
			}
			return new Promise(resolve => {
				this._idleResolvers.push(resolve);
			});
		}

		getSnapshot() {
			return {
				paused: this.paused,
				stopped: this.stopped,
				circuitBrokenReason: this.circuitBrokenReason,
				concurrency: this.concurrency,
				pendingCount: this.pending.length,
				retryingCount: this.retryTimers.size,
				activeCount: this.active.size,
				completedCount: this.completedCount,
				failedCount: this.failed.size,
				activeJobs: Array.from(this.active.values()).map(a => ({
					attKey: a.job.attKey,
					itemKey: a.job.itemKey,
					title: a.job.title,
					stage: a.stage,
					embeddedChunks: a.embeddedChunks,
					totalChunks: a.totalChunks,
					startedAt: a.startedAt,
				})),
				pendingPreview: this.pending.slice(0, 10).map(j => ({
					attKey: j.attKey,
					title: j.title,
					priority: j.priority,
					embedOnly: j.embedOnly,
				})),
				failedJobs: Array.from(this.failed.values()).map(f => ({
					attKey: f.attKey,
					title: f.title,
					error: f.error,
					attempts: f.attempts,
					failedAt: f.failedAt,
				})),
			};
		}

		_sortPending() {
			this.pending.sort((a, b) => {
				if (b.priority !== a.priority) return b.priority - a.priority;
				return a.enqueuedAt - b.enqueuedAt;
			});
		}

		_pump() {
			if (this.paused || this.stopped || !this.worker) return;
			while (!this.paused && !this.stopped && this.active.size < this.concurrency && this.pending.length > 0) {
				const job = this.pending.shift();
				this.pendingMap.delete(job.attKey);
				this._runJob(job);
			}
		}

		async _runJob(job) {
			const state = {
				job,
				stage: job.embedOnly ? 'embedding' : 'parsing',
				embeddedChunks: 0,
				totalChunks: 0,
				startedAt: Date.now(),
				dirtyRequeue: null,
			};
			this.active.set(job.attKey, state);
			this._emit();

			const reportProgress = (update) => {
				if (!update) return;
				if (update.stage) state.stage = update.stage;
				if (typeof update.embeddedChunks === 'number') state.embeddedChunks = update.embeddedChunks;
				if (typeof update.totalChunks === 'number') state.totalChunks = update.totalChunks;
				if (update.title) state.job.title = update.title;
				this._emit();
			};

			try {
				await this.worker(job, reportProgress);
				this.completedCount++;
				this._consecutiveFatalErrors = 0;
			}
			catch (err) {
				const errMsg = err?.message || String(err);
				job.attempts = (job.attempts || 0) + 1;
				const nonRetryable = Boolean(err?.nonRetryable);

				if (err?.circuitBreak) {
					this._consecutiveFatalErrors++;
					this.paused = true;
					this.circuitBrokenReason = errMsg;
				}
				else if (nonRetryable && !err?.cancelled) {
					this._consecutiveFatalErrors++;
					if (this._consecutiveFatalErrors >= 5) {
						this.paused = true;
						this.circuitBrokenReason = `连续失败 ${this._consecutiveFatalErrors} 次，已自动熔断暂停：${errMsg}`;
					}
				}

				if (!this.stopped && !nonRetryable && job.attempts <= this.maxRetries) {
					const delay = this.baseRetryDelayMs * Math.pow(2, job.attempts - 1);
					const timer = setTimeout(() => {
						this.retryTimers.delete(job.attKey);
						if (!this.stopped) {
							this.pending.push(job);
							this.pendingMap.set(job.attKey, job);
							this._sortPending();
							this._emit();
							this._pump();
						}
					}, delay);
					this.retryTimers.set(job.attKey, timer);
				}
				else {
					this.failed.set(job.attKey, {
						attKey: job.attKey,
						title: job.title,
						error: errMsg,
						attempts: job.attempts,
						failedAt: new Date().toISOString(),
						lastJob: job,
					});
				}
			}
			finally {
				const requeue = state.dirtyRequeue;
				this.active.delete(job.attKey);
				if (requeue && !this.stopped) {
					this.enqueue(requeue);
				}
				this._emit();
				this._pump();
				this._checkIdle();
			}
		}

		_checkIdle() {
			if (this.active.size === 0 && this.pending.length === 0 && this.retryTimers.size === 0) {
				const resolvers = this._idleResolvers.splice(0, this._idleResolvers.length);
				for (const fn of resolvers) fn();
			}
		}

		_emit() {
			if (this.onStateChange) {
				try {
					this.onStateChange(this.getSnapshot());
				}
				catch (_) {
					// Listener errors should never break queue execution
				}
			}
		}
	}

	const api = { IndexQueue };
	ns.queue = api;
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(globalThis);
