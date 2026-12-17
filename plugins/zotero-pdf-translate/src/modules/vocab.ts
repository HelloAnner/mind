import { getPref } from "../utils/prefs";
import { TranslateTask } from "../utils/task";
import {
  getAudioInfo,
  getSelectedVoice,
  getVocabRootDir,
  hasReadableText,
  normalizeReadableText,
  prefetchSpeech,
  speakText,
} from "./tts";

export interface VocabOccurrence {
  pageIndex: number;
  pageLabel: string;
  rects: number[][];
  sentence: string;
}

export interface VocabEntry {
  id: string;
  word: string;
  phonetic?: string;
  translation: string;
  sentence: string;
  pageIndex: number;
  pageLabel: string;
  rects: number[][];
  occurrences: VocabOccurrence[];
  wordAudio?: string;
  sentenceAudio?: string;
  voiceId?: string;
  lookupCount: number;
  createdAt: number;
  updatedAt: number;
}

interface VocabDocFile {
  version: 1;
  docKey: string;
  title: string;
  updatedAt: number;
  entries: VocabEntry[];
}

interface VocabIndexDocMeta {
  docKey: string;
  title: string;
  count: number;
  updatedAt: number;
}

interface VocabIndexFile {
  version: 1;
  updatedAt: number;
  docs: Record<string, VocabIndexDocMeta>;
}

export interface LookupWordParams {
  docKey: string;
  docTitle?: string;
  itemId?: number;
  word: string;
  sentence?: string;
  pageIndex: number;
  pageLabel?: string;
  rects: number[][];
  autoSpeak?: boolean;
}

type VocabListener = (entries: VocabEntry[]) => void;

const docCache = new Map<string, VocabDocFile>();
const docLoadPromises = new Map<string, Promise<VocabDocFile>>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const dirtyDocs = new Set<string>();
const subscribers = new Map<string, Set<VocabListener>>();

// Cross-document memory cache for word translations (instant 0ms lookup on repeat words)
const wordTranslationCache = new Map<
  string,
  { translation: string; phonetic?: string }
>();
const inFlightTranslations = new Map<
  string,
  Promise<{ translation: string; phonetic?: string }>
>();

let indexCache: VocabIndexFile | null = null;
let indexSaveTimer: ReturnType<typeof setTimeout> | null = null;
let indexDirty = false;
let dirsEnsured = false;

function getDocsDir(): string {
  return PathUtils.join(getVocabRootDir(), "docs");
}

function getIndexPath(): string {
  return PathUtils.join(getVocabRootDir(), "index.json");
}

function sanitizeDocKey(docKey: string): string {
  return String(docKey || "unknown").replace(/[^A-Za-z0-9_-]/g, "_");
}

function getDocFilePath(docKey: string): string {
  return PathUtils.join(getDocsDir(), `${sanitizeDocKey(docKey)}.json`);
}

async function ensureStorageDirs(): Promise<void> {
  if (dirsEnsured) return;
  await IOUtils.makeDirectory(getDocsDir(), {
    ignoreExisting: true,
    createAncestors: true,
  });
  dirsEnsured = true;
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await ensureStorageDirs();
  const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  const json = JSON.stringify(data, null, 2);
  await IOUtils.writeUTF8(tmpPath, json);
  await IOUtils.move(tmpPath, filePath);
}

async function loadIndex(): Promise<VocabIndexFile> {
  if (indexCache) {
    return indexCache;
  }
  try {
    const path = getIndexPath();
    if (await IOUtils.exists(path)) {
      const text = await IOUtils.readUTF8(path);
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && parsed.docs) {
        indexCache = parsed as VocabIndexFile;
        return indexCache;
      }
    }
  } catch (e) {
    Zotero.debug(`Translate Vocab: failed to read index.json: ${String(e)}`);
  }
  indexCache = { version: 1, updatedAt: Date.now(), docs: {} };
  return indexCache;
}

