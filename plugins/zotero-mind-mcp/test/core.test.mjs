import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ip = require('../src/core/ip.js');
const auth = require('../src/core/auth.js');
const { SessionManager } = require('../src/core/sessions.js');
const { MCPProtocolHandler } = require('../src/core/mcp.js');
const wiki = require('../src/core/wiki.js');

test('IP allowlist matches loopback and Tailscale IPv4/IPv6 accurately', () => {
	assert.equal(ip.isLoopbackIP('127.0.0.1'), true);
	assert.equal(ip.isLoopbackIP('::1'), true);
	assert.equal(ip.isLoopbackIP('::ffff:127.0.0.1'), true);
	assert.equal(ip.isLoopbackIP('100.93.170.26'), false);

	assert.equal(ip.isTailscaleIP('100.64.0.1'), true);
	assert.equal(ip.isTailscaleIP('100.93.170.26'), true);
	assert.equal(ip.isTailscaleIP('100.127.255.254'), true);
	assert.equal(ip.isTailscaleIP('::ffff:100.93.170.26'), true);
	assert.equal(ip.isTailscaleIP('fd7a:115c:a1e0::5c32:aa1b'), true);
	assert.equal(ip.isTailscaleIP('100.128.0.1'), false);
	assert.equal(ip.isTailscaleIP('192.168.1.50'), false);

	assert.equal(ip.isIPAllowed('100.93.170.26', 'tailscale'), true);
	assert.equal(ip.isIPAllowed('127.0.0.1', 'tailscale'), true);
	assert.equal(ip.isIPAllowed('192.168.1.50', 'tailscale'), false);
	assert.equal(ip.isIPAllowed('192.168.1.50', 'all'), true);
	assert.equal(ip.isIPAllowed('100.93.170.26', 'loopback'), false);
	assert.equal(ip.isIPAllowed('127.0.0.1', 'loopback'), true);
});

test('Token auth enforces Bearer token, enabled flag, and read/write permissions', () => {
	const rwTok = auth.normalizeTokenEntry({ id: 't1', name: 'RW', token: 'zmcp_rw_secret_123456', allowWrite: true, enabled: true });
	const roTok = auth.normalizeTokenEntry({ id: 't2', name: 'RO', token: 'zmcp_ro_secret_123456', allowWrite: false, enabled: true });
	const disTok = auth.normalizeTokenEntry({ id: 't3', name: 'DIS', token: 'zmcp_dis_secret_123456', allowWrite: true, enabled: false });
	const cfg = { requireAuth: true, allowWrite: true, tokens: [rwTok, roTok, disTok] };

	assert.equal(auth.extractTokenFromRequest({ authorization: 'Bearer zmcp_rw_secret_123456' }), 'zmcp_rw_secret_123456');
	assert.equal(auth.extractTokenFromRequest({ headerToken: 'zmcp_ro_secret_123456' }), 'zmcp_ro_secret_123456');

	const r1 = auth.authenticate(cfg, 'zmcp_rw_secret_123456');
	assert.equal(r1.ok, true);
	assert.equal(r1.allowWrite, true);
	assert.equal(r1.tokenName, 'RW');

	const r2 = auth.authenticate(cfg, 'zmcp_ro_secret_123456');
	assert.equal(r2.ok, true);
	assert.equal(r2.allowWrite, false);

	const r3 = auth.authenticate(cfg, 'zmcp_dis_secret_123456');
	assert.equal(r3.ok, false);

	const r4 = auth.authenticate(cfg, 'wrong');
	assert.equal(r4.ok, false);

	// Global read-only overrides token allowWrite
	const r5 = auth.authenticate({ ...cfg, allowWrite: false }, 'zmcp_rw_secret_123456');
	assert.equal(r5.ok, true);
	assert.equal(r5.allowWrite, false);
});

