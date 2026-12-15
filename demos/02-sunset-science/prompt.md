# Demo 2 — Why Sunsets Burn Orange (science explainer)

**Prompt given to the director:**

> Make a 26-second science explainer called "Why Sunsets Burn Orange". Explain Rayleigh scattering with a simple visual story: sunlight looks white but carries every color; air scatters short blue light away; at sunset light travels a longer path through the atmosphere; the warm orange and red that survives paints the sky. Friendly clear English narration, captions, 4 shots, clean modern editorial science-explainer look.

**Why this demo:** a different genre and visual language from Demo 1. It shows the same director engine on an explanatory script (clean flat illustrations instead of storybook art), with another voice/tone and its own shot plan. For a full Manim explainer shot, the `manim-composer` and `manimce-best-practices` skills are bundled; this demo keeps the quest-credit path (images + narration).

**Storyboard:** [`storyboard.json`](storyboard.json)

## Run

```bash
polli auth status || polli auth login --no-browser

# from the repository root
node skills/video-director/scripts/run.mjs \
  --storyboard demos/02-sunset-science/storyboard.json \
  --out demos/02-sunset-science/runs/pollinations \
  --provider polli --vision polli --upload
```

## Credit-free self-test (mock provider)

```bash
node skills/video-director/scripts/run.mjs \
  --storyboard demos/02-sunset-science/storyboard.json \
  --out demos/02-sunset-science/runs/self-test-mock \
  --provider mock --vision checks
```

See [`runs/self-test-mock/`](runs/self-test-mock/) for the committed output of that command.
