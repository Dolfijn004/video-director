# Architecture

Video Director is a director agent in two forms that share the same loop:
**plan → generate → compose in code → look → fix → deliver**.

1. **Local director skill/engine** (`skills/video-director/`): a portable,
   dependency-free Node/Bun engine driven by an agent following `SKILL.md`.
2. **Hosted Pollinations code agent** (`agent.ts` + `code-agent.json`): a
   single-file agent that runs the same loop through Pollinations MCP servers.

## Loop

```text
 prompt / storyboard.json
          │
          ▼
 ┌─────────────────┐   models: planner (hosted) or storyboard author (local)
 │ 1. Plan shots   │   output: title, 3-4/8 shots, narration, captions
 └────────┬────────┘
          ▼
 ┌─────────────────┐   local: polli gen image / polli gen audio (polli skill)
 │ 2. Generate     │   hosted: pollinations MCP generateImage / generateAudio
 │    per shot     │   optional: one paid video clip (clipPrompt / --allow-paid)
 └────────┬────────┘
          ▼
 ┌─────────────────┐   local: generated FFmpeg graph + ASS captions, saved as
 │ 3. Compose      │          ffmpeg-command.sh
 │    in code      │   hosted: ffmpeg MCP runFfmpeg with drawtext + xfade
 └────────┬────────┘
          ▼
 ┌─────────────────┐   local: polli gen text --image (one uploaded frame per shot) or checks
 │ 4. Look         │   hosted: vision model via generateText with image URL
 │    (review)     │          or deterministic fallback
 └────────┬────────┘
     ok?  │  no → apply fix (grade / caption / regenerate / duration), go to 3
          ▼ yes
 ┌─────────────────┐   local: final.mp4 + --upload → media.pollinations.ai
 │ 5. Deliver      │          run-report.json (cost from polli usage)
 └─────────────────┘   hosted: MP4 URL + reviewed frames + manifest link
```

## Local engine (`skills/video-director/scripts/`)

| File | Responsibility |
|---|---|
| `run.mjs` | CLI, provider setup, asset generation/caching, compose→review→fix loop, upload, cost lookup, `run-report.json` |
| `lib/storyboard.mjs` | validate/normalize storyboard, timeline, caption/title chunking, models and defaults |
| `lib/providers.mjs` | `PolliProvider` (`polli gen image/audio/video`, `polli upload`, `polli gen text --image --json-response` per shot frame, `polli usage --history` with `key_budget`/account `pollen` balance delta fallback) and `MockProvider` (gradient images, local TTS, synthetic clip, zero credit) |
| `lib/compose.mjs` | ASS writer, FFmpeg filter graph, render + `ffmpeg-command.sh`, midpoint frames + contact sheet (copied to `review-sheet.png`), probe, deterministic checks |
| `lib/util.mjs` | CLI/exec helpers, FFmpeg probing, mean luma, balanced line wrapping and caption splitting, ASS escaping/quoting |

Design choices:

- **Zero npm dependencies, ESM only** (`.mjs`): runs on Node 22+ and Bun, on
  Windows/Linux/macOS. FFmpeg is discovered from `--ffmpeg`, `FFMPEG_PATH`, PATH
  or common install locations; ffprobe is optional.
- **Generated code is inspectable**: every render writes `ffmpeg-command.sh`
  (POSIX-quoted) and `plan.json` next to the video. `work/subs.ass` holds the
  caption/title layout.
- **The reviewer is pluggable**: `polli` (one vision call per shot frame with
  `openai/gpt-6-luna` and `--json-response`; title card and captions are
  declared overlays to ignore, and the contact sheet is only a human artifact),
  `checks` (deterministic thresholds, zero credit), `none`. A vision failure or
  non-JSON reply for a frame falls back to checks for that shot; the log says so.
- **Fix handlers are explicit and bounded**: `--max-retries` (default 2),
  every finding and fix is stored in `run-report.json`.
- **Costs**: never generated in mock mode; in polli mode read from
  `polli usage --history --json` filtered from 15 seconds before the run start
  (eventually consistent; the engine retries when the measured balance drop
  shows missing entries, and notes that in the report). If that call fails
  (for example the key lacks `account:usage` and gets a 403), the engine falls
  back to the measured drop in `key_budget` or account `pollen` balance from
  `polli auth status` between run start and end and records that source in
  `run-report.json`.
- **Mock provider**: deterministic gradients + local TTS; shot 1 is
  intentionally dark so the self-test exercises `dark_frame` detection → fix →
  pass, without spending credit.

## Hosted code agent (`agent.ts`)

`code-agent.json` (`{"type":"code_agent","repository":"..."}`) tells
Pollinations to resolve the repo public `HEAD`, download `agent.ts` at that
commit (max 64 KiB) and transpile/run it. Only the `"ai"` package is available
(no npm install of repo dependencies).

```text
 caller ──► respond({ model, instructions, tools:{ makeVideo } })
                 │
                 ▼  model calls makeVideo({prompt, shotCount?, aspect?})
           runDirector(mcp, model, input)
             1. generateText(planner)  → JSON shot plan (fallback plan built in)
             2. parallel per shot: mcp("pollinations","generateImage")
                                    mcp("pollinations","generateAudio")
                                    mcp("ffmpeg","probeMedia") for audio length
             3. compose in two stages (hosted arg/source limits):
                per shot: mcp("ffmpeg","runFfmpeg") with sources
                  [image, audio, fontTTF] → scale/crop → fps →
                  loop=loop=-1:size=1:start=0,setpts=N/(fps*TB) → trim →
                  eq → drawtext fontfile=input2 caption/title → yuv420p
                  apad/atrim/aresample/adelay → libx264/aac
                merge: mcp("ffmpeg","runFfmpeg") xfade + acrossfade
                  (fallback: concat), libx264/aac +faststart
             4. contact sheet: mcp("ffmpeg","runFfmpeg") fps+scale+tile
                generateText(vision, [text, image URL]) → JSON review
             5. if serious issues: apply grades/captions/regenerated image,
                recompose and re-review once
             6. optional mcp("visuals","renderDiagram") storyboard
                optional mcp("computer","bash") manifest → assets publish
             7. return { videoUrl, shots, vision rounds, log, models, ... }
```

