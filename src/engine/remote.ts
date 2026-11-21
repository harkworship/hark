import { invoke } from "@tauri-apps/api/core"
import { openSettings, useSettingsDialogStore } from "@/lib/settings-dialog"
import { isOnAir, pickThemeForKind, useBroadcastStore } from "@/stores/broadcast-store"
import { useRemoteStore, type RemoteServers } from "@/stores/remote-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { island } from "./island"
import { NOT_RUNNING } from "./not-running"
import { notify } from "./notify"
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

const PHONE_OFF = { running: false, httpPort: null, phoneUrl: null, qrSvg: null, finding: false }

export type Transport = "http" | "osc"

/** What a server start returns: its port, and the number its events carry. */
interface RemoteStart {
  port: number
  generation: number
}

/** A remote command as the backend emits it, tagged with the server run it came through. */
interface RemoteEvent {
  transport: Transport
  generation: number
  data: unknown
}

/**
 * The server run whose commands Hark acts on, per transport. Null from the
 * moment a switch goes off: Tauri can still deliver events the stopped
 * server sent, and those must not reach the broadcast.
 */
const live: Record<Transport, number | null> = { http: null, osc: null }

/**
 * The latest switch change per transport. A start or stop that finishes
 * after a newer change does not touch that switch, its error or `live`.
 */
const latest: Record<Transport, number> = { http: 0, osc: 0 }

/** A switch changed. Its old server's commands stop counting right away. */
function request(transport: Transport): number {
  live[transport] = null
  return ++latest[transport]
}

/**
 * Stop a server. Null once the backend confirms it stopped or was not
 * running. Otherwise why the stop failed: it may not have reached the
 * backend, so the server may still run.
 */
async function stopServer(transport: Transport): Promise<string | null> {
  try {
    await invoke(transport === "http" ? "stop_http" : "stop_osc")
    return null
  } catch (e) {
    const msg = String(e)
    return msg === NOT_RUNNING[transport] ? null : msg
  }
}

/** The island notice for a server Hark couldn't stop at launch. */
const STOP_FAILED = "remote-stop-failed"

/**
 * Settings may be closed at launch, so a server left from before a reload
 * that can't be stopped is also said in the island. A paired phone may still
 * read the on-air state, so the notice does not time out. It stays until
 * the operator closes it, a newer notice replaces it, or both stops go
 * through.
 */
function launchStopFailed(detail: string): void {
  notify.error("Hark couldn't stop remote control", {
    detail,
    id: STOP_FAILED,
    ms: 0,
    action: { label: "Open Settings", run: () => openSettings("remote") },
  })
}

/** Take the launch notice down once both servers' stops have gone through. */
function stopsConfirmed(): void {
  const { stopError, oscStopError } = useRemoteStore.getState().servers
  if (stopError === null && oscStopError === null) island.clearNotice(STOP_FAILED)
}

/**
 * Server starts and stops run one after another, so a quick off and on
 * cannot leave a server half started.
 */
let applying: Promise<void> = Promise.resolve()
function queue(step: () => Promise<void>): Promise<void> {
  applying = applying.then(step)
  return applying
}

/**
 * Start or stop the phone server to match its switch. The server is stopped
 * first either way: after the window reloads, the one from before can still
 * be running. When it can't start, the switch goes back off and the error
 * stays until the switch is turned on again.
 *
 * When a stop fails, the server may still run, so nothing starts over it.
 * `stopError` says so until a stop goes through, and Settings offers the stop
 * again. Turning the switch back off sends that stop once more.
 */
function applyHttp(on: boolean, launch = false): Promise<void> {
  const req = request("http")
  const current = () => req === latest.http
  return queue(async () => {
    setServers(on ? { busy: true, error: null } : { busy: true })
    const stopError = await stopServer("http")
    setServers({ ...PHONE_OFF, stopError })
    if (stopError === null) stopsConfirmed()
    else if (launch) launchStopFailed(stopError)
    if (on && stopError !== null) {
      if (current()) useSettingsStore.getState().setRemoteControl(false)
    } else if (on) {
      try {
        const { port, generation } = await invoke<RemoteStart>("start_http", { port: HTTP_PORT })
        setServers({ running: true, httpPort: port })
        if (current()) {
          live.http = generation
          setServers({ finding: true })
          lookUpPhoneAddress(req)
        }
      } catch (e) {
        setServers({ ...PHONE_OFF, stopError: await stopServer("http") })
        // A newer change is already queued and decides the switch.
        if (current()) {
          setServers({ error: String(e) })
          useSettingsStore.getState().setRemoteControl(false)
        }
      }
    }
    setServers({ busy: false })
  })
}

/** Start or stop the control pad server to match its switch, as `applyHttp` does. */
function applyOsc(on: boolean, launch = false): Promise<void> {
  const req = request("osc")
  const current = () => req === latest.osc
  return queue(async () => {
    setServers(on ? { oscBusy: true, oscError: null } : { oscBusy: true })
    const oscStopError = await stopServer("osc")
    setServers({ oscPort: null, oscFinding: false, oscStopError })
    if (oscStopError === null) stopsConfirmed()
    else if (launch) launchStopFailed(oscStopError)
    if (on && oscStopError !== null) {
      if (current()) useSettingsStore.getState().setOscControl(false)
    } else if (on) {
      try {
        const { port, generation } = await invoke<RemoteStart>("start_osc", { port: OSC_PORT })
        setServers({ oscPort: port })
        if (current()) {
          live.osc = generation
          setServers({ oscFinding: true })
          lookUpPadAddress(req)
        }
      } catch (e) {
        setServers({ oscPort: null })
        // A newer change is already queued and decides the switch.
        if (current()) {
          setServers({ oscError: String(e) })
          useSettingsStore.getState().setOscControl(false)
        }
      }
    }
    setServers({ oscBusy: false })
  })
}

