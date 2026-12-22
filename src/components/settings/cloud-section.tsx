import { useEffect, useState, type ReactNode } from "react"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import {
  ArrowUpRightIcon,
  FolderIcon,
  LockIcon,
  LoaderCircleIcon,
  LogOutIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { CloudTile } from "@/components/ui/marks"
import { Switch } from "@/components/ui/switch"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  acceptInvite,
  cancelSignIn,
  declineInvite,
  openCloudPortal,
  openCloudSettings,
  refreshAccount,
  signIn,
  signOut,
  switchChurch,
} from "@/engine/cloud"
import { clockTime, hoursAndMinutes, longDate, shortDate } from "@/lib/cloud-plan"
import {
  minutesLeftOf,
  useCloudStore,
  type CloudAccount,
  type CloudRole,
} from "@/stores/cloud-store"
import { notify } from "@/engine/notify"
import { useSettingsStore } from "@/stores/settings-store"
import { SummaryThemePicker } from "@/components/sermon/summary-theme-picker"
import { Card, Field, SectionTitle, SwitchRow } from "./parts"

/** What a church is called when its owner has not named it. */
const UNNAMED = "Your church"

/** Hark Cloud: who is signed in, which church's plan this computer uses, and the summary time left. */
export function CloudSection() {
  const phase = useCloudStore((s) => s.phase)
  const email = useCloudStore((s) => s.email)
  const account = useCloudStore((s) => s.account)
  const offline = useCloudStore((s) => s.offline)
  const readError = useCloudStore((s) => s.readError)
  const error = useCloudStore((s) => s.signInError)
  const signedIn = phase === "signedIn"
  const signingIn = phase === "signingIn"

  useEffect(() => {
    openCloudSettings().catch((e: unknown) => console.error("[cloud] refresh failed", e))
  }, [])

  return (
    <>
      <Card>
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <CloudTile />
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <SectionTitle>Hark Cloud</SectionTitle>
                {signedIn && (
                  <PlanBadge account={account} offline={offline && readError === null} />
                )}
              </div>
              <p className="text-sm text-text-2">
                {signedIn
                  ? whoLine(account, email)
                  : "Writes a short summary of the sermon as it goes."}
              </p>
            </div>
          </div>
          {signedIn ? (
            <Button variant="outline" onClick={() => void signOut()}>
              <LogOutIcon aria-hidden />
              Sign out
            </Button>
          ) : signingIn ? (
            <Button variant="outline" onClick={cancelSignIn}>
              Cancel
            </Button>
          ) : (
            phase === "signedOut" && (
              <Button onClick={() => void signIn()}>
                <ArrowUpRightIcon aria-hidden />
                Sign in with browser
              </Button>
            )
          )}
        </div>
        {signedIn ? (
          <Plan account={account} email={email} offline={offline} />
        ) : phase === "unknown" ? (
          <Status>Checking your sign-in.</Status>
        ) : (
          <SignIn signingIn={signingIn} error={error} />
        )}
      </Card>
      {phase !== "unknown" && <SummarySwitches signedOut={!signedIn} />}
      {signedIn && account && <Actions account={account} />}
    </>
  )
}

function SignIn({ signingIn, error }: { signingIn: boolean; error: string | null }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-compact text-text-2">
        You get 1 hour of summaries a month free, and a church plan shares more across the church.
      </p>
      {signingIn ? (
        <Status>
          <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
          Finish signing in in your browser.
        </Status>
      ) : error ? (
        <Status>
          <TriangleAlertIcon className="mt-px size-4 shrink-0 text-warning" aria-hidden />
          <span>{error}</span>
        </Status>
      ) : (
        <Status>Summaries stay off until you sign in.</Status>
      )}
    </div>
  )
}

function Status({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 text-compact text-text-2">
      {children}
    </div>
  )
}

function whoLine(account: CloudAccount | null, email: string | null): string {
  const who = account?.email ?? email ?? ""
  const church = account?.church
  if (!church) return who
  const role = roleWord(church.role)
  return `${church.name ?? UNNAMED} · ${who}${role ? `, ${role}` : ""}`
}

/** The role as the card says it. A role this version doesn't know goes unsaid. */
function roleWord(role: CloudRole): string | null {
  return role === "other" ? null : role
}

