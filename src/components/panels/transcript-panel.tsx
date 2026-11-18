import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { invoke } from "@tauri-apps/api/core"
import { PanelHeader } from "@/components/ui/panel-header"
import { LevelMeter } from "@/components/ui/level-meter"
import { Button } from "@/components/ui/button"
import { ApiKeyPrompt } from "@/components/ui/api-key-prompt"
import { MicIcon, MicOffIcon, SparklesIcon, RefreshCwIcon, MonitorUpIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  useAudioStore,
  useDetectionStore,
  useSongDetectionStore,
  useScheduleStore,
  useBibleStore,
  useSermonSummaryStore,
  useSettingsStore,
  useTranscriptStore,
  scheduleActions,
} from "@/stores"
import { useTauriEvent } from "@/hooks/use-tauri-event"
import { useTranscription } from "@/hooks/use-transcription"
import { useSermonSummary } from "@/hooks/use-sermon-summary"
import { bibleActions } from "@/hooks/use-bible"
import type {
  DetectionResult,
  ReadingAdvance,
  Song,
  SongDetectionResult,
  Verse,
} from "@/types"

/** "just now" (<60s), "Xm ago" (<60m), "Xh ago" otherwise */
function formatAgo(ms: number): string {
  const diffSec = Math.floor((Date.now() - ms) / 1000)
  if (diffSec < 60) return "just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  return `${Math.floor(diffMin / 60)}h ago`
}

/**
 * Detections can carry empty/partial `verse_text` (especially direct hits), so
 * resolve the full verse from the DB before staging/queuing — otherwise the
 * output renders just the verse number with no words.
 */
async function resolveDetectionVerse(d: DetectionResult): Promise<Verse> {
  const translationId = useBibleStore.getState().activeTranslationId
  const fallback: Verse = {
    id: 0,
    translation_id: translationId,
    book_number: d.book_number,
    book_name: d.book_name,
    book_abbreviation: "",
    chapter: d.chapter,
    verse: d.verse,
    text: d.verse_text,
  }
  try {
    const full = await invoke<Verse | null>("get_verse", {
      translationId,
      bookNumber: d.book_number,
      chapter: d.chapter,
      verse: d.verse,
    })
    return full?.text ? full : fallback
  } catch {
    return fallback
  }
}

/** Handle a detection batch: stage the top direct hit to Preview and auto-queue. */
async function handleDetections(detections: DetectionResult[]): Promise<void> {
  const resolved = await Promise.all(
    detections.map(async (d) => ({ d, verse: await resolveDetectionVerse(d) })),
  )

  // Stage the top direct hit into Preview (and auto-take if hands-off mode is on).
  const direct = resolved.find(
    ({ d }) => d.source === "direct" && !d.is_chapter_only && d.book_number > 0,
  )
  if (direct) {
    bibleActions.selectVerse(direct.verse)
    useBibleStore.getState().setPendingNavigation({
      bookNumber: direct.d.book_number,
      chapter: direct.d.chapter,
      verse: direct.d.verse,
    })
    const { autoTake, confidenceThreshold } = useSettingsStore.getState()
    // Auto-publish only what the backend marked auto-queueable — parity with
    // the song handler; a lowered threshold slider must not let a
    // suggestion-band hit self-publish.
    if (autoTake && direct.d.auto_queued && direct.d.confidence >= confidenceThreshold) {
      scheduleActions.commitLive()
    }
  }

  // Auto-add high-confidence detections to the schedule (with resolved text).
  for (const { d, verse } of resolved) {
    const schedule = useScheduleStore.getState()
    if (
      !d.is_chapter_only &&
      d.source === "direct" &&
      schedule.updateEarlyRef(d.book_number, d.chapter, d.verse, d.verse_ref, verse.text)
    ) {
      continue
    }
    if (!d.auto_queued) continue

    // Chapter-only: match by book+chapter (any verse) to avoid re-adding
    // "Mark 1:1" when "Mark 1:2" already exists from a refinement cycle.
    const dupIdx = d.is_chapter_only
      ? schedule.items.findIndex(
          (i) =>
            i.kind === "scripture" &&
            i.verses[0]?.book_number === d.book_number &&
            i.verses[0]?.chapter === d.chapter,
        )
      : schedule.findDuplicateScripture(d.book_number, d.chapter, d.verse)
    if (dupIdx !== -1) {
      const existing = schedule.items[dupIdx]
      schedule.flashItem(existing.id)
      if (!d.is_chapter_only) schedule.setActiveItem(existing.id)
      continue
    }
    schedule.addScripture([verse], d.verse_ref, {
      source: d.source === "direct" ? "ai-direct" : "ai-semantic",
      confidence: d.confidence,
      isChapterOnly: d.is_chapter_only,
    })
  }
}

