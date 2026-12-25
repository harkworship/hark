export interface DetectionResult {
  verse_ref: string
  verse_text: string
  book_name: string
  book_number: number
  chapter: number
  verse: number
  /** The last verse of a range, clamped to the chapter. Absent for one verse. */
  verse_end?: number
  confidence: number
  source: "direct" | "quote" | "vector"
  auto_queued: boolean
  transcript_snippet: string
  /** A chapter named without a verse. `verse` is 1 and may be refined later. */
  is_chapter_only: boolean
  /**
   * The words named no chapter ("verse two"), so it's the one of a passage
   * already sent. A song put up since may be what they meant.
   */
  from_memory?: boolean
  /**
   * The translation `verse_text` is in, or 0 when there is no text. The
   * picker may have moved on since.
   */
  translation_id: number
}

export interface ReadingAdvance {
  /** The translation the text is in: the one its chapter was loaded in. */
  translation_id: number
  book_number: number
  book_name: string
  chapter: number
  verse: number
  verse_text: string
  reference: string
  confidence: number
}

/** What semantic_search sends back. words_failed: the word search broke but vector hits came. */
export interface MeaningReply {
  hits: SemanticSearchResult[]
  words_failed: boolean
}

export interface SemanticSearchResult {
  verse_ref: string
  verse_text: string
  book_name: string
  book_number: number
  chapter: number
  verse: number
  similarity: number
}
