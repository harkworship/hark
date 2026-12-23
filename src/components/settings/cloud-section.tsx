import { useEffect } from "react"
import { ArrowUpRightIcon, LoaderCircleIcon, LogOutIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { CloudTile } from "@/components/ui/marks"
import { cancelSignIn, openCloudSettings, signIn, signOut } from "@/engine/cloud"
import { useCloudStore, type CloudAccount } from "@/stores/cloud-store"
import { Actions } from "./cloud-churches"
import { Plan, PlanBadge, Status } from "./cloud-account"
import { SummarySwitches } from "./cloud-summaries"
import { roleWord, UNNAMED } from "./cloud-words"
import { Card, SectionTitle } from "./parts"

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

function whoLine(account: CloudAccount | null, email: string | null): string {
  const who = account?.email ?? email ?? ""
  const church = account?.church
  if (!church) return who
  const role = roleWord(church.role)
  return `${church.name ?? UNNAMED} · ${who}${role ? `, ${role}` : ""}`
}
