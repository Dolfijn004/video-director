// Video Director — hosted Pollinations code agent.
//
// One self-contained file (the hosted runtime bundles only `agent.ts` and the
// Vercel AI SDK). The model calls `makeVideo`; this file then runs the whole
// CodeAct pipeline in code: plan -> generate images/voice via the pollinations
// MCP server -> compose with the ffmpeg MCP server -> look at frames with a
// vision model -> fix -> publish the MP4 link.
import { generateText, jsonSchema, stepCountIs, tool } from "ai";

type McpResult = { content?: Array<Record<string, any>>; isError?: boolean };
type McpFn = ((server: string, name: string, args?: Record<string, any>) => Promise<McpResult>) & {
  listTools?: (server: string) => Promise<any>;
  tools?: (server: string) => Promise<any>;
};
type AgentContext = {
  model: (id: string) => any;
  respond: (settings: any) => Promise<Response>;
  mcp: McpFn;
  request: Request;
  pollinations: (path: string, init?: RequestInit) => Promise<Response>;
};
type MakeVideoInput = { prompt: string; shotCount?: number; aspect?: string };
type Shot = {
  id: string;
  title: string;
  imagePrompt: string;
  narration: string;
  caption: string;
  imageUrl: string;
  audioUrl: string;
  audioDuration: number;
  duration: number;
  start: number;
  grade?: { brightness: number; contrast: number } | null;
};

const AGENT_MODEL = "openai/gpt-5.4-nano";
const PLANNER_MODEL = "openai/gpt-6-luna";
const VISION_MODEL = "openai/gpt-5.4-nano";
const IMAGE_MODEL = "black-forest-labs/flux.1-schnell";
const AUDIO_MODEL = "openai/tts-1";
const VOICE = "nova";
const XFADE = 0.5;
// Hosted FFmpeg has no fonts; pass a TTF with Content-Length as a source and use fontfile=inputN.
const FONT_URL = "https://raw.githubusercontent.com/matplotlib/matplotlib/v3.9.2/lib/matplotlib/mpl-data/fonts/ttf/DejaVuSans.ttf";
const MAX_ARG_CHARS = 1024;
const MAX_ARGS = 512;
const MAX_SOURCES = 128;
const MAX_OUTBOUND_CALLS = 64;

type FfmpegCallLog = {
  label: string;
  sources: string[];
  args: string[];
  command: string;
  outputUrl: string | null;
  ok: boolean;
  error?: string;
};
type RunCtx = {
  mcp: McpFn;
  logs: string[];
  ffmpeg: FfmpegCallLog[];
  metrics: { outbound: number };
};
const DIRECTOR_INSTRUCTIONS = `You are Video Director, a Pollinations code agent that turns a prompt into a finished multi-shot MP4 by writing and running code.

For every request to make a video, call the \`makeVideo\` tool exactly once with the user's prompt (plus shotCount or aspect only if the user asked). Do not try to build the video with other tools or by hand: \`makeVideo\` plans the shots, generates images and narration through Pollinations, composes the MP4 with FFmpeg in code, reviews the frames with a vision model, fixes issues, publishes the video and returns links.

Use only quest-credit models (images + narration). Never generate paid video clips or music unless the user explicitly asks for them; if they do ask, explain that those need paid balance and that this hosted agent stays on images + narration.

LANGUAGE RULE: Always write your final reply in the same language as the user's message. If the user wrote in English, reply in English. Never switch to another language (for example Spanish) unless the user wrote in it.

HONESTY RULE FOR THE VISUAL CHECK: report exactly what \`vision.rounds\` returned. If \`vision.fixed\` is false, or \`vision.lastReviewOk\` is false, or \`vision.skipped\` is true, do NOT say the issues were fixed or that the check passed. Say clearly that the last review still failed or was skipped, and list every issue in \`vision.openIssues\`.

After \`makeVideo\` returns, reply briefly in the user's language:
- What you made (title, shot count, duration, resolution).
- The final video as a Markdown link: [title](https://media.pollinations.ai/...).
- Any storyboard diagram or run-log link returned.
- What the visual check found and what you fixed, or that it passed. If the last review failed or was skipped, say so and list the open issues.
- One line that exact usage is charged to the caller's Pollinations balance.
The tool result includes the final video link, every FFmpeg command/args used, the full run log, and the model list. Exact dollar cost is not in the tool result; the API response carries token usage only, and the platform bills MCP/FFmpeg runtime to the caller's balance. If \`makeVideo\` returns ok:false, say what failed and include the last log lines.`;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shortErr(error: unknown): string {
  return String((error as any)?.message || error).slice(0, 700);
}

function parseJsonLoose(text: unknown): any {
  if (text && typeof text === "object") return text;
  let s = String(text ?? "").trim();
  if (!s) return null;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first === -1 || last <= first) return null;
  try {
    return JSON.parse(s.slice(first, last + 1));
  } catch {
    return null;
  }
}

function blocks(res: McpResult | any): Array<Record<string, any>> {
  return Array.isArray(res?.content) ? res.content : [];
}

function mcpTexts(res: McpResult | any): string {
  return blocks(res)
    .filter((b) => b?.type === "text")
    .map((b) => String(b.text ?? ""))
    .join("\n");
}

function mcpJson(res: McpResult | any): any {
  for (const b of blocks(res)) {
    if (b?.type !== "text") continue;
    const j = parseJsonLoose(b.text);
    if (j) return j;
  }
  return null;
}

function findUrl(obj: any): string | null {
  if (!obj) return null;
  if (typeof obj === "string") return /^https?:\/\//.test(obj) ? obj : null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const u = findUrl(item);
      if (u) return u;
    }
    return null;
  }
  if (typeof obj === "object") {
    for (const k of ["url", "uri", "mediaUrl", "image", "video"]) {
      if (typeof obj[k] === "string" && /^https?:\/\//.test(obj[k])) return obj[k];
    }
    for (const v of Object.values(obj)) {
      const u = findUrl(v);
      if (u) return u;
    }
  }
  return null;
}

