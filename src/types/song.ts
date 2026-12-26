export type SongSectionKind = "verse" | "refrain" | "chorus" | "bridge" | "other"

export interface SongSection {
  position: number
  /** Display label, e.g. "Verse 1", "Refrain". */
  label: string
  /** Section kind; widened to string since the backend stores raw values. */
  kind: SongSectionKind | string
  /** Lyric lines joined by "\n". */
  text: string
}

/** A lightweight song row for list/search results (no sections). */
export interface SongSummary {
  id: number
  number: number | null
  title: string
  /** The owning hymnal's display name (e.g. "SDA Hymnal"). */
  collection: string
  /** The owning hymnal's stable slug (e.g. "sda"); required to fetch the song. */
  hymnalSlug: string
}

/** A search hit with enough to show a row: the first line and how many verses. A chorus isn't one. */
export interface SongHit extends SongSummary {
  firstLine: string | null
  verses: number
}

/** A full song with all of its sections, for presentation. */
export interface Song extends SongSummary {
  sections: SongSection[]
}

/** A live-detected hymn/song reference from the `song_detections` event. */
export interface SongDetectionResult {
  hymnalSlug: string
  songId: number
  number: number | null
  title: string
  collection: string
  confidence: number
  /** "similar" is a title only sounded like: Heard today lists it, no card opens. */
  source: "hymn-number" | "hymn-code" | "title" | "similar"
  autoQueued: boolean
  transcriptSnippet: string
}

/** A hymn number or code that was called and Hark can't show. */
export interface HymnalMissing {
  /** The hymnal's name as the operator knows it, e.g. "Methodist Hymn Book". */
  hymnal: string
  /** The hymn number, when a number was said. */
  number?: number | null
  /** The code, as in "N31", when a code was said instead. */
  code?: string | null
  /** Hark doesn't have the hymnal, it is turned off, or Hark's copy has no such hymn. */
  lacks: "hymnal" | "off" | "song"
}

/** A hymnal/collection the song library can browse and search within. */
export interface HymnalInfo {
  /** Stable identifier used in commands (e.g. "sda", "popular"). */
  slug: string
  /** Display name (e.g. "SDA Hymnal"). */
  name: string
  /** BCP-47-ish language tag (e.g. "en"). */
  language: string
  /** Optional family/grouping (e.g. denomination), null when ungrouped. */
  family: string | null
  /** True for bundled hymnals shipped with the app. */
  builtin: boolean
  /** Sort weight within the builtin/user groups (lower first). */
  sortOrder: number
  /** Number of songs in this hymnal. */
  songCount: number
}
