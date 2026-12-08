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
