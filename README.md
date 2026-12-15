# Video Director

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
| Hosted code agent (`agent.ts`, `code-agent.json`) | Typechecks and bundles against AI SDK 7; pipeline tested locally with a mocked MCP that runs the same FFmpeg graph; **not yet run on the live hosted runtime** |
| Real Pollinations demo runs (`demos/*/runs/pollinations/`) | **Demos 1 and 2 ran for real on 2026-12-15** with Pollinations images, TTS, vision review and media upload (no paid clips): demo 1 cost $0.0076, demo 2 cost $0.0056; MP4 links and artifacts are in `runs/pollinations/`. Demo 3 (paid clip path) was not run. See [Real Pollinations runs](#real-pollinations-runs) |
| Problems report | [`docs/problems-report.md`](docs/problems-report.md) + upstream issue [#22842](https://github.com/pollinations/pollinations/issues/22842) |

## Demos

Two full demos from two different prompts (narrative vs. science explainer),
plus an optional third demo for the generated-clip path. Each has its prompt,
storyboard, and a committed **credit-free self-test** run with the generated
FFmpeg command, log showing the review finding + fix, report and contact sheet.

| # | Prompt | Genre / path | Shots | Self-test result (mock, no credit) | Real Pollinations run |
|---|---|---|---|---|---|
| 01 | [The Last Light](demos/01-lighthouse-keeper/prompt.md) | Painterly story | 4 | 22.8 s, 1280x720, shot 1 luma 24.5 → `eq brightness +0.14` + regenerate → review OK · [artifacts](demos/01-lighthouse-keeper/runs/self-test-mock/) | **Run 2026-12-15**: 21.0 s, 1280x720, 3 render iterations (3 images regenerated, 7 generations total; 3 open issues logged at max retries), $0.0076 · [MP4](https://media.pollinations.ai/b133f2ba-d2ef-4118-bb60-00890b0050c6) · [artifacts](demos/01-lighthouse-keeper/runs/pollinations/) |
| 02 | [Why Sunsets Burn Orange](demos/02-sunset-science/prompt.md) | Science explainer | 4 | 23.8 s, 1280x720, shot 1 luma 25.4 → `eq brightness +0.14` + regenerate → review OK · [artifacts](demos/02-sunset-science/runs/self-test-mock/) | **Run 2026-12-15**: 24.9 s, 1280x720, voice `shimmer` (`sage` was rejected by `openai/tts-1`), 3 render iterations (2 images regenerated; iteration 3 vision reply was not JSON → deterministic checks OK), $0.0056 · [MP4](https://media.pollinations.ai/699c11c6-c83f-4333-b1ef-759c2e17c150) · [artifacts](demos/02-sunset-science/runs/pollinations/) |
| 03 | [Neon Rain](demos/03-generated-clip-path/prompt.md) | Optional paid-clip path | 3 | 12.9 s, 1280x720, shot 2 is a clip; shot 1 luma 22.2 → fix → review OK · [artifacts](demos/03-generated-clip-path/runs/self-test-mock/) | **Not run** (needs a paid video clip or `--clip id=<local mp4|url>`; no paid credit was spent) |

- Each self-test folder contains `final.mp4`, `run-report.json`, `run.log`,
  `plan.json`, `ffmpeg-command.sh` and `review-sheet.png`. The mock self-test
  uses synthetic gradients and local TTS and is clearly labelled as such in the
  log and report; **it is not a Pollinations demonstration of image/voice
  quality**. Real runs write the same artifacts under `runs/pollinations/`
  with the uploaded MP4 link (`final.url` and `run-report.json` →
  `video.uploadUrl`), exact cost, plan, FFmpeg command, log and
  `review-sheet.png` (last iteration); `final.mp4`, `work/`, `assets/` and the
  intermediate `review/` frames stay local and are git-ignored so the repo
  holds no video binaries.
- **What the real vision review did (honest result).** Both runs used
  `--vision polli` (`openai/gpt-5.4-nano` on the contact sheet). It returned
  parseable JSON with findings, the engine regenerated 2 images per demo and
  re-rendered 3 iterations, but the reviewer misread tiles as composites,
  flagged the intentional title card, and once (demo 2, iteration 3) answered
  in prose instead of JSON, so deterministic checks were used for that
  iteration. Both runs stopped at max retries with open issues recorded in
  `run-report.json`; nothing was hidden or hand-edited. Details and the engine
  fixes this triggered are in
  [`docs/problems-report.md`](docs/problems-report.md#8-live-findings-from-the-real-demo-runs-2026-12-15).
- **Costs per run** live in `run-report.json` → `cost`. Mock self-tests:
  `$0.00` (`"mock provider: no Pollinations calls"`). Real runs on 2026-12-15
  used a key without `account:usage`, so `polli usage --history --json`
  returned 403; the engine measured the drop in `key_budget` from
  `polli auth status` before and after each run instead (source is recorded in
  `cost.source`). Final runs: demo 1 **$0.00763587**, demo 2 **$0.00561146**.
  Total spend on the key across all attempts (first runs, one failed voice
  call, the final runs and a few manual vision probes): **$0.05568488**
  (`key_budget` 14.626 → 14.57031512). The optional paid clip
  in demo 3 is not included in quest credit; check
  `polli gen video "<prompt>" --model alibaba/wan-2.2-fast --duration 5 --estimate`
  first, or reuse an existing clip with `--clip s2=<mp4|url>`.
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
4. **Look** — one frame per shot + contact sheet; `--vision polli` uploads the
   sheet and asks a vision model (`openai/gpt-5.4-nano`) for strict JSON
   findings; `--vision checks` runs deterministic checks (luma `< 28` dark,
   `> 236` blown out, caption width, streams, duration, resolution).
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

`agent.ts` (single file, ~32 KiB, only imports `"ai"`) wraps the whole loop in
one deterministic `makeVideo({ prompt, shotCount?, aspect? })` tool:

- planner `openai/gpt-6-luna` writes a 3–4 shot JSON storyboard (built-in
  fallback if it fails);
- `pollinations` MCP `generateImage` (`black-forest-labs/flux.1-schnell`) and
  `generateAudio` (`openai/tts-1`, voice `nova`) per shot, parallel;
- `ffmpeg` MCP `runFfmpeg` builds the film in code (scale/crop, drawtext title +
  captions, 0.5 s xfade, audio adelay/amix, H.264/AAC); `probeMedia` checks
  narration length and the final file;
- contact sheet → vision model (`openai/gpt-5.4-nano`) reviews the frames
  against the shot plan → one fix round if needed (brightness, caption, or
  regenerate an image) → recompose → re-review;
- optional `visuals` MCP storyboard diagram and `computer` MCP run manifest
  (`assets publish`);
- returns the MP4 link, shot list with image/narration URLs, review rounds,
  models and the full run log.

Models used are quest-credit-friendly; paid video/music models are never
used. The caller pays through the platform's outbound auth; no key is stored in
the repo. Local checks done: `tsc --noEmit` + Bun bundle against AI SDK 7, and
a mocked-MCP run that executed the same FFmpeg filter graph locally (including
a dark-frame fix round). The live host was not exercised. See
[`docs/architecture.md`](docs/architecture.md) for the flow and fallbacks.

## Real Pollinations runs

**Run on 2026-12-15 (Windows, Node 26.13.1, polli CLI 0.1.116, FFmpeg 6.1.1
essesentials from `ffmpeg-static`, no ffprobe).** The key was read from Jason's
local key file into the `POLLINATIONS_API_KEY` environment variable only; it is
not stored in the repo, scripts, logs or reports. No `--allow-paid`, no video
clips: only images (`black-forest-labs/flux.1-schnell`), narration
(`openai/tts-1`), vision text (`openai/gpt-5.4-nano`) and `polli upload`.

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
```

Results of the final runs (artifacts committed under
`demos/*/runs/pollinations/`):

| Demo | Video | MP4 link | Pollinations calls | Cost (pollen = USD) |
|---|---|---|---|---|
| 01 The Last Light | 21.0 s, 1280x720, 24 fps, 1.81 MB | <https://media.pollinations.ai/b133f2ba-d2ef-4118-bb60-00890b0050c6> | 7 image generations (4 cached re-use + 3 regenerated), 4 TTS, 3 vision text, 4 uploads | **$0.00763587** |
| 02 Why Sunsets Burn Orange | 24.9 s, 1280x720, 24 fps, 1.06 MB | <https://media.pollinations.ai/699c11c6-c83f-4333-b1ef-759c2e17c150> | 6 image generations (4 cached re-use + 2 regenerated), 4 TTS, 3 vision text (1 non-JSON fallback), 4 uploads | **$0.00561146** |

Cost notes: image price confirmed with `polli gen image … --estimate` at
$0.002 per `flux.1-schnell` image. The key has no `account:usage` permission,
so per-request history was unavailable (403); costs are the measured
`key_budget` drop from `polli auth status`. Total spend across the whole
session including earlier attempts (first demo 1 run, the failed demo 2 voice
attempt, final runs and three manual vision probes): **$0.05568488**; remaining
`key_budget` after the runs: **$14.57031512**. Both runs took about 1 minute.

What is really tested now: demos 1 and 2 end-to-end in real mode (image + voice
generation, FFmpeg compose on Windows, contact-sheet vision review with
fix/regenerate/re-render loop, upload to `media.pollinations.ai`, reports). See
[what the vision review did](#demos) and the
[real-run findings](docs/problems-report.md#8-live-findings-from-the-real-demo-runs-2026-12-15)
for its limitations. Still not tested: demo 3 (paid clip path), the hosted code
agent on the live platform, and the Pollinations app-submission form/reward
claim.

Still needs Jason (all optional for the quest): register/run the hosted code
agent with `code-agent.json`, submit the app and claim the reward, and — only
if wanted — run demo 3 with paid credit or `--clip`. The uploaded media links
expire after 30 days (see problems report); the `final.mp4` files stay local
and are git-ignored. Grant the key `account:usage` at
<https://enter.pollinations.ai> if per-request usage history is wanted.

## Repository layout

```text
agent.ts                         hosted Pollinations code agent (single file)
code-agent.json                  code_agent declaration for the repo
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
demos/03-generated-clip-path/    prompt.md, storyboard.json, runs/self-test-mock/
docs/                            architecture.md, credits.md, problems-report.md
.github/scripts/vendor-upstream.sh   verify + vendor pinned upstream skills
.github/workflows/build.yml      vendor + credit-free self-tests + commit artifacts
```

The vendored upstream files and self-test artifacts were committed by the
`Vendor upstream + self-test` workflow on `main` (run
[49479672967](https://github.com/Dolfijn004/video-director/actions/runs/49479672967),
commit `f47b589`, all steps green); the script can also be run locally with
`bash .github/scripts/vendor-upstream.sh`.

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
