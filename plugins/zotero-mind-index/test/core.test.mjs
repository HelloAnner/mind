import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

const hashMod = require('../src/core/hash.js');
const { IndexRegistry } = require('../src/core/registry.js');
const tokenizer = require('../src/core/tokenizer.js');
const chunker = require('../src/core/chunker.js');
const { BM25Index } = require('../src/core/bm25.js');
const {
	l2Normalize,
	encodeVectors,
	decodeVectors,
	VectorIndex,
	QueryVectorLRU,
} = require('../src/core/vector.js');
const { rrfFuse, buildSnippet, groupByDocument } = require('../src/core/hybrid.js');
const { IndexQueue } = require('../src/core/queue.js');
const { EmbeddingClient } = require('../src/embedder.js');

test('tokenizer handles Chinese, English, identifiers, camelCase and 2-grams', () => {
	const tokens = tokenizer.tokenize('基于 Zotero.SDT 的本地倒排索引与 text-embedding-v4 混合检索 getStructuredDocumentText');
	assert.ok(tokens.includes('zotero.sdt') || tokens.includes('zotero'));
	assert.ok(tokens.includes('sdt'));
	assert.ok(tokens.includes('structured'));
	assert.ok(tokens.includes('document'));
	assert.ok(tokens.includes('text-embedding-v4'));
	assert.ok(tokens.includes('倒排'));
	assert.ok(tokens.includes('索引'));
	assert.ok(tokens.includes('混合'));
	assert.ok(tokens.includes('检索'));

	// Short single-character CJK query fallback
	const shortToks = tokenizer.tokenize('表');
	assert.deepEqual(shortToks, ['表']);
});

test('chunkSDT extracts headings, paragraphs, Markdown tables with repeated headers, lists, code, and coordinates', () => {
	const makeRow = (cells, isHeader = false) => ({
		type: 'tablerow',
		content: cells.map(text => ({
			type: 'tablecell',
			header: isHeader,
			content: [{ type: 'paragraph', content: [{ text }], anchor: {} }],
			anchor: {},
		})),
		anchor: {},
	});

	const largeTableRows = [makeRow(['引擎', '维度', '延迟(ms)', '备注'], true)];
	for (let i = 0; i < 30; i++) {
		largeTableRows.push(makeRow([`Model-${i}`, '1024', `${10 + i}`, `详细性能对比与中文说明文本第${i}行数据记录`]));
	}

	const mockSDT = {
		schemaVersion: '1.1.0',
		metadata: { processor: { type: 'pdf', version: 1 } },
		catalog: {
			outline: [
				{
					title: '1. 系统架构',
					ref: [0],
					children: [
						{ title: '1.1 性能对比表', ref: [3] },
					],
				},
			],
			pages: [
				{ label: '1', contentRange: [[0], [3]] },
				{ label: '2', contentRange: [[3], [7]] },
			],
		},
		content: [
			{ type: 'heading', content: [{ text: '1. 系统架构' }], anchor: { pageRects: [[0, 10, 20, 300, 40]] } },
			{ type: 'paragraph', content: [{ text: '本文提出一种本地内存倒排索引与千问1024维向量混合检索方案。' }], anchor: { pageRects: [[0, 10, 50, 500, 90]] } },
			{ type: 'paragraph', flowClass: 'excluded', content: [{ text: '页眉页脚应当被忽略' }], anchor: { pageRects: [[0, 10, 780, 500, 795]] } },
			{ type: 'heading', content: [{ text: '1.1 性能对比表' }], anchor: { pageRects: [[1, 10, 20, 300, 40]] } },
			{ type: 'table', content: largeTableRows, anchor: { pageRects: [[1, 10, 50, 500, 400]] } },
			{
				type: 'list',
				ordered: true,
				content: [
					{ type: 'listitem', content: [{ text: '支持 PDF 段落与表格提取' }], anchor: {} },
					{ type: 'listitem', content: [{ text: '支持千问 text-embedding-v4 向量化' }], anchor: {} },
				],
				anchor: { pageRects: [[1, 10, 420, 500, 480]] },
			},
			{
				type: 'preformatted',
				content: [{ text: 'POST http://127.0.0.1:23121/search\n{"query": "混合检索", "mode": "hybrid", "topK": 10}\n// 返回精确页码与段落坐标用于 MCP 精确定位' }],
				anchor: { pageRects: [[1, 10, 500, 500, 580]] },
			},
		],
	};

	const res = chunker.chunkSDT(mockSDT, { title: '本地知识库设计白皮书' }, { maxTableChars: 600 });
	assert.equal(res.pageCount, 2);
	assert.equal(res.outline.length, 2);
	assert.ok(!res.chunks.some(c => c.text.includes('页眉页脚应当被忽略')), 'excluded flowClass must be dropped');

	const tableChunks = res.chunks.filter(c => c.type === 'table');
	assert.ok(tableChunks.length >= 2, `large table should split into multiple chunks, got ${tableChunks.length}`);
	for (const tc of tableChunks) {
		assert.ok(tc.text.startsWith('| 引擎 | 维度 | 延迟(ms) | 备注 |'), 'every split table chunk must repeat header row');
		assert.deepEqual(tc.sectionPath, ['1. 系统架构', '1.1 性能对比表']);
		assert.equal(tc.page, 2);
		assert.equal(tc.tableHeaders, '引擎 维度 延迟(ms) 备注');
		assert.ok(tc.embedText.includes('标题：本地知识库设计白皮书'));
		assert.ok(tc.embedText.includes('章节：1. 系统架构 > 1.1 性能对比表'));
	}

	const codeChunk = res.chunks.find(c => c.type === 'code');
	assert.ok(codeChunk, 'code block should be preserved as type=code');
	assert.equal(codeChunk.page, 2);
	assert.ok(codeChunk.rects.length > 0);
});

