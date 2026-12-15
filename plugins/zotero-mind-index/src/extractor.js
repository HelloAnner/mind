/* global Zotero, IOUtils */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexModules = root.ZoteroMindIndexModules || {});

	function isSupportedAttachment(item, fileTypes = null) {
		if (!item || !item.isAttachment || !item.isAttachment()) return false;
		if (item.deleted) return false;
		const allowPdf = fileTypes ? Boolean(fileTypes.pdf) : true;
		const allowEpub = fileTypes ? Boolean(fileTypes.epub) : false;
		const allowSnapshot = fileTypes ? Boolean(fileTypes.snapshot) : false;
		return Boolean(
			(allowPdf && item.isPDFAttachment && item.isPDFAttachment())
			|| (allowEpub && item.isEPUBAttachment && item.isEPUBAttachment())
			|| (allowSnapshot && item.isSnapshotAttachment && item.isSnapshotAttachment())
		);
	}

	function extractYear(dateStr) {
		if (!dateStr) return null;
		const m = String(dateStr).match(/\b(19\d{2}|20\d{2})\b/);
		return m ? parseInt(m[1], 10) : null;
	}

	async function buildAttachmentMeta(attachment) {
		const attKey = attachment.key;
		let parentItem = null;
		if (attachment.parentID) {
			try {
				parentItem = await Zotero.Items.getAsync(attachment.parentID);
			}
			catch (_) {
				parentItem = null;
			}
		}
		const metaSource = parentItem || attachment;

		const title = (metaSource.getField && metaSource.getField('title'))
			|| attachment.getField('title')
			|| attachment.attachmentFilename
			|| attKey;

		let authors = [];
		if (metaSource.getCreators) {
			authors = metaSource.getCreators().map(c => {
				if (c.fieldMode === 1 && c.lastName) return c.lastName;
				return [c.firstName, c.lastName].filter(Boolean).join(' ').trim();
			}).filter(Boolean);
		}

		let year = null;
		try {
			year = extractYear(metaSource.getField('year') || metaSource.getField('date'));
		}
		catch (_) {}

		const collectionKeys = [];
		const collectionNames = [];
		try {
			const colIDs = metaSource.getCollections ? metaSource.getCollections() : [];
			for (const cid of colIDs) {
				const col = Zotero.Collections.get(cid);
				if (col) {
					collectionKeys.push(col.key);
					collectionNames.push(col.name);
				}
			}
		}
		catch (_) {}

		const tags = [];
		try {
			const rawTags = metaSource.getTags ? metaSource.getTags() : [];
			for (const t of rawTags) {
				if (t?.tag) tags.push(t.tag);
			}
		}
		catch (_) {}

		let filePath = null;
		let mtimeMs = 0;
		let fileSize = 0;
		try {
			filePath = await attachment.getFilePathAsync();
			if (filePath) {
				const stat = await IOUtils.stat(filePath);
				mtimeMs = stat.lastModified || 0;
				fileSize = stat.size || 0;
			}
		}
		catch (_) {}

		let sourceHash = null;
		try {
			sourceHash = await attachment.attachmentHash;
		}
		catch (_) {}

		if (!sourceHash && filePath) {
			sourceHash = `mtime:${mtimeMs}:size:${fileSize}`;
		}

		return {
			attKey,
			attID: attachment.id,
			itemKey: parentItem ? parentItem.key : attKey,
			libraryID: attachment.libraryID,
			title: String(title || attKey).trim(),
			authors,
			year,
			collections: collectionNames,
			collectionKeys,
			tags,
			contentType: attachment.attachmentContentType || '',
			filename: attachment.attachmentFilename || '',
			filePath,
			fileSize,
			mtimeMs,
			sourceHash,
		};
	}

	async function extractStructuredChunks(attachment, docMeta) {
		const coreChunker = root.ZoteroMindIndexCore?.chunker;
		if (!coreChunker) {
			throw new Error('Core chunker module not loaded');
		}

		// 1. Primary path: Zotero built-in SDT (Structured Document Text)
		if (Zotero.SDT && typeof Zotero.SDT.getReader === 'function') {
			try {
				const reader = await Zotero.SDT.getReader(attachment.id, { isPriority: false });
				if (reader && typeof reader.materialize === 'function') {
					const sdt = await reader.materialize();
					const res = coreChunker.chunkSDT(sdt, docMeta);
					if (res.chunks && res.chunks.length > 0) {
						return {
							parser: 'zotero-sdt',
							chunks: res.chunks,
							outline: res.outline,
							pageCount: res.pageCount,
						};
					}
				}
			}
			catch (e) {
				Zotero.debug(`[zotero-mind-index] SDT extraction fallback for ${attachment.key}: ${e.message}`);
			}
		}

		// 2. Fallback path: Zotero.Fulltext cache file
		let rawText = '';
		try {
			let cacheFile = Zotero.Fulltext.getItemCacheFile(attachment);
			if (!cacheFile || !(await IOUtils.exists(cacheFile.path))) {
				await Zotero.Fulltext.indexItems([attachment.id], { force: false });
				cacheFile = Zotero.Fulltext.getItemCacheFile(attachment);
			}
			if (cacheFile && (await IOUtils.exists(cacheFile.path))) {
				rawText = await IOUtils.readUTF8(cacheFile.path);
			}
		}
		catch (e) {
			Zotero.debug(`[zotero-mind-index] Fulltext fallback error for ${attachment.key}: ${e.message}`);
		}

		if (rawText && rawText.trim().length > 0) {
			const res = coreChunker.chunkPlainText(rawText, docMeta);
			return {
				parser: 'zotero-fulltext',
				chunks: res.chunks,
				outline: res.outline,
				pageCount: res.pageCount,
			};
		}

		return {
			parser: 'empty',
			chunks: [],
			outline: [],
			pageCount: 0,
		};
	}

	function htmlToStructuredText(html) {
		if (!html) return '';
		let s = String(html);
		// Preserve heading & block structure before stripping tags
		s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, inner) => `\n\n${'#'.repeat(Number(lvl))} ${inner}\n\n`);
		s = s.replace(/<li[^>]*>/gi, '\n- ');
		s = s.replace(/<\/(p|div|li|blockquote|tr|pre)>/gi, '\n');
		s = s.replace(/<br\s*\/?>/gi, '\n');
		s = s.replace(/<td[^>]*>/gi, ' | ');
		s = s.replace(/<[^>]+>/g, '');
		// Decode common HTML entities
		s = s.replace(/&nbsp;/g, ' ')
			.replace(/&amp;/g, '&')
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
		return s.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
	}

	function rectsOverlapArea(r1, r2) {
		// r = [x1, y1, x2, y2]
		const ix1 = Math.max(r1[0], r2[0]);
		const iy1 = Math.max(r1[1], r2[1]);
		const ix2 = Math.min(r1[2], r2[2]);
		const iy2 = Math.min(r1[3], r2[3]);
		if (ix2 <= ix1 || iy2 <= iy1) return 0;
		return (ix2 - ix1) * (iy2 - iy1);
	}

	function matchAnnotationToPdfChunk(page, annRects, quoteText, pdfChunks) {
		if (!Array.isArray(pdfChunks) || pdfChunks.length === 0) return null;
		const normQuote = String(quoteText || '').replace(/\s+/g, '').toLowerCase();
		let best = null;
		let bestScore = 0;

		for (const chunk of pdfChunks) {
			const cPage = chunk.page || 1;
			const cPageEnd = chunk.pageEnd || cPage;
			const onPage = page >= cPage && page <= cPageEnd;
			let score = 0;

			// 1. Exact/substring quote text match (strongest signal)
			if (normQuote.length >= 6) {
				const normChunk = String(chunk.text || '').replace(/\s+/g, '').toLowerCase();
				if (normChunk.includes(normQuote)) {
					score += 100;
				}
				else {
					const probe = normQuote.slice(0, Math.min(24, normQuote.length));
					if (probe.length >= 6 && normChunk.includes(probe)) {
						score += 65;
					}
				}
			}

			// 2. Spatial PDF bounding-box overlap on the same page
			if (onPage) {
				score += 5;
				if (Array.isArray(annRects) && annRects.length > 0 && Array.isArray(chunk.rects) && chunk.rects.length > 0) {
					let overlap = 0;
					for (const ar of annRects) {
						// ar is [pageIndex, x1, y1, x2, y2]
						const aBox = ar.length >= 5 ? [ar[1], ar[2], ar[3], ar[4]] : ar;
						for (const cr of chunk.rects) {
							if (cr.length >= 5 && cr[0] !== page - 1) continue;
							const cBox = cr.length >= 5 ? [cr[1], cr[2], cr[3], cr[4]] : cr;
							overlap += rectsOverlapArea(aBox, cBox);
						}
					}
					if (overlap > 0) {
						score += Math.min(50, 20 + Math.log10(overlap + 1) * 10);
					}
				}
			}

			if (score > bestScore) {
				bestScore = score;
				best = chunk;
			}
		}

		if (!best || bestScore < 5) return null;
		return {
			linkedChunkIndex: best.chunkIndex,
			linkedSectionPath: Array.isArray(best.sectionPath) ? best.sectionPath : [],
			linkedOriginalSnippet: String(best.text || '').slice(0, 320),
		};
	}

	async function extractAnnotationsForAttachment(attachment, docMeta, pdfChunks = []) {
		const rawAnns = attachment.getAnnotations ? attachment.getAnnotations() : [];
		const activeAnns = rawAnns.filter(a => a && !a.deleted);
		if (activeAnns.length === 0) {
			return { chunks: [], sourceHash: null, count: 0 };
		}

		const hashMod = root.ZoteroMindIndexCore?.hash;
		const chunks = [];
		const sigParts = [];

		for (const ann of activeAnns) {
			const annKey = ann.key;
			const annType = ann.annotationType || 'highlight';
			const quoteText = String(ann.annotationText || '').trim();
			const comment = String(ann.annotationComment || '').trim();
			const color = ann.annotationColor || '';
			const pageLabel = ann.annotationPageLabel || '';

			let pageIndex = 0;
			let rects = [];
			try {
				const pos = ann.annotationPosition ? JSON.parse(ann.annotationPosition) : null;
				if (pos && Number.isFinite(pos.pageIndex)) {
					pageIndex = Math.max(0, Math.trunc(pos.pageIndex));
				}
				if (pos && Array.isArray(pos.rects)) {
					rects = pos.rects
						.filter(r => Array.isArray(r) && r.length >= 4)
						.slice(0, 20)
						.map(r => [
							pageIndex,
							Math.round(r[0] * 10) / 10,
							Math.round(r[1] * 10) / 10,
							Math.round(r[2] * 10) / 10,
							Math.round(r[3] * 10) / 10,
						]);
				}
			}
			catch (_) {}

			const page = pageIndex + 1;
			const tags = ann.getTags ? ann.getTags().map(t => t.tag).filter(Boolean) : [];
			if (!quoteText && !comment) continue;

			const link = matchAnnotationToPdfChunk(page, rects, quoteText, pdfChunks);
			const textParts = [];
			if (comment) textParts.push(`批注与思考：${comment}`);
			if (quoteText) textParts.push(`原文摘录：${quoteText}`);
			if (tags.length > 0) textParts.push(`标签：${tags.join(', ')}`);
			const text = textParts.join('\n');

			sigParts.push(`${annKey}:${ann.dateModified || ''}:${quoteText}:${comment}:${color}:${page}:${tags.join(',')}`);

			chunks.push({
				chunkIndex: chunks.length,
				type: 'annotation',
				annKey,
				annotationType: annType,
				annotationColor: color,
				pageLabel,
				comment,
				quoteText,
				annotationTags: tags,
				sectionPath: link?.linkedSectionPath || [],
				page,
				pageEnd: page,
				rects,
				tableHeaders: '',
				linkedAttKey: attachment.key,
				linkedChunkIndex: link ? link.linkedChunkIndex : null,
				linkedOriginalSnippet: link ? link.linkedOriginalSnippet : '',
				text,
			});
		}

		sigParts.sort();
		const sourceHash = hashMod ? hashMod.shortHash(sigParts.join('\n')) : String(sigParts.join('\n').length);
		return {
			chunks,
			sourceHash,
			count: chunks.length,
		};
	}

	async function buildNoteMeta(noteItem) {
		const noteKey = noteItem.key;
		let parentItem = null;
		let linkedAttKey = null;
		if (noteItem.parentID) {
			try {
				parentItem = await Zotero.Items.getAsync(noteItem.parentID);
				if (parentItem && parentItem.getAttachments) {
					const attIDs = parentItem.getAttachments();
					for (const aid of attIDs) {
						const att = await Zotero.Items.getAsync(aid);
						if (att && !att.deleted && att.isPDFAttachment && att.isPDFAttachment()) {
							linkedAttKey = att.key;
							break;
						}
					}
				}
			}
			catch (_) {}
		}

		const metaSource = parentItem || noteItem;
		const noteTitle = (noteItem.getNoteTitle && noteItem.getNoteTitle()) || '';
		const parentTitle = (parentItem?.getField && parentItem.getField('title')) || '';
		const title = parentTitle && noteTitle && noteTitle !== parentTitle
			? `${parentTitle} — 笔记：${noteTitle}`
			: (noteTitle || parentTitle || `笔记 ${noteKey}`);

		let authors = [];
		if (metaSource.getCreators) {
			authors = metaSource.getCreators().map(c => {
				if (c.fieldMode === 1 && c.lastName) return c.lastName;
				return [c.firstName, c.lastName].filter(Boolean).join(' ').trim();
			}).filter(Boolean);
		}

		let year = null;
		try {
			year = extractYear(metaSource.getField('year') || metaSource.getField('date'));
		}
		catch (_) {}

		const collectionKeys = [];
		const collectionNames = [];
		try {
			const colIDs = metaSource.getCollections ? metaSource.getCollections() : [];
			for (const cid of colIDs) {
				const col = Zotero.Collections.get(cid);
				if (col) {
					collectionKeys.push(col.key);
					collectionNames.push(col.name);
				}
			}
		}
		catch (_) {}

		const tags = [];
		try {
			const noteTags = noteItem.getTags ? noteItem.getTags().map(t => t.tag) : [];
			const parentTags = parentItem?.getTags ? parentItem.getTags().map(t => t.tag) : [];
			for (const t of new Set([...noteTags, ...parentTags])) {
				if (t) tags.push(t);
			}
		}
		catch (_) {}

		const rawHtml = (noteItem.getNote && noteItem.getNote()) || '';
		const hashMod = root.ZoteroMindIndexCore?.hash;
		const sourceHash = hashMod ? hashMod.shortHash(rawHtml) : `${rawHtml.length}:${noteItem.dateModified || ''}`;

		return {
			docKey: `note:${noteKey}`,
			sourceKind: 'note',
			noteKey,
			noteID: noteItem.id,
			itemKey: parentItem ? parentItem.key : noteKey,
			linkedAttKey,
			libraryID: noteItem.libraryID,
			title: String(title).trim(),
			noteTitle: String(noteTitle).trim(),
			authors,
			year,
			collections: collectionNames,
			collectionKeys,
			tags,
			contentType: 'text/html+zotero-note',
			sourceHash,
			rawHtml,
			mtimeMs: noteItem.dateModified ? Date.parse(noteItem.dateModified) || 0 : 0,
		};
	}

	function extractNoteChunks(noteMeta) {
		const coreChunker = root.ZoteroMindIndexCore?.chunker;
		const plain = htmlToStructuredText(noteMeta.rawHtml);
		if (!plain) {
			return { parser: 'empty', chunks: [], outline: [], pageCount: 1 };
		}

		// Extract embedded Zotero annotation references (data-annotation="...") if present
		const linkedAnnKeys = [];
		const annAttrRe = /data-annotation="([^"]+)"/g;
		let m;
		while ((m = annAttrRe.exec(noteMeta.rawHtml)) !== null) {
			try {
				const parsed = JSON.parse(decodeURIComponent(m[1]));
				if (parsed?.annotationKey) linkedAnnKeys.push(parsed.annotationKey);
			}
			catch (_) {}
		}

		const res = coreChunker.chunkPlainText(plain, noteMeta, { targetChars: 520, maxChars: 920 });
		const chunks = res.chunks.map(c => ({
			...c,
			type: 'note',
			noteKey: noteMeta.noteKey,
			linkedAttKey: noteMeta.linkedAttKey || null,
			linkedAnnotationKeys: linkedAnnKeys.length > 0 ? Array.from(new Set(linkedAnnKeys)) : undefined,
			sectionPath: noteMeta.noteTitle ? [noteMeta.noteTitle] : [],
		}));

		return {
			parser: 'zotero-note',
			chunks,
			outline: noteMeta.noteTitle ? [{ title: noteMeta.noteTitle, path: [noteMeta.noteTitle], blockIndex: 0 }] : [],
			pageCount: 1,
		};
	}

	async function listLibraryAttachments(libraryID = null, fileTypes = null) {
		const targetLibID = libraryID || Zotero.Libraries.userLibraryID;
		const s = new Zotero.Search({ libraryID: targetLibID });
		s.addCondition('deleted', 'false');
		s.addCondition('itemType', 'is', 'attachment');
		const ids = await s.search();
		const items = await Zotero.Items.getAsync(ids);
		return items.filter(item => isSupportedAttachment(item, fileTypes));
	}

	async function listLibraryNotes(libraryID = null) {
		const targetLibID = libraryID || Zotero.Libraries.userLibraryID;
		const s = new Zotero.Search({ libraryID: targetLibID });
		s.addCondition('deleted', 'false');
		s.addCondition('itemType', 'is', 'note');
		const ids = await s.search();
		const items = await Zotero.Items.getAsync(ids);
		return items.filter(item => item && !item.deleted && item.isNote && item.isNote());
	}

	ns.extractor = {
		isSupportedAttachment,
		buildAttachmentMeta,
		extractStructuredChunks,
		extractAnnotationsForAttachment,
		matchAnnotationToPdfChunk,
		buildNoteMeta,
		extractNoteChunks,
		htmlToStructuredText,
		listLibraryAttachments,
		listLibraryNotes,
	};
})(globalThis);
