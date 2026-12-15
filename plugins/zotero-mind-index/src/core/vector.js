/* global module */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexCore = root.ZoteroMindIndexCore || {});

	function l2Normalize(vec) {
		const len = vec.length;
		const out = new Float32Array(len);
		let sumSq = 0;
		for (let i = 0; i < len; i++) {
			const v = Number(vec[i]) || 0;
			out[i] = v;
			sumSq += v * v;
		}
		if (sumSq > 0) {
			const inv = 1 / Math.sqrt(sumSq);
			for (let i = 0; i < len; i++) {
				out[i] *= inv;
			}
		}
		return out;
	}

	function encodeVectors(vectors, dim) {
		const count = vectors.length;
		const flat = new Float32Array(count * dim);
		for (let i = 0; i < count; i++) {
			const v = vectors[i];
			if (!v || v.length !== dim) {
				throw new Error(`Vector dimension mismatch at index ${i}: expected ${dim}, got ${v ? v.length : 0}`);
			}
			const norm = l2Normalize(v);
			flat.set(norm, i * dim);
		}
		return new Uint8Array(flat.buffer, flat.byteOffset, flat.byteLength);
	}

	function decodeVectors(bytes, dim) {
		if (!bytes || !dim || dim <= 0) {
			return { count: 0, dim: dim || 0, data: new Float32Array(0) };
		}
		const u8 = bytes instanceof Uint8Array
			? bytes
			: new Uint8Array(bytes);
		const strideBytes = dim * 4;
		if (u8.byteLength === 0 || u8.byteLength % strideBytes !== 0) {
			throw new Error(`Corrupt vector buffer: byteLength=${u8.byteLength} is not a multiple of ${strideBytes}`);
		}
		const count = u8.byteLength / strideBytes;
		// Ensure 4-byte aligned copy for Float32Array view
		const aligned = new Uint8Array(u8.byteLength);
		aligned.set(u8);
		return {
			count,
			dim,
			data: new Float32Array(aligned.buffer),
		};
	}

	class VectorIndex {
		constructor() {
			// attKey -> { dim, count, chunkTypes: string[], data: Float32Array }
			this.slabs = new Map();
		}

		get documentCount() {
			return this.slabs.size;
		}

		get vectorCount() {
			let total = 0;
			for (const slab of this.slabs.values()) {
				total += slab.count;
			}
			return total;
		}

		getMemoryBytes() {
			let total = 0;
			for (const slab of this.slabs.values()) {
				total += slab.data.byteLength;
			}
			return total;
		}

		clear() {
			this.slabs.clear();
		}

		removeDocument(attKey) {
			return this.slabs.delete(attKey);
		}

		upsertDocument(attKey, dim, data, chunkTypes = null) {
			if (!data || data.length === 0 || !dim) {
				this.slabs.delete(attKey);
				return 0;
			}
			const f32 = data instanceof Float32Array ? data : new Float32Array(data);
			if (f32.length % dim !== 0) {
				throw new Error(`Float32 length ${f32.length} is not divisible by dim ${dim}`);
			}
			const count = f32.length / dim;
			this.slabs.set(attKey, {
				dim,
				count,
				chunkTypes: Array.isArray(chunkTypes) ? chunkTypes : null,
				data: f32,
			});
			return count;
		}

		search(queryVector, options = {}) {
			if (!queryVector || queryVector.length === 0 || this.slabs.size === 0) {
				return [];
			}
			const {
				topK = 20,
				allowedAttKeys = null,
				blockTypes = null,
				minScore = -1,
			} = options;

			const q = l2Normalize(queryVector);
			const qDim = q.length;
			const hits = [];

			for (const [attKey, slab] of this.slabs.entries()) {
				if (slab.dim !== qDim) continue;
				if (allowedAttKeys && !allowedAttKeys.has(attKey)) continue;

				const { data, count, chunkTypes } = slab;
				for (let c = 0; c < count; c++) {
					if (blockTypes && chunkTypes && !blockTypes.has(chunkTypes[c] || 'paragraph')) {
						continue;
					}
					const base = c * qDim;
					let dot = 0;
					for (let d = 0; d < qDim; d++) {
						dot += data[base + d] * q[d];
					}
					if (dot >= minScore) {
						hits.push({
							chunkKey: `${attKey}#${c}`,
							attKey,
							chunkIndex: c,
							score: dot,
						});
					}
				}
			}

			hits.sort((a, b) => b.score - a.score);
			return hits.slice(0, topK);
		}
	}

	class QueryVectorLRU {
		constructor(maxEntries = 500) {
			this.maxEntries = maxEntries;
			this.map = new Map(); // cacheKey -> number[]
			this.dirty = false;
		}

		makeKey(model, dim, query) {
			return `${model}|${dim}|${String(query || '').trim().toLowerCase()}`;
		}

		get(model, dim, query) {
			const key = this.makeKey(model, dim, query);
			const val = this.map.get(key);
			if (!val) return null;
			// Move to most-recent position
			this.map.delete(key);
			this.map.set(key, val);
			return val instanceof Float32Array ? val : new Float32Array(val);
		}

		set(model, dim, query, vector) {
			const key = this.makeKey(model, dim, query);
			const norm = l2Normalize(vector);
			if (this.map.has(key)) {
				this.map.delete(key);
			}
			this.map.set(key, Array.from(norm));
			while (this.map.size > this.maxEntries) {
				const oldestKey = this.map.keys().next().value;
				this.map.delete(oldestKey);
			}
			this.dirty = true;
		}

		clear() {
			this.map.clear();
			this.dirty = true;
		}

		serialize() {
			return {
				version: 1,
				entries: Array.from(this.map.entries()),
			};
		}

		deserialize(data) {
			this.map.clear();
			if (!data || data.version !== 1 || !Array.isArray(data.entries)) {
				return false;
			}
			for (const [key, arr] of data.entries) {
				if (typeof key === 'string' && Array.isArray(arr)) {
					this.map.set(key, arr);
				}
			}
			while (this.map.size > this.maxEntries) {
				const oldestKey = this.map.keys().next().value;
				this.map.delete(oldestKey);
			}
			this.dirty = false;
			return true;
		}
	}

	const api = {
		l2Normalize,
		encodeVectors,
		decodeVectors,
		VectorIndex,
		QueryVectorLRU,
	};

	ns.vector = api;
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(globalThis);
