# Video Director — workflow reference

## Planning a storyboard from a prompt

1. Pick genre, tone, visual style, aspect (`1280x720` default, or `720x1280`
  portrait via `--resolution`; adjust `caption.fontSize`/margins or let defaults
  scale with resolution).
2. Choose 3–4 shots (max 8 in the engine, but keep runs small; the hosted agent
  allows 3–4). One idea per shot.
3. For each shot write:
   - `title`: short slug ("Storm over the coast")
   - `imagePrompt`: subject, setting, lighting, lens/mood, style, `16:9 widescreen`,
     explicit "no text, no letters, no watermark"; keep characters/palette
     consistent across shots
   - `narration`: 10–18 words, present tense, spoken-friendly, no stage directions
   - `caption`: same text or a shorter version (captions are split into balanced
     2-line chunks by the engine)
   - `minDuration` (optional, default 4.0; shot duration = max(minDuration,
     narration duration + 0.9), capped at 20s)
   - `seed` (optional)
   - `transition` (optional; `fade` default; any FFmpeg xfade transition name,
     e.g. `fadeblack`, `dissolve`, `wipeleft`, `smoothright`)
4. If a shot should be an edited/animated clip instead of a still, add
   `clipPrompt` (+ `clipModel`), or pass `--clip <shotId>=<mp4|url>` at run time.
   Shot narration and captions are still used.
5. Optional background music: `"music": { "path": "music/track.mp3" }` (mixed
   at 0.18 volume with fades; no music generation in the engine).
6. Optional `voice` (`nova` default; `openai/tts-1` accepts `nova`, `shimmer`, `echo`, `onyx`, `fable`, `alloy`) and
   `models` overrides.

Write `prompt.md` next to the storyboard for demos: the original prompt, why this
demo, the run command, and where the artifacts are.

## Storyboard reference

See [`storyboard.schema.json`](storyboard.schema.json) for the full schema. Top
level: `title`, `prompt`, `resolution`, `fps`, `xfade`, `voice`, `caption`,
`models`, `music`, `shots`. Shot: `id`, `title`, `imagePrompt`, `narration`,
`caption`, `minDuration`, `transition`, `seed`, `clip`, `clipPrompt`,
`clipModel`.

Defaults (`lib/storyboard.mjs`): resolution `1280x720`, fps 24 (12–30), xfade
0.5s (0–1.5), voice `nova`, image `black-forest-labs/flux.1-schnell`, TTS
`openai/tts-1`, vision `openai/gpt-6-luna`, clip `alibaba/wan-2.2-fast`,
caption font `Arial`, 34px at 720p, 44 chars per line, 2 lines max.

## CLI reference

```
node skills/video-director/scripts/run.mjs --storyboard FILE [options]

--storyboard FILE     Storyboard JSON (required)
--out DIR             Output directory (default: ./video-director-out)
--provider polli|mock Pollinations via polli CLI (default) or credit-free mock
--vision polli|checks|none  Reviewer (default: polli for polli, checks for mock)
--image-model ID      Override image model
--tts-model ID        Override TTS model
--voice NAME          Override TTS voice
--vision-model ID     Override vision review model
--resolution WxH      Override resolution
--fps N               Override fps
--max-retries N       Max vision-fix loops (default 2, max 4)
--clip ID=PATH|URL    Use a clip for a shot instead of its generated image
--allow-paid          Allow shot.clipPrompt video generation (paid credit)
--upload              Upload final.mp4 to media.pollinations.ai (polli only)
--force               Regenerate cached assets
--no-motion           Disable Ken Burns zoom
--ffmpeg PATH         FFmpeg binary (also FFMPEG_PATH env var)
--ffprobe PATH        ffprobe binary (optional; falls back to ffmpeg -i)
```

Environment: `FFMPEG_PATH`/`FFPROBE_PATH`; `POLLI_BIN` for a non-PATH polli
CLI. The engine needs Node 22+ or Bun; no `npm install` step.

## Generated assets and caching