test('chunkPlainText splits form-feed pages cleanly', () => {
	const res = chunker.chunkPlainText('第一页段落内容，介绍分布式一致性算法 Raft。\f第二页段落内容，介绍 LSM-Tree 写放大与压实策略。', { title: '系统讲义' });
	assert.equal(res.pageCount, 2);
	assert.equal(res.chunks.length, 2);
	assert.equal(res.chunks[0].page, 1);
	assert.equal(res.chunks[1].page, 2);
});

test('BM25Index supports field weighting, filtering, deletion, and snapshot round-trip', () => {
	const bm25 = new BM25Index();
	bm25.upsertDocument('ATT1', { title: 'LSM-Tree 存储引擎解析' }, [
		{ chunkIndex: 0, type: 'paragraph', sectionPath: ['架构'], text: '写路径先落 WAL 再写入内存 MemTable，达到阈值后刷盘为 SSTable。' },
		{ chunkIndex: 1, type: 'table', sectionPath: ['性能对比'], tableHeaders: '引擎 写放大 读放大', text: '| LSM | 低 | 中 |' },
	]);
	bm25.upsertDocument('ATT2', { title: 'Transformer 注意力机制综述' }, [
		{ chunkIndex: 0, type: 'paragraph', sectionPath: ['FlashAttention'], text: '通过 IO 感知分块计算减少 HBM 显存读写开销，提升长上下文推理吞吐。' },
	]);

	const hits = bm25.search('MemTable SSTable 写路径', { topK: 5 });
	assert.equal(hits.length, 1);
	assert.equal(hits[0].attKey, 'ATT1');
	assert.equal(hits[0].chunkIndex, 0);

	// Filter by blockType=table
	const tableHits = bm25.search('写放大', { blockTypes: new Set(['table']) });
	assert.equal(tableHits.length, 1);
	assert.equal(tableHits[0].chunkIndex, 1);

	// Filter by allowedAttKeys
	const filtered = bm25.search('FlashAttention', { allowedAttKeys: new Set(['ATT1']) });
	assert.equal(filtered.length, 0);

	// Snapshot round-trip
	const snap = bm25.serialize();
	const bm25Reloaded = new BM25Index();
	assert.equal(bm25Reloaded.deserialize(snap), true);
	const hitsAfter = bm25Reloaded.search('FlashAttention HBM');
	assert.equal(hitsAfter.length, 1);
	assert.equal(hitsAfter[0].attKey, 'ATT2');

	// Document deletion cleans postings completely
	bm25Reloaded.removeDocument('ATT2');
	assert.equal(bm25Reloaded.search('FlashAttention').length, 0);
	assert.equal(bm25Reloaded.size, 2);
});

