import { invoke } from "@tauri-apps/api/core"
import { bibleActions } from "@/hooks/use-bible"
import { useBibleStore } from "@/stores/bible-store"
import { currentProgramRevision, isHeld, useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { programShows, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import { practicing } from "@/lib/first-launch"
import type { DetectionResult, ReadingAdvance, Song, SongDetectionResult, Verse } from "@/types"
import { markPracticeHeard } from "./heard-today"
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

/**
 * Hark is sure of a hit when the backend marked it auto-queueable and its
 * confidence clears the threshold set in Settings. Anything else is a "Maybe".
 * Only sure hits join the schedule or go live on their own, so a lowered
 * threshold cannot let a suggestion publish itself.
 */
function isSure(autoQueued: boolean, confidence: number): boolean {
  return autoQueued && confidence >= useSettingsStore.getState().confidenceThreshold
}

/**
 * The heard card says "Maybe" below the confidence threshold set in Settings.
 * It goes by confidence alone, not `auto_queued`: the backend also clears that
 * for a second hit inside its cooldown, and a reference said plainly right
 * after another is not in doubt.
 */
function isMaybe(confidence: number): boolean {
  return confidence < useSettingsStore.getState().confidenceThreshold
}

/** The least time between two hands-off takes. */
export const COOLDOWN_MS = 2500
/** When hands-off mode last took something live. */
let lastAutoTake = Number.NEGATIVE_INFINITY

/**
 * Hands-off mode is on in Settings. Setup's Try it is practice, so nothing it
 * hears goes on screen by itself, whatever Settings says.
 */
const handsOff = () => useSettingsStore.getState().autoTake && !practicing()

/**
 * Hands-off mode takes a sure hit live on its own, but no sooner than the
 * cooldown after the last one, so the screen does not flicker. A hit inside
 * the cooldown waits on the heard card instead. So does one heard while Blank
 * holds the screen, or whose lookup began at a screen revision (`rev`) that has
 * since moved: the operator's last word on the screen stands.
 */
function autoTakes(sure: boolean, rev: number): boolean {
  if (!handsOff() || !sure || Date.now() - lastAutoTake < COOLDOWN_MS) return false
  if (isHeld(useBroadcastStore.getState()) || rev !== currentProgramRevision()) return false
  lastAutoTake = Date.now()
  return true
}

/** Settings "Add heard verses and hymns to the schedule". */
const addsToSchedule = () => useSettingsStore.getState().addHeardToSchedule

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
    preview: () => bibleActions.selectVerse(verse, "ai-direct"),
    show: () => bibleActions.showVerse(verse),
  })
}

/**
 * Handle a detection batch. The top direct hit goes to the island's heard
 * card, where the operator previews or shows it, unless hands-off mode takes
 * it live. Sure hits are added to the schedule when Settings allows it.
 */
export async function handleDetections(detections: DetectionResult[]): Promise<void> {
  // Practice stays in setup and Heard today. It never opens a heard card, which
  // could outlive setup with a Show that reaches the room, nor changes the
  // saved Schedule, even when Skip or Open Hark comes before it lands.
  if (practicing()) return
  const batch = detections.some(isStageable) ? ++heard : heard
  const session = transcription.session()
  const rev = currentProgramRevision()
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
    const sure = isSure(d.auto_queued, d.confidence)
    if (newest && autoTakes(sure, rev)) {
      bibleActions.showVerse(verse)
    } else {
      offerVerse(verse, d.verse_ref, batch, isMaybe(d.confidence))
    }
  }

  // Add sure detections to the schedule, with their resolved text.
  if (!addsToSchedule()) return
  for (const { d, verse } of resolved) {
    const schedule = useScheduleStore.getState()
    if (
      !d.is_chapter_only &&
      d.source === "direct" &&
      schedule.updateEarlyRef(d.book_number, d.chapter, d.verse, d.verse_ref, verse)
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
  // Practice never opens a heard card or queues, as with verses.
  if (detections.length === 0 || practicing()) return
  const batch = ++heard
  const session = transcription.session()
  const rev = currentProgramRevision()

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
    if (newest && autoTakes(sure, rev)) {
      scheduleActions.showSong(topSong, 0)
    } else if (!songOnAir(top)) {
      island.hear({
        key: `song:${top.hymnalSlug}:${top.songId}`,
        seq: batch,
        kind: "song",
        title: top.number === null ? topSong.title : `Hymn ${top.number}`,
        tag: top.collection,
        text: songQuote(topSong, top.number === null),
        maybe: isMaybe(top.confidence),
        preview: () => scheduleActions.cueSong(topSong, 0, { source: "ai-direct" }),
        show: () => scheduleActions.showSong(topSong, 0),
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
      s.programRev !== p.programRev ||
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
 * Reading mode moved to the next verse. Without hands-off mode, or while Blank
 * holds the screen, it goes to the heard card like any other hit, so it never
 * replaces what the operator cued in Preview. Hands-off mode follows it in the
 * Bible panel and takes it live under the same cooldown as any other hit, so a
 * quick run of verses does not flicker the screen. A verse read inside the
 * cooldown goes live when it ends, unless something newer was heard, anything
 * was cued into Preview or Live was touched by hand in the meantime, or
 * listening stopped. The text is from the chapter reading mode loaded, so it
 * keeps that chapter's translation even after the picker moves on.
 */
export function handleReadingAdvance(advance: ReadingAdvance): void {
  if (advance.book_number <= 0 || transcription.testOnly() || practicing()) return
  cancelHeld?.()
  const seq = ++heard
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
  if (!handsOff() || isHeld(useBroadcastStore.getState())) {
    offerVerse(verse, `${advance.book_name} ${advance.chapter}:${advance.verse}`, seq, false)
    return
  }
  if (autoTakes(true, currentProgramRevision())) {
    bibleActions.showVerse(verse)
    return
  }
  bibleActions.selectVerse(verse, "ai-direct")
  if (!handsOff()) return
  const session = transcription.session()
  holdTake(Math.max(0, lastAutoTake + COOLDOWN_MS - Date.now()), () => {
    const unchanged =
      seq === heard &&
      session === transcription.session() &&
      useBibleStore.getState().selectedVerse === verse
    if (!unchanged || !handsOff()) return
    lastAutoTake = Date.now()
    scheduleActions.commitLive()
  })
}

/**
 * Listen for a detection from the running transcription. Events from any other
 * session are dropped by `onSession`. So is everything heard during Test mic,
 * which only shows words.
 */
function onDetection<T>(event: string, handler: (data: T) => void): () => void {
  return onSession<T>(event, (data) => {
    if (!transcription.testOnly()) handler(data)
  })
}

/** Verse, song and reading-mode detections from the backend. */
export function startDetectionEvents(): () => void {
  return all([
    onDetection<DetectionResult[]>("verse_detections", (detections) => {
      useDetectionStore.getState().addDetections(detections)
      if (practicing()) markPracticeHeard()
      void handleDetections(detections)
    }),
    onDetection<SongDetectionResult[]>("song_detections", (detections) => {
      useSongDetectionStore.getState().addSongDetections(detections)
      if (practicing()) markPracticeHeard()
      void handleSongDetections(detections)
    }),
    onDetection<ReadingAdvance>("reading_mode_verse", handleReadingAdvance),
  ])
}
