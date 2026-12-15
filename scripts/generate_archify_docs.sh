#!/usr/bin/env bash
# Documentation only: run the original Archify CLI at a pinned upstream revision.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
root="$PWD"
archify_ref=896c0b11478b244640da3b3a5ee34ca37439ff1d
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git init -q "$tmp/archify"
git -C "$tmp/archify" fetch --quiet --depth=1 https://github.com/tt-a1i/archify.git "$archify_ref"
git -C "$tmp/archify" checkout -q --detach FETCH_HEAD
test "$(git -C "$tmp/archify" rev-parse HEAD)" = "$archify_ref"
cli="$tmp/archify/archify/bin/archify.mjs"
input=docs/architecture/architecture.archify.json
out=docs/architecture/generated
mkdir -p "$out"
node "$cli" deliver architecture "$input" "$out/architecture.html" --repo-root "$root" --quality standard --json --no-update-notice
node "$cli" check "$out/architecture.html" --require-provenance --json
node "$cli" export-svg architecture "$input" "$out/architecture.svg" --repo-root "$root" --quality standard --theme both --preset blueprint --animate-flow --json
test -s "$out/architecture-light.svg"
test -s "$out/architecture-dark.svg"
test -s "$out/architecture.html"
