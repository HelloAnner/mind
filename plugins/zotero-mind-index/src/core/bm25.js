/* global module */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexCore = root.ZoteroMindIndexCore || {});

	function getTokenizer() {
		if (ns.tokenizer) return ns.tokenizer;
		if (typeof require === 'function') {
			return require('./tokenizer.js');
		}
		throw new Error('tokenizer module not loaded');
	}

	const FIELD_WEIGHTS = {
		title: 2.2,
		section: 1.6,
		tableHeader: 1.4,
		text: 1.0,
	};

	class BM25Index {
		constructor(options = {}) {
			this.k1 = options.k1 ?? 1.5;
			this.b = options.b ?? 0.75;
			this.postings = new Map(); // term -> Map<chunkKey, weightedTf>
			this.chunkLengths = new Map(); // chunkKey -> effective length
			this.chunkAttMap = new Map(); // chunkKey -> attKey
			this.chunkTypeMap = new Map(); // chunkKey -> type
			this.attChunks = new Map(); // attKey -> Set<chunkKey>
			this.totalLength = 0;
			this.dirty = false;
		}

		get size() {
			return this.chunkLengths.size;
		}

		get vocabSize() {
			return this.postings.size;
		}

		clear() {
			this.postings.clear();
			this.chunkLengths.clear();
			this.chunkAttMap.clear();
			this.chunkTypeMap.clear();
			this.attChunks.clear();
			this.totalLength = 0;
			this.dirty = true;
		}

		removeDocument(attKey) {
			const existing = this.attChunks.get(attKey);
			if (!existing) return 0;
			let removed = 0;
			for (const chunkKey of existing) {
				const len = this.chunkLengths.get(chunkKey) || 0;
				this.totalLength = Math.max(0, this.totalLength - len);
				this.chunkLengths.delete(chunkKey);
				this.chunkAttMap.delete(chunkKey);
				this.chunkTypeMap.delete(chunkKey);
				removed++;
			}
			// Clean postings entries referencing removed chunkKeys
			for (const [term, docMap] of this.postings.entries()) {
				for (const chunkKey of existing) {
					docMap.delete(chunkKey);
				}
				if (docMap.size === 0) {
					this.postings.delete(term);
				}
			}
			this.attChunks.delete(attKey);
			this.dirty = true;
			return removed;
		}

		upsertDocument(attKey, docMeta, chunks) {
			this.removeDocument(attKey);
			if (!Array.isArray(chunks) || chunks.length === 0) return 0;

			const tokenizer = getTokenizer();
			const titleFreqs = docMeta?.title ? tokenizer.countTermFreqs(docMeta.title).freqs : null;
			const chunkSet = new Set();

			for (const chunk of chunks) {
				const chunkKey = `${attKey}#${chunk.chunkIndex}`;
				chunkSet.add(chunkKey);

				const weighted = new Map();
				const addWeighted = (freqs, weight) => {
					if (!freqs) return;
					for (const [term, count] of freqs.entries()) {
						// Cap repeated title boost so long titles don't drown body terms
						const capped = weight > 1 ? Math.min(count, 2) : count;
						weighted.set(term, (weighted.get(term) || 0) + capped * weight);
					}
				};

				const bodyRes = tokenizer.countTermFreqs(chunk.text || '');
				addWeighted(bodyRes.freqs, FIELD_WEIGHTS.text);

				if (titleFreqs) {
					addWeighted(titleFreqs, FIELD_WEIGHTS.title);
				}
				if (Array.isArray(chunk.sectionPath) && chunk.sectionPath.length > 0) {
					const secRes = tokenizer.countTermFreqs(chunk.sectionPath.join(' '));
					addWeighted(secRes.freqs, FIELD_WEIGHTS.section);
				}
				if (chunk.tableHeaders) {
					const thRes = tokenizer.countTermFreqs(chunk.tableHeaders);
					addWeighted(thRes.freqs, FIELD_WEIGHTS.tableHeader);
				}

				const effLen = Math.max(1, bodyRes.tokens.length);
				this.chunkLengths.set(chunkKey, effLen);
				this.chunkAttMap.set(chunkKey, attKey);
				this.chunkTypeMap.set(chunkKey, chunk.type || 'paragraph');
				this.totalLength += effLen;

				for (const [term, wtf] of weighted.entries()) {
					let docMap = this.postings.get(term);
					if (!docMap) {
						docMap = new Map();
						this.postings.set(term, docMap);
					}
					docMap.set(chunkKey, Math.round(wtf * 100) / 100);
				}
			}

			this.attChunks.set(attKey, chunkSet);
			this.dirty = true;
			return chunks.length;
		}

		search(query, options = {}) {
			const N = this.chunkLengths.size;
			if (N === 0 || !query || !String(query).trim()) {
				return [];
			}
			const {
				topK = 20,
				allowedAttKeys = null,
				blockTypes = null,
			} = options;

			const tokenizer = getTokenizer();
			const queryTerms = tokenizer.tokenize(String(query), { includeBigrams: true, dedupe: true });
			if (queryTerms.length === 0) return [];

			const avgdl = this.totalLength / N || 1;
			const scores = new Map();
			const matched = new Map();

			for (const term of queryTerms) {
				const docMap = this.postings.get(term);
				if (!docMap || docMap.size === 0) continue;

				const df = docMap.size;
				const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));

				for (const [chunkKey, tf] of docMap.entries()) {
					if (allowedAttKeys && !allowedAttKeys.has(this.chunkAttMap.get(chunkKey))) {
						continue;
					}
					if (blockTypes && !blockTypes.has(this.chunkTypeMap.get(chunkKey))) {
						continue;
					}
					const dl = this.chunkLengths.get(chunkKey) || avgdl;
					const denom = tf + this.k1 * (1 - this.b + this.b * (dl / avgdl));
					const termScore = idf * ((tf * (this.k1 + 1)) / denom);

					scores.set(chunkKey, (scores.get(chunkKey) || 0) + termScore);
					let mt = matched.get(chunkKey);
					if (!mt) {
						mt = [];
						matched.set(chunkKey, mt);
					}
					mt.push(term);
				}
			}

			const results = [];
			for (const [chunkKey, score] of scores.entries()) {
				const hashIdx = chunkKey.lastIndexOf('#');
				const attKey = chunkKey.slice(0, hashIdx);
				const chunkIndex = parseInt(chunkKey.slice(hashIdx + 1), 10);
				results.push({
					chunkKey,
					attKey,
					chunkIndex,
					score,
					matchedTerms: matched.get(chunkKey) || [],
				});
			}

			results.sort((a, b) => b.score - a.score);
			return results.slice(0, topK);
		}

		serialize() {
			// Compact v2 format: map chunkKey -> integer ID so postings store tiny ints instead of repeated strings
			const keyToId = new Map();
			const chunksArr = [];
			let nextId = 0;

			for (const [chunkKey, len] of this.chunkLengths.entries()) {
				const id = nextId++;
				keyToId.set(chunkKey, id);
				chunksArr.push([
					chunkKey,
					len,
					this.chunkAttMap.get(chunkKey),
					this.chunkTypeMap.get(chunkKey) || 'paragraph',
				]);
			}

			const postingsObj = {};
			for (const [term, docMap] of this.postings.entries()) {
				const arr = [];
				for (const [chunkKey, tf] of docMap.entries()) {
					const id = keyToId.get(chunkKey);
					if (id !== undefined) {
						arr.push(id, tf);
					}
				}
				if (arr.length > 0) {
					postingsObj[term] = arr;
				}
			}

			return {
				version: 2,
				k1: this.k1,
				b: this.b,
				totalLength: this.totalLength,
				chunks: chunksArr,
				postings: postingsObj,
			};
		}

		deserialize(data) {
			this.clear();
			if (!data || (data.version !== 1 && data.version !== 2)) return false;
			this.k1 = data.k1 ?? 1.5;
			this.b = data.b ?? 0.75;
			this.totalLength = data.totalLength || 0;

			if (data.version === 2 && Array.isArray(data.chunks)) {
				const idToKey = new Array(data.chunks.length);
				for (let i = 0; i < data.chunks.length; i++) {
					const [chunkKey, len, attKey, type] = data.chunks[i];
					idToKey[i] = chunkKey;
					this.chunkLengths.set(chunkKey, len);
					this.chunkAttMap.set(chunkKey, attKey);
					this.chunkTypeMap.set(chunkKey, type || 'paragraph');
					let set = this.attChunks.get(attKey);
					if (!set) {
						set = new Set();
						this.attChunks.set(attKey, set);
					}
					set.add(chunkKey);
				}
				if (data.postings) {
					for (const [term, flat] of Object.entries(data.postings)) {
						const docMap = new Map();
						for (let i = 0; i < flat.length; i += 2) {
							const ck = idToKey[flat[i]];
							if (ck !== undefined) {
								docMap.set(ck, flat[i + 1]);
							}
						}
						if (docMap.size > 0) {
							this.postings.set(term, docMap);
						}
					}
				}
				this.dirty = false;
				return true;
			}

			if (data.chunks) {
				for (const [chunkKey, tuple] of Object.entries(data.chunks)) {
					const [len, attKey, type] = tuple;
					this.chunkLengths.set(chunkKey, len);
					this.chunkAttMap.set(chunkKey, attKey);
					this.chunkTypeMap.set(chunkKey, type || 'paragraph');
					let set = this.attChunks.get(attKey);
					if (!set) {
						set = new Set();
						this.attChunks.set(attKey, set);
					}
					set.add(chunkKey);
				}
			}

			if (data.postings) {
				for (const [term, flat] of Object.entries(data.postings)) {
					const docMap = new Map();
					for (let i = 0; i < flat.length; i += 2) {
						docMap.set(flat[i], flat[i + 1]);
					}
					this.postings.set(term, docMap);
				}
			}

			this.dirty = false;
			return true;
		}
	}

	const api = { BM25Index, FIELD_WEIGHTS };
	ns.bm25 = api;
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(globalThis);
