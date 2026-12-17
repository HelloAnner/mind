import { getPref } from "../utils/prefs";
import { TranslateTask } from "../utils/task";
import {
  canonicalAudioKey,
  deleteAudioFile,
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

export interface VocabExample {
  id: string;
  docKey: string;
  docTitle: string;
  pageIndex: number;
  pageLabel: string;
  rects: number[][];
  sentence: string;
  sentenceTranslation?: string;
  sentenceAudio?: string;
  createdAt: number;
  isCurrentDoc?: boolean;
}

/**
 * Canonical global vocabulary record stored once in ~/Zotero/mind-vocab/words.json.
 * Accumulates examples across all documents while referencing a single canonical word MP3.
 */
export interface GlobalVocabWord {
  id: string;
  word: string;
  phonetic?: string;
  translation: string;
  wordAudio?: string;
  voiceId?: string;
  docKeys: string[];
  examples: VocabExample[];
  lookupCount: number;
  createdAt: number;
  updatedAt: number;
}

interface GlobalWordsFile {
  version: 2;
  updatedAt: number;
  words: Record<string, GlobalVocabWord>;
}

/**
 * Per-document position & occurrence ledger stored in ~/Zotero/mind-vocab/docs/<docKey>.json.
 */
export interface VocabDocWordRef {
  id: string;
  word: string;
  pageIndex: number;
  pageLabel: string;
  rects: number[][];
  occurrences: VocabOccurrence[];
  lookupCount: number;
  createdAt: number;
  updatedAt: number;
  // Legacy v1 inline fields (migrated automatically into words.json on load)
  phonetic?: string;
  translation?: string;
  sentence?: string;
  wordAudio?: string;
  sentenceAudio?: string;
  voiceId?: string;
}

interface VocabDocFile {
  version: 2;
  docKey: string;
  title: string;
  updatedAt: number;
  entries: VocabDocWordRef[];
}

interface VocabIndexDocMeta {
  docKey: string;
  title: string;
  count: number;
  updatedAt: number;
}

interface VocabIndexFile {
  version: 2;
  updatedAt: number;
  totalUniqueWords: number;
  docs: Record<string, VocabIndexDocMeta>;
}

/**
 * Hydrated view model consumed by the Reader sidebar & PDF underline layer.
 * Combines per-doc positions with the global word index and ALL cross-document examples.
 */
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
  examples: VocabExample[];
  docKey: string;
  docTitle: string;
  docKeys: string[];
  docCount: number;
  wordAudio?: string;
  sentenceAudio?: string;
  voiceId?: string;
  lookupCount: number;
  globalLookupCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface VocabSnapshot {
  docKey: string;
  entries: VocabEntry[];
  allEntries: VocabEntry[];
  stats: {
    docWordCount: number;
    totalUniqueWords: number;
    totalDocs: number;
  };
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

type VocabListener = (snapshot: VocabSnapshot) => void;

const docCache = new Map<string, VocabDocFile>();
const docLoadPromises = new Map<string, Promise<VocabDocFile>>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const dirtyDocs = new Set<string>();
const subscribers = new Map<string, Set<VocabListener>>();

const inFlightTranslations = new Map<
  string,
  Promise<{ translation: string; phonetic?: string }>
>();
const inFlightSentenceTranslations = new Map<string, Promise<string>>();

let globalWordsCache: GlobalWordsFile | null = null;
let globalWordsLoadPromise: Promise<GlobalWordsFile> | null = null;
let globalWordsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let globalWordsDirty = false;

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

function getWordsIndexPath(): string {
  return PathUtils.join(getVocabRootDir(), "words.json");
}

function sanitizeDocKey(docKey: string): string {
  return String(docKey || "unknown").replace(/[^A-Za-z0-9_-]/g, "_");
}

function getDocFilePath(docKey: string): string {
  return PathUtils.join(getDocsDir(), `${sanitizeDocKey(docKey)}.json`);
}

function shortHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function cleanWord(raw: string): string {
  return normalizeReadableText(raw)
    .replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "")
    .replace(/\u2019/g, "'")
    .trim();
}

function normalizeWordId(raw: string): string {
  return cleanWord(raw).toLowerCase();
}

function makeExampleId(docKey: string, sentence: string): string {
  const key = canonicalAudioKey(sentence, "sentence") || sentence.toLowerCase();
  return shortHash(`${sanitizeDocKey(docKey)}|${key}`);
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
        indexCache = {
          version: 2,
          updatedAt: parsed.updatedAt || Date.now(),
          totalUniqueWords: parsed.totalUniqueWords || 0,
          docs: parsed.docs,
        };
        return indexCache;
      }
    }
  } catch (e) {
    Zotero.debug(`Translate Vocab: failed to read index.json: ${String(e)}`);
  }
  indexCache = {
    version: 2,
    updatedAt: Date.now(),
    totalUniqueWords: 0,
    docs: {},
  };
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
    if (globalWordsCache) {
      indexCache.totalUniqueWords = Object.keys(globalWordsCache.words).length;
    }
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
  if (globalWordsCache) {
    idx.totalUniqueWords = Object.keys(globalWordsCache.words).length;
  }
  scheduleIndexSave();
}

function scheduleGlobalWordsSave() {
  globalWordsDirty = true;
  if (globalWordsSaveTimer) {
    clearTimeout(globalWordsSaveTimer);
  }
  globalWordsSaveTimer = setTimeout(() => {
    globalWordsSaveTimer = null;
    void flushGlobalWordsNow();
  }, 250);
}

async function flushGlobalWordsNow(): Promise<void> {
  if (!globalWordsDirty || !globalWordsCache) return;
  globalWordsDirty = false;
  try {
    globalWordsCache.updatedAt = Date.now();
    await writeJsonAtomic(getWordsIndexPath(), globalWordsCache);
    if (indexCache) {
      indexCache.totalUniqueWords = Object.keys(globalWordsCache.words).length;
      scheduleIndexSave();
    }
  } catch (e) {
    Zotero.debug(`Translate Vocab: failed to save words.json: ${String(e)}`);
  }
}

