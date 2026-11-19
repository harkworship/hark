import { invoke } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { commands, HIDDEN, type Display, type Placement, type Screen } from "@/lib/screens"
import { notify } from "./notify"
import { on } from "./tauri"

/**
 * Bumped by every show, hide and screen-hidden event, so a refresh reply that
 * was asked for before one of them cannot undo it.
 */
const changes: Record<Screen, number> = { live: 0, stage: 0 }

function apply(screen: Screen, open: boolean) {
  useOutputStore.setState(screen === "live" ? { outputOpen: open } : { stageOpen: open })
}

function setOpen(screen: Screen, open: boolean) {
  changes[screen]++
  apply(screen, open)
}

function isOpen(screen: Screen) {
  const s = useOutputStore.getState()
  return screen === "live" ? s.outputOpen : s.stageOpen
}

/**
 * Show a screen window on its chosen display, or on `display` wherever it now
 * is in the list. The backend refuses a `display` that is gone or that two
 * displays match. Resolves to where it went.
 */
async function show(screen: Screen, display?: Display): Promise<Placement | null> {
  const s = useOutputStore.getState()
  const placed = await invoke<Placement | null>(commands[screen].show, {
    monitorIndex: screen === "live" ? s.monitorIndex : s.stageMonitorIndex,
    display: display ?? null,
  })
  // The window pulls state when it loads. Push once more so it is in sync
  // the moment it appears.
  if (screen === "live") useBroadcastStore.getState().syncProgramToOutput()
  setOpen(screen, true)
  return placed ?? null
}

async function hide(screen: Screen) {
  await invoke(commands[screen].hide)
  setOpen(screen, false)
}

/** Ask the backend which windows are showing. */
function refresh() {
  for (const screen of ["live", "stage"] as const) {
    const asked = changes[screen]
    void invoke<boolean>(commands[screen].isOpen)
      .then((open) => {
        if (asked === changes[screen]) apply(screen, open)
      })
      .catch(() => {})
  }
}

export const outputs = {
  show,
  hide,
  refresh,
  toggle: (screen: Screen) =>
    (isOpen(screen) ? hide(screen) : show(screen).then(() => {})).catch((e: unknown) => {
      notify.error(
        screen === "live" ? "Could not change the output" : "Could not change the stage display",
        {
          detail: String(e),
        },
      )
      refresh()
    }),
}

export function startOutputEvents(): () => void {
  // Listen first, so a screen hidden while the first refresh is out is heard.
  const off = on<Screen>(HIDDEN, (screen) => setOpen(screen, false))
  refresh()
  return off
}
