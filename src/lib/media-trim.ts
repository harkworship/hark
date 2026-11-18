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

/** Use the native `loop` attribute only when the clip is NOT trimmed. */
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

/** True once playback has reached the out-point. */
export function reachedOut(v: HTMLVideoElement, media: MediaItem): boolean {
  return media.outPoint != null && v.currentTime >= media.outPoint
}
