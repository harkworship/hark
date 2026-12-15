import type { Verse } from "./bible"
import type { SongSection } from "./song"
import type { MediaItem } from "./media"
import type { Slide, SlideMaster } from "./presentation"
import type { VerseRenderData } from "./broadcast"
import type { HymnDisplayMode } from "@/lib/hymn-pairing"

export type ScheduleSource = "manual" | "ai-direct" | "ai-semantic" | "ai-cloud"

interface ScheduleItemBase {
  id: string
  source: ScheduleSource
  confidence: number
  addedAt: number
}

/** A scripture passage (one or more verses) in the service plan; reflows to ≥1 slide. */
export interface ScriptureScheduleItem extends ScheduleItemBase {
  kind: "scripture"
  /** The passage's verses in order; a single verse is `[verse]`. May be discontiguous. */
  verses: Verse[]
  reference: string
  /**
   * The translation's abbreviation when the passage was added. It labels the
   * words if that Bible is removed later.
   */
  translation?: string
  /** True when queued from a chapter-only detection (verse may be refined later). */
  isChapterOnly?: boolean
  /**
   * The schedule row a verse was stepped to from, through its chapter. Take
   * moves Preview on from that row, as it would from the row itself.
   */
  steppedFrom?: string
}

/** A hymn/song in the service plan (one slide per section). */
export interface SongScheduleItem extends ScheduleItemBase {
  kind: "song"
  songId: number
  /**
   * Owning hymnal slug, like "sda" or "popular". Optional so older persisted
   * items without it still load. `migrateScheduleItems` fills in "sda" for
   * those, so every item in memory has a slug.
   */
  hymnalSlug?: string
  number: number | null
  title: string
  sections: SongSection[]
  /**
   * Bilingual display mode captured at add or cue time. Absent means
   * "primary", the open song's language only, so older persisted items need
   * no migration. Read it as `item.displayMode ?? "primary"`.
   */
  displayMode?: HymnDisplayMode
  /**
   * The sibling-language sections paired by position with `sections`. Same
   * length, with `null` where a primary section has no counterpart. Captured
   * at add or cue time so the live output never re-fetches the sibling and
   * survives its deletion. Only set for "secondary" and "both".
   */
  pairedSections?: (SongSection | null)[]
  /**
   * Display name of the sibling hymnal (its `collection`), e.g. "Twi Hymnal".
   * Only set for "secondary" and "both".
   */
  pairedLabel?: string
}

/** An image/video in the service plan (one slide). */
export interface MediaScheduleItem extends ScheduleItemBase {
  kind: "media"
  media: MediaItem
}

/** A presentation in the service plan (one slide per slide). */
export interface PresentationScheduleItem extends ScheduleItemBase {
  kind: "presentation"
  presentationId: string
  title: string
  slides: Slide[]
  master: SlideMaster
  /** Deck canvas size (defaults to 1920×1080 when omitted in saved schedules). */
  size?: { w: number; h: number }
}

export type ScheduleItem =
  | ScriptureScheduleItem
  | SongScheduleItem
  | MediaScheduleItem
  | PresentationScheduleItem

/**
 * A frame built from a schedule item, which Preview and Program render.
 * `render` is the text layer, with empty segments for plain media. `media` is
 * an optional image or video layer drawn behind the text.
 */
export interface ScheduleSlide {
  id: string
  label: string
  render: VerseRenderData
  /** On a hymn slide, the section it shows part of. -1 is the title slide. */
  section?: number
  media?: MediaItem
  slide?: Slide
}
