import { invoke } from "@tauri-apps/api/core"
import { bibleActions } from "@/hooks/use-bible"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult, ReadingAdvance, Song, SongDetectionResult, Verse } from "@/types"
import { island } from "./island"
import { all, on } from "./tauri"
import { transcription } from "./transcription"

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

/** A direct hit on a real verse: the only kind of detection that is offered to show. */
function isStageable(d: DetectionResult): boolean {
  return d.source === "direct" && !d.is_chapter_only && d.book_number > 0
}

/**
 * Hark is sure of a hit when the backend marked it auto-queueable and its
 * confidence clears the threshold set in Settings. Anything else is a "Maybe".
 * Only sure hits join the schedule or go live on their own, so a lowered
 * threshold cannot let a suggestion publish itself.
 */
function isSure(autoQueued: boolean, confidence: number): boolean {
  return autoQueued && confidence >= useSettingsStore.getState().confidenceThreshold
}

/** When hands-off mode last took something live. */
let lastAutoTake = Number.NEGATIVE_INFINITY

/**
 * Hands-off mode takes a sure hit live on its own, but no sooner than the
 * cooldown after the last one, so the screen does not flicker. A hit inside
 * the cooldown waits on the heard card instead.
 */
function autoTakes(sure: boolean): boolean {
  const { autoTake, cooldownMs } = useSettingsStore.getState()
  if (!autoTake || !sure || Date.now() - lastAutoTake < cooldownMs) return false
  lastAutoTake = Date.now()
  return true
}

/** Settings "Add heard verses and hymns to the schedule". */
const addsToSchedule = () => useSettingsStore.getState().addHeardToSchedule

function translationTag(translationId: number): string | undefined {
  return useBibleStore.getState().translations.find((t) => t.id === translationId)?.abbreviation
}

/**
 * Handle a detection batch. The top direct hit goes to the island's heard
 * card, where the operator previews or shows it, unless hands-off mode takes
 * it live. Sure hits are added to the schedule when Settings allows it.
 */
