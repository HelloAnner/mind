import { getPref } from "../utils/prefs";
import { TranslateTask } from "../utils/task";
import { buildSentencesPrintPdf } from "./sentencePdf";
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

export interface SentenceDocOccurrence {
  id: string;
  docKey: string;
  docTitle: string;
  pageIndex: number;
  pageLabel: string;
  rects: number[][];
  createdAt: number;
  isCurrentDoc?: boolean;
}

/**
 * Canonical global sentence record stored once in ~/Zotero/mind-vocab/sentences.json.
 * Reuses a single permanent neural TTS MP3 & Chinese translation across all documents.
 */
export interface GlobalSentenceEntry {
  id: string;
  sentence: string;
  translation: string;
  sentenceAudio?: string;
  voiceId?: string;
  docKeys: string[];
  occurrences: SentenceDocOccurrence[];
  lookupCount: number;
  createdAt: number;
  updatedAt: number;
}

interface GlobalSentencesFile {
  version: 3;
  updatedAt: number;
  sentences: Record<string, GlobalSentenceEntry>;
}

/**
 * Per-document sentence position ledger stored in ~/Zotero/mind-vocab/sentence-docs/<docKey>.json.
 */
export interface SentenceDocRef {
  id: string;
  sentence: string;
  pageIndex: number;
  pageLabel: string;
  rects: number[][];
  lookupCount: number;
  createdAt: number;
  updatedAt: number;
}

interface SentenceDocFile {
  version: 3;
  docKey: string;
  title: string;
  updatedAt: number;
  entries: SentenceDocRef[];
}

interface SentenceIndexDocMeta {
  docKey: string;
  title: string;
  count: number;
  updatedAt: number;
}

interface SentenceIndexFile {
  version: 3;
  updatedAt: number;
  totalUniqueSentences: number;
  docs: Record<string, SentenceIndexDocMeta>;
}

/**
 * Hydrated sentence entry sent to the Reader UI (sidebar, popup, PDF underlines).
 */
