/* global Zotero, IOUtils, PathUtils, TextEncoder, TextDecoder */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexModules = root.ZoteroMindIndexModules || {});

	const DEFAULT_CONFIG = {
		version: 1,
		httpEnabled: true,
		httpPort: 23121,
		requireAuth: false,
		authToken: '',
		autoIndex: true,
		autoEmbed: true,
		scanOnStartup: false,
		concurrency: 2,
		fileTypes: {
			pdf: true,
			annotations: true,
			notes: true,
			epub: false,
			snapshot: false,
		},
		embedding: {
			provider: 'qwen-dashscope',
			endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
			apiKey: '',
			model: 'text-embedding-v4',
			dimensions: 1024,
			batchSize: 10,
			minIntervalMs: 250,
			timeoutMs: 30000,
		},
		search: {
			defaultMode: 'hybrid',
			lexicalWeight: 0.45,
			vectorWeight: 0.55,
			rrfK: 60,
		},
	};

	function deepClone(obj) {
		return JSON.parse(JSON.stringify(obj));
	}

	function mergeConfig(raw) {
		const base = deepClone(DEFAULT_CONFIG);
		if (!raw || typeof raw !== 'object') return base;

		if (typeof raw.httpEnabled === 'boolean') base.httpEnabled = raw.httpEnabled;
		if (Number.isInteger(Number(raw.httpPort))) {
			const p = Number(raw.httpPort);
			if (p >= 1024 && p <= 65535) base.httpPort = p;
		}
		if (typeof raw.requireAuth === 'boolean') base.requireAuth = raw.requireAuth;
		if (typeof raw.authToken === 'string') base.authToken = raw.authToken.trim();
		if (typeof raw.autoIndex === 'boolean') base.autoIndex = raw.autoIndex;
		if (typeof raw.autoEmbed === 'boolean') base.autoEmbed = raw.autoEmbed;
		if (typeof raw.scanOnStartup === 'boolean') base.scanOnStartup = raw.scanOnStartup;
		if (Number.isInteger(Number(raw.concurrency))) {
			base.concurrency = Math.max(1, Math.min(8, Number(raw.concurrency)));
		}

		if (raw.fileTypes && typeof raw.fileTypes === 'object') {
			if (typeof raw.fileTypes.pdf === 'boolean') base.fileTypes.pdf = raw.fileTypes.pdf;
			if (typeof raw.fileTypes.annotations === 'boolean') base.fileTypes.annotations = raw.fileTypes.annotations;
			if (typeof raw.fileTypes.notes === 'boolean') base.fileTypes.notes = raw.fileTypes.notes;
			if (typeof raw.fileTypes.epub === 'boolean') base.fileTypes.epub = raw.fileTypes.epub;
			if (typeof raw.fileTypes.snapshot === 'boolean') base.fileTypes.snapshot = raw.fileTypes.snapshot;
		}

		if (raw.embedding && typeof raw.embedding === 'object') {
			const e = raw.embedding;
			if (typeof e.provider === 'string' && e.provider.trim()) base.embedding.provider = e.provider.trim();
			if (typeof e.endpoint === 'string' && e.endpoint.trim()) base.embedding.endpoint = e.endpoint.trim();
			if (typeof e.apiKey === 'string') base.embedding.apiKey = e.apiKey.trim();
			if (typeof e.model === 'string' && e.model.trim()) base.embedding.model = e.model.trim();
			if (Number.isInteger(Number(e.dimensions))) {
				const d = Number(e.dimensions);
				if (d >= 64 && d <= 4096) base.embedding.dimensions = d;
			}
			if (Number.isInteger(Number(e.batchSize))) {
				base.embedding.batchSize = Math.max(1, Math.min(10, Number(e.batchSize)));
			}
			if (Number.isInteger(Number(e.minIntervalMs))) {
				base.embedding.minIntervalMs = Math.max(0, Math.min(10000, Number(e.minIntervalMs)));
			}
			if (Number.isInteger(Number(e.timeoutMs))) {
				base.embedding.timeoutMs = Math.max(3000, Math.min(120000, Number(e.timeoutMs)));
			}
		}

		if (raw.search && typeof raw.search === 'object') {
			const s = raw.search;
			if (['hybrid', 'lexical', 'vector'].includes(s.defaultMode)) {
				base.search.defaultMode = s.defaultMode;
			}
			if (Number.isFinite(Number(s.lexicalWeight))) {
				base.search.lexicalWeight = Math.max(0, Math.min(1, Number(s.lexicalWeight)));
			}
			if (Number.isFinite(Number(s.vectorWeight))) {
				base.search.vectorWeight = Math.max(0, Math.min(1, Number(s.vectorWeight)));
			}
			if (Number.isInteger(Number(s.rrfK)) && Number(s.rrfK) > 0) {
				base.search.rrfK = Number(s.rrfK);
			}
		}

		return base;
	}

	function sanitizeKey(key) {
		return String(key || '').replace(/[^a-zA-Z0-9_-]/g, '_');
	}

	class IndexStorage {
		constructor() {
			this.baseDir = null;
			this.docsDir = null;
			this.cacheDir = null;
			this.configPath = null;
			this.manifestPath = null;
			this.registryPath = null;
			this.invertedCachePath = null;
			this.queryLruCachePath = null;
			this._encoder = new TextEncoder();
			this._decoder = new TextDecoder('utf-8');
		}

		async init() {
			const dataDir = Zotero.DataDirectory.dir;
			this.baseDir = PathUtils.join(dataDir, 'mind-index');
			this.docsDir = PathUtils.join(this.baseDir, 'docs');
			this.cacheDir = PathUtils.join(this.baseDir, 'cache');
			this.configPath = PathUtils.join(this.baseDir, 'config.json');
			this.manifestPath = PathUtils.join(this.baseDir, 'manifest.json');
			this.registryPath = PathUtils.join(this.baseDir, 'registry.json');
			this.invertedCachePath = PathUtils.join(this.cacheDir, 'inverted.json');
			this.queryLruCachePath = PathUtils.join(this.cacheDir, 'query-vec-lru.json');

			await IOUtils.makeDirectory(this.baseDir, { ignoreExisting: true, createAncestors: true });
			await IOUtils.makeDirectory(this.docsDir, { ignoreExisting: true });
			await IOUtils.makeDirectory(this.cacheDir, { ignoreExisting: true });
			return this.baseDir;
		}

		chunksPath(attKey) {
			return PathUtils.join(this.docsDir, `${sanitizeKey(attKey)}.chunks.json`);
		}

		vectorPath(attKey) {
			return PathUtils.join(this.docsDir, `${sanitizeKey(attKey)}.vec.f32`);
		}

		checkpointPath(attKey) {
			return PathUtils.join(this.cacheDir, `part-${sanitizeKey(attKey)}.json`);
		}

		async vectorExists(attKey) {
			try {
				return await IOUtils.exists(this.vectorPath(attKey));
			}
			catch (_) {
				return false;
			}
		}

		async vectorFileSize(attKey) {
			try {
				const stat = await IOUtils.stat(this.vectorPath(attKey));
				return stat?.size || 0;
			}
			catch (_) {
				return 0;
			}
		}

		async _readJson(filePath) {
			try {
				const bytes = await IOUtils.read(filePath);
				return JSON.parse(this._decoder.decode(bytes));
			}
			catch (e) {
				if (e?.name === 'NotFoundError' || /No such file|not found/i.test(String(e))) {
					return null;
				}
				Zotero.logError(e);
				return null;
			}
		}

		async _writeJson(filePath, data, permissions = null) {
			const text = JSON.stringify(data, null, 2) + '\n';
			const bytes = this._encoder.encode(text);
			await IOUtils.write(filePath, bytes, { tmpPath: `${filePath}.tmp` });
			if (permissions && typeof IOUtils.setPermissions === 'function') {
				try {
					await IOUtils.setPermissions(filePath, permissions);
				}
				catch (_) {
					// Best-effort POSIX permission hardening
				}
			}
		}

		async loadConfig() {
			const raw = await this._readJson(this.configPath);
			const config = mergeConfig(raw);
			if (!raw) {
				await this.saveConfig(config);
			}
			return config;
		}

		async saveConfig(config) {
			const normalized = mergeConfig(config);
			await this._writeJson(this.configPath, normalized, 0o600);
			return normalized;
		}

		async loadManifest() {
			const raw = await this._readJson(this.manifestPath);
			if (raw && raw.version === 1 && raw.docs && typeof raw.docs === 'object') {
				return raw;
			}
			return {
				version: 1,
				updatedAt: new Date().toISOString(),
				docs: {},
			};
		}

		async saveManifest(manifest) {
			manifest.version = 1;
			manifest.updatedAt = new Date().toISOString();
			await this._writeJson(this.manifestPath, manifest);
		}

		async loadRegistry() {
			return this._readJson(this.registryPath);
		}

		async saveRegistry(registrySnapshot) {
			await this._writeJson(this.registryPath, registrySnapshot);
		}

		async readVectorCheckpoint(attKey) {
			return this._readJson(this.checkpointPath(attKey));
		}

		async writeVectorCheckpoint(attKey, payload) {
			const bytes = this._encoder.encode(JSON.stringify(payload));
			const p = this.checkpointPath(attKey);
			await IOUtils.write(p, bytes, { tmpPath: `${p}.tmp` });
		}

		async deleteVectorCheckpoint(attKey) {
			try {
				await IOUtils.remove(this.checkpointPath(attKey), { ignoreAbsent: true });
			}
			catch (_) {}
		}

		async readDocChunks(attKey) {
			return this._readJson(this.chunksPath(attKey));
		}

		async writeDocChunks(attKey, payload) {
			// Compact JSON keeps disk files ~50% smaller for large books/PDFs
			const bytes = this._encoder.encode(JSON.stringify(payload));
			const filePath = this.chunksPath(attKey);
			await IOUtils.write(filePath, bytes, { tmpPath: `${filePath}.tmp` });
		}

		async readDocVectors(attKey) {
			try {
				return await IOUtils.read(this.vectorPath(attKey));
			}
			catch (e) {
				if (e?.name === 'NotFoundError' || /No such file|not found/i.test(String(e))) {
					return null;
				}
				throw e;
			}
		}

		async writeDocVectors(attKey, uint8Bytes) {
			const path = this.vectorPath(attKey);
			await IOUtils.write(path, uint8Bytes, { tmpPath: `${path}.tmp` });
		}

		async deleteDocFiles(attKey) {
			for (const p of [this.chunksPath(attKey), this.vectorPath(attKey), this.checkpointPath(attKey)]) {
				try {
					await IOUtils.remove(p, { ignoreAbsent: true });
				}
				catch (_) {}
			}
		}

		async deleteAllVectors() {
			try {
				const children = await IOUtils.getChildren(this.docsDir);
				for (const child of children) {
					if (child.endsWith('.vec.f32')) {
						await IOUtils.remove(child, { ignoreAbsent: true });
					}
				}
			}
			catch (_) {}
		}

		async readInvertedCache() {
			return this._readJson(this.invertedCachePath);
		}

		async writeInvertedCache(snapshot) {
			// Compact JSON for inverted cache to keep file small and fast
			const bytes = this._encoder.encode(JSON.stringify(snapshot));
			await IOUtils.write(this.invertedCachePath, bytes, { tmpPath: `${this.invertedCachePath}.tmp` });
		}

		async readQueryLruCache() {
			return this._readJson(this.queryLruCachePath);
		}

		async writeQueryLruCache(snapshot) {
			const bytes = this._encoder.encode(JSON.stringify(snapshot));
			await IOUtils.write(this.queryLruCachePath, bytes, { tmpPath: `${this.queryLruCachePath}.tmp` });
		}
	}

	ns.storage = {
		DEFAULT_CONFIG,
		mergeConfig,
		IndexStorage,
	};
})(globalThis);
