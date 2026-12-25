import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useNdiFeeds, type NdiFeed } from "@/stores/ndi-store"
import {
  mainUnplaced,
  readDisplays,
  roomShowsRetained,
  secondaryDisplay,
  SHOWN_AS_ASKED,
  stageDisplay,
  useOutputStore,
  type ShownAs,
} from "@/stores/output-store"
import {
  commands,
  followState,
  FRAME_APPLIED,
  HIDDEN,
  SCREEN_TROUBLE,
  type Display,
  type Placement,
  type Screen,
  type ScreenTrouble,
} from "@/lib/screens"
import { notify } from "./notify"
import { expectAnswer, restartRoom, watchRoomPage } from "./room-page"
import { displayLabel } from "@/lib/display-labels"
import { collectThemeImageUrls } from "@/lib/theme-images"
import type { BroadcastTheme } from "@/types/broadcast"
import { on } from "./tauri"

/**
 * Bumped by every show, hide and screen-hidden event, so a refresh, show or
 * hide reply that was asked for before one of them cannot undo it.
 */
const changes: Record<Screen, number> = { live: 0, stage: 0 }

/**
 * Bumped by every hide asked for here and every screen-hidden event, as when
 * Esc or Alt+F4 hides a screen. A show reply that was asked for before the
 * latest hide is dropped, so it can't mark a hidden screen open.
 */
const hides: Record<Screen, number> = { live: 0, stage: 0 }

/**
 * Open or closed, and the display a show put it on and how. A closed screen
 * is on none. Without `on`, an open screen keeps the display it has.
 */
function apply(screen: Screen, open: boolean, on?: Display | null, as?: ShownAs) {
  const s = useOutputStore.getState()
  const shownOn = {
    ...s.shownOn,
    [screen]: open ? (on === undefined ? s.shownOn[screen] : on) : null,
  }
  const shownAs = {
    ...s.shownAs,
    [screen]: open ? (as ?? s.shownAs[screen]) : SHOWN_AS_ASKED,
  }
  useOutputStore.setState(
    screen === "live"
      ? { outputOpen: open, shownOn, shownAs }
      : { stageOpen: open, shownOn, shownAs },
  )
}

function setOpen(screen: Screen, open: boolean, on?: Display | null, as?: ShownAs) {
  changes[screen]++
  // It did what was asked, so an older "couldn't" no longer holds.
  notify.clear(`change-${screen}`)
  if (screen === "live") notify.clear(open ? "room-still-hidden" : "room-stopped")
  apply(screen, open, on, as)
}

/** How long a show waits for the room window to put up Program. */
export const APPLY_WAIT_MS = 1000

/**
 * Numbers each push that must replace the room window's frame at once. It
 * starts from the clock, so a cut after this window reloads is never one the
 * room window answered before.
 */
let cuts = Date.now()

/**
 * Before a hidden room window shows, push Program as a cut and wait until the
 * window says it put that up. The window still holds the frame it had when
 * it was hidden, and after a reload of this window that can be a verse long
 * gone from Program, even before this window hears what the backend kept.
 * With no answer within `APPLY_WAIT_MS` the room's page is started again: it
 * may have locked up while nobody could see it. False when the push failed, or
 * the page didn't come back.
 */
async function programFirst(): Promise<boolean> {
  const cut = ++cuts
  let done: (applied: boolean) => void = () => {}
  const applied = new Promise<boolean>((resolve) => (done = resolve))
  const off = await listen<number>(FRAME_APPLIED, (e) => {
    if (e.payload === cut) done(true)
  }).catch(() => null)
  const timer = setTimeout(() => done(false), APPLY_WAIT_MS)
  try {
    if (!(await useBroadcastStore.getState().syncProgramToOutput(cut))) return false
    return (await applied) || (await restartRoom())
  } finally {
    clearTimeout(timer)
    off?.()
  }
}

/** The room window wasn't shown, as it might still hold an old frame. */
function sayStillHidden() {
  notify.warn("The room screen stays hidden", {
    id: "room-still-hidden",
    detail: "The room window didn't confirm it has what is on screen now, so Hark didn't show it.",
    action: {
      label: "Retry",
      run: () => void (isOpen("live") || toggle("live")),
      // On screen's More, which turns the main screen on, or Screens when no On
      // screen piece is on the desk.
      focus: ['[data-slot="program-panel"] [data-piece-more]', '[data-tour="screens"]'],
    },
  })
}

