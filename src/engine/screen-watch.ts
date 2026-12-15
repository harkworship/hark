import { availableMonitors, primaryMonitor } from "@tauri-apps/api/window"
import { isOwnName, nameIsOwn, type Display, type Placement, type Screen } from "@/lib/screens"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { island, type LostScreen, type LostWhy } from "./island"
import { notify } from "./notify"
import { displayLabel, loadDisplayLabels } from "@/lib/display-labels"
import { frameKeys, heldFrame, outputs } from "./outputs"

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
  /** Moving the window back failed, so the watch waits for the operator. */
  failed: boolean
  /** What the backend last took for the room screen when the loss was noticed. */
  onScreen: string | null
  /** That was the frame the room kept from before this window loaded. */
  kept: boolean
}

function sizeOf(m: Display): string {
  return `${m.size.width}x${m.size.height}`
}

function placeOf(m: Display): string {
  return `${m.position.x},${m.position.y} ${sizeOf(m)}`
}

/** The Screens dialog's value for a display: its name, place and size. */
export function displayKey(m: Display): string {
  return `${m.name ?? ""}@${placeOf(m)}`
}

function sameDisplay(a: Display, b: Display): boolean {
  return displayKey(a) === displayKey(b)
}

function sameSize(a: Display, b: Display): boolean {
  return a.size.width === b.size.width && a.size.height === b.size.height
}

/**
 * Where a picked display is in `list`, or -1. The display with its name,
 * place and size counts first. Failing that, a pick whose name was its own
 * when it was made (`nameUnique`) is found by that name and its size, so a
 * projector that moved to another port is still found. A name shared at the
 * pick, or a Windows slot name, never finds a display that moved, since
 * another display can have that name now. Two matches give -1. The backend's
 * `match_display` uses the same rule.
 */
export function matchDisplay(list: Display[], want: Display): number {
  const only = (is: (m: Display) => boolean) => {
    const found = list.flatMap((m, i) => (is(m) ? [i] : []))
    return found.length === 1 ? found[0] : found.length === 0 ? -1 : null
  }
  const exact = only((m) => sameDisplay(m, want))
  if (exact !== -1 || !want.nameUnique || !isOwnName(want.name)) return exact ?? -1
  return only((m) => m.name === want.name && sameSize(m, want)) ?? -1
}

/** Displays a watch can't tell apart by sight: same name and size. */
function lookalikesOf(monitors: Display[], m: Display): number {
  return monitors.filter((o) => o.name === m.name && sameSize(o, m)).length
}

/** The name the Screens dialog shows for the display. */
function nameOf(m: Display, index: number): string {
  return displayLabel(m.name, `Display ${index + 1}`)
}

/**
 * Start watching `m`. When `m` is already gone from `monitors`, it still
 * counts itself, so a display left with its name never passes for it.
 */
function watch(monitors: Display[], m: Display, index: number, keep: boolean): Watched {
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
  if (exact !== -1 && lookalikesOf(monitors, monitors[exact]) < w.lookalikes) return -1
  if (exact !== -1 || !isOwnName(w.name) || w.twins !== 1) return exact
  const size = w.place.split(" ")[1]
  const same = monitors.filter((m) => m.name === w.name && sizeOf(m) === size)
  return same.length === 1 ? monitors.indexOf(same[0]) : -1
}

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
    title: isOnAir(s) && sent ? programTitle() : useOutputStore.getState().retainedTitle,
    kept: false,
  }
}

/** What the island's card names as on screen when a loss is noticed. */
function noticed(): Pick<Watched, "onScreen" | "kept"> {
  const { title, kept } = lastSent()
  return { onScreen: title, kept }
}

/** What Program shows, said the way the island's on-air pill says it. */
function programTitle(): string {
  const s = useBroadcastStore.getState()
  if (s.programCountdown) return "Countdown"
  const named = s.program?.reference ?? s.programMedia?.name
  if (named) return named
  const item = useScheduleStore.getState().liveItem
  if (item?.kind === "scripture") return item.reference
  if (item?.kind === "media") return item.media.name
  return item?.title ?? "A slide"
}

/** What the frame the room kept shows, while the room screen is up. */
function keptTitle(): string | null {
  const out = useOutputStore.getState()
  return roomShowsRetained(out) ? out.retainedTitle : null
}

