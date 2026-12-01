#!/usr/bin/env bash
# Strip bundled libwayland-{client,egl,server,cursor}.so* from a Linux AppImage
# and repack it with appimagetool.
#
# Tauri's linuxdeploy bundles the build host's libwayland-* into the AppImage.
# On newer distros running Wayland (such as Arch/Hyprland), mixing Ubuntu's
# libwayland with the host's EGL/Mesa stack fails with EGL_BAD_PARAMETER and
# leaves a blank window. Removing those four libraries lets the AppImage use
# the host's Wayland libraries instead.
#
# Usage: bash scripts/repack-appimage.sh [path/to/Hark.AppImage]
set -euo pipefail

if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [path/to/Hark.AppImage]" >&2
  exit 1
fi

if [ "$#" -eq 1 ]; then
  appimage="$1"
else
  target_dir="${CARGO_TARGET_DIR:-src-tauri/target}"
  shopt -s nullglob
  matches=("${target_dir}/release/bundle/appimage/"*.AppImage)
  shopt -u nullglob
  if [ "${#matches[@]}" -eq 0 ]; then
    echo "No AppImage found under ${target_dir}/release/bundle/appimage/." >&2
    echo "Build one first or pass its path explicitly." >&2
    exit 1
  elif [ "${#matches[@]}" -gt 1 ]; then
    echo "Multiple AppImages found under ${target_dir}/release/bundle/appimage/:" >&2
    printf '  %s\n' "${matches[@]}" >&2
    echo "Pass the path you want to repack explicitly." >&2
    exit 1
  fi
  appimage="${matches[0]}"
fi

if [ ! -f "$appimage" ]; then
  echo "AppImage not found: $appimage" >&2
  exit 1
fi

appimage_abs="$(readlink -f "$appimage")"
appimage_dir="$(dirname "$appimage_abs")"

if [ ! -x "$appimage_abs" ]; then
  chmod +x "$appimage_abs"
fi

# Work beside the AppImage so extraction stays off small root partitions and
# the final mv is an atomic rename on the same filesystem.
work="$(mktemp -d "${appimage_dir}/.repack-appimage.XXXXXX")"
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

echo "Extracting $(basename "$appimage_abs")..."
(
  cd "$work"
  "$appimage_abs" --appimage-extract >/dev/null
)

root="${work}/squashfs-root"
if [ ! -d "${root}/usr/lib" ]; then
  echo "Unexpected AppImage layout: ${root}/usr/lib is missing." >&2
  exit 1
fi

removed="$(
  find "${root}/usr/lib" -maxdepth 2 \
    \( -name 'libwayland-client.so*' \
    -o -name 'libwayland-egl.so*' \
    -o -name 'libwayland-server.so*' \
    -o -name 'libwayland-cursor.so*' \) \
    -print -delete
)"

if [ -n "$removed" ]; then
  echo "Removed bundled Wayland libraries:"
  printf '%s\n' "$removed" | sed "s|^${root}/|  |"
else
  echo "No bundled libwayland-{client,egl,server,cursor} libraries found."
fi

leftover="$(
  find "${root}/usr/lib" -maxdepth 2 \
    \( -name 'libwayland-client.so*' \
    -o -name 'libwayland-egl.so*' \
    -o -name 'libwayland-server.so*' \
    -o -name 'libwayland-cursor.so*' \)
)"
if [ -n "$leftover" ]; then
  echo "Failed to remove all bundled Wayland libraries:" >&2
  printf '  %s\n' "$leftover" >&2
  exit 1
fi

tool=""
if [ -n "${APPIMAGETOOL:-}" ]; then
  if [ ! -x "$APPIMAGETOOL" ]; then
    echo "APPIMAGETOOL is not executable: $APPIMAGETOOL" >&2
    exit 1
  fi
  tool="$APPIMAGETOOL"
elif command -v appimagetool >/dev/null 2>&1; then
  tool="$(command -v appimagetool)"
else
  plugin_cache="${XDG_CACHE_HOME:-$HOME/.cache}/tauri/linuxdeploy-plugin-appimage.AppImage"
  if [ -f "$plugin_cache" ]; then
    mkdir -p "${work}/tool"
    (
      cd "${work}/tool"
      "$plugin_cache" --appimage-extract >/dev/null
    )
    candidate="${work}/tool/squashfs-root/usr/bin/appimagetool"
    if [ -x "$candidate" ]; then
      tool="$candidate"
    fi
  fi
fi

if [ -z "$tool" ]; then
  echo "Could not find appimagetool on PATH, in \$APPIMAGETOOL, or in Tauri's cache." >&2
  exit 1
fi

repacked="${work}/repacked.AppImage"
echo "Repacking with ${tool}..."
ARCH="${ARCH:-$(uname -m)}" "$tool" --no-appstream "$root" "$repacked"

if [ ! -s "$repacked" ]; then
  echo "Repacked AppImage is missing or empty." >&2
  exit 1
fi

chmod +x "$repacked"
mv -f "$repacked" "$appimage_abs"
echo "Repacked ${appimage_abs} ($(du -h "$appimage_abs" | cut -f1))."