function upsertGlobalExample(
  globalWord: GlobalVocabWord,
  candidate: {
    docKey: string;
    docTitle: string;
    pageIndex: number;
    pageLabel: string;
    rects: number[][];
    sentence: string;
    sentenceTranslation?: string;
    sentenceAudio?: string;
    createdAt?: number;
  },
): boolean {
  const sentence = normalizeReadableText(candidate.sentence || "");
  if (!sentence) return false;
  const exId = makeExampleId(candidate.docKey, sentence);
  const existing = globalWord.examples.find((ex) => ex.id === exId);
  const sentInfo = getAudioInfo(sentence, { category: "sentence" });
  const canonicalSentAudio = sentInfo?.relPath || candidate.sentenceAudio;

  if (existing) {
    let changed = false;
    if (candidate.docTitle && existing.docTitle !== candidate.docTitle) {
      existing.docTitle = candidate.docTitle;
      changed = true;
    }
    if (canonicalSentAudio && existing.sentenceAudio !== canonicalSentAudio) {
      existing.sentenceAudio = canonicalSentAudio;
      changed = true;
    }
    if (candidate.sentenceTranslation && !existing.sentenceTranslation) {
      existing.sentenceTranslation = candidate.sentenceTranslation;
      changed = true;
    }
    if (candidate.rects?.length && !existing.rects?.length) {
      existing.rects = candidate.rects.map((r) => [...r]);
      changed = true;
    }
    return changed;
  }

  globalWord.examples.unshift({
    id: exId,
    docKey: sanitizeDocKey(candidate.docKey),
    docTitle: candidate.docTitle || "",
    pageIndex: candidate.pageIndex,
    pageLabel: candidate.pageLabel || String(candidate.pageIndex + 1),
    rects: (candidate.rects || []).map((r) => [...r]),
    sentence,
    sentenceTranslation: candidate.sentenceTranslation || undefined,
    sentenceAudio: canonicalSentAudio,
    createdAt: candidate.createdAt || Date.now(),
  });
  return true;
}

function mergeDocRefIntoGlobalWords(
  store: GlobalWordsFile,
  docKey: string,
  docTitle: string,
  ref: VocabDocWordRef,
): boolean {
  const wordId = normalizeWordId(ref.id || ref.word);
  if (!wordId || wordId.length < 2) return false;

  const cleaned = cleanWord(ref.word || wordId) || wordId;
  const canonicalWordAudio = getAudioInfo(cleaned, { category: "word" })?.relPath;
  let gw = store.words[wordId];
  let changed = false;

  if (!gw) {
    gw = {
      id: wordId,
      word: cleaned,
      phonetic: ref.phonetic,
      translation: ref.translation || "",
      wordAudio: canonicalWordAudio,
      voiceId: ref.voiceId,
      docKeys: [docKey],
      examples: [],
      lookupCount: ref.lookupCount || 1,
      createdAt: ref.createdAt || Date.now(),
      updatedAt: ref.updatedAt || Date.now(),
    };
    store.words[wordId] = gw;
    changed = true;
  } else {
    if (!gw.docKeys.includes(docKey)) {
      gw.docKeys.push(docKey);
      changed = true;
    }
    if (!gw.translation && ref.translation) {
      gw.translation = ref.translation;
      changed = true;
    }
    if (!gw.phonetic && ref.phonetic) {
      gw.phonetic = ref.phonetic;
      changed = true;
    }
    if (canonicalWordAudio && gw.wordAudio !== canonicalWordAudio) {
      gw.wordAudio = canonicalWordAudio;
      changed = true;
    }
  }

  const occs = Array.isArray(ref.occurrences) && ref.occurrences.length
    ? ref.occurrences
    : (ref.sentence
        ? [
            {
              pageIndex: ref.pageIndex,
              pageLabel: ref.pageLabel,
              rects: ref.rects || [],
              sentence: ref.sentence,
            },
          ]
        : []);

  for (const occ of occs) {
    if (occ?.sentence) {
      if (
        upsertGlobalExample(gw, {
          docKey,
          docTitle,
          pageIndex: occ.pageIndex,
          pageLabel: occ.pageLabel,
          rects: occ.rects || [],
          sentence: occ.sentence,
          sentenceAudio: ref.sentenceAudio,
          createdAt: ref.createdAt,
        })
      ) {
        changed = true;
      }
    }
  }

  return changed;
}

async function backfillGlobalWordsFromExistingDocs(
  store: GlobalWordsFile,
): Promise<boolean> {
  let changed = false;
  try {
    const docsDir = getDocsDir();
    if (!(await IOUtils.exists(docsDir))) return false;
    const children = await IOUtils.getChildren(docsDir);
    for (const childPath of children) {
      if (!childPath.endsWith(".json")) continue;
      try {
        const text = await IOUtils.readUTF8(childPath);
        const parsed = JSON.parse(text);
        if (!parsed || !Array.isArray(parsed.entries)) continue;
        const docKey = sanitizeDocKey(
          parsed.docKey || PathUtils.filename(childPath).replace(/\.json$/i, ""),
        );
        const docTitle = parsed.title || "";
        for (const entry of parsed.entries as VocabDocWordRef[]) {
          if (mergeDocRefIntoGlobalWords(store, docKey, docTitle, entry)) {
            changed = true;
          }
        }
      } catch (_) {}
    }
  } catch (_) {}
  return changed;
}

