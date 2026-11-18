import { availableMonitors, primaryMonitor, type Monitor } from "@tauri-apps/api/window"
import type { Display, Placement, Screen } from "@/lib/screens"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { island } from "./island"
import { notify } from "./notify"
import { outputs } from "./outputs"

/**
 * Notices when the display under an open screen window goes away, such as a
 * projector cable pulled mid-service, and when it comes back.
 *
 * The backend has no event for a display leaving, so while a screen is open
 * this asks for the display list every few seconds. That is one small call,
 * and the island only changes when the answer does.
 *
 * Displays have no id of their own here, so one is known by its name, place
 * and size. Where that can't tell two displays apart, the watch warns rather
 * than guess.
 */

/** How often to look while a screen is open. */
export const WATCH_MS = 3000

const SCREENS: Screen[] = ["live", "stage"]

interface Watched {
  /** The display's own name, which can be missing or shared by two displays. */
  name: string | null
  /** The name the Screens dialog shows for it. */
  label: string
  /** Where it sat and how big it was when the watch began. */
  place: string
  /** How many displays had this name then. With two, the place tells them apart. */
  twins: number
  /** How many displays had this name and size then, this one included. */
  lookalikes: number
  lost: boolean
  /** Moving the window back failed, so the watch waits for the operator. */
  failed: boolean
  /** What On screen held when the loss was noticed. */
  onScreen: string | null
}

function placeOf(m: Display): string {
  return `${m.position.x},${m.position.y} ${m.size.width}x${m.size.height}`
}

/** The Screens dialog's value for a display: its name, place and size. */
export function displayKey(m: Display): string {
  return `${m.name ?? ""}@${placeOf(m)}`
}

function sameDisplay(a: Display, b: Display): boolean {
  return displayKey(a) === displayKey(b)
}

/** Displays a watch can't tell apart by sight: same name and size. */
function lookalikesOf(monitors: Display[], m: Display): number {
  return monitors.filter(
    (o) => o.name === m.name && o.size.width === m.size.width && o.size.height === m.size.height,
  ).length
}

/** The name the Screens dialog shows for the display. */
function nameOf(m: Monitor, index: number): string {
  return m.name ?? `Display ${index + 1}`
}

function watch(monitors: Monitor[], m: Monitor, index: number): Watched {
  return {
    name: m.name,
    label: nameOf(m, index),
    place: placeOf(m),
    twins: m.name === null ? 0 : monitors.filter((o) => o.name === m.name).length,
    lookalikes: lookalikesOf(monitors, m),
    lost: false,
    failed: false,
    onScreen: null,
  }
}

/**
 * Where the watched display is in the list now, or -1 when it is gone. A
 * display with a name of its own may move in the layout and is still found.
 * One that shares its name with another, or has none, must also keep its
 * place and size, so the other one never stands in for it. When one of two
 * look-alike displays goes, the one left can take the lost one's place, so
 * that counts as gone too: the watch can't tell which one went.
 */
export function findDisplay(
  monitors: Display[],
  w: Pick<Watched, "name" | "place" | "twins" | "lookalikes">,
) {
  const exact = monitors.findIndex((m) => m.name === w.name && placeOf(m) === w.place)
  if (exact !== -1 && lookalikesOf(monitors, monitors[exact]) < w.lookalikes) return -1
  if (exact !== -1 || w.name === null || w.twins !== 1) return exact
  const same = monitors.filter((m) => m.name === w.name)
  return same.length === 1 ? monitors.indexOf(same[0]) : -1
}

/** What is on air, said the way the island's on-air pill says it. */
export function onAirTitle(): string | null {
  const s = useBroadcastStore.getState()
  if (!isOnAir(s)) return null
  if (s.programCountdown) return "Countdown"
  const named = s.program?.reference ?? s.programMedia?.name
  if (named) return named
  const item = useScheduleStore.getState().liveItem
  if (item?.kind === "scripture") return item.reference
  if (item?.kind === "media") return item.media.name
  return item?.title ?? "A slide"
}

function wanted(screen: Screen): number {
  const s = useOutputStore.getState()
  return screen === "live" ? s.monitorIndex : s.stageMonitorIndex
}

function isOpen(screen: Screen): boolean {
  const s = useOutputStore.getState()
  return screen === "live" ? s.outputOpen : s.stageOpen
}

function setIndex(screen: Screen, index: number): void {
  const s = useOutputStore.getState()
  if (screen === "live") s.setMonitorIndex(index)
  else s.setStageMonitorIndex(index)
}

/** The running watch's way to move a lost screen, for `chooseScreen`. */
let moveLost: ((screen: Screen) => void) | null = null

/** The display just picked, which the move it starts must land on. */
const picked: Partial<Record<Screen, Display>> = {}

/**
 * The Screens dialog's pick. A new display moves an open screen there. While
 * the screen is lost, picking the index it already has moves it too, since
 * the lost display's place in the list now belongs to another one. With
 * `display`, the move checks the window landed on that display.
 */
export function chooseScreen(screen: Screen, index: number, display?: Display): void {
  if (display) picked[screen] = display
  try {
    if (index !== wanted(screen)) setIndex(screen, index)
    else moveLost?.(screen)
  } finally {
    delete picked[screen]
  }
}

