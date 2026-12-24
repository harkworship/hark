/** What the schedule store holds. */
import type {
  ScheduleItem,
  Verse,
  ScheduleSource,
  Song,
  MediaItem,
  Presentation,
  Slide,
} from "@/types"
import type { HymnDisplayMode } from "@/lib/hymn-pairing"

/**
 * Where an on-air slide the deck no longer shows was: the id of the deck slide
 * before it, or null when it was first. Next airs the first shown slide after
 * `before` in the deck as it is now, so a slide added after the gap airs too.
 */
export interface LiveGap {
  before: string | null
}

export interface ScheduleState {
  items: ScheduleItem[]
  /** Schedule row the operator has opened/highlighted. */
  activeItemId: string | null
  /** ID of an item being flash-highlighted (e.g. duplicate add). */
  highlightedId: string | null

  /**
   * Cued and live hold item objects, not schedule ids, so content opened
   * outside the schedule (a hymn from the library, say) can be cued, taken live
   * and show its slides in the strip. Such an item is ephemeral and is not in
   * `items`.
   */
  cuedItem: ScheduleItem | null
  cuedIndex: number
  liveItem: ScheduleItem | null
  liveSlideIndex: number
  /**
   * The id of the deck slide that went on air, or null for other items. It is
   * kept apart from `liveSlideIndex`, the cursor that Next steps from. When the
   * on-air slide is hidden in the Studio the cursor moves to the slide before
   * the gap, but this still names the slide Program shows.
   */
  liveSlideId: string | null
  /**
   * Where the on-air slide was, while the deck no longer shows it: the id of
   * the slide before it in the deck. Later saves keep it pointing at a slide
   * still in the deck, so Next and Back step from the real neighbours. Null
   * while the on-air slide is shown.
   */
  liveGap: LiveGap | null

  // Pure setters
  addScripture: (
    verses: Verse[],
    reference: string,
    opts?: { source?: ScheduleSource; confidence?: number; isChapterOnly?: boolean },
  ) => void
  /** A song already in the schedule is skipped, unless `again` asks for a second copy. */
  addSong: (
    song: Song,
    opts?: { source?: ScheduleSource; confidence?: number; again?: boolean } & SongDisplayOpts,
  ) => void
  addMedia: (media: MediaItem, opts?: { source?: ScheduleSource }) => void
  /** Change this picture or clip's settings on its row, and on the copies cued and on screen. */
  updateMedia: (mediaId: string, patch: Partial<MediaItem>) => void
  addPresentation: (
    presentation: Presentation,
    opts?: { source?: ScheduleSource; at?: number },
  ) => void
  removeItem: (id: string) => void
  /** Puts a row where the row at `toIndex` is now. One already gone moves nothing. */
  moveItem: (id: string, toIndex: number) => void
  clearSchedule: () => void
  flashItem: (id: string) => void
  setActiveItem: (id: string | null) => void
  setCued: (item: ScheduleItem | null, index: number) => void
  setLive: (item: ScheduleItem | null, slideIndex: number) => void

  /** Find a scripture item holding every one of these verses of a chapter. Returns index or -1. */
  findDuplicateScripture: (bookNumber: number, chapter: number, ...verses: number[]) => number
  /**
   * Refine a chapter-only scripture item in place with the verses heard next,
   * one or a passage. Their translation is stored with their text, so the label
   * always names the translation the words are in.
   */
  updateEarlyRef: (verses: Verse[], reference: string) => boolean
  /**
   * Replace a presentation item's slides and title in place (summary
   * re-present). The live item keeps its slides until the next Take. Returns
   * false when no item carries that presentationId.
   */
  updatePresentationItem: (
    presentationId: string,
    slides: Slide[],
    title: string,
    size?: { w: number; h: number },
  ) => boolean
}

/**
 * Bilingual display options the caller passes when adding or cueing a song.
 * They come in as arguments so `schedule-store` never imports `song-store`,
 * which keeps the store imports acyclic. `present` in `search/songs.ts` (cueSong) and the
 * songs-tab Add button (addSong) read `displayMode` and `familySibling` from
 * the song store and pass them here. Schedule-strip drag-drop leaves them out,
 * which means "primary".
 */
export interface SongDisplayOpts {
  displayMode?: HymnDisplayMode
  sibling?: Song | null
}

/**
 * Cue only these sections of the song, by index, as one item. `source` says
 * where it came from, such as the heard card.
 */
export type CueSongOpts = SongDisplayOpts & { only?: number[]; source?: ScheduleSource }