async function loadGlobalWords(): Promise<GlobalWordsFile> {
  if (globalWordsCache) {
    return globalWordsCache;
  }
  if (globalWordsLoadPromise) {
    return globalWordsLoadPromise;
  }

  globalWordsLoadPromise = (async (): Promise<GlobalWordsFile> => {
    const wordsPath = getWordsIndexPath();
    let store: GlobalWordsFile | null = null;
    let needsSave = false;

    try {
      if (await IOUtils.exists(wordsPath)) {
        const text = await IOUtils.readUTF8(wordsPath);
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && parsed.words) {
          store = {
            version: 2,
            updatedAt: parsed.updatedAt || Date.now(),
            words: parsed.words,
          };
          // Normalize any legacy per-voice paths in existing words.json to canonical single-copy paths
          for (const gw of Object.values(store.words)) {
            if (!gw) continue;
            if (!Array.isArray(gw.docKeys)) gw.docKeys = [];
            if (!Array.isArray(gw.examples)) gw.examples = [];
            const canonicalWordAudio = getAudioInfo(gw.word || gw.id, {
              category: "word",
            })?.relPath;
            if (canonicalWordAudio && gw.wordAudio !== canonicalWordAudio) {
              gw.wordAudio = canonicalWordAudio;
              needsSave = true;
            }
            for (const ex of gw.examples) {
              const canonicalSentAudio = getAudioInfo(ex.sentence, {
                category: "sentence",
              })?.relPath;
              if (canonicalSentAudio && ex.sentenceAudio !== canonicalSentAudio) {
                ex.sentenceAudio = canonicalSentAudio;
                needsSave = true;
              }
            }
          }
        }
      }
    } catch (e) {
      Zotero.debug(`Translate Vocab: failed to read words.json: ${String(e)}`);
    }

    if (!store) {
      store = {
        version: 2,
        updatedAt: Date.now(),
        words: {},
      };
      const migrated = await backfillGlobalWordsFromExistingDocs(store);
      if (migrated) {
        needsSave = true;
      }
    }

    globalWordsCache = store;
    if (needsSave) {
      scheduleGlobalWordsSave();
    }
    return store;
  })().finally(() => {
    globalWordsLoadPromise = null;
  });

  return globalWordsLoadPromise;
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
    const store = await loadGlobalWords();
    const filePath = getDocFilePath(key);
    try {
      if (await IOUtils.exists(filePath)) {
        const text = await IOUtils.readUTF8(filePath);
        const parsed = JSON.parse(text);
        if (parsed && Array.isArray(parsed.entries)) {
          const title = parsed.title || docTitle || "";
          let migratedGlobal = false;
          let migratedDoc = parsed.version !== 2;

          const entries: VocabDocWordRef[] = [];
          for (const raw of parsed.entries as VocabDocWordRef[]) {
            if (!raw) continue;
            const id = normalizeWordId(raw.id || raw.word);
            if (!id) continue;
            if (mergeDocRefIntoGlobalWords(store, key, title, raw)) {
              migratedGlobal = true;
            }
            entries.push({
              id,
              word: cleanWord(raw.word || id) || id,
              pageIndex: raw.pageIndex ?? 0,
              pageLabel: raw.pageLabel || String((raw.pageIndex ?? 0) + 1),
              rects: Array.isArray(raw.rects) ? raw.rects : [],
              occurrences:
                Array.isArray(raw.occurrences) && raw.occurrences.length
                  ? raw.occurrences
                  : [
                      {
                        pageIndex: raw.pageIndex ?? 0,
                        pageLabel: raw.pageLabel || String((raw.pageIndex ?? 0) + 1),
                        rects: Array.isArray(raw.rects) ? raw.rects : [],
                        sentence: raw.sentence || "",
                      },
                    ],
              lookupCount: raw.lookupCount || 1,
              createdAt: raw.createdAt || Date.now(),
              updatedAt: raw.updatedAt || Date.now(),
            });
          }

          const doc: VocabDocFile = {
            version: 2,
            docKey: key,
            title,
            updatedAt: parsed.updatedAt || Date.now(),
            entries,
          };
          docCache.set(key, doc);
          if (migratedGlobal) {
            scheduleGlobalWordsSave();
          }
          if (migratedDoc) {
            scheduleDocSave(key);
          }
          return doc;
        }
      }
    } catch (e) {
      Zotero.debug(`Translate Vocab: failed to load doc ${key}: ${String(e)}`);
    }

    const emptyDoc: VocabDocFile = {
      version: 2,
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
  const timer = saveTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(key);
  }
  if (!dirtyDocs.has(key)) return;
  dirtyDocs.delete(key);
  const doc = docCache.get(key);
  if (!doc) return;
  try {
    doc.updatedAt = Date.now();
    if (doc.entries.length === 0) {
      await IOUtils.remove(getDocFilePath(key), { ignoreAbsent: true });
    } else {
      await writeJsonAtomic(getDocFilePath(key), doc);
    }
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
  if (globalWordsSaveTimer) {
    clearTimeout(globalWordsSaveTimer);
    globalWordsSaveTimer = null;
  }
  if (indexSaveTimer) {
    clearTimeout(indexSaveTimer);
    indexSaveTimer = null;
  }
  const keys = Array.from(dirtyDocs);
  for (const key of keys) {
    await flushDocNow(key);
  }
  await flushGlobalWordsNow();
  await flushIndexNow();
}

