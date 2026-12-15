/* global Zotero, ChromeUtils, Components, Cc, Ci, TextDecoder, TextEncoder */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexModules = root.ZoteroMindIndexModules || {});

	const STATUS_TEXT = {
		200: 'OK',
		201: 'Created',
		204: 'No Content',
		400: 'Bad Request',
		401: 'Unauthorized',
		403: 'Forbidden',
		404: 'Not Found',
		405: 'Method Not Allowed',
		409: 'Conflict',
		500: 'Internal Server Error',
		503: 'Service Unavailable',
	};

	const textDecoder = new TextDecoder('utf-8');
	const textEncoder = new TextEncoder();

	function readRequestBody(request) {
		const stream = request.bodyInputStream;
		if (!stream) return '';
		try {
			const avail = stream.available();
			if (avail <= 0) return '';
			const binary = Cc['@mozilla.org/binaryinputstream;1'].createInstance(Ci.nsIBinaryInputStream);
			binary.setInputStream(stream);
			const chunks = [];
			let total = 0;
			while (true) {
				let n = 0;
				try {
					n = binary.available();
				}
				catch (_) {
					break;
				}
				if (n <= 0) break;
				const arr = binary.readByteArray(n);
				chunks.push(new Uint8Array(arr));
				total += arr.length;
			}
			const combined = new Uint8Array(total);
			let offset = 0;
			for (const c of chunks) {
				combined.set(c, offset);
				offset += c.length;
			}
			return textDecoder.decode(combined);
		}
		catch (e) {
			Zotero.debug(`[zotero-mind-index] Failed reading request body: ${e.message}`);
			return '';
		}
	}

	function parseQueryString(qs) {
		const out = {};
		if (!qs) return out;
		for (const pair of qs.split('&')) {
			if (!pair) continue;
			const eq = pair.indexOf('=');
			const k = eq === -1 ? pair : pair.slice(0, eq);
			const v = eq === -1 ? '' : pair.slice(eq + 1);
			try {
				out[decodeURIComponent(k.replace(/\+/g, ' '))] = decodeURIComponent(v.replace(/\+/g, ' '));
			}
			catch (_) {
				out[k] = v;
			}
		}
		return out;
	}

	function getHeader(request, name) {
		try {
			if (request.hasHeader(name)) {
				return request.getHeader(name);
			}
		}
		catch (_) {}
		return '';
	}

	function sendJson(response, statusCode, payload) {
		const statusText = STATUS_TEXT[statusCode] || 'OK';
		const jsonStr = payload === undefined ? '' : JSON.stringify(payload);
		const bytes = textEncoder.encode(jsonStr);

		response.setStatusLine('1.1', statusCode, statusText);
		response.setHeader('Content-Type', 'application/json; charset=utf-8', false);
		response.setHeader('Content-Length', String(bytes.byteLength), false);
		response.setHeader('Access-Control-Allow-Origin', '*', false);
		response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS', false);
		response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Mind-Index-Token, X-Zmind-Token', false);
		response.setHeader('Cache-Control', 'no-store', false);

		if (bytes.byteLength > 0) {
			const binOut = Cc['@mozilla.org/binaryoutputstream;1'].createInstance(Ci.nsIBinaryOutputStream);
			binOut.setOutputStream(response.bodyOutputStream);
			binOut.writeByteArray(Array.from(bytes));
		}
		response.finish();
	}

	class MindIndexHttpServer {
		constructor(controller) {
			this.controller = controller;
			this._server = null;
			this._port = null;
			this._running = false;
			this._lastError = null;
		}

		get status() {
			return {
				running: this._running,
				port: this._port,
				baseUrl: this._running && this._port ? `http://127.0.0.1:${this._port}` : null,
				lastError: this._lastError,
			};
		}

		async start(port) {
			await this.stop();
			const targetPort = Number(port) || 23121;
			try {
				const { HttpServer } = ChromeUtils.importESModule('chrome://remote/content/server/httpd.sys.mjs');
				const srv = new HttpServer();
				srv.registerPrefixHandler('/', (req, res) => {
					this._handle(req, res);
				});
				srv.start(targetPort);
				this._server = srv;
				this._port = srv.identity.primaryPort;
				this._running = true;
				this._lastError = null;
				Zotero.debug(`[zotero-mind-index] HTTP server listening on http://127.0.0.1:${this._port}`);
				return this.status;
			}
			catch (e) {
				this._server = null;
				this._port = null;
				this._running = false;
				this._lastError = e?.message || String(e);
				Zotero.logError(e);
				return this.status;
			}
		}

		async stop() {
			if (!this._server) {
				this._running = false;
				return;
			}
			const srv = this._server;
			this._server = null;
			this._running = false;
			this._port = null;
			await new Promise(resolve => {
				try {
					srv.stop(() => resolve());
				}
				catch (_) {
					resolve();
				}
			});
		}

		_checkAuth(request) {
			const cfg = this.controller.config;
			if (!cfg?.requireAuth) return true;
			const expected = cfg.authToken;
			if (!expected) return true;

			const h1 = getHeader(request, 'X-Mind-Index-Token');
			const h2 = getHeader(request, 'X-Zmind-Token');
			const auth = getHeader(request, 'Authorization');
			const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

			return h1 === expected || h2 === expected || bearer === expected;
		}

		async _handle(request, response) {
			response.processAsync();
			try {
				const method = (request.method || 'GET').toUpperCase();
				if (method === 'OPTIONS') {
					sendJson(response, 204, undefined);
					return;
				}

				// Normalize optional /mind-index prefix so both /search and /mind-index/search work
				let path = request.path || '/';
				if (path.startsWith('/mind-index/')) {
					path = path.slice('/mind-index'.length);
				}
				else if (path === '/mind-index') {
					path = '/';
				}

				const query = parseQueryString(request.queryString || '');

				// Public health check
				if (method === 'GET' && (path === '/' || path === '/ping' || path === '/health')) {
					sendJson(response, 200, {
						ok: true,
						service: 'zotero-mind-index',
						version: this.controller.version,
						port: this._port,
						dataDir: this.controller.storage?.baseDir || null,
						requireAuth: Boolean(this.controller.config?.requireAuth),
					});
					return;
				}

				if (!this._checkAuth(request)) {
					sendJson(response, 401, { ok: false, error: 'Unauthorized: invalid or missing token' });
					return;
				}

				let body = {};
				if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
					const rawBody = readRequestBody(request);
					if (rawBody && rawBody.trim()) {
						try {
							body = JSON.parse(rawBody);
						}
						catch (e) {
							sendJson(response, 400, { ok: false, error: `Invalid JSON body: ${e.message}` });
							return;
						}
					}
				}

				// Route dispatch
				if (method === 'GET' && path === '/status') {
					const status = await this.controller.getStatus();
					sendJson(response, 200, { ok: true, ...status });
					return;
				}

				if (method === 'GET' && path === '/config') {
					sendJson(response, 200, { ok: true, config: this.controller.getSanitizedConfig() });
					return;
				}

				if ((method === 'POST' || method === 'GET') && path === '/search') {
					const params = method === 'GET'
						? {
							query: query.q || query.query || '',
							mode: query.mode,
							topK: query.topK ? Number(query.topK) : undefined,
							groupByDoc: query.groupByDoc === 'true' || query.groupByDoc === '1',
							filters: {
								collections: query.collection ? query.collection.split(',') : undefined,
								tags: query.tag ? query.tag.split(',') : undefined,
								itemKeys: query.itemKey ? query.itemKey.split(',') : undefined,
								attKeys: query.attKey ? query.attKey.split(',') : undefined,
								blockTypes: query.type ? query.type.split(',') : undefined,
							},
						}
						: body;

					if (!params.query || !String(params.query).trim()) {
						sendJson(response, 400, { ok: false, error: 'Missing required parameter: query' });
						return;
					}
					const result = await this.controller.search(params);
					sendJson(response, 200, { ok: true, ...result });
					return;
				}

				if (method === 'GET' && path === '/docs') {
					const docs = this.controller.listIndexedDocs({
						status: query.status || null,
						sourceKind: query.sourceKind || null,
						limit: query.limit ? Number(query.limit) : 500,
						offset: query.offset ? Number(query.offset) : 0,
					});
					sendJson(response, 200, { ok: true, ...docs });
					return;
				}

				if (method === 'GET' && path === '/registry') {
					const reg = this.controller.registry.list({
						status: query.status || null,
						limit: query.limit ? Number(query.limit) : 500,
						offset: query.offset ? Number(query.offset) : 0,
					});
					sendJson(response, 200, { ok: true, ...reg });
					return;
				}

				// /doc/:key/chunks or /doc/:key/outline or DELETE /doc/:key
				const docMatch = path.match(/^\/doc\/([^/]+)(?:\/(chunks|outline))?$/);
				if (docMatch) {
					const key = decodeURIComponent(docMatch[1]);
					const sub = docMatch[2] || '';

					if (method === 'GET' && sub === 'chunks') {
						const res = await this.controller.getDocumentChunks(key, {
							chunkIndex: query.chunkIndex !== undefined ? Number(query.chunkIndex) : null,
							window: query.window !== undefined ? Number(query.window) : 0,
							page: query.page !== undefined ? Number(query.page) : null,
							type: query.type || null,
							offset: query.offset !== undefined ? Number(query.offset) : 0,
							limit: query.limit !== undefined ? Number(query.limit) : 100,
						});
						if (!res) {
							sendJson(response, 404, { ok: false, error: `Document not found in index: ${key}` });
							return;
						}
						sendJson(response, 200, { ok: true, ...res });
						return;
					}

					if (method === 'GET' && sub === 'outline') {
						const res = await this.controller.getDocumentOutline(key);
						if (!res) {
							sendJson(response, 404, { ok: false, error: `Document not found in index: ${key}` });
							return;
						}
						sendJson(response, 200, { ok: true, ...res });
						return;
					}

					if (method === 'DELETE' && !sub) {
						const removed = await this.controller.deleteDocument(key);
						sendJson(response, 200, { ok: true, removed });
						return;
					}
				}

				if (method === 'POST' && path === '/reindex') {
					const res = await this.controller.triggerReindex(body);
					sendJson(response, 200, { ok: true, ...res });
					return;
				}

				if (method === 'POST' && path === '/queue/pause') {
					this.controller.pauseQueue();
					sendJson(response, 200, { ok: true, queue: this.controller.queue.getSnapshot() });
					return;
				}

				if (method === 'POST' && path === '/queue/resume') {
					this.controller.resumeQueue();
					sendJson(response, 200, { ok: true, queue: this.controller.queue.getSnapshot() });
					return;
				}

				if (method === 'POST' && path === '/queue/retry') {
					const retried = this.controller.retryFailed();
					sendJson(response, 200, { ok: true, retried, queue: this.controller.queue.getSnapshot() });
					return;
				}

				if (method === 'POST' && path === '/queue/clear') {
					this.controller.clearQueue();
					sendJson(response, 200, { ok: true, queue: this.controller.queue.getSnapshot() });
					return;
				}

				if (method === 'POST' && path === '/test-embedding') {
					const res = await this.controller.testEmbedding(body);
					sendJson(response, 200, res);
					return;
				}

				if (method === 'POST' && path === '/locate') {
					const res = await this.controller.locateInReader(body);
					sendJson(response, 200, { ok: true, ...res });
					return;
				}

				sendJson(response, 404, { ok: false, error: `Route not found: ${method} ${path}` });
			}
			catch (err) {
				Zotero.logError(err);
				sendJson(response, 500, {
					ok: false,
					error: err?.message || String(err),
				});
			}
		}
	}

	ns.server = { MindIndexHttpServer };
})(globalThis);