function PlanBadge({ account, offline }: { account: CloudAccount | null; offline: boolean }) {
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
function Plan({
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

/** Invites and the church picker. A failed press says why in the card it came from. */
function Actions({ account }: { account: CloudAccount }) {
  const busy = useCloudStore((s) => s.busy)
  const failed = useCloudStore((s) => s.actionError)
  return (
    <>
      <ActionCard
        open={account.invites.length > 0}
        error={failed && failed.key !== "switch" ? failed.message : null}
      >
        <Invites account={account} busy={busy} />
      </ActionCard>
      <ActionCard
        open={account.churches.length > 1}
        error={failed?.key === "switch" ? failed.message : null}
      >
        <Picker account={account} busy={busy} />
      </ActionCard>
    </>
  )
}

/**
 * A card with the reason its last press failed at the foot. When the card has
 * gone, such as when the only invite ran out, the reason stays in its place.
 */
function ActionCard({
  open,
  error,
  children,
}: {
  open: boolean
  error: string | null
  children: ReactNode
}) {
  const alert = error ? (
    <div role="alert" className="flex items-start gap-2 text-compact text-warning">
      <TriangleAlertIcon className="mt-px size-4 shrink-0" aria-hidden />
      <span>{error}</span>
    </div>
  ) : null
  if (!open) return alert
  return (
    <Card>
      {children}
      {alert}
    </Card>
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

function Invites({ account, busy }: { account: CloudAccount; busy: string | null }) {
  return (
    <ul className="flex flex-col gap-2">
      {account.invites.map((invite, i) => {
        const until = shortDate(invite.expires_at)
        const accepting = busy === `accept:${invite.id}`
        const declining = busy === `decline:${invite.id}`
        return (
          <li
            key={invite.id}
            className="flex items-center justify-between gap-4 rounded-2xl bg-inset px-4 py-3 short:py-2.5"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-semibold text-text">
                {invite.church_name} invited you
                {roleWord(invite.role) ? ` as ${invite.role}` : ""}
              </span>
              <span className="text-compact text-text-2">
                {invite.invited_by ? `From ${invite.invited_by}` : "Sent by the church"}
                {until ? `, until ${until}` : ""}
              </span>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void declineInvite(invite.id)}
              >
                {declining && <LoaderCircleIcon className="animate-spin" aria-hidden />}
                Decline
              </Button>
              <Button
                size="sm"
                variant={i === 0 ? "default" : "secondary"}
                disabled={busy !== null}
                onClick={() => void acceptInvite(invite.id)}
              >
                {accepting && <LoaderCircleIcon className="animate-spin" aria-hidden />}
                Accept
              </Button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Picker({ account, busy }: { account: CloudAccount; busy: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      <span id="cloud-church-label" className="text-compact font-medium text-text-2">
        Church this computer uses
        {busy === "switch" && (
          <LoaderCircleIcon className="ml-2 inline size-3.5 animate-spin" aria-hidden />
        )}
      </span>
      <RadioGroup
        aria-labelledby="cloud-church-label"
        value={account.church?.id ?? ""}
        disabled={busy !== null}
        onValueChange={(id) => void switchChurch(id)}
        className="max-h-32 gap-2 overflow-y-auto"
      >
        {account.churches.map((church) => (
          <label
            key={church.id}
            htmlFor={`church-${church.id}`}
            className="flex cursor-pointer items-center gap-3 text-compact text-text"
          >
            <RadioGroupItem id={`church-${church.id}`} value={church.id} />
            <span className="min-w-0 truncate">{church.name ?? UNNAMED}</span>
            <span className="text-text-2">{roleWord(church.role)}</span>
          </label>
        ))}
      </RadioGroup>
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

/** The folder's last parts, joined the way the folder row shows them. */
function folderPath(path: string): string {
  return path
    .split(/[\\/]+/)
    .filter(Boolean)
    .join(" › ")
}

/** Whether the saved folder is there. Unknown (null) when the check itself can't run. */
function useFolderThere(folder: string, watch: unknown): boolean | null {
  const [there, setThere] = useState<boolean | null>(null)
  useEffect(() => {
    if (!folder) return
    let live = true
    invoke<boolean>("summary_folder_exists", { path: folder })
      .then((ok) => live && setThere(ok))
      .catch(() => live && setThere(null))
    return () => {
      live = false
    }
  }, [folder, watch])
  return folder ? there : null
}

/** The two summary switches. Signed out, they show off and dimmed, and keep the stored choice. */
function SummarySwitches({ signedOut }: { signedOut: boolean }) {
  const summaries = useSettingsStore((s) => s.summariesEnabled)
  const setSummaries = useSettingsStore((s) => s.setSummariesEnabled)
  const auto = useSettingsStore((s) => s.autoSaveSummaries)
  const setAuto = useSettingsStore((s) => s.setAutoSaveSummaries)
  const themeId = useSettingsStore((s) => s.summaryThemeId)
  const setThemeId = useSettingsStore((s) => s.setSummaryThemeId)
  const folder = useSettingsStore((s) => s.summaryFolder)
  const setFolder = useSettingsStore((s) => s.setSummaryFolder)
  const there = useFolderThere(folder, auto)
  const missing = folder !== "" && there === false

  const choose = async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        defaultPath: folder || undefined,
      })
      if (typeof picked === "string" && picked) {
        setFolder(picked)
        return true
      }
    } catch (e) {
      notify.error("Hark couldn't open the folder picker", { detail: String(e) })
    }
    return false
  }

  const summariesDim = signedOut
  const autoDim = signedOut || !summaries || missing
  const autoWhy = signedOut
    ? "Sign in to use auto-save. Your folder is kept."
    : !summaries
      ? "Turn on Sermon summaries to save them. Your choice of folder is kept."
      : missing
        ? "Summaries won't save: this folder isn't there now. Plug the drive back in or choose another folder. Your choice is kept and turns back on when the folder is back."
        : null

  return (
    <>
      <Card>
        <div className={summariesDim ? "opacity-50" : undefined}>
          <SwitchRow
            id="summaries-enabled"
            title="Sermon summaries"
            detail="While Sermon is on, Hark Cloud writes a short summary you can show or save. With this off, Sermon still runs the timer."
          >
            <Switch
              id="summaries-enabled"
              checked={summaries && !summariesDim}
              disabled={summariesDim}
              onCheckedChange={setSummaries}
            />
          </SwitchRow>
        </div>
        <Field id="summary-theme" label="Summary theme">
          <SummaryThemePicker
            id="summary-theme"
            own={themeId || null}
            onPick={setThemeId}
            className="w-full justify-between"
          />
        </Field>
        {signedOut && (
          <p className="text-compact text-text-2">
            Sign in to use these. Hark keeps your choices for when you do.
          </p>
        )}
        <p className="flex items-start gap-2 text-compact text-text-2">
          <LockIcon className="mt-px size-4 shrink-0" aria-hidden />
          <span>
            While summaries are on, the sermon&apos;s words go through Hark Cloud to an AI service
            run by another company, which writes the summary. Hark Cloud keeps only how much each
            sermon used, never the words or the summary.
          </span>
        </p>
      </Card>
      <Card>
        <div className={autoDim ? "flex flex-col gap-3 opacity-50" : "flex flex-col gap-3"}>
          <SwitchRow
            id="summaries-autosave"
            title="Save summaries automatically"
            detail="When a sermon ends, Hark saves its summary as a file in this folder."
          >
            <Switch
              id="summaries-autosave"
              checked={auto && !autoDim}
              disabled={signedOut || !summaries}
              onCheckedChange={(on) => {
                if (!on) return setAuto(false)
                if (folder) return setAuto(true)
                void choose().then((ok) => ok && setAuto(true))
              }}
            />
          </SwitchRow>
          <div
            className={
              "flex items-center justify-between gap-3 rounded-2xl border px-4 py-2 " +
              (missing ? "border-warning" : "border-field-edge")
            }
          >
            <span className="flex min-w-0 items-center gap-2 text-compact text-text">
              <FolderIcon className="size-4 shrink-0" aria-hidden />
              <span className="truncate" title={folder}>
                {folder ? folderPath(folder) : "No folder chosen"}
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={signedOut || !summaries}
              onClick={() => void choose()}
            >
              Choose folder
            </Button>
          </div>
        </div>
        {autoWhy && (
          <p
            role="status"
            className={
              "text-compact " +
              (missing && !signedOut && summaries ? "text-warning" : "text-text-2")
            }
          >
            {autoWhy}
          </p>
        )}
      </Card>
    </>
  )
}
