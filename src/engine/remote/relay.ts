import { invoke } from "@tauri-apps/api/core"
import { RELAY_OFF, useRemoteStore, type RelayStatus } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { refreshAddress } from "./address"
import { live } from "./runs"

/*
 * The relay link lets phones off this network reach Hark. It belongs to a
 * phone server run, so it starts only while that run is up and its switch is
 * on. `relayAsked` is what the backend was last told for the current run.
 */
let relayAsked = false
let relayChain: Promise<void> = Promise.resolve()
/** The newest relay run Hark has heard from. Notices from older runs are stale. */
let relayRun = 0

/** One start or stop at a time, so a quick off and on lands in order. */
export function syncRelay(): Promise<void> {
  relayChain = relayChain.then(syncRelayNow)
  return relayChain
}

/** The phone server run ended or a new one started, so the backend has been told nothing yet. */
export function forgetRelay(): void {
  relayAsked = false
}

async function syncRelayNow(): Promise<void> {
  const want =
    useSettingsStore.getState().remoteRelay &&
    useRemoteStore.getState().servers.running &&
    live.http !== null
  if (want === relayAsked) return
  relayAsked = want
  if (want) {
    useRemoteStore.setState({ relay: { state: "connecting" } })
    try {
      await invoke("start_relay")
    } catch (e) {
      // Turned off, or the run ended, while the start was out.
      if (!relayAsked) return
      relayAsked = false
      useRemoteStore.setState({ relay: { state: "failed", error: String(e) } })
      useSettingsStore.getState().setRemoteRelay(false)
    }
  } else {
    await invoke("stop_relay").catch(() => {})
    useRemoteStore.setState({ relay: RELAY_OFF })
  }
}

/** The backend's word on the relay link. */
export function relayChanged({ state, error, run }: RelayStatus & { run?: number }): void {
  // A late notice from a run that a newer one replaced says nothing true.
  if (typeof run === "number") {
    if (run < relayRun) return
    relayRun = run
  }
  const before = useRemoteStore.getState().relay.state
  useRemoteStore.setState({ relay: { state, ...(error ? { error } : {}) } })
  // The QR and phone link switch between the relay and this network.
  if (state === "connected" || before === "connected") refreshAddress()
}
