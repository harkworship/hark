import { invoke } from "@tauri-apps/api/core"
import { useRemoteStore, type PhoneLink, type RemoteServers } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { latest, live, setServers } from "./runs"

interface RemoteAddress {
  ip: string | null
  /** The Operator phone page, with that role's key for this run of the server in it. */
  phoneUrl: string | null
  qrSvg: string | null
  /** The Operator phone link through the relay, while it is connected. */
  relayUrl?: string | null
  /** The same three for a Preacher phone. */
  preacher?: PhoneLink | null
  /** The relay's name, such as remote-hark.jtechinnovations.tech. */
  relayHost?: string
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
    if (address.relayHost) patch.relayHost = address.relayHost
  }
  if (phone && n > shown.phone) {
    shown.phone = n
    patch.phoneUrl = address.phoneUrl
    patch.qrSvg = address.qrSvg
    patch.relayUrl = address.relayUrl ?? null
    patch.preacher = address.preacher ?? null
  }
  return patch
}

/**
 * The phone link and QR code for the phone server run `req` started. When
 * they can't be read, phones can't connect, so the switch goes back off,
 * unless a newer lookup has already found them.
 */
export function lookUpPhoneAddress(req: number): void {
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
export function lookUpPadAddress(req: number): void {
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
export function refreshAddress(): void {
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
