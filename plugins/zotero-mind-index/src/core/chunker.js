/* global module */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindIndexCore = root.ZoteroMindIndexCore || {});

	const DEFAULT_OPTIONS = {
		targetChars: 520,
		maxChars: 920,
		minChars: 80,
		overlapChars: 80,
		maxTableChars: 1300,
		maxRectsPerChunk: 24,
	};

	function cleanWhitespace(str) {
		if (!str) return '';
		return String(str)
			.replace(/\r\n/g, '\n')
			.replace(/[ \t\f\v]+/g, ' ')
			.replace(/\n{3,}/g, '\n\n')
			.trim();
	}

	function extractInlineText(nodes) {
		if (!Array.isArray(nodes)) return '';
		const parts = [];
		for (const node of nodes) {
			if (!node) continue;
			if (typeof node.text === 'string') {
				parts.push(node.text);
			}
			else if (Array.isArray(node.content)) {
				parts.push(extractBlockPlainText(node));
			}
		}
		return cleanWhitespace(parts.join(''));
	}

	function extractBlockPlainText(block) {
		if (!block) return '';
		if (typeof block.text === 'string') {
			return cleanWhitespace(block.text);
		}
		if (!Array.isArray(block.content)) {
			return '';
		}
		if (block.type === 'list') {
			const lines = [];
			let idx = Number.isInteger(block.startIndex) ? block.startIndex : 1;
			for (const item of block.content) {
				const txt = extractBlockPlainText(item);
				if (!txt) continue;
				const prefix = block.ordered ? `${idx++}. ` : '- ';
				lines.push(prefix + txt);
			}
			return lines.join('\n');
		}
		if (block.type === 'listitem') {
			return extractInlineText(block.content);
		}
		if (block.type === 'blockquote') {
			const inner = block.content.map(extractBlockPlainText).filter(Boolean).join('\n');
			return inner ? inner.split('\n').map(l => `> ${l}`).join('\n') : '';
		}
		if (block.type === 'table') {
			const serialized = serializeTableBlock(block);
			return serialized.markdown;
		}
		return extractInlineText(block.content);
	}

	function escapeMdCell(str) {
		return cleanWhitespace(str).replace(/\|/g, '\\|').replace(/\n+/g, ' ');
	}

	function serializeTableBlock(tableBlock) {
		const content = tableBlock?.content;
		if (!Array.isArray(content) || content.length === 0) {
			return { markdown: '', headers: '', rows: [] };
		}
		// Simple flat table fallback (TextNode[])
		if (typeof content[0]?.text === 'string') {
			const text = extractInlineText(content);
			return { markdown: text, headers: '', rows: text ? [[text]] : [] };
		}

		// Structured TableRowNode[] -> TableCellNode[]
		const parsedRows = [];
		const headerRowIndices = [];

		for (let r = 0; r < content.length; r++) {
			const rowNode = content[r];
			if (!rowNode || !Array.isArray(rowNode.content)) continue;
			const cells = [];
			let allHeaders = true;
			let anyHeader = false;
			for (const cell of rowNode.content) {
				const cellText = escapeMdCell(extractBlockPlainText(cell));
				const span = Math.max(1, Number(cell?.colspan) || 1);
				cells.push(cellText);
				for (let s = 1; s < span; s++) {
					cells.push('');
				}
				if (cell?.header) anyHeader = true;
				else allHeaders = false;
			}
			if (cells.some(c => c.length > 0)) {
				if (anyHeader && (allHeaders || r === 0)) {
					headerRowIndices.push(parsedRows.length);
				}
				parsedRows.push(cells);
			}
		}

		if (parsedRows.length === 0) {
			return { markdown: '', headers: '', rows: [] };
		}

		const colCount = Math.max(...parsedRows.map(r => r.length));
		const normRows = parsedRows.map(r => {
			const copy = r.slice();
			while (copy.length < colCount) copy.push('');
			return copy;
		});

		const headerRow = normRows[0];
		const dataRows = normRows.slice(1);
		const sepRow = new Array(colCount).fill('---');

		const formatRow = cells => `| ${cells.join(' | ')} |`;
		const lines = [formatRow(headerRow), formatRow(sepRow)];
		for (const row of dataRows) {
			lines.push(formatRow(row));
		}

		return {
			markdown: lines.join('\n'),
			headers: headerRow.filter(Boolean).join(' '),
			headerLine: formatRow(headerRow),
			sepLine: formatRow(sepRow),
			dataLines: dataRows.map(formatRow),
			rows: normRows,
		};
	}

	function flattenOutline(items, ancestors, out) {
		if (!Array.isArray(items)) return;
		for (const item of items) {
			if (!item) continue;
			const title = cleanWhitespace(item.title || '');
			const path = title ? [...ancestors, title] : ancestors.slice();
			const blockIndex = Array.isArray(item.ref) && Number.isInteger(item.ref[0])
				? item.ref[0]
				: null;
			if (blockIndex !== null && blockIndex >= 0 && path.length > 0) {
				out.push({ blockIndex, path });
			}
			if (Array.isArray(item.children) && item.children.length > 0) {
				flattenOutline(item.children, path, out);
			}
		}
	}

	function buildPageLookup(pages) {
		// Maps top-level blockIndex -> 1-based page number from catalog.pages[*].contentRange
		const ranges = [];
		if (!Array.isArray(pages)) return ranges;
		for (let i = 0; i < pages.length; i++) {
			const cr = pages[i]?.contentRange;
			if (!Array.isArray(cr) || cr.length < 2) continue;
			const start = Array.isArray(cr[0]) ? cr[0][0] : null;
			const end = Array.isArray(cr[1]) ? cr[1][0] : null;
			if (Number.isInteger(start) && Number.isInteger(end) && end >= start) {
				ranges.push({
					pageIndex: i,
					page: i + 1,
					label: pages[i]?.label || String(i + 1),
					start,
					end,
				});
			}
		}
		return ranges;
	}

	function findPageForBlock(blockIndex, block, pageRanges) {
		const rects = collectRects(block);
		if (rects.length > 0) {
			return rects[0][0] + 1;
		}
		for (const r of pageRanges) {
			if (blockIndex >= r.start && blockIndex <= r.end) {
				return r.page;
			}
		}
		return 1;
	}

	function collectRects(block, acc = [], limit = 24) {
		if (!block || acc.length >= limit) return acc;
		const pageRects = block?.anchor?.pageRects;
		if (Array.isArray(pageRects)) {
			for (const pr of pageRects) {
				if (acc.length >= limit) break;
				if (Array.isArray(pr) && pr.length >= 5 && Number.isFinite(pr[0])) {
					acc.push([
						Math.trunc(pr[0]),
						Math.round(pr[1] * 10) / 10,
						Math.round(pr[2] * 10) / 10,
						Math.round(pr[3] * 10) / 10,
						Math.round(pr[4] * 10) / 10,
					]);
				}
			}
		}
		if (Array.isArray(block.content) && acc.length < limit) {
			for (const child of block.content) {
				if (acc.length >= limit) break;
				if (child && typeof child === 'object' && child.anchor?.pageRects) {
					collectRects(child, acc, limit);
				}
			}
		}
		return acc;
	}

	function splitLongText(text, maxChars, overlapChars) {
		if (text.length <= maxChars) return [text];
		// Split by sentence boundaries first
		const sentences = text.match(/[^。！？.!?\n]+[。！？.!?\n]*/g) || [text];
		const parts = [];
		let cur = '';
		for (const rawSent of sentences) {
			const sent = rawSent.trim();
			if (!sent) continue;
			if (sent.length > maxChars) {
				if (cur) {
					parts.push(cur.trim());
					cur = '';
				}
				const step = Math.max(1, maxChars - overlapChars);
				for (let i = 0; i < sent.length; i += step) {
					const slice = sent.slice(i, i + maxChars).trim();
					if (slice) parts.push(slice);
					if (i + maxChars >= sent.length) break;
				}
				continue;
			}
			if (cur.length + sent.length + 1 > maxChars && cur.length > 0) {
				parts.push(cur.trim());
				const tail = overlapChars > 0 ? cur.slice(-overlapChars).trim() : '';
				cur = tail ? `${tail} ${sent}` : sent;
			}
			else {
				cur = cur ? `${cur} ${sent}` : sent;
			}
		}
		if (cur.trim()) parts.push(cur.trim());
		return parts;
	}

	function normalizeBlockType(sdtType) {
		switch (sdtType) {
			case 'table': return 'table';
			case 'list': return 'list';
			case 'preformatted': return 'code';
			case 'math': return 'math';
			case 'blockquote': return 'blockquote';
			case 'caption': return 'caption';
			case 'heading': return 'heading';
			default: return 'paragraph';
		}
	}

	function buildEmbedText(docMeta, chunk) {
		const headerParts = [];
		if (docMeta?.title) {
			headerParts.push(`标题：${docMeta.title}`);
		}
		if (chunk.sectionPath && chunk.sectionPath.length > 0) {
			headerParts.push(`章节：${chunk.sectionPath.join(' > ')}`);
		}
		if (chunk.type && chunk.type !== 'paragraph') {
			headerParts.push(`类型：${chunk.type}`);
		}
		return headerParts.length > 0
			? `${headerParts.join(' | ')}\n${chunk.text}`
			: chunk.text;
	}

	function chunkSDT(sdt, docMeta = {}, options = {}) {
		const opts = { ...DEFAULT_OPTIONS, ...options };
		const content = Array.isArray(sdt?.content) ? sdt.content : [];
		const outlineEntries = [];
		flattenOutline(sdt?.catalog?.outline, [], outlineEntries);
		outlineEntries.sort((a, b) => a.blockIndex - b.blockIndex);
		const pageRanges = buildPageLookup(sdt?.catalog?.pages);

		const chunks = [];
		let outlineCursor = 0;
		let currentSection = [];

		// Accumulator for merging short consecutive prose blocks within the same section
		let buffer = null;

		const flushBuffer = () => {
			if (!buffer || !buffer.texts.length) {
				buffer = null;
				return;
			}
			const combined = buffer.texts.join('\n\n').trim();
			if (!combined) {
				buffer = null;
				return;
			}
			const segments = splitLongText(combined, opts.maxChars, opts.overlapChars);
			for (let s = 0; s < segments.length; s++) {
				const seg = segments[s];
				const chunkIndex = chunks.length;
				const chunk = {
					chunkIndex,
					type: buffer.type,
					sectionPath: buffer.sectionPath.slice(),
					page: buffer.page,
					pageEnd: buffer.pageEnd,
					rects: buffer.rects.slice(0, opts.maxRectsPerChunk),
					tableHeaders: '',
					text: seg,
				};
				chunk.embedText = buildEmbedText(docMeta, chunk);
				chunks.push(chunk);
			}
			buffer = null;
		};

		for (let i = 0; i < content.length; i++) {
			const block = content[i];
			if (!block || block.flowClass === 'excluded') continue;

			// Advance outline cursor to latest heading <= i
			while (outlineCursor < outlineEntries.length && outlineEntries[outlineCursor].blockIndex <= i) {
				currentSection = outlineEntries[outlineCursor].path;
				outlineCursor++;
			}

			if (block.type === 'heading') {
				const headingText = extractBlockPlainText(block);
				flushBuffer();
				if (headingText) {
					// If outline didn't already set this heading, use it as active section
					const lastOutline = currentSection[currentSection.length - 1];
					if (lastOutline !== headingText) {
						if (currentSection.length === 0) {
							currentSection = [headingText];
						}
						else {
							currentSection = [...currentSection.slice(0, -1), headingText];
						}
					}
				}
				continue;
			}

			const page = findPageForBlock(i, block, pageRanges);
			const rects = collectRects(block, [], opts.maxRectsPerChunk);

			// Tables always become dedicated table chunks (split by rows with repeated headers if oversized)
			if (block.type === 'table') {
				flushBuffer();
				const serialized = serializeTableBlock(block);
				if (!serialized.markdown) continue;

				if (serialized.markdown.length <= opts.maxTableChars || !serialized.dataLines?.length) {
					const chunk = {
						chunkIndex: chunks.length,
						type: 'table',
						sectionPath: currentSection.slice(),
						page,
						pageEnd: page,
						rects,
						tableHeaders: serialized.headers || '',
						text: serialized.markdown,
					};
					chunk.embedText = buildEmbedText(docMeta, chunk);
					chunks.push(chunk);
				}
				else {
					const prefix = `${serialized.headerLine}\n${serialized.sepLine}`;
					let partLines = [prefix];
					let partLen = prefix.length;
					for (const line of serialized.dataLines) {
						if (partLines.length > 1 && partLen + line.length + 1 > opts.maxTableChars) {
							const chunk = {
								chunkIndex: chunks.length,
								type: 'table',
								sectionPath: currentSection.slice(),
								page,
								pageEnd: page,
								rects,
								tableHeaders: serialized.headers || '',
								text: partLines.join('\n'),
							};
							chunk.embedText = buildEmbedText(docMeta, chunk);
							chunks.push(chunk);
							partLines = [prefix, line];
							partLen = prefix.length + line.length + 1;
						}
						else {
							partLines.push(line);
							partLen += line.length + 1;
						}
					}
					if (partLines.length > 1) {
						const chunk = {
							chunkIndex: chunks.length,
							type: 'table',
							sectionPath: currentSection.slice(),
							page,
							pageEnd: page,
							rects,
							tableHeaders: serialized.headers || '',
							text: partLines.join('\n'),
						};
						chunk.embedText = buildEmbedText(docMeta, chunk);
						chunks.push(chunk);
					}
				}
				continue;
			}

			const text = extractBlockPlainText(block);
			if (!text) continue;
			const normType = normalizeBlockType(block.type);

			// Code & math blocks stay standalone unless tiny
			if ((normType === 'code' || normType === 'math') && text.length >= opts.minChars) {
				flushBuffer();
				const parts = splitLongText(text, opts.maxChars, opts.overlapChars);
				for (const seg of parts) {
					const chunk = {
						chunkIndex: chunks.length,
						type: normType,
						sectionPath: currentSection.slice(),
						page,
						pageEnd: page,
						rects,
						tableHeaders: '',
						text: seg,
					};
					chunk.embedText = buildEmbedText(docMeta, chunk);
					chunks.push(chunk);
				}
				continue;
			}

			// Merge consecutive prose/list/caption blocks inside the same section up to targetChars
			const sectionKey = currentSection.join('\u0000');
			if (buffer && buffer.sectionKey !== sectionKey) {
				flushBuffer();
			}
			if (buffer && buffer.charCount + text.length + 2 > opts.targetChars && buffer.charCount >= opts.minChars) {
				flushBuffer();
			}
			if (!buffer) {
				buffer = {
					type: normType,
					sectionPath: currentSection.slice(),
					sectionKey,
					page,
					pageEnd: page,
					rects: rects.slice(),
					texts: [text],
					charCount: text.length,
				};
			}
			else {
				buffer.texts.push(text);
				buffer.charCount += text.length + 2;
				buffer.pageEnd = Math.max(buffer.pageEnd, page);
				if (buffer.rects.length < opts.maxRectsPerChunk && rects.length > 0) {
					for (const r of rects) {
						if (buffer.rects.length >= opts.maxRectsPerChunk) break;
						buffer.rects.push(r);
					}
				}
			}
		}

		flushBuffer();

		// Extract clean simplified outline for API consumers
		const outline = outlineEntries.map(e => ({
			title: e.path[e.path.length - 1],
			path: e.path,
			blockIndex: e.blockIndex,
		}));

		return {
			chunks,
			outline,
			pageCount: Array.isArray(sdt?.catalog?.pages) ? sdt.catalog.pages.length : 0,
		};
	}

	function chunkPlainText(plainText, docMeta = {}, options = {}) {
		const opts = { ...DEFAULT_OPTIONS, ...options };
		if (!plainText || typeof plainText !== 'string') {
			return { chunks: [], outline: [], pageCount: 0 };
		}
		const rawPages = plainText.split('\f');
		const chunks = [];

		for (let p = 0; p < rawPages.length; p++) {
			const pageText = cleanWhitespace(rawPages[p]);
			if (!pageText) continue;
			const paragraphs = pageText.split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
			let acc = '';
			const flushAcc = () => {
				if (!acc.trim()) return;
				const segs = splitLongText(acc.trim(), opts.maxChars, opts.overlapChars);
				for (const seg of segs) {
					const chunk = {
						chunkIndex: chunks.length,
						type: 'paragraph',
						sectionPath: [],
						page: p + 1,
						pageEnd: p + 1,
						rects: [],
						tableHeaders: '',
						text: seg,
					};
					chunk.embedText = buildEmbedText(docMeta, chunk);
					chunks.push(chunk);
				}
				acc = '';
			};

			for (const para of paragraphs) {
				if (acc.length + para.length + 2 > opts.targetChars && acc.length >= opts.minChars) {
					flushAcc();
				}
				acc = acc ? `${acc}\n\n${para}` : para;
			}
			flushAcc();
		}

		return {
			chunks,
			outline: [],
			pageCount: rawPages.length,
		};
	}

	const api = {
		chunkSDT,
		chunkPlainText,
		serializeTableBlock,
		buildEmbedText,
	};

	ns.chunker = api;
	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(globalThis);
