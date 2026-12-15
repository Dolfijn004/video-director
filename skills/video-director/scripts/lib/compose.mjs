// Code compositor: writes an ASS caption file, builds the FFmpeg filter graph,
// renders the MP4, extracts review frames and runs deterministic checks.
import fs from "node:fs";
import path from "node:path";
import { ensureDir, run, probeMedia, meanLuma, assTime, escapeAss, shellQuote, wrapLines } from "./util.mjs";

export function buildAss(plan) {
  const cs = plan.captionStyle;
  const ts = plan.titleStyle;
  const lines = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${plan.width}`,
    `PlayResY: ${plan.height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,${cs.font},${cs.fontSize},&H00FFFFFF,&H000000FF,&H00141414,&H99000000,0,0,0,0,100,100,0,0,1,2.6,1.0,2,${cs.marginL},${cs.marginR},${cs.marginV},1`,
    `Style: Title,${ts.font},${ts.fontSize},&H00FFFFFF,&H000000FF,&H00141414,&H99000000,-1,0,0,0,100,100,0,0,1,3.0,1.2,7,${ts.marginL},${ts.marginL},${ts.marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  if (plan.titleCard) {
    const tc = plan.titleCard;
    const text = tc.lines.map(escapeAss).join("\\N");
    lines.push(`Dialogue: 0,${assTime(tc.start)},${assTime(tc.end)},Title,,0,0,0,,{\\fad(250,350)}${text}`);
  }
  for (const c of plan.captions) {
    const text = c.lines.map(escapeAss).join("\\N");
    lines.push(`Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Caption,,0,0,0,,{\\fad(140,140)}${text}`);
  }
  return `${lines.join("\n")}\n`;
}

function copyOrConvertAudio(src, workDir, i) {
  const ext = path.extname(src) || ".mp3";
  const name = `voice-${i}${ext}`;
  fs.copyFileSync(src, path.join(workDir, name));
  return name;
}

function copyOrConvertClip(src, ffmpeg, workDir, i, width, height, fps) {
  const name = `clip-${i}.mp4`;
  run(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-i", src,
    "-vf", `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1`,
    "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
    path.join(workDir, name),
  ]);
  return name;
}

function prepareImage(src, ffmpeg, workDir, i, width, height, motion) {
  const name = `norm-${i}.png`;
  const tw = motion ? width * 2 : width;
  const th = motion ? height * 2 : height;
  run(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-i", src,
    "-vf", `scale=${tw}:${th}:force_original_aspect_ratio=increase,crop=${tw}:${th},format=rgb24`,
    "-frames:v", "1",
    path.join(workDir, name),
  ]);
  return name;
}

