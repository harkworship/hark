import { goTo, keepMoving, nativeLoopWorks, placeAt, playFrom } from "@/lib/playable"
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

/**
 * Use the native `loop` attribute only when the clip isn't trimmed and native
 * looping plays the whole clip (see {@link nativeLoopWorks}). Otherwise the
 * players wrap it on `ended` or at the out-point.
 */
export function nativeLoop(media: MediaItem): boolean {
  return media.loop && (media.inPoint ?? 0) === 0 && media.outPoint == null && nativeLoopWorks()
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
 * Where a seek asked the clip to be, unless a restart came after it. The
 * store numbers both from one counter, so the higher one is the later one.
 */
export function askedPlace(media: MediaItem): number | undefined {
  const { seekToken = 0, restartToken = 0 } = media
  return seekToken > restartToken ? media.seekTime : undefined
}

/** Where a player that loads its clip now belongs. */
const placeOf = (media: MediaItem) => askedPlace(media) ?? trimStart(media)

/**
 * Keep a player that begins to load its clip out of sight if the clip does not
 * start at its first picture, which it can draw before it says it has loaded.
 * {@link startAt} brings it back.
 */
export function hideUntilPlaced(v: HTMLVideoElement, media: MediaItem): void {
  if (placeOf(media) > 0) v.style.visibility = "hidden"
}

/** Put a player that has just loaded its clip where the clip is. A seek made before that had to wait. */
export function startAt(v: HTMLVideoElement, media: MediaItem): void {
  placeAt(v, placeOf(media))
}

/**
 * Handle `ended` for a looping clip that native `loop` does not cover (an
 * in-point with no out-point). Returns true when it wrapped the clip.
 */
export function loopFromStart(v: HTMLVideoElement, media: MediaItem): boolean {
  if (!media.loop) return false
  playFrom(v, trimStart(media))
  return true
}

/** Wrap a looping clip at its out-point. A paused one goes back too, and stays paused. */
export function loopFromOut(v: HTMLVideoElement, media: MediaItem): void {
  v.currentTime = trimStart(media)
  keepMoving(v)
}

/** True once playback has reached the out-point. */
export function reachedOut(v: HTMLVideoElement, media: MediaItem): boolean {
  return media.outPoint != null && v.currentTime >= media.outPoint
}

/**
 * True when the player has nothing left to play: at its real end or its
 * out-point. Chrome and WebKitGTK report `ended` false once `loop` is set, even
 * at the end, so the real end also counts as currentTime reaching duration.
 */
export function atEnd(v: HTMLVideoElement, media: MediaItem): boolean {
  return v.ended || reachedOut(v, media) || (v.duration > 0 && v.currentTime >= v.duration)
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
 * seek in the same take, and every seek it is sent belongs to its take.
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

  const restart = media.restartToken !== prev.restartToken && media.restartToken !== undefined
  const seek = media.seekToken !== prev.seekToken && media.seekToken !== undefined
  if (first || media.paused !== prev.paused) {
    if (media.paused) v.pause()
    // A player at its end or out-point stays on its last frame unless a seek
    // or restart moves it. `play()` there would start it again from 0 or play
    // trimmed footage. A looping clip goes back to its trim start.
    else if (!atEnd(v, media) || restart || seek) void v.play().catch(() => {})
    else if (media.loop) playFrom(v, trimStart(media))
  }
  if (restart) {
    if (media.paused) goTo(v, trimStart(media))
    else playFrom(v, trimStart(media))
  }
  if (seek) goTo(v, media.seekTime ?? 0)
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
