/** The relay's name and counts, as the phone remote's cards say them. */
import { useRemoteStore } from "@/stores/remote-store"

const RELAY_HOST = "remote-hark.jtechinnovations.tech"

/** The relay's name as Hark reported it, so a test relay shows its own. */
export const useRelayHost = () => useRemoteStore((s) => s.servers.relayHost) ?? RELAY_HOST

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
