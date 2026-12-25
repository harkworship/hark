/** The decks, the deck themes and the deck open in Studio. The parts live in `presentation/`. */
export { usePresentationStore } from "./presentation/store"
export type { ElementPlace } from "./presentation/state"
export { editableElements } from "./presentation/edit-elements"
export { blankPresentation, defaultMaster } from "./presentation/new-parts"
export {
  flushPresentations,
  hydratePresentations,
  libraryLoaded,
  libraryOnDisk,
  libraryReadFromDisk,
  savedSlidePaths,
  saveLibraryNow,
  writeBeforeLibrary,
} from "./presentation/deck-files"
export { flushPresentationThemes, hydratePresentationThemes } from "./presentation/theme-file"