test('VectorIndex & binary .vec.f32 round-trip at 1024 dimensions', () => {
	const dim = 1024;
	const makeBasis = (hotIdx, weight = 1) => {
		const v = new Array(dim).fill(0);
		v[hotIdx] = weight;
		v[(hotIdx + 1) % dim] = weight * 0.25;
		return v;
	};

	const v0 = makeBasis(10, 3.0);
	const v1 = makeBasis(500, 2.0);
	const bytes = encodeVectors([v0, v1], dim);
	assert.equal(bytes.byteLength, 2 * dim * 4);

	const decoded = decodeVectors(bytes, dim);
	assert.equal(decoded.count, 2);
	assert.equal(decoded.dim, dim);

	// Verify unit L2 norm
	let normSq = 0;
	for (let i = 0; i < dim; i++) {
		normSq += decoded.data[i] * decoded.data[i];
	}
	assert.ok(Math.abs(normSq - 1.0) < 1e-5, `expected unit norm, got ${normSq}`);

	const vIndex = new VectorIndex();
	vIndex.upsertDocument('ATT1', dim, decoded.data, ['paragraph', 'table']);
	assert.equal(vIndex.vectorCount, 2);
	assert.equal(vIndex.getMemoryBytes(), 2 * dim * 4);

	const q = l2Normalize(makeBasis(500, 1.0));
	const res = vIndex.search(q, { topK: 2 });
	assert.equal(res[0].chunkKey, 'ATT1#1');
	assert.ok(res[0].score > 0.99);

	// BlockType filter
	const onlyPara = vIndex.search(q, { topK: 2, blockTypes: new Set(['paragraph']) });
	assert.equal(onlyPara.length, 1);
	assert.equal(onlyPara[0].chunkKey, 'ATT1#0');

	// Corrupt buffer throws
	assert.throws(() => decodeVectors(new Uint8Array(10), dim), /Corrupt vector buffer/);

	// QueryVectorLRU eviction & persistence
	const lru = new QueryVectorLRU(2);
	lru.set('text-embedding-v4', dim, 'q1', v0);
	lru.set('text-embedding-v4', dim, 'q2', v1);
	assert.ok(lru.get('text-embedding-v4', dim, 'q1')); // q1 becomes MRU
	lru.set('text-embedding-v4', dim, 'q3', v0); // evicts q2
	assert.equal(lru.get('text-embedding-v4', dim, 'q2'), null);
	assert.ok(lru.get('text-embedding-v4', dim, 'q1'));

	const lru2 = new QueryVectorLRU(2);
	lru2.deserialize(lru.serialize());
	assert.equal(lru2.get('text-embedding-v4', dim, 'q1').length, dim);
});

test('Hybrid RRF fusion boosts dual-matched chunks and builds centered snippets', () => {
	const lex = [
		{ chunkKey: 'A#0', attKey: 'A', chunkIndex: 0, score: 12.1, matchedTerms: ['倒排'] },
		{ chunkKey: 'B#1', attKey: 'B', chunkIndex: 1, score: 9.5, matchedTerms: ['混合', '检索'] },
	];
	const vec = [
		{ chunkKey: 'B#1', attKey: 'B', chunkIndex: 1, score: 0.91 },
		{ chunkKey: 'C#2', attKey: 'C', chunkIndex: 2, score: 0.88 },
	];

	const fused = rrfFuse(lex, vec, { k: 60, lexicalWeight: 0.45, vectorWeight: 0.55, topK: 5 });
	assert.equal(fused[0].chunkKey, 'B#1', 'dual-channel hit must rank first');
	assert.equal(fused[0].matchType, 'hybrid');
	assert.equal(fused[0].lexicalRank, 2);
	assert.equal(fused[0].vectorRank, 1);
	assert.equal(fused.find(h => h.chunkKey === 'C#2').matchType, 'vector');

	const longText = `${'前置无关背景描述文本。'.repeat(15)}这里详细介绍混合检索的核心权重公式与 RRF 融合算法。${'后置补充说明文字。'.repeat(15)}`;
	const snippet = buildSnippet(longText, ['RRF', '混合检索'], 80);
	assert.ok(snippet.includes('混合检索'));
	assert.ok(snippet.length <= 90);

	const grouped = groupByDocument([
		{ itemKey: 'I1', attKey: 'A', title: 'Doc 1', score: 0.9 },
		{ itemKey: 'I1', attKey: 'A', title: 'Doc 1', score: 0.7 },
		{ itemKey: 'I1', attKey: 'A', title: 'Doc 1', score: 0.5 },
	], 2);
	assert.equal(grouped.length, 1);
	assert.equal(grouped[0].hits.length, 2);
});

