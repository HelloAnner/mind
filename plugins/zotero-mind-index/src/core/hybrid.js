/* global module */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexCore = root.ZoteroMindIndexCore || {});

	function rrfFuse(lexicalResults, vectorResults, options = {}) {
		const {
			k = 60,
			lexicalWeight = 0.45,
			vectorWeight = 0.55,
			topK = 10,
		} = options;

		const hasLex = Array.isArray(lexicalResults) && lexicalResults.length > 0;
		const hasVec = Array.isArray(vectorResults) && vectorResults.length > 0;

		if (!hasLex && !hasVec) return [];

		const combined = new Map();

		if (hasLex) {
			for (let i = 0; i < lexicalResults.length; i++) {
				const item = lexicalResults[i];
				const rank = i + 1;
				const rrf = lexicalWeight / (k + rank);
				combined.set(item.chunkKey, {
					chunkKey: item.chunkKey,
					attKey: item.attKey,
					chunkIndex: item.chunkIndex,
					score: rrf,
					lexicalScore: item.score,
					lexicalRank: rank,
					vectorScore: null,
					vectorRank: null,
					matchedTerms: item.matchedTerms || [],
					matchType: 'lexical',
				});
			}
		}

		if (hasVec) {
			for (let i = 0; i < vectorResults.length; i++) {
				const item = vectorResults[i];
				const rank = i + 1;
				const rrf = vectorWeight / (k + rank);
				const prev = combined.get(item.chunkKey);
				if (prev) {
					prev.score += rrf;
					prev.vectorScore = item.score;
					prev.vectorRank = rank;
					prev.matchType = 'hybrid';
				}
				else {
					combined.set(item.chunkKey, {
						chunkKey: item.chunkKey,
						attKey: item.attKey,
						chunkIndex: item.chunkIndex,
						score: rrf,
						lexicalScore: null,
						lexicalRank: null,
						vectorScore: item.score,
						vectorRank: rank,
						matchedTerms: [],
						matchType: 'vector',
					});
				}
			}
		}

		const list = Array.from(combined.values());
		list.sort((a, b) => {
			if (b.score !== a.score) return b.score - a.score;
			return (b.vectorScore ?? -1) - (a.vectorScore ?? -1);
		});
		return list.slice(0, topK);
	}

	function buildSnippet(text, matchedTerms = [], maxLen = 240) {
		if (!text) return '';
		const clean = String(text).replace(/\s+/g, ' ').trim();
		if (clean.length <= maxLen) return clean;

		let bestPos = -1;
		const lower = clean.toLowerCase();
		// Prefer longest matched term for snippet anchor
		const sortedTerms = (matchedTerms || [])
			.filter(Boolean)
			.slice()
			.sort((a, b) => b.length - a.length);

		for (const term of sortedTerms) {
			const idx = lower.indexOf(String(term).toLowerCase());
			if (idx !== -1) {
				bestPos = idx;
				break;
			}
		}

		if (bestPos === -1) {
			return `${clean.slice(0, maxLen).trim()}…`;
		}

		const half = Math.floor(maxLen / 2);
		let start = Math.max(0, bestPos - half);
		let end = Math.min(clean.length, start + maxLen);
		if (end - start < maxLen) {
			start = Math.max(0, end - maxLen);
		}
		const prefix = start > 0 ? '…' : '';
		const suffix = end < clean.length ? '…' : '';
		return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
	}

	function groupByDocument(hits, maxPerDoc = 3) {
		const groups = new Map();
		for (const hit of hits) {
			const docKey = hit.itemKey || hit.attKey;
			let group = groups.get(docKey);
			if (!group) {
				group = {
					itemKey: hit.itemKey || null,
					attKey: hit.attKey,
					title: hit.title || '',
					authors: hit.authors || [],
					year: hit.year || null,
					collections: hit.collections || [],
					tags: hit.tags || [],
					topScore: hit.score,
					hits: [],
				};
				groups.set(docKey, group);
			}
			if (group.hits.length < maxPerDoc) {
				group.hits.push(hit);
			}
		}
		return Array.from(groups.values());
	}

	const api = {
		rrfFuse,
		buildSnippet,
		groupByDocument,
	};

	ns.hybrid = api;
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(globalThis);
