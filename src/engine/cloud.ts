import { invoke } from "@tauri-apps/api/core"
import { useCloudStore, type CloudAccount } from "@/stores/cloud-store"
import { notify } from "./notify"

/** What a failed Hark Cloud call says went wrong. `offline` means no answer came back at all. */
export type CloudErrorKind =
  | "unauthorized"
  | "free_hour_used"
  | "allowance_used"
  | "busy"
  | "sermon_cap"
  | "too_long"
  | "upstream"
  | "bad_reply"
  | "refused"
  | "bad_request"
  | "internal"
  | "billing_unavailable"
  | "no_subscription"
  | "owner_only"
  | "no_church"
  | "not_found"
  | "last_owner"
  | "other"
  | "offline"
  | "cancelled"
  | "timed_out"

export interface CloudError {
  kind: CloudErrorKind
  message: string
  /** When the summary minutes come back, as the server wrote it (ISO 8601). */
  resets_at: string | null
}

const KINDS: readonly string[] = [
  "unauthorized",
  "free_hour_used",
  "allowance_used",
  "busy",
  "sermon_cap",
  "too_long",
  "upstream",
  "bad_reply",
  "refused",
  "bad_request",
  "internal",
  "billing_unavailable",
  "no_subscription",
  "owner_only",
  "no_church",
  "not_found",
  "last_owner",
  "other",
  "offline",
  "cancelled",
  "timed_out",
]

/** A rejected `invoke` as a CloudError. Anything that is not one counts as internal. */
export function asCloudError(e: unknown): CloudError {
  if (typeof e === "object" && e !== null) {
    const { kind, message, resets_at } = e as Record<string, unknown>
    if (typeof kind === "string" && typeof message === "string") {
      // A kind a newer server adds reads as a plain failure with its message.
      return {
        kind: KINDS.includes(kind) ? (kind as CloudErrorKind) : "other",
        message,
        resets_at: typeof resets_at === "string" ? resets_at : null,
      }
    }
    if (e instanceof Error) return { kind: "internal", message: e.message, resets_at: null }
  }
  return {
    kind: "internal",
    message: typeof e === "string" ? e : "Something went wrong.",
    resets_at: null,
  }
}

interface Status {
  signed_in: boolean
  email: string | null
}

/** Numbers each sign-in, so the end of one the operator cancelled or replaced is ignored. */
let attempt = 0
/** Numbers each account read and change, so only the newest one lands. */
let turn = 0

const put = useCloudStore.getState().set

/** Hark Cloud no longer accepts this sign-in. */
export function markSignedOut() {
  turn++
  put({
    phase: "signedOut",
    email: null,
    account: null,
    offline: false,
    readError: null,
    refreshing: false,
    busy: null,
    actionError: null,
  })
}

/** The id of the church this computer is acting for, or null. */
export function currentChurchId(): string | null {
  return useCloudStore.getState().account?.church?.id ?? null
}

/**
 * Move the allowance with a summary's reply, so the card changes during a
 * service without a refresh. `church` is the church the call started for. If
 * the operator switched since, the reply is about the old one and is left out.
 */
export function noteMinutesLeft(minutes: number | null | undefined, church: string | null) {
  const { account } = useCloudStore.getState()
  if (typeof minutes !== "number" || !account) return
  if ((account.church?.id ?? null) !== church) return
  const used = Math.max(0, account.summaries.total_minutes - minutes)
  put({ account: { ...account, summaries: { ...account.summaries, used_minutes: used } } })
}

/**
 * Ask Rust who is signed in, then the server for the account. The first needs
 * no network. A failure of the second keeps the last good account and marks
 * the card offline, so a paid church never turns into Free. Only a rejected
 * sign-in is dropped.
 */
export async function refreshAccount(): Promise<void> {
  // A change that is out answers with a newer account than this read would.
  if (useCloudStore.getState().busy !== null) return
  const mine = attempt
  // Take the turn before the first await, so a change made while this runs wins.
  const read = ++turn
  const status = await invoke<Status>("cloud_status")
  if (mine !== attempt || read !== turn || useCloudStore.getState().phase === "signingIn") return
  if (!status.signed_in) {
    markSignedOut()
    return
  }
  put({ phase: "signedIn", email: status.email, refreshing: true })
  try {
    const account = await invoke<CloudAccount>("cloud_account")
    if (mine !== attempt || read !== turn) return
    put({
      phase: "signedIn",
      email: account.email,
      account,
      offline: false,
      readError: null,
      refreshing: false,
    })
  } catch (e) {
    if (mine !== attempt || read !== turn) return
    const err = asCloudError(e)
    if (err.kind === "unauthorized") markSignedOut()
    else
      put({
        offline: true,
        readError: err.kind === "offline" ? null : err.message,
        refreshing: false,
      })
  }
}

/**
 * How a change ended: it worked, the server said no (the card says why), or
 * it was left behind by a sign-out or another press.
 */
type Outcome = "done" | "failed" | "dropped"

/**
 * Run a call that changes the account and returns the new one (or nothing).
 * It is one at a time, and says what went wrong in the card.
 */
