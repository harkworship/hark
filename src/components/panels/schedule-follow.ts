import { afterAim } from "@/lib/aim"
import { afterPresses } from "@/lib/double-click"
import { fadeEdges } from "@/lib/fade-edges"
import { scrollBehavior } from "@/lib/motion"
import { useScheduleStore } from "@/stores/schedule-store"

type Followed = "picked" | "live"

/** The picked and live items each schedule box last scrolled to. Kept while it is off the desk. */
const seenBy = new WeakMap<HTMLElement, Partial<Record<Followed, string | null>>>()

/** A schedule row in the box, by the id of its item. */
function rowFor(box: HTMLElement, id: string | null) {
  const idx = useScheduleStore.getState().items.findIndex((i) => i.id === id)
  return box.querySelector(`[data-schedule-idx="${idx}"]`)
}

/** Move the rows once `wait` lets them, and after React has painted them. */
function mover(box: HTMLElement, wait: typeof afterPresses) {
  let frame = 0
  let callOff = () => {}
  const drop = () => {
    callOff()
    cancelAnimationFrame(frame)
  }
  const go = (move: () => void) => {
    drop()
    callOff = wait(box, () => (frame = requestAnimationFrame(move)))
  }
  return { go, drop }
}

/** Scroll the picked or live item into view when it changes. */
function follow(box: HTMLElement, what: Followed) {
  const { go, drop } = mover(box, afterPresses)
  const check = (id: string | null) => {
    // A queued scroll is dropped even when nothing differs from what was
    // seen, since A to B and back to A before the frame must not show B.
    drop()
    if (seenBy.get(box)?.[what] === id) return
    // It only counts as seen once scrolled, so a box hidden before the frame
    // scrolls when it shows again.
    go(() => {
      rowFor(box, id)?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" })
      seenBy.set(box, { ...seenBy.get(box), [what]: id })
    })
  }
  return { check, drop }
}

/**
 * Scroll the item just heard into view. Nobody pressed for it, so it waits for
 * the pointer to leave the rows or rest. A row out of view whose light went out
 * meanwhile lights up again, or the list would move with nothing to show why.
 */
function followHeard(box: HTMLElement) {
  const { go, drop } = mover(box, afterAim)
  let lit: string | null = null
  const check = (id: string | null) => {
    if (id === lit) return
    lit = id
    if (!id) return
    go(() => {
      const row = rowFor(box, id)
      if (!row) return
      const [at, view] = [row.getBoundingClientRect(), box.getBoundingClientRect()]
      const hidden = at.top < view.top || at.bottom > view.bottom
      row.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" })
      if (!hidden || lit) return
      lit = id
      useScheduleStore.getState().flashItem(id)
    })
  }
  return { check, drop }
}

/**
 * Scroll the item picked, live or just heard into view when it changes.
 * A return to the desk only scrolls for a change made while away, so a list
 * the operator scrolled stays put. Stable, so it binds once per showing.
 */
export function followSchedule(box: HTMLDivElement | null) {
  if (!box) return
  const picked = follow(box, "picked")
  const live = follow(box, "live")
  const heard = followHeard(box)
  const check = (s: ReturnType<typeof useScheduleStore.getState>) => {
    picked.check(s.activeItemId)
    live.check(s.liveItem?.id ?? null)
    heard.check(s.highlightedId)
  }
  check(useScheduleStore.getState())
  const off = useScheduleStore.subscribe(check)
  const unfade = fadeEdges(box)
  return () => {
    off()
    picked.drop()
    live.drop()
    heard.drop()
    unfade?.()
  }
}
