#!/bin/sh
# Fetches the NDI 6 SDK from NDI's own download server and copies what Hark
# needs into sdk/ndi: the runtime library for each platform, the headers, the
# SDK license agreement and the third-party notices for libndi. The SDK is
# never committed or hosted by us; installer builds stage it from sdk/ndi.
#
# The SDK comes under NDI's license agreement. The script shows it and stops
# unless you accept it, either at the prompt or with NDI_ACCEPT_LICENSE=yes
# (for CI: setting it means you have read and accept the agreement).
#
# Usage: sh scripts/fetch-ndi-sdk.sh [linux] [windows] [macos]
# With no platform it fetches all three. Every run needs curl and tar; the
# Windows runtime also needs innoextract (an Inno Setup installer) and the
# macOS one needs 7z (or 7zz) and cpio.
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEST="$ROOT/sdk/ndi"
BASE="https://downloads.ndi.tv/SDK"

# What NDI's three downloads held on 23 December 2026. These files go into every
# installer, so anything else stops here. When NDI puts out a new SDK, check it is
# theirs and that Hark works with it, then change the sum.
LINUX_SUM=1b066cca076d3e8b49a5f1dc7fbf77065967256807e3cb5ea387c574176eace6
WINDOWS_SUM=f37604ee01cb788ccb954b5b4e5888328ea391d9610e9a8eab65ac68191784ba
MACOS_SUM=4e0781be36a46d50224e2af6c483db8e26c1606870d18e80b906ab3b0f6fbb30

[ "$#" -gt 0 ] || set -- linux windows macos
want_linux=no want_windows=no want_macos=no
tools="curl tar"
for platform in "$@"; do
  case "$platform" in
    linux) want_linux=yes ;;
    windows) want_windows=yes tools="$tools innoextract" ;;
    macos) want_macos=yes tools="$tools cpio" ;;
    *) echo "fetch-ndi-sdk: unknown platform $platform (use linux, windows or macos)" >&2; exit 1 ;;
  esac
done
for tool in $tools; do
  command -v "$tool" > /dev/null || { echo "fetch-ndi-sdk: $tool is not installed" >&2; exit 1; }
done
if [ "$want_macos" = yes ]; then
  SEVENZIP=$(command -v 7z || command -v 7zz) || { echo "fetch-ndi-sdk: 7z is not installed" >&2; exit 1; }
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

download() {
  curl -fsSL --retry 3 -o "$WORK/$1" "$BASE/$2"
}

# macOS has shasum and no sha256sum.
check_sum() {
  if command -v sha256sum > /dev/null; then sum=$(sha256sum "$WORK/$1"); else sum=$(shasum -a 256 "$WORK/$1"); fi
  [ "${sum%% *}" = "$2" ] && return
  echo "fetch-ndi-sdk: $1 isn't the file this script was checked with (it is ${sum%% *})." >&2
  echo "NDI may have put out a new SDK. Check it, then change the sum in scripts/fetch-ndi-sdk.sh." >&2
  exit 1
}

# The Linux SDK is always fetched: it carries the license, notices and headers.
echo "Downloading the NDI SDK from downloads.ndi.tv..."
download linux.tar.gz NDI_SDK_Linux/Install_NDI_SDK_v6_Linux.tar.gz &
pids=$!
if [ "$want_windows" = yes ]; then
  download windows.exe NDI_SDK/NDI%206%20SDK.exe &
  pids="$pids $!"
fi
if [ "$want_macos" = yes ]; then
  download apple.pkg NDI_SDK_Mac/Install_NDI_SDK_v6_Apple.pkg &
  pids="$pids $!"
fi
for pid in $pids; do
  wait "$pid" || { echo "fetch-ndi-sdk: a download from downloads.ndi.tv failed" >&2; exit 1; }
done

check_sum linux.tar.gz "$LINUX_SUM"
[ "$want_windows" = no ] || check_sum windows.exe "$WINDOWS_SUM"
[ "$want_macos" = no ] || check_sum apple.pkg "$MACOS_SUM"

# Linux: a self-extracting script with the tarball after a marker line.
mkdir "$WORK/linux"
tar -xzf "$WORK/linux.tar.gz" -C "$WORK/linux"
installer="$WORK/linux/Install_NDI_SDK_v6_Linux.sh"
start=$(awk '/^__NDI_ARCHIVE_BEGIN__/ { print NR + 1; exit 0 }' "$installer")
tail -n +"$start" "$installer" | tar -xz -C "$WORK/linux"
LINUX="$WORK/linux/NDI SDK for Linux"

if [ "${NDI_ACCEPT_LICENSE:-}" = "yes" ]; then
  echo "NDI SDK license accepted through NDI_ACCEPT_LICENSE=yes."
else
  if [ ! -t 0 ]; then
    echo "fetch-ndi-sdk: can't ask about the NDI SDK license without a terminal." >&2
    echo "Read it at https://ndi.link/ndisdk_license and set NDI_ACCEPT_LICENSE=yes to accept it." >&2
    exit 1
  fi
  ${PAGER:-more} "$LINUX/NDI SDK License Agreement.txt"
  printf 'Do you accept the NDI SDK license agreement? Type yes to continue: '
  read -r answer || answer=
  [ "$answer" = "yes" ] || { echo "fetch-ndi-sdk: license not accepted, nothing copied" >&2; exit 1; }
fi

mkdir -p "$DEST/include"
rm -f "$DEST"/include/*.h
cp "$LINUX"/include/*.h "$DEST/include/"
cp "$LINUX/NDI SDK License Agreement.txt" "$LINUX/licenses/libndi_licenses.txt" "$LINUX/Version.txt" "$DEST/"

if [ "$want_linux" = yes ]; then
  mkdir -p "$DEST/linux"
  cp "$LINUX"/lib/x86_64-linux-gnu/libndi.so.6.*.* "$DEST/linux/libndi.so"
fi

if [ "$want_windows" = yes ]; then
  # A folder's name alone: innoextract on Windows wants "\" in a longer path, and "/" elsewhere.
  innoextract -q -d "$WORK/windows" -I x64 "$WORK/windows.exe" > /dev/null
  mkdir -p "$DEST/windows"
  cp "$WORK/windows/app/Bin/x64/Processing.NDI.Lib.x64.dll" "$DEST/windows/"
fi

if [ "$want_macos" = yes ]; then
  # A flat pkg whose payload is a gzipped cpio archive.
  mkdir "$WORK/apple"
  (cd "$WORK/apple" && "$SEVENZIP" x -y "$WORK/apple.pkg" > /dev/null || true)
  (cd "$WORK/apple" && cpio -idm "./NDI SDK for Apple/lib/macOS/libndi.dylib" < Payload~ 2> /dev/null)
  mkdir -p "$DEST/macos"
  cp "$WORK/apple/NDI SDK for Apple/lib/macOS/libndi.dylib" "$DEST/macos/"
fi

echo "Copied $(cat "$DEST/Version.txt") ($*) to sdk/ndi"