/*
 * The address lookups after a start stay out of the start and stop queue, so
 * a switch turned off meanwhile stops its server without waiting for them. A
 * newer change to the switch makes the reply out of date, so it is dropped.
 *
 * Lookups are numbered as they are sent and can reply out of order. Settings
 * keeps the address, and the phone link, from the newest lookup that set
 * them, so an older reply that lands later is dropped.
 */

/** The number the last lookup was sent with. */
let asked = 0

/** The newest lookups whose address and phone link Settings shows. */
const shown = { ip: 0, phone: 0 }

/** The parts of lookup `n`'s reply that are newer than what Settings shows. */
function newer(n: number, address: RemoteAddress, phone: boolean): Partial<RemoteServers> {
  const patch: Partial<RemoteServers> = {}
  if (n > shown.ip) {
    shown.ip = n
    patch.ip = address.ip
  }
  if (phone && n > shown.phone) {
    shown.phone = n
    patch.phoneUrl = address.phoneUrl
    patch.qrSvg = address.qrSvg
  }
  return patch
}

/**
 * The phone link and QR code for the phone server run `req` started. When
 * they can't be read, phones can't connect, so the switch goes back off,
 * unless a newer lookup has already found them.
 */
function lookUpPhoneAddress(req: number): void {
  const n = ++asked
  invoke<RemoteAddress>("get_remote_address").then(
    (address) => {
      if (latest.http === req) setServers({ ...newer(n, address, true), finding: false })
    },
    (e: unknown) => {
      if (latest.http !== req) return
      if (shown.phone > n) {
        setServers({ finding: false })
        return
      }
      setServers({ error: String(e), finding: false })
      useSettingsStore.getState().setRemoteControl(false)
    },
  )
}

/**
 * Pads need the address too. Without one, Settings says to connect. The
 * reply also carries a phone link, but it may have been read before the
 * phone server started or after it stopped, so only the address is kept.
 */
function lookUpPadAddress(req: number): void {
  const n = ++asked
  invoke<RemoteAddress>("get_remote_address").then(
    (address) => {
      if (latest.osc === req) setServers({ ...newer(n, address, false), oscFinding: false })
    },
    () => {
      if (latest.osc === req) setServers({ oscFinding: false })
    },
  )
}

/**
 * Read the network address again, in case the computer moved networks. It
 * stays out of the start and stop queue, so a switch turned off meanwhile
 * stops its server without waiting for the lookup. The phone link is kept
 * only when the phone server run it was read from is still the one running.
 * Otherwise the address is kept unless the pad switch changed meanwhile.
 */
function refreshAddress(): void {
  const { running, oscPort } = useRemoteStore.getState().servers
  if (!running && oscPort === null) return
  const http = live.http
  const osc = latest.osc
  const n = ++asked
  invoke<RemoteAddress>("get_remote_address").then(
    (address) => {
      if (http !== null && live.http === http) setServers(newer(n, address, true))
      else if (latest.osc === osc) setServers(newer(n, address, false))
    },
    // On failure the old address stays.
    () => {},
  )
}

/**
 * Send a server's failed stop again. Its switch is already off, so this
 * queues the same stop the switch sends.
 */
export function stopRemoteAgain(transport: Transport): Promise<void> {
  return transport === "http" ? applyHttp(false) : applyOsc(false)
}

const viewingRemote = () => {
  const d = useSettingsDialogStore.getState()
  return d.isOpen && d.activeSection === "remote"
}

/**
 * Remote commands from the OSC and HTTP servers, and the status the HTTP
 * server reports at /api/v1/status. Status is pushed when it changes instead
 * of on a timer. Each server runs while its switch in Settings is on, and
 * both switches start off each time Hark opens.
 */
export function startRemote(): () => void {
  // Off at launch stops servers left over from before a window reload.
  const settings = useSettingsStore.getState()
  void applyHttp(settings.remoteControl, true)
  void applyOsc(settings.oscControl, true)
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
    on<RemoteEvent>(`remote:${name}`, ({ transport, generation, data }) => {
      // Sent by a server that has since been turned off or replaced.
      if (live[transport] !== generation) return
      useRemoteStore.getState().record(name)
      run(parse(data))
    }),
  )

  push()
  let viewing = viewingRemote()
  // The network can come back while Hark has no address. Read it again when
  // the computer goes online or the operator comes back to Hark, not on a timer.
  window.addEventListener("online", refreshAddress)
  window.addEventListener("focus", refreshAddress)
  return all([
    ...listeners,
    useBroadcastStore.subscribe(push),
    useScheduleStore.subscribe(push),
    useSettingsStore.subscribe((s, prev) => {
      if (s.remoteControl !== prev.remoteControl) void applyHttp(s.remoteControl)
      if (s.oscControl !== prev.oscControl) void applyOsc(s.oscControl)
      push()
    }),
    useSettingsDialogStore.subscribe(() => {
      const now = viewingRemote()
      if (now && !viewing) refreshAddress()
      viewing = now
    }),
    () => {
      window.removeEventListener("online", refreshAddress)
      window.removeEventListener("focus", refreshAddress)
    },
    // Queued behind any start still in flight, so that start cannot leave a server on.
    () => {
      void applyHttp(false)
      void applyOsc(false)
    },
  ])
}
