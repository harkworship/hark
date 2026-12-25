import { invoke } from "@tauri-apps/api/core"
import { bibleActions } from "@/search/bible"
import { useBibleStore } from "@/stores/bible-store"
import { previewTicket, screenTicket } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { fetchChapter } from "@/lib/chapters"
import { pressedAt } from "@/lib/pressed-at"
import { formatPassageReference } from "@/lib/reference-parser"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { MIN_CONFIDENCE_THRESHOLD } from "@/stores/settings-store"
import { keyOf as songKey, useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult, ScheduleSource, Song, SongDetectionResult, Verse } from "@/types"
import { HEARD_MS, SETTLE_MS } from "./island"
import { notify } from "./notify"

/** A row of Heard today: a verse or a song, with when it was last heard. */
export type HeardEntry =
  | { kind: "verse"; key: string; at: number; detection: DetectionResult }
  | { kind: "song"; key: string; at: number; detection: SongDetectionResult }

/**
 * Hark only thinks this was meant, as a verse close in meaning is. Never sure,
 * wherever the operator set the line in Settings.
 */
const isGuess = (e: HeardEntry) => e.detection.confidence < MIN_CONFIDENCE_THRESHOLD

/**
 * Verses and songs together, newest heard first, as Heard today lists them.
 * A guess goes under what was heard for sure in the 20 seconds before it. Every
 * sentence is searched by meaning too, so "hymn 14, Amazing Grace" finds the
 * hymn and then, a moment later, a verse about grace. The top row is the one
 * Alt+Enter shows, so it has to be the hymn. The sort is stable, so rows heard
 * together keep their order.
 */
export function heardEntries(
  verses: DetectionResult[],
  verseAt: Record<string, number>,
  songs: SongDetectionResult[],
  songAt: Record<string, number>,
): HeardEntry[] {
  const entries: HeardEntry[] = [
    ...songs.map((d) => {
      const key = songKey(d)
      return { kind: "song" as const, key: `s:${key}`, at: songAt[key] ?? 0, detection: d }
    }),
    ...verses.map((d) => ({
      kind: "verse" as const,
      key: `v:${d.verse_ref}`,
      at: verseAt[d.verse_ref] ?? 0,
      detection: d,
    })),
  ]
  const sureAt = entries.filter((e) => !isGuess(e)).map((e) => e.at)
  const placed = entries.map((e) => {
    const guess = isGuess(e)
    const before = guess ? sureAt.filter((at) => at <= e.at && e.at - at < HEARD_MS) : []
    return { e, guess, at: before.length > 0 ? Math.max(...before) : e.at }
  })
  placed.sort((a, b) => b.at - a.at || Number(a.guess) - Number(b.guess) || b.e.at - a.e.at)
  return placed.map(({ e }) => e)
}

/** Every verse a hit names: its range, or the one verse. */
export function spanOf(d: Pick<DetectionResult, "verse" | "verse_end">): number[] {
  const end = Math.max(d.verse, d.verse_end ?? d.verse)
  return Array.from({ length: end - d.verse + 1 }, (_, i) => d.verse + i)
}

/**
 * The verses hits of one chapter name, in the Bible picked now, from one
 * chapter load. A range past the end of the chapter stops at its last verse.
 * Empty when the chapter cannot be loaded or holds none of them.
 */
export async function heardVerses(hits: DetectionResult[]): Promise<Verse[]> {
  const [first] = hits
  if (!first) return []
  const wanted = new Set(hits.flatMap(spanOf))
  try {
    const chapter = await fetchChapter(
      useBibleStore.getState().activeTranslationId,
      first.book_number,
      first.chapter,
    )
    return chapter.filter((v) => wanted.has(v.verse) && v.text.trim())
  } catch {
    return []
  }
}

/** A heard chapter reads as the chapter, verses as their passage. */
export function heardTitle(verses: Verse[], chapterOnly: boolean): string {
  const [first] = verses
  if (!first) return ""
  return chapterOnly ? `${first.book_name} ${first.chapter}` : formatPassageReference(verses)
}

/** When Try it last heard something. Rows heard by then are practice. */
let practiceUntil = 0

/**
 * Try it just heard something. Its rows stay in Heard today for the operator
 * to look at, but the key that shows the newest row passes over them, so a
 * press early in the service can't put the practice verse on screen.
 */
export function markPracticeHeard(): void {
  practiceUntil = Date.now()
}

/** Heard today's rows as the stores hold them now. */
export function currentHeardEntries(): HeardEntry[] {
  const verses = useDetectionStore.getState()
  const songs = useSongDetectionStore.getState()
  return heardEntries(verses.detections, verses.heardAt, songs.songDetections, songs.heardAt)
}

/**
 * Put a heard verse, passage or chapter on screen, leaving Preview as it is.
 * A chapter shows its first verse. A detection's `verse_text` can be empty or
 * partial, often on direct hits, so the full words are loaded first. When
 * they cannot be, nothing goes on screen and the island says so: a verse
 * number with missing words is worse than no change.
 */
export async function showHeardVerse(detection: DetectionResult): Promise<void> {
  const still = screenTicket()
  const verses = await loadHeard(detection)
  if (!still()) return
  if (verses.length > 0)
    bibleActions.showVerses(verses, heardTitle(verses, detection.is_chapter_only))
  else
    notify.warn(`Couldn't load ${detection.verse_ref}`, {
      id: "heard-load",
      detail: "Nothing changed on screen. Find it in the Bible search instead.",
    })
}

