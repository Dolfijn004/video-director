# FFmpeg recipes and constraints

The engine writes and runs this FFmpeg graph itself (`lib/compose.mjs`). The
exact last command is saved as `ffmpeg-command.sh` in every run folder.

## Local engine recipe

1. **Normalize stills**: scale each shot image to `2×W × 2×H` with
   `force_original_aspect_ratio=increase,crop=2W:2H,format=rgb24` (gives zoompan
   headroom and avoids upscaling artefacts).
2. **Video per shot**:
   - still with motion:
     `-loop 1 -framerate <fps> -t <dur> -i norm-i.png` →
     `[i:v]zoompan=z='min(1+0.00055*in,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=WxH:fps=<fps>,setsar=1,settb=AVTB[,eq=brightness=B:contrast=C][v i]`
   - still without motion / fast mode: `fps=<fps>,setsar=1,settb=AVTB[,eq=...]`
   - generated clip: normalize with `scale=W:H:force_original_aspect_ratio=increase,crop=W:H,fps=<fps>`,
     loop it with `-stream_loop -1` if shorter than the shot, then
     `trim=duration=<dur>,setpts=PTS-STARTPTS,setsar=1,settb=AVTB[,eq=...]`.
3. **Transitions**: chain `xfade` in shot order. `offset` is the incoming
   shot's absolute start (`sum(previous durations) − xfade`), e.g. with 6.5s and
   5.6s shots and xfade 0.5: offsets 6.0, 11.1, 17.1. Transition per shot comes
   from `shot.transition` (default `fade`; xfade also accepts `fadeblack`,
   `fadewhite`, `dissolve`, `wipeleft/right/up/down`, `slideleft/...`,
   `circleopen/close`, `smoothleft/right`, etc.).
4. **Captions and title**: an ASS file (`work/subs.ass`) written by `buildAss`:
   - `PlayResX`/`PlayResY` match the output, `WrapStyle: 2`, `YCbCr Matrix: TV.709`;
   - `Caption` style: white bold-ish text with dark outline + shadow, bottom
     center aligned, `MarginL/R = 72px` (scaled), `MarginV = 48px` (scaled);
   - `Title` style: uppercase, larger, bold, top-left, `\fad(250,350)`, shown
     from ~0.15s to 3.4s (clamped to the first shot);
   - captions are split into balanced chunks (`splitCaptionChunks`) and each
     chunk is wrapped into up to 2 balanced lines (`wrapLines`, DP minimizing
     raggedness), timed proportional to chunk length inside the shot window
     (0.2s after the shot start until the crossfade starts); `\fad(140,140)`;
   - braces `{`/`}` are replaced with parentheses in ASS text; multi-line
     captions are joined with `\N`;
   - applied with `ass=subs.ass` (relative filename) while FFmpeg runs with
     `cwd=workDir`, then `format=yuv420p[vout]`.
5. **Audio**: each narration input is trimmed/padded to its shot duration and
   delayed to start 0.25s after the shot's start:
   `[a]atrim=0:<dur>,apad=whole_dur=<dur>,asetpts=PTS-STARTPTS,aresample=48000,adelay=<ms>|<ms>[ai]`.
   All voices mix with `amix=inputs=N:duration=longest:normalize=0`, trimmed and
   padded to total duration, then `loudnorm=I=-16:TP=-1.5:LRA=11[aout]`.
   Optional music: looped, `volume=0.18`, 1.2s fade-in, 1.6s fade-out. With no
   audio at all, `anullsrc` is used.
6. **Encode**: `-c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -r <fps>
   -c:a aac -b:a 128k -ar 48000 -movflags +faststart -t <total> final.tmp.mp4`.
   Fast mode (on deadline/timeout): no Ken Burns + `-preset ultrafast -crf 28`.

Real run sizes are small: 4 shots at 720p/24fps ≈ 20–30s ≈ 1–3 MB.

## Quoting and portability

- `ffmpeg-command.sh` is POSIX-quoted with single quotes; zoompan expressions
  containing single quotes are escaped as `'"'"'` so the file is runnable
  from `work/` with `sh ffmpeg-command.sh`.
- FFmpeg 6.1+ recommended (needs `zoompan`, `xfade`, `ass`, `loudnorm`,
  `adelay`, `amix`, `signalstats`, `libx264`, `aac`). ffprobe is optional:
  the engine falls back to parsing `ffmpeg -i` output.
- Fonts: ASS uses the storyboard's `caption.font` (`Arial` default); on
  Linux/macOS fontconfig substitutes an installed sans font (DejaVu/Liberation
  are fine). No font files are bundled for the local engine.

## Hosted agent recipe (FFmpeg MCP)

`agent.ts` cannot ship an ASS file or local fonts to the ffmpeg MCP server, so
it uses `drawtext` instead and a simpler audio chain:

- per shot: `scale=W:H:force_original_aspect_ratio=increase,crop=W:H,fps,setsar=1,settb=AVTB`,
  optional `eq`, caption via
  `drawtext=text='<sanitized>':fontcolor=white:fontsize=<fs>:box=1:boxcolor=black@0.55:boxborderw=<...>:x=(w-text_w)/2:y=h-0.12H`,
  title on shot 1 via a second `drawtext` (uppercase, bordered, top-left);
- xfade fade 0.5s chain + `format=yuv420p`;
- audio: `atrim`, `apad`, `aresample=48000`, `adelay`, `amix=...:normalize=0`,
  trim/pad to total (no `loudnorm`, to keep filters minimal);
- encode: `libx264 veryfast crf 24` (fast mode: `ultrafast crf 28`, 18 fps; on
  error containing drawtext/font/filter it retries without captions);
- output 1280x720@24 (or 720x1280@20 when `aspect` matches 9:16/vertical/short);
- drawtext text sanitization: newlines/curly quotes collapsed, characters
  `' : % \ { }` removed, truncated to 76 chars (36 in portrait) with `...`.
  This is required because the whole filtergraph is one command argument and
  those characters break drawtext/filtergraph parsing.

### Hosting limits that shaped it

From the ffmpeg MCP server source/docs (see `docs/problems-report.md`):

- each input and the output ≤ 100 MiB; combined inputs share the 100 MiB cap;
- source download + processing share a **110 s deadline** per call;
- ≤ 128 sources and ≤ 512 argument tokens per `runFfmpeg` call;
- sources/outputs are public HTTPS URLs (`input0`, `input1`, … inside args);
- billed per active second of container runtime (`$0.00000778/s` at the time
  of building) — another reason to keep renders at 720p and few iterations;
- output is an unlisted `media.pollinations.ai` resource link.

Run one compose and one contact-sheet extraction, keep shots ≤ 4, and use the
fast-mode fallback when the deadline is hit.

## Standalone ffmpeg-skill

If you need trims, reframes, overlays, loudness checks, caption burn-in from
SRT, platform exports or QA on existing footage, use the vendored
`ffmpeg-skill` Python tools instead of writing raw FFmpeg. From a clone:
`python3 scripts/<tool>.py ...` (see `skills/ffmpeg-skill/SKILL.md` and the
`references/`, `templates/`, `scripts/` folders at the repo root). It is MIT
licensed, vendored unmodified, and requires Python 3.10+ and FFmpeg 6.1+.
