/* global Zotero, IOUtils */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPModules = root.ZoteroMindMCPModules || {});

	const TAILSCALE_BINARIES = [
		'/Applications/Tailscale.app/Contents/MacOS/Tailscale',
		'/opt/homebrew/bin/tailscale',
		'/usr/local/bin/tailscale',
		'/usr/bin/tailscale',
	];

	async function findTailscaleBinary() {
		for (const bin of TAILSCALE_BINARIES) {
			try {
				if (await IOUtils.exists(bin)) {
					return bin;
				}
			}
			catch (_) {}
		}
		return null;
	}

	async function fallbackDetectFromIfconfig() {
		const ipCore = root.ZoteroMindMCPCore.ip;
		try {
			const out = await Zotero.Utilities.Internal.subprocess('/sbin/ifconfig', []);
			const matches = out.match(/inet\s+(100\.\d{1,3}\.\d{1,3}\.\d{1,3})/g) || [];
			for (const m of matches) {
				const ip = m.replace(/^inet\s+/, '').trim();
				if (ipCore.isTailscaleIP(ip)) {
					return {
						detected: true,
						online: true,
						ipv4: ip,
						ipv6: null,
						dnsName: null,
						hostName: null,
						backendState: 'Running',
						source: 'ifconfig',
					};
				}
			}
		}
		catch (_) {}
		return null;
	}

	async function detectTailscale() {
		const fallbackEmpty = {
			detected: false,
			online: false,
			ipv4: null,
			ipv6: null,
			dnsName: null,
			hostName: null,
			backendState: 'Unavailable',
			source: null,
			checkedAt: Date.now(),
		};

		try {
			const bin = await findTailscaleBinary();
			if (bin) {
				const raw = await Zotero.Utilities.Internal.subprocess(bin, ['status', '--json']);
				if (raw && raw.trim().startsWith('{')) {
					const data = JSON.parse(raw);
					const self = data.Self || {};
					const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : [];
					const ipv4 = ips.find(ip => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) || null;
					const ipv6 = ips.find(ip => ip.includes(':')) || null;
					const dnsName = self.DNSName ? String(self.DNSName).replace(/\.$/, '') : null;
					const hostName = self.HostName || null;
					const backendState = data.BackendState || (self.Online ? 'Running' : 'Unknown');
					return {
						detected: Boolean(ipv4 || dnsName),
						online: Boolean(self.Online || backendState === 'Running'),
						ipv4,
						ipv6,
						dnsName,
						hostName,
						backendState,
						source: bin,
						checkedAt: Date.now(),
					};
				}
			}
		}
		catch (e) {
			Zotero.debug(`[zotero-mind-mcp] Tailscale CLI detection failed: ${e.message}`);
		}

		const viaIfconfig = await fallbackDetectFromIfconfig();
		if (viaIfconfig) {
			return { ...viaIfconfig, checkedAt: Date.now() };
		}

		return fallbackEmpty;
	}

	ns.tailscale = { detectTailscale };
})(globalThis);
