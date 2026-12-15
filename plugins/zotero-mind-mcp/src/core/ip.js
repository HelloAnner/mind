'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPCore = root.ZoteroMindMCPCore || {});

	function normalizeIP(raw) {
		if (!raw) return '';
		let ip = String(raw).trim();
		// Strip IPv6 brackets and zone index (e.g. [::1] or fe80::1%en0)
		if (ip.startsWith('[') && ip.endsWith(']')) {
			ip = ip.slice(1, -1);
		}
		const zoneIdx = ip.indexOf('%');
		if (zoneIdx !== -1) {
			ip = ip.slice(0, zoneIdx);
		}
		// Unwrap IPv4-mapped IPv6 addresses (::ffff:100.x.y.z)
		const lower = ip.toLowerCase();
		if (lower.startsWith('::ffff:')) {
			const mapped = lower.slice(7);
			if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(mapped)) {
				return mapped;
			}
		}
		return lower;
	}

	function parseIPv4(ip) {
		const parts = ip.split('.');
		if (parts.length !== 4) return null;
		const nums = [];
		for (const p of parts) {
			if (!/^\d{1,3}$/.test(p)) return null;
			const n = Number(p);
			if (n < 0 || n > 255) return null;
			nums.push(n);
		}
		return nums;
	}

	function isLoopbackIP(raw) {
		const ip = normalizeIP(raw);
		if (!ip) return false;
		if (ip === '::1' || ip === '0:0:0:0:0:0:0:1' || ip === 'localhost') {
			return true;
		}
		const v4 = parseIPv4(ip);
		return Boolean(v4 && v4[0] === 127);
	}

	/**
	 * Tailscale uses:
	 * - IPv4 CGNAT range 100.64.0.0/10 (100.64.0.0 – 100.127.255.255)
	 * - IPv6 ULA prefix fd7a:115c:a1e0::/48
	 */
	function isTailscaleIP(raw) {
		const ip = normalizeIP(raw);
		if (!ip) return false;
		const v4 = parseIPv4(ip);
		if (v4) {
			return v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127;
		}
		return ip.startsWith('fd7a:115c:a1e0:');
	}

	function isIPAllowed(remoteAddr, bindMode) {
		const mode = String(bindMode || 'tailscale').toLowerCase();
		if (mode === 'all') {
			return true;
		}
		if (mode === 'loopback') {
			return isLoopbackIP(remoteAddr);
		}
		// Default 'tailscale': allow localhost + Tailscale tailnet peers
		return isLoopbackIP(remoteAddr) || isTailscaleIP(remoteAddr);
	}

	const api = {
		normalizeIP,
		isLoopbackIP,
		isTailscaleIP,
		isIPAllowed,
	};

	ns.ip = api;
	if (typeof module !== 'undefined' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
