import { invoke } from "@tauri-apps/api/core"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import {
  commands,
  followState,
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
 * Open or closed, and the display a show put it on. A closed screen is on
 * none. Without `on`, an open screen keeps the display it has.
 */
function apply(screen: Screen, open: boolean, on?: Display | null) {
  const s = useOutputStore.getState()
  const shownOn = {
    ...s.shownOn,
    [screen]: open ? (on === undefined ? s.shownOn[screen] : on) : null,
  }
  useOutputStore.setState(
    screen === "live" ? { outputOpen: open, shownOn } : { stageOpen: open, shownOn },
  )
}

function setOpen(screen: Screen, open: boolean, on?: Display | null) {
  changes[screen]++
  apply(screen, open, on)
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
  const s = useOutputStore.getState()
  // Read before the show: only a room window that is already up shows the
  // frame the backend kept. A hidden one appears with its old frame.
  const keepFrame = screen === "live" && roomShowsRetained(s)
  const asked = hides[screen]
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
  // The window pulls state when it loads. Push once more so it is in sync
  // the moment it appears. Not while Program is empty and the room was
  // already up with a frame from before a reload: moving the window must not
  // blank it. Black or a Take clears that frame. A room window that was
  // hidden gets Program, empty or not, so no old frame shows in the room.
  const b = useBroadcastStore.getState()
  if (screen === "live" && (isOnAir(b) || !keepFrame)) b.syncProgramToOutput()
  setOpen(screen, true, placed?.display ?? null)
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

/** Whether a live payload from the backend puts anything on the room screen. */
function hasContent(p: Record<string, unknown> | null): boolean {
  return !!p && (["verse", "media", "slide", "countdown"] as const).some((k) => p[k] != null)
}

/**
 * Ask the backend which windows are showing, and for an open one, the display
 * it was last shown on. After this window reloads, that is how the screen
 * watch knows which display to watch.
 */
function refresh() {
  for (const screen of ["live", "stage"] as const) {
    const asked = changes[screen]
    void invoke<boolean>(commands[screen].isOpen)
      .then(async (open) => {
        const on = open
          ? await invoke<Display | null>(commands[screen].shownOn).catch(() => null)
          : null
        if (asked === changes[screen]) apply(screen, open, on ?? undefined)
      })
      .catch(() => {})
  }
}

export const outputs = {
  show,
  hide,
  refresh,
  follow,
  toggle: (screen: Screen) =>
    (isOpen(screen) ? hide(screen) : show(screen).then((p) => sayFallback(screen, p))).catch(
      (e: unknown) => {
        notify.error(
          screen === "live" ? "Could not change the output" : "Could not change the stage display",
          {
            detail: String(e),
          },
        )
        refresh()
      },
    ),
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
  const unfollow = followState<Record<string, unknown>>(
    "live-output-changed",
    "get_live_output",
    (p) => useOutputStore.setState({ retainedOnAir: hasContent(p) }),
  )
  return () => {
    off()
    unfollow()
  }
}
