/**
 * The one chip beside Sermon in the island while a summary problem lasts. When
 * several are true the first of Signed out, Free hour used or Summaries
 * stopped, Offline and Cloud busy wins.
 */
export type ChipKind = "signedOut" | "freeUsed" | "stopped" | "offline" | "busy"

export interface Chip {
  kind: ChipKind
  /** What the chip says with room to spare. */
  label: string
  /** What it says at narrow widths, and never smaller. */
  short: string
}

/** Busy replies have to run this long before the chip says so. */
export const BUSY_SHOWS_AFTER_MS = 3 * 60_000

const CHIPS: Record<ChipKind, Chip> = {
  signedOut: { kind: "signedOut", label: "Signed out", short: "Signed out" },
  freeUsed: { kind: "freeUsed", label: "Free hour used", short: "Summary paused" },
  stopped: { kind: "stopped", label: "Summaries stopped", short: "Summary paused" },
  offline: { kind: "offline", label: "Offline", short: "Offline" },
  busy: { kind: "busy", label: "Cloud busy", short: "Busy" },
}

export interface ChipInput {
  /** Sermon is on. */
  sermonOn: boolean
  /** Settings > Hark Cloud has summaries on. With it off nothing is sent, so nothing can be wrong. */
  summariesOn: boolean
  signedOut: boolean
  /** The last rewrite was turned down for the free hour or the church's minutes, or got no answer. */
  cloudProblem: "free_hour_used" | "allowance_used" | "offline" | null
  /** The last account read found Hark Cloud out of reach. */
  accountOffline: boolean
  /** When the current run of busy replies began, in epoch ms. */
  busySince: number | null
  now: number
  /** A mic problem is showing in the island. Without words there is no summary to worry about. */
  micProblem: boolean
}

/** The chip to show, or null when there is no summary problem or the mic problem has the island. */
export function summaryChip(i: ChipInput): Chip | null {
  if (!i.sermonOn || !i.summariesOn || i.micProblem) return null
  if (i.signedOut) return CHIPS.signedOut
  if (i.cloudProblem === "free_hour_used") return CHIPS.freeUsed
  if (i.cloudProblem === "allowance_used") return CHIPS.stopped
  if (i.cloudProblem === "offline" || i.accountOffline) return CHIPS.offline
  if (i.busySince !== null && i.now - i.busySince >= BUSY_SHOWS_AFTER_MS) return CHIPS.busy
  return null
}
