import type { BroadcastTheme } from "@/types/broadcast"
import { canvasFilters } from "./verse-drawing/filtered-photo"

/**
 * Every image URL a theme renders, which is its background image plus any
 * image overlays. The foreground layer draws only the overlays in front.
 */
export function collectThemeImageUrls(
  theme: BroadcastTheme,
  layer: "all" | "foreground" = "all",
): string[] {
  const urls: string[] = []
  if (layer === "all" && theme.background.type === "image" && theme.background.image?.url) {
    urls.push(theme.background.image.url)
  }
  for (const o of theme.overlays ?? []) {
    if (o.type === "image" && o.src && (layer === "all" || o.layer === "front")) urls.push(o.src)
  }
  return urls
}

/** A picture that couldn't be loaded is tried again after this long, not on every draw. */
export const RETRY_MS = 5_000

/** When each picture that couldn't be loaded was given up on. */
const failedAt = new WeakMap<HTMLImageElement, number>()

const isBroken = (img: HTMLImageElement) => img.complete && img.naturalWidth === 0

/**
 * Ensure every image a theme needs is loaded into `cache`. Calls `onReady`
 * when an image it still waits for finishes, including one another caller
 * started, so the caller can re-render. Passing the same `onReady` again
 * adds nothing. Returns true when everything is already loaded. Safe to call
 * on every render. One that failed a while ago is tried again, since its drive
 * may be back.
 *
 * `readable` asks for Hark's own files (the `asset:` scheme) with crossOrigin,
 * so a canvas that draws them can still be read. WebKit won't read a canvas
 * after it draws one that didn't ask. Where the canvas has no filter they are
 * always asked for that way, because Hark reads a photo to filter it. Pictures
 * from the web are left as they are, since most don't allow it and would fail
 * to load.
 */
export function ensureThemeImages(
  theme: BroadcastTheme,
  cache: Map<string, HTMLImageElement>,
  onReady?: () => void,
  layer: "all" | "foreground" = "all",
  readable = false,
): boolean {
  let allReady = true
  const ask = readable || !canvasFilters()
  for (const url of collectThemeImageUrls(theme, layer)) {
    let img = cache.get(url)
    if (img && isBroken(img) && Date.now() - (failedAt.get(img) ?? 0) >= RETRY_MS) img = undefined
    if (img?.complete) {
      if (isBroken(img)) allReady = false
      continue
    }
    allReady = false
    const fresh = !img
    if (!img) {
      img = new Image()
      if (ask && /^(asset:|https?:\/\/asset\.localhost\/)/.test(url)) {
        img.crossOrigin = "anonymous"
      }
      cache.set(url, img)
      const loading = img
      img.addEventListener("error", () => failedAt.set(loading, Date.now()), { once: true })
    }
    if (onReady) {
      img.addEventListener("load", onReady, { once: true })
      img.addEventListener("error", onReady, { once: true })
    }
    if (fresh) img.src = url
  }
  return allReady
}

/** The URL of a picture this theme draws that couldn't be loaded, if there is one. */
export function brokenThemeImage(
  theme: BroadcastTheme,
  cache: ReadonlyMap<string, HTMLImageElement>,
): string | undefined {
  return collectThemeImageUrls(theme).find((url) => {
    const img = cache.get(url)
    return img && isBroken(img)
  })
}

/** Drop cached images that no theme in `themes` uses. */
export function dropUnusedImages(
  cache: Map<string, HTMLImageElement>,
  themes: readonly BroadcastTheme[],
): void {
  const used = new Set(themes.flatMap((t) => collectThemeImageUrls(t)))
  for (const url of cache.keys()) if (!used.has(url)) cache.delete(url)
}
