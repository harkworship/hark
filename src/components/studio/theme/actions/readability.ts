/** Measuring whether the words can be read. */
import type { BroadcastTheme } from "@/types/broadcast"
import { dropUnusedImages, ensureThemeImages, collectThemeImageUrls } from "@/lib/theme-images"
import { themeUi } from "../studio-ui"
import { measureReadability } from "@/lib/readability"
import { shown } from "./edit"

// Readability

/** Images the readability check has loaded, shared across measurements. */
export const readCache = new Map<string, HTMLImageElement>()

/** Forget readability photos that no saved theme uses. */
export function trimReadCache(themes: readonly BroadcastTheme[]): void {
  dropUnusedImages(readCache, themes)
}

/** Measure every sample against the theme on show. */
export function measureAll(): void {
  const t = shown()
  if (!t) return
  const { samples } = themeUi.get()
  // The check draws the theme without its video, so a verdict would be about
  // black, not the video. Say it was not checked instead.
  if (t.background.type === "video") {
    themeUi.set({ readability: samples.map(() => null), readSkipped: true })
    return
  }
  const ready = ensureThemeImages(t, readCache, () => scheduleMeasure())
  // An image still loading would read as black and pass. Wait for it. One that
  // failed is done: the output draws the fallback, so measure that.
  if (!ready && collectThemeImageUrls(t).some((u) => !readCache.get(u)?.complete)) return
  themeUi.set({
    readability: samples.map((s) => measureReadability(t, s.verse, readCache)),
    readSkipped: false,
  })
}

let measureTimer: ReturnType<typeof setTimeout> | null = null

/** Measure soon, once changes settle. */
export function scheduleMeasure(delay = 120): void {
  if (measureTimer) clearTimeout(measureTimer)
  measureTimer = setTimeout(() => {
    measureTimer = null
    measureAll()
  }, delay)
}

export function cancelMeasure(): void {
  if (measureTimer) clearTimeout(measureTimer)
  measureTimer = null
}
