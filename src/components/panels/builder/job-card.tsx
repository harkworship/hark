import { RotateCcwIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react"
import chromeUrl from "@/assets/brand/hark-builder-chrome.svg"
import { Button } from "@/components/ui/button"
import { cancelJob, dismissJob, retryJob, useJobStore } from "@/engine/ai-deck/run"
import { cn } from "@/lib/utils"

/**
 * The card for the job in hand, first in the grid. It is there while the job
 * runs and again if it fails, and goes when the job is done, because the deck
 * itself takes its place as a normal card. The island says the same in words.
 */
export function JobCard({ wide }: { wide?: boolean }) {
  const phase = useJobStore((s) => s.phase)
  if (phase === "running") return <BuildingCard />
  if (phase === "failed") return <FailedCard wide={wide} />
  return null
}

function BuildingCard() {
  const title = useJobStore((s) => s.title)
  const line = useJobStore((s) => s.line)
  const label = useJobStore((s) => (s.kind === "newLook" ? "Redesigning" : "Building"))
  const progress = useJobStore((s) => s.progress)
  const saving = useJobStore((s) => s.stage === "save")
  const cancelling = useJobStore((s) => s.cancelling)
  return (
    <div
      data-testid="building-card"
      className="overflow-hidden rounded-lg bg-surface p-1.5 text-text ring-1 ring-card-edge"
    >
      <div className="relative flex aspect-video items-center justify-center rounded-md bg-ink">
        <img src={chromeUrl} alt="" aria-hidden className="size-10 object-contain" />
        {!saving && (
          <Button
            variant="secondary"
            size="sm"
            disabled={cancelling}
            onClick={cancelJob}
            className="absolute top-2 right-2 border-transparent bg-control"
          >
            {cancelling ? "Cancelling" : "Cancel"}
          </Button>
        )}
        {progress !== null && (
          <div
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            className="absolute inset-x-2 bottom-2 h-1 overflow-hidden rounded-full bg-wash"
          >
            <div
              className="h-full rounded-full bg-action transition-[width] duration-(--duration-fast)"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
        )}
      </div>
      <div className="flex flex-col px-1 pt-1.5 pb-0.5">
        <span className="truncate text-compact font-semibold">{title}</span>
        <span role="status" className="truncate text-2xs text-text-3">
          {cancelling ? "Cancelling" : line}
        </span>
      </div>
    </div>
  )
}

/** A neutral card with an amber icon: the job didn't finish, and nothing was lost. */
function FailedCard({ wide }: { wide?: boolean }) {
  const title = useJobStore((s) => s.title)
  const error = useJobStore((s) => s.error)
  return (
    <div
      data-testid="failed-card"
      role="alert"
      className={cn(
        "flex min-h-32 flex-col gap-2 rounded-lg border border-field-edge bg-transparent p-3 text-text",
        wide ? "col-span-full" : "col-span-full sm:col-span-2",
      )}
    >
      <div className="flex items-center gap-2 text-compact font-semibold">
        <TriangleAlertIcon className="size-4 shrink-0 text-warning" aria-hidden />
        <span className="truncate">{title}</span>
      </div>
      <p className="flex-1 text-compact text-text-2">{error?.message}</p>
      <div className="flex gap-2">
        {error?.kind !== "noKey" && (
          <Button variant="outline" size="sm" onClick={() => void retryJob()}>
            <RotateCcwIcon />
            {error?.kind === "save" ? "Retry save" : "Try again"}
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={dismissJob}>
          <Trash2Icon />
          Remove
        </Button>
      </div>
    </div>
  )
}