function sortExamplesForDoc(
  examples: VocabExample[],
  currentDocKey?: string,
): VocabExample[] {
  const mapped = examples.map((ex) => ({
    ...ex,
    rects: (ex.rects || []).map((r) => [...r]),
    isCurrentDoc: currentDocKey ? ex.docKey === currentDocKey : false,
  }));
  mapped.sort((a, b) => {
    if (a.isCurrentDoc !== b.isCurrentDoc) {
      return a.isCurrentDoc ? -1 : 1;
    }
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
  return mapped;
}

function hydrateDocEntry(
  ref: VocabDocWordRef,
  doc: VocabDocFile,
  store: GlobalWordsFile,
): VocabEntry {
  const gw = store.words[ref.id];
  const examples = sortExamplesForDoc(gw?.examples || [], doc.docKey);
  const currentDocExample = examples.find((ex) => ex.docKey === doc.docKey);
  const primaryExample = currentDocExample || examples[0];
  const docKeys = gw?.docKeys?.length ? [...gw.docKeys] : [doc.docKey];

  return {
    id: ref.id,
    word: gw?.word || ref.word,
    phonetic: gw?.phonetic,
    translation: gw?.translation || "",
    sentence: primaryExample?.sentence || ref.occurrences?.[0]?.sentence || "",
    pageIndex: ref.pageIndex,
    pageLabel: ref.pageLabel,
    rects: (ref.rects || []).map((r) => [...r]),
    occurrences: (ref.occurrences || []).map((o) => ({
      ...o,
      rects: (o.rects || []).map((r) => [...r]),
    })),
    examples,
    docKey: doc.docKey,
    docTitle: doc.title || "",
    docKeys,
    docCount: docKeys.length,
    wordAudio: gw?.wordAudio,
    sentenceAudio: primaryExample?.sentenceAudio,
    voiceId: gw?.voiceId,
    lookupCount: ref.lookupCount || 1,
    globalLookupCount: gw?.lookupCount || ref.lookupCount || 1,
    createdAt: ref.createdAt,
    updatedAt: Math.max(ref.updatedAt || 0, gw?.updatedAt || 0),
  };
}

function hydrateGlobalEntry(
  gw: GlobalVocabWord,
  currentDocKey?: string,
): VocabEntry {
  const examples = sortExamplesForDoc(gw.examples || [], currentDocKey);
  const primary = examples[0];
  const docKeys = Array.isArray(gw.docKeys) ? [...gw.docKeys] : [];

  return {
    id: gw.id,
    word: gw.word,
    phonetic: gw.phonetic,
    translation: gw.translation || "",
    sentence: primary?.sentence || "",
    pageIndex: primary?.pageIndex ?? 0,
    pageLabel: primary?.pageLabel || String((primary?.pageIndex ?? 0) + 1),
    rects: primary?.rects ? primary.rects.map((r) => [...r]) : [],
    occurrences: primary
      ? [
          {
            pageIndex: primary.pageIndex,
            pageLabel: primary.pageLabel,
            rects: primary.rects.map((r) => [...r]),
            sentence: primary.sentence,
          },
        ]
      : [],
    examples,
    docKey: primary?.docKey || docKeys[0] || "",
    docTitle: primary?.docTitle || "",
    docKeys,
    docCount: Math.max(docKeys.length, new Set(examples.map((e) => e.docKey)).size),
    wordAudio: gw.wordAudio,
    sentenceAudio: primary?.sentenceAudio,
    voiceId: gw.voiceId,
    lookupCount: gw.lookupCount || 1,
    globalLookupCount: gw.lookupCount || 1,
    createdAt: gw.createdAt,
    updatedAt: gw.updatedAt,
  };
}

function buildSnapshotSync(
  docKey: string,
  doc: VocabDocFile,
  store: GlobalWordsFile,
): VocabSnapshot {
  const entries = doc.entries.map((ref) => hydrateDocEntry(ref, doc, store));
  const allWords = Object.values(store.words)
    .filter((w) => w && w.id)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const allEntries = allWords.map((gw) => hydrateGlobalEntry(gw, docKey));
  const totalDocs = indexCache
    ? Object.keys(indexCache.docs).length
    : new Set(allWords.flatMap((w) => w.docKeys || [])).size;

  return {
    docKey,
    entries,
    allEntries,
    stats: {
      docWordCount: entries.length,
      totalUniqueWords: allWords.length,
      totalDocs,
    },
  };
}

function emitUpdateToAllSubscribers() {
  if (!globalWordsCache) return;
  for (const [subDocKey, listeners] of subscribers) {
    if (!listeners || listeners.size === 0) continue;
    const doc = docCache.get(subDocKey);
    if (!doc) continue;
    const snapshot = buildSnapshotSync(subDocKey, doc, globalWordsCache);
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch (_) {}
    }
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
    const s = subscribers.get(key);
    if (!s) return;
    s.delete(listener);
    if (s.size === 0) {
      subscribers.delete(key);
    }
  };
}

export async function getVocabSnapshot(
  docKey: string,
  docTitle = "",
): Promise<VocabSnapshot> {
  const key = sanitizeDocKey(docKey);
  const [store, doc] = await Promise.all([
    loadGlobalWords(),
    loadDoc(key, docTitle),
    loadIndex(),
  ]);
  // Refresh docTitle in existing global examples if it was previously empty
  if (docTitle) {
    let titleUpdated = false;
    for (const ref of doc.entries) {
      const gw = store.words[ref.id];
      if (!gw) continue;
      for (const ex of gw.examples) {
        if (ex.docKey === key && !ex.docTitle) {
          ex.docTitle = docTitle;
          titleUpdated = true;
        }
      }
    }
    if (titleUpdated) {
      scheduleGlobalWordsSave();
    }
  }
  scheduleMissingTranslationBackfill(store);
  return buildSnapshotSync(key, doc, store);
}

export async function getDocVocab(
  docKey: string,
  docTitle = "",
): Promise<VocabEntry[]> {
  const snap = await getVocabSnapshot(docKey, docTitle);
  return snap.entries;
}

export async function getAllVocab(): Promise<VocabEntry[]> {
  const store = await loadGlobalWords();
  scheduleMissingTranslationBackfill(store);
  return Object.values(store.words)
    .filter((w) => w && w.id)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((gw) => hydrateGlobalEntry(gw));
}

const backfillAttemptedWords = new Set<string>();
const backfillAttemptedSentences = new Set<string>();
const sentenceBackfillQueue: string[] = [];
let sentenceBackfillActive = 0;
const MAX_SENTENCE_BACKFILL_CONCURRENCY = 2;

function findCachedSentenceTranslation(
  store: GlobalWordsFile,
  sentence: string,
): string {
  const targetKey = canonicalAudioKey(sentence, "sentence");
  if (!targetKey) return "";
  for (const gw of Object.values(store.words)) {
    if (!gw?.examples?.length) continue;
    for (const ex of gw.examples) {
      if (
        ex.sentenceTranslation &&
        canonicalAudioKey(ex.sentence, "sentence") === targetKey
      ) {
        return ex.sentenceTranslation;
      }
    }
  }
  return "";
}

function applySentenceTranslationToStore(
  store: GlobalWordsFile,
  sentence: string,
  translation: string,
): boolean {
  const cleanTrans = String(translation || "").trim();
  const targetKey = canonicalAudioKey(sentence, "sentence");
  if (!cleanTrans || !targetKey) return false;
  let updated = false;
  for (const gw of Object.values(store.words)) {
    if (!gw?.examples?.length) continue;
    for (const ex of gw.examples) {
      if (
        !ex.sentenceTranslation &&
        canonicalAudioKey(ex.sentence, "sentence") === targetKey
      ) {
        ex.sentenceTranslation = cleanTrans;
        updated = true;
      }
    }
  }
  return updated;
}

function pumpSentenceBackfillQueue(store: GlobalWordsFile) {
  while (
    sentenceBackfillActive < MAX_SENTENCE_BACKFILL_CONCURRENCY &&
    sentenceBackfillQueue.length > 0
  ) {
    const sentence = sentenceBackfillQueue.shift()!;
    sentenceBackfillActive++;
    void translateExampleSentence(sentence)
      .then((translated) => {
        if (translated && applySentenceTranslationToStore(store, sentence, translated)) {
          scheduleGlobalWordsSave();
          emitUpdateToAllSubscribers();
        }
      })
      .finally(() => {
        sentenceBackfillActive--;
        pumpSentenceBackfillQueue(store);
      });
  }
}

function scheduleMissingTranslationBackfill(store: GlobalWordsFile) {
  const missingWords = Object.values(store.words).filter(
    (gw) => gw && gw.id && !gw.translation && !backfillAttemptedWords.has(gw.id),
  );
  for (const gw of missingWords) {
    backfillAttemptedWords.add(gw.id);
    void translateSingleWord(gw.word || gw.id).then(({ translation, phonetic }) => {
      if (store.words[gw.id] !== gw) return;
      if (translation) {
        gw.translation = translation;
        if (phonetic && !gw.phonetic) {
          gw.phonetic = phonetic;
        }
        gw.updatedAt = Date.now();
        scheduleGlobalWordsSave();
        emitUpdateToAllSubscribers();
      }
    });
  }

  // Also backfill Chinese translations for existing example sentences
  let reusedAny = false;
  for (const gw of Object.values(store.words)) {
    if (!gw?.examples?.length) continue;
    for (const ex of gw.examples) {
      if (!ex.sentence || ex.sentenceTranslation) continue;
      if (!hasReadableText(ex.sentence)) continue;
      const cached = findCachedSentenceTranslation(store, ex.sentence);
      if (cached) {
        ex.sentenceTranslation = cached;
        reusedAny = true;
        continue;
      }
      const sentKey = canonicalAudioKey(ex.sentence, "sentence");
      if (!sentKey || backfillAttemptedSentences.has(sentKey)) continue;
      backfillAttemptedSentences.add(sentKey);
      sentenceBackfillQueue.push(ex.sentence);
    }
  }
  if (reusedAny) {
    scheduleGlobalWordsSave();
    emitUpdateToAllSubscribers();
  }
  if (sentenceBackfillQueue.length > 0) {
    pumpSentenceBackfillQueue(store);
  }
}

function rectsApproximatelyEqual(a: number[][], b: number[][]): boolean {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  for (let i = 0; i < a.length; i++) {
    const ra = a[i];
    const rb = b[i];
    if (!ra || !rb || ra.length < 4 || rb.length < 4) return false;
    for (let j = 0; j < 4; j++) {
      if (Math.abs(ra[j] - rb[j]) > 2.5) return false;
    }
  }
  return true;
}

function parseDictionaryResult(
  rawResult: string,
  sourceWord: string,
): { translation: string; phonetic?: string } {
  const cleaned = String(rawResult || "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!cleaned) {
    return { translation: "" };
  }

  let phonetic: string | undefined;
  const lines = cleaned
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const keptLines: string[] = [];
  for (const line of lines) {
    if (
      /^(美|英|US|UK|IPA)?\s*[\[\/][^\]\/]{1,64}[\]\/]/.test(line) &&
      !/[\u4e00-\u9fff]/.test(line)
    ) {
      if (!phonetic) {
        phonetic = line;
      }
      continue;
    }
    const inlinePhonetic = line.match(
      /^((?:美|英)\s*\[[^\]]+\](?:\s*[，,]\s*(?:美|英)\s*\[[^\]]+\])?)\s*[，,]?\s*(.+)$/,
    );
    if (inlinePhonetic) {
      if (!phonetic) {
        phonetic = inlinePhonetic[1].trim();
      }
      if (inlinePhonetic[2].trim()) {
        keptLines.push(inlinePhonetic[2].trim());
      }
      continue;
    }
    if (line.toLowerCase() === sourceWord.toLowerCase()) {
      continue;
    }
    keptLines.push(line);
  }

  let translation = keptLines.join("；").replace(/；+/g, "；").trim();
  if (!translation) {
    translation = cleaned;
  }
  if (translation.length > 140) {
    translation = `${translation.slice(0, 138).trim()}…`;
  }
  return { translation, phonetic };
}

