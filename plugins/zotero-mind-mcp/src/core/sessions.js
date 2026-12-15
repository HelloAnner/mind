/* global crypto */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPCore = root.ZoteroMindMCPCore || {});

	function generateSessionId() {
		if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
			return crypto.randomUUID();
		}
		const bytes = new Uint8Array(16);
		if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
			crypto.getRandomValues(bytes);
		}
		else {
			for (let i = 0; i < bytes.length; i++) {
				bytes[i] = Math.floor(Math.random() * 256);
			}
		}
		return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
	}

	class SessionManager {
		constructor({ maxLogs = 60, sessionTimeoutMs = 30 * 60 * 1000, onChange = null } = {}) {
			this.maxLogs = maxLogs;
			this.sessionTimeoutMs = sessionTimeoutMs;
			this.onChange = typeof onChange === 'function' ? onChange : null;

			this.sessions = new Map();
			this.revokedSessionIds = new Set();
			this.recentCalls = [];
			this.totalRequests = 0;
			this.totalErrors = 0;
			this._startedAt = Date.now();
		}

		setTimeoutMinutes(minutes) {
			const mins = Math.max(1, Math.min(1440, Number(minutes) || 30));
			this.sessionTimeoutMs = mins * 60 * 1000;
		}

		_emit() {
			if (this.onChange) {
				try {
					this.onChange();
				}
				catch (_) {}
			}
		}

		createSession({ clientName = 'Unknown Client', clientVersion = '', protocolVersion = '2025-03-26', remoteAddr = '', userAgent = '', tokenId = '', tokenName = '' } = {}) {
			const id = generateSessionId();
			const now = Date.now();
			const session = {
				id,
				clientName: String(clientName || 'Unknown Client'),
				clientVersion: String(clientVersion || ''),
				protocolVersion: String(protocolVersion || '2025-03-26'),
				remoteAddr: String(remoteAddr || ''),
				userAgent: String(userAgent || ''),
				tokenId: String(tokenId || ''),
				tokenName: String(tokenName || ''),
				connectedAt: now,
				lastSeenAt: now,
				requestCount: 1,
				errorCount: 0,
				lastMethod: 'initialize',
				lastTool: null,
			};
			this.sessions.set(id, session);
			this.pruneExpired();
			this._emit();
			return session;
		}

		isRevoked(sessionId) {
			return Boolean(sessionId && this.revokedSessionIds.has(sessionId));
		}

		getSession(sessionId) {
			if (!sessionId) return null;
			const s = this.sessions.get(sessionId);
			if (!s) return null;
			if (Date.now() - s.lastSeenAt > this.sessionTimeoutMs) {
				this.sessions.delete(sessionId);
				return null;
			}
			return s;
		}

		touchSession(sessionId, { method = null, tool = null, remoteAddr = '', ok = true, clientInfo = null, tokenId = '', tokenName = '', userAgent = '' } = {}) {
			const now = Date.now();
			let session = sessionId ? this.sessions.get(sessionId) : null;

			if (!session && sessionId && !this.revokedSessionIds.has(sessionId)) {
				// Re-hydrate stateless or resumed session smoothly
				session = {
					id: sessionId,
					clientName: clientInfo?.name || 'MCP Client',
					clientVersion: clientInfo?.version || '',
					protocolVersion: '2025-03-26',
					remoteAddr: String(remoteAddr || ''),
					userAgent: String(userAgent || ''),
					tokenId: String(tokenId || ''),
					tokenName: String(tokenName || ''),
					connectedAt: now,
					lastSeenAt: now,
					requestCount: 0,
					errorCount: 0,
					lastMethod: null,
					lastTool: null,
				};
				this.sessions.set(sessionId, session);
			}

			if (session) {
				session.lastSeenAt = now;
				session.requestCount++;
				if (!ok) session.errorCount++;
				if (remoteAddr) session.remoteAddr = remoteAddr;
				if (method) session.lastMethod = method;
				if (tool) session.lastTool = tool;
				if (tokenId) session.tokenId = tokenId;
				if (tokenName) session.tokenName = tokenName;
			}
			return session;
		}

		revokeSession(sessionId) {
			if (!sessionId) return false;
			const existed = this.sessions.delete(sessionId);
			this.revokedSessionIds.add(sessionId);
			if (this.revokedSessionIds.size > 500) {
				const first = this.revokedSessionIds.values().next().value;
				this.revokedSessionIds.delete(first);
			}
			this._emit();
			return existed;
		}

		revokeAllSessions() {
			for (const id of this.sessions.keys()) {
				this.revokedSessionIds.add(id);
			}
			const count = this.sessions.size;
			this.sessions.clear();
			this._emit();
			return count;
		}

		revokeByTokenId(tokenId) {
			let count = 0;
			for (const [id, session] of this.sessions.entries()) {
				if (session.tokenId === tokenId) {
					this.sessions.delete(id);
					this.revokedSessionIds.add(id);
					count++;
				}
			}
			if (count > 0) this._emit();
			return count;
		}

		recordCall({ sessionId = null, clientName = '', remoteAddr = '', tokenName = '', method = '', tool = null, ok = true, durationMs = 0, error = null } = {}) {
			this.totalRequests++;
			if (!ok) this.totalErrors++;

			const entry = {
				id: `${Date.now()}-${this.totalRequests}`,
				timestamp: Date.now(),
				sessionId,
				clientName: clientName || 'Direct HTTP',
				remoteAddr: remoteAddr || '',
				tokenName: tokenName || '',
				method: method || '',
				tool: tool || null,
				ok: Boolean(ok),
				durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
				error: error ? String(error).slice(0, 200) : null,
			};
			this.recentCalls.unshift(entry);
			if (this.recentCalls.length > this.maxLogs) {
				this.recentCalls.length = this.maxLogs;
			}
			this._emit();
			return entry;
		}

		clearLogs() {
			this.recentCalls = [];
			this._emit();
		}

		pruneExpired() {
			const now = Date.now();
			let changed = false;
			for (const [id, s] of this.sessions.entries()) {
				if (now - s.lastSeenAt > this.sessionTimeoutMs) {
					this.sessions.delete(id);
					changed = true;
				}
			}
			return changed;
		}

		getSnapshot() {
			this.pruneExpired();
			const now = Date.now();
			const sessions = Array.from(this.sessions.values())
				.sort((a, b) => b.lastSeenAt - a.lastSeenAt)
				.map(s => ({
					...s,
					idleMs: Math.max(0, now - s.lastSeenAt),
					active: (now - s.lastSeenAt) <= 5 * 60 * 1000,
				}));

			return {
				uptimeMs: now - this._startedAt,
				sessionCount: sessions.length,
				activeSessionCount: sessions.filter(s => s.active).length,
				totalRequests: this.totalRequests,
				totalErrors: this.totalErrors,
				sessions,
				recentCalls: this.recentCalls.slice(0, this.maxLogs),
			};
		}
	}

	const api = {
		SessionManager,
		generateSessionId,
	};

	ns.sessions = api;
	if (typeof module !== 'undefined' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