function mcpUrl(res: McpResult | any): string | null {
  const link = blocks(res).find((b) => b?.type === "resource_link" && typeof b.uri === "string");
  if (link) return String(link.uri);
  return findUrl(mcpJson(res) || mcpTexts(res));
}

function lastUrlInText(text: string): string | null {
  const m = String(text || "").match(/https:\/\/[^\s"'<>)\]]+/g);
  return m ? m[m.length - 1] : null;
}

function findDuration(obj: any): number | null {
  if (!obj) return null;
  if (typeof obj === "number") return obj > 0 && obj < 100000 ? obj : null;
  if (typeof obj === "string") {
    const n = Number(obj);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (Array.isArray(obj)) {
    for (const x of obj) {
      const d = findDuration(x);
      if (d != null) return d;
    }
    return null;
  }
  if (typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      if (/duration/i.test(k)) {
        const d = findDuration(v);
        if (d != null) return d;
      }
    }
    for (const v of Object.values(obj)) {
      const d = findDuration(v);
      if (d != null) return d;
    }
  }
  return null;
}

async function callMcp(mcp: McpFn, server: string, name: string, args: Record<string, any>): Promise<McpResult> {
  const res = await mcp(server, name, args);
  if (res && res.isError) {
    throw new Error(`${server}.${name}: ${mcpTexts(res).slice(0, 900) || "MCP tool error"}`);
  }
  return res;
}

async function retry<T>(label: string, logs: string[], fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let a = 0; a < attempts; a++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      logs.push(`[retry] ${label} attempt ${a + 1} failed: ${shortErr(e)}`);
      if (a < attempts - 1) await sleep(1500 * (a + 1));
    }
  }
  throw last;
}

