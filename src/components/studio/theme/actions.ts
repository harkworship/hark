/**
 * What the Theme Studio does to the draft: one undo step per change, the look
 * on trial, saving, the brand kit and the readability check. Components call
 * these instead of the store, so every change lands in the history.
 */
export { draft, shown, onStage, step, edit, stepForDrag, colourEdit } from "./actions/edit"
export { undo, redo } from "./actions/undo"
export type { TextRole, Words } from "./actions/text"
export { editsChorus, wordsOf, editWords, setVerse, setReference, setRole } from "./actions/text"
export {
  setBackground,
  editorGradient,
  themeGradient,
  themeGradientCss,
  setBackgroundGradient,
  setAdjust,
  setLayout,
  themeColours,
  setPhoto,
  removePicture,
  setFilter,
  setFocus,
  darkenPhoto,
  hasPicture,
  pictureWord,
} from "./actions/background"
export { dropPicks, pickPhoto, pickVideo, pickLogo, releasePhotos } from "./actions/uploads"
export {
  setLayer,
  updateOverlay,
  newLabel,
  addLabel,
  setLabel,
  removeLabel,
  logoOf,
  withLogo,
  placeLogo,
  removeOverlay,
} from "./actions/layers"
export {
  wearLook,
  tryLook,
  HOVER_DELAY_MS,
  hoverLook,
  hoverWith,
  unhoverLook,
  keepLook,
  leaveLook,
} from "./actions/trial"
export { playSpec, playLength, playTransition, startPlay, stopPlay } from "./actions/play"
export { askToLeave, openTheme, newTheme, deleteTheme, save, applyBrandKit } from "./actions/files"
export { isDirty } from "./dirty"
export { readCache, measureAll, scheduleMeasure, cancelMeasure } from "./actions/readability"
export type { SongPart } from "./actions/song"
export {
  scheduleRebuild,
  cancelRebuild,
  setSong,
  setSongLayout,
  withSongLayout,
  setIncludeChoruses,
  setSameAsVerses,
  resetChorus,
  setChorus,
  setLetterCase,
  showSlide,
  stepSlide,
  showPart,
  showHymn,
  rebuildHymn,
} from "./actions/song"
