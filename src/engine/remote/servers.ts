import { invoke } from "@tauri-apps/api/core"
import { openSettings } from "@/lib/settings-dialog"
import { NO_CLIENTS, NO_CODES, NO_HOLD, RELAY_OFF, useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { island } from "../island"
import { NOT_RUNNING } from "../not-running"
import { notify } from "../notify"
import { lookUpPadAddress, lookUpPhoneAddress } from "./address"
import { ensureCode, forgetCodes } from "./codes"
import { forgetRelay, syncRelay } from "./relay"
import { latest, live, request, setServers, type Transport } from "./runs"

/** The ports Hark asks for. When one is taken, the backend picks a free one. */
const HTTP_PORT = 8080
const OSC_PORT = 8000

const PHONE_OFF = {
  running: false,
  httpPort: null,
  phoneUrl: null,
  qrSvg: null,
  preacher: null,
  finding: false,
  relayUrl: null,
}

/** What a server start returns: its port, and the number its events carry. */
interface RemoteStart {
  port: number
  generation: number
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

/** What a phone server run leaves behind goes with it. */
function phoneGone(): void {
  forgetCodes()
  forgetRelay()
  useRemoteStore.setState({
    clients: NO_CLIENTS,
    codes: NO_CODES,
    codeHold: NO_HOLD,
    relay: RELAY_OFF,
  })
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
export function applyHttp(on: boolean, launch = false): Promise<void> {
  const req = request("http")
  const current = () => req === latest.http
  return queue(async () => {
    setServers(on ? { busy: true, error: null } : { busy: true })
    const stopError = await stopServer("http")
    setServers({ ...PHONE_OFF, stopError })
    phoneGone()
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
          forgetRelay()
          void syncRelay()
          ensureCode()
          setServers({ finding: true })
          lookUpPhoneAddress(req)
        }
      } catch (e) {
        setServers({ ...PHONE_OFF, stopError: await stopServer("http") })
        phoneGone()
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
export function applyOsc(on: boolean, launch = false): Promise<void> {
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

/**
 * Send a server's failed stop again. Its switch is already off, so this
 * queues the same stop the switch sends.
 */
export function stopRemoteAgain(transport: Transport): Promise<void> {
  return transport === "http" ? applyHttp(false) : applyOsc(false)
}