- `assets/shot-<i>.png`, `assets/clip-<i>.mp4`, `assets/voice-<i>.mp3` (polli)
  or `.wav` (mock). Re-runs reuse existing images/voice unless `--force` (mock
  always regenerates voice). Use `--force` after editing prompts.
- Polli CLI auth: `polli auth status`; if missing, the engine stops with a clear
  message before spending anything.
- Mock provider: deterministic gradients + local TTS (Windows SAPI via
  PowerShell, `espeak-ng`/`espeak` on Linux/macOS, silence fallback). Shot 1
  uses a deliberately dark palette so the check/fix loop is exercised. Zero
  Pollinations calls; `cost.total_usd` is `0`.

## Outputs in `--out DIR`

| File | Content |
|---|---|
| `final.mp4` | delivered video (H.264 + AAC, `+faststart`, 1280x720 default) |
| `final.url` | public media.pollinations.ai URL when `--upload` is used |
| `run.log` | step-by-step log: generation, compose, review findings, fixes |
| `run-report.json` | models, iterations, reviews, fixes, final video probe, cost |
| `plan.json` | concrete timeline, shot durations/starts, caption chunks and timings |
| `ffmpeg-command.sh` | the exact last render command (generated code) |
| `ffmpeg-command.iter-N.sh` | render command of each iteration |
| `work/subs.ass` | ASS caption + title file used by the render |
| `review/iter-N/sheet.png` | contact sheet (one midpoint frame per shot) for people; the reviewer sees each `frame-*.png` separately |
| `review/iter-N/frame-K.png` | per-shot midpoint frames |
| `review/iter-N/review.json` | reviewer JSON for that iteration |

`run-report.json` top-level keys: `title, prompt, provider, visionMode, models,
startedAt, finishedAt, resolution, fps, iterations, vision, video, cost,
logFile`. `iterations[i]` has `iteration, duration, finalMp4, ffmpegCommand,
review, fixes?`. `video` has `file, uploadUrl, duration, width, height, fps,
sizeBytes, shots, files`.

## Review and fix handlers (summary)

See [`visual-review.md`](visual-review.md) for the rubric, JSON contract and
exact handler mapping. In short:

- `--vision polli`: one midpoint frame per shot → `polli upload` → `polli gen text --image <frame URL> --json-response` per frame (title card/captions declared as overlays to ignore; see `visual-review.md`) with
  `--model <vision model> --image <url> --no-stream`; strict JSON reply. The
  deterministic checks (streams, resolution, duration, caption width, luma)
  still run on every iteration and are merged into the review. Any failure or
  non-JSON reply falls back to deterministic checks for that frame and records
  the reason in the review.
- `--vision checks`: deterministic checks on frames/streams/captions (no key, no
  credit, deterministic).
- `--vision none`: skip review (not recommended; no fix loop).
- Handlers: dark → `eq` brightness +0.14 (and regenerate in mock); blown out →
  brightness −0.10; captions too small → font +12%; cut/overflow → shorten
  caption + font −10%; audio cut off → extend shot +1.2s; wrong/blank/artifact
  → revised prompt + new seed and regenerate image. Paid clip issues are
  recorded, not regenerated automatically because they cost credit. Unhandled
  issue types are logged and the loop stops when no automatic fix applies.
- If a compose fails with a deadline/timeout message, the engine retries in
  `fastMode` (no Ken Burns, ultrafast preset, crf 28).

## Cost tracking

- Mock: `cost = { currency: "USD", total_usd: 0, source: "mock provider: no
  Pollinations calls", ... }`.
- Polli: after the run, `polli usage --history --limit 100 --json` is queried
  and filtered from 15 seconds before the run start. History is eventually
  consistent (30–60 s); when the measured account/key balance drop shows
  entries are still missing, the engine waits 4 s and retries up to twice. If
  the key lacks `account:usage` (history returns 403), the engine falls back to
  the measured drop in `key_budget` (or account `pollen` balance) from
  `polli auth status` before and after the run and records that as the cost
  source. The report records the source string and a note when empty.