test('IndexQueue handles priority, dedup, concurrency, pause/resume, retries and dirty requeue', async () => {
	const order = [];
	let attemptsB = 0;
	let activePeak = 0;
	let activeNow = 0;
	const progressLog = [];

	const queue = new IndexQueue({
		concurrency: 2,
		maxRetries: 2,
		baseRetryDelayMs: 25,
		worker: async (job, report) => {
			activeNow++;
			activePeak = Math.max(activePeak, activeNow);
			report({ stage: 'parsing' });
			await new Promise(r => setTimeout(r, 15));
			if (job.attKey === 'B' && attemptsB === 0) {
				attemptsB++;
				activeNow--;
				throw new Error('transient 429');
			}
			report({ stage: 'embedding', embeddedChunks: 5, totalChunks: 5 });
			order.push(job.attKey);
			activeNow--;
		},
		onStateChange: (snap) => {
			if (snap.activeJobs.length > 0) {
				progressLog.push(snap.activeJobs[0].stage);
			}
		},
	});

	queue.pause();
	queue.enqueue({ attKey: 'A', priority: 1 });
	queue.enqueue({ attKey: 'B', priority: 5 });
	queue.enqueue({ attKey: 'A', priority: 10 }); // Dedup + upgrade priority
	assert.equal(queue.getSnapshot().pendingCount, 2);
	assert.equal(queue.getSnapshot().pendingPreview[0].attKey, 'A');

	queue.resume();
	await queue.whenIdle();

	assert.ok(activePeak <= 2);
	assert.ok(order.includes('A'));
	assert.ok(order.includes('B'));
	assert.equal(queue.getSnapshot().completedCount, 2);
	assert.equal(queue.getSnapshot().failedCount, 0);
	assert.ok(progressLog.includes('embedding'));
});

test('EmbeddingClient batches <=10 inputs, retries 429, sorts indices, and fails fast on 401', async () => {
	const calls = [];
	let firstCall = true;
	const dim = 1024;

	const mockFetch = async (url, init) => {
		const body = JSON.parse(init.body);
		calls.push({ url, body, auth: init.headers.Authorization });

		if (firstCall) {
			firstCall = false;
			return {
				ok: false,
				status: 429,
				headers: { get: () => '0' },
				text: async () => JSON.stringify({ error: { message: 'rate limited' } }),
			};
		}

		// Return embeddings in reverse index order to verify sorting
		const data = body.input.map((_, i) => {
			const vec = new Array(body.dimensions).fill(0);
			vec[i] = 1.0;
			return { index: i, embedding: vec };
		}).reverse();

		return {
			ok: true,
			status: 200,
			headers: { get: () => null },
			text: async () => JSON.stringify({ data, usage: { total_tokens: body.input.length * 12 } }),
		};
	};

	const client = new EmbeddingClient({
		endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
		apiKey: 'sk-test-key',
		model: 'text-embedding-v4',
		dimensions: dim,
		batchSize: 10,
	}, { fetchImpl: mockFetch });

	const texts = Array.from({ length: 12 }, (_, i) => `chunk ${i}`);
	const progressSteps = [];
	const res = await client.embedTexts(texts, { onProgress: p => progressSteps.push(p.embeddedChunks) });

	assert.equal(res.vectors.length, 12);
	assert.equal(res.dimensions, dim);
	assert.equal(res.vectors[0][0], 1.0);
	assert.equal(res.vectors[9][9], 1.0);
	assert.deepEqual(progressSteps, [10, 12]);
	// 1 failed 429 + 1 retry batch of 10 + 1 batch of 2 = 3 HTTP calls
	assert.equal(calls.length, 3);
	assert.equal(calls[1].body.dimensions, 1024);
	assert.equal(calls[1].body.model, 'text-embedding-v4');

	// Verify 401 fails fast with nonRetryable=true
	const badClient = new EmbeddingClient({
		apiKey: 'sk-bad',
		model: 'text-embedding-v4',
		dimensions: dim,
	}, {
		fetchImpl: async () => ({
			ok: false,
			status: 401,
			headers: { get: () => null },
			text: async () => JSON.stringify({ error: { message: 'Invalid API-key' } }),
		}),
	});

	await assert.rejects(
		() => badClient.embedQuery('hello'),
		err => err.status === 401 && err.nonRetryable === true && err.circuitBreak === true
	);
});

test('SHA-256 hash matches standard test vectors and produces deterministic chunk fingerprints', () => {
	assert.equal(
		hashMod.sha256Hex('abc'),
		'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
	);
	assert.equal(hashMod.shortHash('测试文本').length, 32);
	assert.equal(hashMod.shortHash('测试文本'), hashMod.shortHash('测试文本'));
	assert.notEqual(hashMod.shortHash('测试文本A'), hashMod.shortHash('测试文本B'));
});

