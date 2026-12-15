/* global crypto */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPCore = root.ZoteroMindMCPCore || {});

	function generateSecretToken(prefix = 'zmcp_') {
		const bytes = new Uint8Array(24);
		if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
			crypto.getRandomValues(bytes);
		}
		else {
			for (let i = 0; i < bytes.length; i++) {
				bytes[i] = Math.floor(Math.random() * 256);
			}
		}
		let hex = '';
		for (let i = 0; i < bytes.length; i++) {
			hex += bytes[i].toString(16).padStart(2, '0');
		}
		return `${prefix}${hex}`;
	}

	function generateTokenId() {
		const bytes = new Uint8Array(6);
		if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
			crypto.getRandomValues(bytes);
		}
		else {
			for (let i = 0; i < bytes.length; i++) {
				bytes[i] = Math.floor(Math.random() * 256);
			}
		}
		return 'tok_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
	}

	function constantTimeEqual(a, b) {
		if (typeof a !== 'string' || typeof b !== 'string') return false;
		const lenA = a.length;
		const lenB = b.length;
		const maxLen = Math.max(lenA, lenB);
		let diff = lenA ^ lenB;
		for (let i = 0; i < maxLen; i++) {
			const ca = i < lenA ? a.charCodeAt(i) : 0;
			const cb = i < lenB ? b.charCodeAt(i) : 0;
			diff |= (ca ^ cb);
		}
		return diff === 0 && lenA > 0;
	}

	function maskToken(token) {
		if (!token || typeof token !== 'string') return '';
		if (token.length <= 12) {
			return token.slice(0, 4) + '••••';
		}
		return `${token.slice(0, 9)}••••${token.slice(-4)}`;
	}

	function extractTokenFromRequest({ authorization = '', headerToken = '', queryToken = '' } = {}) {
		const auth = String(authorization || '').trim();
		if (auth) {
			const m = auth.match(/^Bearer\s+(.+)$/i);
			if (m && m[1]) {
				return m[1].trim();
			}
		}
		if (headerToken && String(headerToken).trim()) {
			return String(headerToken).trim();
		}
		if (queryToken && String(queryToken).trim()) {
			return String(queryToken).trim();
		}
		return '';
	}

	function normalizeTokenEntry(raw) {
		const now = new Date().toISOString();
		return {
			id: raw?.id || generateTokenId(),
			name: String(raw?.name || '未命名 Token').trim() || '未命名 Token',
			token: String(raw?.token || generateSecretToken()).trim(),
			allowWrite: raw?.allowWrite !== undefined ? Boolean(raw.allowWrite) : true,
			enabled: raw?.enabled !== undefined ? Boolean(raw.enabled) : true,
			createdAt: raw?.createdAt || now,
			lastUsedAt: raw?.lastUsedAt || null,
			useCount: Number(raw?.useCount) || 0,
		};
	}

	/**
	 * Verify incoming token against config.
	 * Returns { ok, tokenEntry, allowWrite, reason }
	 */
	function authenticate(config, rawToken) {
		const globalAllowWrite = config?.allowWrite !== false;
		if (config?.requireAuth === false) {
			return {
				ok: true,
				tokenEntry: null,
				tokenId: 'anonymous',
				tokenName: '无鉴权模式',
				allowWrite: globalAllowWrite,
			};
		}

		const tokens = Array.isArray(config?.tokens) ? config.tokens : [];
		if (!rawToken) {
			return {
				ok: false,
				reason: 'Missing Bearer token (Authorization: Bearer <token> or X-Mind-Mcp-Token)',
			};
		}

		let matched = null;
		for (const entry of tokens) {
			if (!entry || !entry.token) continue;
			if (constantTimeEqual(rawToken, entry.token)) {
				matched = entry;
			}
		}

		if (!matched) {
			return { ok: false, reason: 'Invalid token' };
		}
		if (matched.enabled === false) {
			return { ok: false, reason: `Token "${matched.name}" is disabled` };
		}

		return {
			ok: true,
			tokenEntry: matched,
			tokenId: matched.id,
			tokenName: matched.name,
			allowWrite: globalAllowWrite && matched.allowWrite !== false,
		};
	}

	const api = {
		generateSecretToken,
		generateTokenId,
		constantTimeEqual,
		maskToken,
		extractTokenFromRequest,
		normalizeTokenEntry,
		authenticate,
	};

	ns.auth = api;
	if (typeof module !== 'undefined' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
