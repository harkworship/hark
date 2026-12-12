import { create } from "zustand"

export type RemoteSource = "preacher" | "operator" | "api" | "pad"

export interface RemoteLogEntry {
  id: number
  time: string
  command: string
  source: RemoteSource
  outcome: "done" | "refused"
  /** Why it was refused, in plain words. */
  reason?: string
}

/** Phones with an open event stream, by the role their code gave them. */
export interface RemoteClients {
  preacher: number
  operator: number
}

/** The 6-digit code phones can type, and when it stops working (unix ms). */
export interface RemoteCode {
  code: string
  expiresAt: number
}

/** What a phone may do. Each role has its own code and its own key. */
export type RemoteRole = "preacher" | "operator"

export const REMOTE_ROLES: readonly RemoteRole[] = ["preacher", "operator"]

export interface ByRole<T> {
  preacher: T
  operator: T
}

export type CodeHold = "guessing" | "failed" | null

export type RelayState = "off" | "connecting" | "connected" | "failed"

export interface RelayStatus {
  state: RelayState
  error?: string
}

const LOG_LIMIT = 50

/** A phone link for one role: on this network, through the relay, and as a QR code. */
export interface PhoneLink {
  phoneUrl: string | null
  relayUrl: string | null
  qrSvg: string | null
}

/** The phone (HTTP) and control pad (OSC) servers, as Settings shows them. */
export interface RemoteServers {
  /** The phone server is being started or stopped. */
  busy: boolean
  running: boolean
  error: string | null
  /**
   * Why the phone server's last stop failed. It may still run, with phones
   * that have its key still able to read Hark's status, until a stop goes through.
   */
  stopError: string | null
  httpPort: number | null
  /** This computer's address on the network. */
  ip: string | null
  phoneUrl: string | null
  qrSvg: string | null
  /** The same link and QR for a Preacher phone. The flat ones above are for Operator. */
  preacher: PhoneLink | null
  /** The phone server runs and its link is still being read. */
  finding: boolean
  /** The control pad server is being started or stopped. */
  oscBusy: boolean
  /** Set while the control pad server runs. */
  oscPort: number | null
  oscError: string | null
  /** Why the control pad server's last stop failed. It may still run. */
  oscStopError: string | null
  /** The control pad server runs and the address is still being read. */
  oscFinding: boolean
  /** The relay link, when the phone server has turned it on and it is up. */
  relayUrl: string | null
  /** The relay's name, such as remote-hark.jtechinnovations.tech, once Hark has said which one it uses. */
  relayHost: string | null
}

export const SERVERS_OFF: RemoteServers = {
  busy: false,
  running: false,
  error: null,
  stopError: null,
  httpPort: null,
  ip: null,
  phoneUrl: null,
  qrSvg: null,
  preacher: null,
  finding: false,
  oscBusy: false,
  oscPort: null,
  oscError: null,
  oscStopError: null,
  oscFinding: false,
  relayUrl: null,
  relayHost: null,
}

interface RemoteState {
  servers: RemoteServers
  /** Newest first. */
  log: RemoteLogEntry[]
  clients: RemoteClients
  /** The role whose code and QR Settings shows. It is Preacher each time the section opens. */
  role: RemoteRole
  codes: ByRole<RemoteCode | null>
  /**
   * Why Hark stopped making a role's code on its own: "guessing" after it was
   * retired for too many wrong tries, "failed" when making one failed. New
   * code clears it.
   */
  codeHold: ByRole<CodeHold>
  relay: RelayStatus
  record: (entry: Omit<RemoteLogEntry, "id" | "time">) => void
  clear: () => void
}

export const NO_CLIENTS: RemoteClients = { preacher: 0, operator: 0 }
export const RELAY_OFF: RelayStatus = { state: "off" }
export const NO_CODES: ByRole<RemoteCode | null> = { preacher: null, operator: null }
export const NO_HOLD: ByRole<CodeHold> = { preacher: null, operator: null }

let nextId = 0

export const useRemoteStore = create<RemoteState>((set) => ({
  servers: SERVERS_OFF,
  log: [],
  clients: NO_CLIENTS,
  role: "preacher",
  codes: NO_CODES,
  codeHold: NO_HOLD,
  relay: RELAY_OFF,
  record: (entry) =>
    set((s) => ({
      log: [{ id: nextId++, time: new Date().toLocaleTimeString(), ...entry }, ...s.log].slice(
        0,
        LOG_LIMIT,
      ),
    })),
  clear: () => set({ log: [] }),
}))
