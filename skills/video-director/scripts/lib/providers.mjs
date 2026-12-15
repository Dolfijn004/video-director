// Generation providers: Pollinations (`polli` CLI) and a local mock for
// credit-free self-tests.
import fs from "node:fs";
import path from "node:path";
import {
  IS_WIN,
  run,
  runCli,
  findPolli,
  lastUrl,
  parseJsonLoose,
  sleep,
  ensureDir,
} from "./util.mjs";

function mustExist(file, what) {
  if (!fs.existsSync(file) || fs.statSync(file).size < 256) {
    throw new Error(`${what} was not written to ${file}`);
  }
  return file;
}

export class PolliProvider {
  constructor({ ffmpeg, log, outDir, imageModel, ttsModel }) {
    this.kind = "polli";
    this.ffmpeg = ffmpeg;
    this.log = log;
    this.outDir = outDir;
    this.imageModel = imageModel || "black-forest-labs/flux.1-schnell";
    this.ttsModel = ttsModel || "openai/tts-1";
    this.startBudget = null;
    this.startBalance = null;
    this.bin = findPolli();
    if (!this.bin) {
      throw new Error(
        "The `polli` CLI was not found. Install it with `npm i -g @pollinations/cli@latest`, then run `polli auth login --no-browser` (or `polli auth login --with-token`)."
      );
    }
  }

  async ready() {
    const r = runCli(this.bin, ["--json", "auth", "status"], { allowFail: true });
    const status = parseJsonLoose(r.stdout) || {};
    if (r.status !== 0 || status.authenticated === false) {
      throw new Error(
        "polli is not authenticated. Run `polli auth login --no-browser` and approve the link, or pipe an existing key into `polli auth login --with-token`. Then retry with --provider polli (use --provider mock for a credit-free self-test)."
      );
    }
    if (typeof status.key_budget === "number") this.startBudget = status.key_budget;
    if (typeof status.pollen === "number") this.startBalance = status.pollen;
    this.log(`[generate] polli authenticated (${status.key_budget != null ? `key budget $${status.key_budget}` : typeof status.pollen === "number" ? `account balance $${status.pollen}` : "account key"})`);
  }

  async _cli(args, what, opts = {}) {
    const r = runCli(this.bin, args, { ...opts, allowFail: true });
    if (r.status !== 0 && !opts.okStatus) {
      const tail = `${r.stderr || ""}\n${r.stdout || ""}`.trim().slice(-1200);
      throw new Error(`${what} failed (polli exit ${r.status}): ${tail}`);
    }
    return r;
  }

  async image(shot, i, { prompt, seed, width, height, outFile }) {
    const model = shot.model || this.imageModel;
    const base = ["gen", "image", prompt, "--model", model, "--output", outFile];
    if (seed != null) base.push("--seed", String(seed));
    if (width && height) base.push("--width", String(width), "--height", String(height));
    let r = await this._cli(base, `image for shot ${i + 1}`, { okStatus: true });
    if (r.status !== 0 && /unknown option|unknown flag|unexpected argument/i.test(`${r.stderr || ""}${r.stdout || ""}`)) {
      const slim = ["gen", "image", prompt, "--model", model, "--seed", String(seed ?? shot.seed), "--output", outFile];
      r = await this._cli(slim, `image for shot ${i + 1}`, { okStatus: true });
    }
    if (r.status !== 0) {
      throw new Error(`Image generation failed for shot ${i + 1}: ${`${r.stderr || ""}\n${r.stdout || ""}`.trim().slice(-1200)}`);
    }
    return mustExist(outFile, `Image for shot ${i + 1}`);
  }

  async speech(shot, i, { text, voice, model, outFile }) {
    const args = [
      "gen", "audio", text,
      "--model", model || this.ttsModel || "openai/tts-1",
      "--voice", voice || "nova",
      "--format", "mp3",
      "--output", outFile,
    ];
    const r = await this._cli(args, `speech for shot ${i + 1}`, { okStatus: true });
    if (r.status !== 0) {
      throw new Error(`Speech generation failed for shot ${i + 1}: ${`${r.stderr || ""}\n${r.stdout || ""}`.trim().slice(-1200)}`);
    }
    return mustExist(outFile, `Speech for shot ${i + 1}`);
  }