function isOpen(screen: Screen) {
  const s = useOutputStore.getState()
  return screen === "live" ? s.outputOpen : s.stageOpen
}

/**
 * Until the operator picks a screen's display, it goes on a secondary one. At
 * start there may have been only one display, and the screen then sits on the
 * operator's own. One plugged in since is found here, as the screen opens.
 * Stage looks each time, as Main may have taken its last one. The choice isn't
 * saved, as the one made at start isn't.
 */
async function placeUnpicked(screen: Screen) {
  if (useOutputStore.getState().picked[screen]) return
  const displays = await readDisplays()
  const s = useOutputStore.getState()
  if (s.picked[screen] || displays.list.length === 0) return
  if (screen === "stage") useOutputStore.setState(stageDisplay(displays, s))
  else if (mainUnplaced(displays, s)) {
    useOutputStore.setState(secondaryDisplay(displays, s.shownOn.stage) ?? {})
  }
}

/**
 * Show a screen window on `display` wherever it now is in the list, or on the
 * display picked for it. The backend refuses a display that is gone or that
 * two displays match, rather than use whatever now sits at the saved index.
 * Settings saved before displays were kept have only the index, and use it.
 * With `confirm`, the backend waits until the window reports its display and
 * gives that as `on`. Without it, `on` is null and the reply comes at once. The
 * backend is then asked how the read-back ended, so a room screen that opened
 * over the operator's own display is said.
 * Resolves to where it went, or null when the window stays hidden: a hide
 * overtook it, or the room window didn't confirm it put up Program.
 */
async function show(screen: Screen, display?: Display, confirm = false): Promise<Placement | null> {
  // Read before the show: only a room window that is already up shows the
  // frame the backend kept. A hidden one appears with its old frame, so it
  // gets Program, empty or not, before it shows.
  const keepFrame = screen === "live" && roomShowsRetained(useOutputStore.getState())
  const closed = !isOpen(screen)
  const hidden = screen === "live" && closed
  const asked = hides[screen]
  const ready = !hidden || (await programFirst())
  if (asked !== hides[screen]) return null
  if (!ready) {
    sayStillHidden()
    return null
  }
  if (closed && !display) await placeUnpicked(screen)
  if (asked !== hides[screen]) return null
  const s = useOutputStore.getState()
  const seen = changes[screen]
  let placed: Placement | null
  try {
    placed = await invoke<Placement | null>(commands[screen].show, {
      monitorIndex: screen === "live" ? s.monitorIndex : s.stageMonitorIndex,
      display: display ?? (screen === "live" ? s.monitor : s.stageMonitor),
      confirm,
    })
  } catch (e) {
    if (asked !== hides[screen]) return null
    throw e
  }
  if (asked !== hides[screen] || placed?.hidden) return null
  // A room window that was already up gets Program again. Not while Program
  // is empty and the room has a frame from before a reload: moving the
  // window must not blank it. Black or a Take clears that frame.
  const b = useBroadcastStore.getState()
  if (screen === "live" && !hidden && (isOnAir(b) || !keepFrame)) void b.syncProgramToOutput()
  // The window changed while the command ran (the window manager hid it, say),
  // so the reply is out of date. Ask the backend instead.
  if (seen !== changes[screen]) refreshScreen(screen)
  else {
    setOpen(screen, true, placed?.display ?? null, {
      chosen: placed?.chosen ?? true,
      unconfirmed:
        confirm && !!placed?.display && !(placed.on && sameDisplay(placed.on, placed.display)),
    })
    if (placed?.checking) askLater(screen, changes[screen], PENDING_ASKS)
  }
  return placed ?? null
}
/**
 * Hide a screen window. If the window changed while the command ran, for
 * example the window manager showed it again, the reply is out of date, so
 * ask the backend instead.
 */
async function hide(screen: Screen) {
  hides[screen]++
  const seen = changes[screen]
  await invoke(commands[screen].hide)
  if (seen === changes[screen]) setOpen(screen, false)
  else refreshScreen(screen)
}

/** Ask the backend about one screen, as `refresh` does for both. */
function refreshScreen(screen: Screen) {
  ask(screen, changes[screen], PENDING_ASKS)
}

function sameDisplay(a: Display, b: Display): boolean {
  return (
    a.name === b.name &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.size.width === b.size.width &&
    a.size.height === b.size.height
  )
}

/**
 * The screen watch saw the shown display move in the layout, and the window
 * with it. Tell the backend, so after a reload this window looks for the
 * display where it is now. The backend takes it only while it still holds
 * the display this window last heard of, so a newer show wins.
 */
