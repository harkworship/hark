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
  /** True when queued from a chapter-only detection (verse may be refined later). */
  isChapterOnly?: boolean
}

/** A hymn/song in the service plan (one slide per section). */
export interface SongScheduleItem extends ScheduleItemBase {
  kind: "song"
  songId: number
  /**
   * Owning hymnal slug (e.g. "sda", "popular"). Optional so that legacy
   * persisted items (which lack this field) can still be loaded; migration in
   * `migrateScheduleItems` back-fills "sda" for any item that lacks it, so at
   * runtime all in-memory items always have a slug.
   */
  hymnalSlug?: string
  number: number | null
  title: string
  sections: SongSection[]
  /**
   * Bilingual display mode captured at add/cue time. Optional — absent means
   * "primary" (the open song's language only), so legacy persisted items need
   * no migration. Read via `item.displayMode ?? "primary"`.
   */
  displayMode?: HymnDisplayMode
  /**
   * The sibling-language sections ordinally paired to `sections` (same length;
   * a primary section with no counterpart is `null`). Snapshotted at add/cue so
   * the live output is deletion-safe (no re-fetch of the sibling at render
   * time). Only present for "secondary"/"both" modes.
   */
  pairedSections?: (SongSection | null)[]
  /**
   * Display name of the sibling hymnal (its `collection`), e.g. "Twi Hymnal".
   * Only present for "secondary"/"both" modes.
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
}

export type ScheduleItem =
  | ScriptureScheduleItem
  | SongScheduleItem
  | MediaScheduleItem
  | PresentationScheduleItem

/**
 * A presentable frame derived from a schedule item — what Preview/Program
 * render. `render` is the text layer (empty segments for pure media); `media`
 * is an optional image/video layer drawn behind the text.
 */
export interface ScheduleSlide {
  id: string
  label: string
  render: VerseRenderData
  media?: MediaItem
  slide?: Slide
}
