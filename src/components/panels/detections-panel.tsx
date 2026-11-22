import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { PanelHeader, PieceMenu, PIECE_CARD } from "@/components/ui/panel-header"
import { ConfidenceDot } from "@/components/ui/confidence-dot"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { ArrowUpRightIcon, BookOpenIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useDetection, detectionActions } from "@/hooks/use-detection"
import { bibleActions } from "@/hooks/use-bible"
import {
  useScheduleStore,
  useBibleStore,
  useBroadcastStore,
  useDetectionStore,
  useSongDetectionStore,
  scheduleActions,
  programShows,
} from "@/stores"
import type { DetectionResult, Song, SongDetectionResult, Verse } from "@/types"

/**
 * When each detection arrived. The detection stores keep no time, and a row
 * needs "Just now" or the clock time it was heard. Rows are the same objects
 * from one list to the next, so identity is the key. This runs from the
 * module, not the panel, so a desk without this piece still stamps them.
 */
const heardAt = new WeakMap<object, number>()
function stamp(list: readonly object[]) {
  const now = Date.now()
  for (const d of list) if (!heardAt.has(d)) heardAt.set(d, now)
}
stamp(useDetectionStore.getState().detections)
stamp(useSongDetectionStore.getState().songDetections)
useDetectionStore.subscribe((s) => stamp(s.detections))
useSongDetectionStore.subscribe((s) => stamp(s.songDetections))

/** The rows that have been on air this session, by their key. A shown row stays "Shown". */
const useShown = create<{ keys: ReadonlySet<string> }>(() => ({ keys: new Set() }))
function markShown(key: string) {
  useShown.setState((s) => ({ keys: new Set(s.keys).add(key) }))
}
const verseKey = (d: DetectionResult) => `v:${d.verse_ref}`
const songKey = (d: SongDetectionResult) => `s:${d.hymnalSlug}:${d.songId}`

/** "Just now" for the first minute, then the clock time. */
function whenLabel(at: number, now: number): { text: string; fresh: boolean } {
  if (now - at < 60_000) return { text: "Just now", fresh: true }
  return {
    text: new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
    fresh: false,
  }
}

/** A clock that ticks every 20 s, so "Just now" gives way to the time. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000)
    return () => clearInterval(t)
  }, [])
  return now
}

/** The scripture or hymn Program is showing right now, or null. */
function useOnAir() {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const gapSlideId = useScheduleStore((s) => (s.liveGap ? s.liveSlideId : null))
  const shows = useBroadcastStore((s) => programShows(s, liveItem, liveSlideIndex, gapSlideId))
  return shows ? liveItem : null
}

// Whatever goes on air counts as shown, whether it came from this list or not.
useScheduleStore.subscribe((s, prev) => {
  const item = s.liveItem
  if (!item || item === prev.liveItem) return
  if (item.kind === "scripture") markShown(`v:${item.reference}`)
  if (item.kind === "song") markShown(`s:${item.hymnalSlug ?? "sda"}:${item.songId}`)
})

/**
 * The row's right side: a Dark Show pill, the red On air tag, or a borderless
 * "Shown" label that shows the row again.
 */
function Status({
  onAir,
  shown,
  onShow,
  name,
}: {
  onAir: boolean
  shown: boolean
  onShow: () => void
  name: string
}) {
  if (onAir) return <Badge variant="live">On air</Badge>
  // Shown reads as a status in the Figma, but the row can still go on air again.
  if (shown)
    return (
      <Button
        variant="ghost"
        size="sm"
        className="text-text-2"
        onClick={onShow}
        title={`Show ${name} again`}
      >
        Shown
      </Button>
    )
  return (
    <Button variant="secondary" size="sm" onClick={onShow} aria-label={`Show ${name}`}>
      <ArrowUpRightIcon />
      Show
    </Button>
  )
}

/**
 * The inset card all heard rows share: the reference, its status, the words,
 * then when it was heard.
 */