async function translateSingleWord(
  word: string,
  itemId?: number,
): Promise<{ translation: string; phonetic?: string }> {
  const id = normalizeWordId(word);
  if (!id) return { translation: "" };

  const store = await loadGlobalWords();
  const cached = store.words[id];
  if (cached?.translation) {
    return {
      translation: cached.translation,
      phonetic: cached.phonetic,
    };
  }

  const inflight = inFlightTranslations.get(id);
  if (inflight) {
    return inflight;
  }

  const promise = (async (): Promise<{
    translation: string;
    phonetic?: string;
  }> => {
    const dictSource = String(getPref("dictSource") || "bingdict");
    const translateSource = String(getPref("translateSource") || "bing");
    const candidates = Array.from(
      new Set(
        [dictSource, "bingdict", translateSource, "bing", "googleapi"].filter(
          Boolean,
        ),
      ),
    );
    const targetLang = String(getPref("targetLanguage") || "zh-CN");

    for (const serviceId of candidates) {
      const task: TranslateTask = {
        id: `vocab-${Zotero.Utilities.randomString()}-${Date.now()}`,
        type: "custom",
        raw: word,
        result: "",
        audio: [],
        service: serviceId,
        candidateServices: [],
        itemId,
        langfrom: "en",
        langto: targetLang,
        status: "waiting",
        extraTasks: [],
        silent: true,
      };

      try {
        const ok = await addon.data.translate.services.runTranslationTask(task, {
          noCheckZoteroItemLanguage: true,
          noDisplay: true,
          noCache: true,
        });
        if (ok && task.result?.trim()) {
          const parsed = parseDictionaryResult(task.result, word);
          let phonetic = parsed.phonetic;
          if (!phonetic && Array.isArray(task.audio) && task.audio.length > 0) {
            const firstAudioText = String(task.audio[0]?.text || "").trim();
            if (/\[[^\]]+\]/.test(firstAudioText)) {
              phonetic = firstAudioText.replace(/\s+/g, " ");
            }
          }
          if (parsed.translation) {
            return {
              translation: parsed.translation,
              phonetic,
            };
          }
        }
      } catch (e) {
        Zotero.debug(
          `Translate Vocab: service "${serviceId}" failed for "${word}": ${String(e)}`,
        );
      }
    }
    return { translation: "" };
  })().finally(() => {
    inFlightTranslations.delete(id);
  });

  inFlightTranslations.set(id, promise);
  return promise;
}

