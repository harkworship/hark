/** Which display each screen is set to use. It is kept in the output store. */
import { type Display, type Screen } from "@/lib/screens"
import { useOutputStore } from "@/stores/output-store"
import { matchDisplay, sameDisplay } from "./display"

export function wanted(screen: Screen): number {
  const s = useOutputStore.getState()
  return screen === "live" ? s.monitorIndex : s.stageMonitorIndex
}

export function isOpen(screen: Screen): boolean {
  const s = useOutputStore.getState()
  return screen === "live" ? s.outputOpen : s.stageOpen
}

/**
 * Just the parts that name a display, so the saved choice holds no extras,
 * and whether its name was its own when it was picked.
 */
function identity(m: Display, nameUnique: boolean): Display {
  return {
    name: m.name,
    position: { x: m.position.x, y: m.position.y },
    size: { width: m.size.width, height: m.size.height },
    nameUnique,
  }
}

/**
 * Keep the screen's choice: the display, and where it is in the list now.
 * With `pick` the operator chose it, so it is saved from now on.
 */
export function setChoice(
  screen: Screen,
  index: number,
  display: Display,
  pick: boolean,
  nameUnique: boolean,
): void {
  const monitor = identity(display, nameUnique)
  const s = useOutputStore.getState()
  const picked = pick ? { ...s.picked, [screen]: true } : s.picked
  useOutputStore.setState(
    screen === "live"
      ? { monitorIndex: index, monitor, picked }
      : { stageMonitorIndex: index, stageMonitor: monitor, picked },
  )
}

export function chosenDisplay(screen: Screen): Display | null {
  const s = useOutputStore.getState()
  return screen === "live" ? s.monitor : s.stageMonitor
}

/**
 * Whether the display at `at` is the screen's choice: the saved display,
 * found by the pick's rule, or for settings saved with only an index, the
 * display at that index. When the backend can't find the choice it puts the
 * window on the primary display, and that one must not become the choice,
 * even when the list changes before the watch looks and the index points at
 * it.
 */
export function isChoice(screen: Screen, monitors: Display[], at: number): boolean {
  const chosen = chosenDisplay(screen)
  if (at === -1 || !useOutputStore.getState().shownAs[screen].chosen) return false
  return chosen ? matchDisplay(monitors, chosen) === at : at === wanted(screen)
}

/**
 * The saved choice's `nameUnique` for `display` when the watch only keeps
 * the choice in step. It is the same display, so the flag set at the pick
 * carries over. A display under another name was never picked: false.
 */
export function carriedFlag(screen: Screen, display: Display): boolean {
  const was = chosenDisplay(screen)
  return !!was?.nameUnique && was.name === display.name
}

/**
 * Where the display the backend put a window on is in the list now, or -1.
 * The backend's display is as it was at the show and may have moved since, so
 * the pick's rule finds it. Without one, it is `fallback`, found by its fields.
 */
export function indexOfShown(
  monitors: Display[],
  screen: Screen,
  shown: Display | null | undefined,
  fallback: Display,
): number {
  return shown
    ? matchDisplay(monitors, { ...shown, nameUnique: carriedFlag(screen, shown) })
    : monitors.findIndex((o) => sameDisplay(o, fallback))
}

/**
 * Whether the saved choice for `screen` was made while another display shared
 * its name, and `now` is that choice. Its name is never found, even with only
 * one of the two connected.
 */
export function sharedNameChoice(screen: Screen, now: Display): boolean {
  const was = chosenDisplay(screen)
  return !!was && !was.nameUnique && sameDisplay(was, now)
}
