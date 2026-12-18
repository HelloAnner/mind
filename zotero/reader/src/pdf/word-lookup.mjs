const HIT_PADDING_PT = 3.2;
const MAX_SENTENCE_BACK_CHARS = 360;
const MAX_SENTENCE_FWD_CHARS = 420;
const MAX_SENTENCE_LENGTH = 500;

const CONTINUATION_END_WORDS = new Set([
	'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'for', 'yet', 'so',
	'of', 'to', 'in', 'on', 'at', 'by', 'with', 'from', 'as', 'into',
	'onto', 'upon', 'about', 'over', 'under', 'through', 'between', 'among',
	'that', 'which', 'who', 'whom', 'whose', 'where', 'when', 'while', 'how',
	'than', 'whether', 'if', 'because', 'since', 'although', 'though',
	'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had',
	'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
]);

const HYPHEN_CHARS = new Set(['-', '\u2010', '\u2011', '\u00ad']);
const APOSTROPHE_CHARS = new Set(["'", '\u2019']);
const CLOSING_PUNCT = new Set(['"', '\u201d', '\u2019', "'", ')', ']', '}', '」', '』', '》', '）']);
const CJK_SENTENCE_END = new Set(['。', '！', '？', '；']);
const BULLET_CHARS = new Set(['•', '·', '▪', '▫', '◦', '‣', '⁃', '●', '○', '■', '□']);

const ABBREVIATIONS = new Set([
	'e.g.', 'i.e.', 'etc.', 'vs.', 'cf.', 'al.', 'pp.', 'no.', 'nos.',
	'fig.', 'figs.', 'eq.', 'eqs.', 'sec.', 'secs.', 'ch.', 'vol.', 'vols.',
	'dr.', 'mr.', 'mrs.', 'ms.', 'prof.', 'st.', 'jr.', 'sr.', 'inc.', 'ltd.',
	'jan.', 'feb.', 'mar.', 'apr.', 'jun.', 'jul.', 'aug.', 'sep.', 'sept.', 'oct.', 'nov.', 'dec.',
]);

function isAsciiLetter(c) {
	return !!c && c.length === 1 && ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'));
}

function isDigit(c) {
	return !!c && c.length === 1 && c >= '0' && c <= '9';
}

function getCharRect(ch) {
	return ch.inlineRect || ch.rect;
}

function pointToRectDist(x, y, r) {
	let dx = 0;
	if (x < r[0]) dx = r[0] - x;
	else if (x > r[2]) dx = x - r[2];

	let dy = 0;
	if (y < r[1]) dy = r[1] - y;
	else if (y > r[3]) dy = y - r[3];

	return Math.hypot(dx, dy);
}

function findHitCharIndex(chars, x, y) {
	let bestIdx = -1;
	let bestDist = Infinity;
	let bestCenterDist = Infinity;

	for (let i = 0; i < chars.length; i++) {
		let ch = chars[i];
		if (!ch || ch.ignorable) continue;
		let r = getCharRect(ch);
		if (!r) continue;

		// Fast AABB rejection
		if (
			x < r[0] - HIT_PADDING_PT
			|| x > r[2] + HIT_PADDING_PT
			|| y < r[1] - HIT_PADDING_PT
			|| y > r[3] + HIT_PADDING_PT
		) {
			continue;
		}

		let dist = pointToRectDist(x, y, r);
		if (dist > HIT_PADDING_PT) continue;

		let cx = (r[0] + r[2]) / 2;
		let cy = (r[1] + r[3]) / 2;
		let centerDist = Math.hypot(x - cx, y - cy);

		if (dist < bestDist - 0.05 || (Math.abs(dist - bestDist) <= 0.05 && centerDist < bestCenterDist)) {
			bestDist = dist;
			bestCenterDist = centerDist;
			bestIdx = i;
		}
	}

	return bestIdx;
}

