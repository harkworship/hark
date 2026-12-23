import { HistoryIcon, ScrollTextIcon } from "lucide-react"
import { clockText } from "@/lib/clock-text"
import { sermon, showSummaryProblem, useResumeWindow } from "@/engine/sermon"
import { useChipInput } from "@/hooks/use-summary-deck"
import { sermonTimer, useSermonClock } from "@/engine/sermon-timer"
import { useAriaKeys, useKeyLabel } from "@/lib/hotkeys-live"
import { sermonHearing } from "@/lib/sermon-hearing"
import { summaryChip, type Chip } from "@/lib/summary-chip"
import { cn } from "@/lib/utils"
import { useAudioStore } from "@/stores/audio-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/**
 * Sermon's time. It ticks every second, so it writes the text straight into
 * its node, and only a start, pause or reset renders it. The width is fixed
 * for 1:04:37, so the button never moves as the digits change.
 */
function SermonTime() {
  const clock = useSermonClock()
  const running = clock.startedAt !== null
  const bind = (el: HTMLElement | null) => {
    if (!el) return
    const paint = () => {
      el.textContent = clockText(sermonTimer.elapsed())
    }
    paint()
    if (!running) return
    const timer = setInterval(paint, 1000)
    return () => clearInterval(timer)
  }
  return (
    <span
      ref={bind}
      data-tick=""
      className="w-[7ch] text-right font-mono text-xs font-medium tabular-nums"
    />
  )
}

/**
 * One press starts Sermon: the mic, the summary and the timer. Pressed again it
 * ends the sermon. Glacier while Hark hears the sermon, white while Sermon is
 * on and it can't, plain while Sermon is off. Its words and timer never shrink;
 * short of room the row takes its icon away.
 */
export function SermonButton() {
  const on = useSermonSummaryStore((s) => s.enabled)
  const linked = useTranscriptStore((s) => s.isTranscribing && s.connectionStatus === "connected")
  const lost = useAudioStore((s) => s.sourceLost)
  const heard = sermonHearing({ on, transcribing: linked, connected: linked, sourceLost: lost })
  const key = useKeyLabel("sermon")
  const aria = useAriaKeys("sermon")
  // For ten minutes after End the button offers to carry on. The timer is
  // left out then: it stands still, and the button never changes width.
  const resume = useResumeWindow()
  const resuming = !on && resume !== null
  const Icon = resuming ? HistoryIcon : ScrollTextIcon
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-keyshortcuts={aria}
      title={
        resuming
          ? `Resume the sermon (${resume.minutes} min) (${key})`
          : `${on ? "End the sermon" : "Start the sermon"} (${key})`
      }
      data-slot="sermon-button"
      data-hearing={heard ? "" : undefined}
      onClick={() => sermon.toggle()}
      className={cn(
        "flex h-9 w-43 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border-2 px-3 text-sm font-semibold whitespace-nowrap outline-none group-data-[snug]/row:w-36 focus-visible:shadow-focus",
        !on && "border-field-edge text-text hover:bg-white/8",
        on && (heard ? "border-action text-action" : "border-text text-text"),
      )}
    >
      <Icon aria-hidden className="size-4.5 shrink-0 group-data-[snug]/row:hidden" />
      {resuming ? "Resume sermon" : "Sermon"}
      {!resuming && <SermonTime />}
    </button>
  )
}

/** The chip for the summary problem that is on, beside Sermon. */
export function SummaryChip() {
  const chip = summaryChip(useChipInput())
  if (!chip) return null
  return <ChipButton chip={chip} />
}

function ChipButton({ chip }: { chip: Chip }) {
  const same = chip.label === chip.short
  return (
    <button
      type="button"
      data-slot="summary-chip"
      data-kind={chip.kind}
      aria-label={`${chip.label}. Show details`}
      title={chip.label}
      onClick={() => showSummaryProblem(chip.kind)}
      className="flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border-2 border-warning px-3 text-sm font-semibold whitespace-nowrap outline-none focus-visible:shadow-focus"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      {same ? (
        chip.label
      ) : (
        <>
          <span className="group-data-[short]/row:hidden">{chip.label}</span>
          <span className="hidden group-data-[short]/row:inline">{chip.short}</span>
        </>
      )}
    </button>
  )
}
