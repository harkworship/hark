import { invoke } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { commands, HIDDEN, type Screen } from "@/lib/screens"
import { notify } from "./notify"
import { on } from "./tauri"

/**
 * Bumped by every show, hide and screen-hidden event, so a refresh, show or
 * hide reply that was asked for before one of them cannot undo it.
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
 * Record a show or hide reply. If the window changed while the command ran,
 * for example the window manager hid it, the reply is out of date, so ask the
 * backend instead.
 */
function settle(screen: Screen, asked: number, open: boolean) {
  if (asked === changes[screen]) setOpen(screen, open)
  else refreshScreen(screen)
}

async function show(screen: Screen) {
  const s = useOutputStore.getState()
  const asked = changes[screen]
  await invoke(commands[screen].show, {
    monitorIndex: screen === "live" ? s.monitorIndex : s.stageMonitorIndex,
  })
  // The window pulls state when it loads. Push once more so it is in sync
  // the moment it appears.
  if (screen === "live") useBroadcastStore.getState().syncProgramToOutput()
  settle(screen, asked, true)
}

async function hide(screen: Screen) {
  const asked = changes[screen]
  await invoke(commands[screen].hide)
  settle(screen, asked, false)
}

function refreshScreen(screen: Screen) {
  const asked = changes[screen]
  void invoke<boolean>(commands[screen].isOpen)
    .then((open) => {
      if (asked === changes[screen]) apply(screen, open)
    })
    .catch(() => {})
}

/** Ask the backend which windows are showing. */
function refresh() {
  refreshScreen("live")
  refreshScreen("stage")
}

export const outputs = {
  show,
  hide,
  refresh,
  toggle: (screen: Screen) =>
    (isOpen(screen) ? hide(screen) : show(screen)).catch((e: unknown) => {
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
