import type { SyntheticEvent } from "react"

declare global {
  interface Window {
    /** Loopback address Hark serves media from on Linux, set by the media_http init script. */
    __HARK_MEDIA__?: string
  }
}

const ASSET = "asset://localhost/"

/**
 * The URL a `<video>` should load. WebKitGTK on Linux can't play media from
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
 * Whether a `<video>` may use the native `loop` attribute. WebKitGTK loops
 * with a GStreamer segment seek, and over HTTP that segment ends when the last
 * bytes arrive, a few seconds before the last frame shows. A clip from the
 * loopback server then lost its last seconds on every pass after the first.
 * There the players loop on `ended` instead, which costs a short hold on the
 * last frame at each wrap.
 */
export function nativeLoopWorks(): boolean {
  return typeof window === "undefined" || !window.__HARK_MEDIA__
}

/** Start a video that reached its end again from the top. */
function replay(e: SyntheticEvent<HTMLVideoElement>) {
  const v = e.currentTarget
  v.currentTime = 0
  void v.play().catch(() => {})
}

/** The `loop` props for a video background that loops the whole file and has no end behavior of its own. */
export function loopProps(loop: boolean | undefined): {
  loop: boolean
  onEnded?: (e: SyntheticEvent<HTMLVideoElement>) => void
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
