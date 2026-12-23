/** What the Hark Cloud card says about the account: the plan, any trouble, and the time left. */
import type { ReactNode } from "react"
import { ArrowUpRightIcon, LoaderCircleIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { openCloudPortal, refreshAccount } from "@/engine/cloud"
import { clockTime, hoursAndMinutes, longDate, shortDate } from "@/lib/cloud-plan"
import { minutesLeftOf, useCloudStore, type CloudAccount } from "@/stores/cloud-store"

export function Status({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 text-compact text-text-2">
      {children}
    </div>
  )
}

export function PlanBadge({
  account,
  offline,
}: {
  account: CloudAccount | null
  offline: boolean
}) {
  if (offline) return <Badge variant="destructive">Offline</Badge>
  if (!account) return null
  const { plan } = account
  if (!account.church || plan.kind === "free") return <Badge variant="inset">Free</Badge>
  if (plan.kind === "past_due") return <Badge variant="destructive">Payment due</Badge>
  if (!plan.renews) {
    const end = shortDate(plan.period_end)
    return <Badge variant="inset">{end ? `Ends ${end}` : "Ends soon"}</Badge>
  }
  return <Badge variant="inset">Plan</Badge>
}

/** The plan under the name: offline or payment problems first, then the time left. */
export function Plan({
  account,
  email,
  offline,
}: {
  account: CloudAccount | null
  email: string | null
  offline: boolean
}) {
  return (
    <>
      {offline && <Offline account={account} />}
      {account ? (
        <>
          {account.plan.kind === "past_due" && <PastDue account={account} />}
          <SummaryTile account={account} />
        </>
      ) : (
        !offline && <Status>Checking your account{email ? ` for ${email}` : ""}.</Status>
      )}
    </>
  )
}

/** Whose time this is. With invites waiting, the invites say it. */
function shareLine(account: CloudAccount): string | undefined {
  if (account.church) return `Shared by everyone in ${account.church.name ?? "your church"}.`
  if (account.invites.length > 0) return undefined
  return `A church's owner can invite ${account.email} to share their plan.`
}

/** The last read failed: no answer at all, or an answer that wasn't the account. */
function Offline({ account }: { account: CloudAccount | null }) {
  const refreshing = useCloudStore((s) => s.refreshing)
  const readError = useCloudStore((s) => s.readError)
  const at = clockTime(account?.checked_at)
  return (
    <div className="flex items-start justify-between gap-4">
      <div role="status" className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-base font-semibold text-warning">
          <TriangleAlertIcon className="size-4 shrink-0" aria-hidden />
          {readError === null
            ? "Hark can't reach Hark Cloud."
            : "Hark couldn't load your Hark Cloud account."}
        </span>
        <span className="text-compact text-text-2">
          {readError ?? "Summaries pause and the points you have stay."}
          {at ? ` Last checked at ${at}.` : ""}
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={refreshing}
        onClick={() => void refreshAccount()}
      >
        {refreshing ? (
          <LoaderCircleIcon className="animate-spin" aria-hidden />
        ) : (
          <RefreshCwIcon aria-hidden />
        )}
        Try now
      </Button>
    </div>
  )
}

function PastDue({ account }: { account: CloudAccount }) {
  const until = longDate(account.plan.grace_until)
  const operator = account.church?.role === "operator"
  return (
    <div role="status" className="flex items-start gap-2 rounded-2xl bg-inset px-4 py-3">
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold text-warning">Payment due</span>
        <span className="text-compact text-text-2">
          Payment didn&apos;t go through.
          {until ? ` The paid plan stays until ${until}.` : " The paid plan stays for a few days."}
          {operator ? " The church's owner can fix it." : ""}
        </span>
      </div>
    </div>
  )
}

function SummaryTile({ account }: { account: CloudAccount }) {
  const { total_minutes: total, resets_at } = account.summaries
  const left = minutesLeftOf(account) ?? 0
  const reset = longDate(resets_at)
  const share = shareLine(account)
  return (
    <div className="flex flex-col gap-1.5 rounded-2xl bg-inset px-4 py-3 short:py-2.5">
      <span className="text-compact font-medium text-text-2">Summaries this month</span>
      <span className="text-text">
        <span className="font-display text-2xl leading-none font-semibold">
          {hoursAndMinutes(left)}
        </span>{" "}
        <span className="text-compact text-text-2">left of {hoursAndMinutes(total)}</span>
      </span>
      <div
        role="meter"
        aria-label="Summary time left"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={left}
        className="h-1.5 overflow-hidden rounded-full bg-meter-off"
      >
        <div
          className="h-full rounded-full bg-text"
          style={{ width: `${total > 0 ? Math.min(100, (left / total) * 100) : 0}%` }}
        />
      </div>
      {(reset || share) && (
        <span className="text-compact text-text-2">
          {[reset && `Resets on ${reset}.`, share].filter(Boolean).join(" ")}
        </span>
      )}
      <WebButton account={account} />
    </div>
  )
}

/** Owners manage the plan on the web. Hidden while offline, when the page can't open. */
function WebButton({ account }: { account: CloudAccount }) {
  const offline = useCloudStore((s) => s.offline)
  const church = account.church
  if (offline || (church && church.role !== "owner")) return null
  const paid = church !== null && account.plan.kind !== "free"
  return (
    <Button
      variant="outline"
      size="sm"
      className="mt-1 self-start"
      onClick={() => void openCloudPortal()}
    >
      <ArrowUpRightIcon aria-hidden />
      {paid ? "Manage church on the web" : "Get more on the web"}
    </Button>
  )
}
