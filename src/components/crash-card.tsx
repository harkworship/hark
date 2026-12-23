import { useState, type ReactNode } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  MicIcon,
  MonitorIcon,
  RotateCcwIcon,
  SaveIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { island, type LostScreen } from "@/engine/island"
import { crashDetails } from "@/lib/crash"
import { emptyScheduleKeepingCopy, noteCrash, saveBeforeReload } from "@/engine/crash-recovery"
import { cn } from "@/lib/utils"
import { useOutputStore } from "@/stores/output-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/**
 * Read once when the card shows. The room screens are separate windows, so a
 * crash here doesn't change them. What they show isn't said: Program can hold
 * an item whose send to the room failed.
 */
function whatStillRuns() {
  const lost = island.get().screenLost
  return {
    screenOpen: useOutputStore.getState().outputOpen,
    lost: lost?.screens.find((l) => l.screen === "live") ?? null,
    listening: useTranscriptStore.getState().isTranscribing,
  }
}

/**
 * Why Hark can't vouch for the room screen, said the way the island said it.
 * When one of two look-alike displays went, the one left may be the room's.
 */
function lostLine({ name, why }: Pick<LostScreen, "name" | "why">): string {
  const sees = "so Hark can't tell what the room sees."
  if (why === "unsure") {
    return `One of the two ${name} displays went before this, and they look the same, ${sees}`
  }
  if (why === "unconfirmed") {
    return `Hark couldn't confirm the room screen was on ${name} before this, ${sees}`
  }
  return `${name} was disconnected before this, ${sees}`
}

/**
 * What the control window shows when it hits a render error: a calm card with
 * Reload and the details to send on.
 */
/** A ref callback that does not change, so a re-render does not pull focus back. */
function focusOnce(el: HTMLElement | null) {
  el?.focus()
}

export function CrashCard({
  error,
  componentStack,
}: {
  error: Error
  componentStack: string | null
}) {
  const [still] = useState(whatStillRuns)
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState<"yes" | "no" | null>(null)
  const [looping] = useState(() => noteCrash() >= 2)
  const [busy, setBusy] = useState(false)
  const [lost, setLost] = useState(false)
  const [resetFailed, setResetFailed] = useState<"save" | "empty" | null>(null)
  const details = crashDetails(error, componentStack)

  const copy = () => {
    navigator.clipboard.writeText(details).then(
      () => setCopied("yes"),
      () => setCopied("no"),
    )
  }

  // The reload does not run the close-time save, so this does. A write that
  // fails is said, and a second press reloads anyway.
  const reload = async () => {
    if (lost) return location.reload()
    setBusy(true)
    const saved = await saveBeforeReload()
    if (saved) return location.reload()
    setBusy(false)
    setLost(true)
  }

  const startEmpty = async () => {
    setBusy(true)
    try {
      // Write first, so the copy has the latest schedule and no waiting save
      // can land over the empty one.
      // If the write failed or ran out of time, it could still land after the
      // empty schedule, so the schedule is left as it is.
      if (!(await saveBeforeReload())) {
        setBusy(false)
        setResetFailed("save")
        return
      }
      await emptyScheduleKeepingCopy()
      location.reload()
    } catch {
      setBusy(false)
      setResetFailed("empty")
    }
  }

  return (
    <div
      data-slot="crash"
      className="fixed inset-0 z-[99999] flex items-center justify-center overflow-y-auto bg-canvas p-6 text-text"
    >
      {/* Modal, so the operator keys behind it (Take, B) never run here. Space
          and Enter press whichever button has focus, as on any page. */}
      <section
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="crash-title"
        aria-describedby="crash-summary"
        className="flex w-[min(620px,100%)] flex-col gap-6 rounded-card border border-card-edge bg-ink p-8 shadow-[0_12px_32px_#00000066]"
      >
        <div className="flex items-start gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-warning/12">
            <TriangleAlertIcon aria-hidden className="size-6 text-warning" />
          </span>
          <div className="flex flex-col gap-1">
            <h1
              id="crash-title"
              ref={focusOnce}
              tabIndex={-1}
              className="rounded-sm font-display text-3xl leading-tight font-semibold outline-none focus-visible:shadow-focus"
            >
              Hark hit a problem
            </h1>
            <p id="crash-summary" className="text-[15px] text-text-2">
              The control screen stopped. Reload it to carry on.
            </p>
          </div>
        </div>

        <ul className="flex flex-col gap-4 rounded-tile bg-control p-5">
          {still.screenOpen && (
            <Fact icon={MonitorIcon} title="Room screens">
              {still.lost ? `${lostLine(still.lost)} ` : ""}
              They run separately, so this did not reach them.
            </Fact>
          )}
          <Fact icon={SaveIcon} title="Your work">
            {lost
              ? "Some recent changes could not be saved, and Reload Hark will lose them."
              : "Hark saves your schedule, songs and sermon summary just before it reloads."}
          </Fact>
          {still.listening && (
            <Fact icon={MicIcon} title="Listening">
              Listening stops when Hark reloads. Press Start listening again after.
            </Fact>
          )}
        </ul>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            aria-expanded={open}
            aria-controls="crash-details"
            onClick={() => setOpen(!open)}
            className="flex h-9 w-fit cursor-pointer items-center gap-1.5 rounded-sm text-compact font-medium text-text-2 outline-none hover:text-text focus-visible:shadow-focus"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-4 transition-transform", open && "rotate-180")}
            />
            {open ? "Hide technical details" : "Show technical details"}
          </button>
          {open && (
            <pre
              id="crash-details"
              className="max-h-56 overflow-auto rounded-tile bg-inset p-4 font-mono text-xs whitespace-pre-wrap text-text-2"
            >
              {details}
            </pre>
          )}
        </div>

        {looping && (
          <p role="status" className="text-compact text-text-2">
            {resetFailed === "save"
              ? "Hark could not save your latest changes first, so the schedule was left as it is. Try again, or reload."
              : resetFailed === "empty"
                ? "Hark could not empty the schedule. Reload again, or send the details."
                : "Hark has crashed twice in a row. Starting with an empty schedule first keeps a copy of the old one in schedule.json, under a name that starts with items-backup and ends with the date and time."}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-5">
          <p className="min-w-56 flex-1 text-compact text-text-2">
            If it happens again, copy details and send them to whoever set up Hark.
          </p>
          <span role="status" className="sr-only">
            {copied === "yes" ? "Details copied" : copied === "no" ? "Couldn't copy details" : ""}
          </span>
          <Button variant="outline" onClick={copy}>
            {copied === "yes" ? <CheckIcon /> : <CopyIcon />}
            {copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy details"}
          </Button>
          {looping && (
            <Button variant="outline" disabled={busy} onClick={startEmpty}>
              Start with an empty schedule
            </Button>
          )}
          <Button disabled={busy} onClick={reload}>
            <RotateCcwIcon />
            {lost ? "Reload anyway" : "Reload Hark"}
          </Button>
        </div>
      </section>
    </div>
  )
}

function Fact({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof MonitorIcon
  title: string
  children: ReactNode
}) {
  return (
    <li className="flex items-start gap-3">
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-text-2" />
      <div className="flex flex-col gap-0.5">
        <p className="text-sm font-semibold">{title}</p>
        <p className="text-compact text-text-2">{children}</p>
      </div>
    </li>
  )
}
