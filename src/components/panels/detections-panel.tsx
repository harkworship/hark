import { invoke } from "@tauri-apps/api/core"
import { PanelHeader } from "@/components/ui/panel-header"
import { ConfidenceDot } from "@/components/ui/confidence-dot"
import { Button } from "@/components/ui/button"
import { MusicIcon, PlayIcon, PlusIcon } from "lucide-react"
import { useDetection, detectionActions } from "@/hooks/use-detection"
import { bibleActions } from "@/hooks/use-bible"
import {
  useScheduleStore,
  useBibleStore,
  useSongDetectionStore,
  scheduleActions,
} from "@/stores"
import type { DetectionResult, Song, SongDetectionResult, Verse } from "@/types"

const SOURCE_COLORS: Record<string, { bg: string; text: string; label: string }> = {
  direct: { bg: "bg-green-500/15", text: "text-green-600", label: "Direct" },
  quote: { bg: "bg-teal-500/15", text: "text-teal-400", label: "Quote" },
  vector: { bg: "bg-indigo-500/15", text: "text-indigo-300", label: "Vector" },
  "hymn-number": { bg: "bg-amber-500/15", text: "text-amber-600", label: "Number" },
  title: { bg: "bg-indigo-500/15", text: "text-indigo-300", label: "Title" },
}

function SourceBadge({ source }: { source: string }) {
  const style = SOURCE_COLORS[source] ?? { bg: "bg-muted", text: "text-muted-foreground", label: source }
  return (
    <span className={`rounded px-1.5 py-0.5 text-[0.5625rem] font-medium uppercase tracking-wider ${style.bg} ${style.text}`}>
      {style.label}
    </span>
  )
}

function DetectionCard({ detection }: { detection: DetectionResult }) {
  // "Present" sends the detected verse straight to Live (cue + Take in one step).
  // Detections can carry empty/partial `verse_text` (especially direct hits), so
  // fetch the full verse from the DB first — otherwise the output renders just
  // the verse number with no words.
  const handlePresent = async () => {
    const translationId = useBibleStore.getState().activeTranslationId
    let verse: Verse = {
      id: 0,
      translation_id: translationId,
      book_number: detection.book_number,
      book_name: detection.book_name,
      book_abbreviation: "",
      chapter: detection.chapter,
      verse: detection.verse,
      text: detection.verse_text,
    }
    try {
      const full = await invoke<Verse | null>("get_verse", {
        translationId,
        bookNumber: detection.book_number,
        chapter: detection.chapter,
        verse: detection.verse,
      })
      if (full?.text) verse = full
    } catch {
      /* fall back to the detection's own text */
    }

    bibleActions.selectVerse(verse)
    if (detection.book_number > 0) {
      bibleActions.navigateToVerse(
        detection.book_number,
        detection.chapter,
        detection.verse
      )
    }
    scheduleActions.commitLive()
  }

  return (
    <div
      className="border-b border-border p-3 last:border-0"
      onDoubleClick={handlePresent}
    >
      <div className="flex items-center gap-2">
        <ConfidenceDot confidence={detection.confidence} />
        <SourceBadge source={detection.source} />
        <span className="text-sm font-semibold text-foreground">
          {detection.verse_ref}
        </span>
      </div>

      {detection.verse_text && (
        <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-muted-foreground">
          {detection.verse_text}
        </p>
      )}

      <div className="mt-2 flex gap-2">
        <Button size="sm" className="gap-1" onClick={handlePresent}>
          <PlayIcon className="size-3" />
          Present
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="gap-1"
          onClick={() => {
            useScheduleStore.getState().addScripture(
              [{
                id: 0,
                translation_id: useBibleStore.getState().activeTranslationId,
                book_number: detection.book_number,
                book_name: detection.book_name,
                book_abbreviation: "",
                chapter: detection.chapter,
                verse: detection.verse,
                text: detection.verse_text,
              }],
              detection.verse_ref,
              {
                source: detection.source === "direct" ? "ai-direct" : "ai-semantic",
                confidence: detection.confidence,
              },
            )
          }}
        >
          <PlusIcon className="size-3" />
          Schedule
        </Button>
      </div>
    </div>
  )
}

function SongDetectionCard({ detection }: { detection: SongDetectionResult }) {
  // Detections carry only metadata (no stanzas), so fetch the full song before
  // staging/queuing — otherwise the output has nothing to render.
  const resolveSong = async (): Promise<Song | null> => {
    try {
      return await invoke<Song | null>("get_song", {
        hymnal: detection.hymnalSlug,
        id: detection.songId,
      })
    } catch {
      return null
    }
  }

  // "Present" cues the song's first stanza and Takes it live in one step.
  const handlePresent = async () => {
    const song = await resolveSong()
    if (!song) return
    scheduleActions.cueSong(song, 0)
    scheduleActions.commitLive()
  }

  const handleSchedule = async () => {
    const song = await resolveSong()
    if (!song) return
    useScheduleStore.getState().addSong(song, {
      source: "ai-direct",
      confidence: detection.confidence,
    })
  }

  const primary =
    detection.number != null ? `#${detection.number} · ${detection.title}` : detection.title

  return (
    <div
      className="border-b border-border p-3 last:border-0"
      onDoubleClick={handlePresent}
    >
      <div className="flex items-center gap-2">
        <ConfidenceDot confidence={detection.confidence} />
        <MusicIcon className="size-3 text-muted-foreground" />
        <SourceBadge source={detection.source} />
        <span className="text-sm font-semibold text-foreground">{primary}</span>
      </div>

      <p className="mt-1 text-xs text-muted-foreground">
        {detection.collection} · {Math.round(detection.confidence * 100)}%
      </p>

      <div className="mt-2 flex gap-2">
        <Button size="sm" className="gap-1" onClick={handlePresent}>
          <PlayIcon className="size-3" />
          Present
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="gap-1"
          onClick={handleSchedule}
        >
          <PlusIcon className="size-3" />
          Schedule
        </Button>
      </div>
    </div>
  )
}

export function DetectionsPanel() {
  const { detections } = useDetection()
  const songDetections = useSongDetectionStore((s) => s.songDetections)

  return (
    <div
      data-slot="detections-panel"
      className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card"
    >
      <PanelHeader title="AI detections">
        <button
          onClick={() => {
            detectionActions.clearDetections()
            useSongDetectionStore.getState().clearSongDetections()
          }}
          className="text-[0.625rem] text-muted-foreground transition-colors hover:text-foreground"
        >
          Clear all
        </button>
      </PanelHeader>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-0">
          {detections.length === 0 && songDetections.length === 0 && (
            <p className="p-4 text-center text-xs text-muted-foreground">
              Verse and song detections will appear here during transcription
            </p>
          )}
          {songDetections.map((detection) => (
            <SongDetectionCard
              key={`${detection.hymnalSlug}:${detection.songId}`}
              detection={detection}
            />
          ))}
          {detections.map((detection, i) => (
            <DetectionCard key={`${detection.verse_ref}-${i}`} detection={detection} />
          ))}
        </div>
      </div>
    </div>
  )
}