test('MCP protocol initialize, tools/list, tools/call, write guard, and session revocation', async () => {
	const sessions = new SessionManager({ maxLogs: 20, sessionTimeoutMs: 60_000 });
	let writeCalls = 0;

	const protocol = new MCPProtocolHandler({
		serverName: 'zotero-mind-mcp',
		serverVersion: '1.0.0',
		sessionManager: sessions,
		tools: [
			{
				name: 'kb_search',
				access: 'read',
				description: 'Search KB',
				inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
				async handler(args) {
					return { hits: [{ query: args.query, score: 0.99 }] };
				},
			},
			{
				name: 'create_note',
				access: 'write',
				description: 'Create note',
				inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
				async handler(args) {
					writeCalls++;
					return { ok: true, key: 'NOTE01', text: args.text };
				},
			},
		],
		resources: [
			{
				uri: 'zotero://context',
				name: 'Context',
				description: 'Active context',
				async read() {
					return { active: true };
				},
			},
		],
	});

	// 1. Initialize creates session
	const initRes = await protocol.handlePayload(
		{
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-03-26',
				clientInfo: { name: 'claude-code', version: '1.2.0' },
			},
		},
		{ remoteAddr: '100.93.170.99', tokenId: 't1', tokenName: 'Remote Mac', allowWrite: true }
	);
	assert.equal(initRes.statusCode, 200);
	assert.ok(initRes.headers['Mcp-Session-Id']);
	assert.equal(initRes.body.result.protocolVersion, '2025-03-26');
	const sessionId = initRes.headers['Mcp-Session-Id'];

	// 2. Notification returns 202 with empty body
	const notifRes = await protocol.handlePayload(
		{ jsonrpc: '2.0', method: 'notifications/initialized' },
		{ sessionId, remoteAddr: '100.93.170.99', tokenId: 't1', tokenName: 'Remote Mac' }
	);
	assert.equal(notifRes.statusCode, 202);
	assert.equal(notifRes.body, undefined);

	// 3. tools/list respects allowWrite
	const listRW = await protocol.handlePayload(
		{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
		{ sessionId, allowWrite: true }
	);
	assert.equal(listRW.body.result.tools.length, 2);

	const listRO = await protocol.handlePayload(
		{ jsonrpc: '2.0', id: 3, method: 'tools/list' },
		{ sessionId, allowWrite: false }
	);
	assert.equal(listRO.body.result.tools.length, 1);
	assert.equal(listRO.body.result.tools[0].name, 'kb_search');

	// 4. tools/call read & write
	const callRead = await protocol.handlePayload(
		{ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'kb_search', arguments: { query: 'Agent' } } },
		{ sessionId, remoteAddr: '100.93.170.99', tokenName: 'Remote Mac', allowWrite: true }
	);
	assert.equal(callRead.body.result.isError, false);
	assert.match(callRead.body.result.content[0].text, /Agent/);

	const callWriteDenied = await protocol.handlePayload(
		{ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'create_note', arguments: { text: 'hi' } } },
		{ sessionId, remoteAddr: '100.93.170.99', tokenName: 'RO', allowWrite: false }
	);
	assert.equal(callWriteDenied.body.result.isError, true);
	assert.equal(writeCalls, 0);

	const callWriteOk = await protocol.handlePayload(
		{ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'create_note', arguments: { text: 'hello' } } },
		{ sessionId, remoteAddr: '100.93.170.99', tokenName: 'Remote Mac', allowWrite: true }
	);
	assert.equal(callWriteOk.body.result.isError, false);
	assert.equal(writeCalls, 1);

	// 5. resources/read (compact JSON)
	const readRes = await protocol.handlePayload(
		{ jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: 'zotero://context' } },
		{ sessionId, allowWrite: true }
	);
	assert.equal(readRes.body.result.contents[0].text, '{"active":true}');

	// 6. Revoking session rejects subsequent calls with 404
	sessions.revokeSession(sessionId);
	const afterRevoke = await protocol.handlePayload(
		{ jsonrpc: '2.0', id: 8, method: 'tools/list' },
		{ sessionId, allowWrite: true }
	);
	assert.equal(afterRevoke.statusCode, 404);
	assert.equal(afterRevoke.body.error.code, -32001);
});

test('Heavy tools respect concurrency limit and batch requests complete cleanly', async () => {
	let active = 0;
	let peakActive = 0;
	const protocol = new MCPProtocolHandler({
		maxConcurrentHeavy: 2,
		tools: [
			{
				name: 'heavy_op',
				access: 'write',
				heavy: true,
				description: 'Simulated heavy operation',
				async handler(args) {
					active++;
					peakActive = Math.max(peakActive, active);
					await new Promise(r => setTimeout(r, 15));
					active--;
					return { n: args.n };
				},
			},
			{
				name: 'fast_op',
				access: 'read',
				description: 'Fast op',
				async handler(args) {
					return { v: args.v };
				},
			},
		],
	});

	// Fire 6 parallel heavy calls -> peak concurrency must stay <= 2
	const parallelResults = await Promise.all(
		[1, 2, 3, 4, 5, 6].map(n =>
			protocol.handlePayload(
				{ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name: 'heavy_op', arguments: { n } } },
				{ allowWrite: true }
			)
		)
	);
	assert.equal(parallelResults.length, 6);
	assert.ok(peakActive <= 2, `Expected peakActive <= 2, got ${peakActive}`);
	assert.equal(peakActive, 2);

	// Batch JSON-RPC array executes cleanly with compact output
	const batchRes = await protocol.handlePayload(
		[
			{ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'fast_op', arguments: { v: 'a' } } },
			{ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'fast_op', arguments: { v: 'b' } } },
		],
		{ allowWrite: true }
	);
	assert.equal(batchRes.statusCode, 200);
	assert.equal(batchRes.body.length, 2);
	assert.equal(batchRes.body[0].result.content[0].text, '{"v":"a"}');
	assert.equal(batchRes.body[1].result.content[0].text, '{"v":"b"}');
});

