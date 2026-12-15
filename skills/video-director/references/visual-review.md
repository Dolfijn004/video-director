# Visual review reference

The reviewer is the director's eyes. Every render is checked; if it finds a
serious issue, the engine applies a fix, re-renders and checks again.

## What the reviewer sees

1. One frame per shot at the midpoint of its visible window
   (`review/iter-N/frame-1.png` …), extracted with FFmpeg at 640px wide. This
   is what the vision model receives: one frame per call.
2. A contact sheet tiled in reading order (`review/iter-N/sheet.png`, 2×2 for
   4 shots, 3 columns max, 480px tiles) for people and the committed
   `review-sheet.png`; it is not sent to the vision model.
3. For each shot, a per-shot prompt with `title`, intended `imagePrompt` and
   the caption text during that shot (context only; the title card and
   captions are declared intentional post-production overlays to ignore, so
   the reviewer judges only the underlying picture).

## Vision review (`--vision polli`)

`lib/providers.mjs` (`PolliProvider.review`) uploads each frame with
`polli upload <frame.png>` and calls, once per shot:

```bash
polli gen text "<per-shot review prompt>" \
  --model openai/gpt-6-luna \
  --image <public frame URL> \
  --json-response \
  --no-stream
```

Why per frame and `gpt-6-luna`: a single contact sheet and
`openai/gpt-5.4-nano` misread tiles as one composite image and flagged the
intentional title card and captions even when told not to. `gpt-6-luna`
follows the "overlays are added in post-production, ignore them" instruction
and is cheap on images (about $0.00008 per call in the real runs).

The prompt is built in `run.mjs` (`buildReviewPrompt(plan, shotIndex)`).
Required reply: **only** JSON (markdown fences are tolerated by the parser):

```json
{
  "ok": true,
  "summary": "one sentence",
  "issues": [
    {
      "type": "dark_frame|blown_out|wrong_subject|blank_frame|other",
      "severity": "high|medium|low",
      "finding": "what is wrong",
      "fix": "short concrete fix"
    }
  ]
}
```

The engine sets `shot` from the frame index and merges the per-shot issues.
Checks requested from the model (only clear defects, not style preferences):

1. The frame is blank, black or too dark to read, or blown out.
2. The main subject is missing or clearly wrong for this shot.
3. The generated artwork itself contains garbled text.

Captions are declared out of scope for the reviewer (overlays are intentional,
caption chunks are timed per shot); caption width, luma, streams, duration and
resolution are checked deterministically on every iteration and merged into the
same review.

Rules:

- `ok` is forced to `false` when any issue has severity `high` or `medium`;
  `low` issues are recorded but do not trigger a fix.
- A non-JSON reply or a failed vision call for one frame falls back to the
  deterministic checks for that shot and records `note` in `review.json` (the
  log says which shot). The deterministic checks also run for every frame
  regardless of the vision reply. It never silently passes without a look.
- Polli CLI accepts only public HTTPS image URLs for `--image`, hence the
  upload step. Uploaded frames live on `media.pollinations.ai`.

## Deterministic review (`--vision checks`)

Used by default with `--provider mock` and as the fallback for vision failures.
Implemented in `lib/compose.mjs` (`runChecks`, `probeOutput`):

| Check | Trigger | Severity | Fix requested |
|---|---|---|---|
| missing video/audio stream | FFmpeg probe of final MP4 | high | re-render / verify voice + mix |
| wrong resolution | output size ≠ storyboard/override | medium | check scale filters |
| duration mismatch | `|probed − planned| > 0.6s` | medium | check `-t` and xfade offsets |
| `dark_frame` | frame mean luma `< 28` (0–255, BT.601) | high | brighten this shot |
| `blown_out` | frame mean luma `> 236` | medium | reduce brightness for this shot |
| `caption_too_long` | any ASS line longer than `maxCharsPerLine + 2` | medium | shorten caption |
| `empty_output` | MP4 missing or `< 10 KB` | high | re-render |

The mean luma is computed from the extracted 640px frame with FFmpeg's
`signalstats` (`YAVG`). Pass condition: no issue with severity other than
`low`.

## Fix handlers (`run.mjs`)

For each serious issue, the handler is chosen from the combined lowercased
`type + fix + finding` text, in this order:

| Match | State change | Next iteration |
|---|---|---|
| `dark_frame`, `too dark`, `underexposed`, `underlit`, `brighten`, `exposure` | `grade[i].brightness += 0.14` (max 0.35), contrast ≥ 1; in mock also regenerate the image with a bright palette | re-render (and regenerate image in mock) |
| `blown`, `overexposed`, `too bright` | `grade[i] = { brightness: -0.10, contrast: 0.98 }` | re-render |
| `small`/`legib`/`readab`/`faint`/`hard to read` + `caption`/`subtitle` | caption font +12% (cap 8.5% of height); "legible signage" issues do not match | re-render |
| `caption`/`subtitle`/`overlap` + cut/overflow/long/outside/off | only shorten the caption to 8 words (then 5) when the line is truly too long (`caption_too_long` or "too long"/"overflow"/"exceed"); otherwise just reduce font by 10% (floor 2.8% of height) | re-render |
| `audio`, `silent`, `narration`, `ends early`, `cut off` | extend that shot by 1.2s | re-render |
| `wrong`, `subject`, `off-topic`, `blank`, `missing`, `garbled`, `typo`, `artifact` | append fix text to the shot's `imagePrompt`, change seed (+100 + iteration), regenerate the image; for a paid clip shot the issue is recorded (clips are not regenerated automatically because they cost credit) | re-render + regenerate |
| anything else | recorded as "no automatic handler" | loop stops when no automatic fix was applied |

After applying fixes the loop re-renders, probes, re-extracts frames and
re-reviews. It stops on `ok`, on no serious issues, or at `--max-retries`
(default 2; max 4), in which case open issues stay in the report.

## Self-test proof

The mock provider gives shot 1 a deliberately dark gradient, so each committed
self-test (`demos/*/runs/self-test-mock/`) shows:

```
[review] vision=checks iter 1: 1 issue(s)
[review]   - shot 1 high dark_frame: Frame mean luma is below 28; ...
[fix] regenerating image for shot 1
[fix] iter 1 -> 2: shot 1: brighten (eq brightness +0.14, mock palette -> bright)
[review] vision=checks iter 2: OK
```

This is a real problem found in the engine's own output and fixed by the agent
— in the mock path the deterministic checks play the reviewer's role and use
zero Pollinations credit.

## Reading results honestly

- A mock self-test proves the pipeline, FFmpeg code and fix loop; it does not
  prove Pollinations image/voice quality or the vision model's live judgement.
- In a real run, quote the vision model's `finding`, the applied fix and the
  second review result from `run-report.json` / `run.log`.
- If the final iteration still lists serious issues (retry limit reached), say
  so and show the open issues instead of calling the video finished.