async function translateExampleSentence(
  sentence: string,
  itemId?: number,
): Promise<string> {
  const cleaned = normalizeReadableText(sentence);
  if (!cleaned || !hasReadableText(cleaned)) return "";
  const sentKey = canonicalAudioKey(cleaned, "sentence");
  if (!sentKey) return "";

  const store = await loadGlobalWords();
  const cached = findCachedSentenceTranslation(store, cleaned);
  if (cached) return cached;

  const inflight = inFlightSentenceTranslations.get(sentKey);
  if (inflight) return inflight;

  const promise = (async (): Promise<string> => {
    const translateSource = String(getPref("translateSource") || "bing");
    const targetLang = String(getPref("targetLanguage") || "zh-CN");
    const candidates = Array.from(
      new Set([translateSource, "bing", "googleapi"].filter(Boolean)),
    ).filter((id) => {
      const svc = addon.data.translate.services.getServiceById(id);
      return svc && svc.type !== "word";
    });

    for (const serviceId of candidates) {
      const task: TranslateTask = {
        id: `vocab-sent-${Zotero.Utilities.randomString()}-${Date.now()}`,
        type: "custom",
        raw: cleaned,
        result: "",
        audio: [],
        service: serviceId,
        candidateServices: [],
        itemId,
        langfrom: "en",
        langto: targetLang,
        status: "waiting",
        extraTasks: [],
        silent: true,
      };

      try {
        const ok = await addon.data.translate.services.runTranslationTask(task, {
          noCheckZoteroItemLanguage: true,
          noDisplay: true,
          noCache: true,
        });
        const translated = String(task.result || "")
          .replace(/\r\n/g, "\n")
          .replace(/\s*\n+\s*/g, " ")
          .trim();
        if (ok && translated && translated.toLowerCase() !== cleaned.toLowerCase()) {
          return translated;
        }
      } catch (e) {
        Zotero.debug(
          `Translate Vocab: sentence service "${serviceId}" failed: ${String(e)}`,
        );
      }
    }
    return "";
  })().finally(() => {
    inFlightSentenceTranslations.delete(sentKey);
  });

  inFlightSentenceTranslations.set(sentKey, promise);
  return promise;
}