test('LLM Wiki core: path safety, frontmatter, wikilinks graph, index upsert, search, and lint', () => {
	assert.equal(wiki.normalizeRelativePath('concepts/llm-wiki'), 'concepts/llm-wiki.md');
	assert.equal(wiki.normalizeRelativePath('/sources/ABCD1234.md'), 'sources/ABCD1234.md');
	assert.throws(() => wiki.normalizeRelativePath('../secret.md'), /Unsafe/);
	assert.throws(() => wiki.normalizeRelativePath('concepts/../../etc/passwd'), /Unsafe/);

	const srcContent = `---
title: Karpathy LLM Wiki
zotero_key: ABCD1234
tags: [llm-wiki, second-brain]
---
# Karpathy LLM Wiki

RAG re-derives knowledge on every query; see [[concepts/compiled-wiki]] and [[entities/missing-node]].
`;
	const conceptContent = `---
title: Compiled Wiki
tags: [architecture]
---
# Compiled Wiki

Links back to [[sources/karpathy]].
`;

	const parsed = wiki.parseFrontmatter(srcContent);
	assert.equal(parsed.frontmatter.zotero_key, 'ABCD1234');
	assert.deepEqual(parsed.frontmatter.tags, ['llm-wiki', 'second-brain']);
	assert.deepEqual(wiki.extractWikilinks(srcContent), ['concepts/compiled-wiki', 'entities/missing-node']);

	let idx = wiki.upsertIndexEntry(wiki.DEFAULT_INDEX_MD, {
		relPath: 'sources/karpathy.md',
		title: 'Karpathy LLM Wiki',
		summary: 'Compiled knowledge base over raw sources',
	});
	idx = wiki.upsertIndexEntry(idx, {
		relPath: 'concepts/compiled-wiki.md',
		title: 'Compiled Wiki',
		summary: 'Incremental synthesis',
	});
	assert.match(idx, /\[\[sources\/karpathy\|Karpathy LLM Wiki\]\]/);
	assert.match(idx, /\[\[concepts\/compiled-wiki\|Compiled Wiki\]\]/);

	const pages = [
		{
			path: 'sources/karpathy.md',
			category: 'sources',
			title: wiki.extractTitle(srcContent, 'sources/karpathy.md'),
			summary: wiki.extractSummary(srcContent),
			frontmatter: parsed.frontmatter,
			links: wiki.extractWikilinks(srcContent),
			content: srcContent,
		},
		{
			path: 'concepts/compiled-wiki.md',
			category: 'concepts',
			title: wiki.extractTitle(conceptContent, 'concepts/compiled-wiki.md'),
			summary: wiki.extractSummary(conceptContent),
			frontmatter: wiki.parseFrontmatter(conceptContent).frontmatter,
			links: wiki.extractWikilinks(conceptContent),
			content: conceptContent,
		},
	];

	const hits = wiki.searchPages(pages, { query: 'Karpathy second-brain' });
	assert.ok(hits.length >= 1);
	assert.equal(hits[0].path, 'sources/karpathy.md');
	if (hits.length > 1) {
		assert.ok(hits[0].score > hits[1].score);
	}

	const lint = wiki.lintPages(pages, idx, new Set(['ABCD1234']));
	assert.equal(lint.brokenLinks.length, 1);
	assert.equal(lint.brokenLinks[0].target, 'entities/missing-node');
	assert.equal(lint.unindexedPages.length, 0);
	assert.equal(lint.orphanPages.length, 0);
	assert.equal(lint.staleZoteroKeys.length, 0);

	const removedIdx = wiki.removeIndexEntry(idx, 'sources/karpathy.md');
	assert.doesNotMatch(removedIdx, /sources\/karpathy/);
});
