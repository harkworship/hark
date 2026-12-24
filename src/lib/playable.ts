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

/**
 * Whether a player may use the native `loop` attribute. WebKitGTK loops
 * with a GStreamer segment seek, and over HTTP that segment ends when the last
 * bytes arrive, a few seconds before the last frame shows. A clip from the
 * loopback server then lost its last seconds on every pass after the first.
 * There the players loop on `ended` instead, which costs a short hold on the
 * last frame at each wrap.
 */
export function nativeLoopWorks(): boolean {
  return typeof window === "undefined" || !window.__HARK_MEDIA__
}

/** How long a player sent back to its start gets to move, and how often it is freed. */
const MOVE_MS = 1000
const MOVE_TRIES = 5

/** The next look at each player that was sent back. */
const looks = new WeakMap<HTMLMediaElement, ReturnType<typeof setTimeout>>()

/**
 * Free a player that says it plays but stands still. WebKitGTK does this
 * after about one in twenty seeks back from the end, with no event to tell,
 * and only a pause and a play gets it going. So look once a second until the
 * picture moves, a few times at most. A paused or removed player is let go.
 */
export function keepMoving(v: HTMLMediaElement): void {
  clearTimeout(looks.get(v))
  if (v.paused) return
  let at = v.currentTime
  let tries = 0
  const look = () => {
    if (v.paused || !v.isConnected) return
    if (v.currentTime !== at) {
      // The first look may only see the seek land, so it takes a second to be sure.
      if (tries > 0) return
      at = v.currentTime
    } else {
      v.pause()
      void v.play().catch(() => {})
    }
    if (++tries <= MOVE_TRIES) looks.set(v, setTimeout(look, MOVE_MS))
  }
  looks.set(v, setTimeout(look, MOVE_MS))
}

/** Send a player that reached its end back to `start` and play it from there. */
export function playFrom(v: HTMLMediaElement, start: number): void {
  v.currentTime = start
  void v.play().catch(() => {})
  keepMoving(v)
}

/** Start a video or sound that reached its end again from the top. */
const replay = (e: SyntheticEvent<HTMLMediaElement>) => playFrom(e.currentTarget, 0)

/** The `loop` props for a video or sound that loops the whole file and has no end behavior of its own. */
export function loopProps(loop: boolean | undefined): {
  loop: boolean
  onEnded?: (e: SyntheticEvent<HTMLMediaElement>) => void
} {
  if (!loop || nativeLoopWorks()) return { loop: !!loop }
  return { loop: false, onEnded: replay }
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
