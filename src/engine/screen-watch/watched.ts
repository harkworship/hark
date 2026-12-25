/** What the watch knows about the display under one screen. */
import { isOwnName, type Display } from "@/lib/screens"
import { type LostWhy } from "../island"
import { nameOf, placeOf, sameDisplay, sameSize, sizeOf } from "./display"

export interface Watched {
  /** The display's own name, which can be missing or shared by two displays. */
  name: string | null
  /** The name the Screens dialog shows for it. */
  label: string
  /** Where it sat and how big it was when the watch began. */
  place: string
  /**
   * The most displays seen with this name at once. With two, the place tells
   * them apart.
   */
  twins: number
  /** The most displays seen with this name and size at once, this one included. */
  lookalikes: number
  /**
   * The display is the screen's choice, so the watch keeps the choice in step
   * with it. Not when the backend put the window elsewhere.
   */
  keep: boolean
  lost: boolean
  /** Why it counts as lost, for the island's card. */
  why: LostWhy
  /** The last look found the window on another display. The next one makes sure. */
  away: boolean
  /** Moving the window back failed, so the watch waits for the operator. */
  failed: boolean
  /** What the backend last took for the room screen when the loss was noticed. */
  onScreen: string | null
  /** That was the frame the room kept from before this window loaded. */
  kept: boolean
}

/** Displays a watch can't tell apart by sight: same name and size. */
function lookalikesOf(monitors: Display[], m: Display): number {
  return monitors.filter((o) => o.name === m.name && sameSize(o, m)).length
}

/**
 * Start watching `m`. When `m` is already gone from `monitors`, it still
 * counts itself, so a display left with its name never passes for it.
 */
export function watch(monitors: Display[], m: Display, index: number, keep: boolean): Watched {
  const list = monitors.some((o) => sameDisplay(o, m)) ? monitors : [...monitors, m]
  return {
    name: m.name,
    label: nameOf(m, index),
    place: placeOf(m),
    twins: isOwnName(m.name) ? list.filter((o) => o.name === m.name).length : 0,
    lookalikes: lookalikesOf(list, m),
    keep,
    lost: false,
    why: "missing",
    away: false,
    failed: false,
    onScreen: null,
    kept: false,
  }
}

/**
 * Where the watched display is in the list now, or -1 when it is gone. A
 * display with a name of its own may move to another port and is still
 * found, in the same mode, as `matchDisplay` finds a pick. One that shares
 * its name with another, has none, or has a Windows slot name must keep its
 * place and size, so another display never stands in for it. When one of
 * two look-alike displays goes, the one left can take the lost one's place,
 * so that counts as gone too: the watch can't tell which one went.
 */
export function findDisplay(
  monitors: Display[],
  w: Pick<Watched, "name" | "place" | "twins" | "lookalikes">,
) {
  const exact = monitors.findIndex((m) => m.name === w.name && placeOf(m) === w.place)
  if (exact !== -1 && lookalikesOf(monitors, monitors[exact]!) < w.lookalikes) return -1
  if (exact !== -1 || !isOwnName(w.name) || w.twins !== 1) return exact
  const size = w.place.split(" ")[1]
  const same = monitors.filter((m) => m.name === w.name && sizeOf(m) === size)
  return same.length === 1 ? monitors.indexOf(same[0]!) : -1
}

/**
 * Count displays with the watched one's name that came after the watch
 * began, as when a second projector of the same model is connected. Once
 * there are two, the name alone finds neither, so a loss is still noticed.
 * `seen` holds the most for each name in this run, so a watch begun after
 * the twin left still counts it.
 */
export function countTwins(monitors: Display[], w: Watched, seen: Map<string, number>): void {
  const size = w.place.split(" ")[1]
  const named = monitors.filter((m) => m.name === w.name)
  if (isOwnName(w.name)) {
    w.twins = Math.max(w.twins, named.length, seen.get(w.name) ?? 0)
    seen.set(w.name, w.twins)
  }
  w.lookalikes = Math.max(w.lookalikes, named.filter((m) => sizeOf(m) === size).length)
}

/**
 * Why a watched display is not in the list. "unsure" when something still
 * sits at its place under its name, so a look-alike went and the watch can't
 * tell which. Otherwise "missing".
 */
export function whyMissing(monitors: Display[], w: Watched): "unsure" | "missing" {
  return monitors.some((m) => m.name === w.name && placeOf(m) === w.place) ? "unsure" : "missing"
}