export interface SentenceEntry {
  id: string;
  sentence: string;
  translation: string;
  pageIndex: number;
  pageLabel: string;
  rects: number[][];
  docKey: string;
  docTitle: string;
  docKeys: string[];
  docCount: number;
  occurrences: SentenceDocOccurrence[];
  sentenceAudio?: string;
  voiceId?: string;
  lookupCount: number;
  globalLookupCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface VocabSnapshot {
  docKey: string;
  entries: SentenceEntry[];
  allEntries: SentenceEntry[];
  stats: {
    docWordCount: number;
    totalUniqueWords: number;
    totalDocs: number;
  };
}

export interface LookupSentenceParams {
  docKey: string;
  docTitle?: string;
  itemId?: number;
  sentence?: string;
  word?: string;
  pageIndex: number;
  pageLabel?: string;
  rects: number[][];
  autoSpeak?: boolean;
}

type VocabListener = (snapshot: VocabSnapshot) => void;

const docCache = new Map<string, SentenceDocFile>();
const docLoadPromises = new Map<string, Promise<SentenceDocFile>>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const dirtyDocs = new Set<string>();
const subscribers = new Map<string, Set<VocabListener>>();

const inFlightSentenceTranslations = new Map<string, Promise<string>>();
const backfillAttemptedSentences = new Set<string>();
const sentenceBackfillQueue: string[] = [];
let sentenceBackfillActive = 0;
const MAX_SENTENCE_BACKFILL_CONCURRENCY = 2;

let globalSentencesCache: GlobalSentencesFile | null = null;
let globalSentencesLoadPromise: Promise<GlobalSentencesFile> | null = null;
let globalSentencesSaveTimer: ReturnType<typeof setTimeout> | null = null;
let globalSentencesDirty = false;

let indexCache: SentenceIndexFile | null = null;
let indexSaveTimer: ReturnType<typeof setTimeout> | null = null;
let indexDirty = false;
let dirsEnsured = false;

function getDocsDir(): string {
  return PathUtils.join(getVocabRootDir(), "sentence-docs");
}

function getIndexPath(): string {
  return PathUtils.join(getVocabRootDir(), "sentence-index.json");
}

function getSentencesIndexPath(): string {
  return PathUtils.join(getVocabRootDir(), "sentences.json");
}

function sanitizeDocKey(docKey: string): string {
  return String(docKey || "unknown").replace(/[^A-Za-z0-9_-]/g, "_");
}

function getDocFilePath(docKey: string): string {
  return PathUtils.join(getDocsDir(), `${sanitizeDocKey(docKey)}.json`);
}

function fnv1aHex(input: string): string {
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

export function makeSentenceId(sentence: string): string {
  const key = canonicalAudioKey(sentence, "sentence");
  return key ? fnv1aHex(key) : "";
}

function makeOccurrenceId(docKey: string, pageIndex: number, sentenceId: string): string {
  return `${sanitizeDocKey(docKey)}:${pageIndex}:${sentenceId}`;
}

async function ensureDirs(): Promise<void> {
  if (dirsEnsured) return;
  await IOUtils.makeDirectory(getVocabRootDir(), {
    ignoreExisting: true,
    createAncestors: true,
  });
  await IOUtils.makeDirectory(getDocsDir(), {
    ignoreExisting: true,
    createAncestors: true,
  });
  dirsEnsured = true;
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await ensureDirs();
  const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.floor(Math.random() * 10000)}`;
  const payload = JSON.stringify(data, null, 2);
  await IOUtils.writeUTF8(tmpPath, payload);
  await IOUtils.move(tmpPath, filePath);
}

async function loadIndex(): Promise<SentenceIndexFile> {
  if (indexCache) return indexCache;
  try {
    const p = getIndexPath();
    if (await IOUtils.exists(p)) {
      const text = await IOUtils.readUTF8(p);
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.docs === "object") {
        indexCache = {
          version: 3,
          updatedAt: parsed.updatedAt || Date.now(),
          totalUniqueSentences: parsed.totalUniqueSentences || 0,
          docs: parsed.docs,
        };
        return indexCache;
      }
    }
  } catch (e) {
    Zotero.debug(`Translate Sentence: failed to read sentence-index.json: ${String(e)}`);
  }
  indexCache = {
    version: 3,
    updatedAt: Date.now(),
    totalUniqueSentences: 0,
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
    if (globalSentencesCache) {
      indexCache.totalUniqueSentences = Object.keys(globalSentencesCache.sentences).length;
    }
    await writeJsonAtomic(getIndexPath(), indexCache);
  } catch (e) {
    Zotero.debug(`Translate Sentence: failed to save sentence-index.json: ${String(e)}`);
  }
}

async function updateIndexEntry(doc: SentenceDocFile): Promise<void> {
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
  if (globalSentencesCache) {
    idx.totalUniqueSentences = Object.keys(globalSentencesCache.sentences).length;
  }
  scheduleIndexSave();
}

function scheduleGlobalSentencesSave() {
  globalSentencesDirty = true;
  if (globalSentencesSaveTimer) {
    clearTimeout(globalSentencesSaveTimer);
  }
  globalSentencesSaveTimer = setTimeout(() => {
    globalSentencesSaveTimer = null;
    void flushGlobalSentencesNow();
  }, 250);
}

async function flushGlobalSentencesNow(): Promise<void> {
  if (globalSentencesSaveTimer) {
    clearTimeout(globalSentencesSaveTimer);
    globalSentencesSaveTimer = null;
  }
  if (!globalSentencesDirty || !globalSentencesCache) return;
  globalSentencesDirty = false;
  try {
    globalSentencesCache.updatedAt = Date.now();
    await writeJsonAtomic(getSentencesIndexPath(), globalSentencesCache);
    if (indexCache) {
      indexCache.totalUniqueSentences = Object.keys(globalSentencesCache.sentences).length;
      scheduleIndexSave();
    }
  } catch (e) {
    Zotero.debug(`Translate Sentence: failed to save sentences.json: ${String(e)}`);
  }
}

async function loadGlobalSentences(): Promise<GlobalSentencesFile> {
  if (globalSentencesCache) return globalSentencesCache;
  if (globalSentencesLoadPromise) return globalSentencesLoadPromise;

  globalSentencesLoadPromise = (async (): Promise<GlobalSentencesFile> => {
    let store: GlobalSentencesFile | null = null;
    let needsSave = false;
    try {
      const p = getSentencesIndexPath();
      if (await IOUtils.exists(p)) {
        const text = await IOUtils.readUTF8(p);
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.sentences === "object") {
          store = {
            version: 3,
            updatedAt: parsed.updatedAt || Date.now(),
            sentences: parsed.sentences,
          };
          for (const gs of Object.values(store.sentences)) {
            if (!gs) continue;
            if (!Array.isArray(gs.docKeys)) gs.docKeys = [];
            if (!Array.isArray(gs.occurrences)) gs.occurrences = [];
            const canonicalAudio = getAudioInfo(gs.sentence, {
              category: "sentence",
            })?.relPath;
            if (canonicalAudio && gs.sentenceAudio !== canonicalAudio) {
              gs.sentenceAudio = canonicalAudio;
              needsSave = true;
            }
          }
        }
      }
    } catch (e) {
      Zotero.debug(`Translate Sentence: failed to read sentences.json: ${String(e)}`);
    }

    if (!store) {
      store = {
        version: 3,
        updatedAt: Date.now(),
        sentences: {},
      };
    }

    globalSentencesCache = store;
    if (needsSave) {
      scheduleGlobalSentencesSave();
    }
    return store;
  })().finally(() => {
    globalSentencesLoadPromise = null;
  });

  return globalSentencesLoadPromise;
}

async function loadDoc(docKey: string, docTitle = ""): Promise<SentenceDocFile> {
  const key = sanitizeDocKey(docKey);
  const cached = docCache.get(key);
  if (cached) {
    if (docTitle && !cached.title) {
      cached.title = docTitle;
    }
    return cached;
  }

  const inflight = docLoadPromises.get(key);
  if (inflight) return inflight;

  const promise = (async (): Promise<SentenceDocFile> => {
    await loadGlobalSentences();
    const filePath = getDocFilePath(key);
    try {
      if (await IOUtils.exists(filePath)) {
        const text = await IOUtils.readUTF8(filePath);
        const parsed = JSON.parse(text);
        if (parsed && parsed.version === 3 && Array.isArray(parsed.entries)) {
          const doc: SentenceDocFile = {
            version: 3,
            docKey: key,
            title: parsed.title || docTitle || "",
            updatedAt: parsed.updatedAt || Date.now(),
            entries: parsed.entries.filter((e: SentenceDocRef) => e && e.id && e.sentence),
          };
          docCache.set(key, doc);
          return doc;
        }
      }
    } catch (e) {
      Zotero.debug(`Translate Sentence: failed to load doc ${key}: ${String(e)}`);
    }

    const emptyDoc: SentenceDocFile = {
      version: 3,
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
    Zotero.debug(`Translate Sentence: failed to save doc ${key}: ${String(e)}`);
  }
}

export async function flushAllVocab(): Promise<void> {
  for (const [, timer] of saveTimers) {
    clearTimeout(timer);
  }
  saveTimers.clear();
  if (globalSentencesSaveTimer) {
    clearTimeout(globalSentencesSaveTimer);
    globalSentencesSaveTimer = null;
  }
  if (indexSaveTimer) {
    clearTimeout(indexSaveTimer);
    indexSaveTimer = null;
  }
  const keys = Array.from(dirtyDocs);
  for (const key of keys) {
    await flushDocNow(key);
  }
  await flushGlobalSentencesNow();
  await flushIndexNow();
}

function sortOccurrencesForDoc(
  occurrences: SentenceDocOccurrence[],
  currentDocKey?: string,
): SentenceDocOccurrence[] {
  const mapped = occurrences.map((occ) => ({
    ...occ,
    rects: (occ.rects || []).map((r) => [...r]),
    isCurrentDoc: currentDocKey ? occ.docKey === currentDocKey : false,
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
  ref: SentenceDocRef,
  doc: SentenceDocFile,
  store: GlobalSentencesFile,
): SentenceEntry {
  const gs = store.sentences[ref.id];
  const occurrences = sortOccurrencesForDoc(gs?.occurrences || [], doc.docKey);
  const docKeys = gs?.docKeys?.length ? [...gs.docKeys] : [doc.docKey];

  return {
    id: ref.id,
    sentence: gs?.sentence || ref.sentence,
    translation: gs?.translation || "",
    pageIndex: ref.pageIndex,
    pageLabel: ref.pageLabel,
    rects: (ref.rects || []).map((r) => [...r]),
    docKey: doc.docKey,
    docTitle: doc.title || "",
    docKeys,
    docCount: docKeys.length,
    occurrences,
    sentenceAudio: gs?.sentenceAudio,
    voiceId: gs?.voiceId,
    lookupCount: ref.lookupCount || 1,
    globalLookupCount: gs?.lookupCount || ref.lookupCount || 1,
    createdAt: ref.createdAt,
    updatedAt: Math.max(ref.updatedAt || 0, gs?.updatedAt || 0),
  };
}

function hydrateGlobalEntry(
  gs: GlobalSentenceEntry,
  currentDocKey?: string,
): SentenceEntry {
  const occurrences = sortOccurrencesForDoc(gs.occurrences || [], currentDocKey);
  const primary = occurrences[0];
  const docKeys = Array.isArray(gs.docKeys) ? [...gs.docKeys] : [];

  return {
    id: gs.id,
    sentence: gs.sentence,
    translation: gs.translation || "",
    pageIndex: primary?.pageIndex ?? 0,
    pageLabel: primary?.pageLabel || String((primary?.pageIndex ?? 0) + 1),
    rects: primary?.rects ? primary.rects.map((r) => [...r]) : [],
    docKey: primary?.docKey || docKeys[0] || "",
    docTitle: primary?.docTitle || "",
    docKeys,
    docCount: docKeys.length,
    occurrences,
    sentenceAudio: gs.sentenceAudio,
    voiceId: gs.voiceId,
    lookupCount: gs.lookupCount || 1,
    globalLookupCount: gs.lookupCount || 1,
    createdAt: gs.createdAt || 0,
    updatedAt: gs.updatedAt || 0,
  };
}

function buildSnapshotSync(
  docKey: string,
  doc: SentenceDocFile,
  store: GlobalSentencesFile,
): VocabSnapshot {
  const entries = doc.entries.map((ref) => hydrateDocEntry(ref, doc, store));
  const allEntries = Object.values(store.sentences)
    .filter((s) => s && s.id)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((gs) => hydrateGlobalEntry(gs, docKey));

  const docSet = new Set<string>();
  for (const gs of Object.values(store.sentences)) {
    if (!gs) continue;
    for (const dk of gs.docKeys || []) {
      docSet.add(dk);
    }
  }

  return {
    docKey,
    entries,
    allEntries,
    stats: {
      docWordCount: entries.length,
      totalUniqueWords: allEntries.length,
      totalDocs: docSet.size,
    },
  };
}

function emitUpdateToAllSubscribers() {
  if (!globalSentencesCache) return;
  for (const [docKey, set] of subscribers) {
    if (!set.size) continue;
    const doc = docCache.get(docKey) || {
      version: 3 as const,
      docKey,
      title: "",
      updatedAt: Date.now(),
      entries: [],
    };
    const snapshot = buildSnapshotSync(docKey, doc, globalSentencesCache);
    for (const fn of set) {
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
    set?.delete(listener);
    if (set && set.size === 0) {
      subscribers.delete(key);
    }
  };
}

function pumpSentenceBackfillQueue(store: GlobalSentencesFile) {
  while (
    sentenceBackfillActive < MAX_SENTENCE_BACKFILL_CONCURRENCY &&
    sentenceBackfillQueue.length > 0
  ) {
    const sentenceId = sentenceBackfillQueue.shift()!;
    const gs = store.sentences[sentenceId];
    if (!gs || gs.translation) continue;
    sentenceBackfillActive++;
    void translateSentenceText(gs.sentence)
      .then((translated) => {
        if (store.sentences[sentenceId] !== gs) return;
        if (translated) {
          gs.translation = translated;
          gs.updatedAt = Date.now();
          scheduleGlobalSentencesSave();
          emitUpdateToAllSubscribers();
        }
      })
      .finally(() => {
        sentenceBackfillActive--;
        pumpSentenceBackfillQueue(store);
      });
  }
}

function scheduleMissingTranslationBackfill(store: GlobalSentencesFile) {
  for (const gs of Object.values(store.sentences)) {
    if (!gs || !gs.id || gs.translation || !hasReadableText(gs.sentence)) continue;
    if (backfillAttemptedSentences.has(gs.id)) continue;
    backfillAttemptedSentences.add(gs.id);
    sentenceBackfillQueue.push(gs.id);
  }
  if (sentenceBackfillQueue.length > 0) {
    pumpSentenceBackfillQueue(store);
  }
}

export async function getVocabSnapshot(
  docKey: string,
  docTitle = "",
): Promise<VocabSnapshot> {
  const key = sanitizeDocKey(docKey);
  const [store, doc] = await Promise.all([
    loadGlobalSentences(),
    loadDoc(key, docTitle),
    loadIndex(),
  ]);

  if (docTitle) {
    let titleUpdated = false;
    for (const ref of doc.entries) {
      const gs = store.sentences[ref.id];
      if (!gs) continue;
      for (const occ of gs.occurrences) {
        if (occ.docKey === key && !occ.docTitle) {
          occ.docTitle = docTitle;
          titleUpdated = true;
        }
      }
    }
    if (titleUpdated) {
      scheduleGlobalSentencesSave();
    }
  }

  scheduleMissingTranslationBackfill(store);
  return buildSnapshotSync(key, doc, store);
}

export async function getDocVocab(
  docKey: string,
  docTitle = "",
): Promise<SentenceEntry[]> {
  const snap = await getVocabSnapshot(docKey, docTitle);
  return snap.entries;
}

export async function getAllVocab(): Promise<SentenceEntry[]> {
  const store = await loadGlobalSentences();
  scheduleMissingTranslationBackfill(store);
  return Object.values(store.sentences)
    .filter((s) => s && s.id)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((gs) => hydrateGlobalEntry(gs));
}

async function translateSentenceText(
  sentence: string,
  itemId?: number,
): Promise<string> {
  const cleaned = normalizeReadableText(sentence);
  if (!cleaned || !hasReadableText(cleaned)) return "";
  const sentId = makeSentenceId(cleaned);
  if (!sentId) return "";

  const store = await loadGlobalSentences();
  const cached = store.sentences[sentId];
  if (cached?.translation) {
    return cached.translation;
  }

  const inflight = inFlightSentenceTranslations.get(sentId);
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
        id: `sent-${Zotero.Utilities.randomString()}-${Date.now()}`,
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
          `Translate Sentence: service "${serviceId}" failed: ${String(e)}`,
        );
      }
    }
    return "";
  })().finally(() => {
    inFlightSentenceTranslations.delete(sentId);
  });

  inFlightSentenceTranslations.set(sentId, promise);
  return promise;
}

export async function lookupSentence(
  params: LookupSentenceParams,
): Promise<SentenceEntry | null> {
  const cleanSentence = normalizeReadableText(params.sentence || params.word || "");
  if (!cleanSentence || !hasReadableText(cleanSentence)) {
    return null;
  }

  const sentenceId = makeSentenceId(cleanSentence);
  if (!sentenceId) {
    return null;
  }

  const key = sanitizeDocKey(params.docKey);
  const [store, doc] = await Promise.all([
    loadGlobalSentences(),
    loadDoc(key, params.docTitle || ""),
    loadIndex(),
  ]);

  if (params.docTitle) {
    doc.title = params.docTitle;
  }
  const docTitle = doc.title || params.docTitle || "";

  const now = Date.now();
  const pageLabel = params.pageLabel || String(params.pageIndex + 1);
  const voice = getSelectedVoice();
  const audioInfo = getAudioInfo(cleanSentence, {
    category: "sentence",
    voiceId: voice.id,
  });

  // 1. Upsert canonical global sentence entry in sentences.json
  let gs = store.sentences[sentenceId];
  if (gs) {
    gs.lookupCount = (gs.lookupCount || 1) + 1;
    gs.updatedAt = now;
    if (!gs.docKeys.includes(key)) {
      gs.docKeys.push(key);
    }
    if (audioInfo && !gs.sentenceAudio) {
      gs.sentenceAudio = audioInfo.relPath;
      gs.voiceId = gs.voiceId || voice.id;
    }
  } else {
    gs = {
      id: sentenceId,
      sentence: cleanSentence,
      translation: "",
      sentenceAudio: audioInfo?.relPath,
      voiceId: voice.id,
      docKeys: [key],
      occurrences: [],
      lookupCount: 1,
      createdAt: now,
      updatedAt: now,
    };
    store.sentences[sentenceId] = gs;
  }

  const occId = makeOccurrenceId(key, params.pageIndex, sentenceId);
  const existingOcc = gs.occurrences.find((o) => o.id === occId || o.docKey === key);
  if (existingOcc) {
    if (docTitle && existingOcc.docTitle !== docTitle) {
      existingOcc.docTitle = docTitle;
    }
    if (params.rects?.length) {
      existingOcc.pageIndex = params.pageIndex;
      existingOcc.pageLabel = pageLabel;
      existingOcc.rects = params.rects.map((r) => [...r]);
    }
  } else {
    gs.occurrences.unshift({
      id: occId,
      docKey: key,
      docTitle,
      pageIndex: params.pageIndex,
      pageLabel,
      rects: (params.rects || []).map((r) => [...r]),
      createdAt: now,
    });
  }

  // 2. Upsert per-document reference in sentence-docs/<docKey>.json
  let ref = doc.entries.find((e) => e.id === sentenceId);
  if (ref) {
    ref.lookupCount = (ref.lookupCount || 1) + 1;
    ref.updatedAt = now;
    if (params.rects?.length) {
      ref.pageIndex = params.pageIndex;
      ref.pageLabel = pageLabel;
      ref.rects = params.rects.map((r) => [...r]);
    }
  } else {
    ref = {
      id: sentenceId,
      sentence: cleanSentence,
      pageIndex: params.pageIndex,
      pageLabel,
      rects: (params.rects || []).map((r) => [...r]),
      lookupCount: 1,
      createdAt: now,
      updatedAt: now,
    };
    doc.entries.unshift(ref);
  }

  scheduleGlobalSentencesSave();
  scheduleDocSave(key);
  emitUpdateToAllSubscribers();

  // 3. Auto-read the full sentence with online neural TTS (single-copy permanent MP3)
  if (params.autoSpeak !== false) {
    void speakText(cleanSentence, {
      category: "sentence",
      sourceId: `vocab-sent:${sentenceId}`,
      voiceId: gs.voiceId || voice.id,
    }).then((relPath) => {
      if (relPath && store.sentences[sentenceId] === gs && gs.sentenceAudio !== relPath) {
        gs.sentenceAudio = relPath;
        scheduleGlobalSentencesSave();
      }
    });
  } else {
    void prefetchSpeech(cleanSentence, {
      category: "sentence",
      voiceId: gs.voiceId || voice.id,
    });
  }

  // 4. Translate full sentence ONLY if not already cached (0ms instant hit on repeat clicks!)
  if (!gs.translation) {
    try {
      const translated = await translateSentenceText(cleanSentence, params.itemId);
      if (translated && store.sentences[sentenceId] === gs) {
        gs.translation = translated;
        gs.updatedAt = Date.now();
        scheduleGlobalSentencesSave();
        emitUpdateToAllSubscribers();
      }
    } catch (e) {
      Zotero.debug(`Translate Sentence: translation failed: ${String(e)}`);
    }
  }

  return hydrateDocEntry(ref, doc, store);
}

async function cleanupUnreferencedSentenceAudio(
  store: GlobalSentencesFile,
  candidateAudios: Set<string>,
): Promise<void> {
  if (candidateAudios.size === 0) return;

  const activeAudios = new Set<string>();
  for (const gs of Object.values(store.sentences)) {
    if (!gs) continue;
    if (gs.sentenceAudio) activeAudios.add(gs.sentenceAudio);
    const canonical = getAudioInfo(gs.sentence, { category: "sentence" })?.relPath;
    if (canonical) activeAudios.add(canonical);
  }

  for (const rel of candidateAudios) {
    if (rel && !activeAudios.has(rel)) {
      await deleteAudioFile(rel);
    }
  }
}

export async function deleteSentence(
  docKey: string,
  sentenceId: string,
  scope: "doc" | "all" = "doc",
): Promise<VocabSnapshot> {
  const key = sanitizeDocKey(docKey);
  const [store, doc] = await Promise.all([
    loadGlobalSentences(),
    loadDoc(key),
    loadIndex(),
  ]);

  const candidateAudios = new Set<string>();
  const affectedDocKeys = new Set<string>([key]);
  const gs = store.sentences[sentenceId];

  const collectAudio = (entry?: GlobalSentenceEntry) => {
    if (!entry) return;
    if (entry.sentenceAudio) candidateAudios.add(entry.sentenceAudio);
    const canonical = getAudioInfo(entry.sentence, { category: "sentence" })?.relPath;
    if (canonical) candidateAudios.add(canonical);
  };

  if (scope === "all") {
    if (gs) {
      for (const dk of gs.docKeys || []) {
        affectedDocKeys.add(sanitizeDocKey(dk));
      }
      for (const occ of gs.occurrences || []) {
        if (occ.docKey) affectedDocKeys.add(sanitizeDocKey(occ.docKey));
      }
      collectAudio(gs);
    }
    delete store.sentences[sentenceId];
    globalSentencesDirty = true;

    for (const dk of affectedDocKeys) {
      const targetDoc = await loadDoc(dk);
      const before = targetDoc.entries.length;
      targetDoc.entries = targetDoc.entries.filter((e) => e.id !== sentenceId);
      if (targetDoc.entries.length !== before) {
        dirtyDocs.add(dk);
      }
    }
  } else {
    const before = doc.entries.length;
    doc.entries = doc.entries.filter((e) => e.id !== sentenceId);
    if (doc.entries.length !== before) {
      dirtyDocs.add(key);
    }
    if (gs) {
      gs.docKeys = (gs.docKeys || []).filter((dk) => dk !== key);
      gs.occurrences = (gs.occurrences || []).filter((o) => o.docKey !== key);
      // No document references this sentence anymore -> delete global entry & MP3
      if (gs.docKeys.length === 0 && gs.occurrences.length === 0) {
        collectAudio(gs);
        delete store.sentences[sentenceId];
      } else {
        gs.updatedAt = Date.now();
      }
      globalSentencesDirty = true;
    }
  }

  for (const dk of affectedDocKeys) {
    if (dirtyDocs.has(dk)) {
      await flushDocNow(dk);
    }
  }
  await flushGlobalSentencesNow();
  await flushIndexNow();

  await cleanupUnreferencedSentenceAudio(store, candidateAudios);

  emitUpdateToAllSubscribers();
  return buildSnapshotSync(key, doc, store);
}

function getDownloadsDir(): string {
  try {
    return Services.dirsvc.get("DfltDwnld", Ci.nsIFile).path;
  } catch (_) {}
  try {
    return PathUtils.join(
      Services.dirsvc.get("Home", Ci.nsIFile).path,
      "Downloads",
    );
  } catch (_) {}
  return getVocabRootDir();
}

function sanitizeFilenameBase(raw: string): string {
  const cleaned = String(raw || "")
    .replace(/[\\/:*?"<>|\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64)
    .trim();
  return cleaned || "sentences";
}

async function resolveUniquePdfPath(
  dir: string,
  baseName: string,
): Promise<{ filePath: string; fileName: string }> {
  let fileName = `${baseName}.pdf`;
  let filePath = PathUtils.join(dir, fileName);
  let seq = 2;
  while (await IOUtils.exists(filePath)) {
    fileName = `${baseName}-${seq}.pdf`;
    filePath = PathUtils.join(dir, fileName);
    seq++;
  }
  return { filePath, fileName };
}

export async function exportDocSentencesPdf(
  docKey: string,
  docTitle = "",
  scope: "doc" | "all" = "doc",
): Promise<{
  ok: boolean;
  filePath?: string;
  fileName?: string;
  count: number;
  error?: string;
}> {
  try {
    const key = sanitizeDocKey(docKey);
    const [store, doc] = await Promise.all([
      loadGlobalSentences(),
      loadDoc(key, docTitle),
    ]);

    let orderedSentences: string[] = [];
    if (scope === "all") {
      orderedSentences = Object.values(store.sentences)
        .filter((s) => s && s.sentence)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
        .map((s) => s.sentence);
    } else {
      // Order sentences naturally from page 1 top-to-bottom for comfortable reading & printing
      const docEntries = [...doc.entries].sort((a, b) => {
        if ((a.pageIndex ?? 0) !== (b.pageIndex ?? 0)) {
          return (a.pageIndex ?? 0) - (b.pageIndex ?? 0);
        }
        const ay = a.rects?.[0]?.[1] ?? 0;
        const by = b.rects?.[0]?.[1] ?? 0;
        if (Math.abs(ay - by) > 4) {
          return by - ay; // PDF y-axis grows upward, so larger y is higher on page
        }
        const ax = a.rects?.[0]?.[0] ?? 0;
        const bx = b.rects?.[0]?.[0] ?? 0;
        if (Math.abs(ax - bx) > 2) {
          return ax - bx;
        }
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
      orderedSentences = docEntries
        .map((ref) => store.sentences[ref.id]?.sentence || ref.sentence)
        .filter(Boolean);
    }

    if (orderedSentences.length === 0) {
      return { ok: false, count: 0, error: "当前没有可导出的句子" };
    }

    const pdfBytes = buildSentencesPrintPdf(orderedSentences);
    const downloadsDir = getDownloadsDir();
    await IOUtils.makeDirectory(downloadsDir, {
      ignoreExisting: true,
      createAncestors: true,
    });

    const baseTitle =
      scope === "all"
        ? "all-sentences"
        : `${sanitizeFilenameBase(docTitle || doc.title || key)}-sentences`;
    const { filePath, fileName } = await resolveUniquePdfPath(
      downloadsDir,
      baseTitle,
    );
    await IOUtils.write(filePath, pdfBytes);

    return {
      ok: true,
      filePath,
      fileName,
      count: orderedSentences.length,
    };
  } catch (e) {
    Zotero.debug(`Translate Sentence: PDF export failed: ${String(e)}`);
    return {
      ok: false,
      count: 0,
      error: String(e),
    };
  }
}

export function revealExportedFile(filePath: string): boolean {
  if (!filePath) return false;
  try {
    const file = Zotero.File.pathToFile(filePath);
    if (file && file.exists()) {
      file.reveal();
      return true;
    }
  } catch (e) {
    Zotero.debug(`Translate Sentence: reveal file failed: ${String(e)}`);
  }
  return false;
}

// Backwards-compatible aliases used by existing reader bridge wiring
export const lookupWord = lookupSentence;
export const deleteWord = deleteSentence;
export async function deleteExample(
  docKey: string,
  sentenceId: string,
  _exampleId?: string,
): Promise<VocabSnapshot> {
  return deleteSentence(docKey, sentenceId, "doc");
}
