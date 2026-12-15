/* global Zotero, setTimeout, clearTimeout */
'use strict';

(function (root) {
	class MindMCPController {
		constructor() {
			this.id = null;
			this.version = '1.0.0';
			this.rootURI = null;

			this.storage = null;
			this.wikiStore = null;
			this.wikiStats = { wikiDir: null, totalFiles: 0, contentPages: 0, compiledSourcesCount: 0, counts: { sources: 0, concepts: 0, entities: 0, syntheses: 0 } };
			this.config = null;
			this.sessions = null;
			this.protocol = null;
			this.server = null;
			this.tailscale = {
				detected: false,
				online: false,
				ipv4: null,
				ipv6: null,
				dnsName: null,
				hostName: null,
				backendState: 'Checking...',
				checkedAt: 0,
			};

			this._prefPaneID = null;
			this._listeners = new Set();
			this._tokenSaveTimer = null;
		}

		async startup({ id, version, rootURI }) {
			this.id = id;
			this.version = version || '1.0.0';
			this.rootURI = rootURI;

			const core = root.ZoteroMindMCPCore;
			const mods = root.ZoteroMindMCPModules;

			this.storage = new mods.storage.MCPStorage();
			await this.storage.init();
			this.config = await this.storage.loadConfig();

			this.wikiStore = new mods.wikiStore.WikiStore();
			await this.wikiStore.init(this.config.wikiDir || null);
			await this.refreshWikiStats();

			this.sessions = new core.sessions.SessionManager({
				maxLogs: 60,
				sessionTimeoutMs: (this.config.sessionTimeoutMin || 30) * 60 * 1000,
				onChange: () => {
					this.refreshWikiStats().catch(() => {});
					this._notifyListeners();
				},
			});

			this.protocol = new core.mcp.MCPProtocolHandler({
				serverName: 'zotero-mind-mcp',
				serverVersion: this.version,
				tools: mods.tools.buildTools(this),
				resources: mods.tools.buildResources(this),
				sessionManager: this.sessions,
			});

			this.server = new mods.server.MindMCPHttpServer(this);

			try {
				this._prefPaneID = await Zotero.PreferencePanes.register({
					pluginID: this.id,
					src: `${this.rootURI}content/preferences.xhtml`,
					label: 'Mind MCP',
					image: `${this.rootURI}icon.svg`,
					stylesheets: [`${this.rootURI}content/preferences.css`],
					scripts: [`${this.rootURI}content/preferences.js`],
				});
			}
			catch (e) {
				Zotero.logError(e);
			}

			if (this.config.enabled) {
				await this.server.start(this.config.port, this.config.bindMode);
			}

			// Detect Tailscale asynchronously so Zotero startup stays fast
			this.refreshTailscale().catch(() => {});

			if (Zotero.addShutdownListener) {
				Zotero.addShutdownListener(() => this.shutdown());
			}

			Zotero.debug(`[zotero-mind-mcp] v${this.version} initialized (${this.protocol.getToolCount()} tools)`);
		}

		async shutdown() {
			if (this._tokenSaveTimer) {
				clearTimeout(this._tokenSaveTimer);
				this._tokenSaveTimer = null;
				try {
					if (this.storage && this.config) {
						await this.storage.saveConfig(this.config);
					}
				}
				catch (_) {}
			}

			if (this._prefPaneID) {
				try {
					Zotero.PreferencePanes.unregister(this._prefPaneID);
				}
				catch (_) {}
				this._prefPaneID = null;
			}

			if (this.server) {
				await this.server.stop();
			}
			this._listeners.clear();
		}

		subscribe(fn) {
			this._listeners.add(fn);
			return () => this._listeners.delete(fn);
		}

		_notifyListeners() {
			for (const fn of this._listeners) {
				try {
					fn();
				}
				catch (_) {}
			}
		}

		async refreshTailscale() {
			const mods = root.ZoteroMindMCPModules;
			this.tailscale = await mods.tailscale.detectTailscale();
			this._notifyListeners();
			return this.tailscale;
		}

		async refreshWikiStats() {
			if (!this.wikiStore) return this.wikiStats;
			try {
				this.wikiStats = await this.wikiStore.getStatusSummary();
			}
			catch (_) {}
			return this.wikiStats;
		}

		markTokenUsed(tokenId) {
			if (!this.config || !Array.isArray(this.config.tokens)) return;
			const entry = this.config.tokens.find(t => t.id === tokenId);
			if (!entry) return;
			entry.lastUsedAt = new Date().toISOString();
			entry.useCount = (Number(entry.useCount) || 0) + 1;
			if (!this._tokenSaveTimer) {
				this._tokenSaveTimer = setTimeout(() => {
					this._tokenSaveTimer = null;
					this.storage?.saveConfig(this.config).catch(() => {});
				}, 5000);
			}
		}

		async updateSettings(patch) {
			const prevEnabled = this.config.enabled;
			const prevPort = this.config.port;
			const prevBindMode = this.config.bindMode;

			if (patch.enabled !== undefined) this.config.enabled = Boolean(patch.enabled);
			if (patch.bindMode && ['tailscale', 'all', 'loopback'].includes(patch.bindMode)) {
				this.config.bindMode = patch.bindMode;
			}
			if (patch.port !== undefined) {
				this.config.port = Math.max(1024, Math.min(65535, parseInt(patch.port, 10) || 23120));
			}
			if (patch.requireAuth !== undefined) this.config.requireAuth = Boolean(patch.requireAuth);
			if (patch.allowWrite !== undefined) this.config.allowWrite = Boolean(patch.allowWrite);
			if (patch.sessionTimeoutMin !== undefined) {
				this.config.sessionTimeoutMin = Math.max(1, Math.min(1440, parseInt(patch.sessionTimeoutMin, 10) || 30));
				this.sessions.setTimeoutMinutes(this.config.sessionTimeoutMin);
			}
			const prevWikiDir = this.config.wikiDir || '';
			if (patch.wikiDir !== undefined) {
				this.config.wikiDir = String(patch.wikiDir || '').trim();
			}

			await this.storage.saveConfig(this.config);

			if (prevWikiDir !== (this.config.wikiDir || '')) {
				await this.wikiStore.init(this.config.wikiDir || null);
				await this.refreshWikiStats();
			}

			const needRestart = prevEnabled !== this.config.enabled
				|| prevPort !== this.config.port
				|| prevBindMode !== this.config.bindMode;

			if (needRestart) {
				if (this.config.enabled) {
					await this.server.start(this.config.port, this.config.bindMode);
				}
				else {
					await this.server.stop();
				}
			}

			this._notifyListeners();
			return this.getStatusSnapshot();
		}

		async restartServer() {
			if (this.config.enabled) {
				await this.server.start(this.config.port, this.config.bindMode);
			}
			else {
				await this.server.stop();
			}
			this._notifyListeners();
			return this.getStatusSnapshot();
		}

		async toggleServer() {
			return await this.updateSettings({ enabled: !this.server.status.running });
		}

		async createToken({ name = '远程客户端', allowWrite = true } = {}) {
			const auth = root.ZoteroMindMCPCore.auth;
			const entry = auth.normalizeTokenEntry({
				name: String(name || '远程客户端').trim() || '远程客户端',
				allowWrite: Boolean(allowWrite),
				enabled: true,
			});
			this.config.tokens.push(entry);
			await this.storage.saveConfig(this.config);
			this._notifyListeners();
			return entry;
		}

		async updateToken(tokenId, patch = {}) {
			const entry = this.config.tokens.find(t => t.id === tokenId);
			if (!entry) return null;
			if (patch.name !== undefined) {
				entry.name = String(patch.name).trim() || entry.name;
			}
			if (patch.enabled !== undefined) {
				entry.enabled = Boolean(patch.enabled);
				if (!entry.enabled) {
					this.sessions.revokeByTokenId(tokenId);
				}
			}
			if (patch.allowWrite !== undefined) {
				entry.allowWrite = Boolean(patch.allowWrite);
			}
			await this.storage.saveConfig(this.config);
			this._notifyListeners();
			return entry;
		}

		async rotateToken(tokenId) {
			const auth = root.ZoteroMindMCPCore.auth;
			const entry = this.config.tokens.find(t => t.id === tokenId);
			if (!entry) return null;
			entry.token = auth.generateSecretToken();
			this.sessions.revokeByTokenId(tokenId);
			await this.storage.saveConfig(this.config);
			this._notifyListeners();
			return entry;
		}

		async deleteToken(tokenId) {
			const idx = this.config.tokens.findIndex(t => t.id === tokenId);
			if (idx === -1) return false;
			this.config.tokens.splice(idx, 1);
			this.sessions.revokeByTokenId(tokenId);
			await this.storage.saveConfig(this.config);
			this._notifyListeners();
			return true;
		}

		revokeSession(sessionId) {
			return this.sessions.revokeSession(sessionId);
		}

		revokeAllSessions() {
			return this.sessions.revokeAllSessions();
		}

		clearCallLogs() {
			this.sessions.clearLogs();
		}

		getStatusSnapshot() {
			const auth = root.ZoteroMindMCPCore.auth;
			const srv = this.server ? this.server.status : { running: false, port: this.config?.port || 23120, bindMode: this.config?.bindMode || 'tailscale', lastError: null };
			const port = srv.port || this.config?.port || 23120;
			const ts = this.tailscale || {};

			const endpoints = {
				local: `http://127.0.0.1:${port}/mcp`,
				tailscaleIp: ts.ipv4 ? `http://${ts.ipv4}:${port}/mcp` : null,
				tailscaleDns: ts.dnsName ? `http://${ts.dnsName}:${port}/mcp` : null,
			};

			return {
				version: this.version,
				dataDir: this.storage?.baseDir || null,
				server: srv,
				endpoints,
				tailscale: ts,
				dependencies: {
					mindBridge: Boolean(Zotero.MindBridge && typeof Zotero.MindBridge.invoke === 'function'),
					wikiReady: Boolean(this.wikiStore && this.wikiStore.wikiDir),
				},
				wiki: this.wikiStats,
				toolsCount: this.protocol ? this.protocol.getToolCount() : 0,
				config: {
					enabled: Boolean(this.config?.enabled),
					bindMode: this.config?.bindMode || 'tailscale',
					port,
					requireAuth: Boolean(this.config?.requireAuth),
					allowWrite: Boolean(this.config?.allowWrite),
					sessionTimeoutMin: this.config?.sessionTimeoutMin || 30,
					wikiDir: this.config?.wikiDir || '',
				},
				tokens: (this.config?.tokens || []).map(t => ({
					...t,
					masked: auth.maskToken(t.token),
				})),
				sessions: this.sessions ? this.sessions.getSnapshot() : {
					uptimeMs: 0,
					sessionCount: 0,
					activeSessionCount: 0,
					totalRequests: 0,
					totalErrors: 0,
					sessions: [],
					recentCalls: [],
				},
			};
		}
	}

	Zotero.MindMCP = new MindMCPController();
})(globalThis);