function follow(screen: Screen, display: Display) {
  const from = useOutputStore.getState().shownOn[screen]
  if (!from || !isOpen(screen) || sameDisplay(from, display)) return
  apply(screen, true, display)
  const place = ({ name, position, size }: Display) => ({ name, position, size })
  void invoke(commands[screen].follow, { from: place(from), to: place(display) }).catch(() => {})
}

/**
 * A plain Show whose chosen display isn't connected goes to the primary
 * display. Say so. The screen watch doesn't keep that display as the choice.
 */
function sayFallback(screen: Screen, placed: Placement | null) {
  if (!placed || placed.chosen) return
  notify.warn("The chosen display isn't connected", {
    detail: `The ${screen === "live" ? "room" : "stage"} screen went to ${displayLabel(
      placed.display?.name ?? null,
      "another display",
    )} for now. That display isn't kept as its choice.`,
  })
}

/** The parts of a live payload from the backend that say what it shows. */
interface Frame {
  theme?: BroadcastTheme
  backgroundKey?: string
  foregroundKey?: string | null
  verse?: { reference?: string } | null
  media?: { name?: string } | null
  slide?: unknown
  countdown?: unknown
  /** Counts the frames sent. The room answers with it. */
  push?: number
}

/** Whether a live payload from the backend puts anything on the room screen. */
function hasContent(p: Frame | null): boolean {
  return !!p && (["verse", "media", "slide", "countdown"] as const).some((k) => p[k] != null)
}

/** What a live payload shows, said as the on-air pill says it, or null. */
function titleOf(p: Frame | null): string | null {
  if (!p || !hasContent(p)) return null
  if (p.countdown != null) return "Countdown"
  return p.verse?.reference ?? p.media?.name ?? "A slide"
}

/** A frame's keys, as Program's keys say them. */
export function frameKeys(background: string | undefined, foreground: string | null | undefined) {
  return JSON.stringify([background ?? "__black__", foreground ?? null])
}

/**
 * The keys of the frame the backend holds, and whether it is the frame it
 * kept from before this window loaded. A push the backend took replaces it.
 * One it refused doesn't, though Program here changed.
 */
let held = { keys: frameKeys(undefined, null), kept: true }

/** The pictures of the theme that last drew a verse, and of the one said not to show. */
const themePictures = { drawn: "", missing: "" }

export function heldFrame(): Readonly<typeof held> {
  return held
}

/** Where the backend last showed a screen window: `Shown` in live_output.rs. */
interface Shown {
  /** The display the show sent the window to. */
  display: Display
  chosen: boolean
  /** The show read the window's display back. */
  checked: boolean
  /** That read-back is still running. */
  pending?: boolean
  /** What the window reported then, or null. */
  on: Display | null
}

/** How long to wait before asking again about a read-back still running. */
export const PENDING_WAIT_MS = 250

/** Asks about a running read-back give up after this many, about 5 s. */
const PENDING_ASKS = 20

/**
 * Ask the backend which windows are showing, and for an open one, where it
 * was last shown. After this window reloads, that is how the screen watch
 * knows which display to watch, and whether the window was read back there.
 * A read-back still running is asked about again until it ends, so the
 * watch hears how it ended. An ask that fails is made again too, or a screen
 * that is up could be taken for hidden.
 */
function refresh() {
  for (const screen of ["live", "stage"] as const) ask(screen, changes[screen], PENDING_ASKS)
}

function askLater(screen: Screen, asked: number, left: number) {
  setTimeout(() => ask(screen, asked, left), PENDING_WAIT_MS)
}

function ask(screen: Screen, asked: number, left: number) {
  void invoke<boolean>(commands[screen].isOpen)
    .then(async (open) => {
      const shown = open
        ? await invoke<Shown | null>(commands[screen].shownOn).catch(() => null)
        : null
      if (asked !== changes[screen]) return
      if (!shown) return apply(screen, open)
      apply(screen, open, shown.display, {
        chosen: shown.chosen,
        unconfirmed: shown.checked && !(shown.on && sameDisplay(shown.on, shown.display)),
      })
      if (shown.pending && left > 1) askLater(screen, asked, left - 1)
    })
    .catch((e: unknown) => {
      if (asked !== changes[screen]) return
      if (left > 1) askLater(screen, asked, left - 1)
      else console.error(`[outputs] could not ask whether ${screen} is open`, e)
    })
}

