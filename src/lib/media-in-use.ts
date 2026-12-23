import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { MediaItem } from "@/types"

/** Whether any text inside `value` is this file's path or its address. */
function names(value: unknown, file: Pick<MediaItem, "path" | "src">): boolean {
  if (typeof value === "string") return value === file.path || value === file.src
  if (value === null || typeof value !== "object") return false
  const parts = value as Record<string, unknown>
  for (const key in parts) if (names(parts[key], file)) return true
  return false
}

/**
 * Whether anything outside the media library still shows this file: a theme, a
 * deck, a schedule row, a countdown, or what is staged, on screen or held by
 * Blank. They hold the path in fields of their own, so this reads all of them
 * and a new field is covered without being listed here.
 */
export function mediaInUse(file: Pick<MediaItem, "path" | "src">): boolean {
  return [useScheduleStore, useBroadcastStore, usePresentationStore].some((store) =>
    names(store.getState(), file),
  )
}
