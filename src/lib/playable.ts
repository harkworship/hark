import type { SyntheticEvent } from "react"

declare global {
  interface Window {
    /** Loopback address Hark serves media from on Linux, set by the media_http init script. */
    __HARK_MEDIA__?: string
  }
}

const ASSET = "asset://localhost/"

/**
 * The URL a `<video>` or `<audio>` should load. WebKitGTK on Linux can't play media from
 * `asset:` (GStreamer has no handler for it), so there Hark serves media files
 * on loopback and this points the element at that server. Everywhere else it
 * returns `src` unchanged. Saved items keep their `asset:` URL, because the
 * loopback address changes every launch; only rendering goes through here.
 */
export function playable(src: string): string
export function playable(src: string | undefined): string | undefined
export function playable(src: string | undefined): string | undefined {
  const base = typeof window === "undefined" ? undefined : window.__HARK_MEDIA__
  if (!base || !src?.startsWith(ASSET)) return src
  return `${base}/${src.slice(ASSET.length)}`
}

/** Whether this is WebKitGTK playing from the loopback server, which has faults of its own. */
const fromLoopback = () => typeof window !== "undefined" && !!window.__HARK_MEDIA__

/**
 * Whether a player may use the native `loop` attribute. WebKitGTK loops
 * with a GStreamer segment seek, and over HTTP that segment ends when the last
 * bytes arrive, a few seconds before the last frame shows. A clip from the
 * loopback server then lost its last seconds on every pass after the first.
 * There the players loop on `ended` instead, which costs a short hold on the
 * last frame at each wrap.
 */
export function nativeLoopWorks(): boolean {
  return !fromLoopback()
}

/** How far before its end a clip still has a picture to show. A seek to the end itself draws none. */
const LAST_PICTURE = 0.05

/**
 * Move a player to a place in its clip. Before the clip has loaded this does
 * nothing, since WebKitGTK then stands still for good while it says it plays.
 * {@link placeAt} puts it there once it has loaded.
 */
export function goTo(v: HTMLMediaElement, seconds: number): void {
  if (v.readyState === 0) return
  v.currentTime =
    v.duration > 0 ? Math.max(0, Math.min(seconds, v.duration - LAST_PICTURE)) : seconds
}

/**
 * Put a video that has just loaded at its place. It stays out of sight until
 * it is there, or the room would see the clip's first picture for a moment.
 */
export function placeAt(v: HTMLVideoElement, seconds: number): void {
  v.style.visibility = seconds > 0 ? "hidden" : ""
  if (seconds <= 0) return
  v.addEventListener("seeked", () => void (v.style.visibility = ""), { once: true })
  goTo(v, seconds)
}

/** How long a playing player gets to move before it is freed. */
const MOVE_MS = 1000

/** The next look at each playing player. */
const looks = new WeakMap<HTMLMediaElement, ReturnType<typeof setTimeout>>()

/**
 * Free a player whenever it says it plays but stands still. WebKitGTK does
 * this after about one in twenty seeks back from the end, and now and then by
 * itself, with no event to tell. Only a pause and a play gets it going. So
 * look once a second for as long as it plays. One that is paused, over or
 * gone is let go, and `playing` starts the looks again.
 */
export function keepMoving(v: HTMLMediaElement): void {
  clearTimeout(looks.get(v))
  if (!fromLoopback() || v.paused) return
  let at = v.currentTime
  const look = () => {
    if (v.paused || v.ended || !v.isConnected) return
    if (v.currentTime === at) {
      v.pause()
      void v.play().catch(() => {})
    }
    at = v.currentTime
    looks.set(v, setTimeout(look, MOVE_MS))
  }
  looks.set(v, setTimeout(look, MOVE_MS))
}

/** Send a player that reached its end back to `start` and play it from there. */
export function playFrom(v: HTMLMediaElement, start: number): void {
  goTo(v, start)
  void v.play().catch(() => {})
  keepMoving(v)
}

/** Start a video or sound that reached its end again from the top. */
const replay = (e: SyntheticEvent<HTMLMediaElement>) => playFrom(e.currentTarget, 0)
const watch = (e: SyntheticEvent<HTMLMediaElement>) => keepMoving(e.currentTarget)

/** The `loop` props for a video or sound that plays the whole file and has no end behavior of its own. */
export function loopProps(loop: boolean | undefined): {
  loop: boolean
  onEnded?: (e: SyntheticEvent<HTMLMediaElement>) => void
  onPlaying?: (e: SyntheticEvent<HTMLMediaElement>) => void
} {
  if (!fromLoopback()) return { loop: !!loop }
  return { loop: false, onPlaying: watch, ...(loop && { onEnded: replay }) }
}

/** The props of a video that only shows what it is: silent, not playing, on its first picture. */
export const stillProps = {
  muted: true,
  playsInline: true,
  preload: "metadata",
  onLoadedMetadata: (e: SyntheticEvent<HTMLVideoElement>) => {
    // Seek just past 0 so a real frame shows.
    try {
      e.currentTarget.currentTime = 0.1
    } catch {
      /* ignore */
    }
  },
} as const