export function composeVideo({ ffmpeg, ffprobe, plan, workDir, outDir, iteration = 1, log = () => {} }) {
  ensureDir(workDir);
  ensureDir(outDir);
  const { width: W, height: H, fps, xfade, total, shots } = plan;
  const n = shots.length;
  const motion = plan.state?.motion !== false && !plan.state?.fastMode;

  fs.writeFileSync(path.join(workDir, "subs.ass"), buildAss(plan), "utf8");

  const inputArgs = [];
  const filter = [];
  const shotInput = [];
  for (let i = 0; i < n; i++) {
    const s = shots[i];
    if (s.clipPath) {
      const clipName = copyOrConvertClip(s.clipPath, ffmpeg, workDir, i, W, H, fps);
      const info = probeMedia(ffmpeg, ffprobe, path.join(workDir, clipName));
      const needsLoop = info.duration != null && info.duration < s.duration - 0.15;
      if (needsLoop) inputArgs.push("-stream_loop", "-1");
      inputArgs.push("-i", clipName);
      shotInput[i] = inputArgs.length / 2 - 1; // only used to keep count below
      filter.push(
        `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps},trim=duration=${s.duration},setpts=PTS-STARTPTS,setsar=1,settb=AVTB${s.grade ? `,eq=brightness=${s.grade.brightness ?? 0}:contrast=${s.grade.contrast ?? 1}` : ""}[v${i}]`
      );
    } else {
      if (!s.imagePath) throw new Error(`Shot ${i + 1} has no image or clip`);
      const imgName = prepareImage(s.imagePath, ffmpeg, workDir, i, W, H, motion);
      inputArgs.push("-loop", "1", "-framerate", String(fps), "-t", String(s.duration), "-i", imgName);
      shotInput[i] = i;
      const grade = s.grade ? `,eq=brightness=${s.grade.brightness ?? 0}:contrast=${s.grade.contrast ?? 1}` : "";
      if (motion) {
        filter.push(
          `[${i}:v]zoompan=z='min(1+0.00055*in,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${fps},setsar=1,settb=AVTB${grade}[v${i}]`
        );
      } else {
        filter.push(`[${i}:v]fps=${fps},setsar=1,settb=AVTB${grade}[v${i}]`);
      }
    }
  }

  // xfade chain: offsets equal the absolute start time of the incoming shot.
  let prev = "v0";
  for (let i = 1; i < n; i++) {
    const label = `x${i}`;
    const trans = shots[i].transition || "fade";
    filter.push(`[${prev}][v${i}]xfade=transition=${trans}:duration=${xfade}:offset=${shots[i].start}[${label}]`);
    prev = label;
  }
  filter.push(`[${prev}]ass=subs.ass,format=yuv420p[vout]`);

  // Audio inputs follow all video inputs.
  let nextInput = n;
  const audioLabels = [];
  for (let i = 0; i < n; i++) {
    const s = shots[i];
    if (!s.audioPath) continue;
    const voiceName = copyOrConvertAudio(s.audioPath, workDir, i);
    inputArgs.push("-i", voiceName);
    const idx = nextInput++;
    const delayMs = Math.round((s.start + 0.25) * 1000);
    filter.push(
      `[${idx}:a]atrim=0:${s.duration},apad=whole_dur=${s.duration},asetpts=PTS-STARTPTS,aresample=48000,adelay=${delayMs}|${delayMs}[a${i}]`
    );
    audioLabels.push(`[a${i}]`);
  }

  let musicFile = null;
  if (plan.music && (plan.music.path || plan.music.file)) {
    const src = plan.music.path || plan.music.file;
    if (fs.existsSync(src)) {
      musicFile = `music${path.extname(src) || ".mp3"}`;
      fs.copyFileSync(src, path.join(workDir, musicFile));
    }
  }

  if (audioLabels.length === 0 && !musicFile) {
    inputArgs.push("-f", "lavfi", "-t", String(total), "-i", "anullsrc=r=48000:cl=stereo");
    const idx = nextInput++;
    filter.push(`[${idx}:a]atrim=0:${total},asetpts=PTS-STARTPTS[aout]`);
  } else {
    if (musicFile) {
      inputArgs.push("-stream_loop", "-1", "-i", musicFile);
      const idx = nextInput++;
      filter.push(
        `[${idx}:a]atrim=0:${total},volume=0.18,afade=t=in:st=0:d=1.2,afade=t=out:st=${Math.max(0, total - 1.6).toFixed(2)}:d=1.6[mus]`
      );
      audioLabels.push("[mus]");
    }
    filter.push(
      `${audioLabels.join("")}amix=inputs=${audioLabels.length}:duration=longest:normalize=0,atrim=0:${total},apad=whole_dur=${total},loudnorm=I=-16:TP=-1.5:LRA=11[aout]`
    );
  }

  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    ...inputArgs,
    "-filter_complex", filter.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264",
    "-preset", plan.state?.fastMode ? "ultrafast" : "veryfast",
    "-crf", plan.state?.fastMode ? "28" : "23",
    "-pix_fmt", "yuv420p",
    "-r", String(fps),
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    "-movflags", "+faststart",
    "-t", String(total),
    "final.tmp.mp4",
  ];

  log(`[compose] iter ${iteration}: ${n} shots, ${total}s, ${W}x${H}@${fps}, motion=${motion ? "kenburns" : "none"}${plan.state?.fastMode ? ", fastMode" : ""}`);
  run(ffmpeg, args, { cwd: workDir });
  const finalPath = path.join(outDir, "final.mp4");
  fs.copyFileSync(path.join(workDir, "final.tmp.mp4"), finalPath);

  const cmdFile = path.join(outDir, `ffmpeg-command.iter-${iteration}.sh`);
  const cmdText = [
    "#!/usr/bin/env sh",
    "# Generated by Video Director. Run from the work directory:",
    `#   cd ${path.join(outDir, "work")}`,
    `# The final render command (iteration ${iteration}):`,
    `ffmpeg ${shellQuote(args)}`,
    "",
  ].join("\n");
  fs.writeFileSync(cmdFile, cmdText, "utf8");
  fs.writeFileSync(path.join(outDir, "ffmpeg-command.sh"), cmdText, "utf8");

  return { finalPath, args, cmdFile };
}

