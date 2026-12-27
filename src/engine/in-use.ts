/** What the room and the schedule have of something in the library, asked before it is removed. */
import { programShowsItem, useScheduleStore } from "@/stores/schedule-store"
import { isLogoUp, useBroadcastStore } from "@/stores/broadcast-store"
import type { ScheduleItem } from "@/types"

/**
 * What removing it does to the screen and the schedule, in the operator's
 * words. Empty when neither has it. `goes` is for a PowerPoint deck: its slide
 * pictures are deleted with it, so it leaves the screen and the schedule too.
 */
export function inUse(is: (item: ScheduleItem) => boolean, goes = false): string {
  const { items, liveItem } = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  const live = liveItem && is(liveItem) ? liveItem : null
  const by = isLogoUp(bs) ? "Logo" : "Blank"
  const said: string[] = []
  if (programShowsItem(bs, live))
    said.push(
      goes
        ? "It is on screen now, so the screen goes empty."
        : "It is on screen now and stays up until you show something else.",
    )
  else if (live && bs.preBlackSource?.startsWith(`${live.id}|`))
    said.push(
      goes
        ? `${by} is holding it, so ${by} can't bring it back.`
        : `${by} is holding it and can still bring it back.`,
    )
  if (items.some(is))
    said.push(goes ? "It leaves the schedule too." : "Its row in the schedule stays.")
  return said.join(" ")
}
