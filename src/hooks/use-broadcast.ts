import { useBroadcastStore, pickThemeForKind } from "@/stores/broadcast-store"
import { useBibleStore } from "@/stores/bible-store"
import type { VerseRenderData } from "@/types"
import type { Verse } from "@/types"

export function toVerseRenderData(verse: Verse, translation: string): VerseRenderData {
  return {
    reference: `${verse.book_name} ${verse.chapter}:${verse.verse} (${translation})`,
    segments: [{ verseNumber: verse.verse, text: verse.text }],
  }
}

/** Resolve the active translation abbreviation (defaults to KJV). */
export function currentTranslationAbbrev(): string {
  const s = useBibleStore.getState()
  return s.translations.find((t) => t.id === s.activeTranslationId)?.abbreviation ?? "KJV"
}

/** The abbreviation of a translation on this computer, or undefined if it isn't here. */
export function knownTranslationAbbrev(id: number | undefined): string | undefined {
  return useBibleStore.getState().translations.find((t) => t.id === id)?.abbreviation
}

/**
 * The abbreviation of the translation some verse text is in. The picker may
 * have moved on since the text was loaded, so the label follows the text.
 * `saved` is the abbreviation kept with the text, for a Bible removed since.
 * A removed Bible with nothing saved gets no label rather than a wrong one.
 * Before the list loads, an unknown id falls back to the active translation.
 */
export function translationAbbrev(id: number | undefined, saved?: string): string {
  const found = knownTranslationAbbrev(id)
  if (found) return found
  if (saved) return saved
  const loaded = useBibleStore.getState().translations.length > 0
  return loaded && id !== undefined ? "" : currentTranslationAbbrev()
}

export const broadcastActions = {
  /** Stage a verse into Preview. It goes live only on Take. */
  stageVerse: (verse: Verse, translation?: string) =>
    useBroadcastStore
      .getState()
      .setPreview(
        toVerseRenderData(verse, translation ?? currentTranslationAbbrev()),
        null,
        null,
        "scripture",
      ),
  setPreview: (item: VerseRenderData | null) =>
    useBroadcastStore.getState().setPreview(item, null, null, "scripture"),
  take: () => useBroadcastStore.getState().take(),
  clearProgram: () => useBroadcastStore.getState().clearProgram(),
  getActiveTheme: () => {
    const s = useBroadcastStore.getState()
    return pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, s.programKind)
  },
}
