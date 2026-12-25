/** What the presentation store holds, one interface per job. */
import type {
  Presentation,
  Slide,
  SlideBackground,
  SlideMaster,
  SlideElement,
  TextElement,
  ShapeElement,
  PresentationTheme,
} from "@/types"
import type { TransitionSpec } from "@/types/transition"
import type { StateCreator } from "zustand"

/** The decks in the library. Saved. */
export interface LibraryState {
  items: Presentation[]
  addItems: (items: Presentation[]) => void
  upsert: (p: Presentation) => void
  removeItem: (id: string) => void
  /** Rename a deck in the library (persisted). */
  renameDeck: (id: string, title: string) => void
}

/** The deck themes, Hark's own and the ones made here. Saved. */
export interface ThemesState {
  themes: PresentationTheme[]
  activeThemeId: string | null
  applyTheme: (id: string) => void
  saveMasterAsTheme: (name: string) => void
  /** Overwrite an existing (custom) theme's master with the current draft's master. */
  overwriteTheme: (id: string) => void
  /**
   * Undo: put back a theme from before it was overwritten, if it hasn't been
   * changed since. `after` is the theme the overwrite left.
   */
  restoreTheme: (before: PresentationTheme, after: PresentationTheme) => boolean
  /** Delete one of your themes. A theme in `inUseThemeIds` is kept. */
  deleteTheme: (id: string) => void
  /** Themes today's sermon summary deck is drawn with. The summary deck sets it. These can't be deleted. */
  inUseThemeIds: string[]
  setInUseThemeIds: (ids: string[]) => void
  /** Theme seeded into NEW decks (persisted). */
  defaultPresentationThemeId: string | null
  setDefaultPresentationTheme: (id: string) => void
}

/** The theme designer. It reuses the editor's draft and master mode. */
export interface DesignerState {
  themeEditingId: string | null
  themeDraftName: string
  /** What the theme being designed is for. */
  themeDraftKind: "presentation" | "summary"
  openThemeDesigner: (themeId?: string, kind?: "presentation" | "summary") => void
  closeThemeDesigner: () => void
  saveThemeDesigner: () => void
  setThemeDraftName: (name: string) => void
}

/** The deck open in Studio, and what is picked in it. */
export interface EditorState {
  isEditorOpen: boolean
  editingId: string | null
  /** The deck Studio and the Presentation theme Studio both edit this draft. Their modals keep them apart. */
  draft: Presentation | null
  activeSlideId: string | null
  masterMode: boolean
  selectedIds: string[]
  openNew: () => void
  /** Opens the deck at the slide given, or at its first when it has no such slide. */
  openEditor: (id: string, slideId?: string) => void
  closeEditor: () => void
  saveEditor: () => void
  setActiveSlide: (slideId: string) => void
  setMasterMode: (on: boolean) => void
  setSelection: (ids: string[]) => void
  /** Transient editor build preview: replay the active slide's element builds. */
  buildPreviewToken: number
  buildPreviewing: boolean
  previewBuilds: () => void
  setTitle: (title: string) => void
  /** Change the draft deck's canvas shape (e.g. 16:9, 4:3, 1:1) and reflow elements. */
  setDeckSize: (size: { w: number; h: number }) => void
}

/** Undo and redo in the open deck. */
export interface HistoryState {
  past: Presentation[]
  future: Presentation[]
  snapshot: () => void
  undo: () => void
  redo: () => void
}

/** Changes to the elements of the slide or master being edited. Each takes one undo step. */
export interface ElementsState {
  addText: () => void
  /**
   * Add a photo to `place`, or to the master or slide being edited when no
   * place is given. Nothing is added when that slide is gone.
   */
  addImage: (src: string, naturalW: number, naturalH: number, place?: ElementPlace) => void
  addVideo: (src: string, path?: string) => void
  updateElement: (id: string, patch: Partial<SlideElement>, history?: boolean) => void
  /** Replace the edited element list (master or active slide) through a pure transform. */
  commitElements: (fn: (els: SlideElement[]) => SlideElement[], history?: boolean) => void
  /** Patch many elements at once, e.g. after a group drag. */
  patchElements: (patches: Record<string, Partial<SlideElement>>, history?: boolean) => void
  /** Add ready-made elements (paste, library) on top and select them. */
  addElements: (els: SlideElement[]) => void
}

/** Changes to the open deck's list of slides. Each takes one undo step. */
export interface SlidesState {
  /** Insert a slide after another one, or at the end. */
  insertSlide: (afterId: string | null, slide?: Slide) => void
  /** Swap a slide's content for a template, keeping its id and transition. */
  replaceSlide: (
    slideId: string,
    content: Pick<Slide, "background" | "elements">,
    history?: boolean,
  ) => void
  duplicateSlides: (ids: string[]) => void
  deleteSlides: (ids: string[]) => void
  /** Move the given slides, in deck order, so the first lands at `to` in the remaining list. */
  moveSlides: (ids: string[], to: number) => void
  setSlidesHidden: (ids: string[], hidden: boolean) => void
}

/** The open deck's master, backgrounds and transitions. Each change takes one undo step. */
export interface LookState {
  /** Merge into the master's default text/shape styles (new elements inherit these). */
  updateMasterTextDefaults: (patch: Partial<TextElement>, history?: boolean) => void
  updateMasterShapeDefaults: (patch: Partial<ShapeElement>, history?: boolean) => void
  /** Change the master as a whole, as one undo step. */
  replaceMaster: (change: (master: SlideMaster) => SlideMaster) => void
  /**
   * Merge a patch into the master's transition. A slider passes `history` false
   * after taking one snapshot when its drag starts.
   */
  updateMasterTransition: (patch: Partial<TransitionSpec>, history: boolean) => void
  /** Set the transition on some slides, or on every slide when `ids` is null. */
  setSlidesTransition: (ids: string[] | null, spec: TransitionSpec, history?: boolean) => void
  /** Set the background of the slide or master in view, or of `place`. */
  setSlideBackground: (bg: SlideBackground, history?: boolean, place?: ElementPlace) => void
  /** Give every slide this background. */
  setBackgroundOnAll: (bg: SlideBackground) => void
}

export type PresentationState = LibraryState &
  ThemesState &
  DesignerState &
  EditorState &
  HistoryState &
  ElementsState &
  SlidesState &
  LookState

/** Where an element goes: the master, or a slide by id. */
export interface ElementPlace {
  masterMode: boolean
  slideId: string | null
}

/** One part of the store. It reads and writes the whole of it. */
export type Part<T> = StateCreator<PresentationState, [], [], T>