- Model prices are set by Pollinations; check `polli models --json` / the model
  catalogue before budgeting. At the time of building, `flux.1-schnell` was
  ~$0.002/image, `openai/tts-1` charged per audio token, and
  `openai/gpt-5.4-nano` / `openai/gpt-6-luna` were cheap text/vision models.
  A 4-shot image+voice run is roughly the order of a cent to low tens of cents;
  treat any such figure as an estimate and use the recorded `cost` field.
- Paid clip path: `polli gen video "<prompt>" --model alibaba/wan-2.2-fast
  --duration 5 --estimate` before running with `--allow-paid`. Video models
  are paid-only and need paid balance, not just key/quest credit. `--clip`
  reuses an existing clip for free.

## Hosted code agent

`code-agent.json` declares a `code_agent` whose repository is this repo. The
runtime loads `agent.ts` (single file, max 64 KiB, only the `"ai"` import is
bundled/available) and calls its default export with `{ model, respond, mcp,
request, pollinations }`.

- One custom tool `makeVideo({ prompt, shotCount?, aspect? })` runs the whole
  pipeline in code: planner LLM → Pollinations MCP `generateImage` +
  `generateAudio` per shot + ffmpeg MCP `probeMedia` → ffmpeg MCP `runFfmpeg`
  (filter_complex with scale/crop, drawtext captions + title, xfade, audio
  adelay/amix) → contact sheet → vision model via `generateText` with an image
  URL → at most one fix round → optional visuals MCP `renderDiagram` → run
  manifest via computer MCP `bash` + `assets publish` → returns video URL, shot
  list, review rounds and log.
- Direct `mcp(server, tool, args)` calls are deliberate: `mcp.tools(server)`
  wraps every MCP tool with a 16-call cap, and a multi-shot run needs more than
  16 calls. See `docs/problems-report.md`.
- Models in `agent.ts`: agent `openai/gpt-5.4-nano`, planner
  `openai/gpt-6-luna`, vision `openai/gpt-5.4-nano`, image
  `black-forest-labs/flux.1-schnell`, TTS `openai/tts-1` (voice `nova`). No
  paid video/music models are used.
- The runtime signs same-origin outbound requests (`pollinations()`, `mcp()`)
  with the caller's authorization, so the caller pays; no key is stored in the
  agent.
- Limits/fallbacks: if FFmpeg rejects drawtext, composition retries without
  captions; on a deadline error it retries ultrafast at 18 fps; if the planner
  or its JSON fails, a built-in 3–4 shot fallback storyboard is used.
- Local verification: typecheck and bundle `agent.ts` against the `ai` package
  (AI SDK 7) and run `runDirector` with a mocked `mcp` that executes the same
  FFmpeg filter graph locally. This checks the filter strings, caption
  escaping, audio mix and fix round without Pollinations credit; it does not
  test the live host.

## CI (`/.github/workflows/build.yml`)

On pushes that touch the lock, vendor script, workflow, director engine, polli
skill or demo storyboards (and on manual dispatch):

1. installs FFmpeg, `espeak-ng` and fonts on Ubuntu;
2. runs `.github/scripts/vendor-upstream.sh`: downloads the pinned tarballs,
   verifies SHA-256, copies the selected upstream paths unmodified (and the
   polli skill with its digest check), and `diff -r`s every copy against the
   tarball so drift fails the build;
3. runs all three demos with `--provider mock --vision checks`, prunes bulky
   intermediates and keeps `final.mp4`, `run-report.json`, `run.log`,
   `plan.json`, `ffmpeg-command.sh` and `review-sheet.png` under
   `demos/<name>/runs/self-test-mock/`;
4. verifies each report shows a review finding followed by a passing
   re-render, then commits the vendored files and artifacts with `[skip ci]`.

Real Pollinations runs are done by a person with credit/auth (see README); they
are not run in CI because they spend quest/paid credit.
