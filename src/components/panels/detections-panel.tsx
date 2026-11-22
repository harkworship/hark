import { useCallback, useEffect, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { StudioContextMenu, type MenuSpec } from "@/components/studio/shell"
import { ArrowUpRightIcon, BookOpenIcon, ListPlusIcon, Trash2Icon, XIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useDetection, detectionActions } from "@/hooks/use-detection"
import { bibleActions } from "@/hooks/use-bible"
import {
  useBroadcastStore,
  useBibleStore,
  useDetectionStore,
  useScheduleStore,
  useSongDetectionStore,
  scheduleActions,
} from "@/stores"
import { keyOf as songKey } from "@/stores/song-detection-store"
import { cn } from "@/lib/utils"
import type { DetectionResult, Song, SongDetectionResult, Verse, VerseRenderData } from "@/types"

const SOURCE_LABEL: Record<string, string> = {
  direct: "Said outright",
  quote: "Quoted",
  vector: "Close in meaning",
  "hymn-number": "Hymn number said",
  title: "Title said",
}

/** How Hark found it and how sure it is, for the tooltip and the row menu. */
function howHeard(source: string, confidence: number): string {
  return `${SOURCE_LABEL[source] ?? source} · ${Math.round(confidence * 100)}% sure`
}

/** A verse reference with its translation cut off: "John 3:16 (KJV)" is "John 3:16". */
function bareRef(reference: string): string {
  return reference.replace(/\s*\([^()]*\)$/, "")
}

/** The listed verse or song that Program shows, as `v:<verse_ref>` or `s:<title>|<number>`. */
function programKey(program: VerseRenderData | null): string | null {
  if (!program) return null
  if (program.song) return `s:${program.song.title}|${program.song.number ?? ""}`
  return `v:${bareRef(program.reference)}`
}

function songMatches(d: SongDetectionResult, key: string | null): boolean {
  if (!key?.startsWith("s:")) return false
  const [title, number] = key.slice(2).split("|")
  return title === d.title && (number === "" || d.number == null || number === String(d.number))
}

// A verse or song from the list can go on air from anywhere: Show here, the
// schedule, search. Mark it shown whenever Program lands on it, even while
// this piece is off the desk.
useBroadcastStore.subscribe((s, prev) => {
  if (s.program === prev.program) return
  const key = programKey(s.program)
  if (!key) return
  if (key.startsWith("v:")) {
    const ref = key.slice(2)
    const verses = useDetectionStore.getState()
    if (verses.detections.some((d) => d.verse_ref === ref)) verses.markShown(ref)
    return
  }
  const songs = useSongDetectionStore.getState()
  for (const d of songs.songDetections) if (songMatches(d, key)) songs.markShown(songKey(d))
})

/** Time heard as "10:42", without AM or PM (Figma "Heard row"). */
function clock(at: number): string {
  return new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" })
    .formatToParts(at)
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim()
}

/** The newest row says "Just now" for this long after it was heard. */
const JUST_NOW_MS = 60_000

/** True while `at` is within {@link JUST_NOW_MS}, and flips once it is not. */
function useJustNow(at: number | undefined): boolean {
  // The `at` that has run out. A newer `at` is fresh again without a reset.
  const [staleAt, setStaleAt] = useState<number | undefined>(() =>
    at !== undefined && Date.now() - at >= JUST_NOW_MS ? at : undefined,
  )
  useEffect(() => {
    if (at === undefined) return
    const t = setTimeout(() => setStaleAt(at), at + JUST_NOW_MS - Date.now())
    return () => clearTimeout(t)
  }, [at])
  return at !== undefined && staleAt !== at
}

type RowState = "show" | "on-air" | "shown"

/**
 * A heard verse or song (Figma "Heard row"): the reference with Show, an On
 * air tag or a Shown tag, then the verse and when it was heard. Right click,
 * Shift F10 or the menu key open its menu, with Add to schedule and how Hark
 * heard it. Double click shows it, as before.
 */
function HeardRow({
  reference,
  text,
  meta,
  heardAt,
  newest,
  state,
  how,
  onShow,
  onSchedule,
  onRemove,
}: {
  reference: string
  text: string
  /** The translation or hymnal after the time. */
  meta: string
  heardAt: number | undefined
  newest: boolean
  state: RowState
  how: string
  onShow: () => void
  onSchedule: () => void
  onRemove: () => void
}) {
  const justNow = useJustNow(newest ? heardAt : undefined)
  const when = justNow ? "Just now" : heardAt !== undefined ? clock(heardAt) : null
  const spec: MenuSpec = [
    { label: "Show", icon: ArrowUpRightIcon, onSelect: onShow },
    { label: "Add to schedule", icon: ListPlusIcon, onSelect: onSchedule },
    "separator",
    { label: how, disabled: true },
    { label: "Remove from heard today", icon: XIcon, onSelect: onRemove },
  ]

  return (
    <StudioContextMenu spec={spec} title={reference}>
      <div
        data-slot="heard-row"
        data-heard={state}
        role="group"
        aria-label={reference}
        aria-description={`${how}. Shift F10 opens its menu.`}
        tabIndex={0}
        className="flex shrink-0 flex-col gap-1.5 rounded-md bg-inset p-3 outline-none focus-visible:shadow-focus"
        onDoubleClick={onShow}
      >
        <div className="flex h-10 items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate font-display text-xl leading-[1.1] font-medium text-text"
            title={`${reference} · ${how}`}
          >
            {reference}
          </span>
          {state === "on-air" ? (
            <Badge variant="live">On air</Badge>
          ) : state === "shown" ? (
            <Badge variant="outline">Shown</Badge>
          ) : (
            <Button variant="secondary" onClick={onShow} aria-label={`Show ${reference}`}>
              <ArrowUpRightIcon />
              Show
            </Button>
          )}
        </div>
        {text && (
          <p className="line-clamp-3 text-base leading-[1.45] tracking-[-0.005em] text-text-2">
            {text}
          </p>
        )}
        <p
          data-part="meta"
          className={cn(
            "text-sm leading-[1.4] tracking-[-0.005em]",
            justNow || (newest && when === null) ? "text-hear" : "text-text-2",
          )}
        >
          {[when, meta].filter(Boolean).join(" · ")}
        </p>
      </div>
    </StudioContextMenu>
  )
}

function useTranslationAbbr(translationId: number): string {
  return useBibleStore((s) => {
    const id = translationId || s.activeTranslationId
    return s.translations.find((t) => t.id === id)?.abbreviation ?? ""
  })
}

function DetectionRow({ detection, newest }: { detection: DetectionResult; newest: boolean }) {
  const heardAt = useDetectionStore((s) => s.heardAt[detection.verse_ref])
  const shown = useDetectionStore((s) => s.shownAt[detection.verse_ref] !== undefined)
  const onAir = useBroadcastStore((s) => programKey(s.program) === `v:${detection.verse_ref}`)
  const translation = useTranslationAbbr(detection.translation_id)

  // Show cues the detected verse and takes it live in one step. A detection's
  // `verse_text` can be empty or partial, often on direct hits, so fetch the full
  // verse first. Otherwise the output shows a verse number with no words.
  const handleShow = async () => {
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

  const handleSchedule = () => {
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
  }

  return (
    <HeardRow
      reference={detection.verse_ref}
      text={detection.verse_text}
      meta={translation}
      heardAt={heardAt}
      newest={newest}
      state={onAir ? "on-air" : shown ? "shown" : "show"}
      how={howHeard(detection.source, detection.confidence)}
      onShow={() => void handleShow()}
      onSchedule={handleSchedule}
      onRemove={() => detectionActions.removeDetection(detection.verse_ref)}
    />
  )
}

function SongDetectionRow({
  detection,
  newest,
}: {
  detection: SongDetectionResult
  newest: boolean
}) {
  const key = songKey(detection)
  const heardAt = useSongDetectionStore((s) => s.heardAt[key])
  const shown = useSongDetectionStore((s) => s.shownAt[key] !== undefined)
  const onAir = useBroadcastStore((s) => songMatches(detection, programKey(s.program)))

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

  // Show cues the song's first stanza and takes it live in one step.
  const handleShow = async () => {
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

  return (
    <HeardRow
      reference={
        detection.number != null ? `#${detection.number} · ${detection.title}` : detection.title
      }
      text=""
      meta={detection.collection}
      heardAt={heardAt}
      newest={newest}
      state={onAir ? "on-air" : shown ? "shown" : "show"}
      how={howHeard(detection.source, detection.confidence)}
      onShow={() => void handleShow()}
      onSchedule={() => void handleSchedule()}
      onRemove={() => useSongDetectionStore.getState().removeSongDetection(key)}
    />
  )
}

type Entry =
  | { kind: "verse"; key: string; at: number; detection: DetectionResult }
  | { kind: "song"; key: string; at: number; detection: SongDetectionResult }

/** Verses and songs together, newest heard first. Each list is already newest first. */
function useEntries(): Entry[] {
  const { detections } = useDetection()
  const verseAt = useDetectionStore((s) => s.heardAt)
  const songs = useSongDetectionStore((s) => s.songDetections)
  const songAt = useSongDetectionStore((s) => s.heardAt)
  const entries: Entry[] = [
    ...songs.map((d) => {
      const key = songKey(d)
      return { kind: "song" as const, key: `s:${key}`, at: songAt[key] ?? 0, detection: d }
    }),
    ...detections.map((d) => ({
      kind: "verse" as const,
      key: `v:${d.verse_ref}`,
      at: verseAt[d.verse_ref] ?? 0,
      detection: d,
    })),
  ]
  // Stable, so rows heard together keep their order.
  return entries.sort((a, b) => b.at - a.at)
}

/**
 * How many rows sit below the visible part of the list, kept up to date as
 * the list scrolls, resizes or changes.
 */
function useRowsBelow() {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [below, setBelow] = useState(0)

  const measure = useCallback(() => {
    const list = listRef.current
    if (!list) return
    const bottom = list.getBoundingClientRect().bottom
    let n = 0
    for (const row of list.querySelectorAll<HTMLElement>('[data-slot="heard-row"]')) {
      if (row.getBoundingClientRect().bottom > bottom + 1) n++
    }
    setBelow(n)
  }, [])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const frame = requestAnimationFrame(measure)
    list.addEventListener("scroll", measure, { passive: true })
    // Rows come and go, and a row grows when its tag changes.
    const mo = new MutationObserver(measure)
    mo.observe(list, { childList: true, subtree: true })
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
    ro?.observe(list)
    return () => {
      cancelAnimationFrame(frame)
      list.removeEventListener("scroll", measure)
      mo.disconnect()
      ro?.disconnect()
    }
  }, [measure])

  /** Bring the first row that is out of view to the top of the list. */
  const seeMore = () => {
    const list = listRef.current
    if (!list) return
    const bottom = list.getBoundingClientRect().bottom
    const next = Array.from(list.querySelectorAll<HTMLElement>('[data-slot="heard-row"]')).find(
      (row) => row.getBoundingClientRect().bottom > bottom + 1,
    )
    next?.scrollIntoView({ block: "start", behavior: "smooth" })
    next?.focus({ preventScroll: true })
  }

  return { listRef, below, seeMore }
}

export function DetectionsPanel() {
  const entries = useEntries()
  const { listRef, below, seeMore } = useRowsBelow()

  return (
    <div data-slot="detections-panel" className={cn(PIECE_SHELL, "h-full")}>
      <PanelHeader
        title="Heard today"
        menu={
          <DropdownMenuItem
            disabled={entries.length === 0}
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

      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex min-h-full flex-col gap-2">
            {entries.length === 0 && (
              <EmptyState
                icon={BookOpenIcon}
                title="No verses yet"
                detail="Verses Hark hears are listed here, ready to show."
              />
            )}
            {entries.map((e, i) =>
              e.kind === "song" ? (
                <SongDetectionRow key={e.key} detection={e.detection} newest={i === 0} />
              ) : (
                <DetectionRow key={e.key} detection={e.detection} newest={i === 0} />
              ),
            )}
          </div>
        </div>

        {below > 0 && (
          <div data-part="footer" className="flex h-10 shrink-0 items-center gap-2 pl-3">
            <span className="min-w-0 flex-1 truncate text-sm leading-[1.4] tracking-[-0.005em] text-text-2">
              {below} earlier · scroll for more
            </span>
            <Button variant="secondary" onClick={seeMore} title="Scroll to the earlier ones">
              See all
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
