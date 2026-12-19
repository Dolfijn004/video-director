# Video Director

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

A **Video Director agent** for [Pollinations quest #22497](https://github.com/pollinations/pollinations/issues/22497):
turn one prompt into a finished multi-shot MP4 by writing and running code —
plan shots, generate images + narration with Pollinations (`polli` skill /
MCP), compose with FFmpeg in code, **look at the frames with a vision model,
find a problem, fix it and re-render**, then deliver the video with its run
report and cost.

Built by [Dolfijn004](https://github.com/Dolfijn004) for the quest (deadline
28 December 2026). Own code and docs: MIT.

## Status at a glance

| Part | State |
|---|---|
| Local director skill + engine (`skills/video-director/`) | **Works and is tested**: 3 demo storyboards run end-to-end in mock mode (synthetic images + local TTS, zero credit), each with a real review finding → fix → passing re-render |
| Upstream skills bundle (`skills/`) | Pinned in `UPSTREAM.lock.json`, vendored unmodified by CI; no AGPL / no non-commercial files |
| Hosted code agent (`agent.ts`, `code-agent.json`) | Typechecks and bundles against AI SDK 7; pipeline reworked for the hosted runtime limits (`loop` filter instead of `-loop`, TTF source + `fontfile=inputN`, per-shot render + merge under 1024-char args) and tested with a local mock MCP that simulates extensionless sources, no fonts and a rejected `-loop`; **not yet run on the live hosted runtime** |
| Real Pollinations demo runs (`demos/*/runs/pollinations/`) | **Demos 1, 2 and 3 ran for real on 2026-12-15 and all pass clean** (no open issues, no max retries) with Pollinations images, TTS, per-shot vision review and media upload. Demos 1 and 2 use no paid clips: demo 1 cost $0.00032 (1 iteration), demo 2 cost $0.00923 (3 iterations). Demo 3 uses one paid 5 s clip (`alibaba/wan-2.2-fast`): clean pass in 1 iteration, $0.00224443 for that run, $0.11366275 total including earlier paid-clip/prompt attempts (under the $0.15 cap). MP4 links and artifacts are in `runs/pollinations/`. See [Real Pollinations runs](#real-pollinations-runs) |
| Problems report | [`docs/problems-report.md`](docs/problems-report.md) + upstream issue [#22842](https://github.com/pollinations/pollinations/issues/22842) |

## Demos

Two full demos from two different prompts (narrative vs. science explainer),
plus an optional third demo for the generated-clip path. Each has its prompt,
storyboard, and a committed **credit-free self-test** run with the generated
FFmpeg command, log showing the review finding + fix, report and contact sheet.

| # | Prompt | Genre / path | Shots | Self-test result (mock, no credit) | Real Pollinations run |
|---|---|---|---|---|---|
| 01 | [The Last Light](demos/01-lighthouse-keeper/prompt.md) | Painterly story | 4 | 22.8 s, 1280x720, shot 1 luma 24.5 → `eq brightness +0.14` + regenerate → review OK · [artifacts](demos/01-lighthouse-keeper/runs/self-test-mock/) | **Run 2026-12-15**: clean pass in 1 iteration (per-shot vision review OK, 0 open issues), 21.0 s, 1280x720, $0.00032 · [MP4](https://media.pollinations.ai/6c99a35f-a9ac-4988-bf61-967bfb083c63) · [artifacts](demos/01-lighthouse-keeper/runs/pollinations/) |
| 02 | [Why Sunsets Burn Orange](demos/02-sunset-science/prompt.md) | Science explainer | 4 | 23.8 s, 1280x720, shot 1 luma 25.5 → `eq brightness +0.14` + regenerate → review OK · [artifacts](demos/02-sunset-science/runs/self-test-mock/) | **Run 2026-12-15**: clean pass in 3 iterations (reviewer flagged missing prism/spectrum in shot 1 → regenerated image twice → vision review OK, 0 open issues), 24.9 s, 1280x720, voice `shimmer` (`sage` was rejected by `openai/tts-1`), $0.00923 · [MP4](https://media.pollinations.ai/a729f80d-45d4-481d-8329-2b919e398887) · [artifacts](demos/02-sunset-science/runs/pollinations/) |
| 03 | [Neon Rain](demos/03-generated-clip-path/prompt.md) | Optional paid-clip path | 3 | 12.9 s, 1280x720, shot 2 is a clip; shot 1 luma 22.2 → fix → review OK · [artifacts](demos/03-generated-clip-path/runs/self-test-mock/) | **Run 2026-12-15**: clean pass in 1 iteration (per-shot vision review OK, 0 open issues), 12.42 s, 1280x720, shot 2 is a 5.03 s `alibaba/wan-2.2-fast` clip, $0.00224 for the clean run / $0.11366 total incl. paid-clip iterations · [MP4](https://media.pollinations.ai/da744a8c-7ad2-438c-8654-b4ac55899563) · [artifacts](demos/03-generated-clip-path/runs/pollinations/) |

- Each self-test folder contains `final.mp4`, `run-report.json`, `run.log`,
  `plan.json`, `ffmpeg-command.sh` and `review-sheet.png`. The mock self-test
  uses synthetic gradients and local TTS and is clearly labelled as such in the
  log and report; **it is not a Pollinations demonstration of image/voice
  quality**. Real runs write the same artifacts under `runs/pollinations/`
  with the uploaded MP4 link (`final.url` and `run-report.json` →
  `video.uploadUrl`), exact cost, plan, FFmpeg command, log and
  `review-sheet.png` (last iteration); `final.mp4`, `work/`, `assets/` and the
  intermediate `review/` frames stay local and are git-ignored, so the repo
  holds no real-run video binaries (only the small mock self-test MP4s are
  committed).
- **What the real vision review did (final design).** An earlier run with a
  single contact sheet and `openai/gpt-5.4-nano` was unreliable: the model read
  tiles as one composite image and flagged the intentional title card and
  captions. The review was reworked: each shot frame is uploaded and reviewed
  separately with `openai/gpt-6-luna` and `--json-response`, and the prompt
  declares the title card and captions as post-production overlays that are
  not part of the image (caption width, luma, streams, duration and resolution
  are checked deterministically on every iteration). Demo 1 passed on
  iteration 1. Demo 2 passed on iteration 3 after the reviewer found that the glass prism / rainbow spectrum was
  missing from shot 1; the engine regenerated that image twice and re-reviewed.
  Final `run-report.json` files have `review.ok: true`, 0 open issues and no
  `max retries` line. The contact sheet (`review-sheet.png`) is still written
  for people, not sent to the model. Details:
  [`docs/problems-report.md`](docs/problems-report.md#8-live-findings-from-the-real-demo-runs-2026-12-15).
- **Costs per run** live in `run-report.json` → `cost`. Mock self-tests:
  `$0.00` (`"mock provider: no Pollinations calls"`). Real runs on 2026-12-15:
  demos 1–2 used an old key without `account:usage`, so
  `polli usage --history --json` returned 403; the engine measured the drop in
  `key_budget` from `polli auth status` before and after each run instead
  (source is recorded in `cost.source`). Final clean runs: demo 1
  **$0.00032085**, demo 2 **$0.00923423** (together **$0.00955508**). The
  review rework session (vision probes, one discarded demo 2 attempt, both
  final runs) cost **$0.01978037**, below the $0.05 cap. Total spend on the old
  key across those sessions plus a blocked demo 3 attempt (image + voice only;
  paid clip refused) was **$0.07823025** (`key_budget` 14.626 → 14.54776975).
  After the paid-balance top-up, demo 3 ran with a new account key whose
  `polli usage --history --json` works: the clean pass cost **$0.00224443**
  (one new shot 1 image + 3 vision calls; paid clip, narration and shot 3
  image reused) and all demo 3 attempts together cost **$0.11366275**
  (including two $0.05 clip generations while fixing garbled neon lettering),
  under the $0.15 cap. Account balance went 2.275 → 2.16133725. The optional
  paid clip is not included in quest credit; check
  `polli gen video "<prompt>" --model alibaba/wan-2.2-fast --duration 5 --estimate`
  first, or reuse an existing clip with `--clip s2=<mp4|url>`. Video models
  need paid balance, not just key/quest budget.
- The review/fix loop is visible in every demo log:

  ```text
  [review] vision=checks iter 1: 1 issue(s)
  [review]   - shot 1 high dark_frame: Frame mean luma 24.5 is below 28; shot 1 is too dark to read. (fix: brighten this shot)
  [fix] regenerating image for shot 1
  [fix] iter 1 -> 2: shot 1: brighten (eq brightness +0.14, mock palette -> bright)
  [review] vision=checks iter 2: OK
  ```

During development the agent also found and fixed two real issues in its own
engine (captions were split at unbalanced positions and a conjunction word was
dropped; the mock-clip label was off), which are now covered by the demo runs.

## Install the skills bundle

The repo root is an Agent Skills bundle (`skills/<name>/SKILL.md`):

```bash
npx skills add Dolfijn004/video-director
```

Installs `video-director` (the director skill + engine), `polli`, `ffmpeg-skill`,
`hyperframes`, `hyperframes-cli`, `manim-composer` and
`manimce-best-practices`. Notes:

- `ffmpeg-skill`'s Python tools live in the repo root `scripts/`, `references/`
  and `templates/` (as upstream expects, two levels above the skill folder);
  `npx skills add` copies the skill folder, so for those scripts clone the repo
  instead: `git clone https://github.com/Dolfijn004/video-director`.
- The bundled upstream skills are copied **unmodified** from pinned commits;
  see [`docs/credits.md`](docs/credits.md) and `UPSTREAM.lock.json`.
  `manimgl-best-practices` (CC BY-NC-SA 4.0) and Remotion (AGPL-3.0) are not
  bundled.

## Run locally (Pollinations)

Requirements: Node 22+ (or Bun), FFmpeg 6.1+ (with `libx264`, `aac`, `zoompan`,
`xfade`, `ass`), optional ffprobe, and the polli CLI.

```bash
npm i -g @pollinations/cli@latest
polli auth login --no-browser        # or: polli auth login --with-token
polli auth status                    # confirm account + credits

# Demo 1 — story (4 shots, images + narration)
node skills/video-director/scripts/run.mjs \
  --storyboard demos/01-lighthouse-keeper/storyboard.json \
  --out demos/01-lighthouse-keeper/runs/pollinations \
  --provider polli --vision polli --upload

# Demo 2 — science explainer (4 shots)
node skills/video-director/scripts/run.mjs \
  --storyboard demos/02-sunset-science/storyboard.json \
  --out demos/02-sunset-science/runs/pollinations \
  --provider polli --vision polli --upload

# Demo 3 — optional generated-clip path (paid credit; check --estimate first)
node skills/video-director/scripts/run.mjs \
  --storyboard demos/03-generated-clip-path/storyboard.json \
  --out demos/03-generated-clip-path/runs/pollinations \
  --provider polli --vision polli --allow-paid --upload
```

Credit-free self-test (what CI runs, no key needed):

```bash
node skills/video-director/scripts/run.mjs \
  --storyboard demos/01-lighthouse-keeper/storyboard.json \
  --out /tmp/vd-selftest \
  --provider mock --vision checks
```

How it works: `skills/video-director/SKILL.md` is the director playbook;
`references/` has the full workflow, the visual-review contract, the exact
FFmpeg recipe and the storyboard JSON schema. The engine executes:

1. **Plan** — the storyboard defines shots, narration, captions, style, seed.
2. **Generate** — one image (`black-forest-labs/flux.1-schnell`) and one
   narration clip (`openai/tts-1`, voice `nova`/`shimmer`; the model accepts
   `nova`, `shimmer`, `echo`, `onyx`, `fable`, `alloy`) per shot via
   `polli gen image` / `polli gen audio`; optional video clip via
   `polli gen video` only with `--allow-paid` or `--clip`.
3. **Compose in code** — FFmpeg: 2x pre-scaled stills, Ken Burns `zoompan`,
   per-shot `eq` grade, chained `xfade`, ASS title + balanced two-line captions,
   narration mix (`adelay` + `amix` + `loudnorm`), H.264/AAC `+faststart`. The
   exact command is saved as `ffmpeg-command.sh`.
4. **Look** — one frame per shot plus a contact sheet for people; `--vision
   polli` uploads each shot frame separately and asks a vision model
   (`openai/gpt-6-luna`, `--json-response`) for strict JSON findings on that
   frame, with the title card and captions declared as intentional overlays
   (`--vision checks` runs deterministic checks: luma `< 28` dark, `> 236`
   blown out, caption width, streams, duration, resolution).
5. **Fix** — dark/blown exposure (`eq`), caption size/length, wrong/blank
   subject (revised prompt + new seed + regenerate), audio cut off (extend
   shot); re-render and re-review, up to `--max-retries` (default 2).
6. **Deliver** — `--upload` publishes `final.mp4` to `media.pollinations.ai`;
   `run-report.json` records models, iterations, findings, fixes and cost (from
   `polli usage --history`, or from the `key_budget` delta when the key lacks
   `account:usage`).

Other flags: `--voice`, `--image-model`, `--tts-model`, `--vision-model`,
`--resolution`, `--fps`, `--clip ID=PATH|URL`, `--allow-paid`, `--force`,
`--no-motion`, `--ffmpeg`. Run `--help` for the full list.

### Compositing skills in the bundle

The default engine uses its own FFmpeg recipe. The vendored skills cover the
other compositors named in the quest and can be combined with the same
storyboard by rendering their shot to MP4 and passing `--clip <shotId>=<file>`:

- **HyperFrames** (`hyperframes`, `hyperframes-cli`, Apache-2.0): HTML/CSS/JS
  compositions rendered to video — title sequences, animated explainers, launch
  films.
- **ManimCE** (`manim-composer`, `manimce-best-practices`, MIT): math/science
  explainer scenes (ManimGL is excluded: CC BY-NC-SA 4.0).
- **ffmpeg-skill** (MIT): local FFmpeg edit/QA toolchain — trim, join, reframe,
  captions, overlays, loudness checks, platform exports, `look.py` sheets.

## Hosted code agent

`code-agent.json` points Pollinations at this repo:

```json
{ "type": "code_agent", "repository": "https://github.com/Dolfijn004/video-director" }
```

`agent.ts` (single file, ~41 KiB, only imports `"ai"`) wraps the whole loop in
one deterministic `makeVideo({ prompt, shotCount?, aspect? })` tool:

- planner `openai/gpt-6-luna` writes a 3–4 shot JSON storyboard (built-in
  fallback if it fails);
- `pollinations` MCP `generateImage` (`black-forest-labs/flux.1-schnell`) and
  `generateAudio` (`openai/tts-1`, voice `nova`) per shot, parallel;
- `ffmpeg` MCP `runFfmpeg` builds the film in code in two stages that stay
  inside the hosted limits (1–1024 chars per arg, max 512 args, max 128
  sources, 110 s shared deadline): first each shot is rendered as a clip
  (scale/crop, `eq` grade, drawtext title + captions, audio padded and delayed,
  H.264/AAC), then the clips are merged with 0.5 s `xfade` + `acrossfade`
  (fallback: plain `concat`). `probeMedia` checks narration length;
- hosted quirks handled: stills are looped with the FFmpeg `loop` video filter
  (`loop=loop=-1:size=1:start=0,setpts=N/(fps*TB)`) instead of the rejected
  `-loop` input option (no `-loop` is emitted on the normal path); captions use a pinned
  DejaVu Sans TTF from raw.githubusercontent.com (it sends `Content-Length`) as
  an extra source and `fontfile=input2` (no `-i` for the font). If the font or
  drawtext step fails, the run retries without burned-in captions. Filter
  graphs that would exceed 1024 chars fall back to concat, and outbound calls
  are capped and logged against the platform's 64-call limit;
- contact sheet → vision model (`openai/gpt-5.4-nano`) reviews the frames
  against the shot plan → one fix round if needed (brightness, caption, or
  regenerate an image) → recompose → re-review;
- optional `visuals` MCP storyboard diagram and `computer` MCP run manifest
  (`assets publish`); the manifest lists every FFmpeg call;
- returns the MP4 link, shot list with image/narration URLs, review rounds,
  models, the full run log, and `ffmpegCalls`/`ffmpegCommands` (args, sources,
  output URL and shell-quoted command per `runFfmpeg` call). Exact dollar cost
  is not in the tool result; the Responses API result carries token usage
  (`input_tokens`, `output_tokens`, `total_tokens`, cached/reasoning details)
  and MCP/FFmpeg active time is billed separately to the caller's balance.

Models used are quest-credit-friendly; paid video/music models are never
used. The caller pays through the platform's outbound auth; no key is stored in
the repo. Local checks done: `tsc --noEmit` + Bun bundle against AI SDK 7, and
a mocked-MCP run that executed the same FFmpeg commands locally with the hosted
limits simulated (extensionless `inputN` sources, no system fonts, `-loop`
rejected, 1024-char arg check, one dark-frame fix round). The live host was not
exercised. See [`docs/architecture.md`](docs/architecture.md) for the flow and
fallbacks.

## Real Pollinations runs

**Run on 2026-12-15 (Windows, Node 26.13.1, polli CLI 0.1.116, FFmpeg 6.1.1
essentials from `ffmpeg-static`, no ffprobe).** The key was read from the
submitter's local key file into the `POLLINATIONS_API_KEY` environment
variable only; it is not stored in the repo, scripts, logs or reports. Demos 1
and 2 used images (`black-forest-labs/flux.1-schnell`), narration
(`openai/tts-1`), per-frame vision text (`openai/gpt-6-luna`) and `polli
upload`. Demo 3 added `--allow-paid` for one generated video clip
(`alibaba/wan-2.2-fast`, fixed 5 s, $0.05) in shot 2, using a new account key
with paid balance and `account:usage` after top-up.

Commands (exactly the two from [Run locally](#run-locally-pollinations)):

```bash
node skills/video-director/scripts/run.mjs \
  --storyboard demos/01-lighthouse-keeper/storyboard.json \
  --out demos/01-lighthouse-keeper/runs/pollinations \
  --provider polli --vision polli --upload
node skills/video-director/scripts/run.mjs \
  --storyboard demos/02-sunset-science/storyboard.json \
  --out demos/02-sunset-science/runs/pollinations \
  --provider polli --vision polli --upload
node skills/video-director/scripts/run.mjs \
  --storyboard demos/03-generated-clip-path/storyboard.json \
  --out demos/03-generated-clip-path/runs/pollinations \
  --provider polli --vision polli --allow-paid --upload
```

Results of the final runs (artifacts committed under
`demos/*/runs/pollinations/`):

| Demo | Video | MP4 link | Pollinations calls | Cost (pollen = USD) |
|---|---|---|---|---|
| 01 The Last Light | 21.0 s, 1280x720, 24 fps, 1.82 MB | <https://media.pollinations.ai/6c99a35f-a9ac-4988-bf61-967bfb083c63> | 4 images + 4 TTS (re-used cached prompts), 4 per-frame vision calls (1 iteration), 5 uploads | **$0.00032085** |
| 02 Why Sunsets Burn Orange | 24.9 s, 1280x720, 24 fps, 1.10 MB | <https://media.pollinations.ai/a729f80d-45d4-481d-8329-2b919e398887> | 4 new images (2 new-prompt shots + 2 shot-1 regenerations), 4 TTS, 12 per-frame vision calls (3 iterations), 13 uploads | **$0.00923423** |
| 03 Neon Rain | 12.42 s, 1280x720, 24 fps, 1.84 MB | <https://media.pollinations.ai/da744a8c-7ad2-438c-8654-b4ac55899563> | Clean run: 1 new image (shot 1), 3 per-frame vision calls + 3 frame uploads + 1 final upload (1 iteration); shot 2 is a reused 5.03 s `alibaba/wan-2.2-fast` clip (832x480, silent, $0.05 from an earlier attempt); 3 narration clips + shot 3 image reused | **$0.00224443** clean run; **$0.11366275** total incl. earlier attempts |

All three final runs pass clean: last iteration `review.ok: true`, 0 open
issues, no `max retries` in `run.log`. Demo 2 needed 3 iterations: the reviewer
flagged that shot 1 lacked a visible glass prism and rainbow spectrum, the
engine regenerated shot 1 with a new seed twice, and iteration 3 passed. Demo
2's image prompts for shots 1 and 2 were also rewritten to concrete visual
subjects (prism/rainbow; blue rays scattering from air molecules, red beam
straight) after the first real attempt showed that `flux.1-schnell` skipped
the abstract diagram details. Demo 3 passed on iteration 1 after prompt
rework: the reviewer flagged garbled neon lettering in shots 1 and 2; the
storyboard prompts were changed to blank, unlettered facades/light tubes and
the clip to a low tracking shot over puddles with no signage. The earlier demo
3 attempts cost two clip generations ($0.05 each); the clean run reused the
clean clip, narration and shot 3 image. The engine also fixed its cost lookup
(JSON-array history, UTC timestamps, 15 s window, balance-delta retry) and
restored `review-sheet.png` in real-run output. See the real-run findings in
the problems report.

Cost notes: image price confirmed with `polli gen image … --estimate` at
$0.002 per `flux.1-schnell` image; video price confirmed with
`polli gen video … --estimate` at $0.01/s × 5 s = $0.05 for
`alibaba/wan-2.2-fast`. The old key has no `account:usage` permission, so
per-request history was unavailable (403) and demos 1–2 costs are the measured
`key_budget` drop from `polli auth status`; final clean runs cost
**$0.00955508** together. The review rework session (manual vision probes, one
discarded demo 2 attempt with the old prompts, both final runs) cost
**$0.01978037**, below the $0.05 cap. Total across those old-key sessions plus
the blocked demo 3 attempt: **$0.07823025**; remaining old `key_budget`:
**$14.54776975**. Demo 3 ran with the new account key (account balance
$2.275): the clean pass cost **$0.00224443**, all demo 3 attempts
**$0.11366275** (under the $0.15 cap), remaining balance **$2.16133725**.
`run-report.json` for demo 3 has the exact usage items and balance.

What is really tested now: demos 1, 2 and 3 end-to-end in real mode (image +
voice generation, FFmpeg compose on Windows, per-shot vision review with
fix/regenerate/re-render loop ending in a clean pass, upload to
`media.pollinations.ai`, reports; demo 3 also the paid `alibaba/wan-2.2-fast`
clip path and its compositing/loop). See [what the vision review
did](#demos) and the [real-run
findings](docs/problems-report.md#8-live-findings-from-the-real-demo-runs-2026-12-15)
for details. Still not tested: the hosted code agent on the live platform, and
the Pollinations app-submission form/reward claim.

Still needs the submitter: register/run the hosted code agent with
`code-agent.json`, submit the app and claim the reward. The uploaded media
links expire after 30 days (see problems report); the `final.mp4` files stay
local and are git-ignored. Demo 3 is done with a paid clip; `--clip` remains
the free option. The new account key already has usage/profile permission;
the old key would need `account:usage` granted at
<https://enter.pollinations.ai> if it is reused.

## Repository layout

```text
agent.ts                         hosted Pollinations code agent (single file)
code-agent.json                  code_agent declaration for the repo
screenshot.png                   real demo 3 frames, 1280x720 app-submission screenshot
UPSTREAM.lock.json               pinned commits, tarball SHA-256s, licenses, exclusions
LICENSE                          MIT (own code); upstream licenses in third_party/LICENSES
skills/
  video-director/                director skill + SKILL.md + references + engine
    scripts/run.mjs              CLI: generate → compose → review → fix → report
    scripts/lib/                 storyboard, providers, compose, util
    references/                  workflow.md, visual-review.md, ffmpeg-recipes.md, schema
  polli/SKILL.md                 Pollinations polli skill (official, unchanged)
  hyperframes/, hyperframes-cli/ vendored upstream (Apache-2.0) [filled by CI]
  ffmpeg-skill/                  vendored upstream skill (MIT) [filled by CI]
  manim-composer/, manimce-best-practices/  vendored upstream (MIT) [filled by CI]
scripts/, references/, templates/  ffmpeg-skill root support folders [filled by CI]
third_party/LICENSES/            upstream license texts + polli notice
demos/01-lighthouse-keeper/      prompt.md, storyboard.json, runs/self-test-mock/, runs/pollinations/
demos/02-sunset-science/         prompt.md, storyboard.json, runs/self-test-mock/, runs/pollinations/
demos/03-generated-clip-path/    prompt.md, storyboard.json, runs/self-test-mock/, runs/pollinations/
docs/                            architecture.md, credits.md, problems-report.md
.github/scripts/vendor-upstream.sh   verify + vendor pinned upstream skills
.github/workflows/build.yml      vendor + credit-free self-tests + commit artifacts
```

The vendored upstream files and self-test artifacts are re-committed by the
`Vendor upstream + self-test` workflow on `main` whenever the engine,
`agent.ts`, the upstream lock or a demo storyboard changes (all steps green;
see the [Actions tab](https://github.com/Dolfijn004/video-director/actions));
the script can also be run locally with `bash .github/scripts/vendor-upstream.sh`.

## Credits

Upstream skills are credited to their authors and used unmodified:
[heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) (Apache-2.0),
[kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) (MIT),
[adithya-s-k/manim_skill](https://github.com/adithya-s-k/manim_skill) (MIT;
ManimGL CC BY-NC-SA excluded) and the official Pollinations `polli` skill.
Full table, commits, license texts and exclusions: [`docs/credits.md`](docs/credits.md).

## Problems report

Platform findings from building this (MCP `tools/list` needs a key, the
`mcp.tools` 16-call cap vs. undocumented direct `mcp()`, no repo skills/local
runner for hosted code agents, 30-day media retention, FFmpeg MCP 110 s
deadline, `pollinations-code` limits) are written up with reproductions and
suggested fixes in [`docs/problems-report.md`](docs/problems-report.md) and
filed as [pollinations/pollinations#22842](https://github.com/pollinations/pollinations/issues/22842).
