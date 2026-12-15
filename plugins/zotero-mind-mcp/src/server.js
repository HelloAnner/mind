/* global Zotero, ChromeUtils, Cc, Ci, TextDecoder, TextEncoder */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPModules = root.ZoteroMindMCPModules || {});

	const STATUS_TEXT = {
		200: 'OK',
		202: 'Accepted',
		204: 'No Content',
		400: 'Bad Request',
		401: 'Unauthorized',
		403: 'Forbidden',
		404: 'Not Found',
		405: 'Method Not Allowed',
		500: 'Internal Server Error',
	};

	const textDecoder = new TextDecoder('utf-8');
	const textEncoder = new TextEncoder();

	const MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024; // 16 MB safety cap
	const WRITE_CHUNK_BYTES = 32 * 1024; // 32 KB chunked binary write to avoid large Array.from spikes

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
				if (total + n > MAX_REQUEST_BODY_BYTES) {
					throw new Error(`Request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes limit`);
				}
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
			if (String(e?.message || '').includes('Request body exceeds')) {
				throw e;
			}
			Zotero.debug(`[zotero-mind-mcp] Failed reading request body: ${e.message}`);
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

	function getRemoteAddr(request, response) {
		// Respect X-Forwarded-For only if peer is loopback (e.g. tailscale serve proxy)
		let peer = '';
		try {
			peer = response?._connection?.transport?.host || '';
		}
		catch (_) {}
		const ipCore = root.ZoteroMindMCPCore.ip;
		if (peer && ipCore.isLoopbackIP(peer)) {
			const xff = getHeader(request, 'X-Forwarded-For');
			if (xff) {
				const first = xff.split(',')[0].trim();
				if (first) return first;
			}
		}
		return peer || '127.0.0.1';
	}

	function sendResponse(response, statusCode, payload, extraHeaders = {}) {
		const statusText = STATUS_TEXT[statusCode] || 'OK';
		const hasBody = payload !== undefined && payload !== null;
		const jsonStr = hasBody ? (typeof payload === 'string' ? payload : JSON.stringify(payload)) : '';
		const bytes = hasBody ? textEncoder.encode(jsonStr) : new Uint8Array(0);

		response.setStatusLine('1.1', statusCode, statusText);
		if (hasBody) {
			response.setHeader('Content-Type', 'application/json; charset=utf-8', false);
		}
		response.setHeader('Content-Length', String(bytes.byteLength), false);
		response.setHeader('Access-Control-Allow-Origin', '*', false);
		response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS', false);
		response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, X-Mind-Mcp-Token, Mcp-Session-Id, MCP-Protocol-Version', false);
		response.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, MCP-Protocol-Version', false);
		response.setHeader('Cache-Control', 'no-store', false);

		for (const [k, v] of Object.entries(extraHeaders || {})) {
			if (v !== undefined && v !== null && v !== '') {
				response.setHeader(k, String(v), false);
			}
		}

		if (bytes.byteLength > 0) {
			const binOut = Cc['@mozilla.org/binaryoutputstream;1'].createInstance(Ci.nsIBinaryOutputStream);
			binOut.setOutputStream(response.bodyOutputStream);
			for (let offset = 0; offset < bytes.byteLength; offset += WRITE_CHUNK_BYTES) {
				const end = Math.min(offset + WRITE_CHUNK_BYTES, bytes.byteLength);
				const slice = bytes.subarray(offset, end);
				binOut.writeByteArray(Array.from(slice));
			}
		}
		response.finish();
	}

	class MindMCPHttpServer {
		constructor(controller) {
			this.controller = controller;
			this._server = null;
			this._port = null;
			this._bindMode = null;
			this._running = false;
			this._lastError = null;
		}

		get status() {
			return {
				running: this._running,
				port: this._port,
				bindMode: this._bindMode,
				localUrl: this._running && this._port ? `http://127.0.0.1:${this._port}/mcp` : null,
				lastError: this._lastError,
			};
		}

		async start(port, bindMode = 'tailscale') {
			await this.stop();
			const targetPort = Math.max(1024, Math.min(65535, Number(port) || 23120));
			const mode = ['tailscale', 'all', 'loopback'].includes(bindMode) ? bindMode : 'tailscale';
			const bindHost = mode === 'loopback' ? '127.0.0.1' : '0.0.0.0';

			try {
				const { HttpServer } = ChromeUtils.importESModule('chrome://remote/content/server/httpd.sys.mjs');
				const srv = new HttpServer();
				srv.registerPrefixHandler('/', (req, res) => {
					this._handle(req, res);
				});

				// Use _start(port, host) so non-loopback mode binds 0.0.0.0 for Tailscale peers
				if (bindHost === '127.0.0.1') {
					srv.start(targetPort);
				}
				else {
					srv._start(targetPort, bindHost);
				}

				// Allow Tailscale IP (100.x.y.z), MagicDNS (*.ts.net), LAN IPs, and localhost Host headers
				const identity = srv.identity;
				identity.getScheme = () => 'http';
				identity.has = (scheme) => scheme === 'http';

				this._server = srv;
				this._port = srv.identity.primaryPort;
				this._bindMode = mode;
				this._running = true;
				this._lastError = null;
				Zotero.debug(`[zotero-mind-mcp] MCP HTTP server listening on ${bindHost}:${this._port} (bindMode=${mode})`);
				return this.status;
			}
			catch (e) {
				this._server = null;
				this._port = null;
				this._bindMode = mode;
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

		async _handle(request, response) {
			response.processAsync();
			const ipCore = root.ZoteroMindMCPCore.ip;
			const authCore = root.ZoteroMindMCPCore.auth;
			const mcpCore = root.ZoteroMindMCPCore.mcp;

			try {
				const method = (request.method || 'GET').toUpperCase();
				if (method === 'OPTIONS') {
					sendResponse(response, 204, undefined);
					return;
				}

				const remoteAddr = getRemoteAddr(request, response);
				const cfg = this.controller.config;

				// Enforce IP allowlist when bindMode is 'tailscale' or 'loopback'
				if (!ipCore.isIPAllowed(remoteAddr, cfg.bindMode)) {
					sendResponse(response, 403, {
						ok: false,
						error: `Forbidden: client IP ${remoteAddr} is not allowed under bindMode="${cfg.bindMode}"`,
					});
					return;
				}

				const path = request.path || '/';
				const query = parseQueryString(request.queryString || '');

				// Public lightweight health check
				if (method === 'GET' && (path === '/' || path === '/ping' || path === '/health')) {
					sendResponse(response, 200, {
						ok: true,
						service: 'zotero-mind-mcp',
						version: this.controller.version,
						transport: 'streamable-http',
						endpoint: '/mcp',
						port: this._port,
						bindMode: cfg.bindMode,
						requireAuth: Boolean(cfg.requireAuth),
						allowWrite: Boolean(cfg.allowWrite),
						toolsCount: this.controller.protocol.getToolCount(),
					});
					return;
				}

				// Authenticate every non-health request
				const rawToken = authCore.extractTokenFromRequest({
					authorization: getHeader(request, 'Authorization'),
					headerToken: getHeader(request, 'X-Mind-Mcp-Token'),
					queryToken: query.token || '',
				});
				const authResult = authCore.authenticate(cfg, rawToken);
				if (!authResult.ok) {
					sendResponse(response, 401, {
						ok: false,
						error: `Unauthorized: ${authResult.reason}`,
					}, {
						'WWW-Authenticate': 'Bearer realm="zotero-mind-mcp"',
					});
					return;
				}

				// Record token usage metadata (throttled persistence inside controller)
				if (authResult.tokenEntry) {
					this.controller.markTokenUsed(authResult.tokenEntry.id);
				}

				// Authenticated status inspection endpoint
				if (method === 'GET' && path === '/status') {
					sendResponse(response, 200, {
						ok: true,
						...this.controller.getStatusSnapshot(),
					});
					return;
				}

				// Streamable HTTP MCP Endpoint (/mcp)
				if (path === '/mcp' || path === '/mcp/') {
					const sessionId = getHeader(request, 'Mcp-Session-Id') || null;
					const userAgent = getHeader(request, 'User-Agent') || '';

					if (method === 'DELETE') {
						if (sessionId) {
							this.controller.sessions.revokeSession(sessionId);
						}
						sendResponse(response, 200, { ok: true, closed: Boolean(sessionId) });
						return;
					}

					if (method === 'GET') {
						sendResponse(response, 405, {
							ok: false,
							error: 'Use POST /mcp for Streamable HTTP MCP JSON-RPC requests.',
						}, {
							Allow: 'POST, DELETE, OPTIONS',
						});
						return;
					}

					if (method === 'POST') {
						const rawBody = readRequestBody(request);
						let payload;
						try {
							payload = JSON.parse(rawBody);
						}
						catch (e) {
							sendResponse(
								response,
								400,
								mcpCore.makeErrorResponse(null, mcpCore.JSONRPC_ERRORS.PARSE_ERROR, `Parse error: ${e.message}`)
							);
							return;
						}

						const result = await this.controller.protocol.handlePayload(payload, {
							sessionId,
							remoteAddr,
							userAgent,
							tokenId: authResult.tokenId,
							tokenName: authResult.tokenName,
							allowWrite: authResult.allowWrite,
						});

						sendResponse(response, result.statusCode || 200, result.body, result.headers || {});
						return;
					}

					sendResponse(response, 405, { ok: false, error: `Method ${method} not allowed` });
					return;
				}

				sendResponse(response, 404, { ok: false, error: `Route not found: ${method} ${path}` });
			}
			catch (err) {
				Zotero.logError(err);
				sendResponse(response, 500, {
					ok: false,
					error: err?.message || String(err),
				});
			}
		}
	}

	ns.server = { MindMCPHttpServer };
})(globalThis);
