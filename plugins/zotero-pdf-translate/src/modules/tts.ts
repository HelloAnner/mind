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

type StatusListener = (
  status: TTSStatus,
  activeKey: string | null,
  activeSourceId: string | null,
) => void;

const MAX_TEXT_LENGTH = 4000;
const SYNTH_TIMEOUT_MS = 12000;
const MAX_CACHE_ENTRIES = 1000;

let activeAudio: HTMLAudioElement | null = null;
let activeBlobUrl: string | null = null;
let activeProc: any = null;
let currentStatus: TTSStatus = "idle";
let currentActiveKey: string | null = null;
let currentActiveSourceId: string | null = null;
let runGeneration = 0;
let cachedEdgeBin: { command: string; prefixArgs: string[] } | null | undefined =
  undefined;
let cachedSayVoices: Set<string> | null = null;
let pruningInProgress = false;
const listeners = new Set<StatusListener>();

function emitStatus(
  status: TTSStatus,
  activeKey: string | null,
  activeSourceId: string | null = null,
) {
  currentStatus = status;
  currentActiveKey = activeKey;
  currentActiveSourceId = activeSourceId;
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

async function getCacheDir(): Promise<string> {
  const dir = Zotero.isMac
    ? PathUtils.join(
        Services.dirsvc.get("Home", Ci.nsIFile).path,
        "Library",
        "Caches",
        "zotero-mind-tts",
      )
    : PathUtils.join(
        Services.dirsvc.get("TmpD", Ci.nsIFile).path,
        "zotero-mind-tts",
      );
  await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
  return dir;
}

async function touchCacheEntry(cachePath: string): Promise<void> {
  try {
    await IOUtils.setModificationTime(cachePath);
  } catch (_) {}
}

async function pruneCacheLRU(cacheDir: string): Promise<void> {
  if (pruningInProgress) {
    return;
  }
  pruningInProgress = true;
  try {
    const children = await IOUtils.getChildren(cacheDir);
    const mp3Paths: string[] = [];
    const now = Date.now();

    for (const filePath of children) {
      if (filePath.endsWith(".mp3")) {
        mp3Paths.push(filePath);
      } else if (filePath.includes(".tmp.")) {
        try {
          const st = await IOUtils.stat(filePath);
          if (now - (st.lastModified ?? 0) > 10 * 60 * 1000) {
            await IOUtils.remove(filePath, { ignoreAbsent: true });
          }
        } catch (_) {}
      }
    }

    if (mp3Paths.length <= MAX_CACHE_ENTRIES) {
      return;
    }

    const entries: Array<{ path: string; lastModified: number }> = [];
    for (const filePath of mp3Paths) {
      try {
        const st = await IOUtils.stat(filePath);
        entries.push({ path: filePath, lastModified: st.lastModified ?? 0 });
      } catch (_) {}
    }

    if (entries.length <= MAX_CACHE_ENTRIES) {
      return;
    }

    // Evict least-recently-used entries (oldest modification time first)
    entries.sort((a, b) => a.lastModified - b.lastModified);
    const evictCount = entries.length - MAX_CACHE_ENTRIES;
    for (let i = 0; i < evictCount; i++) {
      await IOUtils.remove(entries[i].path, { ignoreAbsent: true });
    }
    Zotero.debug(`Translate TTS: evicted ${evictCount} oldest cached audio file(s) (LRU cap=${MAX_CACHE_ENTRIES})`);
  } catch (e) {
    Zotero.debug(`Translate TTS: LRU prune error: ${String(e)}`);
  } finally {
    pruningInProgress = false;
  }
}

async function resolveEdgeTtsBinary(): Promise<{
  command: string;
  prefixArgs: string[];
} | null> {
  if (cachedEdgeBin !== undefined) {
    return cachedEdgeBin;
  }
  const homeDir = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const candidates: Array<{ command: string; prefixArgs: string[] }> = [
    {
      command: PathUtils.join(homeDir, ".local", "bin", "edge-tts"),
      prefixArgs: [],
    },
    { command: "/opt/homebrew/bin/edge-tts", prefixArgs: [] },
    { command: "/usr/local/bin/edge-tts", prefixArgs: [] },
    { command: "/opt/homebrew/bin/uvx", prefixArgs: ["edge-tts"] },
    { command: "/usr/local/bin/uvx", prefixArgs: ["edge-tts"] },
  ];
  for (const c of candidates) {
    try {
      if (await IOUtils.exists(c.command)) {
        cachedEdgeBin = c;
        return c;
      }
    } catch (_) {}
  }
  cachedEdgeBin = null;
  return null;
}

function getSubprocess() {
  return ChromeUtils.importESModule(
    "resource://gre/modules/Subprocess.sys.mjs",
  ).Subprocess;
}

async function synthesizeWithEdgeTts(
  text: string,
  voice: TTSVoiceOption,
  cachePath: string,
  generation: number,
): Promise<boolean> {
  const bin = await resolveEdgeTtsBinary();
  if (!bin) {
    return false;
  }

  const tmpPath = `${cachePath}.tmp.${Date.now()}`;
  const Subprocess = getSubprocess();
  let proc: any = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    proc = await Subprocess.call({
      command: bin.command,
      arguments: [
        ...bin.prefixArgs,
        "--voice",
        voice.id,
        "--text",
        text,
        "--write-media",
        tmpPath,
      ],
      stderr: "pipe",
    });
    activeProc = proc;

    const result = await new Promise<{ exitCode: number }>((resolve, reject) => {
      timer = setTimeout(() => {
        try {
          proc?.kill();
        } catch (_) {}
        reject(new Error("edge-tts synthesis timeout"));
      }, SYNTH_TIMEOUT_MS);
      proc.wait().then(resolve, reject);
    });

    if (timer) clearTimeout(timer);
    if (activeProc === proc) activeProc = null;

    if (generation !== runGeneration) {
      await IOUtils.remove(tmpPath, { ignoreAbsent: true });
      return false;
    }

    if (result.exitCode === 0 && (await IOUtils.exists(tmpPath))) {
      const stat = await IOUtils.stat(tmpPath);
      if ((stat.size ?? 0) > 256) {
        await IOUtils.move(tmpPath, cachePath);
        return true;
      }
    }
    await IOUtils.remove(tmpPath, { ignoreAbsent: true });
    return false;
  } catch (e) {
    if (timer) clearTimeout(timer);
    if (activeProc === proc) activeProc = null;
    try {
      await IOUtils.remove(tmpPath, { ignoreAbsent: true });
    } catch (_) {}
    Zotero.debug(`Translate TTS: edge-tts failed (${String(e)}), falling back to macOS say`);
    return false;
  }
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
  emitStatus("playing", activeKey, activeSourceId);

  return await new Promise<boolean>((resolve) => {
    const cleanup = (ok: boolean) => {
      if (activeAudio === audio) {
        activeAudio = null;
      }
      if (activeBlobUrl === blobUrl) {
        activeBlobUrl = null;
      }
      try {
        URLObj.revokeObjectURL(blobUrl);
      } catch (_) {}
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

async function detectBestMacSayVoice(accent: "US" | "UK" | "ZH"): Promise<string> {
  if (!cachedSayVoices) {
    cachedSayVoices = new Set();
    try {
      const Subprocess = getSubprocess();
      const proc = await Subprocess.call({
        command: "/usr/bin/say",
        arguments: ["-v", "?"],
        stdout: "pipe",
      });
      let out = "";
      let chunk: string;
      while ((chunk = await proc.stdout.readString())) {
        out += chunk;
      }
      await proc.wait();
      for (const line of out.split("\n")) {
        const match = line.match(/^(.+?)\s+[a-z]{2}_[A-Z]{2}\s+#/);
        if (match) {
          cachedSayVoices.add(match[1].trim());
        }
      }
    } catch (_) {}
  }

  const preferred =
    accent === "ZH"
      ? [
          "Tingting (Enhanced)",
          "Tingting",
          "Meijia (Enhanced)",
          "Meijia",
          "Eddy (中文（中国大陆）)",
          "Flo (中文（中国大陆）)",
        ]
      : accent === "UK"
        ? [
            "Jamie (Premium)",
            "Serena (Premium)",
            "Daniel (Enhanced)",
            "Kate (Enhanced)",
            "Daniel",
          ]
        : [
            "Zoe (Premium)",
            "Ava (Premium)",
            "Evan (Enhanced)",
            "Samantha (Enhanced)",
            "Samantha",
          ];

  for (const name of preferred) {
    if (cachedSayVoices.has(name)) {
      return name;
    }
  }
  return accent === "ZH" ? "Tingting" : accent === "UK" ? "Daniel" : "Samantha";
}

async function speakWithMacSay(
  text: string,
  voice: TTSVoiceOption,
  rate: number,
  generation: number,
  activeKey: string,
  activeSourceId: string | null,
): Promise<void> {
  if (!Zotero.isMac || generation !== runGeneration) {
    emitStatus("idle", null, null);
    return;
  }
  const sayVoice = await detectBestMacSayVoice(voice.accent);
  if (generation !== runGeneration) {
    return;
  }
  const wpm = String(Math.round(180 * rate));
  const Subprocess = getSubprocess();
  let proc: any = null;
  try {
    emitStatus("playing", activeKey, activeSourceId);
    proc = await Subprocess.call({
      command: "/usr/bin/say",
      arguments: ["-v", sayVoice, "-r", wpm, text],
    });
    activeProc = proc;
    await proc.wait();
  } catch (e) {
    Zotero.debug(`Translate TTS: macOS say fallback error: ${String(e)}`);
  } finally {
    if (activeProc === proc) activeProc = null;
    if (generation === runGeneration) {
      emitStatus("idle", null, null);
    }
  }
}

export function stopTTS() {
  runGeneration++;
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
  if (activeProc) {
    try {
      activeProc.kill();
    } catch (_) {}
    activeProc = null;
  }
  emitStatus("idle", null, null);
}

export async function toggleSpeakText(
  rawText: string,
  options: { forceRestart?: boolean; sourceId?: string | null } = {},
) {
  const { forceRestart = false, sourceId = null } = options;
  const cleaned = normalizeReadableText(rawText);
  if (!cleaned) {
    return;
  }

  const lang = detectTextLanguage(cleaned);
  const voice = lang === "zh" ? CHINESE_TTS_VOICE : getSelectedVoice();
  const rate = getSelectedRate();
  const activeKey = `${voice.id}|${fnv1aHex(cleaned)}`;

  const isSameActive =
    currentStatus !== "idle" &&
    ((sourceId && currentActiveSourceId === sourceId) ||
      (!sourceId && currentActiveKey === activeKey));

  if (!forceRestart && isSameActive) {
    stopTTS();
    return;
  }

  stopTTS();
  const generation = runGeneration;
  emitStatus("loading", activeKey, sourceId);

  try {
    const cacheDir = await getCacheDir();
    const cachePath = PathUtils.join(cacheDir, `${fnv1aHex(activeKey)}.mp3`);

    let ready = await IOUtils.exists(cachePath);
    if (ready) {
      // Refresh mtime so frequently replayed clips stay hot in LRU
      void touchCacheEntry(cachePath);
    } else {
      ready = await synthesizeWithEdgeTts(cleaned, voice, cachePath, generation);
      if (ready) {
        void pruneCacheLRU(cacheDir);
      }
    }
    if (generation !== runGeneration) {
      return;
    }

    if (ready) {
      const played = await playMp3File(
        cachePath,
        rate,
        generation,
        activeKey,
        sourceId,
      );
      if (played || generation !== runGeneration) {
        return;
      }
    }

    // Automatic offline / error fallback to macOS native voice
    await speakWithMacSay(cleaned, voice, rate, generation, activeKey, sourceId);
  } catch (e) {
    Zotero.logError(e as Error);
    if (generation === runGeneration) {
      emitStatus("idle", null, null);
    }
  }
}

export async function toggleSpeakEnglish(rawText: string, forceRestart = false) {
  return toggleSpeakText(rawText, { forceRestart });
}
