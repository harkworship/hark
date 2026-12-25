import { invoke } from "@tauri-apps/api/core"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import {
  useRemoteStore,
  type RelayStatus,
  type RemoteClients,
  type RemoteCode,
  type RemoteRole,
} from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { notify } from "./notify"
import { refreshAddress } from "./remote/address"
import {
  chooseRemoteRole,
  codeChanged,
  codeRetired,
  ensureCode,
  ROLE_NAME,
  stopCodeTimer,
  viewingRemote,
} from "./remote/codes"
import { listenForCommands } from "./remote/commands"
import { relayChanged, syncRelay } from "./remote/relay"
import { applyHttp, applyOsc } from "./remote/servers"
import { statusSender, watchStatus } from "./remote/status"
import { all, on } from "./tauri"

export { chooseRemoteRole, newRemoteCode } from "./remote/codes"
export { stopRemoteAgain } from "./remote/servers"
export type { Transport } from "./remote/runs"

/** Sign every phone out. They pair again with a new code. */
export async function disconnectAllPhones(): Promise<void> {
  try {
    await invoke("remote_disconnect_all")
  } catch (e) {
    notify.error("Hark couldn't disconnect the phones", { detail: String(e) })
    return
  }
  notify.info("Phones disconnected", { detail: "They can connect again with a new code." })
  // The key changed, so the QR and phone link did too.
  refreshAddress()
}

/**
 * Remote commands from the OSC and HTTP servers, the phone page's state and
 * the events the backend sends about phones. Status is pushed when something
 * it is built from changes, not on a timer. Each server runs while its switch
 * in Settings is on, and every switch starts off each time Hark opens.
 */
export function startRemote(): () => void {
  // Off at launch stops servers left over from before a window reload.
  const settings = useSettingsStore.getState()
  // The relay belongs to a phone server run, so it starts off with it.
  if (!settings.remoteControl && settings.remoteRelay) settings.setRemoteRelay(false)
  void applyHttp(settings.remoteControl, true)
  void applyOsc(settings.oscControl, true)
  const push = statusSender()
  push()
  let viewing = viewingRemote()
  // The network can come back while Hark has no address. Read it again when
  // the computer goes online or the operator comes back to Hark, not on a timer.
  window.addEventListener("online", refreshAddress)
  window.addEventListener("focus", refreshAddress)
  return all([
    ...listenForCommands(push),
    ...watchStatus(push),
    on<RemoteClients>("remote:clients", (clients) => {
      useRemoteStore.setState({
        clients: { preacher: clients?.preacher ?? 0, operator: clients?.operator ?? 0 },
      })
    }),
    on<{ role?: RemoteRole; code: RemoteCode | null }>("remote:code", ({ role, code }) => {
      if (role !== "preacher" && role !== "operator") return
      codeChanged(role, code)
    }),
    on<RelayStatus & { url?: string; run?: number }>("remote:relay", relayChanged),
    on<{ role?: RemoteRole }>("remote:code_retired", ({ role }) => {
      if (role !== "preacher" && role !== "operator") return
      codeRetired(role)
    }),
    on<{ role?: RemoteRole }>("remote:paired", ({ role }) => {
      if (role !== "preacher" && role !== "operator") return
      notify.info(`${role === "operator" ? "An" : "A"} ${ROLE_NAME[role]} phone connected.`, {
        id: "remote-paired",
        ms: 5000,
      })
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (s.remoteControl !== prev.remoteControl) {
        void applyHttp(s.remoteControl)
        if (!s.remoteControl && s.remoteRelay) s.setRemoteRelay(false)
      }
      if (s.oscControl !== prev.oscControl) void applyOsc(s.oscControl)
      if (s.remoteRelay !== prev.remoteRelay) void syncRelay()
    }),
    useSettingsDialogStore.subscribe(() => {
      const now = viewingRemote()
      if (now && !viewing) {
        // Each visit starts on Preacher, the role most phones need.
        chooseRemoteRole("preacher")
        refreshAddress()
      }
      viewing = now
      ensureCode()
    }),
    useRemoteStore.subscribe((s, prev) => {
      if (
        s.codes !== prev.codes ||
        s.role !== prev.role ||
        s.servers.running !== prev.servers.running
      ) {
        ensureCode()
      }
    }),
    () => {
      window.removeEventListener("online", refreshAddress)
      window.removeEventListener("focus", refreshAddress)
      stopCodeTimer()
    },
    // Queued behind any start still in flight, so that start cannot leave a server on.
    () => {
      void applyHttp(false)
      void applyOsc(false)
    },
  ])
}
