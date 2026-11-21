import { create } from "zustand"

export interface RemoteLogEntry {
  id: number
  time: string
  command: string
}

const LOG_LIMIT = 50

interface RemoteState {
  /** Newest first. */
  log: RemoteLogEntry[]
  record: (command: string) => void
  clear: () => void
}

let nextId = 0

export const useRemoteStore = create<RemoteState>((set) => ({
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
