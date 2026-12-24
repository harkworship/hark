import { booksOf } from "@/search/data"
import { useBibleStore } from "@/stores/bible-store"

/**
 * Read the active Bible's book names at start and at each Bible switch, ahead
 * of Search and the Bible picker. Both read a typed reference in those names,
 * so neither has its field until they are in, and letters typed meanwhile are
 * lost.
 */
export function startBookNames(): () => void {
  void booksOf(useBibleStore.getState().activeTranslationId)
  return useBibleStore.subscribe((s, prev) => {
    if (s.activeTranslationId !== prev.activeTranslationId) void booksOf(s.activeTranslationId)
  })
}
