---
name: video-director
description: >-
  Plan, generate, compose and visually review a multi-shot MP4 video from a
  prompt. Turns the prompt into a storyboard, generates one image and one
  narration clip per shot with Pollinations (polli skill / polli CLI), writes
  and runs the FFmpeg composite in code (Ken Burns, crossfades, title,
  captions, audio mix), inspects the frames with a vision model, fixes issues
  and delivers an MP4 plus a run report with costs. Use for a short film,
  explainer, trailer, story or any multi-shot video made from a prompt, or to
  review and repair an existing Video Director run.
license: MIT
---

# Video Director

You are the director. This skill gives you a **working engine** for the whole
loop of Pollinations quest #22497: **plan → generate → compose in code → look →
fix → deliver**. The engine is plain ESM with zero npm dependencies, so it runs
on Node 22+ or Bun and drives FFmpeg directly.

The `polli` skill (`../polli/SKILL.md`) owns the Pollinations calls: images,
narration, optional paid clips, uploads, usage/costs. This skill owns the
storyboard, the generated FFmpeg code, the reviews and the fix loop.

## Cost rule (read first)

- Only spend credit you actually have. Run `polli auth status` first.
- The default path uses **images + narration only** (quest-credit friendly):
  `black-forest-labs/flux.1-schnell` + `openai/tts-1`, and
  `openai/gpt-6-luna` for per-shot vision review.
- Video clip generation (`shot.clipPrompt`) needs **paid balance** (paid-only
  video models cannot spend key/quest budget). The engine refuses it unless
  you pass `--allow-paid`. Check `polli gen video ... --estimate` first, or
  skip the cost with `--clip s2=<local.mp4|https-url>`.
- No credit or no key? Use the **mock provider** (`--provider mock --vision checks`):
  synthetic images + local TTS + deterministic checks, zero Pollinations calls.
  Never report a mock run as a Pollinations run.

## When to use

Use when the user asks for a video with more than one shot, or supplies a
storyboard/prompt for one. Do not use for a single still image (just use
`polli gen image`) or a pure edit of existing footage (use the bundled
`ffmpeg-skill`).

## Workflow

### 1. Storyboard

Write a storyboard JSON (schema: [`references/storyboard.schema.json`](references/storyboard.schema.json)).
For a prompt, plan 3–4 shots with one idea each, a consistent style across
`imagePrompt`s, and one spoken sentence per shot (10–18 words). No baked-in
text in image prompts. Run folders in this repo follow
`demos/<name>/{prompt.md,storyboard.json}`; copy one of the demo storyboards as
a starting point.

### 2. Generate, compose, review, fix

From the repository root:

```bash
# one-time
npm i -g @pollinations/cli@latest
polli auth login --no-browser            # or: polli auth login --with-token
polli auth status                        # shows account + credits

# real run (images + narration, vision review, upload final MP4)
node skills/video-director/scripts/run.mjs \
  --storyboard demos/01-lighthouse-keeper/storyboard.json \
  --out demos/01-lighthouse-keeper/runs/pollinations \
  --provider polli --vision polli --upload
```

```bash
# credit-free self-test (synthetic images, local TTS, deterministic checks)
node skills/video-director/scripts/run.mjs \
  --storyboard demos/01-lighthouse-keeper/storyboard.json \
  --out /tmp/vd-selftest \
  --provider mock --vision checks
```

The engine does all of this without further prompting:

1. probes each narration, computes shot durations and the xfade timeline;
2. writes the ASS caption/title file and the FFmpeg filter graph in code
   (Ken Burns zoom, per-shot grade, crossfades, captions, audio mix + loudnorm);
3. renders `final.mp4` and saves the exact generated command as `ffmpeg-command.sh`;
4. extracts one frame per shot and a contact sheet (for people), then **looks**:
   sends each shot frame separately to the vision model with overlays out of
   scope (or runs deterministic checks with `--vision checks`);
5. applies fixes (brighten/lower exposure, shorten/reduce captions, regenerate
   images, extend a shot) and re-renders, up to `--max-retries` (default 2);
6. uploads the MP4 when `--upload` is set, writes `review-sheet.png` for the
   final iteration, reads costs from `polli usage --history --json` (or the
   `key_budget`/account `pollen` balance delta from `polli auth status` when
   history is unavailable), and writes `run-report.json`.