export async function lookupWord(
  params: LookupWordParams,
): Promise<VocabEntry | null> {
  const cleanedWord = cleanWord(params.word);
  const wordId = normalizeWordId(cleanedWord);
  if (!wordId || wordId.length < 2) {
    return null;
  }

  const key = sanitizeDocKey(params.docKey);
  const [store, doc] = await Promise.all([
    loadGlobalWords(),
    loadDoc(key, params.docTitle || ""),
    loadIndex(),
  ]);

  if (params.docTitle) {
    doc.title = params.docTitle;
  }
  const docTitle = doc.title || params.docTitle || "";

  const now = Date.now();
  const cleanSentence = normalizeReadableText(params.sentence || "");
  const pageLabel = params.pageLabel || String(params.pageIndex + 1);
  const voice = getSelectedVoice();

  // Strictly single-copy canonical audio paths (independent of voice & document)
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

  // 1. Upsert canonical global word record in words.json
  let gw = store.words[wordId];
  if (gw) {
    gw.lookupCount = (gw.lookupCount || 1) + 1;
    gw.updatedAt = now;
    if (!gw.docKeys.includes(key)) {
      gw.docKeys.push(key);
    }
    if (wordAudioInfo && !gw.wordAudio) {
      gw.wordAudio = wordAudioInfo.relPath;
      gw.voiceId = gw.voiceId || voice.id;
    }
  } else {
    gw = {
      id: wordId,
      word: cleanedWord,
      phonetic: undefined,
      translation: "",
      wordAudio: wordAudioInfo?.relPath,
      voiceId: voice.id,
      docKeys: [key],
      examples: [],
      lookupCount: 1,
      createdAt: now,
      updatedAt: now,
    };
    store.words[wordId] = gw;
  }

  // Accumulate example sentence from this document alongside examples from all other documents
  const cachedSentenceTranslation = cleanSentence
    ? findCachedSentenceTranslation(store, cleanSentence)
    : "";
  if (cleanSentence) {
    upsertGlobalExample(gw, {
      docKey: key,
      docTitle,
      pageIndex: params.pageIndex,
      pageLabel,
      rects: params.rects || [],
      sentence: cleanSentence,
      sentenceTranslation: cachedSentenceTranslation || undefined,
      sentenceAudio: sentenceAudioInfo?.relPath,
      createdAt: now,
    });
  }

  // 2. Upsert per-document position reference in docs/<docKey>.json
  let ref = doc.entries.find((e) => e.id === wordId);
  if (ref) {
    ref.lookupCount = (ref.lookupCount || 1) + 1;
    ref.updatedAt = now;
    if (!ref.occurrences) {
      ref.occurrences = [
        {
          pageIndex: ref.pageIndex,
          pageLabel: ref.pageLabel,
          rects: ref.rects,
          sentence: cleanSentence,
        },
      ];
    }
    const alreadyRecorded = ref.occurrences.some(
      (o) =>
        o.pageIndex === params.pageIndex &&
        rectsApproximatelyEqual(o.rects, params.rects),
    );
    if (!alreadyRecorded && params.rects?.length) {
      ref.occurrences.push({
        pageIndex: params.pageIndex,
        pageLabel,
        rects: params.rects.map((r) => [...r]),
        sentence: cleanSentence,
      });
    }
    if (params.rects?.length) {
      ref.pageIndex = params.pageIndex;
      ref.pageLabel = pageLabel;
      ref.rects = params.rects.map((r) => [...r]);
    }
  } else {
    ref = {
      id: wordId,
      word: gw.word || cleanedWord,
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
      lookupCount: 1,
      createdAt: now,
      updatedAt: now,
    };
    doc.entries.unshift(ref);
  }

  scheduleGlobalWordsSave();
  scheduleDocSave(key);
  emitUpdateToAllSubscribers();

  // 3. Auto-read the clicked word with online neural TTS (reuses single canonical MP3 if already cached!)
  if (params.autoSpeak !== false) {
    void speakText(cleanedWord, {
      category: "word",
      sourceId: `vocab-word:${wordId}`,
      voiceId: gw.voiceId || voice.id,
    }).then((relPath) => {
      if (relPath && gw && gw.wordAudio !== relPath) {
        gw.wordAudio = relPath;
        scheduleGlobalWordsSave();
      }
    });
  } else {
    void prefetchSpeech(cleanedWord, {
      category: "word",
      voiceId: gw.voiceId || voice.id,
    });
  }

  // 4. Background prefetch & single-copy permanent save of the example sentence audio
  if (cleanSentence && hasReadableText(cleanSentence)) {
    void prefetchSpeech(cleanSentence, {
      category: "sentence",
      voiceId: voice.id,
    }).then((relPath) => {
      if (relPath && gw) {
        const exId = makeExampleId(key, cleanSentence);
        const ex = gw.examples.find((e) => e.id === exId);
        if (ex && ex.sentenceAudio !== relPath) {
          ex.sentenceAudio = relPath;
          scheduleGlobalWordsSave();
        }
      }
    });

    // 4b. Background Chinese translation of the example sentence (reused across words sharing the sentence)
    if (!cachedSentenceTranslation) {
      void translateExampleSentence(cleanSentence, params.itemId).then(
        (translated) => {
          if (
            translated &&
            applySentenceTranslationToStore(store, cleanSentence, translated)
          ) {
            scheduleGlobalWordsSave();
            emitUpdateToAllSubscribers();
          }
        },
      );
    }
  }

  // 5. Translate word ONLY if not already cached in global words.json (0ms instant hit across documents!)
  if (!gw.translation) {
    try {
      const { translation, phonetic } = await translateSingleWord(
        cleanedWord,
        params.itemId,
      );
      if (translation) {
        gw.translation = translation;
      }
      if (phonetic && !gw.phonetic) {
        gw.phonetic = phonetic;
      }
      gw.updatedAt = Date.now();
      scheduleGlobalWordsSave();
      emitUpdateToAllSubscribers();
    } catch (e) {
      Zotero.debug(
        `Translate Vocab: translation failed for "${cleanedWord}": ${String(e)}`,
      );
    }
  }

  return hydrateDocEntry(ref, doc, store);
}

async function cleanupUnreferencedAudio(
  store: GlobalWordsFile,
  candidateWordAudios: Set<string>,
  candidateSentenceAudios: Set<string>,
): Promise<void> {
  if (candidateWordAudios.size === 0 && candidateSentenceAudios.size === 0) {
    return;
  }

  const activeWordAudios = new Set<string>();
  const activeSentenceAudios = new Set<string>();

  for (const gw of Object.values(store.words)) {
    if (!gw) continue;
    if (gw.wordAudio) activeWordAudios.add(gw.wordAudio);
    const canonicalWord = getAudioInfo(gw.word || gw.id, {
      category: "word",
    })?.relPath;
    if (canonicalWord) activeWordAudios.add(canonicalWord);

    for (const ex of gw.examples || []) {
      if (ex.sentenceAudio) activeSentenceAudios.add(ex.sentenceAudio);
      if (ex.sentence) {
        const canonicalSent = getAudioInfo(ex.sentence, {
          category: "sentence",
        })?.relPath;
        if (canonicalSent) activeSentenceAudios.add(canonicalSent);
      }
    }
  }

  const toDelete: string[] = [];
  for (const rel of candidateWordAudios) {
    if (rel && !activeWordAudios.has(rel)) {
      toDelete.push(rel);
    }
  }
  for (const rel of candidateSentenceAudios) {
    if (rel && !activeSentenceAudios.has(rel)) {
      toDelete.push(rel);
    }
  }

  for (const rel of toDelete) {
    await deleteAudioFile(rel);
  }
}

