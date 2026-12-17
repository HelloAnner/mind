import { getPref, setPref } from "../utils/prefs";

export interface TTSVoiceOption {
  id: string;
  shortLabel: string;
  label: string;
  accent: "US" | "UK" | "ZH";
}

export const CHINESE_TTS_VOICE: TTSVoiceOption = {
  id: "zh-CN-XiaoxiaoNeural",
  shortLabel: "中",
  label: "中文 · Xiaoxiao (Neural)",
  accent: "ZH",
};

export const TTS_VOICES: TTSVoiceOption[] = [
  {
    id: "en-US-AndrewMultilingualNeural",
    shortLabel: "US",
    label: "US · Andrew (Neural)",
    accent: "US",
  },
  {
    id: "en-US-AvaMultilingualNeural",
    shortLabel: "US♀",
    label: "US · Ava (Neural)",
    accent: "US",
  },
  {
    id: "en-GB-RyanNeural",
    shortLabel: "UK",
    label: "UK · Ryan (Neural)",
    accent: "UK",
  },
  {
    id: "en-GB-SoniaNeural",
    shortLabel: "UK♀",
    label: "UK · Sonia (Neural)",
    accent: "UK",
  },
];

export const TTS_RATES = [1.0, 0.85, 1.15] as const;

export type TTSStatus = "idle" | "loading" | "playing";
export type TTSAudioCategory = "word" | "sentence";

export interface TTSAudioInfo {
  category: TTSAudioCategory;
  voiceId: string;
  hash: string;
  relPath: string;
  fullPath: string;
}

type StatusListener = (
  status: TTSStatus,
  activeKey: string | null,
  activeSourceId: string | null,
) => void;

interface EdgeTtsCandidate {
  command: string;
  prefixArgs: string[];
  label: string;
}

const MAX_TEXT_LENGTH = 4000;
// Generous per-attempt synthesis timeout; never degrade to mechanical local TTS
const SYNTH_ATTEMPT_TIMEOUT_MS = 120000;
const SYNTH_MAX_ATTEMPTS = 3;
const MAX_BG_CONCURRENCY = 2;
// Bluetooth / CoreAudio output wake-up lead-in so short words never clip their first syllable
const AUDIO_WARMUP_IDLE_MS = 1500;
const COLD_WARMUP_SEC = 0.35;
const WARM_LEAD_IN_SEC = 0.04;
const IDLE_SUSPEND_DELAY_MS = 10000;

let activeAudio: HTMLAudioElement | null = null;
let activeBlobUrl: string | null = null;
let activeAudioPath: string | null = null;
let sharedAudioCtx: AudioContext | null = null;
let cachedWarmupBuffer: AudioBuffer | null = null;
let activeBufferSource: AudioBufferSourceNode | null = null;
let activeWarmupSource: AudioBufferSourceNode | null = null;
let activePlaybackCancel: (() => void) | null = null;
let lastAudioEndAt = 0;
let idleSuspendTimer: ReturnType<typeof setTimeout> | null = null;
let currentStatus: TTSStatus = "idle";
let currentActiveKey: string | null = null;
let currentActiveSourceId: string | null = null;
let runGeneration = 0;

let cachedWorkingCandidate: EdgeTtsCandidate | null = null;
let cachedAllCandidates: EdgeTtsCandidate[] | null = null;

// O(1) in-memory caches so repeat playback skips filesystem stat/mkdir overhead
const knownAudioPaths = new Set<string>();
const createdDirs = new Set<string>();
// Deduplicate concurrent syntheses for the exact same audio key
const inFlightSynth = new Map<string, Promise<string | null>>();
// Guard against an in-flight synthesis resurrecting an audio file that was just deleted
const deletedAudioPaths = new Set<string>();

// Low-priority background prefetch queue (for example sentences, etc.)
interface PrefetchJob {
  fullPath: string;
  text: string;
  category: TTSAudioCategory;
  voice: TTSVoiceOption;
  resolve: (relPath: string | null) => void;
}
const bgQueue: PrefetchJob[] = [];
let bgActiveCount = 0;

const listeners = new Set<StatusListener>();

function emitStatus(
  status: TTSStatus,
  activeKey: string | null,
  activeSourceId: string | null = null,
) {
  currentStatus = status;
  currentActiveKey = activeKey;
  currentActiveSourceId = activeSourceId;
  if (status === "idle") {
    activeAudioPath = null;
  }
  for (const fn of listeners) {
    try {
      fn(status, activeKey, activeSourceId);
    } catch (_) {}
  }
}

