import { LoaderCircleIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cancelSignIn, signIn, signOut } from "@/engine/cloud"
import { planLine } from "@/lib/cloud-plan"
import { useCloudStore } from "@/stores/cloud-store"
import { Card, CardHead } from "./parts"

/** Hark Cloud: who is signed in, and what is left of the free minutes. */
export function CloudCard() {
  const phase = useCloudStore((s) => s.phase)
  const email = useCloudStore((s) => s.email)
  const minutesLeft = useCloudStore((s) => s.minutesLeft)
  const error = useCloudStore((s) => s.signInError)

  return (
    <Card>
      <CardHead
        title="Hark Cloud"
        detail="Writes a short summary of the sermon as it goes. Free to start."
        aside={
          phase === "signedOut" ? (
            <Button onClick={() => void signIn()}>Sign in</Button>
          ) : phase === "signingIn" ? (
            <Button variant="outline" onClick={cancelSignIn}>
              Cancel
            </Button>
          ) : phase === "signedIn" ? (
            <Button variant="outline" onClick={() => void signOut()}>
              Sign out
            </Button>
          ) : null
        }
      />
      <div role="status" className="text-compact text-text-2">
        {phase === "signingIn" ? (
          <span className="flex items-center gap-2">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
            Finish signing in in your browser.
          </span>
        ) : phase === "signedIn" ? (
          <span className="flex flex-col">
            {email && <span className="font-medium text-text">{email}</span>}
            <span>{planLine(minutesLeft)}</span>
          </span>
        ) : phase === "signedOut" ? (
          error ? (
            <span className="flex items-start gap-2">
              <TriangleAlertIcon className="mt-px size-4 shrink-0 text-warning" aria-hidden />
              <span>{error}</span>
            </span>
          ) : (
            "Summaries stay off until you sign in with a free account."
          )
        ) : (
          "Checking your sign-in."
        )}
      </div>
    </Card>
  )
}
