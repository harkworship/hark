import { create } from "zustand"

/** What a person can do in a church. `other` is a role a newer Hark Cloud added. */
export type CloudRole = "owner" | "operator" | "other"

export interface CloudChurch {
  id: string
  /** Null until the owner names the church. */
  name: string | null
  role: CloudRole
}

export interface CloudInvite {
  id: string
  church_id: string
  church_name: string
  role: CloudRole
  /** Who sent it, or null if they have gone. */
  invited_by: string | null
  expires_at: string
}

export interface CloudPlan {
  /** `other` is a kind a newer Hark Cloud added. */
  kind: "free" | "active" | "past_due" | "other"
  period_end: string | null
  /** When paid access stops if the payment isn't put right. Only on past_due. */
  grace_until?: string | null
  /** Whether the plan renews by itself at period_end. */
  renews: boolean
}

export interface CloudAllowance {
  used_minutes: number
  total_minutes: number
  resets_at: string
}

/** What `GET /v1/account` says, as Rust passes it on. */
export interface CloudAccount {
  email: string
  church: CloudChurch | null
  churches: CloudChurch[]
  invites: CloudInvite[]
  plan: CloudPlan
  summaries: CloudAllowance
  /** When the server worked this out (ISO 8601). */
  checked_at: string
}

/**
 * - `unknown`: the app has not asked yet, so Settings shows nothing either way.
 * - `signedOut`, `signedIn`: what Hark Cloud knows about this computer.
 * - `signingIn`: the browser is open and Hark is waiting for it to come back.
 */
export type CloudPhase = "unknown" | "signedOut" | "signingIn" | "signedIn"

interface CloudState {
  phase: CloudPhase
  email: string | null
  /** The last good account. A failed refresh leaves it as it was. */
  account: CloudAccount | null
  /** The last refresh failed. The account above is from before. */
  offline: boolean
  /**
   * What went wrong when Hark Cloud answered the refresh, but not with the
   * account. Null when it gave no answer at all.
   */
  readError: string | null
  /** An account read is out. */
  refreshing: boolean
  /** The button that is working: "switch", "accept:<id>" or "decline:<id>". */
  busy: string | null
  /** The last button press that failed, as `busy` named it, and why in the server's words. */
  actionError: { key: string; message: string } | null
  /** Why the last sign-in did not finish, for Settings to show. Null otherwise. */
  signInError: string | null

  set: (patch: Partial<Omit<CloudState, "set">>) => void
}

export const useCloudStore = create<CloudState>((set) => ({
  phase: "unknown",
  email: null,
  account: null,
  offline: false,
  readError: null,
  refreshing: false,
  busy: null,
  actionError: null,
  signInError: null,
  set: (patch) => set(patch),
}))

export const isSignedIn = () => useCloudStore.getState().phase === "signedIn"

/** Summary minutes left in the current window, or null until Hark Cloud has said. */
export function minutesLeftOf(account: CloudAccount | null): number | null {
  if (!account) return null
  return Math.max(0, account.summaries.total_minutes - account.summaries.used_minutes)
}
