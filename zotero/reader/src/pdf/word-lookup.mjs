const HIT_PADDING_PT = 2.8;
const MAX_SENTENCE_BACK_CHARS = 140;
const MAX_SENTENCE_FWD_CHARS = 160;
const MAX_SENTENCE_LENGTH = 180;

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

function getWordRectsFromChars(wordChars) {
	let lineRects = [];
	let current = null;
	for (let ch of wordChars) {
		if (ch.ignorable) continue;
		let r = getCharRect(ch);
		if (!r) continue;
		if (!current) {
			current = r.slice();
		}
		else {
			current = [
				Math.min(current[0], r[0]),
				Math.min(current[1], r[1]),
				Math.max(current[2], r[2]),
				Math.max(current[3], r[3]),
			];
		}
		if (ch.lineBreakAfter) {
			lineRects.push(current);
			current = null;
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

function hasLayoutBreak(chA, chB) {
	if (!chA || !chB) return false;
	let rA = getCharRect(chA);
	let rB = getCharRect(chB);
	if (!rA || !rB) return false;
	let hA = Math.max(4, Math.abs(rA[3] - rA[1]));
	let hB = Math.max(4, Math.abs(rB[3] - rB[1]));
	let minH = Math.min(hA, hB);
	let maxH = Math.max(hA, hB);
	// Font-size jump across line break (e.g. heading <-> body text)
	if ((maxH - minH) / minH > 0.35) {
		return true;
	}
	let cyA = (rA[1] + rA[3]) / 2;
	let cyB = (rB[1] + rB[3]) / 2;
	return Math.abs(cyA - cyB) > maxH * 1.85;
}

function isSentenceEndAt(chars, idx) {
	let ch = chars[idx];
	if (!ch || ch.ignorable) return false;
	let c = ch.c;

	// CJK sentence-ending punctuation does not require a trailing space
	if (CJK_SENTENCE_END.has(c)) {
		return true;
	}

	if (c !== '.' && c !== '!' && c !== '?' && c !== ';') {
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
		// Expand one neighboring clause if it still fits comfortably inside MAX_SENTENCE_LENGTH
		if (targetSegIdx + 1 < segments.length && segments[targetSegIdx + 1].end - start <= MAX_SENTENCE_LENGTH) {
			end = segments[targetSegIdx + 1].end;
		}
		else if (targetSegIdx - 1 >= 0 && end - segments[targetSegIdx - 1].start <= MAX_SENTENCE_LENGTH) {
			start = segments[targetSegIdx - 1].start;
		}
		if (end - start <= MAX_SENTENCE_LENGTH && end - start >= word.length + 12) {
			let excerpt = sentence.slice(start, end).replace(/^[\s,;；:：—–，]+|[\s,;；:：—–，]+$/g, '').trim();
			return (start > 0 ? '…' : '') + excerpt + (end < sentence.length ? '…' : '');
		}
	}

	// Fallback: word-boundary window centered on the clicked word
	let start = Math.max(0, idx - 65);
	let end = Math.min(sentence.length, idx + word.length + 95);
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

	let sentStart = wordStart;
	for (let i = wordStart - 1; i >= minStart; i--) {
		let ch = chars[i];
		if (!ch) continue;
		if (ch.paragraphBreakAfter) {
			sentStart = i + 1;
			break;
		}
		if (ch.lineBreakAfter && hasLayoutBreak(ch, chars[i + 1])) {
			sentStart = i + 1;
			break;
		}
		if (BULLET_CHARS.has(ch.c)) {
			sentStart = i + 1;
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
			break;
		}
		sentStart = i;
	}

	let sentEnd = wordEnd;
	for (let i = wordEnd; i <= maxEnd; i++) {
		let ch = chars[i];
		if (!ch) continue;
		if (i > wordEnd && BULLET_CHARS.has(ch.c)) {
			sentEnd = i - 1;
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
			break;
		}
		if (ch.paragraphBreakAfter) {
			break;
		}
		if (ch.lineBreakAfter && hasLayoutBreak(ch, chars[i + 1])) {
			break;
		}
	}

	let sentence = buildSentenceText(chars.slice(sentStart, sentEnd + 1));

	// Trim leading stray punctuation/bullets
	sentence = sentence.replace(/^[\s•·▪▫◦‣⁃●○■□\-–—:;,.]+/, '').trim();

	return trimOverlongSentence(sentence, word);
}

/**
 * Hit-test a single PDF click position to extract the clicked English word,
 * its exact PDF rectangles, and the full sentence containing it.
 *
 * @param {Array} pdfPages - PDFView's `_pdfPages` array
 * @param {{ pageIndex: number, rects: number[][] }} position
 * @returns {{ word: string, id: string, sentence: string, position: { pageIndex: number, rects: number[][] } } | null}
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

	if (!isWordJoinerAt(chars, hitIdx)) {
		return null;
	}

	let startIdx = hitIdx;
	while (startIdx > 0) {
		let prev = chars[startIdx - 1];
		if (!prev || prev.paragraphBreakAfter || prev.spaceAfter) {
			break;
		}
		if (prev.lineBreakAfter && !HYPHEN_CHARS.has(prev.c)) {
			break;
		}
		if (!isWordJoinerAt(chars, startIdx - 1)) {
			break;
		}
		startIdx--;
	}

	let endIdx = hitIdx;
	while (endIdx + 1 < chars.length) {
		let curr = chars[endIdx];
		if (!curr || curr.paragraphBreakAfter || curr.spaceAfter) {
			break;
		}
		if (curr.lineBreakAfter && !HYPHEN_CHARS.has(curr.c)) {
			break;
		}
		if (!isWordJoinerAt(chars, endIdx + 1)) {
			break;
		}
		endIdx++;
	}

	// Trim leading/trailing non-letters
	while (startIdx <= endIdx && !isAsciiLetter(chars[startIdx].c)) {
		startIdx++;
	}
	while (endIdx >= startIdx && !isAsciiLetter(chars[endIdx].c)) {
		endIdx--;
	}
	if (startIdx > endIdx) {
		return null;
	}

	let wordChars = chars.slice(startIdx, endIdx + 1);
	let word = buildWordText(wordChars);

	// Must be a valid English word (at least 2 ASCII letters, reasonable length)
	if (!/^[A-Za-z][A-Za-z'-]{1,48}$/.test(word)) {
		return null;
	}
	let letterCount = (word.match(/[A-Za-z]/g) || []).length;
	if (letterCount < 2) {
		return null;
	}

	let rects = getWordRectsFromChars(wordChars);
	if (!rects.length) {
		return null;
	}

	let sentence = extractContainingSentence(chars, startIdx, endIdx, word);

	return {
		word,
		id: word.toLowerCase(),
		sentence,
		position: {
			pageIndex,
			rects,
		},
	};
}
