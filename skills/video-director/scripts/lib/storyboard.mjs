// Storyboard loading, validation, timing and caption layout.
import { ensureDir, wrapLines, splitCaptionChunks } from "./util.mjs";

export const DEFAULT_MODELS = {
  image: "black-forest-labs/flux.1-schnell",
  tts: "openai/tts-1",
  vision: "openai/gpt-5.4-nano",
  clip: "alibaba/wan-2.2-fast",
};

const ALLOWED_TRANSITIONS = new Set([
  "fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight", "wipeup", "wipedown",
  "slideleft", "slideright", "slideup", "slidedown", "circleopen", "circleclose", "smoothleft", "smoothright",
]);

export function loadStoryboard(file) {
  let raw;
  try {
    raw = JSON.parse(requireText(file));
  } catch (e) {
    throw new Error(`Cannot read storyboard JSON ${file}: ${e.message}`);
  }
  return raw;
}

import fs from "node:fs";
function requireText(file) {
  if (!fs.existsSync(file)) throw new Error("file does not exist");
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}

export function normalizeStoryboard(raw, opts = {}) {
  if (!raw || typeof raw !== "object") throw new Error("Storyboard must be a JSON object");
  const shotsRaw = Array.isArray(raw.shots) ? raw.shots : [];
  if (shotsRaw.length < 2) throw new Error("Storyboard needs at least 2 shots");
  if (shotsRaw.length > 8) throw new Error("Storyboard supports at most 8 shots (keep runs small and fast)");

  let width = 1280;
  let height = 720;
  if (opts.resolution && /^\d+x\d+$/.test(opts.resolution)) {
    const [w, h] = opts.resolution.split("x").map(Number);
    width = w;
    height = h;
  } else if (raw.resolution && /^\d+x\d+$/.test(raw.resolution)) {
    const [w, h] = raw.resolution.split("x").map(Number);
    width = w;
    height = h;
  }
  if (width < 320 || height < 240 || width % 2 || height % 2) {
    throw new Error(`Resolution must be even and at least 320x240 (got ${width}x${height})`);
  }
  const scale = height / 720;
  const wscale = width / 1280;
  const fps = Math.max(12, Math.min(30, Number(opts.fps || raw.fps || 24)));
  const xfade = Math.max(0, Math.min(1.5, Number(raw.xfade ?? 0.5)));
  const cap = raw.caption || {};
  const models = raw.models || {};

  const shots = shotsRaw.map((s, i) => {
    if (!s || typeof s !== "object") throw new Error(`Shot ${i + 1} must be an object`);
    const narration = String(s.narration || "").trim();
    const imagePrompt = String(s.imagePrompt || "").trim();
    if (!imagePrompt) throw new Error(`Shot ${i + 1} is missing imagePrompt`);
    if (!narration) throw new Error(`Shot ${i + 1} is missing narration`);
    const transition = String(s.transition || "fade").toLowerCase();
    return {
      id: String(s.id || `s${i + 1}`),
      title: String(s.title || `Shot ${i + 1}`),
      imagePrompt,
      narration,
      caption: s.caption ? String(s.caption).trim() : narration,
      minDuration: Number(s.minDuration ?? 4.0),
      transition: ALLOWED_TRANSITIONS.has(transition) ? transition : "fade",
      seed: Number.isFinite(Number(s.seed)) ? Number(s.seed) : 1000 + i * 17,
      clip: s.clip ? String(s.clip) : null,
      clipPrompt: s.clipPrompt ? String(s.clipPrompt).trim() : null,
      clipModel: s.clipModel ? String(s.clipModel) : null,
      captionOverride: null,
    };
  });

  return {
    title: String(raw.title || "Untitled").trim(),
    prompt: raw.prompt ? String(raw.prompt).trim() : null,
    width,
    height,
    fps,
    xfade,
    voice: String(opts.voice || raw.voice || "nova"),
    imageModel: String(opts.imageModel || models.image || raw.imageModel || DEFAULT_MODELS.image),
    ttsModel: String(opts.ttsModel || models.tts || raw.ttsModel || DEFAULT_MODELS.tts),
    visionModel: String(opts.visionModel || models.vision || raw.visionModel || DEFAULT_MODELS.vision),
    clipModel: String(models.clip || raw.clipModel || DEFAULT_MODELS.clip),
    caption: {
      font: String(cap.font || raw.captionFont || "Arial"),
      maxCharsPerLine: Number(cap.maxCharsPerLine || 44),
      maxLines: Number(cap.maxLines || 2),
      fontSize: Number(cap.fontSize || Math.round(34 * scale)),
      marginV: Number(cap.marginV || Math.round(48 * scale)),
      marginL: Number(cap.marginL || Math.round(72 * wscale)),
      marginR: Number(cap.marginR || Math.round(72 * wscale)),
    },
    titleStyle: {
      font: String(cap.titleFont || cap.font || raw.captionFont || "Arial"),
      fontSize: Number(cap.titleFontSize || Math.round(58 * scale)),
      marginL: Number(cap.titleMarginL || Math.round(64 * wscale)),
      marginV: Number(cap.titleMarginV || Math.round(54 * scale)),
      maxCharsPerLine: Number(cap.titleMaxCharsPerLine || 28),
    },
    music: raw.music || null,
    shots,
  };
}

