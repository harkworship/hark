#!/bin/sh
# Fetches the NDI 6 SDK from NDI's own download server and copies what Hark
# ships into sdk/ndi: the runtime library for each platform, the headers, the
# SDK license agreement and the third-party notices for libndi.
#
# The SDK comes under NDI's license agreement. The script shows it and stops
# unless you accept it, either at the prompt or with NDI_ACCEPT_LICENSE=yes.
#
# Needs curl, tar, 7z, cpio and innoextract (the Windows SDK is an Inno Setup
# installer). Run from anywhere: sh scripts/fetch-ndi-sdk.sh
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEST="$ROOT/sdk/ndi"
BASE="https://downloads.ndi.tv/SDK"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

for tool in curl tar 7z cpio innoextract; do
  command -v "$tool" > /dev/null || { echo "fetch-ndi-sdk: $tool is not installed" >&2; exit 1; }
done

echo "Downloading the NDI SDK installers..."
curl -fsSL -o "$WORK/linux.tar.gz" "$BASE/NDI_SDK_Linux/Install_NDI_SDK_v6_Linux.tar.gz" &
curl -fsSL -o "$WORK/windows.exe" "$BASE/NDI_SDK/NDI%206%20SDK.exe" &
curl -fsSL -o "$WORK/apple.pkg" "$BASE/NDI_SDK_Mac/Install_NDI_SDK_v6_Apple.pkg" &
wait

# Linux: a self-extracting script with the tarball after a marker line.
mkdir "$WORK/linux"
tar -xzf "$WORK/linux.tar.gz" -C "$WORK/linux"
installer="$WORK/linux/Install_NDI_SDK_v6_Linux.sh"
start=$(awk '/^__NDI_ARCHIVE_BEGIN__/ { print NR + 1; exit 0 }' "$installer")
tail -n +"$start" "$installer" | tar -xz -C "$WORK/linux"
LINUX="$WORK/linux/NDI SDK for Linux"

${PAGER:-more} "$LINUX/NDI SDK License Agreement.txt"
if [ "${NDI_ACCEPT_LICENSE:-}" != "yes" ]; then
  printf 'Do you accept the NDI SDK license agreement? Type yes to continue: '
  read -r answer
  [ "$answer" = "yes" ] || { echo "fetch-ndi-sdk: license not accepted, nothing copied" >&2; exit 1; }
fi

# Windows: an Inno Setup installer.
innoextract -q -d "$WORK/windows" -I app/Bin/x64 -I app/Include "$WORK/windows.exe" > /dev/null

# macOS: a flat pkg whose payload is a gzipped cpio archive.
mkdir "$WORK/apple"
(cd "$WORK/apple" && 7z x -y "$WORK/apple.pkg" > /dev/null || true)
(cd "$WORK/apple" && cpio -idm "./NDI SDK for Apple/lib/macOS/libndi.dylib" < Payload~ 2> /dev/null)

mkdir -p "$DEST/linux" "$DEST/windows" "$DEST/macos" "$DEST/include"
rm -f "$DEST"/include/*.h
cp "$LINUX"/lib/x86_64-linux-gnu/libndi.so.6.*.* "$DEST/linux/libndi.so"
cp "$WORK/windows/app/Bin/x64/Processing.NDI.Lib.x64.dll" "$DEST/windows/"
cp "$WORK/apple/NDI SDK for Apple/lib/macOS/libndi.dylib" "$DEST/macos/"
cp "$LINUX"/include/*.h "$DEST/include/"
cp "$LINUX/NDI SDK License Agreement.txt" "$LINUX/licenses/libndi_licenses.txt" "$LINUX/Version.txt" "$DEST/"

echo "Copied $(cat "$DEST/Version.txt") to sdk/ndi"