Key points:

- **Direct `mcp(server, tool, args)` calls** are used instead of exposing MCP
  tools to the model through `mcp.tools(server)`: the wrapper caps calls at 16
  per request and a multi-shot run needs more. This keeps the whole pipeline
  deterministic inside one tool call (one model step) and avoids tool-loop
  limits (`stopWhen: stepCountIs(8)` default).
- **Caller pays, no stored key**: the platform's outbound handler adds the
  caller's `authorization` header to same-origin requests made by agent code
  (`pollinations()`, `mcp()`), so no secret is embedded in `agent.ts`.
- **Vision**: the contact sheet URL from the ffmpeg MCP is public HTTPS, which
  the vision model can fetch directly (no upload step needed, unlike the CLI).
- **Hosted FFmpeg limits**: sources are saved as extensionless `input0..N`;
  the hosted container has no fonts and rejects `-loop`. Stills therefore use
  the `loop` video filter (no `-loop` input option), and captions use a pinned
  DejaVu Sans TTF from raw.githubusercontent.com (has `Content-Length`) as an
  extra source with `fontfile=input2`. Each `runFfmpeg` call is checked against
  1024 chars/arg, 512 args, 128 sources; long merge graphs fall back to concat;
  outbound calls are capped at 64 and logged. Successful per-shot clips are
  cached across fallback attempts, and shot start times are rewritten when the
  merge falls back to concat.
- **Fallbacks**: no-captions retry if the font/drawtext step fails; fast mode
  (ultrafast, 18 fps) on deadline; plain concat if xfade fails; fixed 3–4 shot
  fallback storyboard if the planner fails; one fix round (hosted time
  budget); optional manifest/diagram failures never fail the run.
- **Result**: tool output includes `videoUrl`/`links`, `shots`, vision rounds,
  the full `log`, and `ffmpegCalls`/`ffmpegCommands` (sources, args, output
  URL, shell-quoted command for every `runFfmpeg` call, including failed
  attempts). `costNote`/`usageNote` explain that exact dollars are not in the
  tool result: the Responses API exposes token usage (`input_tokens`,
  `output_tokens`, `total_tokens`, cached/reasoning details), while MCP and
  FFmpeg usage is billed per call to the caller's balance.
- **Models** (quest-credit friendly): local engine planner/vision
  `openai/gpt-6-luna` (per-shot frames), image `black-forest-labs/flux.1-schnell`,
  TTS `openai/tts-1` voice `nova`/`shimmer`. The hosted `agent.ts` still uses
  agent + contact-sheet vision `openai/gpt-5.4-nano` (only its fix matcher and
  tool description were aligned with the local engine). No paid video/music
  models.
- **Local verification**: `agent.ts` typechecks and bundles against AI SDK 7
  (`ai@7.0.66` + `@ai-sdk/openai-compatible`). The pipeline was exercised with
  a mocked MCP that saves sources as extensionless `inputN` files, runs FFmpeg
  from a directory with no fonts, rejects `-loop`, enforces the 1024-char arg /
  512-arg / 128-source limits, and uses a stub planner/vision model (including
  a dark-frame fix round). The live hosted runtime was not available on the
  build machine (no Pollinations key); see `docs/problems-report.md` for the
  platform limits found while building it.

## Skills bundle

The repository root is an Agent Skills bundle: every folder under `skills/`
has a `SKILL.md` with `name` and `description` frontmatter, so
`npx skills add Dolfijn004/video-director` can install them. Installable skills:

| Skill | Origin | Role |
|---|---|---|
| `video-director` | this project (MIT) | the director skill and local engine |
| `polli` | Pollinations (official, vendored unchanged) | Pollinations CLI usage for image/voice/upload/usage |
| `hyperframes`, `hyperframes-cli` | heygen-com/hyperframes (Apache-2.0) | HTML-to-video compositor |
| `ffmpeg-skill` | kajisho5/ffmpeg-skill (MIT) | FFmpeg edit/QA toolchain |
| `manim-composer`, `manimce-best-practices` | adithya-s-k/manim_skill (MIT) | ManimCE explainer scenes |

Upstream skills are pinned by commit and tarball SHA-256 in
`UPSTREAM.lock.json`; `.github/scripts/vendor-upstream.sh` downloads, verifies,
copies and `diff -r`s them so they stay byte-identical. `manimgl-best-practices`
(CC BY-NC-SA 4.0) and Remotion (AGPL-3.0) are intentionally not bundled.

## Media and hosting limits

- Local runs: 1280x720@24 H.264/AAC, ~1–3 MB for 4 shots; `--upload` publishes
  the MP4 to `media.pollinations.ai`.
- Hosted ffmpeg MCP: 110 s shared deadline, 100 MiB input cap, 128 sources, 512
  args, billed per active second; outputs are unlisted media links with the
  media service's retention (30 days, refreshed on reads).
- Hosted computer MCP: emulated shell without Node/Python/containers; used only
  to write and publish the run manifest.
