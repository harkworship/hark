/** Photo caches the Studio's canvases share, and one way to trim them. */
import type { BroadcastTheme } from "@/types/broadcast"
import { dropUnusedImages } from "@/lib/theme-images"

/** Images the stage has loaded. */
export const stageImages = new Map<string, HTMLImageElement>()

/** Images for every tile, shared so each picture loads once. */
export const tileImages = new Map<string, HTMLImageElement>()

/** Forget stage and tile photos that no saved theme uses. */
export function trimCanvasImages(themes: readonly BroadcastTheme[]): void {
  dropUnusedImages(stageImages, themes)
  dropUnusedImages(tileImages, themes)
}
