import { invoke } from "@tauri-apps/api/core"
import { useCloudStore } from "@/stores/cloud-store"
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
  | "offline"
  | "cancelled"
  | "timed_out"

export interface CloudError {
  kind: CloudErrorKind
  message: string
  /** When the free minutes come back, as the server wrote it (ISO 8601). */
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
  "offline",
  "cancelled",
  "timed_out",
]

/** A rejected `invoke` as a CloudError. Anything that is not one counts as internal. */
export function asCloudError(e: unknown): CloudError {
  if (typeof e === "object" && e !== null) {
    const { kind, message, resets_at } = e as Record<string, unknown>
    if (typeof kind === "string" && KINDS.includes(kind) && typeof message === "string") {
      return {
        kind: kind as CloudErrorKind,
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

interface Account {
  email: string
  free_minutes_left: number
}

/** Numbers each sign-in, so the end of one the operator cancelled or replaced is ignored. */
let attempt = 0

const put = useCloudStore.getState().set

/** Hark Cloud no longer accepts this sign-in. */
export function markSignedOut() {
  put({ phase: "signedOut", email: null, minutesLeft: null })
}

/** The free minutes left, as the last summary reported them. */
export function noteMinutesLeft(minutes: number | null | undefined) {
  if (typeof minutes === "number") put({ minutesLeft: minutes })
}

/**
 * Ask Rust who is signed in, then the server for the minutes left. The first
 * needs no network. A failure of the second leaves the minutes unknown and
 * the sign-in as it was, except that a rejected sign-in is dropped.
 */
export async function refreshAccount(): Promise<void> {
  const mine = attempt
  const status = await invoke<Status>("cloud_status")
  if (mine !== attempt || useCloudStore.getState().phase === "signingIn") return
  if (!status.signed_in) {
    markSignedOut()
    return
  }
  put({ phase: "signedIn", email: status.email })
  try {
    const account = await invoke<Account>("cloud_account")
    if (mine !== attempt) return
    put({ phase: "signedIn", email: account.email, minutesLeft: account.free_minutes_left })
  } catch (e) {
    if (mine === attempt && asCloudError(e).kind === "unauthorized") markSignedOut()
  }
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
    // The sign-in worked. The minutes show up with the next summary.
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
    notify.error("Couldn't sign out of Hark Cloud", { detail: asCloudError(e).message })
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
  minutes_left: number | null
}

/** Ask Hark Cloud for the summary. Rejects with whatever `asCloudError` reads. */
export function summarizeOnCloud(request: SummaryRequest): Promise<SummaryReply> {
  return invoke<SummaryReply>("cloud_summarize", { request })
}