  async clip(shot, i, { prompt, model, duration, outFile }) {
    const args = [
      "gen", "video", prompt,
      "--model", model || shot.clipModel || "alibaba/wan-2.2-fast",
      "--duration", String(duration || 5),
      "--output", outFile,
    ];
    this.log(`[generate] shot ${i + 1} paid video clip via ${model || shot.clipModel || "alibaba/wan-2.2-fast"} (paid credit)`);
    const r = await this._cli(args, `video clip for shot ${i + 1}`, { okStatus: true });
    if (r.status !== 0) {
      throw new Error(`Video clip generation failed for shot ${i + 1}: ${`${r.stderr || ""}\n${r.stdout || ""}`.trim().slice(-1200)}`);
    }
    return mustExist(outFile, `Video clip for shot ${i + 1}`);
  }

  async upload(file) {
    const r = await this._cli(["upload", file], `upload ${path.basename(file)}`);
    const url = lastUrl(r.stdout);
    if (!url) throw new Error(`polli upload returned no URL: ${(r.stdout || "").slice(-400)}`);
    return url.trim();
  }

  async review(imagePath, prompt, model) {
    const url = await this.upload(imagePath);
    this.log(`[review] uploaded ${path.basename(imagePath)}: ${url}`);
    const r = await this._cli([
      "gen", "text", prompt,
      "--model", model,
      "--image", url,
      "--json-response",
      "--no-stream",
    ], "vision review", { okStatus: true });
    if (r.status !== 0) {
      throw new Error(`Vision review failed: ${`${r.stderr || ""}\n${r.stdout || ""}`.trim().slice(-1200)}`);
    }
    return String(r.stdout || "").trim();
  }

  async costSince(startedAt) {
    const readStatus = () => {
      const r = runCli(this.bin, ["--json", "auth", "status"], { allowFail: true });
      if (r.status !== 0) return {};
      const j = parseJsonLoose(r.stdout) || {};
      return {
        key_budget: typeof j.key_budget === "number" ? j.key_budget : null,
        pollen: typeof j.pollen === "number" ? j.pollen : null,
      };
    };
    const query = async () => {
      const r = runCli(this.bin, ["usage", "--history", "--limit", "100", "--json"], { allowFail: true });
      if (r.status !== 0) return null;
      const j = parseJsonLoose(r.stdout);
      if (!j) return null;
      return Array.isArray(j) ? j : (j.history || j.data || j.records || []);
    };
    let records = await query();
    if (Array.isArray(records) && records.length === 0) {
      await sleep(4000);
      records = await query();
    }
    if (!Array.isArray(records)) {
      const end = readStatus();
      if (this.startBudget != null && end.key_budget != null) {
        const delta = Number((this.startBudget - end.key_budget).toFixed(8));
        return {
          currency: "USD",
          total_usd: Math.max(0, delta),
          source: "polli auth status key_budget delta (polli usage --history unavailable)",
          items: [],
          note: "`polli usage --history --json` failed (the key lacks account:usage permission), so cost is the measured drop in key_budget from before the run to after it.",
        };
      }
      if (this.startBalance != null && end.pollen != null) {
        const delta = Number((this.startBalance - end.pollen).toFixed(8));
        return {
          currency: "USD",
          total_usd: Math.max(0, delta),
          source: "polli auth status pollen balance delta (polli usage --history unavailable)",
          items: [],
          note: "`polli usage --history --json` failed, so cost is the measured drop in account pollen balance from before the run to after it.",
        };
      }
      return {
        currency: "USD",
        total_usd: null,
        source: "polli usage --history --json (unavailable)",
        items: [],
        note: "Could not read polli usage history. Run `polli usage --history` to see the exact spend for this run.",
      };
    }
    const parseTimestamp = (value) => {
      const raw = String(value || "").trim();
      if (!raw) return NaN;
      // Usage timestamps are UTC without a zone suffix ("YYYY-MM-DD HH:mm:ss").
      const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)
        ? `${raw.replace(" ", "T")}Z`
        : raw;
      return Date.parse(normalized);
    };
    const sinceMs = Date.parse(startedAt) - 15000;
    const pick = (rows) => {
      const picked = rows.filter((rec) => {
        const t = parseTimestamp(rec.timestamp || rec.created_at || rec.date || rec.time || "");
        return !Number.isFinite(t) || t >= sinceMs;
      });
      const items = picked.map((rec) => ({
        model: rec.model || rec.model_id || rec.name || "unknown",
        cost_usd: Number(rec.cost_usd ?? rec.cost ?? 0),
        timestamp: rec.timestamp || rec.created_at || rec.date || null,
        tool: rec.tool || rec.type || null,
      }));
      const total = items.reduce((sum, x) => sum + (Number.isFinite(x.cost_usd) ? x.cost_usd : 0), 0);
      return { items, total };
    };
    let pickedData = pick(records);
    const end = readStatus();
    const measuredDelta = this.startBudget != null && end.key_budget != null
      ? Number((this.startBudget - end.key_budget).toFixed(8))
      : this.startBalance != null && end.pollen != null
        ? Number((this.startBalance - end.pollen).toFixed(8))
        : null;
    // Usage history can lag behind the last request by a few seconds; retry
    // when the measured balance drop shows entries are still missing.
    for (let attempt = 0; attempt < 2 && measuredDelta != null; attempt++) {
      if (Number(pickedData.total.toFixed(8)) >= measuredDelta - 1e-6) break;
      await sleep(4000);
      const next = await query();
      if (!Array.isArray(next)) break;
      records = next;
      pickedData = pick(records);
    }
    const { items, total } = pickedData;
    const historyTotal = Number(total.toFixed(8));
    const totalUsd = measuredDelta != null && Math.abs(measuredDelta - historyTotal) <= 1e-5
      ? measuredDelta
      : historyTotal;
    return {
      currency: "USD",
      total_usd: totalUsd,
      source: "polli usage --history --json, filtered from 15 seconds before run start",
      items,
      note: items.length === 0
        ? "History is eventually consistent (30-60 s). If this stays empty, run `polli usage --history --limit 50` and read the entries for this run."
        : "History is eventually consistent (30-60 s); re-check `polli usage --history` if an entry is missing.",
    };
  }
}

