import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { LevelMeter } from "@/components/ui/level-meter"
import { Button } from "@/components/ui/button"
import {
  MessageSquareTextIcon,
  MicIcon,
  MicOffIcon,
  SparklesIcon,
  RefreshCwIcon,
  MonitorUpIcon,
} from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useSetup } from "@/lib/first-launch"
import { useSettingsStore } from "@/stores/settings-store"
import { cn } from "@/lib/utils"
import { useTranscriptStore } from "@/stores"
import { useTranscription } from "@/hooks/use-transcription"
import { useSermonSummary, useWordsHeard } from "@/hooks/use-sermon-summary"
import { shownLayout, useDesks } from "@/desks/store"

/** "just now" under a minute, then "Xm ago", then "Xh ago". */
function formatAgo(ms: number): string {
  const sec = Math.floor((Date.now() - ms) / 1000)
  if (sec < 60) return "just now"
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  return `${Math.floor(min / 60)}h ago`
}

/** How close to the end still counts as reading the newest words. */
const END_SLACK_PX = 24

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
  }
  const kept = spot
  let frame = 0
  const place = () => {
    cancelAnimationFrame(frame)
    // After React has painted the new segment.
    frame = requestAnimationFrame(() => {
      box.scrollTop = kept.atEnd ? box.scrollHeight : kept.top
      kept.top = box.scrollTop
    })
  }
  const onScroll = () => {
    const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight <= END_SLACK_PX
    // Only the operator scrolling up stops the follow. Words can land between
    // a follow scroll and its event, which leaves even a follow short of the end.
    if (box.scrollTop < kept.top) kept.atEnd = nearEnd
    else if (nearEnd) kept.atEnd = true
    kept.top = box.scrollTop
  }
  place()
  box.addEventListener("scroll", onScroll, { passive: true })
  const off = useTranscriptStore.subscribe((s, prev) => {
    const moved = s.segments !== prev.segments || s.currentPartial !== prev.currentPartial
    if (moved && kept.atEnd) place()
  })
  return () => {
    off()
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
    <p
      ref={bindPartial}
      hidden
      className="border-l-2 border-action pl-2 text-base leading-relaxed text-text"
    >
      {" "}
      <span className="ml-1 inline-block size-1.5 animate-pulse rounded-full bg-action align-middle" />
    </p>
  )
}

export function TranscriptPanel() {
  const sermon = useSermonSummary()
  const wordsHeard = useWordsHeard()
  // The Sermon summary piece shows the points in full, so this short version
  // only shows on a desk without it.
  const summaryOnDesk = useDesks((s) => shownLayout(s).summary !== undefined)
  const {
    segments,
    isTranscribing,
    isStarting,
    connectionStatus,
    startTranscription,
    stopTranscription,
  } = useTranscription()
  const hasPartial = useTranscriptStore((s) => s.currentPartial.length > 0)
  const setupDone = useSettingsStore((s) => s.setupDone)
  const setupHidden = useSetup((s) => s.hidden)
  const setupPending = !setupDone && !setupHidden
  // A start still waiting on the backend counts, so the operator can cancel it.
  const listening = isTranscribing || isStarting
  // A stop failed, so the backend may still be listening.
  const stopFailed = useTranscriptStore((s) => s.stopError !== null)

  return (
    <div data-slot="transcript-panel" className={PIECE_SHELL}>
      <PanelHeader
        title="Transcript"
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
      >
        <div className="flex items-end gap-2 pb-px">
          <Button
            variant={sermon.enabled ? "secondary" : "ghost"}
            size="sm"
            className="h-5 gap-1 px-1.5 text-2xs font-medium"
            onClick={sermon.toggle}
            aria-pressed={sermon.enabled}
            title="Sermon mode. Listen, transcribe and summarize."
          >
            <SparklesIcon className="size-3" />
            {/* Icon only below 18rem of header, which leaves room for the
                connection dot while listening; the word stays for screen readers. */}
            <span className="@max-[18rem]/panel-header:sr-only">Sermon</span>
          </Button>
          {listening && (
            <span
              className={`mb-1 size-1.5 rounded-full ${
                connectionStatus === "connected"
                  ? "bg-hear"
                  : connectionStatus === "connecting"
                    ? "animate-pulse bg-text-dim"
                    : connectionStatus === "error"
                      ? "bg-warning"
                      : "bg-text-3/40"
              }`}
              title={connectionStatus}
            />
          )}
          <LevelMeter bars={6} />
        </div>
      </PanelHeader>

      <div ref={followTranscript} className="relative min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "flex flex-col gap-2 px-0.5",
            segments.length === 0 && !hasPartial && "h-full",
          )}
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-linear-to-b from-surface to-transparent" />

          {segments.length === 0 && !hasPartial && (
            <EmptyState
              compact
              icon={MessageSquareTextIcon}
              {...(listening
                ? { title: "Waiting for words", detail: "What the speaker says appears here." }
                : setupPending
                  ? { title: "Not listening yet", detail: "Finish setup to begin." }
                  : {
                      title: "Not listening",
                      detail:
                        "Press Start transcribing below, and what the speaker says appears here.",
                    })}
            />
          )}

          {/* Older segments fade out. */}
          {segments.map((seg, idx) => {
            const distFromEnd = segments.length - 1 - idx
            const opacity =
              distFromEnd === 0
                ? "text-text"
                : distFromEnd === 1
                  ? "text-text-2"
                  : distFromEnd <= 3
                    ? "text-text-3"
                    : "text-text-dim"
            return (
              <p
                key={seg.id}
                className={`text-sm leading-relaxed transition-colors duration-300 ${opacity}`}
              >
                {seg.text}
              </p>
            )
          })}

          <LivePartialLine />
        </div>
      </div>

      {sermon.enabled && !summaryOnDesk && (
        <div className="shrink-0 border-t border-hairline">
          <div className="flex items-center gap-2 px-3 pt-2">
            <SparklesIcon className="size-3 text-action" />
            <span className="text-2xs font-semibold tracking-wider text-text-3 uppercase">
              Sermon summary
            </span>
            <span className="flex-1 truncate text-2xs text-text-3">
              {sermon.status === "updating"
                ? "updating…"
                : sermon.lastUpdatedAt
                  ? `updated ${formatAgo(sermon.lastUpdatedAt)} · ${wordsHeard.toLocaleString()} words heard`
                  : wordsHeard > 0
                    ? `${wordsHeard.toLocaleString()} words heard`
                    : isTranscribing
                      ? "listening…"
                      : "not listening"}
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
          <div className="flex gap-2 px-3 pt-1 pb-2">
            <Button
              variant="outline"
              size="sm"
              className="h-6 text-xs"
              onClick={sermon.refreshNow}
              disabled={sermon.status === "updating"}
            >
              <RefreshCwIcon
                className={cn("size-3", sermon.status === "updating" && "animate-spin")}
              />
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-6 text-xs"
              onClick={sermon.present}
              disabled={sermon.paragraphs.length === 0}
            >
              <MonitorUpIcon className="size-3" />
              Send to Preview
            </Button>
          </div>
        </div>
      )}

      <div className="flex gap-2 border-t border-hairline px-3 py-2">
        {listening || stopFailed ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-warning hover:text-warning"
            onClick={stopTranscription}
          >
            <MicOffIcon className="size-3" />
            {listening ? "Stop transcribing" : "Try stopping again"}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={startTranscription}>
            <MicIcon className="size-3" />
            Start transcribing
          </Button>
        )}
        {stopFailed && !listening && (
          <span className="self-center text-xs font-medium text-warning">
            Listening may still be on
          </span>
        )}
      </div>
    </div>
  )
}
