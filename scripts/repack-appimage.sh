# Strip host-bound libraries from a Linux AppImage and repack it with
# appimagetool.
#
# Tauri's linuxdeploy bundles the build host's copies of libraries that must
# match what the user's system runs. Ubuntu's copies break newer distros such
# as Arch:
# - libwayland-{client,egl,server,cursor}: mixed with the host's EGL/Mesa
#   stack they fail with EGL_BAD_PARAMETER and leave a blank window.
# - libpipewire-0.3: the host's ALSA PipeWire plugin (the "default" mic) and
#   libjack load against it, miss newer symbols and fail, so the mic can't
#   open. The client library must match the PipeWire daemon anyway.
# Removing them makes the AppImage use the host's copies.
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

patterns=(
  'libwayland-client.so*'
  'libwayland-egl.so*'
  'libwayland-server.so*'
  'libwayland-cursor.so*'
  'libpipewire-0.3.so*'
)
match=()
for pattern in "${patterns[@]}"; do
  [ "${#match[@]}" -gt 0 ] && match+=(-o)
  match+=(-name "$pattern")
done

removed="$(find "${root}/usr/lib" -maxdepth 2 \( "${match[@]}" \) -print -delete)"
if [ -n "$removed" ]; then
  echo "Removed bundled host-bound libraries:"
  printf '%s\n' "$removed" | sed "s|^${root}/|  |"
else
  echo "No bundled host-bound libraries found."
fi

leftover="$(find "${root}/usr/lib" -maxdepth 2 \( "${match[@]}" \))"
if [ -n "$leftover" ]; then
  echo "Failed to remove all bundled host-bound libraries:" >&2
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

# --appimage-extract keeps the AppImage's file modes, and some come out
# owner-only. Newer appimagetool refuses those because other users couldn't
# run the result.
chmod -R a+rX "$root"

repacked="${work}/repacked.AppImage"
echo "Repacking with ${tool}..."
# The runtime is the part of an AppImage that starts first. Without a file
# named here, the tool downloads the newest one.
runtime=()
[ -z "${LDAI_RUNTIME_FILE:-}" ] || runtime=(--runtime-file "$LDAI_RUNTIME_FILE")
ARCH="${ARCH:-$(uname -m)}" "$tool" --no-appstream "${runtime[@]}" "$root" "$repacked"

if [ ! -s "$repacked" ]; then
  echo "Repacked AppImage is missing or empty." >&2
  exit 1
fi

chmod +x "$repacked"
mv -f "$repacked" "$appimage_abs"
echo "Repacked ${appimage_abs} ($(du -h "$appimage_abs" | cut -f1))."
