#!/usr/bin/env bash
# Puts the tools that make the AppImage where Tauri looks for them, so a
# release is packed with the copies named here. Without this, Tauri downloads
# whatever its addresses hold that day, and one of those files (the runtime)
# is the first thing that runs on the computer of everyone who opens Hark.
#
# To move to newer tools, change the address and the sum together, then open
# the AppImage they make.
#
# Usage: bash scripts/fetch-appimage-tools.sh
# Prints LDAI_RUNTIME_FILE=<path>. The build and repack-appimage.sh need it in
# their environment to use the runtime fetched here.
set -euo pipefail

tools="${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

github=https://github.com
raw=https://raw.githubusercontent.com
mkdir -p "$tools"

# Tauri keeps a file it finds here, and names them itself.
while read -r sum name address; do
  curl --retry 3 -fsSL "$address" -o "$work/$name"
  echo "$sum  $work/$name" | sha256sum --check --quiet
  install -m 755 "$work/$name" "$tools/$name"
done <<EOT
f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f AppRun-x86_64 $github/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-x86_64
e762bea85c8eb0d4b3508d46e5c1f037f717d0f9303ae3b4aafc8b04991fa1ef linuxdeploy-x86_64.AppImage $github/tauri-apps/binary-releases/releases/download/linuxdeploy/linuxdeploy-x86_64.AppImage
7804c9eef13e59bf2783aad9882ef9db8f3f3f9e8d631874b1d348d550a3693f linuxdeploy-plugin-gtk.sh $raw/tauri-apps/linuxdeploy-plugin-gtk/dda522bce37387f1b853d9095713bfaa924c8423/linuxdeploy-plugin-gtk.sh
c107b49d84edbffc6ab226ed1007e0626a4f7aa2c3a36b7782bef62351d49e94 linuxdeploy-plugin-gstreamer.sh $raw/tauri-apps/linuxdeploy-plugin-gstreamer/2a2e67491c32995a3f279ad0ecbe77abd512b42a/linuxdeploy-plugin-gstreamer.sh
992d502a248e14ab185448ddf6f6e7d25558cb84d4623c354c3af350c25fccb3 linuxdeploy-plugin-appimage.AppImage $github/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/1-alpha-20250213-1/linuxdeploy-plugin-appimage-x86_64.AppImage
2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d runtime-x86_64 $github/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64
EOT

echo "LDAI_RUNTIME_FILE=$tools/runtime-x86_64"
