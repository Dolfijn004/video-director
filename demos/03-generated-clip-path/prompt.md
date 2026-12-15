# Demo 3 — Neon Rain (optional generated-clip path)

**Prompt given to the director:**

> Make a 15-second atmospheric trailer called "Neon Rain" with 3 shots. Keep shots 1 and 3 as generated images with narration, and use one generated video clip for the middle shot to demonstrate the optional paid clip path.

**Why this demo:** the default quest-credit path only uses images and narration. This demo shows the **optional generated-clip path** in code: shot 2 carries `clipPrompt` + `clipModel`, the engine calls `polli gen video` (paid credit) for it, and the compositor cuts the clip in place of the still image, keeps the narration, trims/loops it to the shot duration and keeps the same captions and transition chain.

- Paid video models need paid balance (not quest credit). Check with `polli gen video "<prompt>" --model alibaba/wan-2.2-fast --duration 5 --estimate` before generating.
- You can also inject an existing clip into any storyboard without paying again:
  `--clip s2=path/to/clip.mp4` (or an `https://` URL).
- The credit-free mock self-test exercises the same clip branch with a synthetic moving clip.

**Storyboard:** [`storyboard.json`](storyboard.json)

## Run (paid clip)

```bash
polli auth status || polli auth login --no-browser

# from the repository root
node skills/video-director/scripts/run.mjs \
  --storyboard demos/03-generated-clip-path/storyboard.json \
  --out demos/03-generated-clip-path/runs/pollinations \
  --provider polli --vision polli --allow-paid --upload
```

## Real run (2026-12-15)

- Video (12.42 s, 1280x720, 24 fps, 1.84 MB): <https://media.pollinations.ai/da744a8c-7ad2-438c-8654-b4ac55899563>
- Clean pass: iteration 1, review OK for all 3 shots (0 open issues, no max retries).
- Shot 2 clip: `alibaba/wan-2.2-fast`, fixed 5.03 s, 832x480 silent, $0.05, composited into 5 s.
- Clean-run cost: $0.00224443 (shot 1 image + 3 vision calls; paid clip, shot 3 image and narration reused). Total demo 3 spend across attempts incl. two clip generations: $0.11366275 (under the $0.15 cap).
- Artifacts: [`runs/pollinations/`](runs/pollinations/) (`final.url`, `plan.json`, `ffmpeg-command.sh`, `run.log`, `run-report.json`, `review-sheet.png`).

## Self-test (no credit)

```bash
node skills/video-director/scripts/run.mjs \
  --storyboard demos/03-generated-clip-path/storyboard.json \
  --out demos/03-generated-clip-path/runs/self-test-mock \
  --provider mock --vision checks
```

See [`runs/self-test-mock/`](runs/self-test-mock/) for the committed output of that command.
