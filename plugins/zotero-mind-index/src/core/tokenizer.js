/* global module */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexCore = root.ZoteroMindIndexCore || {});

	let zhSegmenter = null;
	try {
		if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
			zhSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
		}
	}
	catch (_) {
		zhSegmenter = null;
	}

	const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;
	const CJK_RUN_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+/g;
	const ASCII_TOKEN_RE = /[a-zA-Z0-9][a-zA-Z0-9_.\-/+#]*/g;

	const STOPWORDS = new Set([
		'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
		'have', 'has', 'had', 'not', 'but', 'you', 'your', 'its', 'our', 'their',
		'can', 'will', 'would', 'should', 'could', 'into', 'onto', 'upon', 'about',
		'than', 'then', 'when', 'where', 'which', 'while', 'what', 'who', 'whom',
		'been', 'being', 'also', 'more', 'most', 'some', 'such', 'only', 'very',
		'的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一',
		'一个', '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '没有',
		'看', '好', '自己', '这', '那', '之', '与', '及', '或', '等', '对', '把', '被',
	]);

	function splitIdentifier(raw) {
		const out = [];
		const lower = raw.toLowerCase();
		if (lower.length >= 2 && !STOPWORDS.has(lower)) {
			out.push(lower);
		}
		// Split by punctuation separators (_, ., -, /, +, #)
		const parts = raw.split(/[_\-./+#]+/).filter(Boolean);
		for (const part of parts) {
			// Split camelCase / PascalCase / alpha-digit transitions
			const sub = part
				.replace(/([a-z])([A-Z])/g, '$1 $2')
				.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
				.replace(/([a-zA-Z])(\d)/g, '$1 $2')
				.replace(/(\d)([a-zA-Z])/g, '$1 $2')
				.toLowerCase()
				.split(/\s+/)
				.filter(Boolean);
			for (const s of sub) {
				if (s.length >= 2 && !STOPWORDS.has(s) && s !== lower) {
					out.push(s);
				}
			}
		}
		return out;
	}

	function extractCjkTokens(text, includeBigrams) {
		const out = [];
		const runs = text.match(CJK_RUN_RE);
		if (!runs) return out;

		for (const run of runs) {
			if (run.length === 1) {
				if (!STOPWORDS.has(run)) {
					out.push(run);
				}
				continue;
			}
			const emitted = new Set();
			const pushUnique = (tok) => {
				if (tok && !STOPWORDS.has(tok) && !emitted.has(tok)) {
					out.push(tok);
					emitted.add(tok);
				}
			};
			if (zhSegmenter) {
				let singleRun = '';
				const flushSingleRun = () => {
					if (singleRun.length >= 2) {
						if (singleRun.length <= 4) pushUnique(singleRun);
						if (includeBigrams) {
							for (let i = 0; i < singleRun.length - 1; i++) {
								pushUnique(singleRun.slice(i, i + 2));
							}
						}
					}
					singleRun = '';
				};

				for (const seg of zhSegmenter.segment(run)) {
					if (!seg.isWordLike) {
						flushSingleRun();
						continue;
					}
					const w = seg.segment;
					if (w.length === 1) {
						if (STOPWORDS.has(w)) {
							flushSingleRun();
						}
						else {
							singleRun += w;
						}
						continue;
					}
					flushSingleRun();
					if (w.length >= 2 && !STOPWORDS.has(w)) {
						pushUnique(w);
						// Emit intra-word 2-grams for 3+ char words
						if (includeBigrams && w.length >= 3) {
							for (let i = 0; i < w.length - 1; i++) {
								pushUnique(w.slice(i, i + 2));
							}
						}
					}
				}
				flushSingleRun();

				// Fallback if everything was filtered
				if (emitted.size === 0 && includeBigrams) {
					for (let i = 0; i < run.length - 1; i++) {
						pushUnique(run.slice(i, i + 2));
					}
				}
			}
			else if (includeBigrams) {
				for (let i = 0; i < run.length - 1; i++) {
					pushUnique(run.slice(i, i + 2));
				}
			}
		}
		return out;
	}

	function tokenize(text, options = {}) {
		if (!text || typeof text !== 'string') {
			return [];
		}
		const { includeBigrams = true, dedupe = false } = options;
		const normalized = text.normalize('NFKC');
		const tokens = [];

		// 1. ASCII / English / Numbers / Code identifiers
		const asciiMatches = normalized.match(ASCII_TOKEN_RE);
		if (asciiMatches) {
			for (const raw of asciiMatches) {
				const subs = splitIdentifier(raw);
				for (const t of subs) {
					tokens.push(t);
				}
			}
		}

		// 2. CJK words + 2-grams
		if (CJK_RE.test(normalized)) {
			const cjkTokens = extractCjkTokens(normalized, includeBigrams);
			for (const t of cjkTokens) {
				tokens.push(t);
			}
		}

		// Short query fallback: keep single CJK/alphanumeric tokens if everything was filtered
		if (tokens.length === 0) {
			const trimmed = normalized.trim().toLowerCase();
			if (trimmed.length > 0) {
				const fallback = trimmed.match(/[\u4e00-\u9fff]|[a-z0-9]+/g);
				if (fallback) {
					for (const t of fallback) {
						tokens.push(t);
					}
				}
			}
		}

		if (dedupe) {
			return Array.from(new Set(tokens));
		}
		return tokens;
	}

	function countTermFreqs(text, options = {}) {
		const tokens = tokenize(text, options);
		const map = new Map();
		for (const t of tokens) {
			map.set(t, (map.get(t) || 0) + 1);
		}
		return { tokens, freqs: map };
	}

	const api = {
		tokenize,
		countTermFreqs,
		hasSegmenter: () => Boolean(zhSegmenter),
	};

	ns.tokenizer = api;
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(globalThis);