function scheduleIndexSave() {
  indexDirty = true;
  if (indexSaveTimer) {
    clearTimeout(indexSaveTimer);
  }
  indexSaveTimer = setTimeout(() => {
    indexSaveTimer = null;
    void flushIndexNow();
  }, 400);
}

async function flushIndexNow(): Promise<void> {
  if (!indexDirty || !indexCache) return;
  indexDirty = false;
  try {
    indexCache.updatedAt = Date.now();
    await writeJsonAtomic(getIndexPath(), indexCache);
  } catch (e) {
    Zotero.debug(`Translate Vocab: failed to save index.json: ${String(e)}`);
  }
}

async function updateIndexEntry(doc: VocabDocFile): Promise<void> {
  const idx = await loadIndex();
  if (doc.entries.length === 0) {
    delete idx.docs[doc.docKey];
  } else {
    idx.docs[doc.docKey] = {
      docKey: doc.docKey,
      title: doc.title || idx.docs[doc.docKey]?.title || "",
      count: doc.entries.length,
      updatedAt: doc.updatedAt,
    };
  }
  scheduleIndexSave();
}

async function loadDoc(docKey: string, docTitle = ""): Promise<VocabDocFile> {
  const key = sanitizeDocKey(docKey);
  const cached = docCache.get(key);
  if (cached) {
    if (docTitle && !cached.title) {
      cached.title = docTitle;
    }
    return cached;
  }

  const inflight = docLoadPromises.get(key);
  if (inflight) {
    return inflight;
  }

  const promise = (async (): Promise<VocabDocFile> => {
    const filePath = getDocFilePath(key);
    try {
      if (await IOUtils.exists(filePath)) {
        const text = await IOUtils.readUTF8(filePath);
        const parsed = JSON.parse(text);
        if (parsed && Array.isArray(parsed.entries)) {
          const doc: VocabDocFile = {
            version: 1,
            docKey: key,
            title: parsed.title || docTitle || "",
            updatedAt: parsed.updatedAt || Date.now(),
            entries: parsed.entries,
          };
          // Warm global word translation memory cache from existing doc entries
          for (const entry of doc.entries) {
            if (entry.id && entry.translation) {
              wordTranslationCache.set(entry.id, {
                translation: entry.translation,
                phonetic: entry.phonetic,
              });
            }
          }
          docCache.set(key, doc);
          return doc;
        }
      }
    } catch (e) {
      Zotero.debug(`Translate Vocab: failed to load doc ${key}: ${String(e)}`);
    }

    const emptyDoc: VocabDocFile = {
      version: 1,
      docKey: key,
      title: docTitle || "",
      updatedAt: Date.now(),
      entries: [],
    };
    docCache.set(key, emptyDoc);
    return emptyDoc;
  })().finally(() => {
    docLoadPromises.delete(key);
  });

  docLoadPromises.set(key, promise);
  return promise;
}

function scheduleDocSave(docKey: string) {
  const key = sanitizeDocKey(docKey);
  dirtyDocs.add(key);
  const existing = saveTimers.get(key);
  if (existing) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    saveTimers.delete(key);
    void flushDocNow(key);
  }, 250);
  saveTimers.set(key, timer);
}

async function flushDocNow(docKey: string): Promise<void> {
  const key = sanitizeDocKey(docKey);
  if (!dirtyDocs.has(key)) return;
  dirtyDocs.delete(key);
  const doc = docCache.get(key);
  if (!doc) return;
  try {
    doc.updatedAt = Date.now();
    await writeJsonAtomic(getDocFilePath(key), doc);
    await updateIndexEntry(doc);
  } catch (e) {
    Zotero.debug(`Translate Vocab: failed to save doc ${key}: ${String(e)}`);
  }
}

