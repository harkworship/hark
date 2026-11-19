import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import {
  roomShowsRetained,
  SHOWN_AS_ASKED,
  useOutputStore,
  type ShownAs,
} from "@/stores/output-store"
import {
  commands,
  followState,
  FRAME_APPLIED,
  HIDDEN,
  type Display,
  type Placement,
  type Screen,
} from "@/lib/screens"
import { notify } from "./notify"
import { on } from "./tauri"

/**
 * Bumped by every show, hide and screen-hidden event, so a refresh reply that
 * was asked for before one of them cannot undo it.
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
 * Before a hidden room window shows, push Program and wait until the window
 * has put it up. The window still holds the frame it had when it was
 * hidden, and after a reload of this window that can be a verse long gone
 * from Program. With nothing held there the push alone is enough. A window
 * that never answers, as one still loading, shows after `APPLY_WAIT_MS`.
 */
async function programFirst(): Promise<void> {
  const b = useBroadcastStore.getState()
  if (!useOutputStore.getState().retainedOnAir) {
    await b.syncProgramToOutput()
    return
  }
  const cut = ++cuts
  let done = () => {}
  const applied = new Promise<void>((resolve) => (done = resolve))
  const off = await listen<number>(FRAME_APPLIED, (e) => {
    if (e.payload === cut) done()
  }).catch(() => null)
  const timer = setTimeout(done, APPLY_WAIT_MS)
  try {
    if (await b.syncProgramToOutput(cut)) await applied
  } finally {
    clearTimeout(timer)
    off?.()
  }
}

function isOpen(screen: Screen) {
  const s = useOutputStore.getState()
  return screen === "live" ? s.outputOpen : s.stageOpen
}

/**
 * Show a screen window on `display` wherever it now is in the list, or on the
 * display picked for it. The backend refuses a display that is gone or that
 * two displays match, rather than use whatever now sits at the saved index.
 * Settings saved before displays were kept have only the index, and use it.
 * With `confirm`, the backend waits until the window reports its display and
 * gives that as `on`. Without it, `on` is null and the reply comes at once.
 * Resolves to where it went, or null when a hide overtook it and the window
 * stays hidden.
 */
async function show(screen: Screen, display?: Display, confirm = false): Promise<Placement | null> {
  // Read before the show: only a room window that is already up shows the
  // frame the backend kept. A hidden one appears with its old frame, so it
  // gets Program, empty or not, before it shows.
  const keepFrame = screen === "live" && roomShowsRetained(useOutputStore.getState())
  const hidden = screen === "live" && !useOutputStore.getState().outputOpen
  const asked = hides[screen]
  if (hidden) await programFirst()
  if (asked !== hides[screen]) return null
  const s = useOutputStore.getState()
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
  setOpen(screen, true, placed?.display ?? null, {
    chosen: placed?.chosen ?? true,
    unconfirmed: false,
  })
  return placed ?? null
}

async function hide(screen: Screen) {
  hides[screen]++
  await invoke(commands[screen].hide)
  setOpen(screen, false)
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
  void invoke(commands[screen].follow, { from, to: display }).catch(() => {})
}

/**
 * A plain Show whose chosen display isn't connected goes to the primary
 * display. Say so. The screen watch doesn't keep that display as the choice.
 */
function sayFallback(screen: Screen, placed: Placement | null) {
  if (!placed || placed.chosen) return
  notify.warn("The chosen display isn't connected", {
    detail: `The ${screen === "live" ? "room" : "stage"} screen went to ${
      placed.display?.name ?? "another display"
    } for now. That display isn't kept as its choice.`,
  })
}

/** The parts of a live payload from the backend that say what it shows. */
interface Frame {
  verse?: { reference?: string } | null
  media?: { name?: string } | null
  slide?: unknown
  countdown?: unknown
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

/** Where the backend last showed a screen window: `Shown` in live_output.rs. */
interface Shown {
  /** The display the show sent the window to. */
  display: Display
  chosen: boolean
  /** The show read the window's display back. */
  checked: boolean
  /** What the window reported then, or null. */
  on: Display | null
}

/**
 * Ask the backend which windows are showing, and for an open one, where it
 * was last shown. After this window reloads, that is how the screen watch
 * knows which display to watch, and whether the window was read back there.
 */
function refresh() {
  for (const screen of ["live", "stage"] as const) {
    const asked = changes[screen]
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
      })
      .catch(() => {})
  }
}

/**
 * The show a Show press started, per screen, until it ends. A room show can
 * wait up to `APPLY_WAIT_MS` with the screen still closed, so a second press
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
        {
          detail: String(e),
        },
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

export function startOutputEvents(): () => void {
  // Listen first, so a screen hidden while the first refresh is out is heard.
  const off = on<Screen>(HIDDEN, (screen) => {
    hides[screen]++
    setOpen(screen, false)
  })
  refresh()
  // The backend keeps the live frame across a reload of this window, so the
  // room can show something while Program here is still empty.
  const unfollow = followState<Frame>("live-output-changed", "get_live_output", (p) =>
    useOutputStore.setState({ retainedOnAir: hasContent(p), retainedTitle: titleOf(p) }),
  )
  return () => {
    off()
    unfollow()
  }
}
