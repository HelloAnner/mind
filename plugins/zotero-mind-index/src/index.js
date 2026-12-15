/* global Zotero, setTimeout, clearTimeout, crypto */
'use strict';

(function (root) {
	function encodeRleTypes(chunks) {
		const rle = [];
		for (const c of chunks || []) {
			const t = c.type || 'paragraph';
			if (rle.length > 0 && rle[rle.length - 1][0] === t) {
				rle[rle.length - 1][1]++;
			}
			else {
				rle.push([t, 1]);
			}
		}
		return rle;
	}

	function decodeRleTypes(rle) {
		if (!Array.isArray(rle)) return null;
		const out = [];
		for (const pair of rle) {
			if (!Array.isArray(pair) || pair.length < 2) continue;
			const [t, count] = pair;
			for (let i = 0; i < count; i++) out.push(t);
		}
		return out;
	}

	function getSourceKindFromKey(docKey) {
		if (String(docKey).startsWith('ann:')) return 'annotations';
		if (String(docKey).startsWith('note:')) return 'note';
		return 'attachment';
	}

	class MindIndexController {
		constructor() {
			this.id = null;
			this.version = '1.0.0';
			this.rootURI = null;
			this.initialized = false;
			this.readyPromise = null;

			this.storage = null;
			this.config = null;
			this.manifest = null;
			this.registry = null;
			this.bm25 = null;
			this.vectorIndex = null;
			this.queryLru = null;
			this.embedder = null;
			this.queue = null;
			this.server = null;

			this._notifierID = null;
			this._prefPaneID = null;
			this._debounceTimers = new Map();
			this._persistTimer = null;
			this._lastInvertedFlushAt = 0;
			this._listeners = new Set();
			this._chunkCache = new Map(); // Bounded LRU (max 40 docs)
			this._libraryCounts = { attachments: 0, notes: 0 };
			this._lastScanAt = null;
		}

		async startup({ id, version, rootURI }) {
			this.id = id;
			this.version = version || '1.0.0';
			this.rootURI = rootURI;

			const core = root.ZoteroMindIndexCore;
			const mods = root.ZoteroMindIndexModules;

			this.storage = new mods.storage.IndexStorage();
			await this.storage.init();

			this.config = await this.storage.loadConfig();
			this.manifest = await this.storage.loadManifest();

			const savedRegistry = await this.storage.loadRegistry();
			this.registry = new core.registry.IndexRegistry(savedRegistry || { docs: this.manifest.docs });
			if (!savedRegistry && Object.keys(this.manifest.docs).length > 0) {
				await this.storage.saveRegistry(this.registry.serialize());
			}

			this.bm25 = new core.bm25.BM25Index();
			this.vectorIndex = new core.vector.VectorIndex();
			this.queryLru = new core.vector.QueryVectorLRU(500);
			this.embedder = new mods.embedder.EmbeddingClient(this.config.embedding);
			this.server = new mods.server.MindIndexHttpServer(this);

			this.queue = new core.queue.IndexQueue({
				concurrency: this.config.concurrency || 2,
				maxRetries: 3,
				baseRetryDelayMs: 2000,
				worker: (job, reportProgress) => this._processJob(job, reportProgress),
				onStateChange: (snap) => {
					if (snap.activeCount === 0 && snap.pendingCount === 0 && this.bm25?.dirty) {
						this._schedulePersist();
					}
					this._notifyListeners();
				},
			});

			try {
				this._prefPaneID = await Zotero.PreferencePanes.register({
					pluginID: this.id,
					src: `${this.rootURI}content/preferences.xhtml`,
					label: 'Mind Index',
					image: `${this.rootURI}icon.svg`,
					stylesheets: [`${this.rootURI}content/preferences.css`],
					scripts: [`${this.rootURI}content/preferences.js`],
				});
			}
			catch (e) {
				Zotero.logError(e);
			}

			if (this.config.httpEnabled) {
				await this.server.start(this.config.httpPort);
			}

			// Event-driven Notifier: only indexes/embeds on actual doc add/edit/delete
			this._registerNotifier();

			// Hydrate memory indexes asynchronously so Zotero startup stays fast
			this.readyPromise = this._hydrateIndexes().then(async () => {
				this.initialized = true;
				this._notifyListeners();
				await this._refreshLibraryCount();
				// Respect scanOnStartup: default false to prevent unexpected paid API calls on restart
				if (this.config.scanOnStartup) {
					await this.scanMissing({ enqueue: true, includeEmbedMissing: this.config.autoEmbed });
				}
			}).catch(e => {
				Zotero.logError(e);
			});

			if (Zotero.addShutdownListener) {
				Zotero.addShutdownListener(() => this.shutdown());
			}
		}

		async shutdown() {
			this._unregisterNotifier();
			for (const timer of this._debounceTimers.values()) {
				clearTimeout(timer);
			}
			this._debounceTimers.clear();

			if (this._persistTimer) {
				clearTimeout(this._persistTimer);
				this._persistTimer = null;
			}

			if (this.queue) {
				this.queue.stop();
			}

			try {
				await this._flushPersistence({ forceInverted: true });
			}
			catch (e) {
				Zotero.logError(e);
			}

			if (this.server) {
				await this.server.stop();
			}

			if (this._prefPaneID) {
				try {
					Zotero.PreferencePanes.unregister(this._prefPaneID);
				}
				catch (_) {}
				this._prefPaneID = null;
			}
			this._listeners.clear();
		}

		subscribe(fn) {
			if (typeof fn !== 'function') return () => {};
			this._listeners.add(fn);
			return () => this._listeners.delete(fn);
		}

		_notifyListeners() {
			for (const fn of this._listeners) {
				try {
					fn();
				}
				catch (_) {}
			}
		}

		async _hydrateIndexes() {
			const t0 = Date.now();
			const docs = this.manifest?.docs || {};
			const docKeys = Object.keys(docs);

			const lruSnap = await this.storage.readQueryLruCache();
			if (lruSnap) {
				this.queryLru.deserialize(lruSnap);
			}

			let bm25Loaded = false;
			const invSnap = await this.storage.readInvertedCache();
			if (invSnap && this.bm25.deserialize(invSnap)) {
				const expectedDocs = docKeys.filter(k => (docs[k]?.chunkCount || 0) > 0).length;
				if (this.bm25.attChunks.size === expectedDocs) {
					bm25Loaded = true;
				}
				else {
					this.bm25.clear();
				}
			}

			const { decodeVectors } = root.ZoteroMindIndexCore.vector;
			const activeDim = this.config.embedding.dimensions;
			const activeModel = this.config.embedding.model;

			for (const docKey of docKeys) {
				const meta = docs[docKey];
				if (!meta) continue;

				// Ensure registry has an entry for every manifest doc
				if (!this.registry.get(docKey)) {
					this.registry.upsert(docKey, {
						attID: meta.attID || meta.noteID || null,
						itemKey: meta.itemKey || docKey,
						title: meta.title || docKey,
						sourceHash: meta.sourceHash || null,
						contentHash: meta.contentHash || null,
						chunkCount: meta.chunkCount || 0,
						parser: meta.parser || null,
						parsedAt: meta.parsedAt || null,
						embedded: Boolean(meta.embedded),
						embedModel: meta.embedModel || null,
						embedDim: meta.embedDim || 0,
						embedSourceHash: meta.embedded ? meta.sourceHash : null,
						embedContentHash: meta.embedded ? meta.contentHash : null,
						embeddedAt: meta.embeddedAt || null,
						status: meta.embedded ? 'synced' : ((meta.chunkCount || 0) > 0 ? 'lexical_only' : 'empty'),
					});
				}

				let docData = null;
				if (!bm25Loaded && (meta.chunkCount || 0) > 0) {
					docData = await this.storage.readDocChunks(docKey);
					if (docData && Array.isArray(docData.chunks)) {
						this.bm25.upsertDocument(docKey, meta, docData.chunks);
					}
				}

				if (meta.embedded && meta.embedDim === activeDim && meta.embedModel === activeModel) {
					try {
						const vecBytes = await this.storage.readDocVectors(docKey);
						if (vecBytes && vecBytes.byteLength > 0) {
							const decoded = decodeVectors(vecBytes, meta.embedDim);
							let chunkTypes = null;
							if (docData?.chunks) {
								chunkTypes = docData.chunks.map(c => c.type || 'paragraph');
							}
							else if (Array.isArray(meta.chunkTypesRle)) {
								chunkTypes = decodeRleTypes(meta.chunkTypesRle);
							}
							else if (Array.isArray(meta.chunkTypes)) {
								chunkTypes = meta.chunkTypes;
							}
							this.vectorIndex.upsertDocument(docKey, decoded.dim, decoded.data, chunkTypes);
						}
					}
					catch (e) {
						Zotero.debug(`[zotero-mind-index] Failed loading vectors for ${docKey}: ${e.message}`);
					}
				}
			}

			if (!bm25Loaded && this.bm25.size > 0) {
				this._schedulePersist();
			}

			Zotero.debug(
				`[zotero-mind-index] Hydrated ${docKeys.length} docs, ${this.bm25.size} BM25 chunks, `
				+ `${this.vectorIndex.vectorCount} vectors (${(this.vectorIndex.getMemoryBytes() / 1048576).toFixed(1)} MB) in ${Date.now() - t0}ms`
			);
		}

		_schedulePersist() {
			if (this._persistTimer) return;
			this._persistTimer = setTimeout(() => {
				this._persistTimer = null;
				this._flushPersistence().catch(e => Zotero.logError(e));
			}, 3000);
		}

		async _flushPersistence({ forceInverted = false } = {}) {
			if (!this.storage) return;
			if (this.manifest) {
				await this.storage.saveManifest(this.manifest);
			}
			if (this.registry) {
				await this.storage.saveRegistry(this.registry.serialize());
			}
			const queueBusy = this.queue && (this.queue.active.size > 0 || this.queue.pending.length > 0);
			const now = Date.now();
			const shouldFlushInverted = this.bm25 && this.bm25.dirty && (
				forceInverted
				|| !queueBusy
				|| (now - this._lastInvertedFlushAt > 45000)
			);
			if (shouldFlushInverted) {
				await this.storage.writeInvertedCache(this.bm25.serialize());
				this.bm25.dirty = false;
				this._lastInvertedFlushAt = now;
			}
			if (this.queryLru && this.queryLru.dirty) {
				await this.storage.writeQueryLruCache(this.queryLru.serialize());
				this.queryLru.dirty = false;
			}
		}

		// ---- Event-driven Zotero.Notifier (add / modify / delete / trash) ----

		_registerNotifier() {
			if (this._notifierID) return;
			this._notifierID = Zotero.Notifier.registerObserver({
				notify: (event, type, ids) => {
					this._onNotifierEvent(event, type, ids).catch(e => Zotero.logError(e));
				},
			}, ['item', 'collection-item'], 'zotero-mind-index', 90);
		}

		_unregisterNotifier() {
			if (this._notifierID) {
				try {
					Zotero.Notifier.unregisterObserver(this._notifierID);
				}
				catch (_) {}
				this._notifierID = null;
			}
		}

		async _onNotifierEvent(event, type, ids) {
			if (!this.config?.autoIndex) return;

			if (type === 'collection-item') {
				for (const idStr of ids) {
					const parts = String(idStr).split('-');
					const itemID = parseInt(parts[1], 10);
					if (Number.isInteger(itemID)) {
						this._debounceItemEvent(itemID, 'meta');
					}
				}
				return;
			}

			if (type !== 'item') return;
			for (const id of ids) {
				const itemID = Number(id);
				if (!Number.isInteger(itemID)) continue;
				if (event === 'delete' || event === 'trash') {
					await this._handleItemDeleted(itemID);
				}
				else if (event === 'add' || event === 'modify') {
					this._debounceItemEvent(itemID, event);
				}
			}
		}

		async _handleItemDeleted(itemID) {
			// Check if an annotation was deleted -> re-sync parent attachment's annotation group
			const item = Zotero.Items.get(itemID);
			if (item && item.isAnnotation && item.isAnnotation() && item.parentID) {
				const parentAtt = await Zotero.Items.getAsync(item.parentID);
				if (parentAtt && this.config.fileTypes?.annotations) {
					this._debounceItemEvent(parentAtt.id, 'ann-change');
				}
				return;
			}

			const matchedKeys = [];
			for (const [k, meta] of Object.entries(this.manifest.docs)) {
				if (meta.attID === itemID || meta.noteID === itemID) {
					matchedKeys.push(k);
				}
			}
			if (item?.key) {
				if (this.manifest.docs[item.key]) matchedKeys.push(item.key);
				if (this.manifest.docs[`ann:${item.key}`]) matchedKeys.push(`ann:${item.key}`);
				if (this.manifest.docs[`note:${item.key}`]) matchedKeys.push(`note:${item.key}`);
			}

			for (const key of new Set(matchedKeys)) {
				await this.deleteDocument(key);
			}
		}

		_debounceItemEvent(itemID, kind) {
			const mapKey = `${kind === 'ann-change' ? 'ann:' : ''}${itemID}`;
			if (this._debounceTimers.has(mapKey)) {
				clearTimeout(this._debounceTimers.get(mapKey));
			}
			const timer = setTimeout(() => {
				this._debounceTimers.delete(mapKey);
				this._handleDebouncedItem(itemID, kind).catch(e => Zotero.logError(e));
			}, 2500);
			this._debounceTimers.set(mapKey, timer);
		}

		async _handleDebouncedItem(itemID, kind) {
			const item = await Zotero.Items.getAsync(itemID);
			if (!item || item.deleted) return;
			if (item.libraryID !== Zotero.Libraries.userLibraryID) return;

			const extractor = root.ZoteroMindIndexModules.extractor;
			const targetModel = this.config.embedding.model;
			const targetDim = this.config.embedding.dimensions;

			// Case 1: Annotation added or modified -> enqueue parent attachment's ann:<attKey>
			if (item.isAnnotation && item.isAnnotation()) {
				if (!this.config.fileTypes?.annotations || !item.parentID) return;
				const parentAtt = await Zotero.Items.getAsync(item.parentID);
				if (!parentAtt || parentAtt.deleted) return;
				this.queue.enqueue({
					attKey: `ann:${parentAtt.key}`,
					itemKey: parentAtt.parentKey || parentAtt.key,
					title: `[批注] ${parentAtt.getField('title') || parentAtt.key}`,
					priority: 12,
					forceParse: true,
					forceEmbed: false,
					embedOnly: false,
				});
				return;
			}

			// Case 2: Annotation-change notification routed to parent attachment
			if (kind === 'ann-change' && item.isAttachment && item.isAttachment()) {
				if (!this.config.fileTypes?.annotations) return;
				this.queue.enqueue({
					attKey: `ann:${item.key}`,
					itemKey: item.parentKey || item.key,
					title: `[批注] ${item.getField('title') || item.key}`,
					priority: 12,
					forceParse: true,
					forceEmbed: false,
					embedOnly: false,
				});
				return;
			}

			// Case 3: Note added or modified -> ONLY enqueue if note HTML sourceHash genuinely changed
			if (item.isNote && item.isNote()) {
				if (!this.config.fileTypes?.notes) return;
				const noteMeta = await extractor.buildNoteMeta(item);
				const docKey = noteMeta.docKey;
				const vecExists = await this.storage.vectorExists(docKey);
				const decision = this.registry.evaluate(docKey, {
					sourceHash: noteMeta.sourceHash,
					model: targetModel,
					dimensions: targetDim,
					vectorFileExists: vecExists,
				});
				if (!decision.needsParse && !(this.config.autoEmbed && this.embedder.isConfigured() && decision.needsEmbed)) {
					this.registry.recordSkippedDuplicate(1);
					return;
				}
				this.queue.enqueue({
					attKey: docKey,
					itemKey: noteMeta.itemKey,
					title: noteMeta.title,
					priority: 11,
					forceParse: decision.needsParse,
					forceEmbed: false,
					embedOnly: !decision.needsParse && decision.needsEmbed,
				});
				return;
			}

			// Case 4: Attachment (PDF/EPUB/Snapshot) added or modified
			if (extractor.isSupportedAttachment(item, this.config.fileTypes)) {
				let hash = null;
				try {
					hash = await item.attachmentHash;
				}
				catch (_) {}

				// Strict registry check: ignore metadata-only modify events if file MD5 is unchanged!
				const vecExists = await this.storage.vectorExists(item.key);
				const decision = this.registry.evaluate(item.key, {
					sourceHash: hash,
					model: targetModel,
					dimensions: targetDim,
					vectorFileExists: vecExists,
				});

				if (!decision.needsParse && !(this.config.autoEmbed && this.embedder.isConfigured() && decision.needsEmbed)) {
					this.registry.recordSkippedDuplicate(1);
					return;
				}

				this.queue.enqueue({
					attKey: item.key,
					itemKey: item.parentKey || item.key,
					title: item.getField('title') || item.attachmentFilename || item.key,
					priority: 10,
					forceParse: decision.needsParse,
					forceEmbed: false,
					embedOnly: !decision.needsParse && decision.needsEmbed,
				});
				return;
			}

			// Case 5: Parent regular item metadata (title/tags/collections/year) changed
			// ONLY refresh metadata in manifest — NEVER trigger paid re-vectorization!
			if (item.isRegularItem && item.isRegularItem() && (kind === 'modify' || kind === 'meta')) {
				const attIDs = item.getAttachments ? item.getAttachments() : [];
				let changed = false;
				for (const attID of attIDs) {
					const att = await Zotero.Items.getAsync(attID);
					if (!att) continue;
					const freshMeta = await extractor.buildAttachmentMeta(att);
					for (const targetKey of [att.key, `ann:${att.key}`]) {
						if (!this.manifest.docs[targetKey]) continue;
						Object.assign(this.manifest.docs[targetKey], {
							title: targetKey.startsWith('ann:') ? `[批注] ${freshMeta.title}` : freshMeta.title,
							authors: freshMeta.authors,
							year: freshMeta.year,
							collections: freshMeta.collections,
							collectionKeys: freshMeta.collectionKeys,
							tags: freshMeta.tags,
						});
						this.registry.upsert(targetKey, { title: this.manifest.docs[targetKey].title });
						changed = true;
					}
				}
				const noteIDs = item.getNotes ? item.getNotes() : [];
				for (const noteID of noteIDs) {
					const note = await Zotero.Items.getAsync(noteID);
					if (!note) continue;
					const targetKey = `note:${note.key}`;
					if (!this.manifest.docs[targetKey]) continue;
					const freshNoteMeta = await extractor.buildNoteMeta(note);
					Object.assign(this.manifest.docs[targetKey], {
						title: freshNoteMeta.title,
						authors: freshNoteMeta.authors,
						year: freshNoteMeta.year,
						collections: freshNoteMeta.collections,
						collectionKeys: freshNoteMeta.collectionKeys,
						tags: freshNoteMeta.tags,
					});
					this.registry.upsert(targetKey, { title: freshNoteMeta.title });
					changed = true;
				}
				if (changed) {
					this._schedulePersist();
					this._notifyListeners();
				}
			}
		}

		// ---- Unified Job Processor with 3-Level Vector Deduplication & Crash Checkpoints ----

		async _processJob(job, reportProgress) {
			const docKey = job.attKey;
			const kind = getSourceKindFromKey(docKey);
			if (kind === 'annotations') {
				return this._processAnnotationsJob(docKey, job, reportProgress);
			}
			if (kind === 'note') {
				return this._processNoteJob(docKey, job, reportProgress);
			}
			return this._processAttachmentJob(docKey, job, reportProgress);
		}

		async _processAttachmentJob(attKey, job, reportProgress) {
			const extractor = root.ZoteroMindIndexModules.extractor;
			const att = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, attKey);
			if (!att || !extractor.isSupportedAttachment(att, this.config.fileTypes)) {
				await this.deleteDocument(attKey);
				return;
			}

			const docMeta = await extractor.buildAttachmentMeta(att);
			reportProgress({ title: docMeta.title, stage: job.embedOnly ? 'embedding' : 'parsing' });

			if (!docMeta.filePath) {
				const err = new Error('Attachment file is not available locally');
				err.nonRetryable = true;
				throw err;
			}

			const prev = this.manifest.docs[attKey];
			const fileChanged = !prev || prev.sourceHash !== docMeta.sourceHash;
			const shouldParse = job.forceParse || !job.embedOnly || fileChanged || !prev;

			let chunksPayload = null;
			let prevChunksForReuse = null;
			let prevVecBytesForReuse = null;

			if (shouldParse) {
				// Load previous chunks + vectors before overwriting so we can reuse unchanged chunk vectors!
				if (prev && prev.embedded && prev.embedModel === this.config.embedding.model && prev.embedDim === this.config.embedding.dimensions) {
					prevChunksForReuse = await this._loadDocChunks(attKey);
					prevVecBytesForReuse = await this.storage.readDocVectors(attKey);
				}

				reportProgress({ stage: 'parsing' });
				const extracted = await extractor.extractStructuredChunks(att, docMeta);
				chunksPayload = this._finalizeChunksPayload(attKey, 'attachment', docMeta, extracted);
				await this._saveParsedState(attKey, 'attachment', docMeta, chunksPayload);
			}
			else {
				chunksPayload = await this._loadDocChunks(attKey);
				if (!chunksPayload || !Array.isArray(chunksPayload.chunks)) {
					return this._processAttachmentJob(attKey, { ...job, embedOnly: false, forceParse: true }, reportProgress);
				}
				this._ensureChunkHashes(docMeta, chunksPayload);
			}

			await this._embedWithDeduplication(attKey, docMeta, chunksPayload, {
				forceEmbed: job.forceEmbed,
				embedOnly: job.embedOnly,
				prevChunks: prevChunksForReuse,
				prevVecBytes: prevVecBytesForReuse,
				reportProgress,
			});

			// If this PDF has text/comment annotations and annotations indexing is enabled, ensure they are linked too
			if (this.config.fileTypes?.annotations && shouldParse) {
				const anns = att.getAnnotations
					? att.getAnnotations().filter(a => a && !a.deleted && (String(a.annotationText || '').trim() || String(a.annotationComment || '').trim()))
					: [];
				if (anns.length > 0 && !this.manifest.docs[`ann:${attKey}`]) {
					this.queue.enqueue({
						attKey: `ann:${attKey}`,
						itemKey: docMeta.itemKey,
						title: `[批注] ${docMeta.title}`,
						priority: 4,
						forceParse: true,
					});
				}
			}
		}

		async _processAnnotationsJob(docKey, job, reportProgress) {
			const rawAttKey = docKey.slice('ann:'.length);
			const extractor = root.ZoteroMindIndexModules.extractor;
			const att = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, rawAttKey);
			if (!att || att.deleted || !this.config.fileTypes?.annotations) {
				await this.deleteDocument(docKey);
				return;
			}

			const baseMeta = await extractor.buildAttachmentMeta(att);
			const pdfDoc = await this._loadDocChunks(rawAttKey);
			const pdfChunks = pdfDoc?.chunks || [];
			const extracted = await extractor.extractAnnotationsForAttachment(att, baseMeta, pdfChunks);

			if (extracted.count === 0) {
				await this.deleteDocument(docKey);
				return;
			}

			const annMeta = {
				...baseMeta,
				attKey: docKey,
				linkedAttKey: rawAttKey,
				sourceKind: 'annotations',
				title: `[批注] ${baseMeta.title}`,
				sourceHash: extracted.sourceHash,
				contentType: 'application/x-zotero-annotations',
			};
			reportProgress({ title: annMeta.title, stage: 'parsing' });

			const prev = this.manifest.docs[docKey];
			const changed = !prev || prev.sourceHash !== annMeta.sourceHash;
			let prevChunksForReuse = null;
			let prevVecBytesForReuse = null;
			let chunksPayload = null;

			if (changed || job.forceParse || !prev) {
				if (prev && prev.embedded && prev.embedModel === this.config.embedding.model && prev.embedDim === this.config.embedding.dimensions) {
					prevChunksForReuse = await this._loadDocChunks(docKey);
					prevVecBytesForReuse = await this.storage.readDocVectors(docKey);
				}
				chunksPayload = this._finalizeChunksPayload(docKey, 'annotations', annMeta, {
					parser: 'zotero-annotations',
					pageCount: baseMeta.pageCount || pdfDoc?.pageCount || 0,
					outline: [],
					chunks: extracted.chunks,
				});
				await this._saveParsedState(docKey, 'annotations', annMeta, chunksPayload);
			}
			else {
				chunksPayload = await this._loadDocChunks(docKey);
				if (!chunksPayload) {
					return this._processAnnotationsJob(docKey, { ...job, forceParse: true }, reportProgress);
				}
				this._ensureChunkHashes(annMeta, chunksPayload);
			}

			await this._embedWithDeduplication(docKey, annMeta, chunksPayload, {
				forceEmbed: job.forceEmbed,
				embedOnly: job.embedOnly,
				prevChunks: prevChunksForReuse,
				prevVecBytes: prevVecBytesForReuse,
				reportProgress,
			});
		}

		async _processNoteJob(docKey, job, reportProgress) {
			const noteKey = docKey.slice('note:'.length);
			const extractor = root.ZoteroMindIndexModules.extractor;
			const noteItem = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, noteKey);
			if (!noteItem || noteItem.deleted || !noteItem.isNote || !noteItem.isNote() || !this.config.fileTypes?.notes) {
				await this.deleteDocument(docKey);
				return;
			}

			const noteMeta = await extractor.buildNoteMeta(noteItem);
			reportProgress({ title: noteMeta.title, stage: 'parsing' });

			const prev = this.manifest.docs[docKey];
			const changed = !prev || prev.sourceHash !== noteMeta.sourceHash;
			let prevChunksForReuse = null;
			let prevVecBytesForReuse = null;
			let chunksPayload = null;

			if (changed || job.forceParse || !prev) {
				if (prev && prev.embedded && prev.embedModel === this.config.embedding.model && prev.embedDim === this.config.embedding.dimensions) {
					prevChunksForReuse = await this._loadDocChunks(docKey);
					prevVecBytesForReuse = await this.storage.readDocVectors(docKey);
				}
				const extracted = extractor.extractNoteChunks(noteMeta);
				chunksPayload = this._finalizeChunksPayload(docKey, 'note', noteMeta, extracted);
				await this._saveParsedState(docKey, 'note', noteMeta, chunksPayload);
			}
			else {
				chunksPayload = await this._loadDocChunks(docKey);
				if (!chunksPayload) {
					return this._processNoteJob(docKey, { ...job, forceParse: true }, reportProgress);
				}
				this._ensureChunkHashes(noteMeta, chunksPayload);
			}

			await this._embedWithDeduplication(docKey, noteMeta, chunksPayload, {
				forceEmbed: job.forceEmbed,
				embedOnly: job.embedOnly,
				prevChunks: prevChunksForReuse,
				prevVecBytes: prevVecBytesForReuse,
				reportProgress,
			});
		}

		_finalizeChunksPayload(docKey, sourceKind, docMeta, extracted) {
			const { buildEmbedText } = root.ZoteroMindIndexCore.chunker;
			const { shortHash, computeContentHash } = root.ZoteroMindIndexCore.hash;

			const compactChunks = (extracted.chunks || []).map(c => {
				const embedText = buildEmbedText(docMeta, c);
				const chunkHash = shortHash(embedText);
				const out = {
					chunkIndex: c.chunkIndex,
					chunkHash,
					type: c.type || 'paragraph',
					sectionPath: c.sectionPath || [],
					page: c.page || 1,
					pageEnd: c.pageEnd || c.page || 1,
					rects: c.rects || [],
					tableHeaders: c.tableHeaders || '',
					text: c.text || '',
				};
				// Preserve annotation & note cross-reference metadata
				if (c.annKey) out.annKey = c.annKey;
				if (c.annotationType) out.annotationType = c.annotationType;
				if (c.annotationColor) out.annotationColor = c.annotationColor;
				if (c.pageLabel) out.pageLabel = c.pageLabel;
				if (c.comment) out.comment = c.comment;
				if (c.quoteText) out.quoteText = c.quoteText;
				if (c.annotationTags?.length) out.annotationTags = c.annotationTags;
				if (c.noteKey) out.noteKey = c.noteKey;
				if (c.linkedAttKey) out.linkedAttKey = c.linkedAttKey;
				if (c.linkedChunkIndex !== undefined && c.linkedChunkIndex !== null) out.linkedChunkIndex = c.linkedChunkIndex;
				if (c.linkedOriginalSnippet) out.linkedOriginalSnippet = c.linkedOriginalSnippet;
				if (c.linkedAnnotationKeys?.length) out.linkedAnnotationKeys = c.linkedAnnotationKeys;
				return out;
			});

			const contentHash = computeContentHash(compactChunks.map(c => c.chunkHash));
			return {
				attKey: docKey,
				sourceKind,
				itemKey: docMeta.itemKey,
				linkedAttKey: docMeta.linkedAttKey || null,
				sourceHash: docMeta.sourceHash,
				contentHash,
				title: docMeta.title,
				parser: extracted.parser,
				pageCount: extracted.pageCount || 0,
				outline: extracted.outline || [],
				chunks: compactChunks,
			};
		}

		_ensureChunkHashes(docMeta, chunksPayload) {
			const { buildEmbedText } = root.ZoteroMindIndexCore.chunker;
			const { shortHash, computeContentHash } = root.ZoteroMindIndexCore.hash;
			let updated = false;
			for (const c of chunksPayload.chunks || []) {
				if (!c.chunkHash) {
					c.chunkHash = shortHash(buildEmbedText(docMeta, c));
					updated = true;
				}
			}
			if (!chunksPayload.contentHash) {
				chunksPayload.contentHash = computeContentHash((chunksPayload.chunks || []).map(c => c.chunkHash));
				updated = true;
			}
			return updated;
		}

		async _saveParsedState(docKey, sourceKind, docMeta, chunksPayload) {
			await this.storage.writeDocChunks(docKey, chunksPayload);
			this._putChunkCache(docKey, chunksPayload);

			this.bm25.upsertDocument(docKey, docMeta, chunksPayload.chunks);

			const prev = this.manifest.docs[docKey];
			const sameContent = Boolean(prev && prev.contentHash && prev.contentHash === chunksPayload.contentHash);

			this.manifest.docs[docKey] = {
				attKey: docKey,
				sourceKind,
				attID: docMeta.attID || null,
				noteID: docMeta.noteID || null,
				itemKey: docMeta.itemKey,
				linkedAttKey: docMeta.linkedAttKey || null,
				title: docMeta.title,
				authors: docMeta.authors || [],
				year: docMeta.year || null,
				collections: docMeta.collections || [],
				collectionKeys: docMeta.collectionKeys || [],
				tags: docMeta.tags || [],
				contentType: docMeta.contentType || '',
				filename: docMeta.filename || '',
				sourceHash: docMeta.sourceHash,
				contentHash: chunksPayload.contentHash,
				mtimeMs: docMeta.mtimeMs || 0,
				pageCount: chunksPayload.pageCount || 0,
				chunkCount: chunksPayload.chunks.length,
				chunkTypesRle: encodeRleTypes(chunksPayload.chunks),
				parser: chunksPayload.parser,
				parsedAt: new Date().toISOString(),
				// Preserve embedded status if parsed contentHash did not change!
				embedded: sameContent ? Boolean(prev.embedded) : false,
				embedModel: sameContent ? prev.embedModel : null,
				embedDim: sameContent ? prev.embedDim : 0,
				embeddedAt: sameContent ? prev.embeddedAt : null,
				lastError: null,
			};

			this.registry.upsert(docKey, {
				attID: docMeta.attID || docMeta.noteID || null,
				itemKey: docMeta.itemKey,
				title: docMeta.title,
				sourceHash: docMeta.sourceHash,
				mtimeMs: docMeta.mtimeMs || 0,
				fileSize: docMeta.fileSize || 0,
				contentHash: chunksPayload.contentHash,
				chunkCount: chunksPayload.chunks.length,
				parser: chunksPayload.parser,
				parsedAt: this.manifest.docs[docKey].parsedAt,
				embedded: this.manifest.docs[docKey].embedded,
				embedModel: this.manifest.docs[docKey].embedModel,
				embedDim: this.manifest.docs[docKey].embedDim,
				embedSourceHash: sameContent && prev.embedded ? docMeta.sourceHash : (prev?.embedSourceHash || null),
				embedContentHash: sameContent && prev.embedded ? chunksPayload.contentHash : (prev?.embedContentHash || null),
				status: this.manifest.docs[docKey].embedded
					? 'synced'
					: (chunksPayload.chunks.length > 0 ? 'lexical_only' : 'empty'),
				lastError: null,
			});

			this._schedulePersist();
			this._notifyListeners();
		}

		async _embedWithDeduplication(docKey, docMeta, chunksPayload, options = {}) {
			const { forceEmbed = false, embedOnly = false, prevChunks = null, prevVecBytes = null, reportProgress } = options;
			const chunks = chunksPayload.chunks || [];
			if (chunks.length === 0) return;

			const entry = this.manifest.docs[docKey];
			const targetModel = this.config.embedding.model;
			const targetDim = this.config.embedding.dimensions;
			const expectedBytes = chunks.length * targetDim * 4;

			const wantEmbed = (this.config.autoEmbed || forceEmbed || embedOnly) && this.embedder.isConfigured();
			if (!wantEmbed) return;

			const { encodeVectors, decodeVectors } = root.ZoteroMindIndexCore.vector;
			const { buildEmbedText } = root.ZoteroMindIndexCore.chunker;

			// Guard 1: Document-level exact match on disk -> 0 API calls!
			if (!forceEmbed) {
				const regRec = this.registry.get(docKey);
				const vecSize = await this.storage.vectorFileSize(docKey);
				if (
					regRec?.embedded
					&& regRec.embedModel === targetModel
					&& regRec.embedDim === targetDim
					&& regRec.embedContentHash === chunksPayload.contentHash
					&& vecSize === expectedBytes
				) {
					const bytes = await this.storage.readDocVectors(docKey);
					if (bytes && bytes.byteLength === expectedBytes) {
						const decoded = decodeVectors(bytes, targetDim);
						this.vectorIndex.upsertDocument(docKey, decoded.dim, decoded.data, chunks.map(c => c.type || 'paragraph'));
						entry.embedded = true;
						entry.embedModel = targetModel;
						entry.embedDim = targetDim;
						entry.embeddedAt = regRec.embeddedAt || new Date().toISOString();
						this.registry.upsert(docKey, {
							embedded: true,
							embedSourceHash: docMeta.sourceHash,
							embedContentHash: chunksPayload.contentHash,
							status: 'synced',
						});
						this.registry.recordSkippedDuplicate(1);
						return;
					}
				}
			}

			// Guard 2: Cross-document content-addressed vector clone -> 0 API calls!
			if (!forceEmbed) {
				const reusable = this.registry.findReusableVectorSource(docKey, {
					sourceHash: docMeta.sourceHash,
					contentHash: chunksPayload.contentHash,
					model: targetModel,
					dimensions: targetDim,
				});
				if (reusable && reusable.chunkCount === chunks.length) {
					const srcBytes = await this.storage.readDocVectors(reusable.attKey);
					if (srcBytes && srcBytes.byteLength === expectedBytes) {
						await this.storage.writeDocVectors(docKey, srcBytes);
						const decoded = decodeVectors(srcBytes, targetDim);
						this.vectorIndex.upsertDocument(docKey, decoded.dim, decoded.data, chunks.map(c => c.type || 'paragraph'));
						const nowIso = new Date().toISOString();
						entry.embedded = true;
						entry.embedModel = targetModel;
						entry.embedDim = targetDim;
						entry.embeddedAt = nowIso;
						entry.lastError = null;
						this.registry.upsert(docKey, {
							embedded: true,
							embedModel: targetModel,
							embedDim: targetDim,
							embedSourceHash: docMeta.sourceHash,
							embedContentHash: chunksPayload.contentHash,
							embeddedAt: nowIso,
							vectorFile: `${docKey}.vec.f32`,
							status: 'synced',
							lastError: null,
						});
						this.registry.recordReusedVectorDoc(chunks.length);
						await this._flushPersistence();
						this._notifyListeners();
						return;
					}
				}
			}

			// Guard 3: Chunk-level vector reuse (from previous version of this doc AND/OR crash checkpoint)
			const reusedByHash = new Map(); // chunkHash -> Float32Array | number[]

			if (!forceEmbed && prevChunks?.chunks && prevVecBytes && prevVecBytes.byteLength === prevChunks.chunks.length * targetDim * 4) {
				try {
					const decodedPrev = decodeVectors(prevVecBytes, targetDim);
					for (let i = 0; i < prevChunks.chunks.length; i++) {
						const ch = prevChunks.chunks[i]?.chunkHash;
						if (ch && !reusedByHash.has(ch)) {
							reusedByHash.set(ch, decodedPrev.data.subarray(i * targetDim, (i + 1) * targetDim));
						}
					}
				}
				catch (_) {}
			}

			// Load crash checkpoint (resume mid-document after crash/quit without double-paying!)
			if (!forceEmbed) {
				const cp = await this.storage.readVectorCheckpoint(docKey);
				if (cp && cp.model === targetModel && cp.dimensions === targetDim && cp.vectorsByHash) {
					for (const [h, vec] of Object.entries(cp.vectorsByHash)) {
						if (Array.isArray(vec) && vec.length === targetDim && !reusedByHash.has(h)) {
							reusedByHash.set(h, vec);
						}
					}
				}
			}

			// Deduplicate missing chunks by chunkHash so identical chunks are embedded at most ONCE
			const missingUnique = []; // [{ chunkHash, embedText }]
			const missingSeen = new Set();
			let reusedCount = 0;

			for (const c of chunks) {
				if (reusedByHash.has(c.chunkHash)) {
					reusedCount++;
				}
				else if (!missingSeen.has(c.chunkHash)) {
					missingSeen.add(c.chunkHash);
					missingUnique.push({
						chunkHash: c.chunkHash,
						embedText: buildEmbedText(docMeta, c),
					});
				}
			}

			if (reusedCount > 0) {
				this.registry.recordReusedChunks(reusedCount);
			}

			if (typeof reportProgress === 'function') {
				reportProgress({ stage: 'embedding', embeddedChunks: reusedCount, totalChunks: chunks.length });
			}

			const checkpointVectors = {};
			for (const [h, v] of reusedByHash.entries()) {
				checkpointVectors[h] = Array.isArray(v) ? v : Array.from(v);
			}

			if (missingUnique.length > 0) {
				let batchesSinceCheckpoint = 0;
				try {
					const embResult = await this.embedder.embedTexts(
						missingUnique.map(m => m.embedText),
						{
							isCancelled: () => this.queue.stopped,
							onBatchComplete: async ({ offset, batchVectors }) => {
								for (let i = 0; i < batchVectors.length; i++) {
									const h = missingUnique[offset + i].chunkHash;
									reusedByHash.set(h, batchVectors[i]);
									checkpointVectors[h] = batchVectors[i];
								}
								batchesSinceCheckpoint++;
								// Save crash-resume checkpoint every 5 batches (~50 chunks) for large documents
								if (missingUnique.length > 50 && batchesSinceCheckpoint >= 5) {
									batchesSinceCheckpoint = 0;
									await this.storage.writeVectorCheckpoint(docKey, {
										attKey: docKey,
										model: targetModel,
										dimensions: targetDim,
										contentHash: chunksPayload.contentHash,
										vectorsByHash: checkpointVectors,
									});
								}
							},
							onProgress: ({ embeddedChunks }) => {
								if (typeof reportProgress === 'function') {
									reportProgress({
										stage: 'embedding',
										embeddedChunks: Math.min(chunks.length, reusedCount + embeddedChunks),
										totalChunks: chunks.length,
									});
								}
							},
						}
					);

					this.registry.recordApiUsage({
						calls: embResult.apiCalls || 0,
						tokens: embResult.totalTokens || 0,
					});
				}
				catch (err) {
					// Persist checkpoint on failure so retry resumes from where it stopped!
					if (Object.keys(checkpointVectors).length > 0 && missingUnique.length > 10) {
						try {
							await this.storage.writeVectorCheckpoint(docKey, {
								attKey: docKey,
								model: targetModel,
								dimensions: targetDim,
								contentHash: chunksPayload.contentHash,
								vectorsByHash: checkpointVectors,
							});
						}
						catch (_) {}
					}
					entry.lastError = err?.message || String(err);
					this.registry.upsert(docKey, { status: 'error', lastError: entry.lastError });
					await this._flushPersistence();
					this._notifyListeners();
					throw err;
				}
			}

			if (typeof reportProgress === 'function') {
				reportProgress({ stage: 'saving', embeddedChunks: chunks.length, totalChunks: chunks.length });
			}

			// Reassemble final ordered Float32 vector matrix
			const orderedVectors = chunks.map(c => reusedByHash.get(c.chunkHash));
			const encodedBytes = encodeVectors(orderedVectors, targetDim);
			await this.storage.writeDocVectors(docKey, encodedBytes);
			await this.storage.deleteVectorCheckpoint(docKey);

			const decoded = decodeVectors(encodedBytes, targetDim);
			this.vectorIndex.upsertDocument(docKey, decoded.dim, decoded.data, chunks.map(c => c.type || 'paragraph'));

			const nowIso = new Date().toISOString();
			entry.embedded = true;
			entry.embedModel = targetModel;
			entry.embedDim = targetDim;
			entry.embeddedAt = nowIso;
			entry.lastError = null;

			this.registry.upsert(docKey, {
				embedded: true,
				embedModel: targetModel,
				embedDim: targetDim,
				embedSourceHash: docMeta.sourceHash,
				embedContentHash: chunksPayload.contentHash,
				embeddedAt: nowIso,
				vectorFile: `${docKey}.vec.f32`,
				status: 'synced',
				lastError: null,
			});

			// Persist registry & manifest immediately after each completed vectorized doc for crash safety!
			await this._flushPersistence();
			this._notifyListeners();
		}

		_putChunkCache(docKey, data) {
			if (this._chunkCache.has(docKey)) {
				this._chunkCache.delete(docKey);
			}
			this._chunkCache.set(docKey, data);
			while (this._chunkCache.size > 40) {
				const oldest = this._chunkCache.keys().next().value;
				this._chunkCache.delete(oldest);
			}
		}

		async _loadDocChunks(docKey) {
			if (this._chunkCache.has(docKey)) {
				const cached = this._chunkCache.get(docKey);
				this._chunkCache.delete(docKey);
				this._chunkCache.set(docKey, cached);
				return cached;
			}
			const loaded = await this.storage.readDocChunks(docKey);
			if (loaded) {
				this._putChunkCache(docKey, loaded);
			}
			return loaded;
		}

		async _refreshLibraryCount() {
			try {
				const extractor = root.ZoteroMindIndexModules.extractor;
				const atts = await extractor.listLibraryAttachments(null, this.config.fileTypes);
				const notes = this.config.fileTypes?.notes ? await extractor.listLibraryNotes() : [];
				this._libraryCounts = { attachments: atts.length, notes: notes.length };
				this._lastScanAt = new Date().toISOString();
			}
			catch (e) {
				Zotero.debug(`[zotero-mind-index] Failed counting library items: ${e.message}`);
			}
			return this._libraryCounts;
		}

		// ---- Public Operations (HTTP Server & Preferences UI) ----

		async scanMissing({ enqueue = true, includeEmbedMissing = true, forceParse = false, forceEmbed = false, embedOnly = false } = {}) {
			const extractor = root.ZoteroMindIndexModules.extractor;
			const attachments = await extractor.listLibraryAttachments(null, this.config.fileTypes);
			const notes = this.config.fileTypes?.notes ? await extractor.listLibraryNotes() : [];

			this._libraryCounts = { attachments: attachments.length, notes: notes.length };
			this._lastScanAt = new Date().toISOString();

			const targetModel = this.config.embedding.model;
			const targetDim = this.config.embedding.dimensions;
			const canEmbed = this.embedder.isConfigured();

			const jobs = [];
			const seenKeys = new Set();

			// 1. Attachments (PDF / EPUB / Snapshot) + their Annotations
			for (const att of attachments) {
				seenKeys.add(att.key);
				let hash = null;
				try {
					hash = await att.attachmentHash;
				}
				catch (_) {}

				const vecExists = await this.storage.vectorExists(att.key);
				const decision = this.registry.evaluate(att.key, {
					sourceHash: hash,
					model: targetModel,
					dimensions: targetDim,
					vectorFileExists: vecExists,
					forceParse,
					forceEmbed,
				});

				const prev = this.manifest.docs[att.key];
				if (embedOnly) {
					if (prev && (prev.chunkCount || 0) > 0 && canEmbed && decision.needsEmbed) {
						jobs.push({
							attKey: att.key,
							itemKey: att.parentKey || att.key,
							title: prev.title || att.getField('title') || att.key,
							priority: 1,
							forceParse: false,
							forceEmbed: Boolean(forceEmbed),
							embedOnly: true,
						});
					}
				}
				else if (decision.needsParse || (includeEmbedMissing && canEmbed && decision.needsEmbed)) {
					jobs.push({
						attKey: att.key,
						itemKey: att.parentKey || att.key,
						title: prev?.title || att.getField('title') || att.attachmentFilename || att.key,
						priority: decision.needsParse ? 2 : 1,
						forceParse: decision.needsParse,
						forceEmbed: Boolean(forceEmbed),
						embedOnly: !decision.needsParse && decision.needsEmbed,
					});
				}
				else {
					this.registry.recordSkippedDuplicate(1);
				}

				// Annotations attached to this PDF (only text/comment annotations; ignore empty ink/image-only highlights)
				if (this.config.fileTypes?.annotations) {
					const activeAnns = att.getAnnotations
						? att.getAnnotations().filter(a => a && !a.deleted && (String(a.annotationText || '').trim() || String(a.annotationComment || '').trim()))
						: [];
					if (activeAnns.length > 0) {
						const annKey = `ann:${att.key}`;
						seenKeys.add(annKey);
						const annPrev = this.manifest.docs[annKey];
						const annVecExists = await this.storage.vectorExists(annKey);
						const annDecision = this.registry.evaluate(annKey, {
							sourceHash: null,
							model: targetModel,
							dimensions: targetDim,
							vectorFileExists: annVecExists,
							forceParse,
							forceEmbed,
						});
						if (embedOnly) {
							if (annPrev && (annPrev.chunkCount || 0) > 0 && canEmbed && annDecision.needsEmbed) {
								jobs.push({
									attKey: annKey,
									itemKey: att.parentKey || att.key,
									title: annPrev.title || `[批注] ${att.getField('title') || att.key}`,
									priority: 3,
									forceParse: false,
									forceEmbed: Boolean(forceEmbed),
									embedOnly: true,
								});
							}
						}
						else if (annDecision.needsParse || (includeEmbedMissing && canEmbed && annDecision.needsEmbed)) {
							jobs.push({
								attKey: annKey,
								itemKey: att.parentKey || att.key,
								title: annPrev?.title || `[批注] ${att.getField('title') || att.key}`,
								priority: 3,
								forceParse: annDecision.needsParse,
								forceEmbed: Boolean(forceEmbed),
								embedOnly: !annDecision.needsParse && annDecision.needsEmbed,
							});
						}
					}
				}
			}

			// 2. Zotero Notes (child notes & standalone thinking notes)
			for (const note of notes) {
				const noteMeta = await extractor.buildNoteMeta(note);
				const docKey = noteMeta.docKey;
				seenKeys.add(docKey);
				const vecExists = await this.storage.vectorExists(docKey);
				const decision = this.registry.evaluate(docKey, {
					sourceHash: noteMeta.sourceHash,
					model: targetModel,
					dimensions: targetDim,
					vectorFileExists: vecExists,
					forceParse,
					forceEmbed,
				});
				const prev = this.manifest.docs[docKey];

				if (embedOnly) {
					if (prev && (prev.chunkCount || 0) > 0 && canEmbed && decision.needsEmbed) {
						jobs.push({
							attKey: docKey,
							itemKey: noteMeta.itemKey,
							title: noteMeta.title,
							priority: 3,
							forceParse: false,
							forceEmbed: Boolean(forceEmbed),
							embedOnly: true,
						});
					}
				}
				else if (decision.needsParse || (includeEmbedMissing && canEmbed && decision.needsEmbed)) {
					jobs.push({
						attKey: docKey,
						itemKey: noteMeta.itemKey,
						title: noteMeta.title,
						priority: 3,
						forceParse: decision.needsParse,
						forceEmbed: Boolean(forceEmbed),
						embedOnly: !decision.needsParse && decision.needsEmbed,
					});
				}
				else {
					this.registry.recordSkippedDuplicate(1);
				}
			}

			// Prune deleted / unchecked-type documents
			let pruned = 0;
			for (const docKey of Object.keys(this.manifest.docs)) {
				if (!seenKeys.has(docKey)) {
					await this.deleteDocument(docKey);
					pruned++;
				}
			}

			let enqueued = 0;
			if (enqueue && jobs.length > 0) {
				enqueued = this.queue.enqueueBatch(jobs);
			}

			this._schedulePersist();
			this._notifyListeners();
			return {
				libraryAttachments: attachments.length,
				libraryNotes: notes.length,
				candidates: jobs.length,
				enqueued,
				pruned,
				queue: this.queue.getSnapshot(),
			};
		}

		async triggerReindex(options = {}) {
			const {
				keys = null,
				forceParse = false,
				forceEmbed = false,
				embedOnly = false,
				missingOnly = false,
			} = options || {};

			if (Array.isArray(keys) && keys.length > 0) {
				const jobs = [];
				for (const rawKey of keys) {
					const docKey = await this._resolveDocKey(rawKey);
					if (!docKey) continue;
					const meta = this.manifest.docs[docKey];
					jobs.push({
						attKey: docKey,
						itemKey: meta?.itemKey || rawKey,
						title: meta?.title || rawKey,
						priority: 20,
						forceParse: Boolean(forceParse || !embedOnly),
						forceEmbed: Boolean(forceEmbed),
						embedOnly: Boolean(embedOnly),
					});
				}
				const enqueued = this.queue.enqueueBatch(jobs);
				return {
					requested: keys.length,
					enqueued,
					queue: this.queue.getSnapshot(),
				};
			}

			if (embedOnly) {
				return this.scanMissing({ enqueue: true, includeEmbedMissing: true, forceParse: false, forceEmbed: false, embedOnly: true });
			}
			if (missingOnly || (!forceParse && !forceEmbed)) {
				return this.scanMissing({ enqueue: true, includeEmbedMissing: this.config.autoEmbed, forceParse: false, forceEmbed: false });
			}
			return this.scanMissing({ enqueue: true, includeEmbedMissing: true, forceParse: Boolean(forceParse), forceEmbed: Boolean(forceEmbed) });
		}

		pauseQueue() {
			this.queue.pause();
		}

		resumeQueue() {
			this.queue.resume();
		}

		retryFailed() {
			return this.queue.retryFailed();
		}

		clearQueue() {
			this.queue.clearPending();
		}

		clearFailed() {
			this.queue.clearFailed();
		}

		async clearAllVectors() {
			this.vectorIndex.clear();
			this.queryLru.clear();
			await this.storage.deleteAllVectors();
			for (const [k, meta] of Object.entries(this.manifest.docs)) {
				meta.embedded = false;
				meta.embedModel = null;
				meta.embedDim = 0;
				meta.embeddedAt = null;
				this.registry.upsert(k, {
					embedded: false,
					embedModel: null,
					embedDim: 0,
					embedSourceHash: null,
					embedContentHash: null,
					embeddedAt: null,
					vectorFile: null,
					status: (meta.chunkCount || 0) > 0 ? 'lexical_only' : 'empty',
				});
			}
			await this._flushPersistence({ forceInverted: true });
			this._notifyListeners();
		}

		async deleteDocument(key) {
			const docKey = (await this._resolveDocKey(key)) || key;
			this.queue.remove(docKey);
			const existed = Boolean(this.manifest.docs[docKey]);
			delete this.manifest.docs[docKey];
			this.registry.delete(docKey);
			this._chunkCache.delete(docKey);
			this.bm25.removeDocument(docKey);
			this.vectorIndex.removeDocument(docKey);
			await this.storage.deleteDocFiles(docKey);
			this._schedulePersist();
			this._notifyListeners();
			return existed;
		}

		async _resolveDocKey(key) {
			if (!key) return null;
			if (this.manifest.docs[key]) return key;
			if (this.manifest.docs[`note:${key}`]) return `note:${key}`;
			if (this.manifest.docs[`ann:${key}`]) return `ann:${key}`;
			for (const [docKey, meta] of Object.entries(this.manifest.docs)) {
				if (meta.itemKey === key && meta.sourceKind === 'attachment') return docKey;
			}
			try {
				const item = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, key);
				if (!item) return null;
				if (item.isNote && item.isNote()) return `note:${item.key}`;
				if (item.isAttachment && item.isAttachment()) return item.key;
				if (item.getAttachments) {
					const attIDs = item.getAttachments();
					for (const aid of attIDs) {
						const att = await Zotero.Items.getAsync(aid);
						if (att && root.ZoteroMindIndexModules.extractor.isSupportedAttachment(att, this.config.fileTypes)) {
							return att.key;
						}
					}
				}
			}
			catch (_) {}
			return null;
		}

		_buildAllowedAttKeys(filters) {
			if (!filters || typeof filters !== 'object') return null;
			const hasCollections = Array.isArray(filters.collections) && filters.collections.length > 0;
			const hasTags = Array.isArray(filters.tags) && filters.tags.length > 0;
			const hasItemKeys = Array.isArray(filters.itemKeys) && filters.itemKeys.length > 0;
			const hasAttKeys = Array.isArray(filters.attKeys) && filters.attKeys.length > 0;
			const hasSourceKinds = Array.isArray(filters.sourceKinds) && filters.sourceKinds.length > 0;
			const hasYearFrom = Number.isInteger(Number(filters.yearFrom));
			const hasYearTo = Number.isInteger(Number(filters.yearTo));

			if (!hasCollections && !hasTags && !hasItemKeys && !hasAttKeys && !hasSourceKinds && !hasYearFrom && !hasYearTo) {
				return null;
			}

			const colSet = hasCollections ? new Set(filters.collections.map(s => String(s).toLowerCase())) : null;
			const tagSet = hasTags ? new Set(filters.tags.map(s => String(s).toLowerCase())) : null;
			const itemSet = hasItemKeys ? new Set(filters.itemKeys) : null;
			const attSet = hasAttKeys ? new Set(filters.attKeys) : null;
			const kindSet = hasSourceKinds ? new Set(filters.sourceKinds) : null;
			const yearFrom = hasYearFrom ? Number(filters.yearFrom) : null;
			const yearTo = hasYearTo ? Number(filters.yearTo) : null;

			const allowed = new Set();
			for (const [docKey, meta] of Object.entries(this.manifest.docs)) {
				const kind = meta.sourceKind || getSourceKindFromKey(docKey);
				if (kindSet && !kindSet.has(kind)) continue;
				if (attSet && !attSet.has(docKey) && !(meta.linkedAttKey && attSet.has(meta.linkedAttKey))) continue;
				if (itemSet && !itemSet.has(meta.itemKey)) continue;
				if (yearFrom !== null && (!meta.year || meta.year < yearFrom)) continue;
				if (yearTo !== null && (!meta.year || meta.year > yearTo)) continue;
				if (colSet) {
					const cols = [...(meta.collections || []), ...(meta.collectionKeys || [])].map(c => String(c).toLowerCase());
					if (!cols.some(c => colSet.has(c))) continue;
				}
				if (tagSet) {
					const tags = (meta.tags || []).map(t => String(t).toLowerCase());
					if (!tags.some(t => tagSet.has(t))) continue;
				}
				allowed.add(docKey);
			}
			return allowed;
		}

		async search(params = {}) {
			if (this.readyPromise) await this.readyPromise;
			const t0 = Date.now();
			const query = String(params.query || '').trim();
			const requestedMode = ['hybrid', 'lexical', 'vector'].includes(params.mode)
				? params.mode
				: (this.config.search.defaultMode || 'hybrid');
			const topK = Math.max(1, Math.min(100, Number(params.topK) || 10));
			const candidateK = Math.max(topK * 4, 40);
			const includeText = params.includeText !== false;
			const groupByDoc = Boolean(params.groupByDoc);
			const maxPerDoc = Math.max(1, Math.min(20, Number(params.maxPerDoc) || 3));

			const allowedAttKeys = this._buildAllowedAttKeys(params.filters);
			const blockTypes = Array.isArray(params.filters?.blockTypes) && params.filters.blockTypes.length > 0
				? new Set(params.filters.blockTypes)
				: null;

			let lexicalHits = [];
			let vectorHits = [];
			let effectiveMode = requestedMode;
			let vectorFallbackReason = null;
			let queryCacheHit = false;

			if (requestedMode === 'lexical' || requestedMode === 'hybrid') {
				lexicalHits = this.bm25.search(query, {
					topK: candidateK,
					allowedAttKeys,
					blockTypes,
				});
			}

			if (requestedMode === 'vector' || requestedMode === 'hybrid') {
				if (this.vectorIndex.vectorCount === 0) {
					vectorFallbackReason = 'no-vectors-indexed';
				}
				else if (!this.embedder.isConfigured()) {
					vectorFallbackReason = 'embedding-api-not-configured';
				}
				else {
					try {
						const { model, dimensions } = this.config.embedding;
						let qVec = this.queryLru.get(model, dimensions, query);
						if (qVec) {
							queryCacheHit = true;
						}
						else {
							qVec = await this.embedder.embedQuery(query);
							this.queryLru.set(model, dimensions, query, qVec);
							this._schedulePersist();
						}
						vectorHits = this.vectorIndex.search(qVec, {
							topK: candidateK,
							allowedAttKeys,
							blockTypes,
						});
					}
					catch (err) {
						vectorFallbackReason = err?.message || String(err);
						Zotero.debug(`[zotero-mind-index] Vector search fallback: ${vectorFallbackReason}`);
					}
				}

				if (vectorFallbackReason && requestedMode === 'hybrid') {
					effectiveMode = 'lexical';
				}
			}

			const { rrfFuse, buildSnippet, groupByDocument } = root.ZoteroMindIndexCore.hybrid;
			let fused = [];
			if (effectiveMode === 'lexical') {
				fused = lexicalHits.slice(0, topK).map((h, idx) => ({
					...h,
					lexicalScore: h.score,
					lexicalRank: idx + 1,
					vectorScore: null,
					vectorRank: null,
					matchType: 'lexical',
				}));
			}
			else if (effectiveMode === 'vector') {
				fused = vectorHits.slice(0, topK).map((h, idx) => ({
					...h,
					lexicalScore: null,
					lexicalRank: null,
					vectorScore: h.score,
					vectorRank: idx + 1,
					matchedTerms: [],
					matchType: 'vector',
				}));
			}
			else {
				fused = rrfFuse(lexicalHits, vectorHits, {
					k: this.config.search.rrfK || 60,
					lexicalWeight: this.config.search.lexicalWeight ?? 0.45,
					vectorWeight: this.config.search.vectorWeight ?? 0.55,
					topK,
				});
			}

			const docCacheLocal = new Map();
			const enriched = [];
			for (const hit of fused) {
				const meta = this.manifest.docs[hit.attKey];
				if (!meta) continue;
				let docChunks = docCacheLocal.get(hit.attKey);
				if (!docChunks) {
					docChunks = await this._loadDocChunks(hit.attKey);
					docCacheLocal.set(hit.attKey, docChunks);
				}
				const chunk = docChunks?.chunks?.[hit.chunkIndex];
				if (!chunk) continue;

				const totalChunks = docChunks.chunks.length;
				const sourceKind = meta.sourceKind || getSourceKindFromKey(hit.attKey);

				const outHit = {
					chunkId: hit.chunkKey,
					chunkIndex: hit.chunkIndex,
					docKey: hit.attKey,
					sourceKind,
					attKey: meta.linkedAttKey || (sourceKind === 'attachment' ? hit.attKey : null),
					itemKey: meta.itemKey,
					title: meta.title,
					authors: meta.authors || [],
					year: meta.year || null,
					collections: meta.collections || [],
					tags: meta.tags || [],
					type: chunk.type || 'paragraph',
					sectionPath: chunk.sectionPath || [],
					page: chunk.page || 1,
					pageEnd: chunk.pageEnd || chunk.page || 1,
					rects: chunk.rects || [],
					score: Math.round(hit.score * 100000) / 100000,
					lexicalScore: hit.lexicalScore !== null ? Math.round(hit.lexicalScore * 1000) / 1000 : null,
					vectorScore: hit.vectorScore !== null ? Math.round(hit.vectorScore * 10000) / 10000 : null,
					matchType: hit.matchType,
					matchedTerms: hit.matchedTerms || [],
					snippet: buildSnippet(chunk.text, hit.matchedTerms, 240),
					text: includeText ? chunk.text : undefined,
					prevChunkIndex: hit.chunkIndex > 0 ? hit.chunkIndex - 1 : null,
					nextChunkIndex: hit.chunkIndex + 1 < totalChunks ? hit.chunkIndex + 1 : null,
				};

				// Attach rich cross-reference fields for annotations & notes -> original PDF passage & region!
				if (chunk.type === 'annotation') {
					outHit.annKey = chunk.annKey || null;
					outHit.annotationType = chunk.annotationType || 'highlight';
					outHit.annotationColor = chunk.annotationColor || '';
					outHit.comment = chunk.comment || '';
					outHit.quoteText = chunk.quoteText || '';
					outHit.linkedAttKey = chunk.linkedAttKey || meta.linkedAttKey || null;
					outHit.linkedChunkIndex = chunk.linkedChunkIndex ?? null;
					outHit.linkedOriginalSnippet = chunk.linkedOriginalSnippet || '';
				}
				else if (chunk.type === 'note') {
					outHit.noteKey = chunk.noteKey || null;
					outHit.linkedAttKey = chunk.linkedAttKey || meta.linkedAttKey || null;
					if (chunk.linkedAnnotationKeys?.length) {
						outHit.linkedAnnotationKeys = chunk.linkedAnnotationKeys;
					}
				}

				enriched.push(outHit);
			}

			return {
				query,
				requestedMode,
				effectiveMode,
				vectorFallbackReason,
				queryCacheHit,
				tookMs: Date.now() - t0,
				totalHits: enriched.length,
				hits: groupByDoc ? undefined : enriched,
				documents: groupByDoc ? groupByDocument(enriched, maxPerDoc) : undefined,
			};
		}

		listIndexedDocs({ status = null, sourceKind = null, limit = 500, offset = 0 } = {}) {
			const targetModel = this.config.embedding.model;
			const targetDim = this.config.embedding.dimensions;
			let list = Object.values(this.manifest.docs).map(d => {
				const vectorCurrent = Boolean(d.embedded && d.embedModel === targetModel && d.embedDim === targetDim);
				return {
					docKey: d.attKey,
					attKey: d.linkedAttKey || (d.sourceKind === 'attachment' ? d.attKey : d.attKey),
					sourceKind: d.sourceKind || getSourceKindFromKey(d.attKey),
					itemKey: d.itemKey,
					title: d.title,
					authors: d.authors || [],
					year: d.year || null,
					collections: d.collections || [],
					tags: d.tags || [],
					contentType: d.contentType,
					sourceHash: d.sourceHash || null,
					contentHash: d.contentHash || null,
					pageCount: d.pageCount || 0,
					chunkCount: d.chunkCount || 0,
					parser: d.parser || null,
					parsedAt: d.parsedAt || null,
					embedded: vectorCurrent,
					embedModel: d.embedModel || null,
					embedDim: d.embedDim || 0,
					embeddedAt: d.embeddedAt || null,
					lastError: d.lastError || null,
				};
			});

			if (sourceKind) list = list.filter(d => d.sourceKind === sourceKind);
			if (status === 'embedded') list = list.filter(d => d.embedded);
			else if (status === 'lexical') list = list.filter(d => !d.embedded && d.chunkCount > 0);
			else if (status === 'error') list = list.filter(d => Boolean(d.lastError));

			list.sort((a, b) => String(b.parsedAt || '').localeCompare(String(a.parsedAt || '')));
			const total = list.length;
			const slice = list.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, Math.min(1000, limit)));
			return { total, offset, limit, docs: slice };
		}

		async getDocumentChunks(key, options = {}) {
			const docKey = await this._resolveDocKey(key);
			if (!docKey) return null;
			const meta = this.manifest.docs[docKey];
			const docData = await this._loadDocChunks(docKey);
			if (!meta || !docData) return null;

			let chunks = docData.chunks || [];
			const totalChunks = chunks.length;

			if (Number.isInteger(options.chunkIndex) && options.chunkIndex >= 0) {
				const win = Math.max(0, Math.min(20, Number(options.window) || 0));
				const start = Math.max(0, options.chunkIndex - win);
				const end = Math.min(totalChunks, options.chunkIndex + win + 1);
				chunks = chunks.slice(start, end);
			}
			else {
				if (Number.isInteger(options.page) && options.page > 0) {
					chunks = chunks.filter(c => c.page <= options.page && (c.pageEnd || c.page) >= options.page);
				}
				if (options.type) {
					chunks = chunks.filter(c => c.type === options.type);
				}
				const offset = Math.max(0, Number(options.offset) || 0);
				const limit = Math.max(1, Math.min(500, Number(options.limit) || 100));
				chunks = chunks.slice(offset, offset + limit);
			}

			return {
				docKey,
				attKey: meta.linkedAttKey || docKey,
				sourceKind: meta.sourceKind || getSourceKindFromKey(docKey),
				itemKey: meta.itemKey,
				title: meta.title,
				authors: meta.authors || [],
				year: meta.year || null,
				pageCount: meta.pageCount || 0,
				totalChunks,
				chunks,
			};
		}

		async getDocumentOutline(key) {
			const docKey = await this._resolveDocKey(key);
			if (!docKey) return null;
			const meta = this.manifest.docs[docKey];
			const docData = await this._loadDocChunks(docKey);
			if (!meta || !docData) return null;
			return {
				docKey,
				attKey: meta.linkedAttKey || docKey,
				itemKey: meta.itemKey,
				title: meta.title,
				pageCount: docData.pageCount || meta.pageCount || 0,
				chunkCount: (docData.chunks || []).length,
				outline: docData.outline || [],
			};
		}

		async locateInReader({ annKey, attKey, itemKey, page, pageIndex } = {}) {
			// Direct jump to annotation highlight if annKey is provided!
			if (annKey) {
				const ann = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, annKey);
				if (ann && ann.parentItem) {
					const reader = await Zotero.Reader.open(ann.parentItem.id, { annotationID: ann.key });
					if (reader?._waitForReader) {
						await reader._waitForReader();
					}
					return {
						annKey: ann.key,
						attKey: ann.parentItem.key,
						itemKey: ann.parentItem.parentKey || ann.parentItem.key,
						location: { annotationID: ann.key },
					};
				}
			}

			let rawKey = attKey || itemKey;
			if (rawKey && String(rawKey).startsWith('ann:')) {
				rawKey = String(rawKey).slice('ann:'.length);
			}
			const targetDocKey = await this._resolveDocKey(rawKey);
			const meta = targetDocKey ? this.manifest.docs[targetDocKey] : null;
			const finalAttKey = meta?.linkedAttKey || (targetDocKey && !targetDocKey.includes(':') ? targetDocKey : rawKey);
			if (!finalAttKey) {
				throw new Error('Attachment not found');
			}
			const att = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, finalAttKey);
			if (!att) {
				throw new Error(`Zotero attachment not found: ${finalAttKey}`);
			}
			let location = undefined;
			if (typeof pageIndex === 'number' && Number.isFinite(pageIndex)) {
				location = { pageIndex: Math.max(0, Math.floor(pageIndex)) };
			}
			else if (page !== undefined && page !== null && page !== '') {
				const p = parseInt(page, 10);
				if (Number.isFinite(p) && p >= 1) {
					location = { pageIndex: p - 1 };
				}
			}
			const reader = await Zotero.Reader.open(att.id, location);
			if (reader && location) {
				await reader._initPromise;
				reader.navigate(location);
			}
			return {
				attKey: att.key,
				itemKey: att.parentKey || att.key,
				location: location || null,
			};
		}

		async testEmbedding(overrideConfig = null) {
			const cfg = overrideConfig && typeof overrideConfig === 'object'
				? { ...this.config.embedding, ...overrideConfig }
				: this.config.embedding;
			const tempClient = new root.ZoteroMindIndexModules.embedder.EmbeddingClient(cfg);
			try {
				return await tempClient.testConnection();
			}
			catch (err) {
				return {
					ok: false,
					error: err?.message || String(err),
				};
			}
		}

		generateToken() {
			const bytes = new Uint8Array(24);
			crypto.getRandomValues(bytes);
			return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
		}

		async updateConfig(nextConfig) {
			const prevPort = this.config.httpPort;
			const prevHttpEnabled = this.config.httpEnabled;
			const prevModel = this.config.embedding.model;
			const prevDim = this.config.embedding.dimensions;

			if (nextConfig.requireAuth && !nextConfig.authToken) {
				nextConfig.authToken = this.generateToken();
			}

			this.config = await this.storage.saveConfig(nextConfig);
			this.embedder.updateConfig(this.config.embedding);
			this.queue.setConcurrency(this.config.concurrency);

			let serverStatus = this.server.status;
			if (!this.config.httpEnabled) {
				await this.server.stop();
				serverStatus = this.server.status;
			}
			else if (!prevHttpEnabled || prevPort !== this.config.httpPort || !this.server.status.running) {
				serverStatus = await this.server.start(this.config.httpPort);
			}

			let vectorReloaded = false;
			if (prevModel !== this.config.embedding.model || prevDim !== this.config.embedding.dimensions) {
				this.vectorIndex.clear();
				const { decodeVectors } = root.ZoteroMindIndexCore.vector;
				for (const [docKey, meta] of Object.entries(this.manifest.docs)) {
					if (meta.embedded && meta.embedModel === this.config.embedding.model && meta.embedDim === this.config.embedding.dimensions) {
						try {
							const bytes = await this.storage.readDocVectors(docKey);
							if (bytes && bytes.byteLength > 0) {
								const decoded = decodeVectors(bytes, meta.embedDim);
								const types = Array.isArray(meta.chunkTypesRle)
									? decodeRleTypes(meta.chunkTypesRle)
									: (meta.chunkTypes || null);
								this.vectorIndex.upsertDocument(docKey, decoded.dim, decoded.data, types);
							}
						}
						catch (_) {}
					}
				}
				vectorReloaded = true;
			}

			this._notifyListeners();
			return {
				config: this.config,
				server: serverStatus,
				vectorReloaded,
			};
		}

		getSanitizedConfig() {
			const clone = JSON.parse(JSON.stringify(this.config));
			if (clone.embedding) {
				const k = clone.embedding.apiKey || '';
				clone.embedding.apiKeyConfigured = Boolean(k);
				clone.embedding.apiKeyMasked = k
					? (k.length > 8 ? `${k.slice(0, 4)}****${k.slice(-4)}` : '****')
					: '';
				delete clone.embedding.apiKey;
			}
			const tok = clone.authToken || '';
			clone.authTokenConfigured = Boolean(tok);
			delete clone.authToken;
			return clone;
		}

		async getStatus({ refreshLibraryCount = false } = {}) {
			if (refreshLibraryCount || (this._libraryCounts.attachments === 0 && this._libraryCounts.notes === 0)) {
				await this._refreshLibraryCount();
			}
			const docs = Object.values(this.manifest?.docs || {});
			const targetModel = this.config.embedding.model;
			const targetDim = this.config.embedding.dimensions;

			let parsedDocs = 0;
			let embeddedDocs = 0;
			let outdatedVectorDocs = 0;
			let errorDocs = 0;
			let totalChunks = 0;
			let annotationDocs = 0;
			let noteDocs = 0;

			for (const d of docs) {
				const kind = d.sourceKind || getSourceKindFromKey(d.attKey);
				if (kind === 'annotations') annotationDocs++;
				else if (kind === 'note') noteDocs++;

				if ((d.chunkCount || 0) > 0) {
					parsedDocs++;
					totalChunks += d.chunkCount;
				}
				if (d.embedded) {
					if (d.embedModel === targetModel && d.embedDim === targetDim) {
						embeddedDocs++;
					}
					else {
						outdatedVectorDocs++;
					}
				}
				if (d.lastError) errorDocs++;
			}

			return {
				version: this.version,
				initialized: this.initialized,
				dataDir: this.storage?.baseDir || null,
				server: this.server.status,
				embedding: {
					configured: this.embedder.isConfigured(),
					endpoint: this.config.embedding.endpoint,
					model: targetModel,
					dimensions: targetDim,
					batchSize: this.config.embedding.batchSize,
					minIntervalMs: this.config.embedding.minIntervalMs,
				},
				registry: {
					totalRecords: this.registry.records.size,
					metrics: { ...this.registry.metrics },
				},
				stats: {
					libraryAttachments: this._libraryCounts.attachments,
					libraryNotes: this._libraryCounts.notes,
					manifestDocs: docs.length,
					parsedDocs,
					embeddedDocs,
					annotationDocs,
					noteDocs,
					outdatedVectorDocs,
					errorDocs,
					totalChunks,
					bm25Chunks: this.bm25.size,
					bm25Vocab: this.bm25.vocabSize,
					vectorCount: this.vectorIndex.vectorCount,
					vectorMemoryMB: Math.round((this.vectorIndex.getMemoryBytes() / 1048576) * 100) / 100,
					queryCacheSize: this.queryLru.map.size,
					lastScanAt: this._lastScanAt,
				},
				queue: this.queue.getSnapshot(),
			};
		}
	}

	Zotero.MindIndex = new MindIndexController();
})(globalThis);
