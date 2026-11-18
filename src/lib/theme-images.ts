import type { BroadcastTheme } from "@/types/broadcast"

/** Every image URL a theme renders, which is its background image plus any image overlays. */
export function collectThemeImageUrls(theme: BroadcastTheme): string[] {
  const urls: string[] = []
  if (theme.background.type === "image" && theme.background.image?.url) {
    urls.push(theme.background.image.url)
  }
  for (const o of theme.overlays ?? []) {
    if (o.type === "image" && o.src) urls.push(o.src)
  }
  return urls
}

/**
 * Ensure every image a theme needs is loaded into `cache`. Calls `onReady` each
 * time a newly-requested image finishes (so the caller can re-render). Returns
 * true when everything is already loaded. Safe to call on every render.
 */
export function ensureThemeImages(
  theme: BroadcastTheme,
  cache: Map<string, HTMLImageElement>,
  onReady?: () => void,
): boolean {
  let allReady = true
  for (const url of collectThemeImageUrls(theme)) {
    const existing = cache.get(url)
    if (existing) {
      if (!(existing.complete && existing.naturalWidth > 0)) allReady = false
      continue
    }
    allReady = false
    const img = new Image()
    cache.set(url, img)
    img.onload = () => onReady?.()
    img.onerror = () => onReady?.()
    img.src = url
  }
  return allReady
}
