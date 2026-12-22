#!/usr/bin/env bash
# Installs what the Rust workspace needs to compile on a GitHub Ubuntu runner.
# release.yml adds the packaging tools and the video plugins on top.
set -euo pipefail

sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libasound2-dev libssl-dev cmake clang libclang-dev "$@"