function HeardRow({
  title,
  status,
  body,
  meta,
  fresh,
  confidence,
  onDoubleClick,
  onSchedule,
}: {
  title: string
  status: React.ReactNode
  body?: string
  meta: string
  fresh: boolean
  confidence: number
  onDoubleClick: () => void
  onSchedule: () => void
}) {
  return (
    <div
      data-slot="heard-row"
      className="flex flex-col gap-1 rounded-chip bg-inset p-3"
      onDoubleClick={onDoubleClick}
    >
      <div className="flex min-h-8 items-center justify-between gap-2">
        <span className="min-w-0 truncate font-display text-xl leading-[1.1] font-medium text-text">
          {title}
        </span>
        {status}
      </div>
      {body && <p className="line-clamp-3 text-base leading-[1.45] text-text-2">{body}</p>}
      <div className="flex items-center justify-between gap-2">
        <span
          className={`flex min-w-0 items-center gap-1.5 truncate text-compact ${
            fresh ? "text-hear" : "text-text-2"
          }`}
        >
          <ConfidenceDot
            confidence={confidence}
            size="sm"
            title={`Confidence ${Math.round(confidence * 100)}%`}
          />
          {meta}
        </span>
        <Button
          variant="secondary"
          size="icon-xs"
          aria-label={`Add ${title} to the schedule`}
          title="Add to schedule"
          onClick={onSchedule}
        >
          <PlusIcon />
        </Button>
      </div>
    </div>
  )
}

function DetectionCard({
  detection,
  now,
  live,
}: {
  detection: DetectionResult
  now: number
  live: ReturnType<typeof useOnAir>
}) {
  const shown = useShown((s) => s.keys.has(verseKey(detection)))
  const translation = useBibleStore(
    (s) => s.translations.find((t) => t.id === detection.translation_id)?.abbreviation,
  )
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

    markShown(verseKey(detection))
    bibleActions.selectVerse(verse)
    scheduleActions.commitLive()
  }

  const schedule = () =>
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

  const when = whenLabel(heardAt.get(detection) ?? now, now)
  // A plain verse needs no label. A quote or a guess from the meaning does.
  const kind =
    detection.source === "quote" ? "Quote" : detection.source === "vector" ? "Match" : null
  const meta = [when.text, translation, kind].filter(Boolean).join(" · ")
  const onAir = !!live && live.kind === "scripture" && live.reference === detection.verse_ref

  return (
    <HeardRow
      title={detection.verse_ref}
      status={
        <Status
          onAir={onAir}
          shown={shown}
          name={detection.verse_ref}
          onShow={() => void handlePresent()}
        />
      }
      body={detection.verse_text || undefined}
      meta={meta}
      fresh={when.fresh}
      confidence={detection.confidence}
      onDoubleClick={() => void handlePresent()}
      onSchedule={schedule}
    />
  )
}

function SongDetectionCard({
  detection,
  now,
  live,
}: {
  detection: SongDetectionResult
  now: number
  live: ReturnType<typeof useOnAir>
}) {
  const shown = useShown((s) => s.keys.has(songKey(detection)))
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
    markShown(songKey(detection))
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

  // "Hymn 250", with the title under it where the verse words would go.
  const title = detection.number != null ? `Hymn ${detection.number}` : detection.title
  const when = whenLabel(heardAt.get(detection) ?? now, now)
  const onAir =
    !!live &&
    live.kind === "song" &&
    live.songId === detection.songId &&
    (live.hymnalSlug ?? "sda") === detection.hymnalSlug

  return (
    <HeardRow
      title={title}
      status={
        <Status onAir={onAir} shown={shown} name={title} onShow={() => void handlePresent()} />
      }
      body={detection.number != null ? detection.title : undefined}
      meta={`${when.text} · ${detection.collection}`}
      fresh={when.fresh}
      confidence={detection.confidence}
      onDoubleClick={() => void handlePresent()}
      onSchedule={() => void handleSchedule()}
    />
  )
}

export function DetectionsPanel() {
  const { detections } = useDetection()
  const songDetections = useSongDetectionStore((s) => s.songDetections)
  const now = useNow()
  const live = useOnAir()
  const empty = detections.length === 0 && songDetections.length === 0

  return (
    <div data-slot="detections-panel" className={`${PIECE_CARD} h-full`}>
      <PanelHeader title="Heard today">
        <PieceMenu label="Heard today options">
          <DropdownMenuItem
            disabled={empty}
            onSelect={() => {
              detectionActions.clearDetections()
              useSongDetectionStore.getState().clearSongDetections()
            }}
          >
            <Trash2Icon />
            Clear all
          </DropdownMenuItem>
        </PieceMenu>
      </PanelHeader>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex h-full flex-col gap-2.5 px-2.5 pb-3">
          {empty && (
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
              now={now}
              live={live}
            />
          ))}
          {detections.map((detection, i) => (
            <DetectionCard
              key={`${detection.verse_ref}-${i}`}
              detection={detection}
              now={now}
              live={live}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
