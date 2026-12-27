import { invoke } from "@tauri-apps/api/core"
import { bibleActions } from "@/search/bible"
import { useBibleStore } from "@/stores/bible-store"
import {
  currentProgramRevision,
  isCleared,
  isHeld,
  useBroadcastStore,
} from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import {
  followLivePassage,
  programShows,
  scheduleActions,
  useScheduleStore,
} from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import { practicing } from "@/engine/first-launch"
import type {
  DetectionResult,
  HymnalMissing,
  ReadingAdvance,
  Song,
  SongDetectionResult,
  Verse,
} from "@/types"
import { heardTitle, heardVerses, markPracticeHeard, spanOf } from "./heard-today"
import { island } from "./island"
import { notify } from "./notify"
import { all } from "./tauri"
import { onSession, transcription } from "./transcription"

/**
 * Counts batches that can put something in front of the operator as they
 * arrive. Lookups finish out of order, so a batch may take only while it is
 * still the newest one heard. An older batch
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
 * offer: null. Undefined means it couldn't be read, so it may well be there.
 */
async function resolveDetectionVerse(d: DetectionResult): Promise<Verse | null | undefined> {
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
  } catch (e) {
    console.error("[detection] a heard verse was not read", e)
    return fallback ?? undefined
  }
}

/**
 * A direct hit on a real verse, passage or chapter: the only kind of
 * detection that is offered to show.
 */
