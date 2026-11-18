import { invoke } from "@tauri-apps/api/core"
import { bibleActions } from "@/hooks/use-bible"
import { useBibleStore } from "@/stores/bible-store"
import { useDetectionStore } from "@/stores/detection-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult, ReadingAdvance, Song, SongDetectionResult, Verse } from "@/types"
import { all, on } from "./tauri"
import { transcription } from "./transcription"

/**
 * Counts batches that can stage something as they arrive. Lookups finish out
 * of order, so a batch may stage, take or change the active item only while
 * it is still the newest one heard. An older batch that finishes late still
 * gets queued. Semantic-only batches never stage, so they do not count and
 * cannot cancel a direct hit whose lookup is still in flight.
 */
let heard = 0

/**
 * Detections can carry empty or partial `verse_text`, direct hits most of all.
 * Load the full verse before staging or queuing it, or the output shows only
 * the verse number.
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

/** A direct hit on a real verse: the only kind of detection that goes to Preview. */
function isStageable(d: DetectionResult): boolean {
  return d.source === "direct" && !d.is_chapter_only && d.book_number > 0
}

/** Handle a detection batch: stage the top direct hit to Preview and auto-queue. */
export async function handleDetections(detections: DetectionResult[]): Promise<void> {
  const batch = detections.some(isStageable) ? ++heard : heard
  const session = transcription.session()
  const resolved = await Promise.all(
    detections.map(async (d) => ({ d, verse: await resolveDetectionVerse(d) })),
  )
  // Heard in a transcription that has since stopped: nothing may stage or queue.
  if (session !== transcription.session()) return
  const newest = batch === heard

  // Stage the top direct hit into Preview (and auto-take if hands-off mode is on).
  const direct = resolved.find(({ d }) => isStageable(d))
  if (direct && newest) {
    bibleActions.selectVerse(direct.verse)
    useBibleStore.getState().setPendingNavigation({
      bookNumber: direct.d.book_number,
      chapter: direct.d.chapter,
      verse: direct.d.verse,
      cue: false,
    })
    const { autoTake, confidenceThreshold } = useSettingsStore.getState()
    // Publish only what the backend marked auto-queueable, as songs do. A
    // lowered threshold slider must not let a suggestion publish itself.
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
      if (newest && !d.is_chapter_only) schedule.setActiveItem(existing.id)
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
 * Load a detected song with its sections. Detections carry only the title,
 * number and collection, and the output has nothing to show without stanzas.
 */
async function resolveDetectionSong(d: SongDetectionResult): Promise<Song | null> {
  try {
    return await invoke<Song | null>("get_song", { hymnal: d.hymnalSlug, id: d.songId })
  } catch {
    return null
  }
}

/** Handle a song-detection batch: stage the top hit to Preview and auto-queue. */
export async function handleSongDetections(detections: SongDetectionResult[]): Promise<void> {
  if (detections.length === 0) return
  const batch = ++heard
  const session = transcription.session()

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

  if (session !== transcription.session()) return
  const newest = batch === heard

  // Stage the top hit into Preview (and auto-take if hands-off mode is on).
  const top = sorted[0]
  const topSong = resolved.get(`${top.hymnalSlug}:${top.songId}`)
  if (topSong && newest) {
    scheduleActions.cueSong(topSong, 0)
    const { autoTake, confidenceThreshold } = useSettingsStore.getState()
    // Publish only what the backend marked auto-queueable, which is numbers
    // and exactly cued titles. A lowered threshold slider must not let a
    // suggested title publish itself.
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
      (i) => i.kind === "song" && i.songId === d.songId && (i.hymnalSlug ?? "sda") === d.hymnalSlug,
    )
    if (existing) {
      schedule.flashItem(existing.id)
      if (newest) schedule.setActiveItem(existing.id)
      continue
    }
    schedule.addSong(song, { source: "ai-direct", confidence: d.confidence })
  }
}

/** Reading mode moved to a new verse: follow it in the Bible panel. Never queues. */
function handleReadingAdvance(advance: ReadingAdvance): void {
  if (advance.book_number <= 0) return
  heard++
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
    cue: false,
  })
  if (useSettingsStore.getState().autoTake) scheduleActions.commitLive()
}

/**
 * Listen for a detection from the running transcription. The backend tags
 * each one with the session it was heard in, and an event can still reach
 * the webview after that session stopped, so any other session is dropped
 * before it touches a store.
 */
function onDetection<T>(event: string, handler: (data: T) => void): () => void {
  return on<{ session: number; data: T }>(event, ({ session, data }) => {
    if (session === transcription.session()) handler(data)
  })
}

/** Verse, song and reading-mode detections from the backend. */
export function startDetectionEvents(): () => void {
  return all([
    onDetection<DetectionResult[]>("verse_detections", (detections) => {
      useDetectionStore.getState().addDetections(detections)
      void handleDetections(detections)
    }),
    onDetection<SongDetectionResult[]>("song_detections", (detections) => {
      useSongDetectionStore.getState().addSongDetections(detections)
      void handleSongDetections(detections)
    }),
    onDetection<ReadingAdvance>("reading_mode_verse", handleReadingAdvance),
  ])
}
