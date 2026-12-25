import { memo } from "react"
import { flushSync } from "react-dom"
import { create } from "zustand"
import { PanelHeader, TITLE_GIVES_WAY } from "@/components/ui/panel-header"
import { BAND_SLIM_COLUMN, PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { MicIcon, MicOffIcon, SparklesIcon, RefreshCwIcon, MonitorUpIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useSetup } from "@/engine/first-launch"
import { useSettingsStore } from "@/stores/settings-store"
import { cn, TALL_HIT } from "@/lib/utils"
import { splitVerseRefs } from "@/lib/verse-refs"
import { useTranscriptStore } from "@/stores"
import { useTranscription } from "@/hooks/use-transcription"
import { useSermonSummary, useWordsHeard } from "@/hooks/use-sermon-summary"
import { isSignedOut } from "@/components/sermon/summary-piece/shared"
import { shownLayout, useDesks } from "@/desks/store"

/** "just now" under a minute, then "Xm ago", then "Xh ago". */
function formatAgo(ms: number): string {
  const sec = Math.floor((Date.now() - ms) / 1000)
  if (sec < 60) return "just now"
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  return `${Math.floor(min / 60)}h ago`
}

/** A transcript line (Figma "Transcript line"): Inter 16/145%, -0.5%. */
const LINE = "text-base leading-[1.45] tracking-[-0.005em] text-text wrap-break-word"

/** A small pill under the summary, pressed over 36 px of height through its 1 px border. */
const SUMMARY_BUTTON = cn(TALL_HIT, "h-6 text-xs after:-inset-y-[7px]")

/** How close to the end still counts as reading the newest words. */
const END_SLACK_PX = 24

/** Lines drawn at a time, a good ten minutes of talking. */
const PAGE = 200

/**
 * The first line drawn while the operator reads back, or null to draw only the
 * newest. A long sermon would otherwise leave thousands of lines in the window.
 */
const useReadingBack = create<{ first: number | null }>(() => ({ first: null }))

const newestPage = () => Math.max(0, useTranscriptStore.getState().segments.length - PAGE)

/** Draw the lines before these too, and hold the ones being read where they are. */
function drawEarlier(box: HTMLElement, first: number) {
  const below = box.scrollHeight - box.scrollTop
  flushSync(() => useReadingBack.setState({ first: Math.max(0, first - PAGE) }))
  box.scrollTop = box.scrollHeight - below
}

/** Where each transcript box was left. The box is kept while its piece is off the desk. */
const spots = new WeakMap<HTMLElement, { top: number; atEnd: boolean }>()

/**
 * Follow the newest words while the operator is at the end. Scrolling up to
 * read stops the follow until they scroll back down, and a return to the desk
 * puts the box back where it was. Stable, so it binds once per showing.
 */
function followTranscript(box: HTMLDivElement | null) {
  if (!box) return
  let spot = spots.get(box)
  if (!spot) {
    spot = { top: 0, atEnd: true }
    spots.set(box, spot)
    useReadingBack.setState({ first: null })
  }
  const kept = spot
  let frame = 0
  // A box put back on the desk starts at the top and says it scrolled there.
  // That isn't the operator, so nothing counts until it is back in its place.
  let placed = false
  const place = () => {
    cancelAnimationFrame(frame)
    // After React has painted the new segment.
    frame = requestAnimationFrame(() => {
      box.scrollTop = kept.atEnd ? box.scrollHeight : kept.top
      kept.top = box.scrollTop
      placed = true
    })
  }
  const onScroll = () => {
    if (!placed) return
    const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight <= END_SLACK_PX
    // Only the operator scrolling up stops the follow. Words can land between
    // a follow scroll and its event, which leaves even a follow short of the end.
    if (box.scrollTop < kept.top) kept.atEnd = nearEnd
    else if (nearEnd) kept.atEnd = true
    const first = kept.atEnd ? null : (useReadingBack.getState().first ?? newestPage())
    useReadingBack.setState({ first })
    if (first && box.scrollTop < box.clientHeight) drawEarlier(box, first)
    kept.top = box.scrollTop
  }
  place()
  box.addEventListener("scroll", onScroll, { passive: true })
  const off = useTranscriptStore.subscribe((s, prev) => {
    const moved = s.segments !== prev.segments || s.currentPartial !== prev.currentPartial
    if (moved && kept.atEnd) place()
  })
  // Resizing the piece rewraps the words, which leaves the box off the end.
  const sized =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(() => kept.atEnd && place())
  sized?.observe(box)
  return () => {
    off()
    sized?.disconnect()
    box.removeEventListener("scroll", onScroll)
    cancelAnimationFrame(frame)
  }
}

/** Write the in-progress words straight to the DOM. Partials arrive per audio tick. */
function bindPartial(el: HTMLParagraphElement | null) {
  if (!el) return
  const text = el.firstChild as Text
  const paint = (partial: string) => {
    text.data = partial
    el.hidden = partial.length === 0
  }
  paint(useTranscriptStore.getState().currentPartial)
  return useTranscriptStore.subscribe((s, prev) => {
    if (s.currentPartial !== prev.currentPartial) paint(s.currentPartial)
  })
}

function LivePartialLine() {
  return (
    <p ref={bindPartial} hidden className={cn(LINE, "border-l-2 border-action pl-2")}>
      {" "}
      <span className="ml-1 inline-block size-1.5 animate-pulse rounded-full bg-action align-middle" />
    </p>
  )
}

/** One finished line. A new one never draws the others again, however long the sermon. */
const Line = memo(function Line({ text }: { text: string }) {
  return (
    <p className={LINE}>
      {splitVerseRefs(text).map((part, i) =>
        part.ref ? (
          <span key={i} data-ref className="text-hear">
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </p>
  )
})

/** What was said, apart from the rest of the piece, which a new line leaves alone. */
function Lines() {
  const segments = useTranscriptStore((s) => s.segments)
  const readingFrom = useReadingBack((s) => s.first)
  const newest = Math.max(0, segments.length - PAGE)
  const shown = segments.slice(Math.min(readingFrom ?? newest, newest))
  return shown.map((seg) => <Line key={seg.id} text={seg.text} />)
}

/** How fresh the summary is, apart from the rest of the piece: it redraws with every line heard. */
function SummaryAge() {
  const { status, lastUpdatedAt } = useSermonSummary()
  const wordsHeard = useWordsHeard()
  const isTranscribing = useTranscriptStore((s) => s.isTranscribing)
  const words = `${wordsHeard.toLocaleString()} words heard`
  if (status === "updating") return "updating…"
  if (lastUpdatedAt) return `updated ${formatAgo(lastUpdatedAt)} · ${words}`
  if (wordsHeard > 0) return words
  return isTranscribing ? "listening…" : "not listening"
}

export function TranscriptPanel() {
  const sermon = useSermonSummary()
  // The Sermon summary piece shows the points in full, so this short version
  // only shows on a desk without it.
  const summaryOnDesk = useDesks((s) => shownLayout(s).summary !== undefined)
  // With summaries off, or no account to write them, sermon mode only keeps
  // time, so there is nothing to wait for here. Points already written stay.
  const summariesOn = useSettingsStore((s) => s.summariesEnabled)
  const updates = summariesOn && !isSignedOut(sermon)
  const { isTranscribing, isStarting, startTranscription, stopTranscription } = useTranscription()
  const empty = useTranscriptStore((s) => s.segments.length === 0 && s.currentPartial === "")
  const setupDone = useSettingsStore((s) => s.setupDone)
  const setupHidden = useSetup((s) => s.hidden)
  const setupPending = !setupDone && !setupHidden
  // A start still waiting on the backend counts, so the operator can cancel it.
  const listening = isTranscribing || isStarting
  // A stop failed, so the backend may still be listening.
  const stopFailed = useTranscriptStore((s) => s.stopError !== null)

  return (
    <div data-slot="transcript-panel" className={cn(PIECE_SHELL, BAND_SLIM_COLUMN)}>
      <PanelHeader
        title="Transcript"
        className={TITLE_GIVES_WAY}
        menu={
          <>
            {listening || stopFailed ? (
              <DropdownMenuItem onSelect={stopTranscription}>
                <MicOffIcon />
                {listening ? "Stop transcribing" : "Try stopping again"}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={startTranscription}>
                <MicIcon />
                Start transcribing
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={sermon.toggle}>
              <SparklesIcon />
              {sermon.enabled ? "Turn sermon mode off" : "Turn sermon mode on"}
            </DropdownMenuItem>
          </>
        }
      />

      {/* The room the empty state fits its detail to. Narrow at the taller strip
          height, as on the Main desk in a small window, the words go under the
          header rather than leave the piece. */}
      <div
        ref={followTranscript}
        className="[container-type:size] min-h-0 flex-1 overflow-y-auto [container-name:room] [overflow-anchor:none] piece-band:piece-tiny:block!"
      >
        <div className={cn("flex flex-col gap-3 px-0.5", empty && "h-full")}>
          {empty && (
            <EmptyState
              compact
              object="sound"
              side
              {...(listening
                ? { title: "Waiting for words", detail: "What the speaker says appears here." }
                : setupPending
                  ? { title: "Not listening yet", detail: "Finish setup to begin." }
                  : {
                      title: "Not listening",
                      detail:
                        "Press the dots at the top of Transcript and choose Start transcribing.",
                    })}
            />
          )}

          <Lines />

          <LivePartialLine />
        </div>
      </div>

      {sermon.enabled && !summaryOnDesk && (updates || sermon.paragraphs.length > 0) && (
        <div className="shrink-0 border-t border-hairline">
          <div className="flex items-center gap-2 px-3 pt-2">
            <SparklesIcon className="size-3 text-action" />
            <span className="text-2xs font-semibold tracking-wider text-text-3 uppercase">
              Sermon summary
            </span>
            <span className="flex-1 truncate text-2xs text-text-3">
              <SummaryAge />
            </span>
            {sermon.status === "error" && (
              <span className="text-2xs text-warning">failed, will retry</span>
            )}
          </div>
          {sermon.paragraphs.length > 0 && (
            <div className="max-h-48 overflow-y-auto px-3 py-2">
              <div className="flex flex-col gap-2">
                {sermon.paragraphs.map((para, i) => (
                  <p key={i} className="text-xs leading-relaxed text-text/80">
                    {para}
                  </p>
                ))}
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2 px-3 pt-1 pb-2">
            <Button
              variant="outline"
              size="sm"
              className={SUMMARY_BUTTON}
              onClick={sermon.refreshNow}
              disabled={!updates || sermon.status === "updating"}
            >
              <RefreshCwIcon
                className={cn("size-3", sermon.status === "updating" && "animate-spin")}
              />
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={SUMMARY_BUTTON}
              onClick={sermon.addToSchedule}
              disabled={sermon.paragraphs.length === 0}
            >
              <MonitorUpIcon className="size-3" />
              Add to schedule
            </Button>
          </div>
        </div>
      )}

      {/* Start and Stop live in More. A failed stop stays in view, because
          the backend may still be listening. */}
      {stopFailed && !listening && (
        <div role="status" className="flex shrink-0 items-center gap-2">
          <span className="flex-1 text-sm leading-[1.4] font-medium text-warning">
            Listening may still be on
          </span>
          <Button variant="destructive" size="sm" onClick={stopTranscription}>
            <MicOffIcon />
            Try stopping again
          </Button>
        </div>
      )}
    </div>
  )
}
