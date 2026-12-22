/** The decks, the deck themes and the deck open in Studio. The parts live in `presentation/`. */
export { usePresentationStore } from "./presentation/store"
export type { ElementPlace } from "./presentation/state"
export { blankPresentation, defaultMaster } from "./presentation/new-parts"
export {
  flushPresentations,
  hydratePresentations,
  savedSlidePaths,
  saveLibraryNow,
  writeBeforeLibrary,
} from "./presentation/deck-files"
export { flushPresentationThemes, hydratePresentationThemes } from "./presentation/theme-file"
export { afterDeckCleanup, cleanupRenderedDecks } from "./presentation/rendered-decks"