### 3. Read the review yourself

After the run, open `review/iter-*/sheet.png` (or `review-sheet.png` at the
run root and in the committed self-tests) and `run.log`. Summarize for the user: title, shot count,
duration/resolution, what review found, what was fixed, final link and exact
cost. Do not claim a fix that is not in the log. Review contract and fix
handlers: [`references/visual-review.md`](references/visual-review.md).

### 4. Deliver

- `final.mp4` + uploaded URL (`final.url`, when `--upload` was used);
- `run-report.json` (models, iterations, reviews, fixes, cost)
  and `run.log` (proof that a problem was found and fixed);
- `plan.json`, `ffmpeg-command.sh` (the generated code), `review/iter-*/`;
- for demos, put the prompt, storyboard and run artifacts under `demos/<name>/`.

### 5. Optional generated-clip path

A shot with `clipPrompt` (and optionally `clipModel`) uses `polli gen video`
instead of an image; its narration stays. Needs `--allow-paid`.
You can also reuse an existing clip for any shot without paying again:
`--clip s2=path/to/clip.mp4` (or an `https://` URL). See demo 3.

## Compositing options (bundled skills)

The default engine above is a deterministic FFmpeg compositor. Three upstream
skills in this bundle are vendored **unmodified** and credited in
[`docs/credits.md`](../../docs/credits.md); use them when the job calls for them:

| Skill | Use it for | How it fits |
|---|---|---|
| `ffmpeg-skill` (MIT, scripts at repo root) | edit/trim/reframe/caption/overlay/loudness checks on existing files; `look.py` sheets; platform exports | call its scripts from a clone; requires Python 3.10+ and FFmpeg 6.1+ |
| `hyperframes` + `hyperframes-cli` (Apache-2.0) | HTML/CSS/JS animated short films, title sequences, launch films, captioned explainers | render its composition to an MP4, then use it as a shot via `--clip <shotId>=<clip.mp4>` or compose separately |
| `manim-composer` + `manimce-best-practices` (MIT) | math/science/technical explanation shots (Manim Community) | render the Manim scene to MP4, then use `--clip <shotId>=<scene.mp4>` in the storyboard (needs ManimCE installed) |

`manimgl-best-practices` is **not** bundled: it is CC BY-NC-SA 4.0 (non-commercial,
share-alike). Remotion is not used or bundled (AGPL-3.0). Do not edit vendored
upstream files; `UPSTREAM.lock.json` pins commits and checksums and
`.github/scripts/vendor-upstream.sh` re-vendors them byte-identically.

> Full `ffmpeg-skill` support folders (`scripts/`, `references/`, `templates/`)
> live at the repository root, two levels above `skills/ffmpeg-skill/`, as
> upstream expects. `npx skills add` copies the skill folders; for the
> ffmpeg-skill Python scripts, clone the repository instead.

## Hosted code agent (no local install)

`agent.ts` + `code-agent.json` at the repo root are the hosted Pollinations
code-agent version of the same loop: one `makeVideo` tool, direct `mcp()` calls
to `pollinations`, `ffmpeg`, `computer` and `visuals`, vision review via
`model()`, and published links. Details and limits: [`references/workflow.md`](references/workflow.md#hosted-code-agent).

## Hard rules

- Never invent a Pollinations output, URL or cost. If a run fails, report the
  failing step and the `run.log` tail.
- Keep the visual review loop honest: only fix what the log shows, and re-render
  and re-review after every fix.
- Do not commit generated Pollinations media into git; link to
  `media.pollinations.ai` (uploads live there). Self-test mock MP4s are small
  and clearly labelled.
- Never put API keys or `.env` files in a prompt, log, storyboard or commit.

## References

| File | Read when |
|---|---|
| [`references/workflow.md`](references/workflow.md) | full storyboard/CLI reference, outputs, fix handlers, hosted agent details, CI |
| [`references/visual-review.md`](references/visual-review.md) | review prompt/JSON contract, deterministic checks, thresholds, fix mapping |
| [`references/ffmpeg-recipes.md`](references/ffmpeg-recipes.md) | the exact FFmpeg recipe, quoting rules, hosting limits and fallbacks |
| [`references/storyboard.schema.json`](references/storyboard.schema.json) | machine-readable storyboard schema |
