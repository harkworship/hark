import type { BroadcastTheme } from "@/types/broadcast"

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

/**
 * Ensure every image a theme needs is loaded into `cache`. Calls `onReady`
 * when an image it still waits for finishes, including one another caller
 * started, so the caller can re-render. Passing the same `onReady` again
 * adds nothing. Returns true when everything is already loaded. Safe to call
 * on every render.
 */
export function ensureThemeImages(
  theme: BroadcastTheme,
  cache: Map<string, HTMLImageElement>,
  onReady?: () => void,
  layer: "all" | "foreground" = "all",
): boolean {
  let allReady = true
  for (const url of collectThemeImageUrls(theme, layer)) {
    let img = cache.get(url)
    if (img?.complete) {
      if (img.naturalWidth === 0) allReady = false
      continue
    }
    allReady = false
    const fresh = !img
    if (!img) {
      img = new Image()
      cache.set(url, img)
    }
    if (onReady) {
      img.addEventListener("load", onReady, { once: true })
      img.addEventListener("error", onReady, { once: true })
    }
    if (fresh) img.src = url
  }
  return allReady
}

/** Drop cached images that no theme in `themes` uses. */
export function dropUnusedImages(
  cache: Map<string, HTMLImageElement>,
  themes: readonly BroadcastTheme[],
): void {
  const used = new Set(themes.flatMap((t) => collectThemeImageUrls(t)))
  for (const url of cache.keys()) if (!used.has(url)) cache.delete(url)
}