function isWordJoinerAt(chars, idx) {
	let ch = chars[idx];
	if (!ch || ch.ignorable) return false;
	let c = ch.c;
	if (isAsciiLetter(c)) return true;

	if (APOSTROPHE_CHARS.has(c)) {
		let prev = chars[idx - 1];
		let next = chars[idx + 1];
		return !!(prev && !prev.spaceAfter && !prev.lineBreakAfter && isAsciiLetter(prev.c)
			&& next && isAsciiLetter(next.c));
	}

	if (HYPHEN_CHARS.has(c)) {
		let prev = chars[idx - 1];
		let next = chars[idx + 1];
		if (!prev || !next) return false;
		if (prev.spaceAfter || prev.lineBreakAfter || prev.paragraphBreakAfter) return false;
		if (!isAsciiLetter(prev.c) || !isAsciiLetter(next.c)) return false;
		// Allow intra-line hyphenated words (e.g. "long-term") and line-wrap hyphenated words
		return !ch.spaceAfter && !ch.paragraphBreakAfter;
	}

	return false;
}

function canonicalSentenceKey(raw) {
	return String(raw || '')
		.replace(/\u00AD/g, '')
		.replace(/[\r\n\t]+/g, ' ')
		.replace(/[\u2018\u2019\u2032]/g, "'")
		.replace(/[\u201C\u201D]/g, '"')
		.replace(/[\u2010\u2011\u2012\u2013\u2014]/g, '-')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

function fnv1aHex(input) {
	let h1 = 0x811c9dc5;
	let h2 = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		let ch = input.charCodeAt(i);
		h1 ^= ch;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= ch ^ (i & 0xff);
		h2 = Math.imul(h2, 0x01000193);
	}
	return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function getSentenceRectsFromChars(sentenceChars) {
	let lineRects = [];
	let current = null;
	let currentCy = null;
	let currentFs = 10;

	for (let ch of sentenceChars) {
		if (!ch || ch.ignorable) continue;
		let r = getCharRect(ch);
		if (!r) continue;
		let cy = (r[1] + r[3]) / 2;
		let fs = getEffectiveFontSize(ch) || 10;

		if (
			current
			&& (Math.abs(cy - currentCy) > Math.max(currentFs, fs) * 0.6
				|| r[0] < current[0] - Math.max(currentFs, fs) * 0.8)
		) {
			lineRects.push(current);
			current = null;
		}

		if (!current) {
			current = r.slice();
			currentCy = cy;
			currentFs = fs;
		}
		else {
			current = [
				Math.min(current[0], r[0]),
				Math.min(current[1], r[1]),
				Math.max(current[2], r[2]),
				Math.max(current[3], r[3]),
			];
		}
		if (ch.lineBreakAfter || ch.paragraphBreakAfter) {
			lineRects.push(current);
			current = null;
			currentCy = null;
		}
	}
	if (current) {
		lineRects.push(current);
	}
	return lineRects.map(r => r.map(v => parseFloat(v.toFixed(3))));
}

function buildWordText(wordChars) {
	let out = [];
	for (let i = 0; i < wordChars.length; i++) {
		let ch = wordChars[i];
		if (ch.ignorable) continue;
		let next = wordChars[i + 1];
		// Strip line-wrap hyphenation ("inter-\nnational" -> "international")
		if (HYPHEN_CHARS.has(ch.c) && ch.lineBreakAfter && next && isAsciiLetter(next.c)) {
			continue;
		}
		out.push(ch.c === '\u2019' ? "'" : (HYPHEN_CHARS.has(ch.c) ? '-' : ch.c));
	}
	return out.join('').trim();
}

function getEffectiveFontSize(ch) {
	if (!ch) return 0;
	if (typeof ch.fontSize === 'number' && Number.isFinite(ch.fontSize) && ch.fontSize > 2) {
		return ch.fontSize;
	}
	let r = ch.inlineRect || ch.rect;
	return r ? Math.max(4, Math.abs(r[3] - r[1])) : 0;
}

function findNearestContentChar(chars, startIdx, step, maxSteps = 12) {
	for (let k = 0; k < maxSteps; k++) {
		let idx = startIdx + k * step;
		if (idx < 0 || idx >= chars.length) return null;
		let ch = chars[idx];
		if (!ch || ch.ignorable) continue;
		if (isAsciiLetter(ch.c) || isDigit(ch.c) || /[\u4e00-\u9fff]/.test(ch.c)) {
			return ch;
		}
		if (k > 0 && (ch.lineBreakAfter || ch.paragraphBreakAfter)) break;
	}
	return chars[startIdx] || null;
}

function hasLayoutBreak(chars, idxA, idxB) {
	let chA = chars[idxA];
	let chB = chars[idxB];
	if (!chA || !chB) return false;

	// Use representative word characters on each line so punctuation like ',' never causes fake size jumps
	let refA = findNearestContentChar(chars, idxA, -1) || chA;
	let refB = findNearestContentChar(chars, idxB, 1) || chB;
	let rA = getCharRect(refA);
	let rB = getCharRect(refB);
	if (!rA || !rB) return false;

	let fsA = getEffectiveFontSize(refA);
	let fsB = getEffectiveFontSize(refB);
	if (fsA > 0 && fsB > 0) {
		let minFs = Math.min(fsA, fsB);
		let maxFs = Math.max(fsA, fsB);
		// Real font-size jump (e.g. heading <-> body text or caption)
		if ((maxFs - minFs) / minFs > 0.30) {
			return true;
		}
		let cyA = (rA[1] + rA[3]) / 2;
		let cyB = (rB[1] + rB[3]) / 2;
		// Allow generous normal leading (1.4x-2.1x) while still catching true paragraph/block gaps
		if (Math.abs(cyA - cyB) > maxFs * 2.35) {
			return true;
		}
	}
	return false;
}

function getTrailingWordAt(chars, idx) {
	let out = [];
	for (let j = idx; j >= Math.max(0, idx - 20); j--) {
		let ch = chars[j];
		if (!ch || ch.ignorable) continue;
		if (j < idx && (ch.spaceAfter || ch.lineBreakAfter || ch.paragraphBreakAfter)) break;
		if (isAsciiLetter(ch.c)) {
			out.unshift(ch.c);
		}
		else if (out.length > 0) {
			break;
		}
	}
	return out.join('').toLowerCase();
}

function isTrueParagraphBreak(chars, idx) {
	let ch = chars[idx];
	if (!ch || !ch.paragraphBreakAfter) return false;
	let nextIdx = idx + 1;
	while (nextIdx < chars.length && chars[nextIdx]?.ignorable) {
		nextIdx++;
	}
	let nextCh = chars[nextIdx];
	if (!nextCh) return true;

	// Layout/font jump or large vertical gap always marks a real boundary
	if (hasLayoutBreak(chars, idx, nextIdx)) {
		return true;
	}

	// Sentence-ending punctuation before paragraphBreakAfter is a real boundary
	if (isSentenceEndAt(chars, idx) || ch.c === ':' || ch.c === '：') {
		return true;
	}

	// If the line clearly continues grammatically (trailing comma/hyphen/conjunction,
	// or next line starts with a lowercase letter), treat it as a soft wrap rather than a hard break.
	if (ch.c === ',' || ch.c === '，' || HYPHEN_CHARS.has(ch.c)) {
		return false;
	}
	if (nextCh.c >= 'a' && nextCh.c <= 'z') {
		return false;
	}
	let trailingWord = getTrailingWordAt(chars, idx);
	if (trailingWord && CONTINUATION_END_WORDS.has(trailingWord)) {
		return false;
	}

	return true;
}

function isSentenceEndAt(chars, idx) {
	let ch = chars[idx];
	if (!ch || ch.ignorable) return false;
	let c = ch.c;

	// CJK sentence-ending punctuation does not require a trailing space
	if (CJK_SENTENCE_END.has(c)) {
		return true;
	}

	if (c !== '.' && c !== '!' && c !== '?') {
		return false;
	}

	// Check what follows (allowing closing quotes/brackets)
	let afterIdx = idx;
	while (
		afterIdx + 1 < chars.length
		&& !chars[afterIdx].spaceAfter
		&& !chars[afterIdx].lineBreakAfter
		&& !chars[afterIdx].paragraphBreakAfter
		&& CLOSING_PUNCT.has(chars[afterIdx + 1].c)
	) {
		afterIdx++;
	}

	let afterCh = chars[afterIdx];
	let nextCh = chars[afterIdx + 1];
	let hasBoundaryAfter = !nextCh
		|| afterCh.spaceAfter
		|| afterCh.lineBreakAfter
		|| afterCh.paragraphBreakAfter;

	if (!hasBoundaryAfter) {
		return false;
	}

	if (c !== '.') {
		return true;
	}

	// Decimal number like 3.14 (handled above if no space, also guard "3. 14")
	let prevCh = chars[idx - 1];
	if (prevCh && isDigit(prevCh.c) && nextCh && isDigit(nextCh.c)) {
		return false;
	}

	// Collect token ending at this period to check abbreviations & initials
	let tokenChars = [];
	for (let j = idx; j >= Math.max(0, idx - 10); j--) {
		let cj = chars[j];
		if (!cj || cj.ignorable) continue;
		if (j < idx && (cj.spaceAfter || cj.lineBreakAfter || cj.paragraphBreakAfter)) break;
		if (isAsciiLetter(cj.c) || cj.c === '.') {
			tokenChars.unshift(cj.c);
		}
		else {
			break;
		}
	}
	let token = tokenChars.join('');
	let lower = token.toLowerCase();
	if (ABBREVIATIONS.has(lower)) {
		return false;
	}
	// Single capital letter initial like "J." or "A."
	if (/^[A-Z]\.$/.test(token)) {
		return false;
	}
	// Multi-dot acronym like "U.S." or "Ph.D."
	if (/^([A-Za-z]{1,2}\.){2,}$/.test(token)) {
		return false;
	}

	return true;
}

function buildSentenceText(sliceChars) {
	let parts = [];
	for (let i = 0; i < sliceChars.length; i++) {
		let ch = sliceChars[i];
		if (!ch || ch.ignorable) continue;
		let prev = sliceChars[i - 1];
		let next = sliceChars[i + 1];

		// Rejoin hyphenated line breaks inside sentence
		if (
			HYPHEN_CHARS.has(ch.c)
			&& ch.lineBreakAfter
			&& prev && isAsciiLetter(prev.c)
			&& next && next.c >= 'a' && next.c <= 'z'
		) {
			continue;
		}

		parts.push(ch.c);
		if (ch.spaceAfter || ch.lineBreakAfter || ch.paragraphBreakAfter) {
			parts.push(' ');
		}
	}

	return parts
		.join('')
		.replace(/\s+/g, ' ')
		.replace(/\s+([,.;:!?)\]}])/g, '$1')
		.trim();
}

