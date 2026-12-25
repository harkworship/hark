/** Looking for the displays the screens are on, and moving a window to the display it belongs on. */
import { availableMonitors, primaryMonitor } from "@tauri-apps/api/window"
import { type Display, type Placement, type Screen } from "@/lib/screens"
import { useOutputStore } from "@/stores/output-store"
import { notify } from "../notify"
import { displayLabel, loadDisplayLabels } from "@/lib/display-labels"
import { outputs } from "../outputs"
import { AWAY_MS, isAway, PUT_BACK_MS } from "./away"
import { carriedFlag, indexOfShown, isChoice, isOpen, sharedNameChoice, wanted } from "./choice"
import { matchDisplay, placeOf, sameDisplay } from "./display"
import { forgetName, lose, publish, SCREENS, setQuietly, type Run } from "./run"
import { countTwins, findDisplay, watch, whyMissing, type Watched } from "./watched"

/**
 * Why a shown window isn't where it was sent, or null when it is. The
 * backend names the display it found for `expected`, as that display is now,
 * and reads the window's display back after the move, so a move the system
 * ignored shows up here. The backend's display must be one `matchDisplay`
 * finds for `expected`. A projector that moved ports since the pick passes,
 * at its new place, and the read-back is checked against that place.
 */
function misplaced(placed: Placement, expected: Display | undefined): string | null {
  if (!placed.display) return "No display was found to show it on."
  if (!placed.chosen) return "The chosen display isn't connected now."
  if (expected && matchDisplay([placed.display], expected) === -1) {
    return "The displays changed while it moved. Choose the screen again."
  }
  if (!placed.on) return "Hark couldn't confirm which display the window is on."
  if (!sameDisplay(placed.on, placed.display)) {
    const { name, size } = placed.on
    return `The window is still on ${displayLabel(name, "the display")} (${size.width}×${size.height}). Check your display settings and try again.`
  }
  return null
}

/** A move to make: where to, and what it is for. */
interface Move {
  /** The display to show the window on. Without one, it is the display the screen's index points at. */
  to?: Display
  /**
   * "pick" when the operator chose the display, "back" when a lost display
   * returned, "index" when the screen's index was set elsewhere.
   */
  why: "pick" | "back" | "index"
}

/**
 * Say that a move failed. One the operator asked for is said in a notice. A
 * failed move back to a display that returned stays on the island's card,
 * with Try again.
 */
function moveFailed(run: Run, screen: Screen, why: Move["why"], problem: string): void {
  const w = run.watched[screen]
  if (why === "back" && w?.lost) {
    w.failed = true
    w.why = "unconfirmed"
    publish(run)
    return
  }
  notify.error(
    screen === "live" ? "Couldn't move the room screen" : "Couldn't move the stage screen",
    { detail: problem },
  )
}

/** Keep the display the window went to as the screen's choice, when it is the choice. */
function keepChoice(run: Run, screen: Screen, placed: Placement | null, { to, why }: Move): void {
  if (placed?.index == null || !placed.display) return
  // A move back to a display that was never the choice leaves the choice.
  if (why === "back" && !run.watched[screen]?.keep) return
  // A pick keeps the flag it was made with. A move back keeps the saved one.
  const pick = why === "pick"
  const nameUnique = pick ? !!to?.nameUnique : carriedFlag(screen, placed.display)
  setQuietly(run, screen, placed.index, placed.display, { pick, nameUnique })
}

/**
 * Show the window where the move says. The warning stays until the window is
 * read back on that display. Then the index follows the display's place in
 * the list and the display is watched afresh. A move the operator picked
 * keeps the choice from then on. True when the window moved.
 */
async function show(run: Run, screen: Screen, move: Move): Promise<boolean> {
  run.moving.add(screen)
  let problem: string | null
  let placed: Placement | null = null
  try {
    // The watch checks where the window went, so it waits for the read-back.
    placed = await outputs.show(screen, move.to, true)
    problem = placed && misplaced(placed, move.to)
  } catch (e) {
    problem = String(e)
  } finally {
    run.moving.delete(screen)
  }
  if (run.stopped) return false
  // A hide came in first, so the screen is closed on purpose.
  if (placed === null && problem === null) return false
  if (problem !== null) {
    moveFailed(run, screen, move.why, problem)
    return false
  }
  keepChoice(run, screen, placed, move)
  delete run.watched[screen]
  publish(run)
  void look(run)
  return true
}

/** Moves run one at a time per screen. A newer pick replaces one still waiting. */
export function move(run: Run, screen: Screen, to: Move): Promise<boolean> {
  const ticket = ++run.latest[screen]
  const done = run.queue[screen].then(() =>
    ticket === run.latest[screen] && isOpen(screen) ? show(run, screen, to) : false,
  )
  run.queue[screen] = done.catch(() => {})
  return done
}

