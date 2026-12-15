'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPCore = root.ZoteroMindMCPCore || {});

	const SUPPORTED_PROTOCOL_VERSIONS = [
		'2025-06-18',
		'2025-03-26',
		'2024-11-05',
	];
	const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

	const JSONRPC_ERRORS = {
		PARSE_ERROR: -32700,
		INVALID_REQUEST: -32600,
		METHOD_NOT_FOUND: -32601,
		INVALID_PARAMS: -32602,
		INTERNAL_ERROR: -32603,
	};

	function makeErrorResponse(id, code, message, data = undefined) {
		const err = { code, message: String(message || 'Error') };
		if (data !== undefined) {
			err.data = data;
		}
		return {
			jsonrpc: '2.0',
			id: id !== undefined ? id : null,
			error: err,
		};
	}

	function makeResultResponse(id, result) {
		return {
			jsonrpc: '2.0',
			id,
			result,
		};
	}

	class AsyncSemaphore {
		constructor(maxConcurrent = 2) {
			this.max = Math.max(1, Number(maxConcurrent) || 2);
			this.active = 0;
			this.queue = [];
		}

		acquire() {
			if (this.active < this.max) {
				this.active++;
				return Promise.resolve();
			}
			return new Promise(resolve => {
				this.queue.push(resolve);
			});
		}

		release() {
			this.active = Math.max(0, this.active - 1);
			if (this.queue.length > 0 && this.active < this.max) {
				this.active++;
				const next = this.queue.shift();
				next();
			}
		}

		async run(fn) {
			await this.acquire();
			try {
				return await fn();
			}
			finally {
				this.release();
			}
		}
	}

	function yieldToEventLoop() {
		return new Promise(resolve => {
			if (typeof setTimeout === 'function') {
				setTimeout(resolve, 0);
			}
			else {
				resolve();
			}
		});
	}

	class MCPProtocolHandler {
		constructor({ serverName = 'zotero-mind-mcp', serverVersion = '1.0.0', tools = [], resources = [], sessionManager = null, maxConcurrentHeavy = 2 } = {}) {
			this.serverName = serverName;
			this.serverVersion = serverVersion;
			this.sessionManager = sessionManager;
			this._heavySemaphore = new AsyncSemaphore(maxConcurrentHeavy);
			this._toolsByName = new Map();
			this._resourcesByUri = new Map();
			this.setTools(tools);
			this.setResources(resources);
		}

		setTools(tools) {
			this._toolsByName.clear();
			for (const t of tools || []) {
				if (t && t.name) {
					this._toolsByName.set(t.name, t);
				}
			}
		}

		setResources(resources) {
			this._resourcesByUri.clear();
			for (const r of resources || []) {
				if (r && r.uri) {
					this._resourcesByUri.set(r.uri, r);
				}
			}
		}

		getToolCount() {
			return this._toolsByName.size;
		}

		listToolDescriptors(allowWrite = true) {
			const list = [];
			for (const tool of this._toolsByName.values()) {
				if (!allowWrite && tool.access === 'write') {
					continue;
				}
				const descriptor = {
					name: tool.name,
					description: tool.description,
					inputSchema: tool.inputSchema || { type: 'object', properties: {} },
				};
				if (tool.annotations) {
					descriptor.annotations = tool.annotations;
				}
				else {
					descriptor.annotations = {
						readOnlyHint: tool.access !== 'write',
						destructiveHint: Boolean(tool.destructive),
						idempotentHint: Boolean(tool.idempotent),
						openWorldHint: false,
					};
				}
				list.push(descriptor);
			}
			return list;
		}

		listResourceDescriptors() {
			const list = [];
			for (const res of this._resourcesByUri.values()) {
				list.push({
					uri: res.uri,
					name: res.name,
					description: res.description,
					mimeType: res.mimeType || 'application/json',
				});
			}
			return list;
		}

		/**
		 * Process a single JSON-RPC 2.0 message or batch array.
		 * Returns { statusCode, headers, body } where body === undefined for 202 notification-only messages.
		 */
		async handlePayload(payload, ctx = {}) {
			if (Array.isArray(payload)) {
				if (payload.length === 0) {
					return {
						statusCode: 400,
						headers: {},
						body: makeErrorResponse(null, JSONRPC_ERRORS.INVALID_REQUEST, 'Empty JSON-RPC batch'),
					};
				}
				const responses = [];
				let assignedSessionId = null;
				for (let i = 0; i < payload.length; i++) {
					if (i > 0) {
						// Cooperatively yield between batch requests so Zotero UI stays responsive
						await yieldToEventLoop();
					}
					const single = await this._handleSingleMessage(payload[i], ctx);
					if (single.sessionId) {
						assignedSessionId = single.sessionId;
					}
					if (single.response !== undefined) {
						responses.push(single.response);
					}
				}
				const headers = assignedSessionId ? { 'Mcp-Session-Id': assignedSessionId } : {};
				if (responses.length === 0) {
					return { statusCode: 202, headers, body: undefined };
				}
				return { statusCode: 200, headers, body: responses };
			}

			if (!payload || typeof payload !== 'object') {
				return {
					statusCode: 400,
					headers: {},
					body: makeErrorResponse(null, JSONRPC_ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC payload'),
				};
			}

			const single = await this._handleSingleMessage(payload, ctx);
			const headers = single.sessionId ? { 'Mcp-Session-Id': single.sessionId } : {};
			if (single.response === undefined) {
				return { statusCode: 202, headers, body: undefined };
			}
			return {
				statusCode: single.statusCode || 200,
				headers,
				body: single.response,
			};
		}

		async _handleSingleMessage(msg, ctx) {
			if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
				return {
					statusCode: 400,
					response: makeErrorResponse(msg?.id ?? null, JSONRPC_ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request'),
				};
			}

			const isNotification = msg.id === undefined;
			const method = msg.method;
			const params = (msg.params && typeof msg.params === 'object') ? msg.params : {};
			const incomingSessionId = ctx.sessionId || null;
			const allowWrite = ctx.allowWrite !== false;

			// Reject explicitly revoked sessions
			if (method !== 'initialize' && incomingSessionId && this.sessionManager?.isRevoked(incomingSessionId)) {
				return {
					statusCode: 404,
					response: makeErrorResponse(msg.id ?? null, -32001, 'Session has been revoked. Please re-initialize.'),
				};
			}

			const t0 = Date.now();
			let session = incomingSessionId ? this.sessionManager?.getSession(incomingSessionId) : null;

			// Notifications (no id => return 202 Accepted with no body)
			if (isNotification || method.startsWith('notifications/')) {
				if (this.sessionManager && incomingSessionId) {
					this.sessionManager.touchSession(incomingSessionId, {
						method,
						remoteAddr: ctx.remoteAddr,
						tokenId: ctx.tokenId,
						tokenName: ctx.tokenName,
						userAgent: ctx.userAgent,
					});
				}
				return { response: undefined };
			}

			if (method === 'initialize') {
				const requestedVersion = params.protocolVersion;
				const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
					? requestedVersion
					: DEFAULT_PROTOCOL_VERSION;
				const clientInfo = params.clientInfo || {};
				const created = this.sessionManager
					? this.sessionManager.createSession({
						clientName: clientInfo.name || 'MCP Client',
						clientVersion: clientInfo.version || '',
						protocolVersion: negotiated,
						remoteAddr: ctx.remoteAddr,
						userAgent: ctx.userAgent,
						tokenId: ctx.tokenId,
						tokenName: ctx.tokenName,
					})
					: null;

				this.sessionManager?.recordCall({
					sessionId: created?.id || null,
					clientName: created ? `${created.clientName}${created.clientVersion ? ' ' + created.clientVersion : ''}` : 'MCP Client',
					remoteAddr: ctx.remoteAddr,
					tokenName: ctx.tokenName,
					method: 'initialize',
					ok: true,
					durationMs: Date.now() - t0,
				});

				return {
					sessionId: created?.id || null,
					response: makeResultResponse(msg.id, {
						protocolVersion: negotiated,
						capabilities: {
							tools: { listChanged: false },
							resources: { subscribe: false, listChanged: false },
						},
						serverInfo: {
							name: this.serverName,
							version: this.serverVersion,
						},
						instructions: 'Zotero Mind MCP Server — LLM Wiki + full read/write Zotero library. Start queries by calling wiki_read_index (and wiki_search / wiki_read_page) on the compiled Markdown wiki before falling back to raw Zotero fulltext (get_item_text). To ingest new Zotero sources into the wiki, call wiki_list_uncompiled, inspect raw items/annotations/notes/text, compile structured Markdown pages with [[wikilinks]] via wiki_write_page, and periodically verify health with wiki_lint.',
					}),
				};
			}

			if (method === 'ping') {
				this.sessionManager?.touchSession(incomingSessionId, {
					method: 'ping',
					remoteAddr: ctx.remoteAddr,
					tokenId: ctx.tokenId,
					tokenName: ctx.tokenName,
				});
				return { response: makeResultResponse(msg.id, {}) };
			}

			if (method === 'tools/list') {
				session = this.sessionManager?.touchSession(incomingSessionId, {
					method: 'tools/list',
					remoteAddr: ctx.remoteAddr,
					tokenId: ctx.tokenId,
					tokenName: ctx.tokenName,
				}) || session;
				return {
					response: makeResultResponse(msg.id, {
						tools: this.listToolDescriptors(allowWrite),
					}),
				};
			}

			if (method === 'resources/list') {
				session = this.sessionManager?.touchSession(incomingSessionId, {
					method: 'resources/list',
					remoteAddr: ctx.remoteAddr,
					tokenId: ctx.tokenId,
					tokenName: ctx.tokenName,
				}) || session;
				return {
					response: makeResultResponse(msg.id, {
						resources: this.listResourceDescriptors(),
					}),
				};
			}

			if (method === 'resources/read') {
				const uri = params.uri;
				const resource = this._resourcesByUri.get(uri);
				if (!resource) {
					return {
						response: makeErrorResponse(msg.id, JSONRPC_ERRORS.INVALID_PARAMS, `Unknown resource URI: ${uri}`),
					};
				}
				try {
					const data = await resource.read(ctx);
					const text = typeof data === 'string' ? data : JSON.stringify(data);
					session = this.sessionManager?.touchSession(incomingSessionId, {
						method: 'resources/read',
						tool: uri,
						remoteAddr: ctx.remoteAddr,
						tokenId: ctx.tokenId,
						tokenName: ctx.tokenName,
						ok: true,
					}) || session;
					this.sessionManager?.recordCall({
						sessionId: session?.id || incomingSessionId,
						clientName: session?.clientName || 'MCP Client',
						remoteAddr: ctx.remoteAddr,
						tokenName: ctx.tokenName,
						method: 'resources/read',
						tool: uri,
						ok: true,
						durationMs: Date.now() - t0,
					});
					return {
						response: makeResultResponse(msg.id, {
							contents: [
								{
									uri,
									mimeType: resource.mimeType || 'application/json',
									text,
								},
							],
						}),
					};
				}
				catch (e) {
					const errMsg = e?.message || String(e);
					this.sessionManager?.recordCall({
						sessionId: session?.id || incomingSessionId,
						clientName: session?.clientName || 'MCP Client',
						remoteAddr: ctx.remoteAddr,
						tokenName: ctx.tokenName,
						method: 'resources/read',
						tool: uri,
						ok: false,
						durationMs: Date.now() - t0,
						error: errMsg,
					});
					return {
						response: makeErrorResponse(msg.id, JSONRPC_ERRORS.INTERNAL_ERROR, errMsg),
					};
				}
			}

			if (method === 'tools/call') {
				const toolName = params.name;
				const args = (params.arguments && typeof params.arguments === 'object') ? params.arguments : {};
				const tool = this._toolsByName.get(toolName);
				if (!tool) {
					return {
						response: makeErrorResponse(msg.id, JSONRPC_ERRORS.INVALID_PARAMS, `Unknown tool: ${toolName}`),
					};
				}
				if (tool.access === 'write' && !allowWrite) {
					const denied = `Write permission denied for tool "${toolName}" (read-only mode or read-only token).`;
					this.sessionManager?.recordCall({
						sessionId: session?.id || incomingSessionId,
						clientName: session?.clientName || 'MCP Client',
						remoteAddr: ctx.remoteAddr,
						tokenName: ctx.tokenName,
						method: 'tools/call',
						tool: toolName,
						ok: false,
						durationMs: Date.now() - t0,
						error: denied,
					});
					return {
						response: makeResultResponse(msg.id, {
							content: [{ type: 'text', text: JSON.stringify({ ok: false, error: denied }) }],
							isError: true,
						}),
					};
				}

				try {
					const isHeavy = Boolean(tool.heavy) || (typeof tool.isHeavy === 'function' && tool.isHeavy(args));
					const result = isHeavy
						? await this._heavySemaphore.run(() => tool.handler(args, ctx))
						: await tool.handler(args, ctx);
					const text = typeof result === 'string' ? result : JSON.stringify(result);
					session = this.sessionManager?.touchSession(incomingSessionId, {
						method: 'tools/call',
						tool: toolName,
						remoteAddr: ctx.remoteAddr,
						tokenId: ctx.tokenId,
						tokenName: ctx.tokenName,
						ok: true,
					}) || session;
					this.sessionManager?.recordCall({
						sessionId: session?.id || incomingSessionId,
						clientName: session?.clientName || 'MCP Client',
						remoteAddr: ctx.remoteAddr,
						tokenName: ctx.tokenName,
						method: 'tools/call',
						tool: toolName,
						ok: true,
						durationMs: Date.now() - t0,
					});
					return {
						response: makeResultResponse(msg.id, {
							content: [{ type: 'text', text }],
							isError: false,
						}),
					};
				}
				catch (e) {
					const errMsg = e?.message || String(e);
					session = this.sessionManager?.touchSession(incomingSessionId, {
						method: 'tools/call',
						tool: toolName,
						remoteAddr: ctx.remoteAddr,
						tokenId: ctx.tokenId,
						tokenName: ctx.tokenName,
						ok: false,
					}) || session;
					this.sessionManager?.recordCall({
						sessionId: session?.id || incomingSessionId,
						clientName: session?.clientName || 'MCP Client',
						remoteAddr: ctx.remoteAddr,
						tokenName: ctx.tokenName,
						method: 'tools/call',
						tool: toolName,
						ok: false,
						durationMs: Date.now() - t0,
						error: errMsg,
					});
					return {
						response: makeResultResponse(msg.id, {
							content: [{ type: 'text', text: JSON.stringify({ ok: false, error: errMsg }) }],
							isError: true,
						}),
					};
				}
			}

			return {
				response: makeErrorResponse(msg.id, JSONRPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${method}`),
			};
		}
	}

	const api = {
		SUPPORTED_PROTOCOL_VERSIONS,
		DEFAULT_PROTOCOL_VERSION,
		JSONRPC_ERRORS,
		MCPProtocolHandler,
		makeErrorResponse,
		makeResultResponse,
	};

	ns.mcp = api;
	if (typeof module !== 'undefined' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
