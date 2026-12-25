/** Whether a screen's window is still on its display, while that display is connected. */
import { invoke } from "@tauri-apps/api/core"
import { type Display, type Screen } from "@/lib/screens"
import { placeOf } from "./display"
import type { Watched } from "./watched"

/** How soon a window seen away from its display is looked at again, to be sure. */
export const AWAY_MS = 500

/** A window that leaves again this soon after it was put back is left where it is. */
export const PUT_BACK_MS = 60_000

const LABELS: Record<Screen, string> = { live: "live-output", stage: "stage-display" }

/**
 * Whether the window reports another display than the one it was put on. A
 * projector that drops out and is back between two looks leaves the list as
 * it was, but the desktop may have moved the window, and the room then sees
 * a bare desktop. A window that can't say where it is counts as in place, and
 * so does one on a display that mirrors its own.
 */
export async function isAway(screen: Screen, w: Watched): Promise<boolean> {
  const on = await invoke<Display | null>("plugin:window|current_monitor", {
    label: LABELS[screen],
  }).catch(() => null)
  return !!on && placeOf(on) !== w.place
}