function wanted(screen: Screen): number {
  const s = useOutputStore.getState()
  return screen === "live" ? s.monitorIndex : s.stageMonitorIndex
}

function isOpen(screen: Screen): boolean {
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
function setChoice(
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

function chosenDisplay(screen: Screen): Display | null {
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
function isChoice(screen: Screen, monitors: Display[], at: number): boolean {
  const chosen = chosenDisplay(screen)
  if (at === -1 || !useOutputStore.getState().shownAs[screen].chosen) return false
  return chosen ? matchDisplay(monitors, chosen) === at : at === wanted(screen)
}

/**
 * Count displays with the watched one's name that came after the watch
 * began, as when a second projector of the same model is connected. Once
 * there are two, the name alone finds neither, so a loss is still noticed.
 * `seen` holds the most for each name in this run, so a watch begun after
 * the twin left still counts it.
 */
function countTwins(monitors: Display[], w: Watched, seen: Map<string, number>): void {
  const size = w.place.split(" ")[1]
  const named = monitors.filter((m) => m.name === w.name)
  if (isOwnName(w.name)) {
    w.twins = Math.max(w.twins, named.length, seen.get(w.name) ?? 0)
    seen.set(w.name, w.twins)
  }
  w.lookalikes = Math.max(w.lookalikes, named.filter((m) => sizeOf(m) === size).length)
}

/**
 * The saved choice's `nameUnique` for `display` when the watch only keeps
 * the choice in step. It is the same display, so the flag set at the pick
 * carries over. A display under another name was never picked: false.
 */
function carriedFlag(screen: Screen, display: Display): boolean {
  const was = chosenDisplay(screen)
  return !!was?.nameUnique && was.name === display.name
}

/** The running watch's moves, for `chooseScreen` and Try again. */
let watcher: {
  pick: (screen: Screen, display: Display) => Promise<boolean>
  retry: (screen: Screen) => void
} | null = null

/**
 * The Screens dialog's pick. An open screen moves to the display first, and
 * the choice is kept only once the window is read back there, so a move that
 * fails leaves the old choice in place. A closed screen keeps the choice for
 * when it opens. While a screen is lost, picking the index it already has
 * moves it too, since the lost display's place in the list now belongs to
 * another one. Resolves true when the choice was kept.
 */
export function chooseScreen(screen: Screen, index: number, display: Display): Promise<boolean> {
  if (watcher && isOpen(screen)) return watcher.pick(screen, display)
  setChoice(screen, index, display, true, !!display.nameUnique)
  return Promise.resolve(true)
}

/** Try the move back again, from the island's card. */
export function retryScreen(screen: Screen): void {
  watcher?.retry(screen)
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
  const [at] = matches
  // Whether its name is its own is fixed now, at the pick, and saved with it.
  return chooseScreen(screen, at, {
    ...monitors[at],
    nameUnique: nameIsOwn(monitors, monitors[at]),
  })
}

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

/**
 * Where the display the backend put a window on is in the list now, or -1.
 * The backend's display is as it was at the show and may have moved since, so
 * the pick's rule finds it. Without one, it is `fallback`, found by its fields.
 */
function indexOfShown(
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
function sharedNameChoice(screen: Screen, now: Display): boolean {
  const was = chosenDisplay(screen)
  return !!was && !was.nameUnique && sameDisplay(was, now)
}

/**
 * Why a watched display is not in the list. "unsure" when something still
 * sits at its place under its name, so a look-alike went and the watch can't
 * tell which. Otherwise "missing".
 */
function whyMissing(monitors: Display[], w: Watched): "unsure" | "missing" {
  return monitors.some((m) => m.name === w.name && placeOf(m) === w.place) ? "unsure" : "missing"
}

export function startScreenWatch(): () => void {
  const watched: Partial<Record<Screen, Watched>> = {}
  const moving = new Set<Screen>()
  /** The newest move asked for each screen. An older one still waiting is dropped. */
  const latest: Record<Screen, number> = { live: 0, stage: 0 }
  const queue: Record<Screen, Promise<unknown>> = {
    live: Promise.resolve(),
    stage: Promise.resolve(),
  }
  let timer: ReturnType<typeof setInterval> | undefined
  let looking = false
  let stopped = false
  /** Set while the watch changes an index itself, so it doesn't move twice. */
  let quiet = false
  /** The most displays seen at once with each own name, in this run. */
  const twinsSeen = new Map<string, number>()
  /** How many displays the last look found. A change means names to learn. */
  let count = -1

  /**
   * Keep where the display is now, and the display as it is now. Without
   * `pick` this only keeps a choice in step. It is saved only once the
   * operator has picked, so a first run's pick of a secondary screen stands.
   */
  const setQuietly = (
    screen: Screen,
    index: number,
    display: Display,
    pick = false,
    nameUnique = carriedFlag(screen, display),
  ) => {
    const was = chosenDisplay(screen)
    const same =
      index === wanted(screen) &&
      was &&
      sameDisplay(was, display) &&
      !!was.nameUnique === nameUnique
    if (same && (!pick || useOutputStore.getState().picked[screen])) return
    quiet = true
    try {
      setChoice(screen, index, display, pick, nameUnique)
    } finally {
      quiet = false
    }
  }

  /**
   * Once two displays have the watched one's name, the saved choice can't
   * trust that name either, so a later Show doesn't take the other one.
   */
  const forgetName = (screen: Screen, w: Watched) => {
    const was = chosenDisplay(screen)
    if (w.twins > 1 && was?.nameUnique && was.name === w.name) {
      setQuietly(screen, wanted(screen), was, false, false)
    }
  }

  const publish = () => {
    const lost: LostScreen[] = []
    for (const screen of SCREENS) {
      const w = watched[screen]
      if (w?.lost) {
        lost.push({ screen, name: w.label, onScreen: w.onScreen, kept: w.kept, why: w.why })
      }
    }
    island.setScreenLost(lost)
  }

  /**
   * Show the window on `expected`, or on the display its index points at.
   * The warning stays until the window is read back on that display. Then the
   * index follows the display's place in the list and the display is watched
   * afresh. A failed move the operator asked for is said in a notice. A failed
   * move back to a display that returned stays on the island's card, with Try
   * again. A move the operator picked keeps the choice from then on. True
   * when the window moved.
   */
  const show = async (
    screen: Screen,
    expected?: Display,
    recovering = false,
    pick = false,
  ): Promise<boolean> => {
    moving.add(screen)
    let problem: string | null
    let placed: Placement | null = null
    try {
      // The watch checks where the window went, so it waits for the read-back.
      placed = await outputs.show(screen, expected, true)
      problem = placed && misplaced(placed, expected)
    } catch (e) {
      problem = String(e)
    } finally {
      moving.delete(screen)
    }
    if (stopped) return false
    // A hide came in first, so the screen is closed on purpose.
    if (placed === null && problem === null) return false
    const w = watched[screen]
    if (problem !== null) {
      if (recovering && w?.lost) {
        // The island's card says it, with Try again.
        w.failed = true
        w.why = "unconfirmed"
        publish()
      } else {
        notify.error(
          screen === "live" ? "Couldn't move the room screen" : "Couldn't move the stage screen",
          { detail: problem },
        )
      }
      return false
    }
    // A move back to a display that was never the choice leaves the choice.
    if (placed?.index != null && placed.display && (pick || !recovering || w?.keep)) {
      // A pick keeps the flag it was made with. A move back keeps the saved one.
      const flag = pick ? !!expected?.nameUnique : carriedFlag(screen, placed.display)
      setQuietly(screen, placed.index, placed.display, pick, flag)
    }
    delete watched[screen]
    publish()
    void look()
    return true
  }

  /** Moves run one at a time per screen. A newer pick replaces one still waiting. */
  const move = (
    screen: Screen,
    expected?: Display,
    recovering = false,
    pick = false,
  ): Promise<boolean> => {
    const ticket = ++latest[screen]
    const run = queue[screen].then(() =>
      ticket === latest[screen] && isOpen(screen)
        ? show(screen, expected, recovering, pick)
        : false,
    )
    queue[screen] = run.catch(() => {})
    return run
  }

  /** The display came back, maybe at a new place in the list. */
  const back = async (screen: Screen, display: Display, label: string) => {
    if (await move(screen, display, true)) notify.success("Screen is back", { detail: label })
  }

  const look = async () => {
    if (looking) return
    looking = true
    try {
      const monitors = await availableMonitors()
      if (stopped) return
      if (monitors.length !== count) {
        count = monitors.length
        await loadDisplayLabels()
        if (stopped) return
      }
      for (const screen of SCREENS) {
        const w = watched[screen]
        if (!isOpen(screen) || moving.has(screen)) continue
        if (!w) {
          // Newly shown. Watch the display the backend put it on. A window
          // that was already open when this window loaded gets that display
          // from the backend too. Only when the backend can't say is it taken
          // to be on the chosen display, or on the primary one.
          const index = wanted(screen)
          const shown = useOutputStore.getState().shownOn[screen]
          const m = shown ?? monitors[index] ?? (await primaryMonitor()) ?? monitors[0]
          if (m && isOpen(screen) && !watched[screen]) {
            // The backend's display is as it was at the show, and may have
            // moved since. The pick's rule finds it.
            const at = indexOfShown(monitors, screen, shown, m)
            const now = at === -1 ? m : monitors[at]
            const fresh = watch(
              monitors,
              now,
              at === -1 ? index : at,
              isChoice(screen, monitors, at),
            )
            watched[screen] = fresh
            // A choice whose name was shared at the pick is never found by
            // that name, even with only one of the two connected now.
            if (sharedNameChoice(screen, now)) fresh.twins = Math.max(fresh.twins, 2)
            countTwins(monitors, fresh, twinsSeen)
            if (shown && at === -1) {
              // Its display went before the watch saw it, as when the
              // projector is unplugged while this window reloads.
              fresh.lost = true
              Object.assign(fresh, noticed())
            } else if (shown && useOutputStore.getState().shownAs[screen].unconfirmed) {
              // The backend sent it there but read it back elsewhere, before
              // this window reloaded. Try again sends it there once more.
              fresh.lost = true
              fresh.failed = true
              fresh.why = "unconfirmed"
              Object.assign(fresh, noticed())
            } else if (shown) {
              outputs.follow(screen, now)
              // Keep the display it went to, which also names the display
              // for settings saved with only an index.
              if (fresh.keep) setQuietly(screen, at, now)
            }
            forgetName(screen, fresh)
          }
          continue
        }
        countTwins(monitors, w, twinsSeen)
        forgetName(screen, w)
        const at = findDisplay(monitors, w)
        if (at === -1) {
          // Still at its place under its name, so a look-alike went and the
          // watch can't tell which.
          const why = whyMissing(monitors, w)
          if (!w.lost) Object.assign(w, noticed())
          w.lost = true
          w.failed = false
          w.why = why
        } else if (!w.lost) {
          // Another display came or went before this one in the list, or it
          // moved in the layout and the window with it. The watch follows it
          // there, so a display that takes its old place isn't taken for it.
          w.place = placeOf(monitors[at])
          if (w.keep) setQuietly(screen, at, monitors[at])
          outputs.follow(screen, monitors[at])
        } else if (!w.failed) {
          void back(screen, monitors[at], w.label)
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
    // A new index set elsewhere while a screen is open moves it there.
    if (!quiet) {
      if (s.monitorIndex !== prev.monitorIndex && s.outputOpen) void move("live")
      if (s.stageMonitorIndex !== prev.stageMonitorIndex && s.stageOpen) void move("stage")
    }
    if (s.outputOpen !== prev.outputOpen || s.stageOpen !== prev.stageOpen) follow()
    // A read-back that was still running when this window reloaded ended
    // with the window on another display.
    for (const screen of SCREENS) {
      const w = watched[screen]
      if (!s.shownAs[screen].unconfirmed || prev.shownAs[screen].unconfirmed) continue
      if (!w || w.lost || moving.has(screen)) continue
      w.lost = true
      w.failed = true
      w.why = "unconfirmed"
      Object.assign(w, noticed())
      publish()
    }
    // After a reload, the room's kept frame can arrive after the watch saw
    // a loss. It was on screen then too, on the room and the stage alike.
    if (s.retainedTitle !== prev.retainedTitle && heldFrame().kept) {
      const title = keptTitle()
      const late = SCREENS.flatMap((screen) => {
        const w = watched[screen]
        return title && w?.lost && w.kept && w.onScreen === null ? [w] : []
      })
      for (const w of late) w.onScreen = title
      if (late.length) publish()
    }
  })
  watcher = {
    pick: (screen, display) => move(screen, display, false, true),
    retry: (screen) => {
      const w = watched[screen]
      if (!w?.failed) return
      w.failed = false
      void look()
    },
  }
  follow()

  return () => {
    stopped = true
    watcher = null
    off()
    clearInterval(timer)
    island.setScreenLost(null)
  }
}
