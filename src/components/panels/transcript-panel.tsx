import { Fragment } from "react"
import { PanelHeader, PieceMenu, PIECE_CARD } from "@/components/ui/panel-header"
import { LevelMeter } from "@/components/ui/level-meter"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import {
  CheckIcon,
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

/**
 * A spoken reference as the speech engine writes it: a capitalised book name
 * (with a leading number, or "of" as in Song of Solomon) then chapter:verse
 * and an optional range. The app has no book list on this side, so this is a
 * shape match, not a lookup.
 */
const REFERENCE = /((?:[1-3] )?[A-Z][a-z]+(?: of [A-Z][a-z]+)? \d{1,3}:\d{1,3}(?:[–-]\d{1,3})?)/

/** The line with each reference in Glacier, the colour for what Hark hears. */
function WithReferences({ text }: { text: string }) {
  return text.split(REFERENCE).map((part, i) =>
    // split() with one capture group puts the matches at the odd places.
    i % 2 === 1 ? (
      <span key={i} data-slot="reference" className="text-hear">
        {part}
      </span>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  )
}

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
      className="border-l-2 border-action pl-2 text-base leading-[1.45] text-text"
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
    <div data-slot="transcript-panel" className={PIECE_CARD}>
      <PanelHeader title="Transcript">
        {listening && (
          <span
            className={`size-1.5 rounded-full ${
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
        <LevelMeter bars={6} className="mx-1" />
        {/* Sermon is switched on once at the start of the sermon and off after
            it, so it lives in the menu. Its state shows in the summary piece
            and the island. */}
        <PieceMenu label="Transcript options">
          <DropdownMenuItem
            role="menuitemcheckbox"
            aria-checked={sermon.enabled}
            onSelect={sermon.toggle}
          >
            {sermon.enabled ? <CheckIcon /> : <SparklesIcon />}
            Sermon mode
            <span className="ml-auto text-text-2">{sermon.enabled ? "On" : "Off"}</span>
          </DropdownMenuItem>
        </PieceMenu>
      </PanelHeader>

      <div ref={followTranscript} className="relative min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "flex flex-col gap-3 px-4 pb-3",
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

          {/* The newest line is full strength, the rest step back. */}
          {segments.map((seg, idx) => (
            <p
              key={seg.id}
              className={cn(
                "text-base leading-[1.45] transition-colors duration-300",
                idx === segments.length - 1 ? "text-text" : "text-text-2",
              )}
            >
              <WithReferences text={seg.text} />
            </p>
          ))}

          <LivePartialLine />
        </div>
      </div>

      {sermon.enabled && !summaryOnDesk && (
        <div className="shrink-0 border-t border-hairline">
          <div className="flex items-center gap-2 px-3 pt-2">
            <SparklesIcon className="size-3 text-action" />
            <span className="text-sm font-semibold text-text">Sermon summary</span>
            <span className="flex-1 truncate text-compact text-text-2">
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
              <span className="text-compact text-warning">failed, will retry</span>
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

      <div className="flex items-center gap-2 px-4 pt-1 pb-4">
        {listening || stopFailed ? (
          <Button
            variant="secondary"
            className="text-warning hover:text-warning"
            onClick={stopTranscription}
          >
            <MicOffIcon />
            {listening ? "Stop transcribing" : "Try stopping again"}
          </Button>
        ) : (
          <Button variant="secondary" onClick={startTranscription}>
            <MicIcon />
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
