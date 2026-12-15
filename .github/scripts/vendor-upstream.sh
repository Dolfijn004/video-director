#!/usr/bin/env bash
# Vendor the pinned upstream skills into this repository, unmodified.
# Copies are byte-for-byte extracts from the tarballs pinned in UPSTREAM.lock.json.
# Run from anywhere: bash .github/scripts/vendor-upstream.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail() { echo "vendor-upstream: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "missing required command: $1"; }
for b in curl tar sha256sum python3; do need "$b"; done

HYPERFRAMES_URL="https://codeload.github.com/heygen-com/hyperframes/tar.gz/d6d01cff34105e1be1c329f93816a0ec700ebab7"
HYPERFRAMES_SHA="babc2323b144139110b75ee88768fe2b24cde78734f6437e8c960de0d72cc1e0"
FFMPEG_SKILL_URL="https://codeload.github.com/kajisho5/ffmpeg-skill/tar.gz/041d3f3a8ef97c76a248ea68db72eff2271f3cf9"
FFMPEG_SKILL_SHA="3bb421fc0a7da88f37a028cceebfcd8cd8f5e1159b334cdd4e85586c35ae96da"
MANIM_URL="https://codeload.github.com/adithya-s-k/manim_skill/tar.gz/cef045011722d285692e3381d12d4d637da56e18"
MANIM_SHA="e85df5a248d9ddff93fef729d09abc1f84ba83eb5a5f656dad479e61736eb597"
POLLI_URL="https://gen.pollinations.ai/.well-known/agent-skills/polli/SKILL.md"
POLLI_SHA="b6e07962ae01ca4c1aec03e658874a3eefacfa41fe6c5726d577f71edc6ba661"

export HYPERFRAMES_URL HYPERFRAMES_SHA FFMPEG_SKILL_URL FFMPEG_SKILL_SHA MANIM_URL MANIM_SHA POLLI_URL POLLI_SHA

# Verify the hard-coded pins above match UPSTREAM.lock.json before downloading.
python3 - "$ROOT/UPSTREAM.lock.json" <<'PY'
import json, os, sys
lock = json.load(open(sys.argv[1], encoding="utf-8"))
pins = {
    "hyperframes": (os.environ["HYPERFRAMES_URL"], os.environ["HYPERFRAMES_SHA"]),
    "ffmpeg-skill": (os.environ["FFMPEG_SKILL_URL"], os.environ["FFMPEG_SKILL_SHA"]),
    "manim_skill": (os.environ["MANIM_URL"], os.environ["MANIM_SHA"]),
    "polli-skill": (os.environ["POLLI_URL"], os.environ["POLLI_SHA"]),
}
for src in lock["sources"]:
    key = src["key"]
    url = src.get("tarball") or src.get("url")
    sha = src.get("tarball_sha256") or src.get("sha256")
    want_url, want_sha = pins.get(key, (url, sha))
    if url != want_url or sha != want_sha:
        sys.exit(f"vendor-upstream: {key} pin in script does not match UPSTREAM.lock.json")
    print(f"{key}: {src.get('commit') or src.get('version')} license={src['license']}")
PY

fetch_tar() {
  local key="$1" url="$2" sha="$3"
  curl -fsSL --retry 3 --retry-delay 2 "$url" -o "$TMP/$key.tar.gz"
  echo "$sha  $TMP/$key.tar.gz" | sha256sum -c - >/dev/null
  mkdir -p "$TMP/$key"
  tar -xzf "$TMP/$key.tar.gz" -C "$TMP/$key" --strip-components=1
  echo "[vendor] $key: verified tarball sha256 and extracted"
}

copy_from() {
  local src_root="$1" rel="$2" dest="$3"
  [ -e "$src_root/$rel" ] || fail "missing $rel in $src_root"
  rm -rf "$dest"
  mkdir -p "$(dirname "$dest")"
  cp -R "$src_root/$rel" "$dest"
}

mkdir -p skills third_party/LICENSES

# --- HyperFrames (Apache-2.0) -------------------------------------------------
fetch_tar hyperframes "$HYPERFRAMES_URL" "$HYPERFRAMES_SHA"
H="$TMP/hyperframes"
copy_from "$H" LICENSE third_party/LICENSES/hyperframes-LICENSE.txt
copy_from "$H" skills/hyperframes skills/hyperframes
copy_from "$H" skills/hyperframes-cli skills/hyperframes-cli

# --- ffmpeg-skill (MIT) -------------------------------------------------------
fetch_tar ffmpeg-skill "$FFMPEG_SKILL_URL" "$FFMPEG_SKILL_SHA"
F="$TMP/ffmpeg-skill"
copy_from "$F" LICENSE third_party/LICENSES/ffmpeg-skill-LICENSE.txt
copy_from "$F" skills/ffmpeg-skill skills/ffmpeg-skill
copy_from "$F" scripts scripts
copy_from "$F" references references
copy_from "$F" templates templates

# --- manim_skill (MIT): ManimCE skills only; ManimGL is CC BY-NC-SA and excluded
fetch_tar manim_skill "$MANIM_URL" "$MANIM_SHA"
M="$TMP/manim_skill"
copy_from "$M" LICENSE third_party/LICENSES/manim_skill-LICENSE.txt
copy_from "$M" skills/manim-composer skills/manim-composer
copy_from "$M" skills/manimce-best-practices skills/manimce-best-practices
rm -rf skills/manimgl-best-practices

# --- Pollinations polli skill (official, served from gen.pollinations.ai) ------
mkdir -p skills/polli
curl -fsSL --retry 3 --retry-delay 2 "$POLLI_URL" -o "$TMP/polli-SKILL.md"
echo "$POLLI_SHA  $TMP/polli-SKILL.md" | sha256sum -c - >/dev/null
rm -rf skills/polli
mkdir -p skills/polli
cp "$TMP/polli-SKILL.md" skills/polli/SKILL.md

# --- Proof that vendored copies are unmodified ---------------------------------
diff -r "$H/skills/hyperframes" skills/hyperframes
diff -r "$H/skills/hyperframes-cli" skills/hyperframes-cli
diff -r "$F/skills/ffmpeg-skill" skills/ffmpeg-skill
diff -r "$F/scripts" scripts
diff -r "$F/references" references
diff -r "$F/templates" templates
diff -r "$M/skills/manim-composer" skills/manim-composer
diff -r "$M/skills/manimce-best-practices" skills/manimce-best-practices
echo "$POLLI_SHA  skills/polli/SKILL.md" | sha256sum -c - >/dev/null

# --- Skill bundle sanity check --------------------------------------------------
for dir in skills/*/; do
  name="$(basename "$dir")"
  file="$dir/SKILL.md"
  [ -f "$file" ] || fail "skill folder $name has no SKILL.md"
  first="$(head -n 1 "$file")"
  [ "$first" = "---" ] || fail "SKILL.md of $name has no YAML frontmatter"
  grep -q '^name:' "$file" || fail "SKILL.md of $name has no name: field"
done
[ ! -e skills/manimgl-best-practices ] || fail "manimgl-best-practices must stay excluded (CC BY-NC-SA)"
[ -f scripts/probe.py ] || fail "ffmpeg-skill root support files missing"

echo "[vendor] skills present:"
for dir in skills/*/; do echo "  - $(basename "$dir")"; done
echo "[vendor] done; upstream skills are byte-identical to the pinned commits."
