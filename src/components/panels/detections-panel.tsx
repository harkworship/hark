import { invoke } from "@tauri-apps/api/core"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { ConfidenceDot } from "@/components/ui/confidence-dot"
import { Button } from "@/components/ui/button"
import { BookOpenIcon, MusicIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useDetection, detectionActions } from "@/hooks/use-detection"
import { bibleActions } from "@/hooks/use-bible"
import { useScheduleStore, useBibleStore, useSongDetectionStore, scheduleActions } from "@/stores"
import { cn } from "@/lib/utils"
import type { DetectionResult, Song, SongDetectionResult, Verse } from "@/types"

const SOURCE_COLORS: Record<string, { bg: string; text: string; label: string }> = {
  direct: { bg: "bg-hear/15", text: "text-hear", label: "Direct" },
  quote: { bg: "bg-hear/15", text: "text-hear", label: "Quote" },
  vector: { bg: "bg-wash", text: "text-text-2", label: "Vector" },
  "hymn-number": { bg: "bg-wash", text: "text-text-2", label: "Number" },
  title: { bg: "bg-wash", text: "text-text-2", label: "Title" },
}

function SourceBadge({ source }: { source: string }) {
  const style = SOURCE_COLORS[source] ?? {
    bg: "bg-control",
    text: "text-text-3",
    label: source,
  }
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-2xs font-medium tracking-wider uppercase ${style.bg} ${style.text}`}
    >
      {style.label}
    </span>
  )
}

function DetectionCard({ detection }: { detection: DetectionResult }) {
  // Present cues the detected verse and takes it live in one step. A detection's
  // `verse_text` can be empty or partial, often on direct hits, so fetch the full
  // verse first. Otherwise the output shows a verse number with no words.
  const handlePresent = async () => {
    const translationId = useBibleStore.getState().activeTranslationId
    let verse: Verse = {
      id: 0,
      translation_id: detection.translation_id,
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
    scheduleActions.commitLive()
  }

  return (
    <div className="border-b border-hairline p-3 last:border-0" onDoubleClick={handlePresent}>
      <div className="flex items-center gap-2">
        <ConfidenceDot confidence={detection.confidence} />
        <SourceBadge source={detection.source} />
        <span className="text-sm font-semibold text-text">{detection.verse_ref}</span>
      </div>

      {detection.verse_text && (
        <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-text-3">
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
              [
                {
                  id: 0,
                  translation_id: detection.translation_id,
                  book_number: detection.book_number,
                  book_name: detection.book_name,
                  book_abbreviation: "",
                  chapter: detection.chapter,
                  verse: detection.verse,
                  text: detection.verse_text,
                },
              ],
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
  // Detections only carry metadata, so fetch the full song with its stanzas
  // before staging or queuing it.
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

  // Present cues the song's first stanza and takes it live in one step.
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
    <div className="border-b border-hairline p-3 last:border-0" onDoubleClick={handlePresent}>
      <div className="flex items-center gap-2">
        <ConfidenceDot confidence={detection.confidence} />
        <MusicIcon className="size-3 text-text-3" />
        <SourceBadge source={detection.source} />
        <span className="text-sm font-semibold text-text">{primary}</span>
      </div>

      <p className="mt-1 text-xs text-text-3">
        {detection.collection} · {Math.round(detection.confidence * 100)}%
      </p>

      <div className="mt-2 flex gap-2">
        <Button size="sm" className="gap-1" onClick={handlePresent}>
          <PlayIcon className="size-3" />
          Present
        </Button>
        <Button variant="outline" size="sm" className="gap-1" onClick={handleSchedule}>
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
    <div data-slot="detections-panel" className={cn(PIECE_SHELL, "h-full")}>
      <PanelHeader
        title="Heard today"
        menu={
          <DropdownMenuItem
            disabled={detections.length === 0 && songDetections.length === 0}
            onSelect={() => {
              detectionActions.clearDetections()
              useSongDetectionStore.getState().clearSongDetections()
            }}
          >
            <Trash2Icon />
            Clear heard today
          </DropdownMenuItem>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex h-full flex-col gap-0">
          {detections.length === 0 && songDetections.length === 0 && (
            <EmptyState
              icon={BookOpenIcon}
              title="No verses yet"
              detail="Verses Hark hears are listed here, ready to show."
            />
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
