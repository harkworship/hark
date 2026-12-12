import { invoke } from "@tauri-apps/api/core"
import { bibleActions } from "@/hooks/use-bible"
import { useBibleStore } from "@/stores/bible-store"
import { screenTicket } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { scheduleActions } from "@/stores/schedule-store"
import { keyOf as songKey, useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult, Song, SongDetectionResult, Verse } from "@/types"
import { SETTLE_MS } from "./island"
import { notify } from "./notify"

/** A row of Heard today: a verse or a song, with when it was last heard. */
export type HeardEntry =
  | { kind: "verse"; key: string; at: number; detection: DetectionResult }
  | { kind: "song"; key: string; at: number; detection: SongDetectionResult }

/**
 * Verses and songs together, newest heard first, as Heard today lists them.
 * Each list is already newest first, and the sort is stable, so rows heard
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
  return entries.sort((a, b) => b.at - a.at)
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
 * Put a heard verse on screen, leaving Preview as it is. A detection's
 * `verse_text` can be empty or partial, often on direct hits, so the full
 * verse is loaded first. When it cannot be, nothing goes on screen and the
 * island says so: a verse number with missing words is worse than no change.
 */
export async function showHeardVerse(detection: DetectionResult): Promise<void> {
  const still = screenTicket()
  const translationId = useBibleStore.getState().activeTranslationId
  let verse: Verse | null = null
  try {
    verse = await invoke<Verse | null>("get_verse", {
      translationId,
      bookNumber: detection.book_number,
      chapter: detection.chapter,
      verse: detection.verse,
    })
  } catch {
    verse = null
  }
  if (!still()) return
  if (verse?.text) bibleActions.showVerse(verse)
  else
    notify.warn(`Couldn't load ${detection.verse_ref}`, {
      id: "heard-load",
      detail: "Nothing changed on screen. Find it in the Bible search instead.",
    })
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

/**
 * Put the top row of Heard today on screen, as its Show does. Returns false,
 * and the island says why, when nothing is heard, or when that row arrived
 * too recently for the operator to have seen it, so a press as a new verse
 * comes in does not show the new one by mistake.
 */
export function showTopHeard(): boolean {
  const top = currentHeardEntries().find((e) => e.at > practiceUntil)
  if (!top) {
    notify.info("Nothing heard yet", {
      id: "heard-top",
      detail: "Once a verse or song is heard, this key shows the newest one.",
    })
    return false
  }
  if (Date.now() - top.at < SETTLE_MS) {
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
