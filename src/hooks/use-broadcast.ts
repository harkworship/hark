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

/**
 * The abbreviation of the translation some verse text is in. The picker may
 * have moved on since the text was loaded, so the label follows the text. An
 * unknown id falls back to the active translation.
 */
export function translationAbbrev(id: number | undefined): string {
  const found = useBibleStore.getState().translations.find((t) => t.id === id)
  return found?.abbreviation ?? currentTranslationAbbrev()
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