/** The display came back, maybe at a new place in the list. */
async function back(run: Run, screen: Screen, display: Display, label: string): Promise<void> {
  if (await move(run, screen, { to: display, why: "back" })) {
    notify.success("Screen is back", { detail: label })
  }
}

/** Where a newly shown window is: the display to watch, and what is known about it. */
interface Shown {
  display: Display
  /** The display the backend put the window on, when it can say. */
  shown: Display | null | undefined
  /** The screen's chosen index. */
  index: number
}

/** Start watching the display a newly shown window is on. */
function begin(run: Run, screen: Screen, monitors: Display[], found: Shown): void {
  const { display, shown, index } = found
  // The backend's display is as it was at the show, and may have moved since.
  // The pick's rule finds it.
  const at = indexOfShown(monitors, screen, shown, display)
  const now = at === -1 ? display : monitors[at]!
  const w = watch(monitors, now, at === -1 ? index : at, isChoice(screen, monitors, at))
  run.watched[screen] = w
  // A choice whose name was shared at the pick is never found by that name,
  // even with only one of the two connected now.
  if (sharedNameChoice(screen, now)) w.twins = Math.max(w.twins, 2)
  countTwins(monitors, w, run.twinsSeen)
  if (shown && at === -1) {
    // Its display went before the watch saw it, as when the projector is
    // unplugged while this window reloads.
    lose(w, "missing")
  } else if (shown && useOutputStore.getState().shownAs[screen].unconfirmed) {
    // The backend sent it there but read it back elsewhere, before this
    // window reloaded. Try again sends it there once more.
    lose(w, "unconfirmed", true)
  } else if (shown) {
    outputs.follow(screen, now)
    // Keep the display it went to, which also names the display for settings
    // saved with only an index.
    if (w.keep) setQuietly(run, screen, at, now)
  }
  forgetName(run, screen, w)
}

/**
 * Look again at a display already watched: still there, gone, or back.
 * Returns where it is in the list, or -1.
 */
function check(run: Run, screen: Screen, monitors: Display[], w: Watched): number {
  countTwins(monitors, w, run.twinsSeen)
  forgetName(run, screen, w)
  const at = findDisplay(monitors, w)
  if (at === -1) {
    lose(w, whyMissing(monitors, w))
  } else if (!w.lost) {
    // Another display came or went before this one in the list, or it moved in
    // the layout and the window with it. The watch follows it there, so a
    // display that takes its old place isn't taken for it.
    w.place = placeOf(monitors[at]!)
    if (w.keep) setQuietly(run, screen, at, monitors[at]!)
    outputs.follow(screen, monitors[at]!)
  } else if (!w.failed) {
    void back(run, screen, monitors[at]!, w.label)
  }
  return at
}

/**
 * Its display is there, so see that the window still is on it. Away on two
 * looks in a row, it goes back. When something moves it again soon after,
 * the island's card asks the operator instead.
 */
async function checkPlace(run: Run, screen: Screen, display: Display, w: Watched) {
  const away = await isAway(screen, w)
  if (run.stopped || run.watched[screen] !== w || w.lost || run.moving.has(screen)) return
  const sure = away && w.away
  w.away = away
  if (away && !sure) setTimeout(() => void look(run), AWAY_MS)
  if (!sure) return
  const again = Date.now() - run.putBack[screen] < PUT_BACK_MS
  run.putBack[screen] = Date.now()
  lose(w, "unconfirmed", again)
  if (!again) void back(run, screen, display, w.label)
}

/**
 * Ask which displays are connected and look at each open screen. One look at
 * a time: one asked for while another runs is left to the next.
 */
export async function look(run: Run): Promise<void> {
  if (run.looking) return
  run.looking = true
  try {
    const monitors = await availableMonitors()
    if (run.stopped) return
    if (monitors.length !== run.count) {
      run.count = monitors.length
      await loadDisplayLabels()
      if (run.stopped) return
    }
    for (const screen of SCREENS) {
      const w = run.watched[screen]
      if (!isOpen(screen) || run.moving.has(screen)) continue
      if (w) {
        const at = check(run, screen, monitors, w)
        if (!w.lost) await checkPlace(run, screen, monitors[at]!, w)
        continue
      }
      // Newly shown. Watch the display the backend put it on. A window that
      // was already open when this window loaded gets that display from the
      // backend too. Only when the backend can't say is it taken to be on the
      // chosen display, or on the primary one.
      const index = wanted(screen)
      const shown = useOutputStore.getState().shownOn[screen]
      const display = shown ?? monitors[index] ?? (await primaryMonitor()) ?? monitors[0]
      if (display && isOpen(screen) && !run.watched[screen]) {
        begin(run, screen, monitors, { display, shown, index })
      }
    }
    publish(run)
    run.blind = false
  } catch (e) {
    // No display list this time. The next look tries again.
    if (!run.blind) console.error("[screens] could not look for displays", e)
    run.blind = true
  } finally {
    run.looking = false
  }
}
