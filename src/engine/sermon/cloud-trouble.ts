/** What the operator hears when Hark Cloud can't be used, or the minutes run low. */
import type { NoticeAction } from "../island"
import { useCloudStore } from "@/stores/cloud-store"
import { openCloudPortal, signIn, type CloudError } from "../cloud"
import { notify } from "../notify"
import { useSettingsStore } from "@/stores/settings-store"
import { useSermonSummaryStore, type CloudProblem } from "@/stores/sermon-summary-store"
import { sermonState } from "./state"
import { LOW_ID, OFFER_MS, SIGN_IN_ID } from "./cards"

/** Minutes of summaries left at or under which the operator hears of it, once a sermon. */
const LOW_MINUTES = 5

/** The day the free minutes come back, as "1 December", or null if the server did not say. */
export function resetDay(resetsAt: string | null): string | null {
  if (!resetsAt) return null
  const at = new Date(resetsAt)
  if (Number.isNaN(at.getTime())) return null
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "long" })
}

/** What each kind that has a plain retry says went wrong. */
const WHAT_WENT_WRONG: Partial<Record<CloudError["kind"], string>> = {
  offline: "Hark can't reach Hark Cloud. Check the internet connection.",
  too_long: "The sermon is too long for one summary.",
  upstream: "Hark Cloud couldn't write the summary just now.",
  bad_reply: "Hark Cloud sent back a summary Hark couldn't read.",
  refused: "Hark Cloud wouldn't write this summary.",
  busy: "Hark Cloud is busy with another summary.",
}

/** Kinds the server words for the operator itself, and so are shown as it wrote them. */
const SERVER_WORDS: readonly CloudError["kind"][] = [
  "other",
  "no_church",
  "not_found",
  "owner_only",
  "last_owner",
  "no_subscription",
  "billing_unavailable",
]

export function whatWentWrong(err: CloudError): string {
  if (SERVER_WORDS.includes(err.kind) && err.message) return err.message
  return WHAT_WENT_WRONG[err.kind] ?? "Hark Cloud had a problem with the summary."
}

/**
 * What a card about running out of minutes can offer, by who is looking. A
 * Free account can get more on the web. A church's owner can manage it there,
 * and an operator is told whose job it is.
 */
export function portalHelp(church: boolean): { action?: NoticeAction; extra: string } {
  const role = useCloudStore.getState().account?.church?.role
  const go = () => void openCloudPortal()
  if (!church) return { action: { label: "Get more on the web", run: go }, extra: "" }
  if (role === "owner") return { action: { label: "Manage church on the web", run: go }, extra: "" }
  return { extra: role === "operator" ? " The church's owner can fix it." : "" }
}

/** Minutes are low: say so once a sermon, so the operator can get more before they run out. */
export function warnLow(
  left: number | null | undefined,
  church: string | null,
  generation: number,
) {
  if (typeof left !== "number" || left <= 0 || left > LOW_MINUTES) return
  if (sermonState.warnedLow === generation) return
  sermonState.warnedLow = generation
  const account = useCloudStore.getState().account
  const paid = church !== null && account?.plan.kind !== "free"
  const help = portalHelp(paid)
  const minutes = Math.ceil(left)
  notify.info(
    `${minutes} ${minutes === 1 ? "minute" : "minutes"} of summaries left ${paid ? "for your church" : "this month"}`,
    {
      id: LOW_ID,
      detail: `After that the timer keeps running and the summary stops where it is.${help.extra}`,
      action: help.action,
      ms: OFFER_MS,
    },
  )
}

/** Ask to sign in to Hark Cloud, unless that is already going on. */
export function askToSignIn() {
  if (useCloudStore.getState().phase === "signingIn") return
  notify.info("Sign in for a sermon summary", {
    id: SIGN_IN_ID,
    detail:
      "Summaries need a free Hark Cloud account. The timer runs either way. Timer only won't ask again.",
    alt: { label: "Timer only", run: () => useSettingsStore.getState().setSummariesEnabled(false) },
    action: { label: "Sign in", primary: true, run: () => void signIn() },
    // The desk is dim while this is up. The Signed out mark stays and still offers Sign in.
    ms: OFFER_MS,
  })
}

/**
 * Keep what a failed rewrite says about Hark Cloud for the island's chip: the
 * minutes used up or no answer at all stand until a rewrite works, and busy
 * replies are timed from the first of a run. Any other answer ends a run.
 */
export function noteCloudAnswer(err: CloudError) {
  const store = useSermonSummaryStore.getState()
  const stands =
    err.kind === "free_hour_used" || err.kind === "allowance_used" || err.kind === "offline"
  store.setCloudProblem(
    stands
      ? { kind: err.kind as CloudProblem["kind"], message: err.message, resets_at: err.resets_at }
      : null,
  )
  if (err.kind === "busy") store.noteBusy(Date.now())
  else useSermonSummaryStore.setState({ busySince: null })
}

/** Hark Cloud can't be reached, as far as the last answers say. */
export function outOfReach(): boolean {
  return (
    useSermonSummaryStore.getState().cloudProblem?.kind === "offline" ||
    useCloudStore.getState().offline
  )
}
