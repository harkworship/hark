/** Clearing the schedule or Heard today, with an Undo in the island for a slip. */
import { currentPreviewRevision, useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { rowOf, useScheduleStore } from "@/stores/schedule-store"
import { keyOf, useSongDetectionStore } from "@/stores/song-detection-store"
import type { ScheduleItem } from "@/types"
import { notify } from "./notify"
import { UNDO_MS } from "./sermon-timer"

const deckOf = (i: ScheduleItem) => (i.kind === "presentation" ? i.presentationId : null)

/** Whether two rows are the same file or deck, which the schedule holds once. */
function sameThing(a: ScheduleItem, b: ScheduleItem): boolean {
  if (a.kind === "media" && b.kind === "media") return a.media.id === b.media.id
  return deckOf(a) !== null && deckOf(a) === deckOf(b)
}

/**
 * Empty the schedule. Undo puts the rows back above anything added since, and
 * Preview too when the clear emptied it and nothing has gone there since. The
 * screen is not touched either way.
 */
export function clearSchedule(): void {
  const was = useScheduleStore.getState()
  if (was.items.length === 0) return
  const { preview, previewMedia, previewSlide, previewKind } = useBroadcastStore.getState()
  const decks = new Set(usePresentationStore.getState().items.map((p) => p.id))
  was.clearSchedule()
  const previewRev = currentPreviewRevision()

  const undo = () => {
    const now = useScheduleStore.getState()
    const left = new Set(usePresentationStore.getState().items.map((p) => p.id))
    const rows = was.items.filter((row) => {
      const deck = deckOf(row)
      // A deck deleted meanwhile has no slides left to show.
      if (deck && decks.has(deck) && !left.has(deck)) return false
      return !now.items.some((i) => sameThing(i, row))
    })
    const items = [...rows, ...now.items]
    const back = (id: string | null) => (items.some((i) => i.id === id) ? id : null)
    useScheduleStore.setState({ items, activeItemId: now.activeItemId ?? back(was.activeItemId) })
    // The clear took the cue only if it was a row, and with it Preview.
    if (rowOf(items, was.cuedItem) < 0 || currentPreviewRevision() !== previewRev) return
    now.setCued(was.cuedItem, was.cuedIndex)
    useBroadcastStore.getState().setPreview(preview, previewMedia, previewSlide, previewKind)
  }
  notify.info("Schedule cleared", {
    id: "schedule-cleared",
    ms: UNDO_MS,
    action: { label: "Undo", run: undo },
  })
}

/** Today's verses or songs with the cleared ones back under what was heard since. */
function under<T>(now: T[], was: T[], key: (row: T) => string): T[] {
  const heard = new Set(now.map(key))
  return [...now, ...was.filter((row) => !heard.has(key(row)))].slice(0, 50)
}

/** Empty Heard today. Undo puts the rows back under anything heard since. */
export function clearHeardToday(): void {
  const verses = useDetectionStore.getState()
  const songs = useSongDetectionStore.getState()
  if (verses.detections.length + songs.songDetections.length === 0) return
  verses.clearDetections()
  songs.clearSongDetections()

  const undo = () => {
    useDetectionStore.setState((s) => ({
      detections: under(s.detections, verses.detections, (d) => d.verse_ref),
      heardAt: { ...verses.heardAt, ...s.heardAt },
      shownAt: { ...verses.shownAt, ...s.shownAt },
    }))
    useSongDetectionStore.setState((s) => ({
      songDetections: under(s.songDetections, songs.songDetections, keyOf),
      heardAt: { ...songs.heardAt, ...s.heardAt },
      shownAt: { ...songs.shownAt, ...s.shownAt },
    }))
  }
  notify.info("Heard today cleared", {
    id: "heard-cleared",
    ms: UNDO_MS,
    action: { label: "Undo", run: undo },
  })
}