/**
 * The Screens dialog's pick, by `displayKey`. The dialog's list can be out of
 * date by the time the operator picks, so the key is looked up in the list as
 * it is now. A display that has gone, or that two displays now match, is
 * refused with a message. True when the pick was used.
 */
export async function pickScreen(screen: Screen, key: string): Promise<boolean> {
  let monitors: Monitor[] = []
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
  const [at] = matches
  chooseScreen(screen, at, monitors[at])
  return true
}

/**
 * Why a shown window isn't where it was sent, or null when it is. The
 * backend reads the window's display back after the move, so a move the
 * system ignored shows up here.
 */
function misplaced(placed: Placement | null, expected: Display | undefined): string | null {
  if (!placed?.display) return "No display was found to show it on."
  if (!placed.chosen) return "The chosen display isn't connected now."
  if (expected && !sameDisplay(placed.display, expected)) {
    return "The displays changed while it moved. Choose the screen again."
  }
  if (!placed.on) return "Hark couldn't confirm which display the window is on."
  if (!sameDisplay(placed.on, placed.display)) {
    return `The window is still on ${placed.on.name ?? "another display"}.`
  }
  return null
}

export function startScreenWatch(): () => void {
  const watched: Partial<Record<Screen, Watched>> = {}
  const moving = new Set<Screen>()
  let timer: ReturnType<typeof setInterval> | undefined
  let looking = false
  let stopped = false
  /** Set while the watch changes an index itself, so it doesn't move twice. */
  let quiet = false

  const publish = () => {
    for (const screen of SCREENS) {
      const w = watched[screen]
      if (w?.lost) return island.setScreenLost({ screen, name: w.label, onScreen: w.onScreen })
    }
    island.setScreenLost(null)
  }

  /**
   * Show the window on the display its index points at, which should be
   * `expected` when that is given. The warning stays until the window is
   * read back on that display, and a failure is said. Then the display is
   * watched afresh. True when the window moved.
   */
  const move = async (screen: Screen, expected = picked[screen]): Promise<boolean> => {
    if (moving.has(screen)) return false
    moving.add(screen)
    let problem: string | null
    try {
      problem = misplaced(await outputs.show(screen), expected)
    } catch (e) {
      problem = String(e)
    } finally {
      moving.delete(screen)
    }
    if (problem !== null) {
      const w = watched[screen]
      if (w) w.failed = true
      notify.error(
        screen === "live" ? "Couldn't move the room screen" : "Couldn't move the stage screen",
        { detail: problem },
      )
      return false
    }
    if (stopped) return false
    delete watched[screen]
    publish()
    void look()
    return true
  }

  /** The display came back, maybe at a new place in the list. */
  const back = async (screen: Screen, at: number, display: Display, label: string) => {
    if (at !== wanted(screen)) {
      quiet = true
      try {
        setIndex(screen, at)
      } finally {
        quiet = false
      }
    }
    if (await move(screen, display)) notify.success("Screen is back", { detail: label })
  }

  const look = async () => {
    if (looking) return
    looking = true
    try {
      const monitors = await availableMonitors()
      if (stopped) return
      for (const screen of SCREENS) {
        const w = watched[screen]
        if (!isOpen(screen) || moving.has(screen)) continue
        if (!w) {
          // Newly shown. The backend puts it on the chosen display, or on the
          // primary one when that index is gone.
          const index = wanted(screen)
          const m = monitors[index] ?? (await primaryMonitor()) ?? monitors[0]
          if (m && isOpen(screen) && !watched[screen]) {
            const at = monitors.findIndex((o) => placeOf(o) === placeOf(m))
            watched[screen] = watch(monitors, m, at === -1 ? index : at)
          }
          continue
        }
        const at = findDisplay(monitors, w)
        if (at === -1 && !w.lost) {
          w.lost = true
          w.failed = false
          w.onScreen = onAirTitle()
        } else if (at === -1) {
          w.failed = false
        } else if (w.lost && !w.failed) {
          void back(screen, at, monitors[at], w.label)
        }
      }
      publish()
    } catch {
      // No display list this time. The next look tries again.
    } finally {
      looking = false
    }
  }

  /** Look while any screen is open. A screen closed on purpose is not lost. */
  const follow = () => {
    for (const screen of SCREENS) if (!isOpen(screen)) delete watched[screen]
    publish()
    const any = SCREENS.some(isOpen)
    if (any && !timer) {
      timer = setInterval(() => void look(), WATCH_MS)
      void look()
    } else if (!any && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }

  const off = useOutputStore.subscribe((s, prev) => {
    // A new display chosen while a screen is open moves it there, which is
    // how Choose screen fixes a lost one.
    if (!quiet) {
      if (s.monitorIndex !== prev.monitorIndex && s.outputOpen) void move("live")
      if (s.stageMonitorIndex !== prev.stageMonitorIndex && s.stageOpen) void move("stage")
    }
    if (s.outputOpen !== prev.outputOpen || s.stageOpen !== prev.stageOpen) follow()
  })
  moveLost = (screen) => {
    if (isOpen(screen) && watched[screen]?.lost) void move(screen)
  }
  follow()

  return () => {
    stopped = true
    moveLost = null
    off()
    clearInterval(timer)
    island.setScreenLost(null)
  }
}
