/* global Zotero, IOUtils, PathUtils */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPModules = root.ZoteroMindMCPModules || {});

	function defaultConfig() {
		const auth = root.ZoteroMindMCPCore.auth;
		return {
			version: 1,
			enabled: true,
			bindMode: 'tailscale', // 'tailscale' | 'all' | 'loopback'
			port: 23120,
			requireAuth: true,
			allowWrite: true,
			sessionTimeoutMin: 30,
			wikiDir: '', // Empty => defaults to ~/Zotero/mind-wiki
			tokens: [
				auth.normalizeTokenEntry({
					id: 'tok_default',
					name: '默认远程 Token',
					allowWrite: true,
					enabled: true,
				}),
			],
		};
	}

	class MCPStorage {
		constructor() {
			this.baseDir = null;
			this.configPath = null;
		}

		async init() {
			const dataDir = Zotero.DataDirectory.dir;
			this.baseDir = PathUtils.join(dataDir, 'mind-mcp');
			this.configPath = PathUtils.join(this.baseDir, 'config.json');
			await IOUtils.makeDirectory(this.baseDir, { ignoreExisting: true, createAncestors: true });
		}

		async loadConfig() {
			const auth = root.ZoteroMindMCPCore.auth;
			const defaults = defaultConfig();
			try {
				if (await IOUtils.exists(this.configPath)) {
					const raw = await IOUtils.readUTF8(this.configPath);
					const parsed = JSON.parse(raw);
					const tokens = Array.isArray(parsed.tokens) && parsed.tokens.length > 0
						? parsed.tokens.map(t => auth.normalizeTokenEntry(t))
						: defaults.tokens;

					return {
						version: 1,
						enabled: parsed.enabled !== undefined ? Boolean(parsed.enabled) : defaults.enabled,
						bindMode: ['tailscale', 'all', 'loopback'].includes(parsed.bindMode) ? parsed.bindMode : defaults.bindMode,
						port: Math.max(1024, Math.min(65535, parseInt(parsed.port, 10) || defaults.port)),
						requireAuth: parsed.requireAuth !== undefined ? Boolean(parsed.requireAuth) : defaults.requireAuth,
						allowWrite: parsed.allowWrite !== undefined ? Boolean(parsed.allowWrite) : defaults.allowWrite,
						sessionTimeoutMin: Math.max(1, Math.min(1440, parseInt(parsed.sessionTimeoutMin, 10) || defaults.sessionTimeoutMin)),
						wikiDir: typeof parsed.wikiDir === 'string' ? parsed.wikiDir.trim() : '',
						tokens,
					};
				}
			}
			catch (e) {
				Zotero.debug(`[zotero-mind-mcp] Failed reading config.json, creating defaults: ${e.message}`);
			}

			await this.saveConfig(defaults);
			return defaults;
		}

		async saveConfig(config) {
			const tmpPath = `${this.configPath}.tmp`;
			const json = JSON.stringify(config, null, 2) + '\n';
			await IOUtils.writeUTF8(tmpPath, json);
			await IOUtils.move(tmpPath, this.configPath);
			try {
				await IOUtils.setPermissions(this.configPath, 0o600);
			}
			catch (_) {}
		}
	}

	ns.storage = { MCPStorage, defaultConfig };
})(globalThis);
