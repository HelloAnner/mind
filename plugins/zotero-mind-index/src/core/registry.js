/* global module */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexCore = root.ZoteroMindIndexCore || {});

	/**
	 * Index Relationship Table (索引关系表)
	 *
	 * Tracks exact 1-to-1 and content-addressed relationships between:
	 *   Zotero Attachment (attKey, itemKey, sourceHash/MD5)
	 *     <-> Parsed Chunks (contentHash, chunkHashes[])
	 *     <-> Vector Artifact (embedModel, embedDim, embedContentHash, vectorFile)
	 *
	 * Prevents duplicate parsing and paid re-vectorization when:
	 *   1. Zotero fires modify events on metadata/tag/annotation changes (sourceHash unchanged)
	 *   2. Zotero restarts or rescans already-indexed documents
	 *   3. An identical PDF is moved/re-imported under a new attKey (contentHash/sourceHash match)
	 *   4. A PDF is partially edited (chunk-level hash reuse only embeds changed chunks)
	 *   5. An embedding job crashes/restarts mid-document (partial checkpoint resume)
	 */
	class IndexRegistry {
		constructor(initialData = null) {
			this.version = 2;
			this.records = new Map(); // attKey -> record
			this.metrics = {
				totalApiCalls: 0,
				totalTokensUsed: 0,
				skippedDuplicateDocs: 0,
				reusedVectorDocs: 0,
				reusedVectorChunks: 0,
			};
			if (initialData) {
				this.load(initialData);
			}
		}

		load(data) {
			this.records.clear();
			if (!data || typeof data !== 'object') return;
			const rawRecords = data.records || data.docs || {};
			for (const [attKey, rec] of Object.entries(rawRecords)) {
				if (!rec || typeof rec !== 'object') continue;
				this.records.set(attKey, {
					attKey,
					attID: rec.attID || null,
					itemKey: rec.itemKey || attKey,
					title: rec.title || attKey,
					sourceHash: rec.sourceHash || null,
					mtimeMs: rec.mtimeMs || 0,
					fileSize: rec.fileSize || 0,
					contentHash: rec.contentHash || null,
					chunkCount: rec.chunkCount || 0,
					parser: rec.parser || null,
					parsedAt: rec.parsedAt || null,
					// Vectorization state
					embedded: Boolean(rec.embedded),
					embedModel: rec.embedModel || null,
					embedDim: rec.embedDim || 0,
					embedSourceHash: rec.embedSourceHash || (rec.embedded ? rec.sourceHash : null),
					embedContentHash: rec.embedContentHash || (rec.embedded ? rec.contentHash : null),
					embeddedAt: rec.embeddedAt || null,
					vectorFile: rec.vectorFile || (rec.embedded ? `${attKey}.vec.f32` : null),
					status: rec.status || (rec.embedded ? 'synced' : (rec.chunkCount > 0 ? 'lexical_only' : 'empty')),
					lastError: rec.lastError || null,
					updatedAt: rec.updatedAt || rec.embeddedAt || rec.parsedAt || null,
				});
			}
			if (data.metrics && typeof data.metrics === 'object') {
				this.metrics = {
					totalApiCalls: Number(data.metrics.totalApiCalls) || 0,
					totalTokensUsed: Number(data.metrics.totalTokensUsed) || 0,
					skippedDuplicateDocs: Number(data.metrics.skippedDuplicateDocs) || 0,
					reusedVectorDocs: Number(data.metrics.reusedVectorDocs) || 0,
					reusedVectorChunks: Number(data.metrics.reusedVectorChunks) || 0,
				};
			}
		}

		serialize() {
			const recordsObj = {};
			for (const [k, v] of this.records.entries()) {
				recordsObj[k] = v;
			}
			return {
				version: this.version,
				updatedAt: new Date().toISOString(),
				metrics: { ...this.metrics },
				records: recordsObj,
			};
		}

		get(attKey) {
			return this.records.get(attKey) || null;
		}

		upsert(attKey, patch) {
			const prev = this.records.get(attKey) || { attKey };
			const next = {
				...prev,
				...patch,
				attKey,
				updatedAt: new Date().toISOString(),
			};
			this.records.set(attKey, next);
			return next;
		}

		delete(attKey) {
			return this.records.delete(attKey);
		}

		/**
		 * Decide whether an attachment actually needs parsing and/or paid vectorization.
		 */
		evaluate(attKey, { sourceHash, model, dimensions, vectorFileExists = true, forceParse = false, forceEmbed = false } = {}) {
			const rec = this.records.get(attKey);
			if (!rec) {
				return {
					needsParse: true,
					needsEmbed: true,
					reason: 'new-document',
				};
			}

			const sourceChanged = Boolean(sourceHash && rec.sourceHash && rec.sourceHash !== sourceHash);
			const needsParse = Boolean(forceParse || sourceChanged || !rec.parsedAt);

			const vectorMatchesModel = Boolean(
				rec.embedded
				&& rec.embedModel === model
				&& rec.embedDim === dimensions
				&& vectorFileExists
			);
			const vectorMatchesSource = Boolean(
				!sourceHash
				|| !rec.embedSourceHash
				|| rec.embedSourceHash === sourceHash
			);

			const isEmptyDoc = !needsParse && rec.chunkCount === 0 && rec.parser === 'empty';
			if (isEmptyDoc) {
				return {
					needsParse: false,
					needsEmbed: false,
					reason: 'empty-document',
				};
			}

			const needsEmbed = Boolean(
				forceEmbed
				|| needsParse
				|| !vectorMatchesModel
				|| !vectorMatchesSource
			);

			let reason = 'up-to-date';
			if (forceParse || forceEmbed) reason = 'forced';
			else if (sourceChanged) reason = 'source-changed';
			else if (!rec.embedded) reason = 'missing-vectors';
			else if (!vectorMatchesModel) reason = 'model-or-dim-changed';
			else if (!vectorFileExists) reason = 'vector-file-missing';

			return { needsParse, needsEmbed, reason };
		}

		/**
		 * Find another already-vectorized document with the exact same sourceHash or contentHash
		 * and matching model+dimensions so we can clone its .vec.f32 with 0 API calls!
		 */
		findReusableVectorSource(excludeAttKey, { sourceHash, contentHash, model, dimensions }) {
			if (!model || !dimensions) return null;
			for (const [otherKey, rec] of this.records.entries()) {
				if (otherKey === excludeAttKey) continue;
				if (!rec.embedded || rec.embedModel !== model || rec.embedDim !== dimensions) continue;
				if (rec.chunkCount <= 0) continue;
				if (contentHash && rec.embedContentHash && rec.embedContentHash === contentHash) {
					return { attKey: otherKey, matchBy: 'contentHash', chunkCount: rec.chunkCount };
				}
				if (sourceHash && rec.embedSourceHash && rec.embedSourceHash === sourceHash) {
					return { attKey: otherKey, matchBy: 'sourceHash', chunkCount: rec.chunkCount };
				}
			}
			return null;
		}

		recordApiUsage({ calls = 0, tokens = 0 } = {}) {
			this.metrics.totalApiCalls += calls;
			this.metrics.totalTokensUsed += tokens;
		}

		recordSkippedDuplicate(count = 1) {
			this.metrics.skippedDuplicateDocs += count;
		}

		recordReusedVectorDoc(chunkCount = 0) {
			this.metrics.reusedVectorDocs += 1;
			this.metrics.reusedVectorChunks += chunkCount;
		}

		recordReusedChunks(count = 0) {
			this.metrics.reusedVectorChunks += count;
		}

		list(options = {}) {
			const { status = null, limit = 500, offset = 0 } = options;
			let arr = Array.from(this.records.values());
			if (status) {
				arr = arr.filter(r => r.status === status);
			}
			arr.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
			const total = arr.length;
			return {
				total,
				offset,
				limit,
				metrics: { ...this.metrics },
				records: arr.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, Math.min(1000, limit))),
			};
		}
	}

	const api = { IndexRegistry };
	ns.registry = api;
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(globalThis);
