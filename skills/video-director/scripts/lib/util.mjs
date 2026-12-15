// Shared helpers for the Video Director engine (Node 22+ / Bun, no dependencies).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const IS_WIN = process.platform === "win32";

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
    ...opts,
  });
  if (res.error) throw new Error(`Cannot run ${cmd}: ${res.error.message}`);
  if (res.status !== 0 && !opts.allowFail) {
    const tail = `${res.stderr || ""}\n${res.stdout || ""}`.trim().slice(-3000);
    throw new Error(`${cmd} failed with exit code ${res.status}\n${tail}`);
  }
  return res;
}

// Runs a CLI such as `polli` (a .cmd shim on Windows). Arguments are quoted
// for cmd.exe; POSIX uses argv directly.
export function runCli(bin, args, opts = {}) {
  if (!IS_WIN) return run(bin, args, opts);
  // cmd.exe splits a quoted argument at embedded newlines, which drops every
  // flag after it (seen with multi-line vision prompts). Keep arguments on
  // one line; whitespace is not significant to the CLI arguments used here.
  const quoted = args.map((a) => {
    const s = String(a).replace(/\r?\n+/g, " ").replace(/"/g, "'").replace(/%/g, " percent ");
    return `"${s}"`;
  });
  const line = `"${bin}" ${quoted.join(" ")}`;
  const res = spawnSync(line, {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
    shell: true,
    ...opts,
  });
  if (res.error) throw new Error(`Cannot run ${bin}: ${res.error.message}`);
  if (res.status !== 0 && !opts.allowFail) {
    const tail = `${res.stderr || ""}\n${res.stdout || ""}`.trim().slice(-3000);
    throw new Error(`${bin} failed with exit code ${res.status}\n${tail}`);
  }
  return res;
}

function searchPath(name) {
  const finder = IS_WIN ? "where" : "which";
  const res = spawnSync(finder, [name], { encoding: "utf8", windowsHide: true });
  if (res.error || res.status !== 0) return null;
  const lines = (res.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return lines[0] || null;
}

export function findExecutable(name, explicit) {
  if (explicit) {
    if (!fs.existsSync(explicit)) throw new Error(`${name} not found at ${explicit}`);
    return explicit;
  }
  const env = process.env[`${name.toUpperCase()}_PATH`];
  if (env && fs.existsSync(env)) return env;
  const onPath = searchPath(name);
  if (onPath) return onPath;

  if (name === "ffmpeg") {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../../../..");
    const candidates = [
      path.join(root, "node_modules", "ffmpeg-static", IS_WIN ? "ffmpeg.exe" : "ffmpeg"),
      path.join(process.cwd(), "node_modules", "ffmpeg-static", IS_WIN ? "ffmpeg.exe" : "ffmpeg"),
      path.join(os.homedir(), ".cache", "video-director", IS_WIN ? "ffmpeg.exe" : "ffmpeg"),
    ];
    for (const c of candidates) if (fs.existsSync(c)) return c;
    throw new Error(
      "ffmpeg was not found. Install FFmpeg (apt: ffmpeg, winget: Gyan.FFmpeg) or set FFMPEG_PATH, or run `npm i -D ffmpeg-static` in the repo root."
    );
  }
  if (name === "ffprobe") return null;
  if (name === "polli") return null;
  return null;
}

export function findPolli() {
  const env = process.env.POLLI_BIN;
  if (env && fs.existsSync(env)) return env;
  return searchPath("polli");
}

export function lastUrl(text) {
  const m = String(text || "").match(/https:\/\/[^\s"'<>)\]]+/g);
  return m ? m[m.length - 1] : null;
}

export function parseJsonLoose(text) {
  if (text == null) return null;
  if (typeof text === "object") return text;
  let s = String(text).trim().replace(/^\uFEFF/, "");
  if (!s) return null;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s);
  } catch {
    // fall through to slice prose around a JSON array or object
  }
  for (const [open, close] of [["[", "]"], ["{", "}"]]) {
    const first = s.indexOf(open);
    const last = s.lastIndexOf(close);
    if (first === -1 || last <= first) continue;
    try {
      return JSON.parse(s.slice(first, last + 1));
    } catch {
      // try the next shape
    }
  }
  return null;
}

// Probe duration/dimensions with ffprobe when available, else by parsing
// `ffmpeg -i` output (ffmpeg-static ships no ffprobe).
export function probeMedia(ffmpeg, ffprobe, file) {
  if (ffprobe) {
    try {
      const r = run(ffprobe, [
        "-v", "error",
        "-show_entries", "format=duration:stream=codec_type,width,height,codec_name",
        "-of", "json", file,
      ]);
      const j = JSON.parse(r.stdout);
      const streams = j.streams || [];
      const v = streams.find((s) => s.codec_type === "video");
      const a = streams.find((s) => s.codec_type === "audio");
      return {
        duration: Number(j.format?.duration) || null,
        width: v?.width || null,
        height: v?.height || null,
        hasVideo: !!v,
        hasAudio: !!a,
        sizeBytes: fs.existsSync(file) ? fs.statSync(file).size : 0,
      };
    } catch {
      // fall through to ffmpeg -i parsing
    }
  }
  const r = run(ffmpeg, ["-hide_banner", "-i", file], { allowFail: true });
  const txt = `${r.stderr || ""}\n${r.stdout || ""}`;
  const dm = txt.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = dm ? Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]) : null;
  const videoLine = (txt.match(/Stream #\d+:\d+[^\n]*Video:[^\n]*/) || [null])[0];
  const audioLine = (txt.match(/Stream #\d+:\d+[^\n]*Audio:[^\n]*/) || [null])[0];
  const dim = videoLine ? videoLine.match(/(\d{2,5})x(\d{2,5})/) : null;
  return {
    duration,
    width: dim ? Number(dim[1]) : null,
    height: dim ? Number(dim[2]) : null,
    hasVideo: !!videoLine,
    hasAudio: !!audioLine,
    sizeBytes: fs.existsSync(file) ? fs.statSync(file).size : 0,
  };
}

export function meanLuma(ffmpeg, imageFile) {
  const r = run(
    ffmpeg,
    ["-hide_banner", "-loglevel", "info", "-i", imageFile, "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-frames:v", "1", "-f", "null", "-"],
    { allowFail: true }
  );
  const txt = `${r.stdout || ""}\n${r.stderr || ""}`;
  const m = [...txt.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)];
  return m.length ? Number(m[m.length - 1][1]) : null;
}

function greedyWrap(words, maxChars) {
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if (`${cur} ${w}`.length <= maxChars) cur += ` ${w}`;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Split words into exactly k lines, minimising the longest line (DP).
function balancedWrap(words, maxChars, k) {
  const n = words.length;
  const lineOf = (i, j) => words.slice(i, j).join(" ");
  const memo = new Map();
  function solve(i, left) {
    if (left === 1) {
      const s = lineOf(i, n);
      return s.length <= maxChars ? { max: s.length, line: s, rest: null } : null;
    }
    if (n - i < left) return null;
    const key = `${i}-${left}`;
    if (memo.has(key)) return memo.get(key);
    let best = null;
    for (let j = i + 1; j <= n - (left - 1); j++) {
      const s = lineOf(i, j);
      if (s.length > maxChars) break;
      const rest = solve(j, left - 1);
      if (!rest) continue;
      const max = Math.max(s.length, rest.max);
      if (!best || max < best.max) best = { max, line: s, rest };
    }
    memo.set(key, best);
    return best;
  }
  const res = solve(0, k);
  if (!res) return null;
  const out = [];
  let cur = res;
  while (cur) {
    out.push(cur.line);
    cur = cur.rest;
  }
  return out;
}

export function wrapLines(text, maxChars, maxLines) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const greedy = greedyWrap(words, maxChars);
  if (greedy.length <= 1) return greedy;
  if (greedy.length > maxLines) {
    const kept = greedy.slice(0, maxLines);
    const last = kept[kept.length - 1];
    kept[kept.length - 1] =
      last.length >= maxChars ? `${last.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...` : `${last}...`;
    return kept;
  }
  const balanced = balancedWrap(words, maxChars, greedy.length);
  return balanced || greedy;
}

// Split a long sentence into balanced chunks at word boundaries, so a caption
// never flashes a one-word tail such as "water." for a fraction of a second.
function splitBalanced(sentence, maxLen) {
  if (sentence.length <= maxLen) return [sentence];
  // Prefer a natural clause boundary (conjunction) near the middle.
  const marks = [" until ", " while ", " because ", " and ", " so ", " but ", " that ", " when "];
  let bestCut = null;
  const half = sentence.length / 2;
  for (const mark of marks) {
    let from = 0;
    while (true) {
      const idx = sentence.indexOf(mark, from);
      if (idx === -1) break;
      from = idx + 1;
      const left = sentence.slice(0, idx).trim();
      const right = `${mark.trim()} ${sentence.slice(idx + mark.length)}`.trim();
      if (left.length < 8 || right.length < 8 || left.length > maxLen || right.length > maxLen) continue;
      const score = Math.abs(left.length - half);
      if (!bestCut || score < bestCut.score) bestCut = { score, left, right };
    }
  }
  if (bestCut) return [...splitBalanced(bestCut.left, maxLen), ...splitBalanced(bestCut.right, maxLen)];
  const words = sentence.split(/\s+/).filter(Boolean);
  const k = Math.max(2, Math.ceil(sentence.length / maxLen));
  const target = sentence.length / k;
  const chunks = [];
  let cur = [];
  let curLen = 0;
  for (const w of words) {
    const add = cur.length ? 1 + w.length : w.length;
    const softLimit = Math.min(maxLen, Math.ceil(target + 6));
    if (cur.length && curLen + add > softLimit && chunks.length < k - 1) {
      chunks.push(cur.join(" "));
      cur = [w];
      curLen = w.length;
    } else {
      cur.push(w);
      curLen += add;
    }
  }
  if (cur.length) chunks.push(cur.join(" "));
  const out = [];
  for (const c of chunks) {
    if (c.length <= maxLen) {
      out.push(c);
      continue;
    }
    let line = "";
    for (const w of c.split(" ")) {
      if (!line) line = w;
      else if (`${line} ${w}`.length <= maxLen) line += ` ${w}`;
      else {
        out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export function splitCaptionChunks(text, maxCharsPerLine, maxLines) {
  const maxLen = Math.max(12, maxCharsPerLine * maxLines);
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks = [];
  for (const sentence of sentences) {
    if (sentence.length <= maxLen) {
      chunks.push(sentence);
      continue;
    }
    // Prefer a clause boundary if both halves fit, else balance by words.
    const parts = sentence.split(/(?<=[,;:])\s+/).filter(Boolean);
    if (parts.length > 1 && parts.every((p) => p.length <= maxLen)) {
      let cur = "";
      for (const part of parts) {
        if (!cur) cur = part;
        else if (`${cur} ${part}`.length <= maxLen) cur += ` ${part}`;
        else {
          chunks.push(cur);
          cur = part;
        }
      }
      if (cur) chunks.push(cur);
    } else {
      chunks.push(...splitBalanced(sentence, maxLen));
    }
  }
  return chunks.length ? chunks : [clean];
}

export function shortenCaption(text, maxWords = 8) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length <= maxWords) {
    const s = words.join(" ");
    return s.length > 42 ? `${s.slice(0, 39).trimEnd()}...` : s;
  }
  return `${words.slice(0, maxWords).join(" ")}...`;
}

export function assTime(sec) {
  const cs = Math.max(0, Math.round(Number(sec) * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

export function escapeAss(text) {
  return String(text || "").replace(/[{}]/g, (ch) => (ch === "{" ? "(" : ")"));
}

export function shellQuote(args) {
  return args
    .map((a) => {
      const s = String(a);
      return /^[A-Za-z0-9_./:=+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'"'"'`)}'`;
    })
    .join(" ");
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

