import { invoke } from "@tauri-apps/api/core"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { isOnAir, pickThemeForKind, useBroadcastStore } from "@/stores/broadcast-store"
import { SERVERS_OFF, useRemoteStore, type RemoteServers } from "@/stores/remote-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { all, on } from "./tauri"

/** OSC and HTTP payloads arrive as JSON strings or objects. */
function parse(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const v: unknown = JSON.parse(raw)
      return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
}

const broadcast = () => useBroadcastStore.getState()

const commands: Record<string, (p: Record<string, unknown>) => void> = {
  next: () => scheduleActions.liveAdvance(1),
  prev: () => scheduleActions.liveAdvance(-1),
  show: () => scheduleActions.commitLive(),
  hide: () => broadcast().clearProgram(),
  on_air: (p) => {
    if (p.active === true) scheduleActions.commitLive()
    else if (p.active === false) broadcast().clearProgram()
  },
  theme: (p) => {
    if (typeof p.name !== "string") return
    const name = p.name.toLowerCase()
    const theme = broadcast().themes.find((t) => t.name.toLowerCase() === name)
    if (theme) broadcast().setDefaultTheme("scripture", theme.id)
  },
  // The store keeps it between 0.80 and 1.
  confidence: (p) => {
    if (typeof p.value === "number" && Number.isFinite(p.value)) {
      useSettingsStore.getState().setConfidenceThreshold(p.value)
    }
  },
  // The output has no opacity control yet. The command is logged and ignored.
  opacity: () => {},
}

function snapshot() {
  const b = broadcast()
  const theme = pickThemeForKind(b.themes, b.scriptureThemeId, b.songThemeId, b.programKind)
  return {
    onAir: isOnAir(b),
    activeTheme: theme?.name ?? null,
    liveVerse: b.program?.reference ?? null,
    queueLength: useScheduleStore.getState().items.length,
    confidenceThreshold: useSettingsStore.getState().confidenceThreshold,
  }
}

/** The ports Hark asks for. When one is taken, the backend picks a free one. */
const HTTP_PORT = 8080
const OSC_PORT = 8000

interface RemoteAddress {
  ip: string | null
  /** The phone page, with the key for this run of the server in it. */
  phoneUrl: string | null
  qrSvg: string | null
}

const setServers = (patch: Partial<RemoteServers>) =>
  useRemoteStore.setState((s) => ({ servers: { ...s.servers, ...patch } }))

/** Stop both servers, treating "not running" as done. */
const stopBoth = () =>
  Promise.all([invoke("stop_http").catch(() => {}), invoke("stop_osc").catch(() => {})])

/**
 * Start or stop both servers to match the Settings switch. Calls run one
 * after another, so a quick off and on cannot leave a server half started.
 * Both servers are stopped first either way: after the window reloads, the
 * ones from before can still be running.
 */
let applying: Promise<void> = Promise.resolve()
function applyRemoteControl(on: boolean): Promise<void> {
  applying = applying.then(async () => {
    setServers({ busy: true })
    await stopBoth()
    if (!on) {
      setServers(SERVERS_OFF)
      return
    }
    try {
      const httpPort = await invoke<number>("start_http", { port: HTTP_PORT })
      const oscPort = await invoke<number>("start_osc", { port: OSC_PORT })
      const address = await invoke<RemoteAddress>("get_remote_address")
      setServers({ ...address, busy: false, running: true, error: null, httpPort, oscPort })
    } catch (e) {
      // Whatever did start must not stay open with the switch off.
      await stopBoth()
      setServers({ ...SERVERS_OFF, error: String(e) })
    }
  })
  return applying
}

/** Read the network address again, in case the computer moved networks. */
function refreshAddress(): Promise<void> {
  applying = applying.then(async () => {
    if (!useRemoteStore.getState().servers.running) return
    try {
      setServers(await invoke<RemoteAddress>("get_remote_address"))
    } catch {
      // The servers stopped on their own. The next switch change starts over.
    }
  })
  return applying
}

const viewingRemote = () => {
  const d = useSettingsDialogStore.getState()
  return d.isOpen && d.activeSection === "remote"
}

/**
 * Remote commands from the OSC and HTTP servers, and the status the HTTP
 * server reports at /api/v1/status. Status is pushed when it changes instead
 * of on a timer. The servers run while Remote control is on in Settings,
 * which starts off each time Hark opens.
 */
export function startRemote(): () => void {
  // Off at launch stops servers left over from before a window reload.
  void applyRemoteControl(useSettingsStore.getState().remoteControl)
  let last = ""
  let queued = false
  // One write at a time, so an older status can never land after a newer one.
  // Only the newest status waits while a write is out.
  let waiting: ReturnType<typeof snapshot> | null = null
  let sending = false
  const send = async () => {
    sending = true
    while (waiting) {
      const next = waiting
      waiting = null
      // The HTTP server may not be running.
      await invoke("update_remote_status", next).catch(() => {})
    }
    sending = false
  }
  const push = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      const next = snapshot()
      const key = JSON.stringify(next)
      if (key === last) return
      last = key
      waiting = next
      if (!sending) void send()
    })
  }

  const listeners = Object.entries(commands).map(([name, run]) =>
    on<unknown>(`remote:${name}`, (payload) => {
      useRemoteStore.getState().record(name)
      run(parse(payload))
    }),
  )

  push()
  let viewing = viewingRemote()
  return all([
    ...listeners,
    useBroadcastStore.subscribe(push),
    useScheduleStore.subscribe(push),
    useSettingsStore.subscribe((s, prev) => {
      if (s.remoteControl !== prev.remoteControl) void applyRemoteControl(s.remoteControl)
      push()
    }),
    useSettingsDialogStore.subscribe(() => {
      const now = viewingRemote()
      if (now && !viewing) void refreshAddress()
      viewing = now
    }),
    // Queued behind any start still in flight, so that start cannot leave the servers on.
    () => void applyRemoteControl(false),
  ])
}
