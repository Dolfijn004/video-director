#!/usr/bin/env node
// Video Director: prompt/storyboard -> generated shots + narration -> code
// compositor (FFmpeg) -> vision review -> fix -> MP4.
//
// Usage:
//   node skills/video-director/scripts/run.mjs --storyboard demos/.../storyboard.json --out build/demo --provider polli --vision polli --upload
//   node skills/video-director/scripts/run.mjs --storyboard ... --out build/dry --provider mock --vision checks
import fs from "node:fs";
import path from "node:path";
import {
  findExecutable,
  probeMedia,
  parseJsonLoose,
  shortenCaption,
  sleep,
} from "./lib/util.mjs";
import { loadStoryboard, normalizeStoryboard, buildPlan, ensureOutDirs } from "./lib/storyboard.mjs";
import { createProvider } from "./lib/providers.mjs";
import {
  composeVideo,
  extractReviewFrames,
  probeOutput,
  runChecks,
} from "./lib/compose.mjs";

function parseArgs(argv) {
  const opts = {
    provider: "polli",
    vision: null,
    maxRetries: 2,
    upload: false,
    force: false,
    allowPaid: false,
    clips: [],
    motion: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v == null) throw new Error(`Missing value for ${a}`);
      return v;
    };
    switch (a) {
      case "--storyboard": opts.storyboard = next(); break;
      case "--out": opts.out = next(); break;
      case "--provider": opts.provider = next(); break;
      case "--vision": opts.vision = next(); break;
      case "--image-model": opts.imageModel = next(); break;
      case "--tts-model": opts.ttsModel = next(); break;
      case "--vision-model": opts.visionModel = next(); break;
      case "--voice": opts.voice = next(); break;
      case "--resolution": opts.resolution = next(); break;
      case "--fps": opts.fps = Number(next()); break;
      case "--max-retries": opts.maxRetries = Number(next()); break;
      case "--ffmpeg": opts.ffmpeg = next(); break;
      case "--ffprobe": opts.ffprobe = next(); break;
      case "--clip": opts.clips.push(next()); break;
      case "--upload": opts.upload = true; break;
      case "--force": opts.force = true; break;
      case "--allow-paid": opts.allowPaid = true; break;
      case "--no-motion": opts.motion = false; break;
      case "--help":
      case "-h": opts.help = true; break;
      default: throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

const HELP = `Video Director engine

Options:
  --storyboard FILE     Storyboard JSON (required)
  --out DIR             Output directory (default: ./video-director-out)
  --provider polli|mock Pollinations via polli CLI (default) or credit-free mock
  --vision polli|checks|none  Reviewer (default: polli for polli, checks for mock)
  --image-model ID      Override image model
  --tts-model ID        Override TTS model
  --voice NAME          Override TTS voice
  --vision-model ID     Override vision review model
  --resolution WxH      Override resolution (default 1280x720)
  --fps N               Override fps (default 24)
  --max-retries N       Max vision-fix loops (default 2)
  --clip ID=PATH|URL    Use a generated clip for shot ID instead of its image
  --allow-paid          Allow shot.clipPrompt video generation (paid credit)
  --upload              Upload final.mp4 to media.pollinations.ai (polli provider)
  --force               Regenerate cached assets
  --no-motion           Disable Ken Burns zoom
  --ffmpeg PATH         FFmpeg binary (or FFMPEG_PATH)
  --ffprobe PATH        ffprobe binary (optional; falls back to ffmpeg -i)
`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }
  if (!opts.storyboard) {
    console.error(HELP);
    throw new Error("--storyboard is required");
  }
  const outDir = path.resolve(opts.out || "video-director-out");
  ensureOutDirs(outDir);
  const startedAt = new Date().toISOString();
  const logLines = [];
  const log = (msg) => {
    logLines.push(msg);
    console.log(msg);
  };
  const flushLog = () => fs.writeFileSync(path.join(outDir, "run.log"), `${logLines.join("\n")}\n`, "utf8");
  process.on("exit", flushLog);

  log(`[video-director] run started ${startedAt}`);
  const ffmpeg = findExecutable("ffmpeg", opts.ffmpeg);
  let ffprobe = null;
  try {
    ffprobe = findExecutable("ffprobe", opts.ffprobe);
  } catch {
    ffprobe = null;
  }
  log(`[setup] ffmpeg=${ffmpeg}${ffprobe ? ` ffprobe=${ffprobe}` : " (no ffprobe; using ffmpeg -i)"}`);

  const raw = loadStoryboard(path.resolve(opts.storyboard));
  const sb = normalizeStoryboard(raw, opts);
  const provider = createProvider(opts.provider, {
    ffmpeg,
    log,
    outDir,
    width: sb.width,
    height: sb.height,
    fps: sb.fps,
    imageModel: sb.imageModel,
    ttsModel: sb.ttsModel,
  });
  await provider.ready();

  const visionMode = opts.vision || (opts.provider === "mock" ? "checks" : "polli");
  if (!["polli", "checks", "none"].includes(visionMode)) throw new Error(`Unknown --vision mode: ${visionMode}`);

  const state = {
    motion: opts.motion,
    captionFontSize: sb.caption.fontSize,
    captionOverrides: {},
    durationBump: {},
    grade: {},
    prompts: sb.shots.map((s) => s.imagePrompt),
    seeds: sb.shots.map((s) => s.seed),
    mockBright: {},
    captionReduced: {},
  };

  const assets = { image: [], audio: [], clip: [] };
  const audioDurations = [];
  const assetsDir = path.join(outDir, "assets");

  // Map --clip shotId=path|url overrides onto shots.
  const clipOverrides = {};
  for (const spec of opts.clips) {
    const eq = spec.indexOf("=");
    if (eq === -1) throw new Error(`--clip expects ID=PATH or ID=URL, got: ${spec}`);
    clipOverrides[spec.slice(0, eq)] = spec.slice(eq + 1);
  }

  log(`[plan] title="${sb.title}" shots=${sb.shots.length} resolution=${sb.width}x${sb.height} fps=${sb.fps} voice=${sb.voice}`);
  log(`[plan] models: image=${sb.imageModel} tts=${sb.ttsModel} vision=${sb.visionModel} clip=${sb.clipModel}`);

  // 1. Generate or reuse shot assets.
  for (let i = 0; i < sb.shots.length; i++) {
    const shot = sb.shots[i];
    const override = clipOverrides[shot.id];
    const wantClip = Boolean(override || shot.clipPrompt || shot.clip);

    if (wantClip) {
      const clipFile = path.join(assetsDir, `clip-${i}.mp4`);
      if (override) {
        if (/^https?:\/\//i.test(override)) {
          log(`[generate] shot ${i + 1} clip: downloading ${override}`);
          const res = await fetch(override);
          if (!res.ok) throw new Error(`Clip download failed (${res.status}): ${override}`);
          fs.writeFileSync(clipFile, Buffer.from(await res.arrayBuffer()));
        } else {
          const src = path.resolve(override);
          if (!fs.existsSync(src)) throw new Error(`Clip not found: ${src}`);
          fs.copyFileSync(src, clipFile);
        }
        log(`[generate] shot ${i + 1} clip: using provided clip ${path.basename(clipFile)}`);
      } else if (shot.clip && !shot.clipPrompt && fs.existsSync(path.resolve(shot.clip))) {
        fs.copyFileSync(path.resolve(shot.clip), clipFile);
      } else if (shot.clip && /^https?:\/\//i.test(shot.clip) && !shot.clipPrompt) {
        const res = await fetch(shot.clip);
        if (!res.ok) throw new Error(`Clip download failed (${res.status}): ${shot.clip}`);
        fs.writeFileSync(clipFile, Buffer.from(await res.arrayBuffer()));
      } else {
        if (opts.provider === "polli" && !opts.allowPaid) {
          throw new Error(
            `Shot ${i + 1} (${shot.id}) asks for a generated video clip. Video models use paid credit; re-run with --allow-paid when you have paid balance, or pass --clip ${shot.id}=<local clip or https URL>.`
          );
        }
        if (!fs.existsSync(clipFile) || opts.force) {
          await provider.clip(shot, i, {
            prompt: shot.clipPrompt || shot.imagePrompt,
            model: shot.clipModel || sb.clipModel,
            duration: 5,
            outFile: clipFile,
            outDir: assetsDir,
          });
        }
      }
      assets.clip[i] = clipFile;
      assets.image[i] = null;
    } else {
      assets.clip[i] = null;
      const imgFile = path.join(assetsDir, `shot-${i}.png`);
      if (!fs.existsSync(imgFile) || opts.force) {
        const t0 = Date.now();
        await provider.image(shot, i, {
          prompt: state.prompts[i],
          seed: state.seeds[i],
          width: sb.width,
          height: sb.height,
          outFile: imgFile,
          bright: false,
        });
        log(`[generate] shot ${i + 1} image: ${path.basename(imgFile)} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      } else {
        log(`[generate] shot ${i + 1} image: cached ${path.basename(imgFile)}`);
      }
      assets.image[i] = imgFile;
    }

    const voiceExt = opts.provider === "mock" ? ".wav" : ".mp3";
    const voiceFile = path.join(assetsDir, `voice-${i}${voiceExt}`);
    if (!fs.existsSync(voiceFile) || opts.force || opts.provider === "mock") {
      const t0 = Date.now();
      await provider.speech(shot, i, {
        text: shot.narration,
        voice: sb.voice,
        model: sb.ttsModel,
        outFile: voiceFile,
      });
      log(`[generate] shot ${i + 1} voice: ${path.basename(voiceFile)} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    } else {
      log(`[generate] shot ${i + 1} voice: cached ${path.basename(voiceFile)}`);
    }
    assets.audio[i] = voiceFile;
    const info = probeMedia(ffmpeg, ffprobe, voiceFile);
    audioDurations[i] = info.duration || Math.max(2.2, shot.narration.split(/\s+/).length * 0.42 + 0.8);
    log(`[generate] shot ${i + 1} narration duration: ${audioDurations[i].toFixed(2)}s`);
  }

  const report = {
    title: sb.title,
    prompt: sb.prompt,
    provider: opts.provider,
    visionMode,
    models: {
      image: sb.imageModel,
      tts: sb.ttsModel,
      voice: sb.voice,
      vision: sb.visionModel,
      clip: sb.clipModel,
    },
    startedAt,
    finishedAt: null,
    resolution: `${sb.width}x${sb.height}`,
    fps: sb.fps,
    iterations: [],
    vision: { mode: visionMode, iterations: [] },
    video: null,
    cost: null,
    logFile: "run.log",
  };

  const maxLoops = Math.max(0, Math.min(4, opts.maxRetries));
  let iteration = 1;
  let finalPlan = null;
  let finalInfo = null;

  for (let loop = 0; loop <= maxLoops; loop++, iteration++) {
    let plan = buildPlan(sb, { audioDurations, state, assets });
    finalPlan = plan;
    fs.writeFileSync(path.join(outDir, "plan.json"), JSON.stringify(plan, null, 2), "utf8");

    let composeRes;
    try {
      composeRes = composeVideo({
        ffmpeg,
        ffprobe,
        plan,
        workDir: path.join(outDir, "work"),
        outDir,
        iteration,
        log,
      });
    } catch (error) {
      const msg = String(error.message || error);
      if (/deadline|timeout|timed out/i.test(msg) && !state.fastMode) {
        log(`[compose] iter ${iteration} failed (${msg.split("\n")[0]}); retrying in fastMode (no Ken Burns, ultrafast)`);
        state.fastMode = true;
        iteration++;
        plan = buildPlan(sb, { audioDurations, state, assets });
        finalPlan = plan;
        fs.writeFileSync(path.join(outDir, "plan.json"), JSON.stringify(plan, null, 2), "utf8");
        composeRes = composeVideo({
          ffmpeg,
          ffprobe,
          plan,
          workDir: path.join(outDir, "work"),
          outDir,
          iteration,
          log,
        });
      } else {
        log(`[compose] iter ${iteration} FAILED: ${msg.slice(0, 800)}`);
        throw error;
      }
    }

    const video = composeRes.finalPath;
    const info = probeOutput({ ffmpeg, ffprobe, video, plan });
    finalInfo = info;
    const outputIssues = info.issues || [];
    const reviewDir = path.join(outDir, "review", `iter-${iteration}`);
    const extracted = extractReviewFrames({
      ffmpeg, video, plan,
      workDir: path.join(outDir, "work"),
      reviewDir,
      iteration,
    });
    fs.copyFileSync(extracted.sheet, path.join(outDir, "review-sheet.png"));
    log(`[compose] iter ${iteration}: final.mp4 ${info.width || "?"}x${info.height || "?"} ${info.duration != null ? info.duration.toFixed(2) : "?"}s ${(info.sizeBytes / 1024).toFixed(0)}KB`);

    let review;
    if (visionMode === "none") {
      review = { ok: true, summary: "Vision review skipped (--vision none).", issues: [] };
    } else if (visionMode === "checks") {
      review = runChecks({ ffmpeg, plan, frames: extracted.frames, videoInfo: info, outputIssues });
      log(`[review] vision=checks iter ${iteration}: ${review.ok ? "OK" : `${review.issues.filter((x) => x.severity !== "low").length} issue(s)`}`);
      for (const issue of review.issues) {
        log(`[review]   - shot ${issue.shot ?? "-"} ${issue.severity} ${issue.type}: ${issue.finding} (fix: ${issue.fix || "n/a"})`);
      }
    } else {
      // Review each shot's frame separately. A contact sheet made the small
      // vision model read tiles as one composite image; one frame per call
      // with overlays (title card, captions) declared out of scope is reliable.
      const issues = [];
      const summaries = [];
      const notes = [];
      const fallbackIssuesForShot = (i) => {
        const fb = runChecks({ ffmpeg, plan, frames: extracted.frames, videoInfo: info });
        return fb.issues.filter((x) => x.shot === i + 1);
      };
      for (let i = 0; i < plan.shots.length; i++) {
        const promptText = buildReviewPrompt(plan, i);
        let shotReview;
        try {
          const raw = await provider.review(extracted.frames[i], promptText, sb.visionModel);
          const parsed = parseJsonLoose(raw);
          if (parsed && Array.isArray(parsed.issues)) {
            shotReview = {
              ok: parsed.ok !== false && parsed.issues.filter((x) => String(x.severity || "").toLowerCase() !== "low").length === 0,
              summary: String(parsed.summary || ""),
              issues: parsed.issues.map((x) => ({
                shot: i + 1,
                type: String(x.type || "other"),
                severity: ["high", "medium", "low"].includes(String(x.severity || "").toLowerCase()) ? String(x.severity).toLowerCase() : "medium",
                finding: String(x.finding || x.issue || ""),
                fix: String(x.fix || ""),
              })),
            };
          } else {
            log(`[review] shot ${i + 1}: vision model returned no parseable JSON; using deterministic checks for this frame`);
            const fbIssues = fallbackIssuesForShot(i);
            shotReview = {
              ok: fbIssues.filter((x) => x.severity !== "low").length === 0,
              summary: "Deterministic checks (vision text was not JSON).",
              issues: fbIssues,
            };
            notes.push(`Shot ${i + 1} vision text was not JSON: ${String(raw || "").slice(0, 200)}`);
          }
        } catch (error) {
          const msg = String(error.message || error).slice(0, 300);
          log(`[review] shot ${i + 1}: vision review failed (${msg}); using deterministic checks for this frame`);
          const fbIssues = fallbackIssuesForShot(i);
          shotReview = {
            ok: fbIssues.filter((x) => x.severity !== "low").length === 0,
            summary: "Deterministic checks (vision call failed).",
            issues: fbIssues,
          };
          notes.push(`Shot ${i + 1} vision call failed: ${msg}`);
        }
        issues.push(...shotReview.issues);
        const seriousCount = shotReview.issues.filter((x) => x.severity !== "low").length;
        summaries.push(`shot ${i + 1}: ${shotReview.ok ? "OK" : `${seriousCount} issue(s)`}${shotReview.summary ? ` - ${shotReview.summary}` : ""}`);
      }
      // Deterministic checks run alongside the vision review: streams, resolution,
      // duration, caption width and frame luma are never delegated to the model.
      const deterministic = runChecks({ ffmpeg, plan, frames: extracted.frames, videoInfo: info, outputIssues });
      issues.push(...deterministic.issues);
      if (!deterministic.ok) summaries.push(`checks: ${deterministic.issues.filter((x) => x.severity !== "low").length} issue(s)`);
      const seen = new Set();
      const uniqueIssues = issues.filter((x) => {
        const key = `${x.shot}|${x.type}|${x.finding}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const serious = uniqueIssues.filter((x) => x.severity !== "low");
      review = {
        ok: serious.length === 0,
        summary: summaries.join(" "),
        issues: uniqueIssues,
        ...(notes.length ? { note: notes.join(" | ") } : {}),
      };
      log(`[review] vision=polli iter ${iteration} (${plan.shots.length} frames, model ${sb.visionModel}): ${review.ok ? "OK" : `${serious.length} issue(s)`} - ${summaries.join(" ")}`);
      for (const issue of review.issues) {
        log(`[review]   - shot ${issue.shot ?? "-"} ${issue.severity} ${issue.type}: ${issue.finding} (fix: ${issue.fix || "n/a"})`);
      }
    }

    fs.writeFileSync(path.join(reviewDir, "review.json"), JSON.stringify(review, null, 2), "utf8");
    report.iterations.push({
      iteration,
      duration: plan.total,
      finalMp4: path.relative(outDir, video).split(path.sep).join("/"),
      ffmpegCommand: `ffmpeg-command.iter-${iteration}.sh`,
      review,
    });
    report.vision.iterations.push({ iteration, ...review });

    const serious = review.issues.filter((x) => x.severity !== "low");
    if (review.ok || serious.length === 0 || loop === maxLoops) {
      if (!review.ok && serious.length > 0) log(`[fix] max retries (${maxLoops}) reached; delivering with ${serious.length} open issue(s) logged`);
      break;
    }

    // Apply fixes for the next iteration.
    const fixes = [];
    const regen = new Set();
    let applied = false;
    for (const issue of serious) {
      const idx = Number.isInteger(issue.shot) ? Math.max(0, issue.shot - 1) : null;
      const hay = `${issue.type} ${issue.fix} ${issue.finding}`.toLowerCase();
      if (/\bdark[ _-]?frame\b|too dark|underexposed|underlit|brighten|exposure/.test(hay)) {
        if (idx != null) {
          const g = state.grade[idx] || { brightness: 0, contrast: 1 };
          state.grade[idx] = { brightness: Math.min(0.35, Number((g.brightness + 0.14).toFixed(2))), contrast: Number(Math.max(1, g.contrast).toFixed(2)) };
          if (opts.provider === "mock") {
            state.mockBright[idx] = true;
            regen.add(idx);
          }
          applied = true;
          fixes.push(`shot ${idx + 1}: brighten (eq brightness ${state.grade[idx].brightness >= 0 ? "+" : ""}${state.grade[idx].brightness}${opts.provider === "mock" ? ", mock palette -> bright" : ""})`);
        }
      } else if (/blown|overexposed|too bright/.test(hay)) {
        if (idx != null) {
          state.grade[idx] = { brightness: -0.1, contrast: 0.98 };
          applied = true;
          fixes.push(`shot ${idx + 1}: lower exposure (eq brightness -0.10)`);
        }
      } else if (/small|legib|readab|faint|hard to read/.test(hay) && /\b(caption|captions|subtitle|subtitles)\b/.test(hay)) {
        const nextSize = Math.min(Math.round(sb.height * 0.085), Math.round(state.captionFontSize * 1.12));
        if (nextSize !== state.captionFontSize) applied = true;
        state.captionFontSize = nextSize;
        fixes.push(`increase caption font to ${state.captionFontSize}px`);
      } else if (/caption|subtitle|text.*(cut|overflow|long|outside|off|overlap)|overlap/.test(hay)) {
        if (idx != null && (issue.type === "caption_too_long" || /too long|overflow|exceed/.test(hay))) {
          const base = state.captionOverrides[idx] ?? sb.shots[idx].caption ?? sb.shots[idx].narration;
          const next = shortenCaption(base, state.captionReduced[idx] ? 5 : 8);
          state.captionOverrides[idx] = next;
          state.captionReduced[idx] = true;
          applied = true;
          fixes.push(`shot ${idx + 1}: shortened caption to "${next}"`);
        }
        const nextFont = Math.max(Math.round(sb.height * 0.028), Math.round(state.captionFontSize * 0.9));
        if (nextFont !== state.captionFontSize) applied = true;
        state.captionFontSize = nextFont;
        fixes.push(`reduce caption font to ${state.captionFontSize}px`);
      } else if (/audio|silent|narration|ends early|cut off/.test(hay)) {
        if (idx != null) {
          state.durationBump[idx] = Number((Number(state.durationBump[idx] || 0) + 1.2).toFixed(1));
          applied = true;
          fixes.push(`shot ${idx + 1}: extend duration by 1.2s`);
        }
      } else if (/wrong|subject|off.topic|blank|missing|garbled|typo|artifact/.test(hay)) {
        if (idx != null) {
          if (assets.clip[idx]) {
            fixes.push(`shot ${idx + 1}: clip issue recorded (paid clip is not regenerated automatically; revise clipPrompt or pass --clip)`);
          } else {
            const extra = issue.fix || "clearer main subject, well lit, no text";
            state.prompts[idx] = `${sb.shots[idx].imagePrompt}, ${extra}`;
            state.seeds[idx] = Number(sb.shots[idx].seed) + 100 + iteration;
            regen.add(idx);
            applied = true;
            fixes.push(`shot ${idx + 1}: regenerate image with revised prompt and seed ${state.seeds[idx]}`);
          }
        }
      } else {
        fixes.push(`shot ${issue.shot ?? "-"} (${issue.type}): recorded, no automatic handler`);
      }
    }

    for (const idx of regen) {
      const shot = sb.shots[idx];
      if (assets.clip[idx]) continue;
      const imgFile = assets.image[idx];
      log(`[fix] regenerating image for shot ${idx + 1}`);
      await provider.image(shot, idx, {
        prompt: state.prompts[idx],
        seed: state.seeds[idx],
        width: sb.width,
        height: sb.height,
        outFile: imgFile,
        bright: !!state.mockBright[idx],
      });
    }
    for (const f of fixes) log(`[fix] iter ${iteration} -> ${iteration + 1}: ${f}`);
    report.iterations[report.iterations.length - 1].fixes = fixes;
    if (!applied) {
      log(`[fix] no automatic fix available for the remaining issue(s); delivering with ${serious.length} open issue(s) logged`);
      break;
    }
    await sleep(10);
  }

  // Deliver: upload + cost + report.
  let uploadUrl = null;
  if (opts.upload && opts.provider === "polli") {
    uploadUrl = await provider.upload(path.join(outDir, "final.mp4"));
    fs.writeFileSync(path.join(outDir, "final.url"), `${uploadUrl}\n`, "utf8");
    log(`[deliver] uploaded final.mp4: ${uploadUrl}`);
  } else if (opts.upload && opts.provider === "mock") {
    log(`[deliver] --upload skipped for mock provider (no Pollinations credit used)`);
  }
  const cost = await provider.costSince(startedAt);
  report.cost = cost;
  report.finishedAt = new Date().toISOString();
  report.video = {
    file: "final.mp4",
    uploadUrl,
    duration: finalInfo?.duration ?? finalPlan?.total,
    width: finalInfo?.width,
    height: finalInfo?.height,
    fps: sb.fps,
    sizeBytes: finalInfo?.sizeBytes,
    shots: finalPlan?.shots?.map((s) => ({ id: s.id, title: s.title, start: s.start, duration: s.duration, hasClip: !!s.clipPath, caption: state.captionOverrides[s.index] ?? sb.shots[s.index].caption })),
    files: {
      storyboardPlan: "plan.json",
      captions: "work/subs.ass",
      ffmpegCommand: "ffmpeg-command.sh",
      log: "run.log",
      report: "run-report.json",
    },
  };
  fs.writeFileSync(path.join(outDir, "run-report.json"), JSON.stringify(report, null, 2), "utf8");
  log(`[deliver] final.mp4 ${finalInfo?.duration != null ? finalInfo.duration.toFixed(2) : finalPlan?.total}s, ${(finalInfo?.sizeBytes / 1024 / 1024 || 0).toFixed(2)}MB`);
  log(`[cost] provider=${opts.provider} total_usd=${cost.total_usd == null ? "unknown" : cost.total_usd} (${cost.source})`);
  log(`[done] report: ${path.join(outDir, "run-report.json")}`);
  flushLog();
}

function buildReviewPrompt(plan, index) {
  const s = plan.shots[index];
  const caps = plan.captions.filter((c) => c.shot === index);
  const capSummary = caps.length
    ? caps.map((c) => `"${c.text}" (${c.start.toFixed(1)}s-${c.end.toFixed(1)}s)`).join(" | ").slice(0, 350)
    : "(no caption)";
  return `You are the video director's visual reviewer. The attached image is ONE complete rendered frame from shot ${index + 1} of ${plan.shots.length} of a ${plan.total}s video. The title card and captions are intentional video overlays added in post-production; they are NOT part of the generated image and must be ignored. Captions can show only part of a sentence because they are timed in chunks; this is expected. Judge only the underlying picture.

Shot ${index + 1} of ${plan.shots.length}: "${s.title}"
Intended image: ${s.prompt.slice(0, 400)}
Narration: ${s.narration}
Caption text during this shot, for context only (ignore it in the review): ${capSummary}

Only report clear defects:
- the frame is blank, black or too dark to read, or blown out;
- the main subject is missing or clearly wrong for this shot;
- the generated artwork itself contains garbled text.
Do not report style preferences, overlay text (title card or captions), or caption timing.

Reply with ONLY JSON (no markdown):
{"ok": true|false, "summary": "one sentence", "issues": [{"type": "dark_frame|blown_out|wrong_subject|blank_frame|other", "severity": "high|medium|low", "finding": "what is wrong", "fix": "short concrete fix"}]}
Set ok to true and issues to [] when the frame is fine.`;
}

main().catch((error) => {
  console.error(`[video-director] FAILED: ${error.stack || error.message || error}`);
  process.exitCode = 1;
});
