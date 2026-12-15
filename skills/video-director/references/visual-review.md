# Visual review reference

The reviewer is the director's eyes. Every render is checked; if it finds a
serious issue, the engine applies a fix, re-renders and checks again.

## What the reviewer sees

1. One frame per shot at the midpoint of its visible window
   (`review/iter-N/frame-1.png` …), extracted with FFmpeg at 640px wide.
2. A contact sheet tiled in reading order (`review/iter-N/sheet.png`,
   3 columns max, 480px tiles) — this is what the vision model receives.
3. For the vision model, the shot list with `title`, intended `imagePrompt`
   and `caption` so it can judge whether each frame matches the plan.

## Vision review (`--vision polli`)

`lib/providers.mjs` (`PolliProvider.review`) uploads the contact sheet with
`polli upload <sheet.png>` and calls:

```bash
polli gen text "<review prompt>" \
  --model openai/gpt-5.4-nano \
  --image <public sheet URL> \
  --no-stream
```

The prompt is built in `run.mjs` (`buildReviewPrompt`). Required reply: **only**
JSON (markdown fences are tolerated by the parser):

```json
{
  "ok": true,
  "summary": "one sentence",
  "issues": [
    {
      "shot": 1,
      "type": "dark_frame|caption_cut_off|text_too_small|wrong_subject|blank_frame|other",
      "severity": "high|medium|low",
      "finding": "what is wrong",
      "fix": "short concrete fix"
    }
  ]
}
```

Checks requested from the model:

1. Not blank, black, or too dark to read; no blown-out frames.
2. The main subject matches the shot's intent; nothing garbled or wrong.
3. Captions (if present) are complete, legible, not cut off, not overlapping.
4. No baked-in gibberish text that hurts the shot.
5. Each frame looks like a finished, coherent shot.

Rules:

- `ok` is forced to `false` when any issue has severity `high` or `medium`;
  `low` issues are recorded but do not trigger a fix.
- Non-JSON reply or a failed vision call falls back to the deterministic
  checks for that iteration and records `note` in `review.json` (the log says
  why). It never silently passes without a look.
- Polli CLI accepts only public HTTPS image URLs for `--image`, hence the
  upload step. Uploaded review sheets live on `media.pollinations.ai`.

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
| `dark`, `exposure`, `brighten`, `underlit` | `grade[i].brightness += 0.14` (max 0.35), contrast ≥ 1; in mock also regenerate the image with a bright palette | re-render (and regenerate image in mock) |
| `blown`, `overexposed`, `too bright` | `grade[i] = { brightness: -0.10, contrast: 0.98 }` | re-render |
| `small`/`legib`/`readab` + `text`/`caption`/`title` | caption font +12% (cap 8.5% of height) | re-render |
| `caption`/`subtitle`/`overlap` + cut/overflow/long/outside/off | shorten that caption to 8 words (then 5) and reduce font by 10% (floor 2.8% of height) | re-render |
| `audio`, `silent`, `narration`, `ends early`, `cut off` | extend that shot by 1.2s | re-render |
| `wrong`, `subject`, `off-topic`, `blank`, `missing`, `garbled`, `typo`, `artifact` | append fix text to the shot's `imagePrompt`, change seed (+100 + iteration), regenerate the image | re-render + regenerate |
| anything else | recorded as "no automatic handler" | loop stops when all remaining issues are unhandled |

After applying fixes the loop re-renders, probes, re-extracts frames and
re-reviews. It stops on `ok`, on no serious issues, or at `--max-retries`
(default 2; max 4), in which case open issues stay in the report.

## Self-test proof

The mock provider gives shot 1 a deliberately dark gradient, so each committed
self-test (`demos/*/runs/self-test-mock/`) shows:

```
[review] vision=checks iter 1: 1 issue(s)
[review]   - shot 1 high dark_frame: Frame mean luma 23.7 is below 28; ...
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
