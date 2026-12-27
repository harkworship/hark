/** What to say was on screen when a display is lost. */
import { roomSees, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { frameKeys, heldFrame } from "../outputs"
import type { Watched } from "./watched"

/**
 * The frame the backend last took for the room screen, said the way the
 * island's on-air pill says it. A Take the backend refused changed Program
 * but not that frame. With `kept`, it is the frame the room kept from before
 * this window loaded, which is up on the room screen.
 */
export function lastSent(): { title: string | null; kept: boolean } {
  const held = heldFrame()
  if (held.kept) return { title: keptTitle(), kept: true }
  const s = useBroadcastStore.getState()
  const sent = held.keys === frameKeys(s.programBackgroundKey, s.programForegroundKey)
  return {
    title: roomSees(s) && sent ? programTitle() : useOutputStore.getState().retainedTitle,
    kept: false,
  }
}

/** What the island's card names as on screen when a loss is noticed. */
export function noticed(): Pick<Watched, "onScreen" | "kept"> {
  const { title, kept } = lastSent()
  return { onScreen: title, kept }
}

/** What Program shows, said the way the island's on-air pill says it. */
function programTitle(): string {
  const s = useBroadcastStore.getState()
  if (s.logoUp) return "Logo"
  if (s.programCountdown) return "Countdown"
  const named = s.program?.reference ?? s.programMedia?.name
  if (named) return named
  const item = useScheduleStore.getState().liveItem
  if (item?.kind === "scripture") return item.reference
  if (item?.kind === "media") return item.media.name
  return item?.title ?? "A slide"
}

/** What the frame the room kept shows, while the room screen is up. */
export function keptTitle(): string | null {
  const out = useOutputStore.getState()
  return roomShowsRetained(out) ? out.retainedTitle : null
}