export function subscribeTTSStatus(fn: StatusListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getTTSState(): {
  status: TTSStatus;
  activeKey: string | null;
  activeSourceId: string | null;
} {
  return {
    status: currentStatus,
    activeKey: currentActiveKey,
    activeSourceId: currentActiveSourceId,
  };
}

export function getSelectedVoice(): TTSVoiceOption {
  const saved = String(getPref("ttsVoice") || "");
  return TTS_VOICES.find((v) => v.id === saved) || TTS_VOICES[0];
}

export function cycleSelectedVoice(): TTSVoiceOption {
  const current = getSelectedVoice();
  const idx = TTS_VOICES.findIndex((v) => v.id === current.id);
  const next = TTS_VOICES[(idx + 1) % TTS_VOICES.length];
  setPref("ttsVoice", next.id);
  return next;
}

export function getSelectedRate(): number {
  const saved = Number(getPref("ttsRate"));
  if (TTS_RATES.includes(saved as (typeof TTS_RATES)[number])) {
    return saved;
  }
  return 1.0;
}

export function cycleSelectedRate(): number {
  const current = getSelectedRate();
  const idx = TTS_RATES.indexOf(current as (typeof TTS_RATES)[number]);
  const next = TTS_RATES[(idx + 1) % TTS_RATES.length];
  setPref("ttsRate", String(next));
  if (activeAudio) {
    activeAudio.playbackRate = next;
  }
  return next;
}

export function normalizeReadableText(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\u00AD/g, "")
    .replace(/([A-Za-z])-\s*[\r\n]+\s*([A-Za-z])/g, "$1$2")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
}

/**
 * Canonical content key for strict single-copy audio deduplication across documents & voices.
 * Normalizes typography (curly quotes/apostrophes/dashes), whitespace, and ASCII casing
 * so identical words or identical sentences always map to one single MP3 file.
 */
export function canonicalAudioKey(
  raw: string,
  category: TTSAudioCategory,
): string {
  let s = normalizeReadableText(raw)
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (category === "word") {
    s = s.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").toLowerCase();
  } else {
    s = s.toLowerCase();
  }
  return s;
}

export function normalizeEnglishText(raw: string): string {
  return normalizeReadableText(raw);
}

export function detectTextLanguage(raw: string): "zh" | "en" {
  const cleaned = normalizeReadableText(raw);
  const cjkCount = cleaned.match(/[\u4e00-\u9fff]/g)?.length || 0;
  const latinCount = cleaned.match(/[A-Za-z]/g)?.length || 0;
  if (cjkCount > 0 && (latinCount < 2 || cjkCount / (cjkCount + latinCount) >= 0.2)) {
    return "zh";
  }
  return "en";
}

export function hasReadableText(raw: string): boolean {
  const cleaned = normalizeReadableText(raw);
  if (!cleaned) return false;
  return /[A-Za-z\u4e00-\u9fff0-9]/.test(cleaned);
}