export async function flushAllVocab(): Promise<void> {
  for (const [, timer] of saveTimers) {
    clearTimeout(timer);
  }
  saveTimers.clear();
  if (indexSaveTimer) {
    clearTimeout(indexSaveTimer);
    indexSaveTimer = null;
  }
  const keys = Array.from(dirtyDocs);
  for (const key of keys) {
    await flushDocNow(key);
  }
  await flushIndexNow();
}

function cloneEntries(entries: VocabEntry[]): VocabEntry[] {
  return entries.map((e) => ({
    ...e,
    rects: e.rects.map((r) => [...r]),
    occurrences: (e.occurrences || []).map((o) => ({
      ...o,
      rects: o.rects.map((r) => [...r]),
    })),
  }));
}

function emitDocUpdate(docKey: string) {
  const key = sanitizeDocKey(docKey);
  const doc = docCache.get(key);
  const listeners = subscribers.get(key);
  if (!doc || !listeners || listeners.size === 0) return;
  const snapshot = cloneEntries(doc.entries);
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch (_) {}
  }
}

export function subscribeVocab(
  docKey: string,
  listener: VocabListener,
): () => void {
  const key = sanitizeDocKey(docKey);
  let set = subscribers.get(key);
  if (!set) {
    set = new Set();
    subscribers.set(key, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      subscribers.delete(key);
    }
  };
}

export async function getDocVocab(
  docKey: string,
  docTitle = "",
): Promise<VocabEntry[]> {
  const doc = await loadDoc(docKey, docTitle);
  return cloneEntries(doc.entries);
}

function cleanWord(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
}

function normalizeWordId(word: string): string {
  return cleanWord(word).toLowerCase();
}

function rectsApproximatelyEqual(a: number[][], b: number[][]): boolean {
  if (!a?.length || !b?.length) return false;
  const r1 = a[0];
  const r2 = b[0];
  if (!r1 || !r2) return false;
  return (
    Math.abs(r1[0] - r2[0]) < 4 &&
    Math.abs(r1[1] - r2[1]) < 4 &&
    Math.abs(r1[2] - r2[2]) < 4 &&
    Math.abs(r1[3] - r2[3]) < 4
  );
}

function formatConciseTranslation(rawResult: string): {
  translation: string;
  phonetic?: string;
} {
  let text = String(rawResult || "").trim();
  if (!text) {
    return { translation: "" };
  }

  let phonetic: string | undefined;
  const phoneticMatch = text.match(/(?:美|英)\s*\[[^\]]+\]/);
  if (phoneticMatch) {
    phonetic = phoneticMatch[0].replace(/\s+/g, " ").trim();
  }

  // Split into clean lines and drop empty/redundant web-only bloat if basic POS lines exist
  const rawLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(?:美|英)\s*\[[^\]]+\]$/.test(line));

  const coreLines = rawLines.filter((line) => !line.startsWith("网络释义"));
  const chosenLines = coreLines.length > 0 ? coreLines : rawLines;

  const formatted = chosenLines
    .map((line) =>
      line
        .replace(/^网络释义[：:]\s*/, "")
        .replace(/[；;]\s*$/, "")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 4)
    .join("；");

  return {
    translation: formatted || text.slice(0, 160),
    phonetic,
  };
}

