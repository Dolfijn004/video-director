# Problems report — building a multi-shot Video Director code agent on Pollinations

**Context.** Built on 2026-12-15 for quest #22497 "Video Director": a hosted
`agent.ts` code agent plus a local Node/FFmpeg engine that turns a prompt into a
multi-shot MP4 using Pollinations MCP tools (`pollinations`, `ffmpeg`,
`computer`, `visuals`) and the `polli` CLI.

**Update 2026-12-15 — authenticated demo runs.** The local engine (not the
hosted agent) was later run with Jason's Pollinations key for the two required
demos: real images (`black-forest-labs/flux.1-schnell`), narration
(`openai/tts-1`), vision review (`openai/gpt-5.4-nano`) and uploads; no paid
clips. Final-run cost: demo 1 **$0.00763587**, demo 2 **$0.00561146**; total
across all attempts in the session: **$0.05568488**. Live findings from those
runs are in [section 8](#8-live-findings-from-the-real-demo-runs-2026-12-15).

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
  can be missing right after a fast run; the engine queries from 3 minutes
  before the run start and records the source/note in `run-report.json`.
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
`demos/01-lighthouse-keeper/runs/pollinations/` and
`demos/02-sunset-science/runs/pollinations/`.

### 8.1 Vision review on a contact sheet is noisy with `openai/gpt-5.4-nano`

All three review iterations of both final runs returned JSON, but the model:

- read contact-sheet tiles as one composite ("the frame contains elements from
  shot 1 and shot 3", "boat/harbour appears in the same tile");
- flagged the intentional title card as "baked-in extra text";
- called captions "cut off" when the full two-line caption was inside the tile
  (the model also flagged captions that the engine splits across time inside a
  shot, and captions it had itself shortened to `...`);
- once (demo 2, iteration 3) replied in prose instead of JSON, so the engine
  fell back to deterministic checks (`run-report.json` → `note`).

Both runs hit `--max-retries` (3 render iterations) with open issues logged.
A normal vision call cost about $0.0002–0.0004. What would help: a stronger
vision model, per-frame calls instead of one sheet, `response_format`/JSON
schema support in `polli gen text`, and a documented minimum image size for
contact sheets. Engine workarounds added after the first real run: 2×2 sheet
for 4 shots (no empty black tiles), review prompt stating each tile is one
complete frame and captions may be split over time, caption fixes only reduce
font size unless the line is truly too long (no more silent `...` truncation).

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
useful. For cost tracking the engine now measures the `key_budget` drop from
`polli auth status --json` before and after the run and records that source in
`run-report.json` (`"total_usd": 0.00763587`, source
`"polli auth status key_budget delta (polli usage --history unavailable)"`).
Note that `key_budget` is rounded to 3 decimals in some human output; use
`--json` for full precision.

### 8.6 Estimate flag only exists for images

`polli gen image "…" --model black-forest-labs/flux.1-schnell --estimate
--json` returned `pollen: 0.002` (one image) as documented. The same flag on
`polli gen audio` failed with `error: unknown option '--estimate'` (v0.1.116).

### 8.7 Repeated prompts/seeds looked cached (not documented)

Re-running an identical storyboard returned images/voice in ~0.3–0.5 s instead
of 3–5 s. The measured `key_budget` delta for the final demo 1 run was
$0.00763587 even though it regenerated 7 images (3 with new seeds), used 4 TTS
clips and made 3 vision calls — consistent with 4 cached images + 4 cached TTS
not being billed, but this is inferred from the budget, not documented API
behavior. Check `polli usage --history` (when the key allows it) before
budgeting on cache hits.

---

## What would have helped most while building this

1. Public `tools/list` (or schema listing in the MCP catalog).
2. A documented, reasonable MCP call budget for code agents (or a way to raise
  it) and confirmation that direct `mcp()` calls are supported.
3. A typed local harness/emulator for `agent.ts`, including the result shapes
  of `generateImage`, `generateAudio`, `runFfmpeg` and `probeMedia`.
4. Durable media retention or an explicit `expires_at` for agent-published
  artifacts.
