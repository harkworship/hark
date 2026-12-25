/** One run of the watch: what it remembers while Hark is open, and the island's card about it. */
import { type Display, type Screen } from "@/lib/screens"
import { useOutputStore } from "@/stores/output-store"
import { island, type LostScreen, type LostWhy } from "../island"
import { carriedFlag, chosenDisplay, setChoice, wanted } from "./choice"
import { sameDisplay } from "./display"
import { noticed } from "./on-air"
import type { Watched } from "./watched"

export const SCREENS: Screen[] = ["live", "stage"]

export interface Run {
  watched: Partial<Record<Screen, Watched>>
  /** Screens whose window is on its way to a display. */
  moving: Set<Screen>
  /** The newest move asked for each screen. An older one still waiting is dropped. */
  latest: Record<Screen, number>
  queue: Record<Screen, Promise<unknown>>
  timer: ReturnType<typeof setInterval> | undefined
  looking: boolean
  /** The last look failed, so the next one that does isn't logged again. */
  blind: boolean
  stopped: boolean
  /** Set while the watch changes an index itself, so it doesn't move twice. */
  quiet: boolean
  /** When each screen's window was last put back on its display. */
  putBack: Record<Screen, number>
  /** The most displays seen at once with each own name, in this run. */
  twinsSeen: Map<string, number>
  /** How many displays the last look found. A change means names to learn. */
  count: number
}

export function newRun(): Run {
  return {
    watched: {},
    moving: new Set(),
    latest: { live: 0, stage: 0 },
    queue: { live: Promise.resolve(), stage: Promise.resolve() },
    timer: undefined,
    looking: false,
    blind: false,
    stopped: false,
    quiet: false,
    putBack: { live: -Infinity, stage: -Infinity },
    twinsSeen: new Map(),
    count: -1,
  }
}

/** Tell the island which screens are lost. */
export function publish(run: Run): void {
  const lost: LostScreen[] = []
  for (const screen of SCREENS) {
    const w = run.watched[screen]
    if (w?.lost) {
      lost.push({ screen, name: w.label, onScreen: w.onScreen, kept: w.kept, why: w.why })
    }
  }
  island.setScreenLost(lost)
}

/** Count the display as lost, and note what was on screen when that was first seen. */
export function lose(w: Watched, why: LostWhy, failed = false): void {
  if (!w.lost) Object.assign(w, noticed())
  w.lost = true
  w.failed = failed
  w.why = why
}

/**
 * Keep where the display is now, and the display as it is now. Without
 * `pick` this only keeps a choice in step. It is saved only once the
 * operator has picked, so a first run's pick of a secondary screen stands.
 */
export function setQuietly(
  run: Run,
  screen: Screen,
  index: number,
  display: Display,
  { pick = false, nameUnique = carriedFlag(screen, display) } = {},
): void {
  const was = chosenDisplay(screen)
  const same =
    index === wanted(screen) && was && sameDisplay(was, display) && !!was.nameUnique === nameUnique
  if (same && (!pick || useOutputStore.getState().picked[screen])) return
  run.quiet = true
  try {
    setChoice(screen, index, display, pick, nameUnique)
  } finally {
    run.quiet = false
  }
}

/**
 * Once two displays have the watched one's name, the saved choice can't
 * trust that name either, so a later Show doesn't take the other one.
 */
export function forgetName(run: Run, screen: Screen, w: Watched): void {
  const was = chosenDisplay(screen)
  if (w.twins > 1 && was?.nameUnique && was.name === w.name) {
    setQuietly(run, screen, wanted(screen), was, { nameUnique: false })
  }
}
