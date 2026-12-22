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

export interface DetectionStatus {
  has_direct: boolean
  has_semantic: boolean
  paraphrase_enabled?: boolean
  embedder_device?: string
  whisper_device?: string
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