function cleanText(text: string): string {
  return String(text || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[\u2018\u2019]/g, "")
    .replace(/[':%\\{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Only used for short titles; captions go through layoutCaption and are never cut.
function sanitizeCaption(text: string, maxChars: number): string {
  const s = cleanText(text);
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars - 3);
  const ws = cut.lastIndexOf(" ");
  return `${(ws > maxChars * 0.6 ? cut.slice(0, ws) : cut).trim()}...`;
}

function clampShotText(s: string, maxChars: number): string {
  const c = String(s || "").replace(/\s+/g, " ").trim();
  if (c.length <= maxChars) return c;
  const cut = c.slice(0, maxChars);
  const ws = cut.lastIndexOf(" ");
  return `${(ws > maxChars * 0.6 ? cut.slice(0, ws) : cut).trim()}.`;
}

// Cuts only at whole sentence boundaries; never returns half a sentence.
function clampCaptionText(s: string, maxChars: number): string {
  const c = String(s || "").replace(/\s+/g, " ").trim();
  if (c.length <= maxChars) return c;
  const sentences = c.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || [];
  let out = "";
  for (const sent of sentences) {
    const next = `${out}${out ? " " : ""}${sent.trim()}`;
    if (next.length > maxChars) break;
    out = next;
  }
  return out || c;
}

function wrapCaption(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if ((cur + " " + w).length <= maxChars) {
      cur += " " + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Fits a complete caption: wraps up to 2 lines, shrinks the font within a safe
// range, and falls back to a complete shorter sentence if needed. Never cuts
// words or adds an ellipsis.
function layoutCaption(text: string, W: number, fsBase: number, scale: number): { lines: string[]; fontSize: number } | null {
  const clean = cleanText(text);
  if (!clean) return null;
  const targetFs = Math.max(14, Math.round(fsBase * (scale || 1)));
  const minFs = Math.max(14, Math.round(fsBase * 0.62));
  const maxWidth = W * 0.88;
  const maxLines = 2;
  for (let fs = targetFs; fs >= minFs; fs--) {
    const maxChars = Math.max(8, Math.floor(maxWidth / (fs * 0.56)));
    const lines = wrapCaption(clean, maxChars);
    if (lines.length <= maxLines) return { lines, fontSize: fs };
  }
  const sentences = clean.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || [];
  const targetMaxChars = Math.max(8, Math.floor(maxWidth / (targetFs * 0.56)));
  for (const sent of sentences) {
    const s = sent.trim();
    if (!s) continue;
    const lines = wrapCaption(s, targetMaxChars);
    if (lines.length <= maxLines) return { lines, fontSize: targetFs };
  }
  const minMaxChars = Math.max(8, Math.floor(maxWidth / (minFs * 0.56)));
  return { lines: wrapCaption(clean, minMaxChars), fontSize: minFs };
}

function fallbackStoryboard(prompt: string, count: number): { title: string; shots: Array<{ id: string; title: string; imagePrompt: string; narration: string; caption: string }> } {
  const clean = prompt.replace(/\s+/g, " ").trim();
  const title = clean.split(/[.!?]/)[0].split(/\s+/).slice(0, 7).join(" ") || "A Short Film";
  const beats = [
    ["Opening image", "A striking establishing shot that introduces the subject.", "Every story starts with a single image that sets the scene."],
    ["The turn", "The main subject changes, moves or faces a challenge.", "Then something shifts, and the scene begins to move."],
    ["The detail", "A close-up that reveals the key detail of the idea.", "Look closer, and the important detail comes into focus."],
    ["The resolution", "A wide, satisfying final image that resolves the moment.", "In the end, everything settles into a clear, lasting picture."],
  ].slice(0, count);
  return {
    title,
    shots: beats.map((b, i) => ({
      id: `s${i + 1}`,
      title: b[0],
      imagePrompt: `${b[1]} Theme: ${clean.slice(0, 260)}. Cinematic, richly detailed, 16:9 widescreen, no text or letters.`,
      narration: b[2],
      caption: b[2],
    })),
  };
}

async function planStoryboard(model: AgentContext["model"], prompt: string, shotCount: number, aspect: string, logs: string[], metrics: { outbound: number }) {
  const count = Math.max(3, Math.min(4, Math.round(Number(shotCount) || 4)));
  const instructions = `You are the shot planner for a multi-shot video made from still images plus narration. Plan exactly ${count} shots for the user's prompt.
Return ONLY valid JSON, no markdown fences, with this shape:
{"title":"short title","shots":[{"id":"s1","title":"2-4 word shot name","imagePrompt":"rich cinematic still prompt: subject, setting, lighting, lens, mood, consistent style, 16:9, no text or letters","narration":"10-18 word spoken line, present tense, engaging, no stage directions","caption":"complete short sentence (max 12 words), same language as the user prompt, no trailing ellipsis"}]}
Rules: exactly ${count} shots; one clear idea per shot; keep characters, palette and style consistent across shots; narration reads naturally as a continuous voice-over; aspect ratio ${aspect}; no brand names, no real people, no text baked into images.`;
  metrics.outbound++;
  const first = await generateText({ model: model(PLANNER_MODEL), instructions, prompt: `User prompt: ${prompt}` });
  let parsed = parseJsonLoose(first.text);
  if (!parsed || !Array.isArray(parsed.shots) || parsed.shots.length < 2) {
    logs.push("[plan] planner output was not valid JSON; retrying once");
    metrics.outbound++;
    const second = await generateText({
      model: model(PLANNER_MODEL),
      instructions,
      prompt: `User prompt: ${prompt}\nReturn only the JSON object.`,
    });
    parsed = parseJsonLoose(second.text);
  }
  if (!parsed || !Array.isArray(parsed.shots) || parsed.shots.length < 2) {
    logs.push("[plan] planner failed twice; using built-in fallback storyboard");
    return fallbackStoryboard(prompt, count);
  }
  const rawShots = parsed.shots.slice(0, count);
  const shots = rawShots.map((s: any, i: number) => {
    const narration = clampCaptionText(s.narration || s.caption || `Shot ${i + 1} of the story.`, 230);
    const imagePrompt = clampShotText(s.imagePrompt || `${prompt}. Wide cinematic still, 16:9.`, 900);
    return {
      id: `s${i + 1}`,
      title: clampShotText(s.title || `Shot ${i + 1}`, 48),
      imagePrompt,
      narration,
      caption: clampCaptionText(s.caption || narration, 220),
    };
  });
  return { title: clampShotText(parsed.title || "Video Director", 60), shots };
}

async function probeDuration(mcp: McpFn, url: string): Promise<number | null> {
  try {
    const res = await callMcp(mcp, "ffmpeg", "probeMedia", { source: url });
    const j = mcpJson(res);
    const d = findDuration(j);
    return d && d > 0.2 && d < 120 ? d : null;
  } catch {
    return null;
  }
}

function buildTimeline(shots: Shot[]) {
  let t = 0;
  for (let i = 0; i < shots.length; i++) {
    shots[i].start = round1(t);
    t += shots[i].duration;
    if (i < shots.length - 1) t -= XFADE;
  }
  return round1(t);
}

function drawTextChain(state: any, shot: Shot, i: number, W: number, H: number, fontFile?: string): string {
  if (!state.useCaptions) return "";
  const font = fontFile ? `fontfile=${fontFile}:` : "";
  const fsBase = W < H ? 24 : 26;
  const layout = layoutCaption(state.captions?.[i] ?? shot.caption ?? shot.narration, W, fsBase, state.captionScale || 1);
  let chain = "";
  if (layout && layout.lines.length) {
    const fs = layout.fontSize;
    const lineHeight = Math.round(fs * 1.24);
    const bottomMargin = Math.round(H * 0.07);
    const blockHeight = layout.lines.length * lineHeight;
    const yStart = Math.max(Math.round(H * 0.62), H - bottomMargin - blockHeight);
    for (let li = 0; li < layout.lines.length; li++) {
      const line = layout.lines[li];
      if (!line) continue;
      chain += `,drawtext=${font}text='${line}':fontcolor=white:fontsize=${fs}:box=1:boxcolor=black@0.55:boxborderw=${Math.round(fs * 0.35)}:x=(w-text_w)/2:y=${yStart + li * lineHeight}`;
    }
  }
  if (i === 0 && state.title) {
    const fs = Math.max(16, Math.round(fsBase * (state.captionScale || 1)));
    const tFs = Math.round(fs * 1.75);
    const tMax = W < H ? 20 : 34;
    const title = sanitizeCaption(state.title.toUpperCase(), tMax);
    if (title) {
      chain += `,drawtext=${font}text='${title}':fontcolor=white:fontsize=${tFs}:borderw=3:bordercolor=black@0.65:x=${Math.round(W * 0.05)}:y=${Math.round(H * 0.07)}`;
    }
  }
  return chain;
}

function shellQuoteArg(a: string): string {
  return /^[\w./:=+,-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`;
}

function ffmpegCommand(args: string[], ext: string): string {
  return `ffmpeg -hide_banner -loglevel error -nostdin -y ${args.map(shellQuoteArg).join(" ")} /work/output.${ext}`;
}

function validateFfmpegCall(label: string, sources: string[], args: string[]) {
  if (!Array.isArray(sources) || sources.length < 1) throw new Error(`${label}: runFfmpeg needs at least one source`);
  if (sources.length > MAX_SOURCES) throw new Error(`${label}: ${sources.length} sources exceeds the hosted limit of ${MAX_SOURCES}`);
  if (!Array.isArray(args) || args.length < 2) throw new Error(`${label}: runFfmpeg needs at least 2 args`);
  if (args.length > MAX_ARGS) throw new Error(`${label}: ${args.length} args exceeds the hosted limit of ${MAX_ARGS}`);
  for (const a of args) {
    if (typeof a !== "string" || a.length < 1 || a.length > MAX_ARG_CHARS) {
      throw new Error(`${label}: an FFmpeg argument is ${String(a).length} chars (hosted limit ${MAX_ARG_CHARS})`);
    }
  }
}

async function runFfmpegLogged(ctx: RunCtx, label: string, sources: string[], args: string[], outputExtension: string) {
  validateFfmpegCall(label, sources, args);
  const maxArg = args.reduce((m, a) => Math.max(m, a.length), 0);
  const entry: FfmpegCallLog = {
    label,
    sources: [...sources],
    args: [...args],
    command: ffmpegCommand(args, outputExtension),
    outputUrl: null,
    ok: false,
  };
  ctx.ffmpeg.push(entry);
  ctx.logs.push(`[ffmpeg] ${label}: sources=${sources.length} args=${args.length} maxArg=${maxArg} filter=${args.includes("-filter_complex") ? args[args.indexOf("-filter_complex") + 1].length : 0}`);
  try {
    const res = await callMcp(ctx.mcp, "ffmpeg", "runFfmpeg", { sources, args, outputExtension });
    const url = mcpUrl(res);
    if (!url) throw new Error("runFfmpeg returned no output URL");
    entry.outputUrl = url;
    entry.ok = true;
    return { url, entry };
  } catch (e) {
    entry.error = shortErr(e);
    throw e;
  }
}

// Renders one still image as a clip of the shot's duration. The hosted FFmpeg
// rejects `-loop`; the `loop` video filter repeats the single decoded frame
// without any input-level loop option, so extensionless `input0` works too.
function buildShotInput(shot: Shot, i: number, state: any, opts: { captions: boolean; fontFile: string | null }) {
  const W = state.width;
  const H = state.height;
  const fps = state.fps;
  const D = shot.duration;
  const args: string[] = ["-i", "input0", "-i", "input1"];
  let chain = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps}`;
  chain += `,loop=loop=-1:size=1:start=0,setpts=N/(${fps}*TB)`;
  chain += `,trim=duration=${D},setpts=PTS-STARTPTS`;
  if (shot.grade) chain += `,eq=brightness=${shot.grade.brightness}:contrast=${shot.grade.contrast}`;
  if (opts.captions) chain += drawTextChain(state, shot, i, W, H, opts.fontFile || undefined);
  chain += `,format=yuv420p[v]`;
  const delay = Math.round(0.25 * 1000);
  const audio = `[1:a]apad=whole_dur=${D},atrim=0:${D},asetpts=PTS-STARTPTS,aresample=48000,adelay=${delay}|${delay}[a]`;
  const filter = `${chain};${audio}`;
  args.push(
    "-filter_complex", filter,
    "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", state.fastMode ? "ultrafast" : "veryfast",
    "-crf", state.fastMode ? "28" : "18",
    "-pix_fmt", "yuv420p", "-r", String(fps),
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    "-movflags", "+faststart", "-t", String(D)
  );
  return { args, filter };
}

function buildMergeInput(clips: Array<{ url: string; duration: number }>, shots: Shot[], state: any, useXfade: boolean) {
  const n = clips.length;
  const fps = state.fps;
  let t = 0;
  for (let i = 0; i < n; i++) {
    shots[i].start = round1(t);
    t += shots[i].duration;
    if (useXfade && i < n - 1) t -= XFADE;
  }
  const total = round1(t);
  const args: string[] = [];
  for (let i = 0; i < n; i++) args.push("-i", `input${i}`);
  const filters: string[] = [];
  for (let i = 0; i < n; i++) filters.push(`[${i}:v]fps=${fps},settb=AVTB,format=yuv420p[v${i}]`);
  for (let i = 0; i < n; i++) filters.push(`[${i}:a]aresample=48000,aformat=sample_fmts=fltp[a${i}]`);
  if (useXfade) {
    let prev = "v0";
    for (let i = 1; i < n; i++) {
      filters.push(`[${prev}][v${i}]xfade=transition=fade:duration=${XFADE}:offset=${shots[i].start}[x${i}]`);
      prev = `x${i}`;
    }
    filters.push(`[${prev}]format=yuv420p[vout]`);
    let aprev = "a0";
    for (let i = 1; i < n; i++) {
      filters.push(`[${aprev}][a${i}]acrossfade=d=${XFADE}:c1=tri:c2=tri[y${i}]`);
      aprev = `y${i}`;
    }
    filters.push(`[${aprev}]atrim=0:${total}[aout]`);
  } else {
    const pads = clips.map((_, i) => `[v${i}][a${i}]`).join("");
    filters.push(`${pads}concat=n=${n}:v=1:a=1[vout][aout]`);
  }
  const filter = filters.join(";");
  args.push(
    "-filter_complex", filter,
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", state.fastMode ? "ultrafast" : "veryfast",
    "-crf", state.fastMode ? "28" : "22",
    "-pix_fmt", "yuv420p", "-r", String(fps),
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    "-movflags", "+faststart", "-t", String(total)
  );
  return { args, filter, total };
}

const DEADLINE_RE = /deadline|timeout|exceeded|timed out/i;

async function composeVideo(ctx: RunCtx, shots: Shot[], state: any) {
  const { logs } = ctx;
  state.useXfade = state.useXfade !== false;
  // Successful per-shot renders are reused across fallback attempts.
  const clipCache = new Map<string, string>();
  const cacheKey = (s: Shot, i: number, captions: boolean) =>
    `${i}|${s.imageUrl}|${s.audioUrl}|${JSON.stringify(s.grade || null)}|${captions}|${state.fps}|${state.fastMode ? 1 : 0}`;
  outer: for (let attempt = 0; attempt < 6; attempt++) {
    logs.push(`[compose] attempt ${attempt + 1}: ${state.width}x${state.height}@${state.fps}, captions=${state.useCaptions}, fastMode=${!!state.fastMode}, xfade=${state.useXfade}`);
    const clips: Array<{ url: string; duration: number }> = [];
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      const captions = !!state.useCaptions;
      const key = cacheKey(s, i, captions);
      const cached = clipCache.get(key);
      if (cached) {
        clips.push({ url: cached, duration: s.duration });
        logs.push(`[compose] shot ${i + 1}: reusing cached clip`);
        continue;
      }
      const sources = [s.imageUrl, s.audioUrl];
      if (captions) sources.push(FONT_URL);
      const built = buildShotInput(s, i, state, { captions, fontFile: captions ? "input2" : null });
      try {
        const res = await runFfmpegLogged(ctx, `shot ${i + 1} (${s.id})`, sources, built.args, "mp4");
        clipCache.set(key, res.url);
        clips.push({ url: res.url, duration: s.duration });
      } catch (e) {
        const msg = shortErr(e);
        logs.push(`[compose] shot ${i + 1} failed: ${msg}`);
        if (DEADLINE_RE.test(msg)) {
          if (state.fastMode) throw e;
          state.fastMode = true;
          state.fps = Math.min(18, state.fps);
          logs.push("[fix] FFmpeg deadline hit; retrying fast mode (ultrafast, <=18 fps)");
          continue outer;
        }
        if (state.useCaptions) {
          state.useCaptions = false;
          logs.push(`[fix] FFmpeg caption/font step failed; retrying without burned-in captions (${msg.slice(0, 160)})`);
          continue outer;
        }
        throw e;
      }
    }
    for (let m = 0; m < 3; m++) {
      try {
        const useXfade = state.useXfade !== false;
        let merge = buildMergeInput(clips, shots, state, useXfade);
        if (useXfade && merge.filter.length > MAX_ARG_CHARS) {
          logs.push(`[compose] merge filter is ${merge.filter.length} chars (> ${MAX_ARG_CHARS}); using concat instead of xfade`);
          state.useXfade = false;
          merge = buildMergeInput(clips, shots, state, false);
        }
        const res = await runFfmpegLogged(ctx, "merge clips", clips.map((c) => c.url), merge.args, "mp4");
        return { url: res.url, total: merge.total, clips, mergeArgs: merge.args, filter: merge.filter };
      } catch (e) {
        const msg = shortErr(e);
        logs.push(`[compose] merge failed: ${msg}`);
        if (DEADLINE_RE.test(msg)) {
          if (state.fastMode) throw e;
          state.fastMode = true;
          state.fps = Math.min(18, state.fps);
          logs.push("[fix] FFmpeg deadline hit during merge; retrying fast mode");
          continue outer;
        }
        if (state.useXfade !== false) {
          state.useXfade = false;
          logs.push("[fix] xfade merge failed; retrying merge with plain concat");
          continue;
        }
        throw e;
      }
    }
  }
  throw new Error("FFmpeg composition failed after fallbacks");
}

function visionPrompt(title: string, shots: Shot[], total: number, grid: string): string {
  const shotLines = shots
    .map((s, i) => `${i + 1}. ${s.title} | intended: ${s.imagePrompt.slice(0, 150)} | caption: ${(s.caption || s.narration).slice(0, 140)}`)
    .join("\n");
  return `You are the director's visual reviewer for a ${total}s video titled "${title}". The attached image is a contact sheet of 6 frames sampled evenly across the video, in reading order (${grid}, left to right, top to bottom).

Shot plan:
${shotLines}

Inspect the frames like a demanding editor:
1. No blank, black, or too-dark frames; no blown-out frames.
2. Each frame's main subject matches a shot's intent and looks coherent.
3. Captions and title (if burned in) are readable, not cut off, not overlapping.
4. No garbled baked-in text or broken visuals.

Reply with ONLY a JSON object:
{"ok":true|false,"summary":"one sentence","issues":[{"shot":<1-based number or null>,"type":"dark_frame|caption_cut_off|text_too_small|wrong_subject|blank_frame|other","severity":"high|medium|low","finding":"what is wrong","fix":"concrete short fix"}]}
If the frames look fine, return {"ok":true,"summary":"...","issues":[]}.`;
}

async function reviewFrames(ctx: RunCtx, model: AgentContext["model"], videoUrl: string, title: string, shots: Shot[], total: number) {
  const { logs } = ctx;
  let sheetUrl: string | null = null;
  let sheetError = "";
  for (let attempt = 1; attempt <= 2 && !sheetUrl; attempt++) {
    try {
      const interval = Math.max(1.2, total / 6);
      const res = await runFfmpegLogged(
        ctx,
        "review contact sheet",
        [videoUrl],
        ["-i", "input0", "-vf", `fps=1/${interval.toFixed(2)},scale=480:-2,tile=3x2`, "-frames:v", "1"],
        "png"
      );
      sheetUrl = res.url;
    } catch (e) {
      sheetError = shortErr(e);
      logs.push(`[review] contact sheet attempt ${attempt} failed: ${sheetError}`);
      if (attempt < 2) await sleep(1000);
    }
  }
  if (!sheetUrl) {
    const summary = `Visual review skipped: contact sheet extraction failed after 2 attempts (${sheetError}).`;
    logs.push(`[review] ${summary}`);
    return { ok: false, skipped: true, summary, issues: [] as any[], sheetUrl: null, round: 0 };
  }
  logs.push(`[review] contact sheet: ${sheetUrl}`);
  try {
    ctx.metrics.outbound++;
    const res = await generateText({
      model: model(VISION_MODEL),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: visionPrompt(title, shots, total, "3 columns x 2 rows") },
            { type: "image", image: new URL(sheetUrl) },
          ],
        },
      ],
      maxOutputTokens: 800,
    });
    const parsed = parseJsonLoose(res.text);
    if (!parsed || !Array.isArray(parsed.issues)) {
      const summary = "Visual review skipped: vision model reply was not parseable JSON.";
      logs.push(`[review] ${summary} ${String(res.text || "").slice(0, 200)}`);
      return { ok: false, skipped: true, summary, issues: [] as any[], sheetUrl, round: 0 };
    }
    const issues = parsed.issues.map((x: any) => ({
      shot: Number.isFinite(Number(x.shot)) ? Number(x.shot) : null,
      type: String(x.type || "other"),
      severity: ["high", "medium", "low"].includes(String(x.severity || "").toLowerCase()) ? String(x.severity).toLowerCase() : "medium",
      finding: String(x.finding || x.issue || ""),
      fix: String(x.fix || ""),
    }));
    const serious = issues.filter((x: any) => x.severity !== "low");
    return {
      ok: parsed.ok !== false && serious.length === 0,
      skipped: false,
      summary: String(parsed.summary || (serious.length ? `${serious.length} issue(s) found.` : "Frames look good.")),
      issues,
      sheetUrl,
    };
  } catch (e) {
    const summary = `Visual review skipped: vision model call failed (${shortErr(e)}).`;
    logs.push(`[review] ${summary}`);
    return { ok: false, skipped: true, summary, issues: [] as any[], sheetUrl, note: shortErr(e) };
  }
}