async function translateSingleWord(
  word: string,
  itemId?: number,
): Promise<{ translation: string; phonetic?: string }> {
  const id = normalizeWordId(word);
  if (!id) return { translation: "" };

  const cached = wordTranslationCache.get(id);
  if (cached && cached.translation) {
    return cached;
  }

  const inflight = inFlightTranslations.get(id);
  if (inflight) {
    return inflight;
  }

  const promise = (async (): Promise<{
    translation: string;
    phonetic?: string;
  }> => {
    const dictSource = (getPref("dictSource") as string) || "bingdict";
    const translateSource = (getPref("translateSource") as string) || "bing";
    const candidates = Array.from(
      new Set([dictSource, "bingdict", translateSource, "bing", "googleapi"].filter(Boolean)),
    );
    const primaryService = candidates.shift() || "bingdict";

    const task: TranslateTask = {
      id: `vocab-${Zotero.Utilities.randomString()}-${Date.now()}`,
      type: "custom",
      raw: word,
      result: "",
      audio: [],
      service: primaryService,
      candidateServices: candidates,
      itemId,
      langfrom: "en",
      langto: (getPref("targetLanguage") as string) || "zh-CN",
      status: "waiting",
      extraTasks: [],
      silent: true,
    };

    try {
      const ok = await addon.data.translate.services.runTranslationTask(task, {
        noCheckZoteroItemLanguage: true,
        noDisplay: true,
      });
      if (ok && task.result) {
        const parsed = formatConciseTranslation(task.result);
        // Extract phonetic from audio metadata (e.g. BingDict puts `美 [ˈmɑnəˌɡræf]` in audio[0].text)
        let phonetic = parsed.phonetic;
        if (!phonetic && Array.isArray(task.audio) && task.audio.length > 0) {
          const firstAudioText = String(task.audio[0]?.text || "").trim();
          if (/\[[^\]]+\]/.test(firstAudioText)) {
            phonetic = firstAudioText.replace(/\s+/g, " ");
          }
        }
        const finalResult = {
          translation: parsed.translation,
          phonetic,
        };
        if (finalResult.translation) {
          wordTranslationCache.set(id, finalResult);
        }
        return finalResult;
      }
    } catch (e) {
      Zotero.debug(`Translate Vocab: translation failed for "${word}": ${String(e)}`);
    }
    return { translation: "" };
  })().finally(() => {
    inFlightTranslations.delete(id);
  });

  inFlightTranslations.set(id, promise);
  return promise;
}

