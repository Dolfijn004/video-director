# Demo 1 — The Last Light (story / narrative)

**Prompt given to the director:**

> Make a 24-second cinematic mini-story called "The Last Light". At night a storm hits a rocky coast. An old lighthouse keeper climbs the tower and keeps the lamp burning so a fishing boat finds its way home. Warm painterly storybook look, 4 shots, English narration, captions, and gentle fade transitions.

**Why this demo:** it shows the default quest-credit path: four generated images, four narration clips with `openai/tts-1`, code-based compositing with Ken Burns motion, crossfades, title card and burned-in captions, then a visual review and fix loop.

**Storyboard:** [`storyboard.json`](storyboard.json)

## Run

```bash
# one-time
npm i -g @pollinations/cli@latest
polli auth login --no-browser        # or: polli auth login --with-token
# local tools: Node 22+ (or Bun) and FFmpeg

# from the repository root
node skills/video-director/scripts/run.mjs \
  --storyboard demos/01-lighthouse-keeper/storyboard.json \
  --out demos/01-lighthouse-keeper/runs/pollinations \
  --provider polli --vision polli --upload
```

The run directory gets `final.mp4`, `final.url`, `run.log`, `run-report.json`, `plan.json`, `work/subs.ass`, `ffmpeg-command.sh` and `review/iter-*/`.

## Credit-free self-test (mock provider)

```bash
node skills/video-director/scripts/run.mjs \
  --storyboard demos/01-lighthouse-keeper/storyboard.json \
  --out demos/01-lighthouse-keeper/runs/self-test-mock \
  --provider mock --vision checks
```

See [`runs/self-test-mock/`](runs/self-test-mock/) for the committed output of that command.
