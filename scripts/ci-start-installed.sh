#!/usr/bin/env bash
# Starts an installed Hark and waits until its log says that everything the
# installer brought works: the Bible library, the page talking to Rust, and the
# model that finds verses by meaning. For release.yml, on a computer Hark has
# never run on.
#
# Usage: bash scripts/ci-start-installed.sh <the program to start>
set -euo pipefail

program="$1"
id=com.hijackermills.hark
case "$(uname -s)" in
  Linux)
    XDG_DATA_HOME="$(mktemp -d)" XDG_CONFIG_HOME="$(mktemp -d)" XDG_CACHE_HOME="$(mktemp -d)"
    export XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME
    log="$XDG_DATA_HOME/$id/logs/Hark.log"
    ;;
  Darwin) log="$HOME/Library/Logs/$id/Hark.log" ;;
  *) log="$(cygpath "$LOCALAPPDATA")/$id/logs/Hark.log" ;;
esac
if [ -e "$log" ]; then
  echo "Hark has run on this computer before: $log" >&2
  exit 1
fi

"$program" &
hark=$!
trap 'kill "$hark" 2> /dev/null || true' EXIT

waiting=("Library opened from" "Active translation set to" "Verse embeddings loaded")
for ((second = 0; second < 180; second++)); do
  if ! kill -0 "$hark" 2> /dev/null; then
    echo "::error::Hark closed by itself after $second seconds."
    break
  fi
  while [ "${#waiting[@]}" -gt 0 ] && grep -qsF "${waiting[0]}" "$log"; do
    waiting=("${waiting[@]:1}")
  done
  if [ "${#waiting[@]}" -eq 0 ]; then
    if grep -F "[PANIC]" "$log"; then break; fi
    echo "Hark started in $second seconds."
    exit 0
  fi
  sleep 1
done
echo "::error::Hark didn't start properly. Its log never said: ${waiting[*]:-that it started without a panic}"
cat "$log" || true
exit 1