const PALETTES = [
  ["0x000000", "0x02050c"], // storm night: intentionally very dark, triggers the checks reviewer
  ["0x10365a", "0xf2a65a"],
  ["0x123c2b", "0x7fd6c2"],
  ["0x2a1640", "0xff7b6b"],
  ["0x13324a", "0xe8d5a3"],
  ["0x0d3b3e", "0xffc857"],
];
const BRIGHT_PALETTES = [
  ["0x2a4c7a", "0xf4b860"],
  ["0x356a8a", "0xffd27a"],
  ["0x2f6b55", "0xa8e6cf"],
  ["0x5a3a75", "0xff9b8b"],
  ["0x2c5570", "0xf1e2b8"],
  ["0x1f5c5f", "0xffd97a"],
];

function findFont() {
  const candidates = IS_WIN
    ? ["C:/Windows/Fonts/arialbd.ttf", "C:/Windows/Fonts/arial.ttf"]
    : [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
      ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function safeLabel(text) {
  return String(text || "")
    .replace(/[^A-Za-z0-9 .,!?&+-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 46);
}

export class MockProvider {
  constructor({ ffmpeg, log, outDir, width, height, fps }) {
    this.kind = "mock";
    this.ffmpeg = ffmpeg;
    this.log = log;
    this.outDir = outDir;
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.font = findFont();
    ensureDir(path.join(outDir, "work", "mock"));
  }

  async ready() {
    this.log("[generate] provider=mock: synthetic gradients + local TTS, NO Pollinations credit is used");
  }

  async image(shot, i, { prompt, bright = false, outFile }) {
    const palette = (bright ? BRIGHT_PALETTES : PALETTES)[i % PALETTES.length];
    const label = safeLabel(`${i + 1}. ${shot.title || shot.id}`);
    const filters = [];
    if (this.font) {
      const fontOpt = this.font.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "$1\\:");
      filters.push(
        `drawtext=fontfile='${fontOpt}':text='${label}':fontsize=${Math.round(this.height * 0.075)}:fontcolor=white:borderw=4:bordercolor=black@0.55:x=(w-text_w)/2:y=h*0.42`
      );
    }
    const args = [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi",
      "-i", `gradients=s=${this.width}x${this.height}:c0=${palette[0]}:c1=${palette[1]}:x0=0:y0=0:x1=${this.width}:y1=${this.height}`,
    ];
    if (filters.length) args.push("-vf", filters.join(","));
    args.push("-frames:v", "1", outFile);
    run(this.ffmpeg, args);
    return mustExist(outFile, `Mock image for shot ${i + 1}`);
  }

  async _windowsTts(text, outFile, workDir) {
    ensureDir(workDir);
    const txt = path.join(workDir, `tts-${path.basename(outFile, path.extname(outFile))}.txt`);
    const ps1 = path.join(workDir, `tts-${path.basename(outFile, path.extname(outFile))}.ps1`);
    fs.writeFileSync(txt, text, "utf8");
    const wav = outFile.replace(/\.mp3$/i, ".wav");
    const esc = (s) => s.replace(/'/g, "''");
    const script = [
      "Add-Type -AssemblyName System.Speech",
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      "$s.Rate = 0",
      `$s.SetOutputToWaveFile('${esc(wav)}')`,
      `$text = Get-Content -Raw -Encoding UTF8 '${esc(txt)}'`,
      "$s.Speak($text)",
      "$s.Dispose()",
    ].join("\r\n");
    fs.writeFileSync(ps1, script, "utf8");
    const r = run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1], { allowFail: true, timeout: 90000 });
    return r.status === 0 && fs.existsSync(wav) && fs.statSync(wav).size > 512 ? wav : null;
  }

  async _espeak(text, outFile) {
    for (const bin of ["espeak-ng", "espeak"]) {
      const probe = await import("node:child_process").then(({ spawnSync }) => spawnSync(bin, ["--version"], { encoding: "utf8", windowsHide: true }));
      if (probe.error || probe.status !== 0) continue;
      const wav = outFile.replace(/\.mp3$/i, ".wav");
      const r = run(bin, ["-s", "155", "-w", wav, text], { allowFail: true, timeout: 60000 });
      if (r.status === 0 && fs.existsSync(wav) && fs.statSync(wav).size > 512) return wav;
    }
    return null;
  }

  async speech(shot, i, { text, outFile }) {
    const base = outFile.replace(/\.[^.]+$/, "");
    const workDir = path.join(this.outDir, "work", "mock");
    let produced = null;
    if (IS_WIN) produced = await this._windowsTts(text, `${base}.wav`, workDir);
    if (!produced) produced = await this._espeak(text, `${base}.wav`);
    if (!produced) {
      const est = Math.max(2.2, text.trim().split(/\s+/).length * 0.42 + 0.7);
      const wav = `${base}.wav`;
      run(this.ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", `anullsrc=r=24000:cl=mono:d=${est.toFixed(2)}`,
        wav,
      ]);
      produced = wav;
      this.log(`[generate] shot ${i + 1} voice: no local TTS found, used ${est.toFixed(1)}s silence (mock)`);
    } else {
      this.log(`[generate] shot ${i + 1} voice: local TTS mock (${path.basename(produced)})`);
    }
    return mustExist(produced, `Mock speech for shot ${i + 1}`);
  }

  async clip(shot, i, { prompt, duration, outFile, outDir }) {
    const img = path.join(outDir, `mock-clip-source-${i}.png`);
    await this.image(shot, i, { outFile: img, bright: true });
    const d = Math.max(3, Number(duration || 5));
    run(this.ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-loop", "1", "-framerate", String(this.fps), "-t", String(d), "-i", img,
      "-vf", `scale=${this.width * 2}:${this.height * 2},zoompan=z='min(1+0.0012*in,1.14)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${this.width}x${this.height}:fps=${this.fps},format=yuv420p`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", outFile,
    ]);
    this.log(`[generate] shot ${i + 1} clip: synthetic zoom clip (mock of optional generated-clip path)`);
    return mustExist(outFile, `Mock clip for shot ${i + 1}`);
  }

  async upload() {
    return null;
  }

  async costSince() {
    return {
      currency: "USD",
      total_usd: 0,
      source: "mock provider: no Pollinations calls",
      items: [],
      note: "Self-test uses synthetic images and local TTS. Real run needs a Pollinations key: use --provider polli.",
    };
  }
}

export function createProvider(kind, opts) {
  if (kind === "mock") return new MockProvider(opts);
  if (kind === "polli") return new PolliProvider(opts);
  throw new Error(`Unknown provider: ${kind}`);
}
