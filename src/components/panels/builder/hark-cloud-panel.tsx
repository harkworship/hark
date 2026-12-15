import { CheckIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { CloudGlyph } from "@/components/ui/marks"

export type CloudPanelState =
  /** Not on Hark Cloud yet: what it is, what it costs, and a way in. */
  | "join"
  /** On Hark Cloud, but there is no internet to reach it. */
  | "offline"
  /** On Hark Cloud, and this period's use is up. */
  | "limit"

const PERKS = [
  "Hark Builder, which makes a presentation from a prompt or your notes",
  "Sermon summaries",
  "Transcription without a fast computer",
]

/**
 * The Hark Cloud panel. Hark is free, and Hark Cloud pays for the online
 * parts. Nothing opens it yet: it is here so the Builder's states have a place
 * to go once the account exists. `onStart` is what Start Hark Cloud does, and
 * `note` is the line for the limit state, such as "Back on Dec 1.".
 */
export function HarkCloudPanel({
  open,
  onOpenChange,
  state,
  note,
  onStart,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  state: CloudPanelState
  note?: string
  onStart?: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-display text-2xl leading-[1.1]">
            <CloudGlyph size={24} />
            Hark Cloud
          </DialogTitle>
          <DialogDescription>
            {state === "join" && "Hark is free. Hark Cloud pays for the online parts."}
            {state === "offline" &&
              "Hark Cloud needs the internet. Check the connection and try again."}
            {state === "limit" &&
              `Hark Cloud has reached its limit for now.${note ? ` ${note}` : ""}`}
          </DialogDescription>
        </DialogHeader>

        {state === "join" && (
          <>
            <ul className="flex flex-col gap-2 text-compact text-text">
              {PERKS.map((p) => (
                <li key={p} className="flex items-start gap-2">
                  <CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                  {p}
                </li>
              ))}
            </ul>
            <p className="text-lg font-semibold text-text">$4 a month</p>
            <DialogFooter className="sm:justify-start">
              <Button onClick={onStart}>Start Hark Cloud</Button>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Not now
              </Button>
            </DialogFooter>
          </>
        )}

        {state !== "join" && (
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
