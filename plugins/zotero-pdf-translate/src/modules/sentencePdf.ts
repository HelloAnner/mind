/**
 * Zero-dependency minimalist A4 PDF 1.4 generator for pure English sentences.
 * Designed specifically for clean printing and handwritten interlinear notes:
 * wide margins, generous line spacing, ample inter-sentence breathing room,
 * and zero decorative clutter.
 */

// Standard PDF Type1 Helvetica character widths (in 1/1000 em units) for ASCII 32..126
const HELVETICA_WIDTHS: Record<number, number> = {
  32: 278, 33: 278, 34: 355, 35: 556, 36: 556, 37: 889, 38: 667, 39: 191,
  40: 333, 41: 333, 42: 389, 43: 584, 44: 278, 45: 333, 46: 278, 47: 278,
  48: 556, 49: 556, 50: 556, 51: 556, 52: 556, 53: 556, 54: 556, 55: 556,
  56: 556, 57: 556, 58: 278, 59: 278, 60: 584, 61: 584, 62: 584, 63: 556,
  64: 1015, 65: 667, 66: 667, 67: 722, 68: 722, 69: 667, 70: 611, 71: 778,
  72: 722, 73: 278, 74: 500, 75: 667, 76: 556, 77: 833, 78: 722, 79: 778,
  80: 667, 81: 778, 82: 722, 83: 667, 84: 611, 85: 722, 86: 667, 87: 944,
  88: 667, 89: 667, 90: 611, 91: 278, 92: 278, 93: 278, 94: 469, 95: 556,
  96: 333, 97: 556, 98: 556, 99: 500, 100: 556, 101: 556, 102: 278, 103: 556,
  104: 556, 105: 222, 106: 222, 107: 500, 108: 222, 109: 833, 110: 556, 111: 556,
  112: 556, 113: 556, 114: 333, 115: 500, 116: 278, 117: 556, 118: 500, 119: 722,
  120: 500, 121: 500, 122: 500, 123: 334, 124: 260, 125: 334, 126: 584,
};

// Unicode -> WinAnsiEncoding byte mapping for common typography symbols
const UNICODE_TO_WINANSI: Record<number, number> = {
  0x20ac: 0x80, // €
  0x2026: 0x85, // …
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x2122: 0x99, // ™
};

const UNICODE_FALLBACK_TEXT: Record<string, string> = {
  "\u00a0": " ",
  "\u2009": " ",
  "\u200b": "",
  "\u00ad": "",
  "\u2010": "-",
  "\u2011": "-",
  "\u2012": "-",
  "\u2212": "-",
  "\u2032": "'",
  "\u2033": '"',
  "\u2192": "->",
  "\u2190": "<-",
  "\u2194": "<->",
  "\u2264": "<=",
  "\u2265": ">=",
  "\u2260": "!=",
  "\u2248": "~",
  "\u00d7": "x",
  "\u03b1": "alpha",
  "\u03b2": "beta",
  "\u03b3": "gamma",
  "\u03b4": "delta",
  "\u03bb": "lambda",
  "\u03bc": "mu",
  "\u03c0": "pi",
  "\u03c3": "sigma",
  "\u03c9": "omega",
};