export function hasEnglishText(raw: string): boolean {
  const cleaned = normalizeReadableText(raw);
  if (!cleaned || !/[A-Za-z]{2,}/.test(cleaned)) {
    return false;
  }
  const letters = cleaned.match(/[A-Za-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
  if (!letters || letters.length === 0) {
    return false;
  }
  const latinCount = cleaned.match(/[A-Za-z]/g)?.length || 0;
  return latinCount >= 2 && latinCount / letters.length >= 0.35;
}

export function isSingleWordText(raw: string): boolean {
  const cleaned = normalizeReadableText(raw);
  return /^[A-Za-z][A-Za-z'-]{0,48}$/.test(cleaned);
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

export function getVocabRootDir(): string {
  const dataDir =
    Zotero.DataDirectory?.dir ||
    PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, "Zotero");
  return PathUtils.join(dataDir, "mind-vocab");
}

function getAudioRootDir(): string {
  return PathUtils.join(getVocabRootDir(), "audio");
}

async function ensureDir(dir: string): Promise<void> {
  if (createdDirs.has(dir)) {
    return;
  }
  await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
  createdDirs.add(dir);
}

function resolveVoice(cleaned: string, voiceId?: string): TTSVoiceOption {
  if (voiceId) {
    if (voiceId === CHINESE_TTS_VOICE.id) {
      return CHINESE_TTS_VOICE;
    }
    const found = TTS_VOICES.find((v) => v.id === voiceId);
    if (found) {
      return found;
    }
  }
  const lang = detectTextLanguage(cleaned);
  return lang === "zh" ? CHINESE_TTS_VOICE : getSelectedVoice();
}

export function getAudioInfo(
  rawText: string,
  options: { category?: TTSAudioCategory; voiceId?: string } = {},
): TTSAudioInfo | null {
  const cleaned = normalizeReadableText(rawText);
  if (!cleaned) return null;
  const category: TTSAudioCategory =
    options.category || (isSingleWordText(cleaned) ? "word" : "sentence");
  const voice = resolveVoice(cleaned, options.voiceId);
  const canonical = canonicalAudioKey(cleaned, category);
  if (!canonical) return null;
  const hash = fnv1aHex(canonical);
  const shard = hash.slice(0, 2);
  const bucket = category === "word" ? "words" : "sentences";
  // Voice-agnostic content-addressed path: strictly 1 audio copy per word/sentence globally
  const relPath = `${bucket}/${shard}/${hash}.mp3`;
  const fullPath = PathUtils.join(
    getAudioRootDir(),
    bucket,
    shard,
    `${hash}.mp3`,
  );
  return {
    category,
    voiceId: voice.id,
    hash,
    relPath,
    fullPath,
  };
}

/**
 * Migrate any legacy per-voice MP3 (audio/<bucket>/<voiceId>/<shard>/<hash>.mp3)
 * into the canonical single-copy path (audio/<bucket>/<shard>/<hash>.mp3) so existing
 * audio is reused seamlessly without re-synthesizing or duplicating files.
 */
async function tryMigrateLegacyAudio(
  info: TTSAudioInfo,
  cleanedText: string,
): Promise<boolean> {
  const bucket = info.category === "word" ? "words" : "sentences";
  const shard = info.hash.slice(0, 2);
  const legacyHash = fnv1aHex(
    info.category === "word" ? cleanedText.toLowerCase() : cleanedText,
  );
  const legacyShard = legacyHash.slice(0, 2);
  const candidateVoiceIds = Array.from(
    new Set([
      info.voiceId,
      ...TTS_VOICES.map((v) => v.id),
      CHINESE_TTS_VOICE.id,
    ]),
  );

  for (const vid of candidateVoiceIds) {
    const legacyPaths = [
      PathUtils.join(getAudioRootDir(), bucket, vid, shard, `${info.hash}.mp3`),
    ];
    if (legacyHash !== info.hash) {
      legacyPaths.push(
        PathUtils.join(
          getAudioRootDir(),
          bucket,
          vid,
          legacyShard,
          `${legacyHash}.mp3`,
        ),
      );
    }
    for (const legacyPath of legacyPaths) {
      try {
        if (await IOUtils.exists(legacyPath)) {
          const st = await IOUtils.stat(legacyPath);
          if ((st.size ?? 0) > 256) {
            const parentDir = PathUtils.parent(info.fullPath);
            if (parentDir) {
              await ensureDir(parentDir);
            }
            await IOUtils.move(legacyPath, info.fullPath);
            knownAudioPaths.add(info.fullPath);
            return true;
          }
        }
      } catch (_) {}
    }
  }
  return false;
}

async function resolveEdgeTtsCandidates(): Promise<EdgeTtsCandidate[]> {
  if (cachedWorkingCandidate) {
    return [
      cachedWorkingCandidate,
      ...(cachedAllCandidates || []).filter((c) => c !== cachedWorkingCandidate),
    ];
  }
  if (cachedAllCandidates) {
    return cachedAllCandidates;
  }

  const homeDir = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const rawCandidates: EdgeTtsCandidate[] = [
    {
      command: PathUtils.join(homeDir, ".local", "bin", "edge-tts"),
      prefixArgs: [],
      label: "~/.local/bin/edge-tts",
    },
    {
      command: PathUtils.join(
        homeDir,
        ".local",
        "share",
        "uv",
        "tools",
        "edge-tts",
        "bin",
        "edge-tts",
      ),
      prefixArgs: [],
      label: "uv-tool edge-tts",
    },
    {
      command: "/opt/homebrew/bin/edge-tts",
      prefixArgs: [],
      label: "homebrew edge-tts",
    },
    {
      command: "/usr/local/bin/edge-tts",
      prefixArgs: [],
      label: "usr-local edge-tts",
    },
    // uvx --offline starts in ~0.2s (avoids 5s+ PyPI metadata query on every run)
    {
      command: "/opt/homebrew/bin/uvx",
      prefixArgs: ["--offline", "edge-tts"],
      label: "homebrew uvx --offline",
    },
    {
      command: "/usr/local/bin/uvx",
      prefixArgs: ["--offline", "edge-tts"],
      label: "usr-local uvx --offline",
    },
    // Online uvx fallback (e.g. first run before wheel is cached locally)
    {
      command: "/opt/homebrew/bin/uvx",
      prefixArgs: ["edge-tts"],
      label: "homebrew uvx",
    },
    {
      command: "/usr/local/bin/uvx",
      prefixArgs: ["edge-tts"],
      label: "usr-local uvx",
    },
  ];

  const existing: EdgeTtsCandidate[] = [];
  const existsCache = new Map<string, boolean>();
  for (const c of rawCandidates) {
    let ok = existsCache.get(c.command);
    if (ok === undefined) {
      try {
        ok = await IOUtils.exists(c.command);
      } catch (_) {
        ok = false;
      }
      existsCache.set(c.command, ok);
    }
    if (ok) {
      existing.push(c);
    }
  }
  cachedAllCandidates = existing;
  return existing;
}

function getSubprocess() {
  return ChromeUtils.importESModule(
    "resource://gre/modules/Subprocess.sys.mjs",
  ).Subprocess;
}

async function runEdgeTtsOnce(
  candidate: EdgeTtsCandidate,
  text: string,
  voiceId: string,
  destPath: string,
): Promise<{ ok: boolean; stderr: string }> {
  const tmpPath = `${destPath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const Subprocess = getSubprocess();
  let proc: any = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stderr = "";

  try {
    proc = await Subprocess.call({
      command: candidate.command,
      arguments: [
        ...candidate.prefixArgs,
        "--voice",
        voiceId,
        "--text",
        text,
        "--write-media",
        tmpPath,
      ],
      stderr: "pipe",
    });

    const stderrPromise = (async () => {
      try {
        let chunk: string;
        while ((chunk = await proc.stderr.readString())) {
          stderr += chunk;
          if (stderr.length > 2048) {
            stderr = stderr.slice(-2048);
          }
        }
      } catch (_) {}
    })();

    const result = await new Promise<{ exitCode: number }>((resolve, reject) => {
      timer = setTimeout(() => {
        try {
          proc?.kill();
        } catch (_) {}
        reject(new Error(`edge-tts timeout after ${SYNTH_ATTEMPT_TIMEOUT_MS}ms`));
      }, SYNTH_ATTEMPT_TIMEOUT_MS);
      proc.wait().then(resolve, reject);
    });

    if (timer) clearTimeout(timer);
    await stderrPromise;

    if (result.exitCode === 0 && (await IOUtils.exists(tmpPath))) {
      const stat = await IOUtils.stat(tmpPath);
      if ((stat.size ?? 0) > 256) {
        await IOUtils.move(tmpPath, destPath);
        knownAudioPaths.add(destPath);
        cachedWorkingCandidate = candidate;
        return { ok: true, stderr };
      }
    }
    await IOUtils.remove(tmpPath, { ignoreAbsent: true });
    return { ok: false, stderr: stderr || `exitCode=${result.exitCode}` };
  } catch (e) {
    if (timer) clearTimeout(timer);
    try {
      await IOUtils.remove(tmpPath, { ignoreAbsent: true });
    } catch (_) {}
    return { ok: false, stderr: `${stderr} ${String(e)}`.trim() };
  }
}

async function ensureAudioFile(
  cleanedText: string,
  voice: TTSVoiceOption,
  category: TTSAudioCategory,
): Promise<TTSAudioInfo | null> {
  const info = getAudioInfo(cleanedText, { category, voiceId: voice.id });
  if (!info) return null;

  // Fast O(1) hit in memory
  if (knownAudioPaths.has(info.fullPath)) {
    try {
      if (await IOUtils.exists(info.fullPath)) {
        return info;
      }
      knownAudioPaths.delete(info.fullPath);
    } catch (_) {
      knownAudioPaths.delete(info.fullPath);
    }
  }

  // Check permanent single-copy disk storage under ~/Zotero/mind-vocab/audio/
  try {
    if (await IOUtils.exists(info.fullPath)) {
      const st = await IOUtils.stat(info.fullPath);
      if ((st.size ?? 0) > 256) {
        knownAudioPaths.add(info.fullPath);
        return info;
      }
    }
  } catch (_) {}

  // Reuse & migrate any legacy per-voice audio copy into the canonical single-copy path
  if (await tryMigrateLegacyAudio(info, cleanedText)) {
    return info;
  }

  const inflightKey = info.fullPath;
  const existingPromise = inFlightSynth.get(inflightKey);
  if (existingPromise) {
    const resolved = await existingPromise;
    return resolved ? info : null;
  }

  const synthPromise = (async (): Promise<string | null> => {
    const parentDir = PathUtils.parent(info.fullPath);
    if (parentDir) {
      await ensureDir(parentDir);
    }

    const candidates = await resolveEdgeTtsCandidates();
    if (candidates.length === 0) {
      Zotero.debug("Translate TTS: no edge-tts binary found (no mechanical fallback)");
      return null;
    }

    for (let attempt = 1; attempt <= SYNTH_MAX_ATTEMPTS; attempt++) {
      if (deletedAudioPaths.has(info.fullPath)) {
        return null;
      }
      for (const candidate of candidates) {
        const { ok, stderr } = await runEdgeTtsOnce(
          candidate,
          cleanedText,
          voice.id,
          info.fullPath,
        );
        if (ok) {
          if (deletedAudioPaths.has(info.fullPath)) {
            knownAudioPaths.delete(info.fullPath);
            try {
              await IOUtils.remove(info.fullPath, { ignoreAbsent: true });
            } catch (_) {}
            return null;
          }
          return info.fullPath;
        }
        Zotero.debug(
          `Translate TTS: attempt ${attempt}/${SYNTH_MAX_ATTEMPTS} failed with ${candidate.label}: ${stderr}`,
        );
        // If this was an offline uvx miss, immediately try next candidate (e.g. online uvx)
        if (
          candidate.prefixArgs.includes("--offline") &&
          /cache|offline|not found|no solution/i.test(stderr)
        ) {
          if (cachedWorkingCandidate === candidate) {
            cachedWorkingCandidate = null;
          }
          continue;
        }
        // For network / websocket errors on the working candidate, break inner loop to retry with backoff
        break;
      }
      if (attempt < SYNTH_MAX_ATTEMPTS) {
        const delayMs = attempt === 1 ? 800 : 2000;
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    return null;
  })().finally(() => {
    inFlightSynth.delete(inflightKey);
  });

  inFlightSynth.set(inflightKey, synthPromise);
  const savedPath = await synthPromise;
  return savedPath ? info : null;
}

function pumpBgQueue() {
  while (bgActiveCount < MAX_BG_CONCURRENCY && bgQueue.length > 0) {
    const job = bgQueue.shift()!;
    bgActiveCount++;
    ensureAudioFile(job.text, job.voice, job.category)
      .then((info) => job.resolve(info ? info.relPath : null))
      .catch(() => job.resolve(null))
      .finally(() => {
        bgActiveCount--;
        pumpBgQueue();
      });
  }
}

/**
 * Silently synthesize and permanently save neural TTS audio in the background
 * without interrupting current playback.
 */
export function prefetchSpeech(
  rawText: string,
  options: { category?: TTSAudioCategory; voiceId?: string } = {},
): Promise<string | null> {
  const cleaned = normalizeReadableText(rawText);
  if (!cleaned || !hasReadableText(cleaned)) {
    return Promise.resolve(null);
  }
  const category: TTSAudioCategory =
    options.category || (isSingleWordText(cleaned) ? "word" : "sentence");
  const voice = resolveVoice(cleaned, options.voiceId);
  const info = getAudioInfo(cleaned, { category, voiceId: voice.id });
  if (!info) return Promise.resolve(null);
  deletedAudioPaths.delete(info.fullPath);

  // Instant return if already confirmed in memory
  if (knownAudioPaths.has(info.fullPath)) {
    return Promise.resolve(info.relPath);
  }

  return new Promise<string | null>((resolve) => {
    bgQueue.push({ fullPath: info.fullPath, text: cleaned, category, voice, resolve });
    pumpBgQueue();
  });
}

async function removeDirIfEmpty(dirPath: string): Promise<void> {
  try {
    if (!(await IOUtils.exists(dirPath))) {
      createdDirs.delete(dirPath);
      return;
    }
    const children = await IOUtils.getChildren(dirPath);
    if (children.length === 0) {
      await IOUtils.remove(dirPath, { ignoreAbsent: true });
      createdDirs.delete(dirPath);
    }
  } catch (_) {}
}

/**
 * Delete a stored MP3 audio file (and any legacy per-voice copy) once no vocabulary
 * document or example references it anymore. Also cancels pending prefetch jobs and
 * removes empty shard directories.
 */
export async function deleteAudioFile(relPath: string): Promise<boolean> {
  if (!relPath) return false;
  const parts = String(relPath)
    .replace(/^\/+/, "")
    .split("/")
    .filter((p) => p && p !== "." && p !== "..");
  if (parts.length < 2) return false;

  const audioRoot = getAudioRootDir();
  const fullPath = PathUtils.join(audioRoot, ...parts);
  deletedAudioPaths.add(fullPath);
  knownAudioPaths.delete(fullPath);

  // Cancel any queued background prefetch for this exact file
  for (let i = bgQueue.length - 1; i >= 0; i--) {
    if (bgQueue[i].fullPath === fullPath) {
      const [removed] = bgQueue.splice(i, 1);
      removed.resolve(null);
    }
  }

  // Stop playback or loading if this audio is currently active
  if (activeAudioPath === fullPath) {
    stopTTS();
  }

  let removedAny = false;
  try {
    if (await IOUtils.exists(fullPath)) {
      await IOUtils.remove(fullPath, { ignoreAbsent: true });
      removedAny = true;
    }
    const parentDir = PathUtils.parent(fullPath);
    if (parentDir && parentDir !== audioRoot) {
      const bucketRoot = PathUtils.join(audioRoot, parts[0]);
      if (parentDir !== bucketRoot) {
        await removeDirIfEmpty(parentDir);
      }
    }
  } catch (e) {
    Zotero.debug(`Translate TTS: failed to delete audio ${relPath}: ${String(e)}`);
  }

  // Also clean any legacy per-voice duplicate under audio/<bucket>/<voiceId>/<shard>/<hash>.mp3
  if (parts.length === 3 && (parts[0] === "words" || parts[0] === "sentences")) {
    const [bucket, shard, fileName] = parts;
    const candidateVoiceIds = Array.from(
      new Set([...TTS_VOICES.map((v) => v.id), CHINESE_TTS_VOICE.id]),
    );
    for (const vid of candidateVoiceIds) {
      const legacyPath = PathUtils.join(audioRoot, bucket, vid, shard, fileName);
      deletedAudioPaths.add(legacyPath);
      knownAudioPaths.delete(legacyPath);
      try {
        if (await IOUtils.exists(legacyPath)) {
          await IOUtils.remove(legacyPath, { ignoreAbsent: true });
          removedAny = true;
          await removeDirIfEmpty(PathUtils.join(audioRoot, bucket, vid, shard));
          await removeDirIfEmpty(PathUtils.join(audioRoot, bucket, vid));
        }
      } catch (_) {}
    }
  }

  return removedAny;
}

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedAudioCtx && sharedAudioCtx.state !== "closed") {
    return sharedAudioCtx;
  }
  sharedAudioCtx = null;
  cachedWarmupBuffer = null;
  const AudioCtxCtor =
    (Zotero.getMainWindow() as any)?.AudioContext ||
    (globalThis as any).AudioContext;
  if (!AudioCtxCtor) {
    return null;
  }
  try {
    sharedAudioCtx = new AudioCtxCtor();
    return sharedAudioCtx;
  } catch (e) {
    Zotero.debug(`Translate TTS: AudioContext unavailable: ${String(e)}`);
    return null;
  }
}

function getWarmupBuffer(ctx: AudioContext): AudioBuffer {
  if (
    cachedWarmupBuffer &&
    cachedWarmupBuffer.sampleRate === ctx.sampleRate
  ) {
    return cachedWarmupBuffer;
  }
  // Ultra-quiet (-68 dB), smoothly ramped 160 Hz buffer: inaudible to human ears,
  // yet non-zero enough to wake macOS CoreAudio + Bluetooth A2DP / speaker auto-mute DSP.
  const frameCount = Math.max(1, Math.ceil(ctx.sampleRate * COLD_WARMUP_SEC));
  const buffer = ctx.createBuffer(1, frameCount, ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  const fadeSamples = Math.min(
    Math.floor(ctx.sampleRate * 0.03),
    Math.floor(frameCount / 3),
  );
  const amp = 0.0004;
  const omega = (2 * Math.PI * 160) / ctx.sampleRate;
  for (let i = 0; i < frameCount; i++) {
    let env = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) {
        env = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
      } else if (i > frameCount - fadeSamples) {
        env =
          0.5 * (1 - Math.cos((Math.PI * (frameCount - i)) / fadeSamples));
      }
    }
    channel[i] = Math.sin(omega * i) * amp * env;
  }
  cachedWarmupBuffer = buffer;
  return buffer;
}

function scheduleAudioCtxIdleSuspend() {
  if (idleSuspendTimer) {
    clearTimeout(idleSuspendTimer);
    idleSuspendTimer = null;
  }
  idleSuspendTimer = setTimeout(() => {
    idleSuspendTimer = null;
    if (
      sharedAudioCtx &&
      sharedAudioCtx.state === "running" &&
      !activeBufferSource &&
      !activeAudio
    ) {
      void sharedAudioCtx.suspend().catch(() => {});
    }
  }, IDLE_SUSPEND_DELAY_MS);
}

function clearAudioCtxIdleSuspend() {
  if (idleSuspendTimer) {
    clearTimeout(idleSuspendTimer);
    idleSuspendTimer = null;
  }
}

async function warmupAudioOutputIfCold(
  generation: number,
  waitForCompletion: boolean,
): Promise<{ ctx: AudioContext | null; isCold: boolean }> {
  const ctx = getOrCreateAudioContext();
  if (!ctx) {
    return { ctx: null, isCold: false };
  }
  clearAudioCtxIdleSuspend();
  const isCold =
    ctx.state !== "running" ||
    Date.now() - lastAudioEndAt > AUDIO_WARMUP_IDLE_MS;

  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch (_) {}
  }
  if (generation !== runGeneration) {
    return { ctx, isCold };
  }

  if (isCold && waitForCompletion) {
    try {
      const warmup = ctx.createBufferSource();
      warmup.buffer = getWarmupBuffer(ctx);
      warmup.connect(ctx.destination);
      activeWarmupSource = warmup;
      warmup.onended = () => {
        if (activeWarmupSource === warmup) {
          activeWarmupSource = null;
        }
        try {
          warmup.disconnect();
        } catch (_) {}
      };
      warmup.start(ctx.currentTime);
      await new Promise((r) => setTimeout(r, Math.round(COLD_WARMUP_SEC * 1000)));
    } catch (_) {}
  }

  return { ctx, isCold };
}

async function playViaWebAudio(
  bytes: Uint8Array,
  mp3Path: string,
  generation: number,
  activeKey: string,
  activeSourceId: string | null,
): Promise<boolean | null> {
  const { ctx, isCold } = await warmupAudioOutputIfCold(generation, false);
  if (!ctx) return null;
  if (generation !== runGeneration) return false;

  let decoded: AudioBuffer;
  try {
    const arrayBuf = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    decoded = await ctx.decodeAudioData(arrayBuf);
  } catch (e) {
    Zotero.debug(`Translate TTS: WebAudio decode fallback: ${String(e)}`);
    return null;
  }
  if (generation !== runGeneration) return false;

  const startNow = ctx.currentTime + 0.01;
  const leadInSec = isCold ? COLD_WARMUP_SEC : WARM_LEAD_IN_SEC;

  let warmup: AudioBufferSourceNode | null = null;
  if (isCold) {
    warmup = ctx.createBufferSource();
    warmup.buffer = getWarmupBuffer(ctx);
    warmup.connect(ctx.destination);
    activeWarmupSource = warmup;
    warmup.onended = () => {
      if (activeWarmupSource === warmup) {
        activeWarmupSource = null;
      }
      try {
        warmup?.disconnect();
      } catch (_) {}
    };
    warmup.start(startNow);
  }

  const source = ctx.createBufferSource();
  source.buffer = decoded;
  source.connect(ctx.destination);
  activeBufferSource = source;
  activeAudioPath = mp3Path;
  emitStatus("playing", activeKey, activeSourceId);

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (activePlaybackCancel === cancel) {
        activePlaybackCancel = null;
      }
      if (activeBufferSource === source) {
        activeBufferSource = null;
      }
      if (warmup && activeWarmupSource === warmup) {
        activeWarmupSource = null;
      }
      if (activeAudioPath === mp3Path) {
        activeAudioPath = null;
      }
      try {
        source.disconnect();
      } catch (_) {}
      try {
        warmup?.disconnect();
      } catch (_) {}
      lastAudioEndAt = Date.now();
      scheduleAudioCtxIdleSuspend();
      if (generation === runGeneration) {
        emitStatus("idle", null, null);
      }
      resolve(ok);
    };

    const cancel = () => {
      try {
        source.onended = null;
        source.stop();
      } catch (_) {}
      try {
        if (warmup) {
          warmup.onended = null;
          warmup.stop();
        }
      } catch (_) {}
      finish(false);
    };

    activePlaybackCancel = cancel;
    source.onended = () => finish(true);

    try {
      source.start(startNow + leadInSec);
    } catch (_) {
      finish(false);
    }
  });
}

async function playMp3File(
  mp3Path: string,
  rate: number,
  generation: number,
  activeKey: string,
  activeSourceId: string | null,
): Promise<boolean> {
  const bytes = await IOUtils.read(mp3Path);
  if (generation !== runGeneration) {
    return false;
  }

  // Prefer Web Audio API at normal 1.0x speed for sample-accurate Bluetooth/CoreAudio
  // pre-roll warm-up so short single words never lose their initial consonant.
  if (Math.abs(rate - 1.0) < 0.01) {
    const webAudioResult = await playViaWebAudio(
      bytes,
      mp3Path,
      generation,
      activeKey,
      activeSourceId,
    );
    if (webAudioResult !== null) {
      return webAudioResult;
    }
    if (generation !== runGeneration) {
      return false;
    }
  } else {
    // At custom playback rates we keep HTMLAudioElement for preservesPitch=true,
    // while still warming up Bluetooth / CoreAudio first if the output was idle.
    await warmupAudioOutputIfCold(generation, true);
    if (generation !== runGeneration) {
      return false;
    }
  }

  const BlobCtor = ztoolkit.getGlobal("Blob");
  const URLObj = ztoolkit.getGlobal("URL");
  const AudioCtor = ztoolkit.getGlobal("Audio");

  const blob = new BlobCtor([bytes as unknown as BlobPart], { type: "audio/mpeg" });
  const blobUrl = URLObj.createObjectURL(blob);
  const audio = new AudioCtor(blobUrl) as HTMLAudioElement;
  audio.playbackRate = rate;
  if ("preservesPitch" in audio) {
    (audio as any).preservesPitch = true;
  }

  activeAudio = audio;
  activeBlobUrl = blobUrl;
  activeAudioPath = mp3Path;
  emitStatus("playing", activeKey, activeSourceId);

  return await new Promise<boolean>((resolve) => {
    const cleanup = (ok: boolean) => {
      if (activeAudio === audio) {
        activeAudio = null;
      }
      if (activeBlobUrl === blobUrl) {
        activeBlobUrl = null;
      }
      if (activeAudioPath === mp3Path) {
        activeAudioPath = null;
      }
      try {
        URLObj.revokeObjectURL(blobUrl);
      } catch (_) {}
      lastAudioEndAt = Date.now();
      scheduleAudioCtxIdleSuspend();
      if (generation === runGeneration) {
        emitStatus("idle", null, null);
      }
      resolve(ok);
    };

    audio.addEventListener("ended", () => cleanup(true), { once: true });
    audio.addEventListener("error", () => cleanup(false), { once: true });

    Promise.resolve(audio.play()).catch(() => cleanup(false));
  });
}

export function stopTTS() {
  runGeneration++;
  if (activePlaybackCancel) {
    const cancel = activePlaybackCancel;
    activePlaybackCancel = null;
    try {
      cancel();
    } catch (_) {}
  }
  if (activeWarmupSource) {
    try {
      activeWarmupSource.onended = null;
      activeWarmupSource.stop();
      activeWarmupSource.disconnect();
    } catch (_) {}
    activeWarmupSource = null;
  }
  if (activeBufferSource) {
    try {
      activeBufferSource.onended = null;
      activeBufferSource.stop();
      activeBufferSource.disconnect();
    } catch (_) {}
    activeBufferSource = null;
  }
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.src = "";
    } catch (_) {}
    activeAudio = null;
  }
  if (activeBlobUrl) {
    try {
      ztoolkit.getGlobal("URL").revokeObjectURL(activeBlobUrl);
    } catch (_) {}
    activeBlobUrl = null;
  }
  activeAudioPath = null;
  emitStatus("idle", null, null);
}

export async function toggleSpeakText(
  rawText: string,
  options: {
    forceRestart?: boolean;
    sourceId?: string | null;
    category?: TTSAudioCategory;
    voiceId?: string;
  } = {},
): Promise<string | null> {
  const { forceRestart = false, sourceId = null, voiceId } = options;
  const cleaned = normalizeReadableText(rawText);
  if (!cleaned) {
    return null;
  }

  const category: TTSAudioCategory =
    options.category || (isSingleWordText(cleaned) ? "word" : "sentence");
  const voice = resolveVoice(cleaned, voiceId);
  const rate = getSelectedRate();
  const activeKey = `${category}|${voice.id}|${fnv1aHex(category === "word" ? cleaned.toLowerCase() : cleaned)}`;

  const isSameActive =
    currentStatus !== "idle" &&
    ((sourceId && currentActiveSourceId === sourceId) ||
      (!sourceId && currentActiveKey === activeKey));

  if (!forceRestart && isSameActive) {
    stopTTS();
    return null;
  }

  stopTTS();
  const generation = runGeneration;
  const targetInfo = getAudioInfo(cleaned, { category, voiceId: voice.id });
  if (targetInfo) {
    // Allow re-synthesizing an audio file that was previously deleted in this session
    deletedAudioPaths.delete(targetInfo.fullPath);
    activeAudioPath = targetInfo.fullPath;
  }
  emitStatus("loading", activeKey, sourceId);

  try {
    const info = await ensureAudioFile(cleaned, voice, category);
    if (generation !== runGeneration) {
      return info ? info.relPath : null;
    }

    if (info) {
      await playMp3File(info.fullPath, rate, generation, activeKey, sourceId);
      return info.relPath;
    }

    // Never degrade to mechanical macOS `say` — simply reset status to idle
    Zotero.debug("Translate TTS: neural synthesis unavailable, skipping playback (no mechanical fallback)");
    if (generation === runGeneration) {
      emitStatus("idle", null, null);
    }
    return null;
  } catch (e) {
    Zotero.logError(e as Error);
    if (generation === runGeneration) {
      emitStatus("idle", null, null);
    }
    return null;
  }
}

export async function speakText(
  rawText: string,
  options: {
    sourceId?: string | null;
    category?: TTSAudioCategory;
    voiceId?: string;
  } = {},
): Promise<string | null> {
  return toggleSpeakText(rawText, { ...options, forceRestart: true });
}

export async function toggleSpeakEnglish(rawText: string, forceRestart = false) {
  return toggleSpeakText(rawText, { forceRestart });
}
