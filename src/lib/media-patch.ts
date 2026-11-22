import { useMediaStore } from "@/stores/media-store"
import type { MediaItem } from "@/types"

// These settings are saved on the library item so they persist across sessions.
const STICKY_KEYS = [
  "fit",
  "loop",
  "mute",
  "volume",
  "onEnd",
  "inPoint",
  "outPoint",
  "frame",
] as const

/**
 * Apply a patch to the stage, and save fit, loop, mute, volume, end
 * behavior and framing back to the library item so they persist across sessions.
 */
export function stickyPatch(media: MediaItem, onPatch: (patch: Partial<MediaItem>) => void) {
  return (patch: Partial<MediaItem>) => {
    onPatch(patch)
    const sticky: Partial<MediaItem> = {}
    for (const k of STICKY_KEYS) {
      // Reset sends no frame, and that has to reach the library too.
      const given = k === "frame" ? k in patch : patch[k] !== undefined
      if (given) (sticky as Record<string, unknown>)[k] = patch[k]
    }
    if (Object.keys(sticky).length > 0) {
      useMediaStore.getState().updateItem(media.id, sticky)
    }
  }
}