test('IndexRegistry prevents duplicate re-parsing & paid re-vectorization and supports cross-doc reuse', () => {
	const reg = new IndexRegistry();
	// 1. New document needs parse & embed
	const d1 = reg.evaluate('ATT1', { sourceHash: 'md5_aaa', model: 'text-embedding-v4', dimensions: 1024 });
	assert.equal(d1.needsParse, true);
	assert.equal(d1.needsEmbed, true);
	assert.equal(d1.reason, 'new-document');

	// Record synced document
	reg.upsert('ATT1', {
		itemKey: 'ITEM1',
		title: 'Paper A',
		sourceHash: 'md5_aaa',
		contentHash: 'content_111',
		chunkCount: 15,
		parser: 'zotero-sdt',
		parsedAt: '2026-12-15T00:00:00.000Z',
		embedded: true,
		embedModel: 'text-embedding-v4',
		embedDim: 1024,
		embedSourceHash: 'md5_aaa',
		embedContentHash: 'content_111',
		status: 'synced',
	});

	// 2. Unchanged sourceHash -> skip BOTH parse & embed (0 API cost!)
	const d2 = reg.evaluate('ATT1', { sourceHash: 'md5_aaa', model: 'text-embedding-v4', dimensions: 1024, vectorFileExists: true });
	assert.equal(d2.needsParse, false);
	assert.equal(d2.needsEmbed, false);
	assert.equal(d2.reason, 'up-to-date');

	// 3. Source file edited (MD5 changed) -> triggers parse & embed
	const d3 = reg.evaluate('ATT1', { sourceHash: 'md5_bbb', model: 'text-embedding-v4', dimensions: 1024, vectorFileExists: true });
	assert.equal(d3.needsParse, true);
	assert.equal(d3.needsEmbed, true);
	assert.equal(d3.reason, 'source-changed');

	// 4. Dimension changed (1024 -> 512) -> skip parse, only re-embed
	const d4 = reg.evaluate('ATT1', { sourceHash: 'md5_aaa', model: 'text-embedding-v4', dimensions: 512, vectorFileExists: true });
	assert.equal(d4.needsParse, false);
	assert.equal(d4.needsEmbed, true);
	assert.equal(d4.reason, 'model-or-dim-changed');

	// 5. Cross-document duplicate PDF (new attKey ATT2 with identical contentHash) -> reusable with 0 API calls!
	const reusable = reg.findReusableVectorSource('ATT2', {
		sourceHash: 'md5_aaa',
		contentHash: 'content_111',
		model: 'text-embedding-v4',
		dimensions: 1024,
	});
	assert.ok(reusable);
	assert.equal(reusable.attKey, 'ATT1');
	assert.equal(reusable.matchBy, 'contentHash');

	// 6. Round-trip persistence preserves records and metrics
	reg.recordApiUsage({ calls: 3, tokens: 1200 });
	reg.recordSkippedDuplicate(4);
	reg.recordReusedChunks(12);
	const reg2 = new IndexRegistry(reg.serialize());
	assert.equal(reg2.get('ATT1').embedContentHash, 'content_111');
	assert.equal(reg2.metrics.totalApiCalls, 3);
	assert.equal(reg2.metrics.skippedDuplicateDocs, 4);
	assert.equal(reg2.metrics.reusedVectorChunks, 12);
});

test('IndexQueue trips circuit breaker and auto-pauses on fatal billing/auth error', async () => {
	const ran = [];
	const q = new IndexQueue({
		concurrency: 1,
		maxRetries: 2,
		worker: async (job) => {
			ran.push(job.attKey);
			if (job.attKey === 'DOC1') {
				const err = new Error('Embedding API error (401): Invalid API-key');
				err.nonRetryable = true;
				err.circuitBreak = true;
				throw err;
			}
		},
	});

	q.enqueue({ attKey: 'DOC1', priority: 10 });
	q.enqueue({ attKey: 'DOC2', priority: 1 });
	await new Promise(r => setTimeout(r, 80));

	const snap = q.getSnapshot();
	assert.equal(snap.paused, true, 'queue must auto-pause on circuitBreak error');
	assert.ok(snap.circuitBrokenReason.includes('Invalid API-key'));
	assert.deepEqual(ran, ['DOC1'], 'DOC2 must not burn API calls after circuit breaker trips');
	assert.equal(snap.pendingCount, 1);

	// Resuming clears circuit breaker and drains remaining queue
	q.resume();
	await q.whenIdle();
	assert.deepEqual(ran, ['DOC1', 'DOC2']);
	assert.equal(q.getSnapshot().circuitBrokenReason, null);
});