async function change(key: string, call: () => Promise<CloudAccount | null>): Promise<Outcome> {
  if (useCloudStore.getState().busy !== null) return "dropped"
  const mine = attempt
  put({ busy: key, actionError: null, refreshing: false })
  const read = ++turn
  try {
    const account = await call()
    // Signing out while this was out already reset the card.
    if (mine !== attempt || read !== turn) return "dropped"
    put(
      account
        ? { email: account.email, account, offline: false, readError: null, busy: null }
        : { busy: null },
    )
  } catch (e) {
    if (mine !== attempt || read !== turn) return "dropped"
    const err = asCloudError(e)
    if (err.kind === "unauthorized") {
      markSignedOut()
      return "dropped"
    }
    put({ busy: null, actionError: { key, message: err.message } })
    return "failed"
  }
  return "done"
}

/**
 * Use another church the account belongs to on this computer. If that fails,
 * the account may have left that church, so the list is read again.
 */
export async function switchChurch(churchId: string): Promise<void> {
  const outcome = await change("switch", () =>
    invoke<CloudAccount>("cloud_switch_church", { churchId }),
  )
  if (outcome === "failed") await refreshAccount()
}

/**
 * Settings opened on Hark Cloud. A failed press from before is old news, and
 * the plan can change on the web, so it is read again. Not on a timer.
 */
export async function openCloudSettings(): Promise<void> {
  put({ actionError: null })
  await refreshAccount()
}

/**
 * Join the church that invited this email. If that fails, the invite may have
 * run out or been taken back, so the list is read again.
 */
export async function acceptInvite(id: string): Promise<void> {
  const outcome = await change(`accept:${id}`, () =>
    invoke<CloudAccount>("cloud_accept_invite", { id }),
  )
  if (outcome === "failed") await refreshAccount()
}

/**
 * Turn an invite down. It leaves the list at once, so it can't be accepted
 * while the account is read again.
 */
export async function declineInvite(id: string): Promise<void> {
  const outcome = await change(`decline:${id}`, async () => {
    await invoke("cloud_decline_invite", { id })
    const { account } = useCloudStore.getState()
    return account && { ...account, invites: account.invites.filter((i) => i.id !== id) }
  })
  if (outcome !== "dropped") await refreshAccount()
}

/** Open the browser to sign in. Resolves when it ends, however it ends. */
export async function signIn(): Promise<void> {
  const mine = ++attempt
  put({ phase: "signingIn", signInError: null })
  try {
    await invoke("cloud_sign_in")
  } catch (e) {
    if (mine !== attempt) return
    const err = asCloudError(e)
    put({ phase: "signedOut", signInError: err.kind === "cancelled" ? null : err.message })
    if (err.kind !== "cancelled") {
      notify.warn("Couldn't sign in to Hark Cloud", { detail: err.message, id: "cloud-sign-in" })
    }
    return
  }
  if (mine !== attempt) return
  notify.clear("cloud-sign-in")
  put({ phase: "signedIn", signInError: null })
  try {
    await refreshAccount()
  } catch {
    // The sign-in worked. The account shows up with the next refresh.
  }
}

export function cancelSignIn() {
  attempt++
  put({ phase: "signedOut", signInError: null })
  void invoke("cloud_cancel_sign_in").catch((e: unknown) =>
    console.error("[cloud] cancel sign-in failed", e),
  )
}

/** Sign out here. The tokens go even if Hark Cloud cannot be reached. */
export async function signOut(): Promise<void> {
  attempt++
  try {
    await invoke("cloud_sign_out")
  } catch (e) {
    // Rust lets go of the sign-in before it removes the saved copy, so Hark is
    // signed out for now, but may find the copy when it next opens.
    notify.error("Hark Cloud sign-in is still saved", {
      detail: `${asCloudError(e).message} Hark is signed out for now, but may sign in again next time it opens. If it does, sign out again.`,
    })
    // A press or read that was out was left behind. Rust says where things stand.
    put({ busy: null, refreshing: false })
    await refreshAccount()
    return
  }
  markSignedOut()
}

/** Engine part: learn who is signed in at launch. */
export function startCloud(): () => void {
  refreshAccount().catch((e: unknown) => {
    console.error("[cloud] status failed", e)
  })
  return () => {}
}

/** What a rewrite sends. The field names are the ones Hark Cloud reads. */
export interface SummaryRequest {
  sermon_id: string
  transcript: string
  spoken_seconds: number
  heard: string[]
  title?: string
  /** The points as they stand, the operator's wording included. */
  points: string[]
  /** The points the operator wrote or edited, to keep word for word. */
  kept: string[]
  /** The points the operator dropped, to leave out. */
  removed: string[]
}

export interface SummaryReply {
  title: string
  points: string[]
  /** Minutes left in the current window. Older servers sent null. */
  minutes_left: number | null
}

/** Ask Hark Cloud for the summary. Rejects with whatever `asCloudError` reads. */
export function summarizeOnCloud(request: SummaryRequest): Promise<SummaryReply> {
  return invoke<SummaryReply>("cloud_summarize", { request })
}

/** Open the Hark Cloud page on the web in the browser. */
export async function openCloudPortal(): Promise<void> {
  try {
    await invoke("cloud_open_portal")
  } catch {
    notify.warn("Couldn't open Hark Cloud", {
      detail: "Your browser didn't open. Try again, or go to Hark Cloud on the web yourself.",
      id: "cloud-portal",
    })
  }
}