function trimOverlongSentence(sentence, word) {
	if (sentence.length <= MAX_SENTENCE_LENGTH) {
		return sentence;
	}
	let lowerSent = sentence.toLowerCase();
	let lowerWord = word.toLowerCase();
	let idx = lowerSent.indexOf(lowerWord);
	if (idx < 0) {
		return sentence.slice(0, MAX_SENTENCE_LENGTH - 1).trim() + '…';
	}

	// Prefer trimming to a natural clause containing the target word
	let clauseBreaks = /([;；:：]| — | – |,\s+|，)/g;
	let segments = [];
	let lastPos = 0;
	let m;
	while ((m = clauseBreaks.exec(sentence)) !== null) {
		let cut = m.index + m[0].length;
		segments.push({ start: lastPos, end: cut });
		lastPos = cut;
	}
	segments.push({ start: lastPos, end: sentence.length });

	let targetSegIdx = segments.findIndex(seg => idx >= seg.start && idx < seg.end);
	if (targetSegIdx >= 0) {
		let start = segments[targetSegIdx].start;
		let end = segments[targetSegIdx].end;
		// Expand neighboring clauses until we fill a natural, complete excerpt inside MAX_SENTENCE_LENGTH
		let leftSeg = targetSegIdx;
		let rightSeg = targetSegIdx;
		while (true) {
			let grew = false;
			if (rightSeg + 1 < segments.length && segments[rightSeg + 1].end - start <= MAX_SENTENCE_LENGTH) {
				rightSeg++;
				end = segments[rightSeg].end;
				grew = true;
			}
			if (leftSeg - 1 >= 0 && end - segments[leftSeg - 1].start <= MAX_SENTENCE_LENGTH) {
				leftSeg--;
				start = segments[leftSeg].start;
				grew = true;
			}
			if (!grew) break;
		}
		if (end - start <= MAX_SENTENCE_LENGTH && end - start >= word.length + 12) {
			let excerpt = sentence.slice(start, end).replace(/^[\s,;；:：—–，]+|[\s,;；:：—–，]+$/g, '').trim();
			return (start > 0 ? '…' : '') + excerpt + (end < sentence.length ? '…' : '');
		}
	}

	// Fallback: word-boundary window centered on the clicked word
	let start = Math.max(0, idx - 140);
	let end = Math.min(sentence.length, idx + word.length + 180);
	if (start > 0) {
		let sp = sentence.indexOf(' ', start);
		if (sp !== -1 && sp < idx) start = sp + 1;
	}
	if (end < sentence.length) {
		let sp = sentence.lastIndexOf(' ', end);
		if (sp > idx + word.length) end = sp;
	}
	return (start > 0 ? '…' : '') + sentence.slice(start, end).trim() + (end < sentence.length ? '…' : '');
}

