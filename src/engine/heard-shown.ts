import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { keyOf as songKey, useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult, SongDetectionResult, VerseRenderData } from "@/types"
import { heardShows } from "./heard-today"

/** A verse reference with its translation cut off: "John 3:16 (KJV)" is "John 3:16". */
function bareRef(reference: string): string {
  return reference.replace(/\s*\([^()]*\)$/, "")
}

/** Whether Program shows a heard verse: the verse, a page of its passage or its chapter. */
export function verseOnAir(d: DetectionResult, program: VerseRenderData | null): boolean {
  if (!program || program.song) return false
  const verses = program.segments.map((s) => s.verseNumber).filter((n) => n != null)
  return heardShows(d, bareRef(program.reference), verses)
}

/** Whether Program shows a heard song. One heard without its number matches by title. */
export function songOnAir(d: SongDetectionResult, program: VerseRenderData | null): boolean {
  const song = program?.song
  if (!song || song.title !== d.title) return false
  return song.number == null || d.number == null || String(song.number) === String(d.number)
}

/**
 * A heard verse or song can go on air from anywhere: Show on its card, Heard
 * today, the schedule, search. Mark it shown whenever Program lands on it.
 * Returns the stop.
 */
export function startHeardShown(): () => void {
  return useBroadcastStore.subscribe(({ program }, prev) => {
    if (!program || program === prev.program) return
    const verses = useDetectionStore.getState()
    for (const d of verses.detections) if (verseOnAir(d, program)) verses.markShown(d.verse_ref)
    const songs = useSongDetectionStore.getState()
    for (const d of songs.songDetections) if (songOnAir(d, program)) songs.markShown(songKey(d))
  })
}