export async function deleteWord(
  docKey: string,
  wordId: string,
  scope: "doc" | "all" = "doc",
): Promise<VocabSnapshot> {
  const key = sanitizeDocKey(docKey);
  const normId = normalizeWordId(wordId);
  const [store, doc] = await Promise.all([
    loadGlobalWords(),
    loadDoc(key),
    loadIndex(),
  ]);

  const candidateWordAudios = new Set<string>();
  const candidateSentenceAudios = new Set<string>();
  const affectedDocKeys = new Set<string>([key]);

  const gw = store.words[normId];
  const collectWordAudio = (word?: GlobalVocabWord) => {
    if (!word) return;
    if (word.wordAudio) candidateWordAudios.add(word.wordAudio);
    const canonical = getAudioInfo(word.word || word.id, {
      category: "word",
    })?.relPath;
    if (canonical) candidateWordAudios.add(canonical);
  };
  const collectExampleAudio = (ex?: VocabExample) => {
    if (!ex) return;
    if (ex.sentenceAudio) candidateSentenceAudios.add(ex.sentenceAudio);
    if (ex.sentence) {
      const canonical = getAudioInfo(ex.sentence, {
        category: "sentence",
      })?.relPath;
      if (canonical) candidateSentenceAudios.add(canonical);
    }
  };

  if (scope === "all") {
    if (gw) {
      for (const dk of gw.docKeys || []) {
        affectedDocKeys.add(sanitizeDocKey(dk));
      }
      for (const ex of gw.examples || []) {
        if (ex.docKey) affectedDocKeys.add(sanitizeDocKey(ex.docKey));
        collectExampleAudio(ex);
      }
      collectWordAudio(gw);
    }
    delete store.words[normId];
    globalWordsDirty = true;

    for (const dk of affectedDocKeys) {
      const targetDoc = await loadDoc(dk);
      const before = targetDoc.entries.length;
      targetDoc.entries = targetDoc.entries.filter((e) => e.id !== normId);
      if (targetDoc.entries.length !== before) {
        dirtyDocs.add(dk);
      }
    }
  } else {
    const before = doc.entries.length;
    doc.entries = doc.entries.filter((e) => e.id !== normId);
    if (doc.entries.length !== before) {
      dirtyDocs.add(key);
    }
    if (gw) {
      gw.docKeys = (gw.docKeys || []).filter((dk) => dk !== key);
      const removedExamples = (gw.examples || []).filter(
        (ex) => ex.docKey === key,
      );
      for (const ex of removedExamples) {
        collectExampleAudio(ex);
      }
      gw.examples = (gw.examples || []).filter((ex) => ex.docKey !== key);

      // No document references this word anymore -> remove global index entry & word MP3
      if (gw.docKeys.length === 0 && gw.examples.length === 0) {
        collectWordAudio(gw);
        delete store.words[normId];
      } else {
        gw.updatedAt = Date.now();
      }
      globalWordsDirty = true;
    }
  }

  // Immediately persist JSON changes (and delete any empty docs/<docKey>.json)
  for (const dk of affectedDocKeys) {
    if (dirtyDocs.has(dk)) {
      await flushDocNow(dk);
    }
  }
  await flushGlobalWordsNow();
  await flushIndexNow();

  // Delete word/sentence MP3 files that now have zero remaining references
  await cleanupUnreferencedAudio(
    store,
    candidateWordAudios,
    candidateSentenceAudios,
  );

  emitUpdateToAllSubscribers();
  return buildSnapshotSync(key, doc, store);
}

export async function deleteExample(
  docKey: string,
  wordId: string,
  exampleId: string,
): Promise<VocabSnapshot> {
  const key = sanitizeDocKey(docKey);
  const normId = normalizeWordId(wordId);
  const [store, doc] = await Promise.all([
    loadGlobalWords(),
    loadDoc(key),
    loadIndex(),
  ]);

  const gw = store.words[normId];
  if (!gw) {
    return buildSnapshotSync(key, doc, store);
  }

  const targetEx = (gw.examples || []).find((ex) => ex.id === exampleId);
  if (!targetEx) {
    return buildSnapshotSync(key, doc, store);
  }

  const candidateWordAudios = new Set<string>();
  const candidateSentenceAudios = new Set<string>();
  const exDocKey = sanitizeDocKey(targetEx.docKey || key);

  if (targetEx.sentenceAudio) candidateSentenceAudios.add(targetEx.sentenceAudio);
  if (targetEx.sentence) {
    const canonical = getAudioInfo(targetEx.sentence, {
      category: "sentence",
    })?.relPath;
    if (canonical) candidateSentenceAudios.add(canonical);
  }

  gw.examples = gw.examples.filter((ex) => ex.id !== exampleId);

  // Sync the source document's occurrences for this word
  const exDoc = await loadDoc(exDocKey);
  const ref = exDoc.entries.find((e) => e.id === normId);
  const stillHasExamplesInExDoc = gw.examples.some((ex) => ex.docKey === exDocKey);
  if (ref) {
    const targetSentKey = canonicalAudioKey(targetEx.sentence, "sentence");
    ref.occurrences = (ref.occurrences || []).filter(
      (o) => canonicalAudioKey(o.sentence || "", "sentence") !== targetSentKey,
    );
    if (ref.occurrences.length === 0 && !stillHasExamplesInExDoc) {
      exDoc.entries = exDoc.entries.filter((e) => e.id !== normId);
      gw.docKeys = (gw.docKeys || []).filter((dk) => dk !== exDocKey);
    } else if (ref.occurrences.length > 0) {
      const latest = ref.occurrences[ref.occurrences.length - 1];
      ref.pageIndex = latest.pageIndex;
      ref.pageLabel = latest.pageLabel;
      ref.rects = latest.rects.map((r) => [...r]);
    }
    dirtyDocs.add(exDocKey);
  } else if (!stillHasExamplesInExDoc) {
    gw.docKeys = (gw.docKeys || []).filter((dk) => dk !== exDocKey);
  }

  // If removing this example left the word with zero document references, remove the word & its audio too
  if (gw.docKeys.length === 0 && gw.examples.length === 0) {
    if (gw.wordAudio) candidateWordAudios.add(gw.wordAudio);
    const canonicalWord = getAudioInfo(gw.word || gw.id, {
      category: "word",
    })?.relPath;
    if (canonicalWord) candidateWordAudios.add(canonicalWord);
    delete store.words[normId];
  } else {
    gw.updatedAt = Date.now();
  }
  globalWordsDirty = true;

  if (dirtyDocs.has(exDocKey)) {
    await flushDocNow(exDocKey);
  }
  await flushGlobalWordsNow();
  await flushIndexNow();

  await cleanupUnreferencedAudio(
    store,
    candidateWordAudios,
    candidateSentenceAudios,
  );

  emitUpdateToAllSubscribers();
  return buildSnapshotSync(key, doc, store);
}