function extractContainingSentence(chars, wordStart, wordEnd, word) {
	let minStart = Math.max(0, wordStart - MAX_SENTENCE_BACK_CHARS);
	let maxEnd = Math.min(chars.length - 1, wordEnd + MAX_SENTENCE_FWD_CHARS);

	let hitStartBoundary = false;
	let sentStart = wordStart;
	for (let i = wordStart - 1; i >= minStart; i--) {
		let ch = chars[i];
		if (!ch) continue;
		if (isTrueParagraphBreak(chars, i)) {
			sentStart = i + 1;
			hitStartBoundary = true;
			break;
		}
		if (ch.lineBreakAfter && hasLayoutBreak(chars, i, i + 1)) {
			sentStart = i + 1;
			hitStartBoundary = true;
			break;
		}
		if (BULLET_CHARS.has(ch.c)) {
			sentStart = i + 1;
			hitStartBoundary = true;
			break;
		}
		if (isSentenceEndAt(chars, i)) {
			// Advance past any closing quote/bracket attached to the sentence end
			let endOfPrev = i;
			while (
				endOfPrev + 1 < wordStart
				&& !chars[endOfPrev].spaceAfter
				&& !chars[endOfPrev].lineBreakAfter
				&& !chars[endOfPrev].paragraphBreakAfter
				&& CLOSING_PUNCT.has(chars[endOfPrev + 1].c)
			) {
				endOfPrev++;
			}
			sentStart = endOfPrev + 1;
			hitStartBoundary = true;
			break;
		}
		sentStart = i;
	}
	// If we stopped at the scan limit mid-word, advance to the next full word boundary
	if (!hitStartBoundary && sentStart > 0 && sentStart < wordStart) {
		let prev = chars[sentStart - 1];
		if (prev && !prev.spaceAfter && !prev.lineBreakAfter && !prev.paragraphBreakAfter) {
			while (sentStart < wordStart) {
				let cur = chars[sentStart];
				sentStart++;
				if (cur && (cur.spaceAfter || cur.lineBreakAfter || cur.paragraphBreakAfter)) {
					break;
				}
			}
		}
	}

	let hitEndBoundary = false;
	let sentEnd = wordEnd;
	for (let i = wordEnd; i <= maxEnd; i++) {
		let ch = chars[i];
		if (!ch) continue;
		if (i > wordEnd && BULLET_CHARS.has(ch.c)) {
			sentEnd = i - 1;
			hitEndBoundary = true;
			break;
		}
		sentEnd = i;
		if (isSentenceEndAt(chars, i)) {
			while (
				sentEnd + 1 <= maxEnd
				&& !chars[sentEnd].spaceAfter
				&& !chars[sentEnd].lineBreakAfter
				&& !chars[sentEnd].paragraphBreakAfter
				&& CLOSING_PUNCT.has(chars[sentEnd + 1].c)
			) {
				sentEnd++;
			}
			hitEndBoundary = true;
			break;
		}
		if (isTrueParagraphBreak(chars, i)) {
			hitEndBoundary = true;
			break;
		}
		if (ch.lineBreakAfter && hasLayoutBreak(chars, i, i + 1)) {
			hitEndBoundary = true;
			break;
		}
	}
	// If we stopped at the scan limit mid-word, step back to the previous full word boundary
	if (!hitEndBoundary && sentEnd < chars.length - 1 && sentEnd > wordEnd) {
		let cur = chars[sentEnd];
		if (cur && !cur.spaceAfter && !cur.lineBreakAfter && !cur.paragraphBreakAfter) {
			while (sentEnd > wordEnd) {
				sentEnd--;
				let c2 = chars[sentEnd];
				if (c2 && (c2.spaceAfter || c2.lineBreakAfter || c2.paragraphBreakAfter)) {
					break;
				}
			}
		}
	}

	// Trim leading stray punctuation/bullets on char indices so underlines start cleanly
	let leadingStrayRe = /^[\s•·▪▫◦‣⁃●○■□\-–—:;,.]$/;
	while (sentStart <= sentEnd && (!chars[sentStart] || chars[sentStart].ignorable || leadingStrayRe.test(chars[sentStart].c))) {
		sentStart++;
	}
	while (sentEnd >= sentStart && (!chars[sentEnd] || chars[sentEnd].ignorable)) {
		sentEnd--;
	}
	if (sentStart > sentEnd) {
		return { sentence: '', sentStart, sentEnd };
	}

	let sentence = buildSentenceText(chars.slice(sentStart, sentEnd + 1));

	// Trim leading stray punctuation/bullets
	sentence = sentence.replace(/^[\s•·▪▫◦‣⁃●○■□\-–—:;,.]+/, '').trim();

	return {
		sentence: trimOverlongSentence(sentence, word || ''),
		sentStart,
		sentEnd,
	};
}

