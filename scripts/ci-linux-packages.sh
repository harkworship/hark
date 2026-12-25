#!/usr/bin/env bash
# Installs what the Rust workspace needs to compile on a GitHub Ubuntu runner.
# release.yml adds the packaging tools and the video plugins on top.
set -euo pipefail

packages=(
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
  libasound2-dev libssl-dev cmake clang libclang-dev "$@"
)

# A package server that stops answering once held a run for 50 minutes. Each try
# gets five, and only downloads, so stopping it can't break a half-done install.
fetch() {
  for try in 1 2 3; do
    if sudo timeout --kill-after=10 300 apt-get -o Acquire::Retries=3 \
      -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 "$@"; then
      return
    fi
    echo "Try $try failed: apt-get $1" >&2
  done
  return 1
}

fetch update
fetch install -y --no-install-recommends --download-only "${packages[@]}"
sudo apt-get install -y --no-install-recommends "${packages[@]}"