/** Where a heard verse says it came from, in Preview and in the schedule. */
const sourceOf = (d: DetectionResult): ScheduleSource =>
  d.source === "direct" ? "ai-direct" : "ai-semantic"

/** Put a heard verse, passage or chapter in Preview, leaving the screen as it is. */
export async function cueHeardVerse(detection: DetectionResult): Promise<void> {
  const still = previewTicket()
  const verses = await loadHeard(detection)
  if (!still()) return
  if (verses.length > 0)
    bibleActions.selectVerses(
      verses,
      heardTitle(verses, detection.is_chapter_only),
      sourceOf(detection),
    )
  else
    notify.warn(`Couldn't load ${detection.verse_ref}`, {
      id: "heard-load",
      detail: "Nothing changed in Preview. Find it in the Bible search instead.",
    })
}

/** The words a heard row names in the Bible picked now: its range, or its one verse. */
export async function loadHeard(detection: DetectionResult): Promise<Verse[]> {
  if (spanOf(detection).length > 1 && !detection.is_chapter_only) {
    const verses = await heardVerses([detection])
    if (verses.length > 0) return verses
  }
  try {
    const verse = await invoke<Verse | null>("get_verse", {
      translationId: useBibleStore.getState().activeTranslationId,
      bookNumber: detection.book_number,
      chapter: detection.chapter,
      verse: detection.verse,
    })
    return verse?.text ? [verse] : []
  } catch {
    return []
  }
}

/**
 * Add a heard verse, passage or chapter to the schedule as one item, with its
 * words loaded. A chapter adds its first verse, ready to be refined by the
 * verse heard next. When the words cannot be loaded the island says so.
 */
export async function addHeardVerse(detection: DetectionResult): Promise<void> {
  const verses = await loadHeard(detection)
  if (verses.length === 0) {
    notify.warn(`Couldn't load ${detection.verse_ref}`, {
      id: "heard-load",
      detail: "Nothing was added. Find it in the Bible search instead.",
    })
    return
  }
  useScheduleStore.getState().addScripture(verses, heardTitle(verses, detection.is_chapter_only), {
    source: sourceOf(detection),
    confidence: detection.confidence,
    isChapterOnly: detection.is_chapter_only,
  })
}

/**
 * Whether the frame on Program shows what a heard row names: the verse, a
 * page of the passage, or a verse of the chapter. `reference` is the frame's,
 * without its translation.
 */
export function heardShows(
  d: DetectionResult,
  reference: string,
  verses: readonly number[],
): boolean {
  if (reference === d.verse_ref) return true
  if (!reference.startsWith(`${d.book_name} ${d.chapter}:`)) return false
  if (d.is_chapter_only) return true
  const end = d.verse_end ?? d.verse
  return end > d.verse && verses.length > 0 && verses.every((v) => v >= d.verse && v <= end)
}

/**
 * The full song a detection names, or null when it cannot be loaded. The
 * island then says so, since the press that asked for it did nothing, unless
 * `still` says the operator has asked for something else since.
 */
export async function resolveHeardSong(
  detection: SongDetectionResult,
  still: () => boolean = () => true,
): Promise<Song | null> {
  let song: Song | null = null
  try {
    song = await invoke<Song | null>("get_song", {
      hymnal: detection.hymnalSlug,
      id: detection.songId,
    })
  } catch {
    song = null
  }
  if (!song && still())
    notify.warn(`Couldn't load ${detection.title}`, {
      id: "heard-load",
      detail: "Nothing changed. Find it in the song search instead.",
    })
  return song
}

/** Put a heard song's first stanza on screen, leaving Preview as it is. */
export async function showHeardSong(detection: SongDetectionResult): Promise<void> {
  const still = screenTicket()
  const song = await resolveHeardSong(detection, still)
  if (song && still()) scheduleActions.showSong(song, 0)
}

/** Put a heard song's first stanza in Preview, leaving the screen as it is. */
export async function cueHeardSong(detection: SongDetectionResult): Promise<void> {
  const still = previewTicket()
  const song = await resolveHeardSong(detection, still)
  if (song && still()) scheduleActions.cueSong(song, 0, { source: "ai-direct" })
}

/** What the Heard today piece draws: its top row, when its rows last moved, and how to draw the newest. */
interface HeardList {
  top: string | undefined
  movedAt: number
  catchUp: () => void
}

let list: HeardList | null = null

/** The piece says what it draws while it is on the desk. Returns how to take that back. */
export function drawsHeard(drawn: HeardList): () => void {
  list = drawn
  return () => {
    if (list === drawn) list = null
  }
}

/**
 * Put the top row of Heard today on screen, as its Show does. Returns false,
 * and the island says why, when nothing is heard, or when that row arrived
 * too recently for the operator to have seen it, so a press as a new verse
 * comes in does not show the new one by mistake. The piece holds its rows
 * still under a pointer, so a press then brings it up to date instead.
 */
export function showTopHeard(): boolean {
  const entries = currentHeardEntries()
  const top = entries.find((e) => e.at > practiceUntil)
  if (!top) {
    notify.info("Nothing heard yet", {
      id: "heard-top",
      detail: "Once a verse or song is heard, this key shows the newest one.",
    })
    return false
  }
  const held = list !== null && list.top !== entries[0]?.key
  if (held) list?.catchUp()
  if (held || pressedAt() - Math.max(top.at, list?.movedAt ?? 0) < SETTLE_MS) {
    notify.info("Something new was just heard", {
      id: "heard-top",
      detail: "Check Heard today, then press again to show it.",
    })
    return false
  }
  if (top.kind === "verse") void showHeardVerse(top.detection)
  else void showHeardSong(top.detection)
  return true
}
