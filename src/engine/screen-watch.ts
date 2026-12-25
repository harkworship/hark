/**
 * Notices when the display under an open screen window goes away, such as a
 * projector cable pulled mid-service, and when it comes back.
 *
 * The backend has no event for a display leaving, so while a screen is open
 * this asks for the display list every few seconds. That is one small call,
 * and the island only changes when the answer does.
 * The parts live in `screen-watch/`.
 *
 * Displays have no id of their own here, so one is known by its name, place
 * and size. Where that can't tell two displays apart, the watch warns rather
 * than guess.
 */
import { availableMonitors } from "@tauri-apps/api/window"
import { nameIsOwn, type Display, type Screen } from "@/lib/screens"
import { useOutputStore } from "@/stores/output-store"
import { island } from "./island"
import { notify } from "./notify"
import { heldFrame } from "./outputs"
import { isOpen, setChoice } from "./screen-watch/choice"
import { displayKey } from "./screen-watch/display"
import { keptTitle } from "./screen-watch/on-air"
import { lose, newRun, publish, SCREENS, type Run } from "./screen-watch/run"
import { look, move } from "./screen-watch/watch"
import type { OutputState } from "@/stores/output-store"

export { displayKey, matchDisplay } from "./screen-watch/display"
export { lastSent } from "./screen-watch/on-air"
export { findDisplay } from "./screen-watch/watched"

/** How often to look while a screen is open. */
export const WATCH_MS = 3000

/** The watch now running, for `chooseScreen` and Try again. */
let running: Run | null = null

/**
 * The Screens dialog's pick. An open screen moves to the display first, and
 * the choice is kept only once the window is read back there, so a move that
 * fails leaves the old choice in place. A closed screen keeps the choice for
 * when it opens. While a screen is lost, picking the index it already has
 * moves it too, since the lost display's place in the list now belongs to
 * another one. Resolves true when the choice was kept.
 */
export function chooseScreen(screen: Screen, index: number, display: Display): Promise<boolean> {
  if (running && isOpen(screen)) return move(running, screen, { to: display, why: "pick" })
  setChoice(screen, index, display, true, !!display.nameUnique)
  return Promise.resolve(true)
}

/** Try the move back again, from the island's card. */
export function retryScreen(screen: Screen): void {
  const w = running?.watched[screen]
  if (!running || !w?.failed) return
  w.failed = false
  void look(running)
}

/**
 * The Screens dialog's pick, by `displayKey`. The dialog's list can be out of
 * date by the time the operator picks, so the key is looked up in the list as
 * it is now, and the backend checks the display again before it moves the
 * window. A display that has gone, or that two displays now match, is
 * refused with a message. True when the pick was kept.
 */
export async function pickScreen(screen: Screen, key: string): Promise<boolean> {
  let monitors: Display[] = []
  try {
    monitors = await availableMonitors()
  } catch {
    // An empty list refuses the pick below.
  }
  const matches = monitors.flatMap((m, i) => (displayKey(m) === key ? [i] : []))
  if (matches.length !== 1) {
    notify.error("The displays changed", {
      detail:
        matches.length === 0
          ? "That display isn't connected now. Pick again from the updated list."
          : "Two displays match that choice. Pick again from the updated list.",
    })
    return false
  }
  const [at] = matches as [number]
  // Whether its name is its own is fixed now, at the pick, and saved with it.
  return chooseScreen(screen, at, {
    ...monitors[at]!,
    nameUnique: nameIsOwn(monitors, monitors[at]!),
  })
}

/** Look while any screen is open. A screen closed on purpose is not lost. */
function follow(run: Run): void {
  for (const screen of SCREENS) if (!isOpen(screen)) delete run.watched[screen]
  publish(run)
  const any = SCREENS.some(isOpen)
  if (any && !run.timer) {
    run.timer = setInterval(() => void look(run), WATCH_MS)
    void look(run)
  } else if (!any && run.timer) {
    clearInterval(run.timer)
    run.timer = undefined
  }
}

/**
 * A read-back that was still running when this window reloaded ended with the
 * window on another display.
 */
function noticeUnconfirmed(run: Run, s: OutputState, prev: OutputState): void {
  for (const screen of SCREENS) {
    const w = run.watched[screen]
    if (!s.shownAs[screen].unconfirmed || prev.shownAs[screen].unconfirmed) continue
    if (!w || w.lost || run.moving.has(screen)) continue
    lose(w, "unconfirmed", true)
    publish(run)
  }
}

/**
 * After a reload, the room's kept frame can arrive after the watch saw a
 * loss. It was on screen then too, on the room and the stage alike.
 */
function nameKeptFrame(run: Run, s: OutputState, prev: OutputState): void {
  if (s.retainedTitle === prev.retainedTitle || !heldFrame().kept) return
  const title = keptTitle()
  if (!title) return
  const late = SCREENS.flatMap((screen) => {
    const w = run.watched[screen]
    return w?.lost && w.kept && w.onScreen === null ? [w] : []
  })
  for (const w of late) w.onScreen = title
  if (late.length) publish(run)
}

export function startScreenWatch(): () => void {
  const run = newRun()
  const off = useOutputStore.subscribe((s, prev) => {
    // A new index set elsewhere while a screen is open moves it there.
    if (!run.quiet) {
      if (s.monitorIndex !== prev.monitorIndex && s.outputOpen)
        void move(run, "live", { why: "index" })
      if (s.stageMonitorIndex !== prev.stageMonitorIndex && s.stageOpen)
        void move(run, "stage", { why: "index" })
    }
    if (s.outputOpen !== prev.outputOpen || s.stageOpen !== prev.stageOpen) follow(run)
    noticeUnconfirmed(run, s, prev)
    nameKeptFrame(run, s, prev)
  })
  running = run
  follow(run)

  return () => {
    run.stopped = true
    running = null
    off()
    clearInterval(run.timer)
    island.setScreenLost(null)
  }
}