/**
 * Resolve a detection's full song (with sections) from the DB. Detections carry
 * only metadata (title/number/collection), so fetch the stanzas before
 * staging/queuing — otherwise the output has nothing to render.
 */
async function resolveDetectionSong(d: SongDetectionResult): Promise<Song | null> {
  try {
    return await invoke<Song | null>("get_song", { hymnal: d.hymnalSlug, id: d.songId })
  } catch {
    return null
  }
}

/** Handle a song-detection batch: stage the top hit to Preview and auto-queue. */
async function handleSongDetections(detections: SongDetectionResult[]): Promise<void> {
  if (detections.length === 0) return

  // The backend builds the array, but sort defensively so the top hit is the
  // highest-confidence one and stages into Preview.
  const sorted = [...detections].sort((a, b) => b.confidence - a.confidence)

  // Resolve only the songs we act on: the top hit plus any auto-queued ones.
  const needed = sorted.filter((d, i) => i === 0 || d.autoQueued)
  const resolved = new Map<string, Song>()
  await Promise.all(
    needed.map(async (d) => {
      const song = await resolveDetectionSong(d)
      if (song) resolved.set(`${d.hymnalSlug}:${d.songId}`, song)
    }),
  )

  // Stage the top hit into Preview (and auto-take if hands-off mode is on).
  const top = sorted[0]
  const topSong = resolved.get(`${top.hymnalSlug}:${top.songId}`)
  if (topSong) {
    scheduleActions.cueSong(topSong, 0)
    const { autoTake, confidenceThreshold } = useSettingsStore.getState()
    // Auto-publish only what the backend marked auto-queueable (numbers and
    // exact-cued titles) — a lowered threshold slider must not let a
    // suggestion-band title self-publish.
    if (autoTake && top.autoQueued && top.confidence >= confidenceThreshold) {
      scheduleActions.commitLive()
    }
  }

  // Auto-add high-confidence detections to the schedule (with resolved stanzas).
  for (const d of sorted) {
    if (!d.autoQueued) continue
    const song = resolved.get(`${d.hymnalSlug}:${d.songId}`)
    if (!song) continue

    const schedule = useScheduleStore.getState()
    const existing = schedule.items.find(
      (i) =>
        i.kind === "song" &&
        i.songId === d.songId &&
        (i.hymnalSlug ?? "sda") === d.hymnalSlug,
    )
    if (existing) {
      schedule.flashItem(existing.id)
      schedule.setActiveItem(existing.id)
      continue
    }
    schedule.addSong(song, { source: "ai-direct", confidence: d.confidence })
  }
}

/**
 * Leaf component that subscribes to the audio level only. Isolated so the
 * high-frequency `audio_level` tick (many times per second during recording)
 * does NOT re-render the transcript list, connection dot, or button subtree.
 */
function AudioLevelMeter() {
  const rms = useAudioStore((s) => s.level.rms)
  return <LevelMeter level={rms} bars={6} />
}

/**
 * Leaf component that subscribes to `currentPartial`. Partials update per audio tick.
 */
function LivePartialLine({ scrollRef }: { scrollRef: RefObject<HTMLDivElement | null> }) {
  const currentPartial = useTranscriptStore((s) => s.currentPartial)

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [currentPartial, scrollRef])

  if (!currentPartial) return null

  return (
    <p className="border-l-2 border-primary pl-2 text-base leading-relaxed text-foreground">
      {currentPartial}
      <span className="ml-1 inline-block size-1.5 animate-pulse rounded-full bg-primary align-middle" />
    </p>
  )
}