export function extractReviewFrames({ ffmpeg, video, plan, workDir, reviewDir, iteration }) {
  ensureDir(workDir);
  ensureDir(reviewDir);
  const n = plan.shots.length;
  for (let i = 0; i < n; i++) {
    const s = plan.shots[i];
    const window = i === n - 1 ? s.duration - 0.35 : s.duration - plan.xfade;
    const t = Math.max(0.15, s.start + Math.max(0.3, window * 0.5));
    const out = path.join(workDir, `frame-${i}.png`);
    run(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-ss", String(t.toFixed(2)), "-i", video,
      "-frames:v", "1", "-vf", "scale=640:-2", out,
    ]);
    fs.copyFileSync(out, path.join(reviewDir, `frame-${i + 1}.png`));
  }
  // 2x2 for the common 4-shot case (no empty black tiles); 3 columns otherwise.
  const cols = n === 4 ? 2 : Math.min(3, n);
  const rows = Math.ceil(n / cols);
  const sheet = path.join(reviewDir, "sheet.png");
  run(
    ffmpeg,
    [
      "-hide_banner", "-loglevel", "error", "-y",
      "-framerate", "1", "-start_number", "0", "-i", "frame-%d.png",
      "-vf", `scale=480:-2,tile=${cols}x${rows}`,
      "-frames:v", "1", "sheet.png",
    ],
    { cwd: workDir }
  );
  fs.copyFileSync(path.join(workDir, "sheet.png"), sheet);
  return { frames: plan.shots.map((_, i) => path.join(reviewDir, `frame-${i + 1}.png`)), sheet, cols, rows };
}

export function probeOutput({ ffmpeg, ffprobe, video, plan }) {
  const info = probeMedia(ffmpeg, ffprobe, video);
  const issues = [];
  if (!info.hasVideo) issues.push({ shot: null, type: "missing_video", severity: "high", finding: "Output has no video stream.", fix: "re-render" });
  if (!info.hasAudio) issues.push({ shot: null, type: "audio_missing", severity: "high", finding: "Output has no audio stream.", fix: "verify voice generation and audio mix" });
  if (info.width !== plan.width || info.height !== plan.height) {
    issues.push({ shot: null, type: "wrong_resolution", severity: "medium", finding: `Expected ${plan.width}x${plan.height}, got ${info.width}x${info.height}.`, fix: "check scale filters" });
  }
  if (info.duration != null && Math.abs(info.duration - plan.total) > 0.6) {
    issues.push({ shot: null, type: "duration_mismatch", severity: "medium", finding: `Expected ${plan.total}s, got ${info.duration.toFixed(2)}s.`, fix: "check -t and xfade offsets" });
  }
  return info;
}

export function runChecks({ ffmpeg, plan, frames, videoInfo, outputIssues = [] }) {
  const issues = [...outputIssues];
  for (let i = 0; i < frames.length; i++) {
    const y = meanLuma(ffmpeg, frames[i]);
    if (y != null && y < 28) {
      issues.push({
        shot: i + 1,
        type: "dark_frame",
        severity: "high",
        finding: `Frame mean luma ${y.toFixed(1)} is below 28; shot ${i + 1} is too dark to read.`,
        fix: "brighten this shot",
      });
    } else if (y != null && y > 236) {
      issues.push({
        shot: i + 1,
        type: "blown_out",
        severity: "medium",
        finding: `Frame mean luma ${y.toFixed(1)} is above 236; shot ${i + 1} looks overexposed.`,
        fix: "reduce brightness for this shot",
      });
    }
  }
  for (const c of plan.captions) {
    for (const line of c.lines) {
      if (line.length > plan.captionStyle.maxCharsPerLine + 2) {
        issues.push({
          shot: c.shot + 1,
          type: "caption_too_long",
          severity: "medium",
          finding: `Caption line is ${line.length} chars (limit ${plan.captionStyle.maxCharsPerLine}): "${line}"`,
          fix: "shorten caption",
        });
      }
    }
  }
  if (!videoInfo || videoInfo.sizeBytes < 10000) {
    issues.push({ shot: null, type: "empty_output", severity: "high", finding: "Final MP4 is missing or too small.", fix: "re-render" });
  }
  const ok = issues.filter((x) => x.severity !== "low").length === 0;
  return {
    ok,
    summary: ok ? "All deterministic checks passed (streams, size, duration, resolution, luma, caption widths)." : `${issues.length} issue(s) found by deterministic checks.`,
    issues,
  };
}
