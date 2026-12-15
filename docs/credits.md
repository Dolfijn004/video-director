# Credits and licenses

This repository's own code, skills, docs and demos are **MIT licensed**
(see [`../LICENSE`](../LICENSE)), © 2026 Dolfijn004.

## Upstream skills (vendored unmodified)

Every file below is copied byte-for-byte from the pinned commit by
`.github/scripts/vendor-upstream.sh` (`diff -r` + SHA-256 checks); no changes
were made. License texts are kept in [`../third_party/LICENSES/`](../third_party/LICENSES/)
and/or inside the copied skill folders.

| Project | Author | Commit | License | Vendored paths | Used for |
|---|---|---|---|---|---|
| [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | HeyGen / HyperFrames contributors | `d6d01cff34105e1be1c329f93816a0ec700ebab7` | Apache-2.0 | `skills/hyperframes/`, `skills/hyperframes-cli/`, `third_party/LICENSES/hyperframes-LICENSE.txt` | HTML/CSS/JS compositor skill (`hyperframes`, `hyperframes-cli`) |
| [kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) | kajisho5 | `041d3f3a8ef97c76a248ea68db72eff2271f3cf9` | MIT | `skills/ffmpeg-skill/`, root `scripts/`, `references/`, `templates/`, `third_party/LICENSES/ffmpeg-skill-LICENSE.txt` | FFmpeg editing/QA scripts and references |
| [adithya-s-k/manim_skill](https://github.com/adithya-s-k/manim_skill) | Adithya S Kolavi | `cef045011722d285692e3381d12d4d637da56e18` | MIT | `skills/manim-composer/`, `skills/manimce-best-practices/`, `third_party/LICENSES/manim_skill-LICENSE.txt` | Manim Community explainer planning and best practices |
| Pollinations `polli` skill | Pollinations | served 2026-12-15, `sha256:b6e07962…c6ba661` | No standalone license file (official skill, © Pollinations) | `skills/polli/SKILL.md` + `third_party/LICENSES/polli-NOTICE.md` | Interface reference for `polli` CLI (image, audio, upload, usage) |

Notes:

- **ffmpeg-skill layout**: upstream's `SKILL.md` says its scripts are at
  `<skill-dir>/../../scripts/`. Its root `scripts/`, `references/` and
  `templates/` folders are therefore vendored at the repository root unchanged.
  `npx skills add` copies the skill folder only; clone the repo to run its
  Python tools.
- **Apache-2.0 compliance (HyperFrames)**: the upstream `LICENSE` is included at
  `third_party/LICENSES/hyperframes-LICENSE.txt`; files are unmodified; this
  README/docs state the changes made (none).
- **No AGPL**: Remotion (AGPL-3.0) is not used or bundled.
- **Excluded non-commercial skill**: `skills/manimgl-best-practices` from
  `adithya-s-k/manim_skill` is **not** included. Upstream licenses it under
  CC BY-NC-SA 4.0 (non-commercial, share-alike), so it is deliberately left out
  and listed in `UPSTREAM.lock.json` under `excluded`. Only the MIT-licensed
  ManimCE skills are vendored.

## Pollinations

- The `polli` skill is published by Pollinations at
  <https://gen.pollinations.ai/.well-known/agent-skills/polli/SKILL.md>
  (discovered through `/.well-known/agent-skills/index.json`). It is credited
  to Pollinations and kept unchanged; its digest is verified on every vendoring
  run. If Pollinations publishes explicit license terms for the skill, they
  should replace this notice.
- Images, narration, optional clips, text/vision calls, media hosting and MCP
  tools are provided by [Pollinations](https://pollinations.ai). Model names,
  availability and prices belong to Pollinations and their model providers.
- `agent.ts` uses the Vercel AI SDK (`ai`) provided by the Pollinations code
  agent runtime; no SDK code is vendored here.

## Tools used at runtime (not vendored)

- **FFmpeg** (invoked as an external executable; not distributed in this repo).
  Builds must include `libx264`, `aac`, `zoompan`, `xfade`, `ass`, `drawtext`,
  `loudnorm`, `amix`, `adelay`, `signalstats`. FFmpeg's own license depends on
  how it was built (LGPL/GPL).
- **polli CLI** (`@pollinations/cli`), installed by the user from npm for the
  local Pollinations path.
- **Local TTS for the credit-free mock self-test only**: Windows SAPI
  (`System.Speech` through PowerShell), `espeak-ng`/`espeak` on Linux/macOS, or
  FFmpeg `anullsrc` silence fallback. None of these voices are uploaded to or
  used by Pollinations.

## Quest

Built for Pollinations quest **#22497 "Video Director"**
(<https://github.com/pollinations/pollinations/issues/22497>).
Thanks to the Pollinations team and the authors of the upstream skills above.