export function TranscriptPanel() {
  const [showKeyPrompt, setShowKeyPrompt] = useState(false)
  const onMissingApiKey = useCallback(() => setShowKeyPrompt(true), [])
  const [showSummaryKeyPrompt, setShowSummaryKeyPrompt] = useState(false)
  const onMissingSummaryKey = useCallback(() => setShowSummaryKeyPrompt(true), [])
  const sermon = useSermonSummary({ onMissingApiKey: onMissingSummaryKey })
  const {
    segments,
    isTranscribing,
    connectionStatus,
    startTranscription,
    stopTranscription,
  } = useTranscription({ onMissingApiKey })

  // Sermon mode: ONE click = listen + transcribe + summarize. If the toggle
  // itself started the transcription, turning it off stops listening too; a
  // transcription the operator started manually is left running.
  const sermonStartedListening = useRef(false)
  const onSermonToggle = useCallback(() => {
    const { enabled, setEnabled } = useSermonSummaryStore.getState()
    if (!enabled) {
      setEnabled(true)
      if (!useTranscriptStore.getState().isTranscribing) {
        sermonStartedListening.current = true
        void startTranscription()
      }
    } else {
      setEnabled(false)
      if (
        sermonStartedListening.current &&
        useTranscriptStore.getState().isTranscribing
      ) {
        void stopTranscription()
      }
      sermonStartedListening.current = false
    }
  }, [startTranscription, stopTranscription])
  const hasPartial = useTranscriptStore((s) => s.currentPartial.length > 0)
  const scrollRef = useRef<HTMLDivElement>(null)

  useTauriEvent<{ rms: number; peak: number }>("audio_level", (payload) => {
    useAudioStore.getState().setLevel(payload)
  })

  // Listen for voice translation commands: "read in NIV", "switch to ESV"
  useTauriEvent<{ abbreviation: string; translation_id: number }>(
    "translation_command",
    (data) => {
      useBibleStore.getState().setActiveTranslation(data.translation_id)
      console.log(`[VOICE] Translation switched to ${data.abbreviation}`)
    }
  )

  // Listen for detection results from the backend (batch replaces previous detections)
  useTauriEvent<DetectionResult[]>("verse_detections", (detections) => {
    useDetectionStore.getState().addDetections(detections)
    void handleDetections(detections)
  })

  // Listen for live song/hymn detections (mirrors the verse-detection bridge).
  useTauriEvent<SongDetectionResult[]>("song_detections", (detections) => {
    useSongDetectionStore.getState().addSongDetections(detections)
    void handleSongDetections(detections)
  })

  // Reading mode navigation: auto-navigate book panel when reading mode
  // advances to a new verse (chapter commands, verse commands, text matching).
  // Does NOT add to queue — only direct/quote/vector feed the queue.
  useTauriEvent<ReadingAdvance>("reading_mode_verse", (advance) => {
    if (advance.book_number > 0) {
      bibleActions.selectVerse({
        id: 0,
        translation_id: useBibleStore.getState().activeTranslationId,
        book_number: advance.book_number,
        book_name: advance.book_name,
        book_abbreviation: "",
        chapter: advance.chapter,
        verse: advance.verse,
        text: advance.verse_text,
      })
      useBibleStore.getState().setPendingNavigation({
        bookNumber: advance.book_number,
        chapter: advance.chapter,
        verse: advance.verse,
      })
      // In hands-off mode, reading-mode advances also auto-publish to Live.
      if (useSettingsStore.getState().autoTake) {
        scheduleActions.commitLive()
      }
    }
  })

  // Auto-scroll on segment additions. Partial-driven scrolling lives in
  // LivePartialLine so the panel doesn't re-render per audio tick.
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [segments])

  return (
    <div
      data-slot="transcript-panel"
      className="flex flex-col overflow-hidden rounded-lg border border-border bg-card"
    >
      <PanelHeader
        title="Live transcript"
        icon={<MicIcon className="size-3" />}
      >
        <div className="flex items-end gap-2 pb-px">
          <Button
            variant={sermon.enabled ? "secondary" : "ghost"}
            size="sm"
            className="h-5 gap-1 px-1.5 text-[0.625rem] font-medium"
            onClick={onSermonToggle}
            aria-pressed={sermon.enabled}
            title="Sermon mode — listen, transcribe and summarize"
          >
            <SparklesIcon className="size-3" />
            Sermon
          </Button>
          {isTranscribing && (
            <span
              className={`mb-1 size-1.5 rounded-full ${
                connectionStatus === "connected"
                  ? "bg-emerald-500"
                  : connectionStatus === "connecting"
                    ? "animate-pulse bg-amber-500"
                    : connectionStatus === "error"
                      ? "bg-red-500"
                      : "bg-muted-foreground/40"
              }`}
              title={connectionStatus}
            />
          )}
          <AudioLevelMeter />
        </div>
      </PanelHeader>

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-2 p-3">
          {/* Faded top gradient */}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-linear-to-b from-card to-transparent" />

          {segments.length === 0 && !hasPartial && !isTranscribing && (
            <p className="text-sm text-muted-foreground">
              Click "Start transcribing" to begin
            </p>
          )}

          {/* Final segments — recent ones brighter, older ones fade */}
          {segments.map((seg, idx) => {
            const distFromEnd = segments.length - 1 - idx
            const opacity =
              distFromEnd === 0
                ? "text-foreground/80"
                : distFromEnd === 1
                  ? "text-foreground/60"
                  : distFromEnd <= 3
                    ? "text-foreground/40"
                    : "text-foreground/25"
            return (
              <p
                key={seg.id}
                className={`text-sm leading-relaxed transition-colors duration-300 ${opacity}`}
              >
                {seg.text}
              </p>
            )
          })}

          {/* Partial (in-progress) text rendered by leaf subscriber */}
          <LivePartialLine scrollRef={scrollRef} />
        </div>
      </div>

      {sermon.enabled && (
        <div className="shrink-0 border-t border-border">
          <div className="flex items-center gap-2 px-3 pt-2">
            <SparklesIcon className="size-3 text-primary" />
            <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-muted-foreground">
              Sermon summary
            </span>
            <span className="flex-1 truncate text-[0.625rem] text-muted-foreground">
              {sermon.status === "updating"
                ? "updating…"
                : sermon.lastUpdatedAt
                  ? `updated ${formatAgo(sermon.lastUpdatedAt)} · ${sermon.wordsHeard.toLocaleString()} words heard`
                  : sermon.wordsHeard > 0
                    ? `${sermon.wordsHeard.toLocaleString()} words heard`
                    : isTranscribing
                      ? "listening…"
                      : "not listening"}
            </span>
            {sermon.status === "error" && (
              <span className="text-[0.625rem] text-destructive">failed — will retry</span>
            )}
          </div>
          {sermon.paragraphs.length > 0 && (
            <div className="max-h-48 overflow-y-auto px-3 py-2">
              <div className="flex flex-col gap-2">
                {sermon.paragraphs.map((para, i) => (
                  <p key={i} className="text-xs leading-relaxed text-foreground/80">
                    {para}
                  </p>
                ))}
              </div>
            </div>
          )}
          <div className="flex gap-2 px-3 pb-2 pt-1">
            <Button variant="outline" size="sm" className="h-6 text-xs"
              onClick={sermon.refreshNow} disabled={sermon.status === "updating"}>
              <RefreshCwIcon className={cn("size-3", sermon.status === "updating" && "animate-spin")} />
              Refresh
            </Button>
            <Button variant="outline" size="sm" className="h-6 text-xs"
              onClick={sermon.present} disabled={sermon.paragraphs.length === 0}>
              <MonitorUpIcon className="size-3" />
              Present
            </Button>
          </div>
        </div>
      )}

      {/* Bottom control */}
      <div className="flex gap-2 border-t border-border px-3 py-2">
        {isTranscribing ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={stopTranscription}
          >
            <MicOffIcon className="size-3" />
            Stop transcribing
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={startTranscription}>
              <MicIcon className="size-3" />
            Start transcribing
          </Button>
        )}
      </div>

      <ApiKeyPrompt
        open={showKeyPrompt}
        onOpenChange={setShowKeyPrompt}
        service="Deepgram"
        description="Live transcription needs a Deepgram API key. Add it in settings so the app can start listening."
      />
      <ApiKeyPrompt
        open={showSummaryKeyPrompt}
        onOpenChange={setShowSummaryKeyPrompt}
        service="OpenRouter"
        settingsSection="api-keys"
        description="AI sermon summaries need an OpenRouter API key. Add it in settings to generate summaries."
      />
    </div>
  )
}
