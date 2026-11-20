import { invoke } from "@tauri-apps/api/core"
import { bibleActions } from "@/hooks/use-bible"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { programShows, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult, ReadingAdvance, Song, SongDetectionResult, Verse } from "@/types"
import { island } from "./island"
import { all } from "./tauri"
import { onSession, transcription } from "./transcription"

/**
 * Counts batches that can put something in front of the operator as they
 * arrive. Lookups finish out of order, so a batch may take or change the
 * active item only while it is still the newest one heard. An older batch
 * that finishes late still reaches the schedule and the heard queue, behind
 * newer items. Semantic-only batches never stage, so they do not count and
 * cannot cancel a direct hit whose lookup is still in flight.
 */
let heard = 0

/**
 * Detections can carry empty or partial `verse_text`, direct hits most of all.
 * Load the full verse before staging or queuing it, or the output shows only
 * the verse number. If the lookup fails, the detection's own text stands in,
 * labelled with the translation it is in. When that is not the Bible the
 * operator has picked since, or the detection has no words (a verse past the
 * end of the chapter, or one this Bible leaves out), there is nothing to
 * offer: null.
 */
async function resolveDetectionVerse(d: DetectionResult): Promise<Verse | null> {
  const translationId = useBibleStore.getState().activeTranslationId
  const fallback: Verse | null =
    d.translation_id === translationId && d.verse_text.trim()
      ? {
          id: 0,
          translation_id: d.translation_id,
          book_number: d.book_number,
          book_name: d.book_name,
          book_abbreviation: "",
          chapter: d.chapter,
          verse: d.verse,
          text: d.verse_text,
        }
      : null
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

/** A direct hit on a real verse: the only kind of detection that is offered to show. */
function isStageable(d: DetectionResult): boolean {
  return d.source === "direct" && !d.is_chapter_only && d.book_number > 0
}

/** Put a verse in Preview and point the Bible panel at it. */
function stageVerse(verse: Verse): void {
  bibleActions.selectVerse(verse)
  useBibleStore.getState().setPendingNavigation({
    bookNumber: verse.book_number,
    chapter: verse.chapter,
    verse: verse.verse,
    cue: false,
  })
}

/**
 * Hands-off mode takes a hit live on its own. Only what the backend marked
 * auto-queueable qualifies, so a lowered threshold slider cannot let a
 * suggestion publish itself.
 */
function autoTakes(autoQueued: boolean, confidence: number): boolean {
  const { autoTake, confidenceThreshold } = useSettingsStore.getState()
  return autoTake && autoQueued && confidence >= confidenceThreshold
}

/**
 * At or above this confidence the heard card says "Heard", below it "Maybe".
 * It matches the backend's auto-queue threshold, but `auto_queued` itself
 * can't be used: the backend also clears it for a second hit inside its
 * cooldown, and a reference said plainly right after another is not in doubt.
 */
const SURE = 0.8

/** The schedule item Program is showing right now, if any. */
function onAir() {
  const { liveItem, liveSlideIndex } = useScheduleStore.getState()
  return programShows(useBroadcastStore.getState(), liveItem, liveSlideIndex) ? liveItem : null
}

/**
 * The slide on Program already shows this verse in this translation, so
 * offering it again would be noise. A passage spans several slides, so a verse
 * on a later slide of the live passage is still offered, and so is the same
 * verse in another translation.
 */
function verseOnAir(d: Verse): boolean {
  const live = onAir()
  const slide = useBroadcastStore.getState().program
  return (
    live?.kind === "scripture" &&
    live.verses.some(
      (v) =>
        v.translation_id === d.translation_id &&
        v.book_number === d.book_number &&
        v.chapter === d.chapter &&
        v.verse === d.verse,
    ) &&
    !!slide?.segments.some((s) => s.verseNumber === d.verse)
  )
}

function songOnAir(d: SongDetectionResult): boolean {
  const live = onAir()
  return (
    live?.kind === "song" && live.songId === d.songId && (live.hymnalSlug ?? "sda") === d.hymnalSlug
  )
}

function translationTag(translationId: number): string | undefined {
  return useBibleStore.getState().translations.find((t) => t.id === translationId)?.abbreviation
}

/** Offer a verse on the heard card, unless Program already shows it. */
function offerVerse(verse: Verse, title: string, seq: number, maybe: boolean): void {
  if (verseOnAir(verse)) return
  island.hear({
    key: `verse:${verse.book_number}:${verse.chapter}:${verse.verse}`,
    seq,
    kind: "verse",
    title,
    tag: translationTag(verse.translation_id),
    text: verse.text,
    maybe,
    preview: () => stageVerse(verse),
    show: () => {
      stageVerse(verse)
      scheduleActions.commitLive()
    },
  })
}

/**
 * Handle a detection batch. The top direct hit goes to the island's heard
 * card, where the operator previews or shows it, unless hands-off mode takes
 * it live. Confident hits are added to the schedule either way.
 */
export async function handleDetections(detections: DetectionResult[]): Promise<void> {
  const batch = detections.some(isStageable) ? ++heard : heard
  const session = transcription.session()
  const looked = await Promise.all(
    detections.map(async (d) => ({ d, verse: await resolveDetectionVerse(d) })),
  )
  const resolved = looked.flatMap(({ d, verse }) => (verse ? [{ d, verse }] : []))
  // Heard in a transcription that has since stopped: nothing may stage or queue.
  if (session !== transcription.session()) return
  const newest = batch === heard

  const direct = resolved.find(({ d }) => isStageable(d))
  if (direct) {
    const { d, verse } = direct
    if (newest && autoTakes(d.auto_queued, d.confidence)) {
      stageVerse(verse)
      scheduleActions.commitLive()
    } else {
      offerVerse(verse, d.verse_ref, batch, d.confidence < SURE)
    }
  }

  // Auto-add high-confidence detections to the schedule (with resolved text).
  for (const { d, verse } of resolved) {
    const schedule = useScheduleStore.getState()
    if (
      !d.is_chapter_only &&
      d.source === "direct" &&
      schedule.updateEarlyRef(d.book_number, d.chapter, d.verse, d.verse_ref, verse)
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

/**
 * The words under the heard card's title. A hymn number gets the song title
 * over the first line. A song already named in the card title gets its first
 * two lines instead.
 */
function songQuote(song: Song, named: boolean): string {
  const lines = song.sections[0]?.text.split("\n") ?? []
  if (named) return lines.slice(0, 2).join("\n")
  return lines[0] ? `${song.title}\n${lines[0]}` : song.title
}

/**
 * Handle a song-detection batch. The top hit goes to the heard card, or live
 * in hands-off mode, and confident hits are added to the schedule.
 */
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

  // Auto-queueable songs are numbers and exactly cued titles.
  const top = sorted[0]
  const topSong = resolved.get(`${top.hymnalSlug}:${top.songId}`)
  if (topSong) {
    if (newest && autoTakes(top.autoQueued, top.confidence)) {
      scheduleActions.cueSong(topSong, 0)
      scheduleActions.commitLive()
    } else if (!songOnAir(top)) {
      island.hear({
        key: `song:${top.hymnalSlug}:${top.songId}`,
        seq: batch,
        kind: "song",
        title: top.number === null ? topSong.title : `Hymn ${top.number}`,
        tag: top.collection,
        text: songQuote(topSong, top.number === null),
        maybe: top.confidence < SURE,
        preview: () => scheduleActions.cueSong(topSong, 0),
        show: () => {
          scheduleActions.cueSong(topSong, 0)
          scheduleActions.commitLive()
        },
      })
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

/**
 * Reading mode moved to the next verse. Hands-off mode takes it live. Otherwise
 * it goes to the heard card like any other hit, so it never replaces what the
 * operator cued in Preview. The text is from the chapter reading mode loaded,
 * so it keeps that chapter's translation even after the picker moves on.
 */
function handleReadingAdvance(advance: ReadingAdvance): void {
  if (advance.book_number <= 0) return
  const batch = ++heard
  const verse: Verse = {
    id: 0,
    translation_id: advance.translation_id,
    book_number: advance.book_number,
    book_name: advance.book_name,
    book_abbreviation: "",
    chapter: advance.chapter,
    verse: advance.verse,
    text: advance.verse_text,
  }
  if (useSettingsStore.getState().autoTake) {
    stageVerse(verse)
    scheduleActions.commitLive()
  } else {
    offerVerse(verse, `${advance.book_name} ${advance.chapter}:${advance.verse}`, batch, false)
  }
}

/** Verse, song and reading-mode detections from the backend. */
export function startDetectionEvents(): () => void {
  return all([
    onSession<DetectionResult[]>("verse_detections", (detections) => {
      useDetectionStore.getState().addDetections(detections)
      void handleDetections(detections)
    }),
    onSession<SongDetectionResult[]>("song_detections", (detections) => {
      useSongDetectionStore.getState().addSongDetections(detections)
      void handleSongDetections(detections)
    }),
    onSession<ReadingAdvance>("reading_mode_verse", handleReadingAdvance),
  ])
}