export async function handleDetections(detections: DetectionResult[]): Promise<void> {
  const batch = detections.some(isStageable) ? ++heard : heard
  const session = transcription.session()
  const resolved = await Promise.all(
    detections.map(async (d) => ({ d, verse: await resolveDetectionVerse(d) })),
  )
  // Heard in a transcription that has since stopped: nothing may stage or queue.
  if (session !== transcription.session()) return
  const newest = batch === heard

  const direct = resolved.find(({ d }) => isStageable(d))
  if (direct) {
    const { d, verse } = direct
    const sure = isSure(d.auto_queued, d.confidence)
    if (newest && autoTakes(sure)) {
      bibleActions.selectVerse(verse)
      scheduleActions.commitLive()
    } else {
      island.hear({
        key: `verse:${d.book_number}:${d.chapter}:${d.verse}`,
        seq: batch,
        kind: "verse",
        title: d.verse_ref,
        tag: translationTag(verse.translation_id),
        text: verse.text,
        maybe: !sure,
        preview: () => bibleActions.selectVerse(verse),
        show: () => {
          bibleActions.selectVerse(verse)
          scheduleActions.commitLive()
        },
      })
    }
  }

  // Add sure detections to the schedule, with their resolved text.
  if (!addsToSchedule()) return
  for (const { d, verse } of resolved) {
    const schedule = useScheduleStore.getState()
    if (
      !d.is_chapter_only &&
      d.source === "direct" &&
      schedule.updateEarlyRef(d.book_number, d.chapter, d.verse, d.verse_ref, verse.text)
    ) {
      continue
    }
    if (!isSure(d.auto_queued, d.confidence)) continue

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
 * in hands-off mode, and sure hits are added to the schedule when Settings
 * allows it.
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
    const sure = isSure(top.autoQueued, top.confidence)
    if (newest && autoTakes(sure)) {
      scheduleActions.cueSong(topSong, 0)
      scheduleActions.commitLive()
    } else {
      island.hear({
        key: `song:${top.hymnalSlug}:${top.songId}`,
        seq: batch,
        kind: "song",
        title: top.number === null ? topSong.title : `Hymn ${top.number}`,
        tag: top.collection,
        text: songQuote(topSong, top.number === null),
        maybe: !sure,
        preview: () => scheduleActions.cueSong(topSong, 0),
        show: () => {
          scheduleActions.cueSong(topSong, 0)
          scheduleActions.commitLive()
        },
      })
    }
  }

  // Add sure detections to the schedule, with their resolved stanzas.
  if (!addsToSchedule()) return
  for (const d of sorted) {
    if (!isSure(d.autoQueued, d.confidence)) continue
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

/** Cancels the verse reading mode is holding until the cooldown ends. */
let cancelHeld: (() => void) | undefined

/**
 * Hold a take until `ms` from now. Any write to Live or Preview in that time
 * cancels it, even one that is put back before the timer ends, like blanking
 * the screens and restoring them. Stepping a build on the live slide counts.
 */
function holdTake(ms: number, take: () => void): void {
  const timer = setTimeout(() => {
    cancel()
    take()
  }, ms)
  const offBroadcast = useBroadcastStore.subscribe((s, p) => {
    if (
      s.program !== p.program ||
      s.programMedia !== p.programMedia ||
      s.programSlide !== p.programSlide ||
      s.programCountdown !== p.programCountdown ||
      s.programBuildStep !== p.programBuildStep ||
      s.preview !== p.preview ||
      s.previewMedia !== p.previewMedia ||
      s.previewSlide !== p.previewSlide
    )
      cancel()
  })
  const offSchedule = useScheduleStore.subscribe((s, p) => {
    if (s.cuedItem !== p.cuedItem || s.cuedIndex !== p.cuedIndex) cancel()
  })
  function cancel() {
    clearTimeout(timer)
    offBroadcast()
    offSchedule()
    if (cancelHeld === cancel) cancelHeld = undefined
  }
  cancelHeld = cancel
}

/**
 * Reading mode moved to a new verse: follow it in the Bible panel. Never
 * queues. Hands-off mode takes it live under the same cooldown as any other
 * hit, so a quick run of verses does not flicker the screen. A verse read
 * inside the cooldown goes live when it ends, unless something newer was
 * heard, anything was cued into Preview or Live was touched by hand in the
 * meantime, or listening stopped.
 */
export function handleReadingAdvance(advance: ReadingAdvance): void {
  if (advance.book_number <= 0 || transcription.testOnly()) return
  cancelHeld?.()
  const seq = ++heard
  const verse: Verse = {
    id: 0,
    translation_id: useBibleStore.getState().activeTranslationId,
    book_number: advance.book_number,
    book_name: advance.book_name,
    book_abbreviation: "",
    chapter: advance.chapter,
    verse: advance.verse,
    text: advance.verse_text,
  }
  bibleActions.selectVerse(verse)
  if (autoTakes(true)) {
    scheduleActions.commitLive()
    return
  }
  const { autoTake, cooldownMs } = useSettingsStore.getState()
  if (!autoTake) return
  const session = transcription.session()
  holdTake(Math.max(0, lastAutoTake + cooldownMs - Date.now()), () => {
    const unchanged =
      seq === heard &&
      session === transcription.session() &&
      useBibleStore.getState().selectedVerse === verse
    if (!unchanged || !useSettingsStore.getState().autoTake) return
    lastAutoTake = Date.now()
    scheduleActions.commitLive()
  })
}

/**
 * Listen for a detection from the running transcription. The backend tags
 * each one with the session it was heard in, and an event can still reach
 * the webview after that session stopped, so any other session is dropped
 * before it touches a store. So is everything heard during Test mic, which
 * only shows words.
 */
function onDetection<T>(event: string, handler: (data: T) => void): () => void {
  return on<{ session: number; data: T }>(event, ({ session, data }) => {
    if (session === transcription.session() && !transcription.testOnly()) handler(data)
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