export async function lookupWord(params: LookupWordParams): Promise<VocabEntry | null> {
  const cleanedWord = cleanWord(params.word);
  const wordId = normalizeWordId(cleanedWord);
  if (!wordId || wordId.length < 2) {
    return null;
  }

  const key = sanitizeDocKey(params.docKey);
  const doc = await loadDoc(key, params.docTitle || "");
  if (params.docTitle) {
    doc.title = params.docTitle;
  }

  const now = Date.now();
  const cleanSentence = normalizeReadableText(params.sentence || "");
  const pageLabel = params.pageLabel || String(params.pageIndex + 1);
  const voice = getSelectedVoice();
  const wordAudioInfo = getAudioInfo(cleanedWord, {
    category: "word",
    voiceId: voice.id,
  });
  const sentenceAudioInfo = cleanSentence
    ? getAudioInfo(cleanSentence, {
        category: "sentence",
        voiceId: voice.id,
      })
    : null;

  const cachedMeaning = wordTranslationCache.get(wordId);

  let entry = doc.entries.find((e) => e.id === wordId);
  if (entry) {
    entry.lookupCount = (entry.lookupCount || 1) + 1;
    entry.updatedAt = now;
    if (!entry.translation && cachedMeaning?.translation) {
      entry.translation = cachedMeaning.translation;
      entry.phonetic = entry.phonetic || cachedMeaning.phonetic;
    }
    if (!entry.sentence && cleanSentence) {
      entry.sentence = cleanSentence;
    }
    if (!entry.occurrences) {
      entry.occurrences = [
        {
          pageIndex: entry.pageIndex,
          pageLabel: entry.pageLabel,
          rects: entry.rects,
          sentence: entry.sentence,
        },
      ];
    }
    const alreadyRecorded = entry.occurrences.some(
      (o) =>
        o.pageIndex === params.pageIndex &&
        rectsApproximatelyEqual(o.rects, params.rects),
    );
    if (!alreadyRecorded && params.rects?.length) {
      entry.occurrences.push({
        pageIndex: params.pageIndex,
        pageLabel,
        rects: params.rects.map((r) => [...r]),
        sentence: cleanSentence,
      });
    }
    // Keep primary jump target at the most recently clicked occurrence if valid
    if (params.rects?.length) {
      entry.pageIndex = params.pageIndex;
      entry.pageLabel = pageLabel;
      entry.rects = params.rects.map((r) => [...r]);
      if (cleanSentence) {
        entry.sentence = cleanSentence;
      }
    }
    if (wordAudioInfo) {
      entry.wordAudio = wordAudioInfo.relPath;
      entry.voiceId = voice.id;
    }
    if (sentenceAudioInfo) {
      entry.sentenceAudio = sentenceAudioInfo.relPath;
    }
  } else {
    entry = {
      id: wordId,
      word: cleanedWord,
      phonetic: cachedMeaning?.phonetic,
      translation: cachedMeaning?.translation || "",
      sentence: cleanSentence,
      pageIndex: params.pageIndex,
      pageLabel,
      rects: (params.rects || []).map((r) => [...r]),
      occurrences: [
        {
          pageIndex: params.pageIndex,
          pageLabel,
          rects: (params.rects || []).map((r) => [...r]),
          sentence: cleanSentence,
        },
      ],
      wordAudio: wordAudioInfo?.relPath,
      sentenceAudio: sentenceAudioInfo?.relPath,
      voiceId: voice.id,
      lookupCount: 1,
      createdAt: now,
      updatedAt: now,
    };
    // Newest words at the top of the document vocabulary book
    doc.entries.unshift(entry);
  }

  scheduleDocSave(key);
  emitDocUpdate(key);

  // 1. Auto-read the clicked word with online neural TTS (and save permanently to audio/words/...)
  if (params.autoSpeak !== false) {
    void speakText(cleanedWord, {
      category: "word",
      sourceId: `vocab-word:${wordId}`,
      voiceId: voice.id,
    }).then((relPath) => {
      if (relPath && entry && entry.wordAudio !== relPath) {
        entry.wordAudio = relPath;
        scheduleDocSave(key);
      }
    });
  } else {
    void prefetchSpeech(cleanedWord, { category: "word", voiceId: voice.id });
  }

  // 2. Background prefetch & permanent save of the example sentence audio (audio/sentences/...)
  if (cleanSentence && hasReadableText(cleanSentence)) {
    void prefetchSpeech(cleanSentence, {
      category: "sentence",
      voiceId: voice.id,
    }).then((relPath) => {
      if (relPath && entry && entry.sentenceAudio !== relPath) {
        entry.sentenceAudio = relPath;
        scheduleDocSave(key);
      }
    });
  }

  // 3. Auto-translate word to Chinese if not yet translated
  // (entry was already emitted & audio started above, so awaiting translation here
  // cleanly delivers the resolved meaning to the popup without delaying audio/underlines)
  if (!entry.translation) {
    try {
      const { translation, phonetic } = await translateSingleWord(
        cleanedWord,
        params.itemId,
      );
      if (entry) {
        if (translation) {
          entry.translation = translation;
        }
        if (phonetic && !entry.phonetic) {
          entry.phonetic = phonetic;
        }
        entry.updatedAt = Date.now();
        scheduleDocSave(key);
        emitDocUpdate(key);
      }
    } catch (e) {
      Zotero.debug(`Translate Vocab: translation failed for "${cleanedWord}": ${String(e)}`);
    }
  }

  return cloneEntries([entry])[0];
}

export async function deleteWord(
  docKey: string,
  wordId: string,
): Promise<VocabEntry[]> {
  const key = sanitizeDocKey(docKey);
  const doc = await loadDoc(key);
  const normId = normalizeWordId(wordId);
  const before = doc.entries.length;
  doc.entries = doc.entries.filter((e) => e.id !== normId);
  if (doc.entries.length !== before) {
    scheduleDocSave(key);
    emitDocUpdate(key);
  }
  return cloneEntries(doc.entries);
}
