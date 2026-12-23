import { useBibleStore } from "@/stores/bible-store"
import type { Verse, VerseRenderData } from "@/types"

export function toVerseRenderData(verse: Verse, translation: string): VerseRenderData {
  return {
    reference: `${verse.book_name} ${verse.chapter}:${verse.verse} (${translation})`,
    segments: [{ verseNumber: verse.verse, text: verse.text }],
  }
}

/** The abbreviation of a translation on this computer, or undefined if it isn't here. */
export function knownTranslationAbbrev(id: number | undefined): string | undefined {
  return useBibleStore.getState().translations.find((t) => t.id === id)?.abbreviation
}

/**
 * The abbreviation of the translation some verse text is in. The picker may
 * have moved on since the text was loaded, so the label follows the text.
 * `saved` is the abbreviation kept with the text, for a Bible removed since.
 * Text saved without a translation takes the active one's. A Bible that isn't
 * in the list, or a list that isn't here, gives no label rather than a wrong one.
 */
export function translationAbbrev(id: number | undefined, saved?: string): string {
  if (id !== undefined) return knownTranslationAbbrev(id) || saved || ""
  return saved || knownTranslationAbbrev(useBibleStore.getState().activeTranslationId) || ""
}