const round1 = (n) => Math.round(n * 10) / 10;

// Build the concrete timeline, caption events and asset slots.
// `audioDurations[i]` comes from probing each generated narration file.
export function buildPlan(sb, { audioDurations = [], state = {}, assets = {} } = {}) {
  const n = sb.shots.length;
  const durations = sb.shots.map((s, i) => {
    const audio = Number(audioDurations[i] || 0);
    let d = Math.max(s.minDuration || 4.0, audio + 0.9);
    d += Number(state.durationBump?.[i] || 0);
    return round1(Math.max(2.5, Math.min(d, 20)));
  });

  const starts = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    starts[i] = round1(t);
    t += durations[i];
    if (i < n - 1) t -= sb.xfade;
  }
  const total = round1(t);

  const captionFontSize = Number(state.captionFontSize || sb.caption.fontSize);
  const captions = [];
  for (let i = 0; i < n; i++) {
    const shot = sb.shots[i];
    const text = state.captionOverrides?.[i] ?? shot.caption ?? shot.narration;
    const chunks = splitCaptionChunks(text, sb.caption.maxCharsPerLine, sb.caption.maxLines);
    const totalChars = chunks.reduce((sum, c) => sum + c.length, 0) || 1;
    const winStart = starts[i] + 0.2;
    const winEnd = i < n - 1
      ? starts[i] + durations[i] - sb.xfade - 0.02
      : starts[i] + durations[i] - 0.3;
    const span = Math.max(0.5, winEnd - winStart);
    let cursor = winStart;
    for (const chunk of chunks) {
      const share = (chunk.length / totalChars) * span;
      const cStart = cursor;
      const cEnd = Math.max(cStart + 0.35, Math.min(winEnd, cursor + share - 0.06));
      const lines = wrapLines(chunk, sb.caption.maxCharsPerLine, sb.caption.maxLines);
      captions.push({ shot: i, start: round1(cStart + 0.01), end: round1(cEnd), text: chunk, lines });
      cursor += share;
    }
  }

  let titleCard = null;
  if (sb.title) {
    const tStart = 0.15;
    const tEnd = Math.min(3.4, starts[0] + durations[0] - sb.xfade - 0.15);
    if (tEnd - tStart > 0.6) {
      titleCard = {
        start: tStart,
        end: round1(tEnd),
        lines: wrapLines(sb.title.toUpperCase(), sb.titleStyle.maxCharsPerLine, 2),
      };
    }
  }

  const shots = sb.shots.map((s, i) => ({
    ...s,
    index: i,
    prompt: state.prompts?.[i] || s.imagePrompt,
    seed: state.seeds?.[i] ?? s.seed,
    duration: durations[i],
    start: starts[i],
    audioDuration: Number(audioDurations[i] || 0),
    audioPath: assets.audio?.[i] || null,
    imagePath: assets.image?.[i] || null,
    clipPath: assets.clip?.[i] || null,
    captionLines: captions.filter((c) => c.shot === i).map((c) => c.lines),
    grade: state.grade?.[i] || null,
  }));

  return {
    title: sb.title,
    prompt: sb.prompt,
    width: sb.width,
    height: sb.height,
    fps: sb.fps,
    xfade: sb.xfade,
    total,
    voice: sb.voice,
    models: { image: sb.imageModel, tts: sb.ttsModel, vision: sb.visionModel, clip: sb.clipModel },
    captionStyle: { ...sb.caption, fontSize: captionFontSize, marginV: sb.caption.marginV },
    titleStyle: sb.titleStyle,
    shots,
    captions,
    titleCard,
    music: sb.music,
    state: {
      motion: state.motion !== false,
      fastMode: !!state.fastMode,
    },
  };
}

export function ensureOutDirs(outDir) {
  ensureDir(outDir);
  ensureDir(`${outDir}/assets`);
  ensureDir(`${outDir}/work`);
  ensureDir(`${outDir}/review`);
}
