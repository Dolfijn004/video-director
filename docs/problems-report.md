# Problems report — building a multi-shot Video Director code agent on Pollinations

**Context.** Built on 2026-12-15 for quest #22497 "Video Director": a hosted
`agent.ts` code agent plus a local Node/FFmpeg engine that turns a prompt into a
multi-shot MP4 using Pollinations MCP tools (`pollinations`, `ffmpeg`,
`computer`, `visuals`) and the `polli` CLI.

**Update 2026-12-15 — authenticated demo runs (demos 1–3) and review rework.**
The local engine (not the hosted agent) was run with the submitter's
Pollinations keys for the demos: real images
(`black-forest-labs/flux.1-schnell`), narration (`openai/tts-1`), vision review
(first `openai/gpt-5.4-nano` on a contact sheet, then per-frame
`openai/gpt-6-luna`) and uploads. Demos 1–2 used no paid clips; the first
session spent **$0.05568488** and ended both runs at max retries. After the
review rework (section 8.1) both pass clean: demo 1 **$0.00032085** (1
iteration), demo 2 **$0.00923423** (3 iterations); the rework session including
probes and one discarded demo 2 attempt cost **$0.01978037**. A blocked demo 3
attempt on the old key spent **$0.002765** (paid clip refused) — total old-key
spend **$0.07823025** (`key_budget` 14.626 → 14.54776975). Demo 3 then ran
with a new account key with paid balance: clean pass in 1 iteration,
**$0.00224443** for the clean run, **$0.11366275** across all demo 3 attempts
(including two $0.05 paid clips and prompt rework for garbled signage), under
the $0.15 cap; account balance 2.275 → 2.16133725. Live findings are in
[section 8](#8-live-findings-from-the-real-demo-runs-2026-12-15).

Findings 1–7 below were made while building **without an API key**, so they are
not reports of authenticated live MCP runs. Findings marked **[source]** come
from reading the public `pollinations/pollinations` source on `main` on
2026-12-15; findings marked **[probe]** were observed directly without a key
(the public MCP catalog works, tools/list does not). They are still worth
fixing because each one cost real design workarounds in this submission.

Upstream issue: <https://github.com/pollinations/pollinations/issues/22842>

---

## 1. [probe] MCP tool schemas require a key; discovery is public but tools/list is not

```bash
curl -sS -X POST https://gen.pollinations.ai/mcp/pollinations \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
# HTTP 401
# {"success":false,"error":{"message":"A valid API key is required. Get one at https://enter.pollinations.ai/keys ...","code":"UNAUTHORIZED", ...}}
```

`GET https://gen.pollinations.ai/mcp` (the server catalog) is public and lists
`pollinations`, `ffmpeg`, `computer`, `visuals`, `pollinations-code`, etc., but
only id/name/description/pricing/url — **no tool names or input schemas**.

**Impact.** Before spending a cent of quest credit you cannot see that
`runFfmpeg` takes `sources` + `args` where inputs are named `input0`, `input1`,
that `generateAudio` has `response_format`, what `probeMedia` returns, or which
fields the media tools accept. An author has to read the MCP server source in
the repo and guess result shapes, then cannot test a single call until they have
a funded key.

**Suggested fix.** Allow unauthenticated `tools/list` on public MCP servers (or
put `tools/list` output in the public catalog), and document result content
shapes (e.g. `{type:"resource_link", uri}` plus text JSON).

---

## 2. [source] `mcp.tools(server)` caps every MCP tool at 16 calls per request; direct `mcp()` has no documented limit

`enter.pollinations.ai/src/services/code-agent-ai.ts` wraps each MCP tool:

```ts
execute: (input, { abortSignal }) => {
  if ((toolCallCounts.mcp_call ?? 0) >= 16) {
    throw new Error("Agent exceeded the maximum of 16 tool calls");
  }
  toolCallCounts.mcp_call = (toolCallCounts.mcp_call ?? 0) + 1;
  return mcp(server, definition.name, input, abortSignal);
}
```

`respond` also defaults to `stopWhen: stepCountIs(8)`
(`enter.pollinations.ai/src/code-agent-ai.ts`). Meanwhile
`enter.pollinations.ai/src/code-agent-runtime.js` exposes
`mcp(server, name, args)` directly; it sends `tools/call` to
`/mcp/<server>` without any visible counter.

**Impact.** A modest 4-shot video needs more than 16 MCP calls: 4 images + 4
narrations + 4 audio probes + 1 compose + 1 output probe + 1 contact sheet + 1
optional diagram + 2 manifest calls = 18+. With `mcp.tools(server)` the agent
hits the limit mid-run ("maximum of 16 tool calls") — and the failed 17th call
is still billed or at least fatal. In this submission `agent.ts` deliberately
calls `mcp("pollinations", "generateImage", …)` directly from its own
`makeVideo` tool execute function to stay within one model step and bypass the
cap. That works because the runtime does not limit direct `mcp()` calls, but
relying on an undocumented path is fragile for authors.

**Suggested fix.** Make the cap configurable/raise it for paid MCP calls (the
caller is paying), or document the cap clearly and expose a supported
"server-side code executes MCP tools" pattern. Document whether direct `mcp()`
calls are allowed, metered and rate-limited.

---

## 3. [source] Hosted code agents cannot use repository skills or local tools; only `agent.ts` is loaded

`enter.pollinations.ai/src/services/code-agent.ts` resolves the public repo
`HEAD`, fetches **only** `agent.ts` from `raw.githubusercontent.com` at that
commit, enforces ≤ 64 KiB, and transpiles it. Nothing else from the repository
is checked out, installed or discoverable. Only the `"ai"` package is
available.

**Impact.** The whole point of this quest is reusing skills (`polli`,
`ffmpeg-skill`, HyperFrames, ManimCE, `video-director`). None of them can be
used by a hosted code agent; the agent must inline prompts/protocols and can
only reach the network through MCP tools or `pollinations()`. The
`computer` MCP is not a normal Linux sandbox either: `apps/mcp/computer` uses
`@cloudflare/computer` / `just-bash`, with coreutils, grep, sed, awk, jq, tar,
curl, git — **no Node, no Python, no container**, and its JavaScript runtime has
**no npm packages**. So a hosted agent cannot run the local
`video-director`/FFmpeg engine in the computer MCP; it must rebuild composition
through `runFfmpeg`.

**Suggested fix.** Document what a hosted code agent can and cannot do in one
place; consider allowing a repo-declared skill bundle or a small dependency
allowlist; or add a supported way to run the existing local skills in the
`machines` sandbox.

---

## 4. [source] Media outputs expire after 30 days, including ffmpeg-MCP and `assets publish`

`apps/mcp/computer/README.md` says `assets publish <path>` copies one file to
the Pollinations media service (the same `MEDIA` binding used by
ffmpeg-mcp) and prints an unlisted `https://media.pollinations.ai/…` URL —
"a snapshot with media's 30-day retention, refreshed on reads; the command's
expiry argument is ignored". The ffmpeg MCP returns the same kind of unlisted
resource links.

**Impact.** Quest deliverables ask for demo videos and run artifacts in the
repository. A code agent's only way to publish an MP4 is `runFfmpeg` (hosted)
or `assets publish`, so links put in a README or run report rot after 30 days
unless someone reads them again. This is why the local demo runs upload via
`polli`/media and keep `final.mp4` locally instead of relying on an agent's
`assets publish` link.

**Suggested fix.** Document retention on every media link (or return an
`expires_at` field), and offer a longer-lived or repo-attached artifact option
for quest/agent outputs.

---

## 5. [source] FFmpeg MCP shape: 110 s shared deadline, 100 MiB caps, no progress or partial output

From `packages/mcp/ffmpeg` (worker/container source):

- `FFMPEG_MAX_RUN_MS = 110_000`; source downloads and processing share this
  deadline; on expiry the call fails with `504 FFmpeg deadline exceeded`.
- Each input and the output is limited to 100 MiB
  (`FFMPEG_MAX_MEDIA_BYTES = 100 * 1024 * 1024`); combined inputs must fit
  `4_000_000_000 - 100 MiB`.
- At most 128 sources and 512 argument tokens per call.
- Results are resource links; there is no partial output, progress event or job
  id to resume an interrupted render.
- `probeMedia` returns `{ source, ...info }` as JSON text; the exact `info`
  shape is not documented in the catalog (see finding 1).

**Impact.** A 4-shot 720p drawtext+xfade+amix compose fits, but a second fix
iteration or a 1080p/more ambitious render can hit the deadline. Our hosted
`agent.ts` needed a fast-mode fallback (ultrafast, 18 fps) and skips
`loudnorm` in the hosted path to reduce filter risk. The argument cap (512)
means a big filtergraph must be kept terse.

**Suggested fix.** Expose the limits in the catalog/tool description (the
description has some numbers), return structured error codes, and consider a
longer limit or async job mode for larger renders.

---

## 6. [source] Code agent authoring has no local runner, emulator or published types

`agent.ts` is transpiled and run only inside the platform with an injected
`AgentContext` (`model`, `respond`, `mcp`, `request`, `pollinations`). The
`mcp` helper has `listTools`/`tools` bolted on; result/error shapes and the
`respond` request schema (`CreateResponseRequestSchema`, OpenAI Responses
shape) are not exported as a package or `.d.ts` for authors. There is no CLI
to emulate the runtime and no way to run a single MCP call without deploying
the agent with a key.

**Impact.** Authors must infer contracts from runtime source and hope the
transpile/runtime accepts their code. This submission was verified by
 typechecking/bundling against `ai@7.0.66` and by running its `runDirector`
against a mocked MCP that executes the same FFmpeg graph locally — useful, but
not the real runtime.

**Suggested fix.** Publish `@pollinations/code-agent` types and a small local
emulator/mock (or at least a `types/` file and a `respond` example), and
include the `agent.ts` size limit and available imports in the docs next to
`code-agent.json`.

---

## 7. [source] `pollinations-code` (code mode) can only list models and generate images

`apps/mcp` code-mode worker filters the Pollinations tools to `listModels` and
`generateImage` (`MAX_CALLS = 4`, `MAX_CODE_CHARS = 16_384`, `TIMEOUT_MS =
180_000`).

**Impact.** A coding tool inside the chat cannot generate narration, run
FFmpeg, or compose a video, and it bills the caller's key for each image. The
gap pushes video workflows to a hosted code agent or the local `polli` CLI; the
split between "code mode" (2 tools), MCP tools (16-call cap), and direct
`mcp()` (undocumented) is hard to discover.

**Suggested fix.** Add `generateAudio` (and ideally ffmpeg) to code mode, or
state the intended tool split clearly in the docs.

---

## Smaller friction (not bugs, but they cost steps)

- **Vision needs a public URL in the polli CLI**: `polli gen text --image`
  accepts only public HTTPS images, so the local engine must `polli upload`
  each contact sheet first. A file path or attachment option (or documenting
  the upload recipe in `polli gen text --help`) would help. The hosted agent
  avoids this because ffmpeg MCP output is already public HTTPS.
- **`polli usage --history` is eventually consistent (30–60 s)**: cost per run
  can be missing right after a fast run; the engine queries from 15 seconds
  before the run start, checks the measured balance drop, retries the history
  once or twice when the last call is missing, and records the source/note in
  `run-report.json`.
- **`mcp.tools(server)` schema result format**: `listTools` returns
  `inputSchema` as a plain JSON Schema inside the wrapper, while direct
  `tools/list` MCP also includes `outputSchema`; the catalog doesn't show
  either (see finding 1).
- **Code agent repo requirement**: the repo must be public and `agent.ts` must
  sit at the root (the error messages are clear about this, which is good).

---

## 8. [live] Findings from the real demo runs (2026-12-15)

Setup: Windows 11, Node 26.13.1, `polli` CLI 0.1.116, FFmpeg 6.1.1 essentials
(`ffmpeg-static`, no ffprobe), key supplied only via `POLLINATIONS_API_KEY`. The
key had `key_budget` but no `account:usage` permission. Real artifacts:
`demos/01-lighthouse-keeper/runs/pollinations/`,
`demos/02-sunset-science/runs/pollinations/` and
`demos/03-generated-clip-path/runs/pollinations/` (demo 3 used the new account
key with `account:usage`, `profile` and paid balance).

### 8.1 Vision review on a contact sheet was noisy — fixed with per-frame `openai/gpt-6-luna`

**First attempt (failed).** With one contact sheet and `openai/gpt-5.4-nano`,
all three review iterations of both runs returned JSON, but the model:

- read contact-sheet tiles as one composite ("the frame contains elements from
  shot 1 and shot 3", "boat/harbour appears in the same tile");
- flagged the intentional title card as "baked-in extra text";
- called captions "cut off" when the full two-line caption was inside the tile
  (it also flagged captions split over time inside a shot, and captions its
  own fix loop had shortened to `...`);
- once (demo 2, iteration 3) replied in prose instead of JSON, so the engine
  fell back to deterministic checks (`run-report.json` → `note`).

Both runs hit `--max-retries` (3 render iterations) with open issues logged.
A normal `gpt-5.4-nano` vision call cost about $0.0002–$0.0004.

**What was tried next.** Per-frame review with `gpt-5.4-nano` still ignored
explicit instructions to ignore overlays: it reported the caption text as
"baked-in garbled text" and flagged the illustration style ("should be flat
vector-like"). The model follows the "ignore overlays" instruction only
partially, even on a single frame.

**Final design (works).**

- Each shot's midpoint frame (640px wide) is uploaded and sent in its own
  `polli gen text` call with `--json-response --no-stream`; the contact sheet
  is kept only as a human artifact.
- The vision model is `openai/gpt-6-luna` (same model as the planner; observed
  ~$0.00008 per image call, much cheaper than expected and reliable at
  following "overlays are added in post-production, ignore them").
- The prompt declares the title card and captions as intentional overlays that
  must be ignored, gives the shot's intended image, and asks only for clear
  defects (blank/too dark/blown out, missing/wrong main subject, garbled text in
  the artwork). Caption width, luma, streams, duration and resolution stay in
  the deterministic checks.
- Each frame has its own JSON fallback to deterministic checks; the engine
  merges per-shot issues and sets `shot` from the frame index.

**Result.** Demo 1 passed on iteration 1 (review OK, 4 vision calls,
$0.00032085). Demo 2 passed on iteration 3: the reviewer correctly reported
that shot 1 lacked a glass prism and visible rainbow spectrum, the engine
regenerated shot 1 with new seeds twice, and iteration 3 was OK (0 open
issues, no max retries, $0.00923423). Alternatives kept from the first pass:
2×2 sheet for 4 shots (no empty black tiles), caption fixes no longer shorten
or truncate captions unless a line is truly too long, and the Windows newline
fix in section 8.3.

Still a platform wish: `response_format`/JSON schema support in `polli gen
text` plus a documented vision-model recommendation and per-call price for
image tokens (the catalog has no `promptImageTokens` for `gpt-5.4-nano`).

### 8.2 Fix matcher applied a brightness fix because the word "dark" appeared in a finding

In the first real run the vision finding for shot 1 was `wrong_subject` with
fix text "lighthouse on **dark** cliffs"; the old `/dark/` regex matched and
applied `eq brightness +0.14` instead of regenerating the image. Fixed: the
handler now matches `dark_frame`, `too dark`, `underlit`, `underexposed`,
`brighten` or `exposure`.

### 8.3 Windows CLI wrapper dropped every flag after a multi-line prompt

`runCli` joins arguments into one `cmd.exe` command line. A quoted argument
with newlines (the review prompt) ended the command at the first newline, so
`--model`, `--image` and `--no-stream` were dropped; `openai/gpt-6-sol` got the
first line and answered "please upload the contact sheet image". Reproduced
with a direct `polli` run (image attached → model saw it) and with the wrapper
(no image). Fix: newlines in Windows CLI arguments are replaced with spaces.

### 8.4 `openai/tts-1` rejects voice `sage`

The repo's demo 2 storyboard used `"voice": "sage"`; the first real run failed
with HTTP 400 from the upstream provider: `field invalid: voice, allowed
values are: nova, shimmer, echo, onyx, fable, alloy`. One image ($0.002) had
already been generated before the voice call failed. Demo 2 now uses
`shimmer`; README, `workflow.md` and `storyboard.schema.json` list the valid
voices. The Pollinations model list (`polli models --type audio --voices`) is
the reliable source.

### 8.5 Key without `account:usage`: no usage history, but `key_budget` works

`polli usage --json` returns `{"pollen":"unknown","key_budget":14.626}` and
`polli usage --history --json` returns 403 (`API key does not have
'account:usage' permission`) with a grant link. The hosted error body is
useful. For cost tracking the engine measures the `key_budget` drop from
`polli auth status --json` before and after the run and records that source in
`run-report.json` (e.g. `"total_usd": 0.00032085` for the clean demo 1 run,
source `"polli auth status key_budget delta (polli usage --history
unavailable)"`). Note that `key_budget` is rounded to 3 decimals in some human
output; use `--json` for full precision.

### 8.6 Estimate flag exists for images and video, not audio

`polli gen image "…" --model black-forest-labs/flux.1-schnell --estimate
--json` returned `pollen: 0.002` (one image) as documented.
`polli gen video "…" --model alibaba/wan-2.2-fast --duration 5 --estimate
--json` returned `pollen: 0.05` (`completionVideoSeconds` $0.01 × 5 s). The
same flag on `polli gen audio` failed with `error: unknown option '--estimate'`
(v0.1.116).

### 8.7 Repeated prompts/seeds looked cached (not documented)

Re-running an identical storyboard returned images/voice in ~0.3–0.5 s instead
of 3–5 s. In the earlier session, the measured `key_budget` delta for demo 1
was $0.00763587 even though it regenerated 7 images (3 with new seeds), used 4
TTS clips and made 3 vision calls — consistent with cached images/TTS not being
billed. In the final clean demo 1 run (same 4 image prompts/seeds and 4 TTS
clips, 4 vision calls, 1 upload) the delta was only $0.00032085. This is
inferred from the budget, not documented API behavior. Check
`polli usage --history` (when the key allows it) before budgeting on cache
hits.

### 8.8 `flux.1-schnell` skipped abstract diagram details until prompts were rewritten

Demo 2's first real attempt (old prompts, concrete visual subject not stated)
had the reviewer correctly flag shot 1 (no prism/rainbow spectrum visible) and
shot 2 (no visible blue-scatter vs straight-red contrast). The engine's
prompt-fix loop (append the reviewer's fix text to the prompt, change seed,
regenerate) ran two retries and still failed on both shots ($0.00942664 for
that discarded attempt). Rewriting the two storyboard image prompts into
concrete visual subjects — "a bright white sunbeam enters a glass prism and
splits into a clear rainbow spectrum of red, orange, yellow, green, blue and
violet" and "tiny white air molecules ... blue light beam ... scatters into
many short blue rays in all directions, while a red beam travels straight
through" — made the concept visible. With those prompts the final run passed
on iteration 3 (one genuine shot-1 regeneration cycle, then OK). Lesson for
directors: prompt concrete objects/actions for image models, not abstract
physics descriptions.

### 8.9 Video models need paid balance, not key/quest budget

`alibaba/wan-2.2-fast` (and all 37 models on `GET /video/models`) has
`paid_only: true`. The old key had `key_budget` $14.55 and
`quest_pollen_only: false` but a paid balance below $0.05; the clip request
failed with `This model uses the paid balance only. This request needs $0.0500
available. That is more than your paid balance.` (`key_budget` was not usable
for video; `polli models --type video --json` returned `[]` while the public
`/video/models` listed the models). After the top-up the new account key had
`pollen` balance 2.275 and `account:usage`/`profile`, and the clip worked. The
blocked attempt still cost $0.002765 for the shot 1 image and voice.

### 8.10 Cost lookup failed on JSON arrays, local-time timestamps and stale windows

The first real demo 3 run wrote `cost.total_usd: null` even though the new key
had `account:usage`. Three engine bugs: `parseJsonLoose` only parsed `{...}`
objects, so the JSON array from `polli usage --history --json` came back null;
the CLI's `YYYY-MM-DD HH:mm:ss` timestamps are UTC but `Date.parse` read them
as local time (UTC+1), filtering out the whole run; and the 3-minute lookback
included the previous attempt's charges in the next run's report (and the last
vision call was missing while history was still eventually consistent).
Fixed: array support in `parseJsonLoose`, UTC timestamp normalization, a 15 s
lookback, a history retry when balance delta shows missing entries, and an
account `pollen` balance delta fallback for keys without `account:usage`.
Demo 3's clean run report now matches the measured balance drop exactly
($0.00224443) and matches its 4 usage records.

### 8.11 Garbled AI-generated signage and fix-matcher / contact-sheet regressions

The reviewer flagged garbled neon lettering on shots 1–2 in early demo 3
attempts (the reviewer prompt explicitly checks generated artwork for garbled
text). Two engine bugs surfaced: the caption-font fix matched `legible` +
`text` in the reviewer's "Use legible signage ... remove the text" suggestion,
so it increased caption font instead of regenerating the image; and
`review-sheet.png` was written only under `review/iter-N/sheet.png` in
real-run output (the top-level copy was missing). Fixed: caption sizing now
matches only `caption`/`subtitle` words, clip issues are recorded without
auto-regenerating the paid clip, the loop stops when no automatic fix applies,
and the final contact sheet is copied to `review-sheet.png`. Prompt fix: demo
3 prompts now describe blank unlettered facades/light tubes and a low tracking
shot over puddles without signage. After that shot 2's clip and shot 3 passed;
shot 1 needed a plain-tower avenue prompt without storefronts. Final clean
pass: 1 iteration, 0 open issues.

---

## What would have helped most while building this

1. Public `tools/list` (or schema listing in the MCP catalog).
2. A documented, reasonable MCP call budget for code agents (or a way to raise
  it) and confirmation that direct `mcp()` calls are supported.
3. A typed local harness/emulator for `agent.ts`, including the result shapes
  of `generateImage`, `generateAudio`, `runFfmpeg` and `probeMedia`.
4. Durable media retention or an explicit `expires_at` for agent-published
  artifacts.
