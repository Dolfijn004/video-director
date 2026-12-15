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

const DIRECTOR_INSTRUCTIONS = `You are Video Director, a Pollinations code agent that turns a prompt into a finished multi-shot MP4 by writing and running code.

For every request to make a video, call the \`makeVideo\` tool exactly once with the user's prompt (plus shotCount or aspect only if the user asked). Do not try to build the video with other tools or by hand: \`makeVideo\` plans the shots, generates images and narration through Pollinations, composes the MP4 with FFmpeg in code, reviews the frames with a vision model, fixes issues, publishes the video and returns links.

Use only quest-credit models (images + narration). Never generate paid video clips or music unless the user explicitly asks for them; if they do ask, explain that those need paid balance and that this hosted agent stays on images + narration.

After \`makeVideo\` returns, reply briefly in the user's language:
- What you made (title, shot count, duration, resolution).
- The final video as a Markdown link: [title](https://media.pollinations.ai/...).
- Any storyboard diagram or run-log link returned.
- What the visual check found and what you fixed (or that it passed).
- One line that exact usage is charged to the caller's Pollinations balance.
If \`makeVideo\` returns ok:false, say what failed and include the last log lines.`;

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

function sanitizeCaption(text: string, maxChars: number): string {
  let s = String(text || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[\u2018\u2019]/g, "")
    .replace(/[':%\\{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > maxChars) {
    const cut = s.slice(0, maxChars - 3);
    const ws = cut.lastIndexOf(" ");
    s = `${(ws > maxChars * 0.6 ? cut.slice(0, ws) : cut).trim()}...`;
  }
  return s;
}

function clampShotText(s: string, maxChars: number): string {
  const c = String(s || "").replace(/\s+/g, " ").trim();
  if (c.length <= maxChars) return c;
  const cut = c.slice(0, maxChars);
  const ws = cut.lastIndexOf(" ");
  return `${(ws > maxChars * 0.6 ? cut.slice(0, ws) : cut).trim()}.`;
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

async function planStoryboard(model: AgentContext["model"], prompt: string, shotCount: number, aspect: string, logs: string[]) {
  const count = Math.max(3, Math.min(4, Math.round(Number(shotCount) || 4)));
  const instructions = `You are the shot planner for a multi-shot video made from still images plus narration. Plan exactly ${count} shots for the user's prompt.
Return ONLY valid JSON, no markdown fences, with this shape:
{"title":"short title","shots":[{"id":"s1","title":"2-4 word shot name","imagePrompt":"rich cinematic still prompt: subject, setting, lighting, lens, mood, consistent style, 16:9, no text or letters","narration":"10-18 word spoken line, present tense, engaging, no stage directions","caption":"same as narration or a slightly shorter version"}]}
Rules: exactly ${count} shots; one clear idea per shot; keep characters, palette and style consistent across shots; narration reads naturally as a continuous voice-over; aspect ratio ${aspect}; no brand names, no real people, no text baked into images.`;
  const first = await generateText({ model: model(PLANNER_MODEL), instructions, prompt: `User prompt: ${prompt}` });
  let parsed = parseJsonLoose(first.text);
  if (!parsed || !Array.isArray(parsed.shots) || parsed.shots.length < 2) {
    logs.push("[plan] planner output was not valid JSON; retrying once");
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
    const narration = clampShotText(s.narration || s.caption || `Shot ${i + 1} of the story.`, 230);
    const imagePrompt = clampShotText(s.imagePrompt || `${prompt}. Wide cinematic still, 16:9.`, 900);
    return {
      id: `s${i + 1}`,
      title: clampShotText(s.title || `Shot ${i + 1}`, 48),
      imagePrompt,
      narration,
      caption: clampShotText(s.caption || narration, 220),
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

function drawTextChain(state: any, shot: Shot, i: number, W: number, H: number): string {
  if (!state.useCaptions) return "";
  const fsBase = W < H ? 24 : 26;
  const fs = Math.max(16, Math.round(fsBase * (state.captionScale || 1)));
  const maxChars = W < H ? 36 : 76;
  const cap = sanitizeCaption(state.captions?.[i] ?? shot.caption ?? shot.narration, maxChars);
  let chain = "";
  if (cap) {
    chain += `,drawtext=text='${cap}':fontcolor=white:fontsize=${fs}:box=1:boxcolor=black@0.55:boxborderw=${Math.round(fs * 0.35)}:x=(w-text_w)/2:y=h-${Math.round(H * 0.12)}`;
  }
  if (i === 0 && state.title) {
    const tFs = Math.round(fs * 1.75);
    const tMax = W < H ? 20 : 34;
    const title = sanitizeCaption(state.title.toUpperCase(), tMax);
    if (title) {
      chain += `,drawtext=text='${title}':fontcolor=white:fontsize=${tFs}:borderw=3:bordercolor=black@0.65:x=${Math.round(W * 0.05)}:y=${Math.round(H * 0.07)}`;
    }
  }
  return chain;
}

function buildComposeInput(shots: Shot[], state: any) {
  const W = state.width;
  const H = state.height;
  const fps = state.fps;
  const n = shots.length;
  const total = round1(shots.reduce((sum, s) => sum + s.duration, 0) - XFADE * (n - 1));
  const args: string[] = [];
  for (let i = 0; i < n; i++) args.push("-loop", "1", "-t", String(shots[i].duration), "-i", `input${i}`);
  for (let i = 0; i < n; i++) args.push("-i", `input${n + i}`);
  const filters: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = shots[i];
    let chain = `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps},setsar=1,settb=AVTB`;
    if (s.grade) chain += `,eq=brightness=${s.grade.brightness}:contrast=${s.grade.contrast}`;
    chain += drawTextChain(state, s, i, W, H);
    chain += `[v${i}]`;
    filters.push(chain);
  }
  let prev = "v0";
  for (let i = 1; i < n; i++) {
    filters.push(`[${prev}][v${i}]xfade=transition=fade:duration=${XFADE}:offset=${shots[i].start}[x${i}]`);
    prev = `x${i}`;
  }
  filters.push(`[${prev}]format=yuv420p[vout]`);
  const audioLabels: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = shots[i];
    const delay = Math.round((s.start + 0.25) * 1000);
    filters.push(`[${n + i}:a]atrim=0:${s.duration},apad=whole_dur=${s.duration},asetpts=PTS-STARTPTS,aresample=48000,adelay=${delay}|${delay}[a${i}]`);
    audioLabels.push(`[a${i}]`);
  }
  filters.push(`${audioLabels.join("")}amix=inputs=${n}:duration=longest:normalize=0,atrim=0:${total},apad=whole_dur=${total}[aout]`);
  args.push(
    "-filter_complex", filters.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", state.fastMode ? "ultrafast" : "veryfast",
    "-crf", state.fastMode ? "28" : "24",
    "-pix_fmt", "yuv420p", "-r", String(fps),
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    "-movflags", "+faststart", "-t", String(total)
  );
  return { args, filter: filters.join(";"), total };
}

async function composeVideo(mcp: McpFn, shots: Shot[], state: any, logs: string[]) {
  const sources = [...shots.map((s) => s.imageUrl), ...shots.map((s) => s.audioUrl)];
  for (let attempt = 0; attempt < 3; attempt++) {
    const built = buildComposeInput(shots, state);
    try {
      logs.push(`[compose] attempt ${attempt + 1}: ${state.width}x${state.height}@${state.fps}, captions=${state.useCaptions}, fastMode=${!!state.fastMode}, total=${built.total}s`);
      const res = await callMcp(mcp, "ffmpeg", "runFfmpeg", {
        sources,
        args: built.args,
        outputExtension: "mp4",
      });
      const url = mcpUrl(res);
      if (!url) throw new Error("runFfmpeg returned no output URL");
      return { url, ...built };
    } catch (e) {
      const msg = shortErr(e);
      logs.push(`[compose] attempt ${attempt + 1} failed: ${msg}`);
      if (state.useCaptions && /drawtext|font|filter/i.test(msg)) {
        state.useCaptions = false;
        logs.push("[fix] FFmpeg rejected burned-in captions; retrying without drawtext");
        continue;
      }
      if (!state.fastMode && /deadline|timeout|exceeded|timed out/i.test(msg)) {
        state.fastMode = true;
        state.fps = 18;
        logs.push("[fix] FFmpeg deadline hit; retrying fast mode (ultrafast, 18 fps)");
        continue;
      }
      throw e;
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

async function reviewFrames(mcp: McpFn, model: AgentContext["model"], videoUrl: string, title: string, shots: Shot[], total: number, logs: string[]) {
  let sheetUrl: string | null = null;
  try {
    const interval = Math.max(1.2, total / 6);
    const res = await callMcp(mcp, "ffmpeg", "runFfmpeg", {
      sources: [videoUrl],
      args: ["-i", "input0", "-vf", `fps=1/${interval.toFixed(2)},scale=480:-2,tile=3x2`, "-frames:v", "1"],
      outputExtension: "png",
    });
    sheetUrl = mcpUrl(res);
  } catch (e) {
    logs.push(`[review] could not extract contact sheet: ${shortErr(e)}`);
  }
  if (!sheetUrl) {
    return { ok: true, summary: "Visual check skipped: contact sheet could not be extracted.", issues: [] as any[], round: 0 };
  }
  logs.push(`[review] contact sheet: ${sheetUrl}`);
  try {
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
      logs.push(`[review] vision model returned no JSON: ${String(res.text || "").slice(0, 200)}`);
      return { ok: true, summary: "Vision model reply was not parseable JSON; accepted with a note.", issues: [] as any[], sheetUrl, round: 0 };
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
      summary: String(parsed.summary || (serious.length ? `${serious.length} issue(s) found.` : "Frames look good.")),
      issues,
      sheetUrl,
    };
  } catch (e) {
    logs.push(`[review] vision model call failed: ${shortErr(e)}`);
    return { ok: true, summary: "Vision model call failed; accepted with a note.", issues: [] as any[], sheetUrl, note: shortErr(e) };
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

async function runDirector(mcp: McpFn, model: AgentContext["model"], input: MakeVideoInput) {
  const logs: string[] = [];
  const startedAt = new Date().toISOString();
  try {
    const prompt = String(input?.prompt || "").trim();
    if (!prompt) return { ok: false, error: "The prompt is empty.", log: logs };
    const aspectInput = String(input?.aspect || "16:9");
    const portrait = /9:16|vertical|short|reel|tiktok/i.test(aspectInput);
    const aspect = portrait ? "9:16" : "16:9";
    const shotCount = Math.max(3, Math.min(4, Math.round(Number(input?.shotCount) || 4)));

    logs.push(`[start] prompt=${prompt.slice(0, 180)}`);
    const plan = await retry("storyboard plan", logs, () => planStoryboard(model, prompt, shotCount, aspect, logs), 2);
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
      captions: shots.map((s) => s.caption || s.narration),
      captionScale: 1,
    };

    let composed = await composeVideo(mcp, shots, state, logs);
    logs.push(`[compose] video: ${composed.url}`);
    let review: any = await reviewFrames(mcp, model, composed.url, plan.title, shots, composed.total, logs);
    logs.push(`[review] round 1: ${review.ok ? "OK" : `${review.issues.filter((x: any) => x.severity !== "low").length} issue(s)`} - ${review.summary}`);
    for (const iss of review.issues) logs.push(`[review]   - shot ${iss.shot ?? "-"} ${iss.severity} ${iss.type}: ${iss.finding}`);

    const rounds = [{ round: 1, videoUrl: composed.url, review }];
    let fixed = false;

    const serious = (review.issues || []).filter((x: any) => x.severity !== "low");
    if (!review.ok && serious.length > 0) {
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
          if (idx != null) {
            const words = String(state.captions[idx] || shots[idx].caption || "").split(/\s+/);
            state.captions[idx] = words.length > 7 ? `${words.slice(0, 7).join(" ")}...` : words.slice(0, 5).join(" ");
            fixes.push(`shot ${idx + 1}: shortened caption`);
          }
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
        fixed = true;
        for (const f of fixes) logs.push(`[fix] ${f}`);
        composed = await composeVideo(mcp, shots, state, logs);
        logs.push(`[compose] fixed video: ${composed.url}`);
        review = await reviewFrames(mcp, model, composed.url, plan.title, shots, composed.total, logs);
        logs.push(`[review] round 2: ${review.ok ? "OK" : `${review.issues.filter((x: any) => x.severity !== "low").length} issue(s)`} - ${review.summary}`);
        for (const iss of review.issues) logs.push(`[review]   - shot ${iss.shot ?? "-"} ${iss.severity} ${iss.type}: ${iss.finding}`);
        rounds.push({ round: 2, videoUrl: composed.url, review });
      }
    }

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
      ...rounds.map((r) => `- round ${r.round}: ${r.review.ok ? "OK" : "issues found"} - ${r.review.summary}${r.review.issues?.length ? `\n  - ${r.review.issues.map((x: any) => `[shot ${x.shot ?? "-"} ${x.severity} ${x.type}] ${x.finding}`).join("\n  - ")}` : ""}`),
      "",
      "## Run log",
      "```",
      ...logs,
      "```",
      "",
      "## FFmpeg composition (generated code)",
      "```bash",
      `ffmpeg ${composed.args.map((a: string) => (/[^\w./:=+-]/.test(a) ? `'${a.replace(/'/g, "'\\''")}'` : a)).join(" ")}`,
      "```",
      "",
      `_Started ${startedAt}; exact cost is charged to the caller's Pollinations balance._`,
    ].join("\n");
    const manifestUrl = await publishManifest(mcp, manifest, logs);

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
        rounds: rounds.map((r) => ({ round: r.round, ok: r.review.ok, summary: r.review.summary, issues: r.review.issues, contactSheet: r.review.sheetUrl || null })),
        foundProblem: rounds.some((r) => (r.review.issues || []).length > 0),
        fixed,
      },
      links: { video: finalUrl, manifest: manifestUrl, storyboardDiagram: diagramUrl },
      costNote: "Exact cost is in the caller's Pollinations usage (images, TTS, planner/vision text, FFmpeg MCP runtime).",
      models: { agent: AGENT_MODEL, planner: PLANNER_MODEL, image: IMAGE_MODEL, tts: AUDIO_MODEL, voice: VOICE, vision: VISION_MODEL },
      startedAt,
      finishedAt: new Date().toISOString(),
      log: logs,
    };
  } catch (e) {
    logs.push(`[error] ${shortErr(e)}`);
    return { ok: false, error: shortErr(e), log: logs, hint: "Check Pollinations usage and try again; or use the local director skill (skills/video-director) with the polli CLI and FFmpeg." };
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
