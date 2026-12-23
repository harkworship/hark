import { useRemoteStore, type RemoteServers } from "@/stores/remote-store"

export const setServers = (patch: Partial<RemoteServers>) =>
  useRemoteStore.setState((s) => ({ servers: { ...s.servers, ...patch } }))

export type Transport = "http" | "osc"

/**
 * The server run whose commands Hark acts on, per transport. Null from the
 * moment a switch goes off: Tauri can still deliver events the stopped
 * server sent, and those must not reach the broadcast.
 */
export const live: Record<Transport, number | null> = { http: null, osc: null }

/**
 * The latest switch change per transport. A start or stop that finishes
 * after a newer change does not touch that switch, its error or `live`.
 */
export const latest: Record<Transport, number> = { http: 0, osc: 0 }

/** A switch changed. Its old server's commands stop counting right away. */
export function request(transport: Transport): number {
  live[transport] = null
  return ++latest[transport]
}
