import type { MediaItem } from "@/types"

/**
 * Helpers for enforcing a video's trim (`inPoint`/`outPoint`) on the live output
 * and the monitors. Native `loop` can't honor a trimmed segment (it would restart
 * the whole file at 0), so when a video is trimmed we disable the element's `loop`
 * attribute and wrap the segment ourselves in the `timeupdate` handler.
 */

/** Where trimmed playback should begin (seconds). */
export function trimStart(media: MediaItem): number {
  return media.inPoint ?? 0
}

/** Use the native `loop` attribute only when the clip isn't trimmed. */
export function nativeLoop(media: MediaItem): boolean {
  return media.loop && (media.inPoint ?? 0) === 0 && media.outPoint == null
}

/** Seek to the in-point if playback is before it (e.g. on metadata load). */
export function seekToStart(v: HTMLVideoElement, media: MediaItem): void {
  const start = trimStart(media)
  if (start > 0 && v.currentTime < start - 0.05) {
    try {
      v.currentTime = start
    } catch {
      /* metadata not ready yet */
    }
  }
}

/**
 * Handle `ended` for a looping clip that native `loop` does not cover (an
 * in-point with no out-point). Returns true when it wrapped the clip.
 */
export function loopFromStart(v: HTMLVideoElement, media: MediaItem): boolean {
  if (!media.loop) return false
  v.currentTime = trimStart(media)
  void v.play().catch(() => {})
  return true
}

/**
 * Counts the seeks and restarts made to a live clip. Both tokens only count
 * up within a take, so a larger sum is a later seek or restart. The output
 * echoes it in its start and end events.
 */
export function mediaRevision(media: MediaItem | null): number {
  return (media?.seekToken ?? 0) + (media?.restartToken ?? 0)
}

/** True once playback has reached the out-point. */
export function reachedOut(v: HTMLVideoElement, media: MediaItem): boolean {
  return media.outPoint != null && v.currentTime >= media.outPoint
}

/** What a video element last applied, so only real changes touch it. */
interface Applied {
  paused?: boolean
  restartToken?: number
  seekToken?: number
  volume?: number
}

/**
 * Bring a mounted video in line with its media settings. Only fields that
 * changed since the last call act, so a volume change never re-seeks and a
 * pause never rewinds. Tokens present at mount were already handled by
 * whoever sent them, so they do not fire again. The exception is
 * `seekAtMount`: the output's player passes it because it can mount after a
 * seek in the same take, and the main window never sends it a seek from an
 * earlier take.
 */
export function syncVideo(
  v: HTMLVideoElement,
  media: MediaItem,
  applied: Applied | null,
  withVolume: boolean,
  seekAtMount = false,
): Applied {
  const first = applied === null
  const prev = applied ?? {
    restartToken: media.restartToken,
    seekToken: seekAtMount ? undefined : media.seekToken,
  }

  if (first || media.paused !== prev.paused) {
    if (media.paused) v.pause()
    else void v.play().catch(() => {})
  }
  if (media.restartToken !== prev.restartToken && media.restartToken !== undefined) {
    v.currentTime = trimStart(media)
    if (!media.paused) void v.play().catch(() => {})
  }
  if (media.seekToken !== prev.seekToken && media.seekToken !== undefined) {
    v.currentTime = media.seekTime ?? 0
  }
  if (withVolume && (first || media.volume !== prev.volume)) {
    v.volume = media.volume ?? 1
  }

  return {
    paused: media.paused,
    restartToken: media.restartToken,
    seekToken: media.seekToken,
    volume: media.volume,
  }
}
