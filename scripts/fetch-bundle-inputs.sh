#!/usr/bin/env bash
# Downloads the starter Bible database, the verse search model and the verse
# vectors listed in scripts/bundle-inputs.txt, checks each sha256, and puts
# them where `bun run build:installer` expects them.
#
# Needs the GitHub CLI signed in with read access to harkworship/hark (in
# Actions, GH_TOKEN=${{ github.token }} is enough). Overwrites any copies
# already in data/, models/embedding/ and embeddings/.
#
# Usage: bash scripts/fetch-bundle-inputs.sh
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
list="${root}/scripts/bundle-inputs.txt"
repo="${HARK_INPUTS_REPO:-harkworship/hark}"

# Git on Windows checks text files out with CRLF line endings. Drop the CRs,
# or every destination path ends in one and the build can't find the file.
entries="$(tr -d '\r' < "$list")"

release="$(awk '$1 == "release" { print $2; exit }' <<< "$entries")"
if [ -z "$release" ]; then
  echo "No release line in ${list}." >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "Downloading ${release} from ${repo}..."
gh release download "$release" --repo "$repo" --dir "$work"

if command -v sha256sum >/dev/null 2>&1; then
  sum() { sha256sum "$1" | cut -d' ' -f1; }
else
  sum() { shasum -a 256 "$1" | cut -d' ' -f1; }
fi

failed=0
while read -r expected asset dest; do
  case "$expected" in "" | "#"* | release) continue ;; esac
  file="${work}/${asset}"
  if [ ! -f "$file" ]; then
    echo "Missing from ${release}: ${asset}" >&2
    failed=1
    continue
  fi
  actual="$(sum "$file")"
  if [ "$actual" != "$expected" ]; then
    echo "sha256 mismatch for ${asset}: expected ${expected}, got ${actual}" >&2
    failed=1
    continue
  fi
  mkdir -p "${root}/$(dirname "$dest")"
  mv -f "$file" "${root}/${dest}"
  echo "  ${dest}"
done <<< "$entries"

# Check again where the build will read them, so a file that landed in the
# wrong place fails here instead of halfway through the build.
while read -r expected asset dest; do
  case "$expected" in "" | "#"* | release) continue ;; esac
  [ "$failed" -ne 0 ] && break
  if [ ! -f "${root}/${dest}" ] || [ "$(sum "${root}/${dest}")" != "$expected" ]; then
    echo "${dest} is missing or changed after the move." >&2
    failed=1
  fi
done <<< "$entries"

if [ "$failed" -ne 0 ]; then
  echo "Bundle inputs are incomplete. Nothing was built." >&2
  exit 1
fi
echo "Bundle inputs ready."