function sanitizeForWinAnsi(input: string): string {
  let out = "";
  for (const ch of input) {
    if (ch in UNICODE_FALLBACK_TEXT) {
      out += UNICODE_FALLBACK_TEXT[ch];
      continue;
    }
    const code = ch.charCodeAt(0);
    if (
      (code >= 32 && code <= 126) ||
      (code >= 160 && code <= 255) ||
      code in UNICODE_TO_WINANSI
    ) {
      out += ch;
    } else if (/\s/.test(ch)) {
      out += " ";
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

function charWidthPt(ch: string, fontSize: number): number {
  const code = ch.charCodeAt(0);
  if (code in HELVETICA_WIDTHS) {
    return (HELVETICA_WIDTHS[code] * fontSize) / 1000;
  }
  if (code === 0x2014) return (1000 * fontSize) / 1000; // em dash
  if (code === 0x2013) return (556 * fontSize) / 1000; // en dash
  if (code === 0x2026) return (1000 * fontSize) / 1000; // ellipsis
  if (code === 0x2018 || code === 0x2019) return (222 * fontSize) / 1000;
  if (code === 0x201c || code === 0x201d) return (333 * fontSize) / 1000;
  return (556 * fontSize) / 1000;
}

function measureTextPt(text: string, fontSize: number): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    total += charWidthPt(text[i], fontSize);
  }
  return total;
}

function wrapTextToLines(text: string, maxWidthPt: number, fontSize: number): string[] {
  const words = text.split(" ").filter(Boolean);
  if (!words.length) return [];

  const lines: string[] = [];
  let current = "";

  const pushLongWord = (word: string) => {
    let chunk = "";
    for (let i = 0; i < word.length; i++) {
      const candidate = chunk + word[i];
      if (chunk && measureTextPt(candidate, fontSize) > maxWidthPt) {
        lines.push(chunk);
        chunk = word[i];
      } else {
        chunk = candidate;
      }
    }
    if (chunk) {
      current = chunk;
    }
  };

  for (const word of words) {
    if (!current) {
      if (measureTextPt(word, fontSize) > maxWidthPt) {
        pushLongWord(word);
      } else {
        current = word;
      }
      continue;
    }
    const candidate = `${current} ${word}`;
    if (measureTextPt(candidate, fontSize) <= maxWidthPt) {
      current = candidate;
    } else {
      lines.push(current);
      current = "";
      if (measureTextPt(word, fontSize) > maxWidthPt) {
        pushLongWord(word);
      } else {
        current = word;
      }
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

function encodePdfWinAnsiString(text: string): string {
  let out = "(";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    let byte = 0x20;
    if (code >= 32 && code <= 126) {
      byte = code;
    } else if (code in UNICODE_TO_WINANSI) {
      byte = UNICODE_TO_WINANSI[code];
    } else if (code >= 160 && code <= 255) {
      byte = code;
    }

    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) {
      out += "\\" + String.fromCharCode(byte);
    } else if (byte >= 32 && byte <= 126) {
      out += String.fromCharCode(byte);
    } else {
      out += "\\" + byte.toString(8).padStart(3, "0");
    }
  }
  out += ")";
  return out;
}

function stringToLatin1Bytes(str: string): Uint8Array {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

/**
 * Generate a clean, printable A4 PDF containing only the provided English sentences,
 * with wide line spacing and extra vertical gaps for handwritten notes.
 */
export function buildSentencesPrintPdf(rawSentences: string[]): Uint8Array {
  const PAGE_W = 595.28; // A4 width in pt
  const PAGE_H = 841.89; // A4 height in pt
  const MARGIN_X = 68;   // ~24mm left/right margin for notes
  const MARGIN_TOP = 68;
  const MARGIN_BOTTOM = 68;

  const FONT_SIZE = 11.5;
  const NUM_SIZE = 10.0;
  const LINE_LEADING = 28; // ~2.43x line height: generous room for interlinear notes
  const SENTENCE_GAP = 18; // extra blank space between sentences
  const NUM_COL_W = 26;    // clean hanging indent for sentence number

  const textX = MARGIN_X + NUM_COL_W;
  const maxTextW = PAGE_W - MARGIN_X - textX;

  const sentences = rawSentences
    .map((s) => sanitizeForWinAnsi(s))
    .filter((s) => s.length > 0);

  const pageStreams: string[] = [];
  let currentOps: string[] = [];
  let cursorY = PAGE_H - MARGIN_TOP - FONT_SIZE;

  const flushPage = () => {
    pageStreams.push(currentOps.join("\n"));
    currentOps = [];
    cursorY = PAGE_H - MARGIN_TOP - FONT_SIZE;
  };

  for (let idx = 0; idx < sentences.length; idx++) {
    const lines = wrapTextToLines(sentences[idx], maxTextW, FONT_SIZE);
    if (!lines.length) continue;

    // Avoid starting a sentence on the very bottom line if at least 2 lines wouldn't fit
    const minNeededHeight = Math.min(lines.length, 2) * LINE_LEADING;
    if (
      currentOps.length > 0 &&
      cursorY - minNeededHeight < MARGIN_BOTTOM
    ) {
      flushPage();
    }

    const numLabel = `${idx + 1}.`;
    for (let li = 0; li < lines.length; li++) {
      if (cursorY < MARGIN_BOTTOM) {
        flushPage();
      }
      if (li === 0) {
        currentOps.push(
          `BT /F1 ${NUM_SIZE} Tf 0.50 0.50 0.50 rg 1 0 0 1 ${MARGIN_X.toFixed(2)} ${cursorY.toFixed(2)} Tm ${encodePdfWinAnsiString(numLabel)} Tj ET`,
        );
      }
      currentOps.push(
        `BT /F1 ${FONT_SIZE} Tf 0.10 0.10 0.10 rg 1 0 0 1 ${textX.toFixed(2)} ${cursorY.toFixed(2)} Tm ${encodePdfWinAnsiString(lines[li])} Tj ET`,
      );
      cursorY -= LINE_LEADING;
    }

    cursorY -= SENTENCE_GAP;
  }

  if (currentOps.length > 0 || pageStreams.length === 0) {
    pageStreams.push(currentOps.join("\n"));
  }

  // Subtle centered page number only when there are multiple pages
  const totalPages = pageStreams.length;
  if (totalPages > 1) {
    for (let p = 0; p < totalPages; p++) {
      const label = `${p + 1} / ${totalPages}`;
      const lw = measureTextPt(label, 9);
      const lx = (PAGE_W - lw) / 2;
      const pageNumOp = `BT /F1 9 Tf 0.58 0.58 0.58 rg 1 0 0 1 ${lx.toFixed(2)} 32.00 Tm ${encodePdfWinAnsiString(label)} Tj ET`;
      pageStreams[p] = pageStreams[p]
        ? `${pageStreams[p]}\n${pageNumOp}`
        : pageNumOp;
    }
  }

  // Assemble PDF 1.4 objects
  // 1: Catalog, 2: Pages, 3: Font (Helvetica + WinAnsiEncoding),
  // then for each page i: (4 + 2*i) Page, (5 + 2*i) Content stream
  const objects: string[] = [];
  const pageObjIds: number[] = [];
  for (let i = 0; i < totalPages; i++) {
    pageObjIds.push(4 + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${totalPages} >>\nendobj\n`,
  );
  objects.push(
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
  );

  for (let i = 0; i < totalPages; i++) {
    const pageId = 4 + i * 2;
    const contentId = pageId + 1;
    const stream = pageStreams[i];
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  }

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return stringToLatin1Bytes(pdf);
}
