import { create } from "zustand"

export interface RemoteLogEntry {
  id: number
  time: string
  command: string
}

const LOG_LIMIT = 50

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
  finding: false,
  oscBusy: false,
  oscPort: null,
  oscError: null,
  oscStopError: null,
  oscFinding: false,
}

interface RemoteState {
  servers: RemoteServers
  /** Newest first. */
  log: RemoteLogEntry[]
  record: (command: string) => void
  clear: () => void
}

let nextId = 0

export const useRemoteStore = create<RemoteState>((set) => ({
  servers: SERVERS_OFF,
  log: [],
  record: (command) =>
    set((s) => ({
      log: [{ id: nextId++, time: new Date().toLocaleTimeString(), command }, ...s.log].slice(
        0,
        LOG_LIMIT,
      ),
    })),
  clear: () => set({ log: [] }),
}))