/**
 * The show a Show press started, per screen, until it ends. A room show can
 * wait for the room's page with the screen still closed, so a second press
 * then must not start another show.
 */
const showing: Record<Screen, Promise<void> | null> = { live: null, stage: null }

function toggle(screen: Screen): Promise<void> {
  const open = isOpen(screen)
  if (!open && showing[screen]) return showing[screen]
  const run = (open ? hide(screen) : show(screen).then((p) => sayFallback(screen, p))).catch(
    (e: unknown) => {
      notify.error(
        screen === "live" ? "Could not change the output" : "Could not change the stage display",
        { id: `change-${screen}`, detail: String(e) },
      )
      refresh()
    },
  )
  if (open) return run
  const pending = run.finally(() => {
    if (showing[screen] === pending) showing[screen] = null
  })
  showing[screen] = pending
  return pending
}

export const outputs = {
  show,
  hide,
  refresh,
  follow,
  toggle,
}

/** A feed that is running or starting. With none, no picture is missing. */
const inUse = (feed: NdiFeed) => feed.on || feed.busy || feed.unknown

/** Say what a screen window reported about itself, since the room must not see it. */
function sayTrouble({ screen, what }: ScreenTrouble) {
  const live = screen === "live"
  if (what === "content") {
    notify.error(live ? "The room screen may be behind" : "The stage screen may be behind", {
      id: `behind-${screen}`,
      detail: `Check what ${live ? "the room sees" : "it shows"}. If it's wrong, press Show again, or close Hark and open it again.`,
    })
    return
  }
  if (what === "media") {
    notify.error(`A picture or video won't show on the ${live ? "room" : "stage"} screen`, {
      id: `media-${screen}`,
      detail:
        "Its file may have moved, or it can't be played. Show something else, or add the file again.",
    })
    return
  }
  if (what === "theme") {
    themePictures.missing = themePictures.drawn
    notify.error(`The theme's picture won't show on the ${live ? "room" : "stage"} screen`, {
      id: `theme-${screen}`,
      detail:
        "Its file may have moved, or it can't be read. The words still show. Choose another theme, or add the picture again in Theme designer.",
    })
    return
  }
  if (what === "hide") {
    notify.error(`The ${live ? "room" : "stage"} screen didn't hide`, {
      id: `hide-${screen}`,
      detail: "Press Esc there again, or hide it under Screens.",
    })
    return
  }
  if (!inUse(useNdiFeeds.getState()[live ? "audience" : "stage"])) return
  notify.error(`${live ? "" : "Stage "}NDI may not be getting the picture`, {
    id: `ndi-picture-${screen}`,
    detail: "If the stream looks wrong, press Show again, or turn NDI off and on under Screens.",
  })
}

export function startOutputEvents(): () => void {
  // Listen first, so a screen hidden while the first refresh is out is heard.
  const off = on<Screen>(HIDDEN, (screen) => {
    hides[screen]++
    setOpen(screen, false)
    notify.clear(`hide-${screen}`)
  })
  const offTrouble = on<ScreenTrouble>(SCREEN_TROUBLE, sayTrouble)
  const offAnswers = watchRoomPage()
  refresh()
  // The backend keeps the live frame across a reload of this window, so the
  // room can show something while Program here is still empty.
  held = { keys: frameKeys(undefined, null), kept: true }
  useOutputStore.setState({ retainedKept: true })
  const unfollow = followState<Frame>("live-output-changed", "get_live_output", (p, changed) => {
    if (changed && p?.push !== undefined) expectAnswer(p.push)
    const keys = frameKeys(p?.backgroundKey, p?.foregroundKey)
    // What wouldn't show has left the screens. Pausing it or seeking in it keeps its keys.
    if (keys !== held.keys) for (const id of ["media-live", "media-stage"]) notify.clear(id)
    // Only a verse draws the theme. The next one in the same look still misses its picture.
    if (p?.theme && p.verse && !p.slide && !p.media && !p.countdown) {
      themePictures.drawn = collectThemeImageUrls(p.theme).join("\n")
      if (themePictures.drawn !== themePictures.missing) notify.clear("theme-live")
    }
    held = { keys, kept: held.kept && !changed }
    useOutputStore.setState({
      retainedOnAir: hasContent(p),
      retainedTitle: titleOf(p),
      retainedKept: held.kept,
    })
  })
  return () => {
    off()
    offTrouble()
    offAnswers()
    unfollow()
  }
}