function isStageable(d: DetectionResult): boolean {
  return d.source === "direct" && d.book_number > 0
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
 * Hands-off mode may put something on screen now. While Blank or Clear is
 * on it may not: the operator took the words away, so only they bring them back.
 */
function mayTake(): boolean {
  const s = useBroadcastStore.getState()
  return handsOff() && !isHeld(s) && !isCleared(s)
}

/**
 * Hands-off mode takes a sure hit live on its own, but no sooner than the
 * cooldown after the last one, so the screen does not flicker. A hit inside
 * the cooldown waits on the heard card instead. So does one heard while Blank
 * holds the screen, or whose lookup began at a screen revision (`rev`) that has
 * since moved: the operator's last word on the screen stands.
 */
function autoTakes(sure: boolean, rev: number): boolean {
  if (!mayTake() || !sure || Date.now() - lastAutoTake < COOLDOWN_MS) return false
  if (rev !== currentProgramRevision()) return false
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

/** Where a verse is, without its words. */
type Place = Pick<Verse, "translation_id" | "book_number" | "chapter" | "verse">

/**
 * The room can already see what a card would offer, so offering it would be
 * noise. One verse counts only on the slide on Program: a passage spans
 * several slides, so a verse on a later slide of it is still offered. Verses
 * of a passage count anywhere in the passage on air, and a chapter counts
 * when a passage from it is on air. Another translation is always offered.
 */
function onAirAlready(verses: Place[], chapterOnly: boolean): boolean {
  const live = onAir()
  if (live?.kind !== "scripture") return false
  const same = (a: Place, b: Place) =>
    a.translation_id === b.translation_id &&
    a.book_number === b.book_number &&
    a.chapter === b.chapter &&
    (chapterOnly || a.verse === b.verse)
  if (chapterOnly) return live.verses.some((v) => verses.some((d) => same(v, d)))
  if (!verses.every((d) => live.verses.some((v) => same(v, d)))) return false
  if (verses.length > 1) return true
  const slide = useBroadcastStore.getState().program
  return !!slide?.segments.some((s) => s.verseNumber === verses[0]?.verse)
}

/** What On screen held when a passage was last named, until something else goes on screen. */
let namedOver: string | undefined

/**
 * A song went on screen after the passage being read was named, so a verse
 * called now is more likely the song's: "Verse two, everybody."
 */
function songSinceNamed(): boolean {
  const live = onAir()
  return live?.kind === "song" && live.id !== namedOver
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

/** What a batch heard in one chapter, offered on one card. */
interface Heard {
  verses: Verse[]
  title: string
  chapterOnly: boolean
  confidence: number
  /** The backend marked a hit of it auto-queueable. */
  autoQueued: boolean
  /** No hit of it named its chapter, so a song put up since may be what was meant. */
  fromMemory: boolean
}

/** The heard card's key: the verses it offers, or the chapter. */
function heardKey({ verses, chapterOnly }: Heard): string {
  const [first] = verses
  const where = `${first?.book_number}:${first?.chapter}`
  return chapterOnly ? `chapter:${where}` : `verse:${where}:${verses.map((v) => v.verse).join(",")}`
}

/** Offer what was heard on the heard card, unless the room already sees it. */
function offerHeard(heard: Heard, seq: number, maybe: boolean): void {
  const { verses, title, chapterOnly } = heard
  if (!verses[0] || onAirAlready(verses, chapterOnly)) return
  island.hear({
    key: heardKey(heard),
    seq,
    kind: "verse",
    title,
    tag: translationTag(verses[0].translation_id),
    text: verses[0].text,
    maybe,
    preview: () => bibleActions.selectVerses(verses, title, "ai-direct"),
    show: () => bibleActions.showVerses(verses, title),
  })
}

/**
 * Direct hits grouped by chapter, in the order said, so verses of one chapter
 * heard together make one passage. A chapter named beside a verse of it adds
 * nothing, so it is dropped.
 */
function byChapter(hits: DetectionResult[]): DetectionResult[][] {
  const groups = new Map<string, DetectionResult[]>()
  for (const d of hits) {
    const key = `${d.book_number}:${d.chapter}`
    groups.set(key, [...(groups.get(key) ?? []), d])
  }
  return [...groups.values()].map((group) => {
    const verses = group.filter((d) => !d.is_chapter_only)
    return verses.length > 0 ? verses : group.slice(0, 1)
  })
}

/**
 * Load the words of hits in one chapter. A passage loads its chapter once.
 * One verse, a chapter's first verse, or a passage whose chapter would not
 * load, falls back to the verse lookup, so a hit is never lost to it. Null
 * when there is nothing to offer, undefined when it couldn't be read.
 */
async function loadHeard(group: DetectionResult[]): Promise<Heard | null | undefined> {
  const [first] = group
  if (!first) return null
  const chapterOnly = first.is_chapter_only
  let verses: Verse[] = []
  if (!chapterOnly && (group.length > 1 || spanOf(first).length > 1)) {
    verses = await heardVerses(group)
  }
  if (verses.length === 0) {
    const looked = await Promise.all(group.map(resolveDetectionVerse))
    verses = looked.filter((v) => v != null)
    if (verses.length === 0 && looked.includes(undefined)) return undefined
  }
  if (verses.length === 0) return null
  const one = group.length === 1 && verses.length === 1 && !first.verse_end
  return {
    verses,
    title: one && !chapterOnly ? first.verse_ref : heardTitle(verses, chapterOnly),
    chapterOnly,
    confidence: Math.min(...group.map((d) => d.confidence)),
    autoQueued: group.some((d) => d.auto_queued),
    fromMemory: group.every((d) => d.from_memory),
  }
}

/** What was heard in one chapter is what the room sees now, in the Bible picked now. */
function hitsOnAir(group: DetectionResult[]): boolean {
  const translation_id = useBibleStore.getState().activeTranslationId
  const places = group.flatMap((d) => spanOf(d).map((verse) => ({ ...d, translation_id, verse })))
  return onAirAlready(places, !!group[0]?.is_chapter_only)
}

/** Hark is sure of what it heard, but its words can't be read, so no card comes up. */
function sayUnread(name: string, where: "Bible" | "song") {
  notify.warn(`Heard ${name}, but couldn't open it`, {
    id: "heard-load",
    detail: `Nothing changed. Find it in the ${where} search instead.`,
  })
}

/**
 * Handle a detection batch. Direct hits go to the island's heard card, one
 * card for each chapter heard, where the operator previews or shows them,
 * unless hands-off mode takes a sure verse or passage live. A chapter alone
 * only says where to look, so it always waits on its card, and so does "verse
 * two" over a song shown since its passage was named. Sure hits are added to
 * the schedule when Settings allows it.
 */
export async function handleDetections(detections: DetectionResult[]): Promise<void> {
  // Practice stays in setup and Heard today. It never opens a heard card, which
  // could outlive setup with a Show that reaches the room, nor changes the
  // saved Schedule, even when Skip or Open Hark comes before it lands.
  if (practicing()) return
  const direct = detections.filter(isStageable)
  const batch = direct.length > 0 ? ++heard : heard
  // "Verse two" names no passage. It goes on from the one named before it.
  if (direct.some((d) => !d.from_memory)) namedOver = useScheduleStore.getState().liveItem?.id
  const session = transcription.session()
  const rev = currentProgramRevision()
  const groups = byChapter(direct)
  const [passages, others] = await Promise.all([
    Promise.all(groups.map(loadHeard)),
    Promise.all(
      detections
        .filter((d) => !isStageable(d))
        .map(async (d) => ({ d, verse: await resolveDetectionVerse(d) })),
    ),
  ])
  const heardNow = passages.filter((p) => p != null)
  // Heard in a transcription that has since stopped: nothing may stage or queue.
  if (session !== transcription.session()) return
  const newest = batch === heard

  const unread = groups.find(
    (g, i) => passages[i] === undefined && !g.some((d) => isMaybe(d.confidence)) && !hitsOnAir(g),
  )
  if (unread && newest) sayUnread(unread[0]!.verse_ref, "Bible")

  const cardOnly = new Set(heardNow.filter((p) => p.fromMemory && songSinceNamed()))
  for (const passage of heardNow) {
    const sure = isSure(passage.autoQueued, passage.confidence) && !cardOnly.has(passage)
    if (newest && !passage.chapterOnly && autoTakes(sure, rev)) {
      bibleActions.showVerses(passage.verses, passage.title)
    } else {
      offerHeard(passage, batch, isMaybe(passage.confidence))
    }
  }

  // Add sure detections to the schedule, with their resolved text.
  if (!addsToSchedule()) return
  for (const passage of heardNow) {
    if (cardOnly.has(passage)) continue
    const { verses, title, chapterOnly, confidence } = passage
    const schedule = useScheduleStore.getState()
    // A chapter added earlier takes the verses heard next in its place.
    if (!chapterOnly && schedule.updateEarlyRef(verses, title)) continue
    if (!isSure(passage.autoQueued, confidence)) continue
    const { book_number: book, chapter } = verses[0]!
    // A chapter matches any item from it, so "Mark 1" is not added again
    // when "Mark 1:2" is already there from a refinement cycle.
    const dupIdx = chapterOnly
      ? schedule.items.findIndex(
          (i) =>
            i.kind === "scripture" &&
            i.verses[0]?.book_number === book &&
            i.verses[0]?.chapter === chapter,
        )
      : schedule.findDuplicateScripture(book, chapter, ...verses.map((v) => v.verse))
    if (dupIdx !== -1) {
      const existing = schedule.items[dupIdx]!
      schedule.flashItem(existing.id)
      continue
    }
    schedule.addScripture(verses, title, {
      source: "ai-direct",
      confidence,
      isChapterOnly: chapterOnly,
    })
  }
  for (const { d, verse } of others) {
    if (!verse || !isSure(d.auto_queued, d.confidence)) continue
    const schedule = useScheduleStore.getState()
    const dupIdx = schedule.findDuplicateScripture(d.book_number, d.chapter, d.verse)
    if (dupIdx !== -1) {
      const existing = schedule.items[dupIdx]!
      schedule.flashItem(existing.id)
      continue
    }
    schedule.addScripture([verse], d.verse_ref, {
      source: d.source === "direct" ? "ai-direct" : "ai-semantic",
      confidence: d.confidence,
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
  // A title only sounded like is listed in Heard today and opens nothing.
  const said = detections.filter((d) => d.source !== "similar")
  // Practice never opens a heard card or queues, as with verses.
  if (said.length === 0 || practicing()) return
  const batch = ++heard
  const session = transcription.session()
  const rev = currentProgramRevision()

  // The backend builds the array, but sort defensively so the top hit is the
  // highest-confidence one and stages into Preview.
  const sorted = said.sort((a, b) => b.confidence - a.confidence)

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
  const top = sorted[0]!
  const topSong = resolved.get(`${top.hymnalSlug}:${top.songId}`)
  if (!topSong && newest && !isMaybe(top.confidence) && !songOnAir(top))
    sayUnread(top.number === null ? top.title : `Hymn ${top.number}`, "song")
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
      continue
    }
    schedule.addSong(song, { source: "ai-direct", confidence: d.confidence })
  }
}

/** The missing hymnal numbers already told about, and the session they were heard in. */
let toldMissing = { session: 0, keys: new Set<string>() }

/**
 * A hymn was called that Hark can't show. Its number is another hymn in
 * another hymnal, so nothing comes up and the operator is told why, once.
 * A code like "N31" is only in one hymnal, so adding it is the fix. A hymnal
 * that is off only needs turning on.
 */
export function handleHymnalMissing({ hymnal, number, code, lacks }: HymnalMissing): void {
  if (practicing()) return
  const session = transcription.session()
  if (toldMissing.session !== session) toldMissing = { session, keys: new Set() }
  const key = `${hymnal}:${code ?? number}:${lacks}`
  if (toldMissing.keys.has(key)) return
  toldMissing.keys.add(key)
  island.notify({
    id: `hymnal-missing:${key}`,
    tone: "info",
    title: code ? `Heard ${code} from the ${hymnal}` : `Heard ${hymnal} ${number}`,
    detail: whyMissing({ hymnal, number, code, lacks }),
  })
}

function whyMissing({ hymnal, number, code, lacks }: HymnalMissing): string {
  if (lacks === "off")
    return `${hymnal} is turned off. Turn it on in Manage hymnals in Library > Songs.`
  if (lacks === "song") return `Hark's copy has no ${code ?? number}. Search Songs by its title.`
  if (code) return `Add the ${hymnal} with Manage hymnals in Library > Songs.`
  return "That hymnal isn't in Hark. Search Songs by its title."
}

/** The session each lookup that broke was last told in. */
const toldBroken = new Map<string, number>()

/** What is asked for aloud may not come up, because it couldn't be read. Say so once a session. */
function warnUnread(id: string, title: string, detail: string): void {
  const session = transcription.session()
  if (practicing() || toldBroken.get(id) === session) return
  toldBroken.set(id, session)
  notify.warn(title, { id, detail })
}

export function handleSongsUnread(): void {
  warnUnread(
    "songs-unread",
    "Couldn't read the songs",
    "Hymns called now may not come up. Pick them yourself, and restart Hark after the service.",
  )
}

export function handleQuotesUnread(): void {
  warnUnread(
    "quotes-unread",
    "Couldn't look up a quoted verse",
    "Verses quoted now may not come up, but references still do. Restart Hark after the service.",
  )
}

/** A chapter ("chapter seven") or a Bible ("switch to KJV") asked for couldn't be looked up. */
export function handleBibleUnread(): void {
  warnUnread(
    "bible-unread",
    "Couldn't read the Bible",
    "A chapter or Bible asked for now may not come up. Pick it yourself, and restart Hark after the service.",
  )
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

/** List the verse reading mode moved to in Heard today, as any other verse heard. */
function listReading(advance: ReadingAdvance, verse_ref: string): void {
  const { book_number, book_name, chapter, verse, verse_text, translation_id } = advance
  useDetectionStore.getState().addDetections([
    {
      verse_ref,
      verse_text,
      book_name,
      book_number,
      chapter,
      verse,
      translation_id,
      confidence: 1,
      source: "direct",
      auto_queued: true,
      transcript_snippet: "",
      is_chapter_only: false,
    },
  ])
}

/**
 * Reading mode moved to the next verse. Without hands-off mode, while Blank
 * holds the screen, or over a song shown since the passage was named, it goes
 * to the heard card like any other hit, so it never replaces what the operator
 * cued in Preview. Hands-off mode follows it in the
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
  // Inside the passage on screen: the operator can page to it, so no card, and
  // no row in Heard today, which a long reading would fill.
  // Hands-off mode steps the passage to it instead of replacing it.
  if (followLivePassage(verse, mayTake())) return
  const title = `${advance.book_name} ${advance.chapter}:${advance.verse}`
  listReading(advance, title)
  if (!mayTake() || songSinceNamed()) {
    offerHeard(
      {
        verses: [verse],
        title,
        chapterOnly: false,
        confidence: 1,
        autoQueued: true,
        fromMemory: true,
      },
      seq,
      false,
    )
    return
  }
  if (autoTakes(true, currentProgramRevision())) {
    bibleActions.showVerse(verse)
    return
  }
  bibleActions.selectVerse(verse, "ai-direct")
  const session = transcription.session()
  holdTake(Math.max(0, lastAutoTake + COOLDOWN_MS - Date.now()), () => {
    const unchanged =
      seq === heard &&
      session === transcription.session() &&
      useBibleStore.getState().selectedVerse === verse
    if (!unchanged || !mayTake()) return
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
    onDetection<HymnalMissing>("song_hymnal_missing", handleHymnalMissing),
    onDetection<null>("songs_unread", handleSongsUnread),
    onDetection<null>("quotes_unread", handleQuotesUnread),
    onDetection<null>("bible_unread", handleBibleUnread),
    onDetection<ReadingAdvance>("reading_mode_verse", handleReadingAdvance),
    useScheduleStore.subscribe((s, p) => {
      if (s.liveItem?.id !== p.liveItem?.id) namedOver = undefined
    }),
  ])
}
