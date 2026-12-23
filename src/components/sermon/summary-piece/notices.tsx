import { Button } from "@/components/ui/button"
import { signIn } from "@/engine/cloud"
import { holdFocus, type Sermon } from "../summary-editing"
import { isSignedOut } from "./shared"

/** Why the summary is not updating, and the button that puts it right. */
export function SummaryNotices({ sermon }: { sermon: Sermon }) {
  return (
    <>
      {sermon.enabled && isSignedOut(sermon) && (
        <div
          ref={holdFocus}
          className="flex shrink-0 items-center gap-3 border-b border-hairline px-4 py-2"
        >
          <p className="flex-1 text-sm text-warning">
            {sermon.cloud === "signingIn"
              ? "Finish signing in in your browser. The summary starts after that."
              : "The summary needs a free Hark Cloud account. It is not updating."}
          </p>
          {sermon.cloud === "signedOut" && (
            <Button size="xs" variant="outline" onClick={() => void signIn()}>
              Sign in
            </Button>
          )}
        </div>
      )}

      {sermon.status === "error" && (
        <div
          ref={holdFocus}
          className="flex shrink-0 items-center gap-3 border-b border-hairline px-4 py-2"
        >
          <p className="flex-1 text-sm text-warning">
            Couldn't rewrite just now. Your points are unchanged.
          </p>
          <Button variant="outline" size="xs" onClick={sermon.refreshNow}>
            Try again
          </Button>
        </div>
      )}
    </>
  )
}
