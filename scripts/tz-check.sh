#!/usr/bin/env bash
# Assumption A-TZ2 of docs/design/item4-proof.md: the vendored zones are what the pinned release's own compiler gives.
# Downloads the archives of scripts/tz-release.json, compiles them and compares every byte (scripts/tz.ts --check, which
# checks each archive's size and SHA-512 before it unpacks it). CI runs it on every change, and the release workflow on
# the commit it packs.
set -euo pipefail
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
node -p 'require("./scripts/tz-release.json").archives.map((a) => a.url).join("\n")' | while read -r url; do
  curl -fsSL --proto '=https' --retry 5 --retry-all-errors -o "$dir/$(basename "$url")" "$url"
done
npx tsx scripts/tz.ts --archives "$dir" --check