/**
 * Hit-test a single PDF click position to extract the full containing sentence
 * and its multi-line PDF rectangles.
 *
 * @param {Array} pdfPages - PDFView's `_pdfPages` array
 * @param {{ pageIndex: number, rects: number[][] }} position
 * @returns {{ id: string, sentence: string, position: { pageIndex: number, rects: number[][] } } | null}
 */
export function getClickedWordAndSentence(pdfPages, position) {
	if (!position || !Array.isArray(position.rects) || !position.rects.length) {
		return null;
	}
	let pageIndex = position.pageIndex;
	let pageData = pdfPages?.[pageIndex];
	let chars = pageData?.chars;
	if (!Array.isArray(chars) || !chars.length) {
		return null;
	}

	let [x, y] = position.rects[0];
	let hitIdx = findHitCharIndex(chars, x, y);
	if (hitIdx < 0) {
		return null;
	}

	// Expand anchor around clicked token if possible (used only to center trimOverlongSentence if huge)
	let anchorStart = hitIdx;
	let anchorEnd = hitIdx;
	if (isWordJoinerAt(chars, hitIdx)) {
		while (anchorStart > 0) {
			let prev = chars[anchorStart - 1];
			if (!prev || prev.paragraphBreakAfter || prev.spaceAfter) break;
			if (prev.lineBreakAfter && !HYPHEN_CHARS.has(prev.c)) break;
			if (!isWordJoinerAt(chars, anchorStart - 1)) break;
			anchorStart--;
		}
		while (anchorEnd + 1 < chars.length) {
			let curr = chars[anchorEnd];
			if (!curr || curr.paragraphBreakAfter || curr.spaceAfter) break;
			if (curr.lineBreakAfter && !HYPHEN_CHARS.has(curr.c)) break;
			if (!isWordJoinerAt(chars, anchorEnd + 1)) break;
			anchorEnd++;
		}
	}
	let anchorWord = buildWordText(chars.slice(anchorStart, anchorEnd + 1));

	let { sentence, sentStart, sentEnd } = extractContainingSentence(
		chars,
		anchorStart,
		anchorEnd,
		anchorWord,
	);
	if (!sentence || !/[A-Za-z0-9\u4e00-\u9fff]{2,}|[A-Za-z].*[A-Za-z]/.test(sentence)) {
		return null;
	}

	let sentenceChars = chars.slice(sentStart, sentEnd + 1);
	let rects = getSentenceRectsFromChars(sentenceChars);
	if (!rects.length) {
		return null;
	}

	let key = canonicalSentenceKey(sentence);
	if (!key) {
		return null;
	}

	return {
		id: fnv1aHex(key),
		sentence,
		position: {
			pageIndex,
			rects,
		},
	};
}

export const getClickedSentence = getClickedWordAndSentence;