async function publishManifest(mcp: McpFn, markdown: string, logs: string[]): Promise<string | null> {
  try {
    const path = "/workspace/video-director/run.md";
    await callMcp(mcp, "computer", "bash", {
      command: `mkdir -p /workspace/video-director && cat > ${path}`,
      stdin: markdown,
    });
    const res = await callMcp(mcp, "computer", "bash", { command: `assets publish ${path}` });
    const url = lastUrlInText(mcpTexts(res));
    return url;
  } catch (e) {
    logs.push(`[publish] could not save manifest via computer MCP: ${shortErr(e)}`);
    return null;
  }
}

async function publishDiagram(mcp: McpFn, shots: Shot[], logs: string[]): Promise<string | null> {
  try {
    const clean = (s: string) => s.replace(/["?:\]\[{}()<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 32) || "Shot";
    const nodes = shots.map((s, i) => `S${i + 1}["${i + 1}. ${clean(s.title)}"]`).join("\n  ");
    const edges = shots.slice(1).map((_, i) => `S${i + 1} --> S${i + 2}`).join("\n  ");
    const res = await callMcp(mcp, "visuals", "renderDiagram", { source: `flowchart LR\n  ${nodes}\n  ${edges}` });
    return mcpUrl(res);
  } catch (e) {
    logs.push(`[publish] optional storyboard diagram failed: ${shortErr(e)}`);
    return null;
  }
}

function ffmpegResult(ffmpegCalls: FfmpegCallLog[], outboundCalls: number) {
  return {
    ffmpegCommands: ffmpegCalls.filter((c) => c.ok).map((c) => c.command),
    ffmpegCalls: ffmpegCalls.map((c) => ({
      label: c.label,
      sources: c.sources,
      args: c.args,
      command: c.command,
      outputUrl: c.outputUrl,
      ok: c.ok,
      ...(c.error ? { error: c.error } : {}),
    })),
    outboundCalls,
  };
}

const USAGE_NOTE = "The Responses API result carries model usage only: input_tokens, output_tokens, total_tokens, input_tokens_details (cached_tokens, cache_write_tokens) and output_tokens_details (reasoning_tokens), summed across agent steps. MCP and FFmpeg usage is billed separately per call and is not itemized in this tool result.";
const COST_NOTE = "Exact cost is not in the agent tool result. It is charged to the caller's Pollinations balance (images, TTS, planner/vision text, FFmpeg MCP active seconds).";

async function runDirector(baseMcp: McpFn, model: AgentContext["model"], input: MakeVideoInput) {
  const logs: string[] = [];
  const ffmpegCalls: FfmpegCallLog[] = [];
  const metrics = { outbound: 0 };
  const mcp = (async (server: string, name: string, args?: Record<string, any>) => {
    metrics.outbound++;
    if (metrics.outbound > MAX_OUTBOUND_CALLS) {
      throw new Error(`Outbound call budget (${MAX_OUTBOUND_CALLS}) exceeded at ${server}.${name}`);
    }
    return baseMcp(server, name, args);
  }) as McpFn;
  mcp.listTools = baseMcp.listTools;
  mcp.tools = baseMcp.tools;
  const ctx: RunCtx = { mcp, logs, ffmpeg: ffmpegCalls, metrics };
  const startedAt = new Date().toISOString();
  try {
    const prompt = String(input?.prompt || "").trim();
    if (!prompt) return { ok: false, error: "The prompt is empty.", log: logs, ...ffmpegResult(ffmpegCalls, metrics.outbound), costNote: COST_NOTE, usageNote: USAGE_NOTE };
    const aspectInput = String(input?.aspect || "16:9");
    const portrait = /9:16|vertical|short|reel|tiktok/i.test(aspectInput);
    const aspect = portrait ? "9:16" : "16:9";
    const shotCount = Math.max(3, Math.min(4, Math.round(Number(input?.shotCount) || 4)));

    logs.push(`[start] prompt=${prompt.slice(0, 180)}`);
    const plan = await retry("storyboard plan", logs, () => planStoryboard(model, prompt, shotCount, aspect, logs, metrics), 2);
    logs.push(`[plan] "${plan.title}" with ${plan.shots.length} shots, ${aspect}`);

    const size = portrait ? "720x1280" : "1280x720";
    const baseSeed = 1000 + (prompt.length % 89) * 11;

    const generated = await Promise.all(
      plan.shots.map(async (s: any, i: number) => {
        const imagePrompt = `${s.imagePrompt}. Cinematic ${aspect} composition, high quality, no text, no letters, no watermark.`;
        const imageRes = await retry(`shot ${i + 1} image`, logs, () =>
          callMcp(mcp, "pollinations", "generateImage", {
            prompt: imagePrompt,
            model: IMAGE_MODEL,
            size,
            seed: baseSeed + i * 53,
          })
        );
        const imageUrl = mcpUrl(imageRes);
        if (!imageUrl) throw new Error(`No image URL for shot ${i + 1}`);
        const audioRes = await retry(`shot ${i + 1} narration`, logs, () =>
          callMcp(mcp, "pollinations", "generateAudio", {
            text: s.narration,
            model: AUDIO_MODEL,
            voice: VOICE,
            response_format: "mp3",
          })
        );
        const audioUrl = mcpUrl(audioRes);
        if (!audioUrl) throw new Error(`No audio URL for shot ${i + 1}`);
        const probed = await probeDuration(mcp, audioUrl);
        const words = s.narration.split(/\s+/).length;
        const audioDuration = probed || Math.max(2.2, words * 0.42 + 0.8);
        const duration = round1(Math.max(4.5, Math.min(9.0, audioDuration + 1.0)));
        logs.push(`[generate] shot ${i + 1} image=${imageUrl.slice(0, 72)}... audio=${audioDuration.toFixed(2)}s -> ${duration}s`);
        const shot: Shot = {
          ...s,
          imageUrl,
          audioUrl,
          audioDuration,
          duration,
          start: 0,
          grade: null,
        };
        return shot;
      })
    );
    const shots: Shot[] = generated;
    const total = buildTimeline(shots);
    logs.push(`[plan] timeline total=${total}s (${shots.map((s) => s.duration).join(" + ")} - ${XFADE * (shots.length - 1)} xfade)`);

    const state: any = {
      title: plan.title,
      width: portrait ? 720 : 1280,
      height: portrait ? 1280 : 720,
      fps: portrait ? 20 : 24,
      useCaptions: true,
      fastMode: false,
      useXfade: true,
      captions: shots.map((s) => s.caption || s.narration),
      captionScale: 1,
    };

    const reviewLabel = (r: any) => r.skipped ? "SKIPPED" : r.ok ? "OK" : `${(r.issues || []).filter((x: any) => x.severity !== "low").length} issue(s)`;
    let composed = await composeVideo(ctx, shots, state);
    logs.push(`[compose] video: ${composed.url}`);
    let review: any = await reviewFrames(ctx, model, composed.url, plan.title, shots, composed.total);
    logs.push(`[review] round 1: ${reviewLabel(review)} - ${review.summary}`);
    for (const iss of review.issues) logs.push(`[review]   - shot ${iss.shot ?? "-"} ${iss.severity} ${iss.type}: ${iss.finding}`);

    const rounds = [{ round: 1, videoUrl: composed.url, review }];
    let fixed = false;

    const serious = (review.issues || []).filter((x: any) => x.severity !== "low");
    if (!review.ok && !review.skipped && serious.length > 0) {
      const fixes: string[] = [];
      const regen = new Set<number>();
      for (const iss of serious) {
        const idx = Number.isInteger(iss.shot) ? Math.max(0, Math.min(shots.length - 1, iss.shot - 1)) : null;
        const hay = `${iss.type} ${iss.fix} ${iss.finding}`.toLowerCase();
        if (/\bdark[ _-]?frame\b|too dark|underexposed|underlit|brighten|exposure/.test(hay)) {
          if (idx != null) {
            const prev = shots[idx].grade || { brightness: 0, contrast: 1 };
            shots[idx].grade = { brightness: Math.min(0.35, Number((prev.brightness + 0.12).toFixed(2))), contrast: 1.05 };
            fixes.push(`shot ${idx + 1}: brightened with eq brightness +${shots[idx].grade.brightness}`);
          }
        } else if (/blown|overexposed|too bright/.test(hay)) {
          if (idx != null) {
            shots[idx].grade = { brightness: -0.1, contrast: 0.98 };
            fixes.push(`shot ${idx + 1}: lowered exposure (eq brightness -0.10)`);
          }
        } else if (/small|legib|readab/.test(hay) && /text|caption|title/.test(hay)) {
          state.captionScale = Math.min(1.45, Number(((state.captionScale || 1) * 1.18).toFixed(2)));
          fixes.push(`increased caption and title font scale to ${state.captionScale}`);
        } else if (/caption|subtitle|text.*(cut|overflow|long|outside|off|overlap)/.test(hay)) {
          if (idx != null) fixes.push(`shot ${idx + 1}: refit caption with automatic wrap/shrink (text kept complete)`);
          else fixes.push("refit captions with automatic wrap/shrink (text kept complete)");
          state.captionScale = Math.max(0.75, Number(((state.captionScale || 1) * 0.9).toFixed(2)));
          fixes.push(`reduced caption font scale to ${state.captionScale}`);
        } else if (/wrong|subject|blank|missing|garbled|artifact|too_dark/.test(hay)) {
          if (idx != null) regen.add(idx);
        }
      }
      for (const idx of regen) {
        const shot = shots[idx];
        const res = await retry(`regenerate shot ${idx + 1}`, logs, () =>
          callMcp(mcp, "pollinations", "generateImage", {
            prompt: `${shot.imagePrompt}. ${serious.find((x: any) => x.shot === idx + 1)?.fix || "Clearer main subject, well lit"}. Cinematic ${aspect}, no text, no letters, no watermark.`,
            model: IMAGE_MODEL,
            size,
            seed: baseSeed + 500 + idx * 53,
          })
        );
        const url = mcpUrl(res);
        if (url) {
          shot.imageUrl = url;
          fixes.push(`shot ${idx + 1}: regenerated image with revised prompt and seed`);
        }
      }
      if (fixes.length > 0) {
        for (const f of fixes) logs.push(`[fix] ${f}`);
        composed = await composeVideo(ctx, shots, state);
        logs.push(`[compose] fixed video: ${composed.url}`);
        review = await reviewFrames(ctx, model, composed.url, plan.title, shots, composed.total);
        logs.push(`[review] round 2: ${reviewLabel(review)} - ${review.summary}`);
        for (const iss of review.issues) logs.push(`[review]   - shot ${iss.shot ?? "-"} ${iss.severity} ${iss.type}: ${iss.finding}`);
        rounds.push({ round: 2, videoUrl: composed.url, review });
        fixed = review.ok === true && !review.skipped;
      }
    }

    const lastReview = rounds[rounds.length - 1].review;
    const lastReviewOk = lastReview.ok === true && !lastReview.skipped;
    const reviewSkipped = !!lastReview.skipped;
    const openIssues = lastReviewOk ? [] : (lastReview.issues || []);
    if (!lastReviewOk) logs.push(`[review] final review not OK: ${reviewSkipped ? "skipped" : `${openIssues.length} open issue(s)`}`);

    const finalUrl = composed.url;
    const diagramUrl = await publishDiagram(mcp, shots, logs);
    const manifest = [
      `# Video Director run: ${plan.title}`,
      "",
      `- Prompt: ${prompt}`,
      `- Aspect: ${aspect} (${state.width}x${state.height} @ ${state.fps} fps)`,
      `- Duration: ${composed.total}s`,
      `- Final video: ${finalUrl}`,
      `- Models: planner=${PLANNER_MODEL}, image=${IMAGE_MODEL}, tts=${AUDIO_MODEL} (${VOICE}), vision=${VISION_MODEL}, ffmpeg MCP`,
      "",
      "## Shots",
      ...shots.map((s, i) => `${i + 1}. **${s.title}** (${s.start}s-${round1(s.start + s.duration)}s)\n   - image: ${s.imageUrl}\n   - narration: ${s.narration}\n   - audio: ${s.audioUrl}\n   - image prompt: ${s.imagePrompt}`),
      "",
      "## Visual check and fixes",
      ...rounds.map((r) => `- round ${r.round}: ${r.review.skipped ? "skipped" : r.review.ok ? "OK" : "issues found"} - ${r.review.summary}${r.review.issues?.length ? `\n  - ${r.review.issues.map((x: any) => `[shot ${x.shot ?? "-"} ${x.severity} ${x.type}] ${x.finding}`).join("\n  - ")}` : ""}`),
      "",
      "## Run log",
      "```",
      ...logs,
      "```",
      "",
      "## FFmpeg calls (generated code)",
      ...ffmpegCalls.flatMap((c, i) => [
        `### ${i + 1}. ${c.label}${c.ok ? "" : " (failed)"}`,
        "```bash",
        ...(c.error ? [`# error: ${c.error}`] : []),
        c.command,
        "```",
        ...(c.outputUrl ? [`Output: ${c.outputUrl}`, ""] : [""]),
      ]),
      "",
      `_Started ${startedAt}; exact cost is charged to the caller's Pollinations balance._`,
    ].join("\n");
    const manifestUrl = await publishManifest(mcp, manifest, logs);
    logs.push(`[budget] outbound calls used: ${metrics.outbound}/${MAX_OUTBOUND_CALLS}`);
    logs.push(`[done] final video: ${finalUrl}`);

    return {
      ok: true,
      title: plan.title,
      aspect,
      resolution: `${state.width}x${state.height}`,
      fps: state.fps,
      durationSeconds: composed.total,
      videoUrl: finalUrl,
      usedFallbacks: { noCaptions: !state.useCaptions, fastMode: !!state.fastMode },
      shots: shots.map((s) => ({
        id: s.id,
        title: s.title,
        start: s.start,
        duration: s.duration,
        narration: s.narration,
        caption: state.captions?.[shots.indexOf(s)] || s.caption,
        imagePrompt: s.imagePrompt,
        imageUrl: s.imageUrl,
        audioUrl: s.audioUrl,
      })),
      vision: {
        model: VISION_MODEL,
        rounds: rounds.map((r) => ({
          round: r.round,
          ok: r.review.ok === true && !r.review.skipped,
          skipped: !!r.review.skipped,
          summary: r.review.summary,
          issues: r.review.issues,
          contactSheet: r.review.sheetUrl || null,
        })),
        foundProblem: rounds.some((r) => (r.review.issues || []).length > 0),
        fixed,
        lastReviewOk,
        skipped: reviewSkipped,
        openIssues,
      },
      links: { video: finalUrl, manifest: manifestUrl, storyboardDiagram: diagramUrl },
      ...ffmpegResult(ffmpegCalls, metrics.outbound),
      costNote: COST_NOTE,
      usageNote: USAGE_NOTE,
      models: { agent: AGENT_MODEL, planner: PLANNER_MODEL, image: IMAGE_MODEL, tts: AUDIO_MODEL, voice: VOICE, vision: VISION_MODEL },
      startedAt,
      finishedAt: new Date().toISOString(),
      log: logs,
    };
  } catch (e) {
    logs.push(`[error] ${shortErr(e)}`);
    logs.push(`[budget] outbound calls used: ${metrics.outbound}/${MAX_OUTBOUND_CALLS}`);
    return {
      ok: false,
      error: shortErr(e),
      log: logs,
      ...ffmpegResult(ffmpegCalls, metrics.outbound),
      costNote: COST_NOTE,
      usageNote: USAGE_NOTE,
      hint: "Check Pollinations usage and try again; or use the local director skill (skills/video-director) with the polli CLI and FFmpeg.",
    };
  }
}

export default async function agent({ model, mcp, respond }: AgentContext) {
  const makeVideo = tool({
    description:
      "Turn a prompt into a finished multi-shot MP4 video. Plans shots, generates one image and one narration clip per shot with Pollinations, composes the video with FFmpeg in code (scale/crop, captions, title, crossfades), inspects frames with a vision model, fixes issues, publishes the MP4 and returns links plus the run log.",
    inputSchema: jsonSchema<MakeVideoInput>({
      type: "object",
      properties: {
        prompt: { type: "string", description: "The user's complete video request, verbatim where possible." },
        shotCount: { type: "integer", minimum: 3, maximum: 4, description: "Optional number of shots (default 4)." },
        aspect: { type: "string", description: "Optional aspect ratio, e.g. 16:9 (default) or 9:16." },
      },
      required: ["prompt"],
      additionalProperties: false,
    }),
    execute: async (input: MakeVideoInput) => runDirector(mcp, model, input),
  });

  return respond({
    model: model(AGENT_MODEL),
    instructions: DIRECTOR_INSTRUCTIONS,
    tools: { makeVideo },
    stopWhen: stepCountIs(6),
  });
}
