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

## Self-test (no credit)

```bash
node skills/video-director/scripts/run.mjs \
  --storyboard demos/03-generated-clip-path/storyboard.json \
  --out demos/03-generated-clip-path/runs/self-test-mock \
  --provider mock --vision checks
```

See [`runs/self-test-mock/`](runs/self-test-mock/) for the committed output of that command.
