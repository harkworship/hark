import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import {
  firstBad,
  isPresentation,
  isPresentationTheme,
  withMasterDefaults,
} from "@/lib/saved-shape"
import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import type {
  Presentation,
  Slide,
  SlideBackground,
  SlideMaster,
  SlideElement,
  TextElement,
  ImageElement,
  VideoElement,
  ShapeElement,
  PresentationTheme,
  ScheduleItem,
} from "@/types"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import { setNestedValue } from "@/lib/nested"
import { scheduleFileRead } from "@/stores/schedule-store"
import { flattenParagraphs, stripRunProp, RUN_STYLE_KEYS, type RunStyleKey } from "@/lib/rich-text"
import { SAMPLE_PRESENTATION } from "@/lib/sample-presentation"
import { BUILTIN_PRESENTATION_THEMES } from "@/lib/builtin-presentation-themes"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { migratePresentation } from "@/lib/presentation-migrate"
import type { TransitionSpec } from "@/types/transition"

function uid(): string {
  return crypto.randomUUID()
}

/** Auto-dismiss timer for the editor's transient build preview. */
let buildPreviewTimer: ReturnType<typeof setTimeout> | null = null

export function defaultMaster(): SlideMaster {
  return {
    background: { type: "solid", color: "#000000", gradient: null, image: null },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  }
}

function blankSlide(master?: SlideMaster): Slide {
  return {
    id: uid(),
    background: master
      ? structuredClone(master.background)
      : { type: "solid", color: "#000000", gradient: null, image: null },
    elements: [],
  }
}

/** A new, empty deck with a master and a single slide inheriting it. */
export function blankPresentation(): Presentation {
  const now = Date.now()
  const master = defaultMaster()
  return {
    id: uid(),
    title: "Untitled Presentation",
    size: { w: SLIDE_W, h: SLIDE_H },
    master,
    createdAt: now,
    updatedAt: now,
    slides: [blankSlide(master)],
  }
}

function nextZ(elements: SlideElement[]): number {
  return elements.reduce((m, e) => Math.max(m, e.zIndex), 0) + 1
}

function centered(w: number, h: number) {
  return { x: Math.round((SLIDE_W - w) / 2), y: Math.round((SLIDE_H - h) / 2) }
}

function makeText(elements: SlideElement[], defaults: Partial<TextElement> = {}): TextElement {
  const w = 1000
  const h = 200
  return {
    id: uid(),
    type: "text",
    ...centered(w, h),
    w,
    h,
    rotation: 0,
    opacity: 1,
    zIndex: nextZ(elements),
    text: "New text",
    fontFamily: "Inter, sans-serif",
    fontSize: 72,
    fontWeight: 600,
    color: "#ffffff",
    italic: false,
    underline: false,
    align: "center",
    vAlign: "middle",
    lineHeight: 1.2,
    letterSpacing: 0,
    list: "none",
    shadow: null,
    outline: null,
    ...defaults,
  }
}

function makeShape(
  elements: SlideElement[],
  shape: ShapeElement["shape"],
  defaults: Partial<ShapeElement> = {},
): ShapeElement {
  const w = shape === "line" ? 600 : shape === "ellipse" ? 300 : 400
  const h = shape === "line" ? 40 : 300
  return {
    id: uid(),
    type: "shape",
    ...centered(w, h),
    w,
    h,
    rotation: 0,
    opacity: 1,
    zIndex: nextZ(elements),
    shape,
    fill: "#38d6ff",
    fillType: "solid",
    fillGradient: null,
    stroke: "#38d6ff",
    strokeWidth: shape === "line" ? 6 : 0,
    radius: 12,
    shadow: null,
    startAngle: 0,
    endAngle: 360,
    lineCap: "round",
    ...defaults,
  }
}

function makeImage(
  elements: SlideElement[],
  src: string,
  naturalW: number,
  naturalH: number,
): ImageElement {
  const maxW = SLIDE_W * 0.7
  const maxH = SLIDE_H * 0.7
  const ratio = Math.min(maxW / naturalW, maxH / naturalH, 1)
  const w = Math.round(naturalW * ratio) || 600
  const h = Math.round(naturalH * ratio) || 400
  return {
    id: uid(),
    type: "image",
    ...centered(w, h),
    w,
    h,
    rotation: 0,
    opacity: 1,
    zIndex: nextZ(elements),
    src,
    fit: "contain",
    natural: naturalW > 0 && naturalH > 0 ? { w: naturalW, h: naturalH } : undefined,
  }
}

function makeVideo(elements: SlideElement[], src: string, path?: string): VideoElement {
  const w = Math.round(SLIDE_W * 0.5)
  const h = Math.round((w * 9) / 16)
  return {
    id: uid(),
    type: "video",
    ...centered(w, h),
    w,
    h,
    rotation: 0,
    opacity: 1,
    zIndex: nextZ(elements),
    src,
    path,
    fit: "contain",
    loop: true,
    mute: true,
  }
}

const HISTORY_LIMIT = 50

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false
  const ak = Object.keys(a)
  if (ak.length !== Object.keys(b).length) return false
  return ak.every((k) =>
    sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  )
}

/** The slide that was open when each history entry was taken. */
const activeAt = new WeakMap<Presentation, string | null>()

/**
 * The slide to open after Undo or Redo moves from `from` to `to`. The slide
 * that was open when `to` was taken comes first, then the one open now. If
 * neither is in the deck any more, the slide at the same place opens.
 */
function restoredActive(from: Presentation, to: Presentation, current: string | null) {
  const has = (id: string | null | undefined): id is string =>
    !!id && to.slides.some((s) => s.id === id)
  const remembered = activeAt.get(to)
  if (has(remembered)) return remembered
  if (has(current)) return current
  const at = Math.max(
    0,
    from.slides.findIndex((s) => s.id === current),
  )
  return to.slides[Math.min(at, to.slides.length - 1)]?.id ?? null
}

interface PresentationState {
  // Library (persisted)
  items: Presentation[]
  addItems: (items: Presentation[]) => void
  upsert: (p: Presentation) => void
  removeItem: (id: string) => void
  /** Rename a deck in the library (persisted). */
  renameDeck: (id: string, title: string) => void

  // Theme library (persisted, builtin + custom)
  themes: PresentationTheme[]
  activeThemeId: string | null
  applyTheme: (id: string) => void
  saveMasterAsTheme: (name: string) => void
  /** Overwrite an existing (custom) theme's master with the current draft's master. */
  overwriteTheme: (id: string) => void
  deleteTheme: (id: string) => void
  renameTheme: (id: string, name: string) => void
  /** Theme seeded into NEW decks (persisted). */
  defaultPresentationThemeId: string | null
  setDefaultPresentationTheme: (id: string) => void

  // Theme designer. Reuses the editor draft and master mode.
  themeEditingId: string | null
  themeDraftName: string
  openThemeDesigner: (themeId?: string) => void
  closeThemeDesigner: () => void
  saveThemeDesigner: () => void
  setThemeDraftName: (name: string) => void

  // Editor
  isEditorOpen: boolean
  editingId: string | null
  draft: Presentation | null
  activeSlideId: string | null
  masterMode: boolean
  selectedIds: string[]
  past: Presentation[]
  future: Presentation[]

  openNew: () => void
  openEditor: (id: string) => void
  closeEditor: () => void
  saveEditor: () => void

  setActiveSlide: (slideId: string) => void
  setMasterMode: (on: boolean) => void
  setSelection: (ids: string[]) => void

  addSlide: () => void
  duplicateSlide: (slideId: string) => void
  deleteSlide: (slideId: string) => void
  reorderSlides: (from: number, to: number) => void

  addText: () => void
  addShape: (shape: ShapeElement["shape"]) => void
  /**
   * Add a photo to `place`, or to the master or slide being edited when no
   * place is given. Nothing is added when that slide is gone.
   */
  addImage: (src: string, naturalW: number, naturalH: number, place?: ElementPlace) => void
  addVideo: (src: string, path?: string) => void
  updateElement: (id: string, patch: Partial<SlideElement>, history?: boolean) => void
  updateElementNested: (id: string, path: string, value: unknown, history?: boolean) => void
  updateSlideBackgroundNested: (path: string, value: unknown) => void
  /** Copy the master background onto the active slide (re-inherit after an override). */
  resetSlideBackgroundToMaster: () => void
  /** Merge into the master's default text/shape styles (new elements inherit these). */
  updateMasterTextDefaults: (patch: Partial<TextElement>, history?: boolean) => void
  updateMasterShapeDefaults: (patch: Partial<ShapeElement>, history?: boolean) => void
  /**
   * Merge a patch into the master's (master mode) or active slide's transition.
   * A slider passes `history` false after taking one snapshot when its drag starts.
   */
  updateTransition: (patch: Partial<TransitionSpec>, history?: boolean) => void
  /** Transient editor build preview: replay the active slide's element builds. */
  buildPreviewToken: number
  buildPreviewing: boolean
  previewBuilds: () => void
  setTitle: (title: string) => void

  snapshot: () => void
  undo: () => void
  redo: () => void

  // Studio actions. Each takes one undo step.
  /** Replace the edited element list (master or active slide) through a pure transform. */
  commitElements: (fn: (els: SlideElement[]) => SlideElement[], history?: boolean) => void
  /** Patch many elements at once, e.g. after a group drag. */
  patchElements: (patches: Record<string, Partial<SlideElement>>, history?: boolean) => void
  /** Add ready-made elements (paste, library) on top and select them. */
  addElements: (els: SlideElement[]) => void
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
  /** Set the transition on some slides, or on every slide when `ids` is null. */
  setSlidesTransition: (ids: string[] | null, spec: TransitionSpec, history?: boolean) => void
  setSlideBackground: (bg: SlideBackground, history?: boolean) => void
  /** Give every slide this background. */
  setBackgroundOnAll: (bg: SlideBackground) => void
}

/** Where an element goes: the master, or a slide by id. */
export interface ElementPlace {
  masterMode: boolean
  slideId: string | null
}

/** The elements being edited, either the master's or the active slide's. */
function editableElements(s: PresentationState): SlideElement[] {
  if (!s.draft) return []
  if (s.masterMode) return s.draft.master.elements
  return s.draft.slides.find((x) => x.id === s.activeSlideId)?.elements ?? []
}

/** Apply an element-list transform to the master or the active slide. */
function withEditableElements(
  draft: Presentation,
  masterMode: boolean,
  activeSlideId: string | null,
  fn: (els: SlideElement[]) => SlideElement[],
): Presentation {
  if (masterMode) {
    return { ...draft, master: { ...draft.master, elements: fn(draft.master.elements) } }
  }
  return {
    ...draft,
    slides: draft.slides.map((s) =>
      s.id === activeSlideId ? { ...s, elements: fn(s.elements) } : s,
    ),
  }
}

/**
 * Merge a patch into an element and keep a text element's flat `text` and rich
 * `paragraphs` in sync. Setting `paragraphs` refreshes `text` from the runs. A
 * plain `text` edit with no `paragraphs` in the patch drops any rich content,
 * because the simple editor flattens styling. The rich editor edits
 * `paragraphs` directly so styling survives.
 */
function applyElementPatch(el: SlideElement, patch: Partial<SlideElement>): SlideElement {
  const next = { ...el, ...patch } as SlideElement
  if (next.type === "text") {
    if ("paragraphs" in patch && next.paragraphs && next.paragraphs.length > 0) {
      next.text = flattenParagraphs(next.paragraphs)
    } else if ("text" in patch && !("paragraphs" in patch)) {
      next.paragraphs = undefined
    } else if (next.paragraphs && next.paragraphs.length > 0) {
      // A box-level text-style change (e.g. inspector "Color") should restyle the
      // whole box, so clear that property's per-run overrides and let the default win.
      const touched = RUN_STYLE_KEYS.filter((k) => k in patch) as RunStyleKey[]
      let paras = next.paragraphs
      for (const key of touched) paras = stripRunProp(paras, key)
      next.paragraphs = paras
    }
  }
  return next
}

/** Recompute a rendered-PowerPoint deck's slide image URLs from their on-disk paths. */
function rehydratePptxDeck(p: Presentation): Presentation {
  if (p.source?.kind !== "pptx") return p
  const { slidePaths, renderedAt } = p.source
  return {
    ...p,
    slides: p.slides.map((s, i) =>
      slidePaths[i] && s.background.type === "image"
        ? {
            ...s,
            background: {
              ...s.background,
              // `?v=` busts the webview cache so an edited deck shows fresh frames.
              image: {
                src: `${convertFileSrc(slidePaths[i])}?v=${renderedAt}`,
                fit: s.background.image?.fit ?? "contain",
              },
            },
          }
        : s,
    ),
  }
}

export const usePresentationStore = create<PresentationState>((set, get) => ({
  items: [SAMPLE_PRESENTATION],
  addItems: (incoming) =>
    set((state) => {
      const seen = new Set(state.items.map((i) => i.id))
      const fresh = incoming.filter((i) => !seen.has(i.id))
      return { items: [...fresh, ...state.items] }
    }),
  upsert: (p) =>
    set((state) => {
      const exists = state.items.some((i) => i.id === p.id)
      return {
        items: exists ? state.items.map((i) => (i.id === p.id ? p : i)) : [p, ...state.items],
      }
    }),
  removeItem: (id) => set((state) => ({ items: state.items.filter((i) => i.id !== id) })),
  renameDeck: (id, title) => {
    const trimmed = title.trim()
    if (!trimmed) return
    set((state) => ({
      items: state.items.map((i) =>
        i.id === id ? { ...i, title: trimmed, updatedAt: Date.now() } : i,
      ),
    }))
  },

  // Theme library
  themes: [...BUILTIN_PRESENTATION_THEMES],
  activeThemeId: null,
  applyTheme: (id) => {
    const { themes, draft } = get()
    const theme = themes.find((t) => t.id === id)
    if (!theme || !draft) return
    get().snapshot()
    const master = structuredClone(theme.master)
    const slides = draft.slides.map((s) => ({
      ...s,
      background: structuredClone(master.background),
    }))
    set({ draft: { ...draft, master, slides }, activeThemeId: id })
  },
  saveMasterAsTheme: (name) => {
    const { draft, themes } = get()
    if (!draft) return
    const now = Date.now()
    const theme: PresentationTheme = {
      id: uid(),
      name: name.trim() || "Untitled theme",
      builtin: false,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      master: structuredClone(draft.master),
    }
    set({ themes: [...themes, theme], activeThemeId: theme.id })
  },
  overwriteTheme: (id) => {
    const { draft, themes } = get()
    if (!draft) return
    const theme = themes.find((t) => t.id === id)
    if (!theme || theme.builtin) return // built-ins can't be overwritten
    set({
      themes: themes.map((t) =>
        t.id === id ? { ...t, master: structuredClone(draft.master), updatedAt: Date.now() } : t,
      ),
    })
  },
  deleteTheme: (id) =>
    set((state) => {
      const gone = state.themes.find((t) => t.id === id && !t.builtin)
      if (!gone) return state
      return {
        themes: state.themes.filter((t) => t.id !== id),
        // A deleted default goes back to the first built-in, so new decks still get a master.
        defaultPresentationThemeId:
          state.defaultPresentationThemeId === id
            ? BUILTIN_PRESENTATION_THEMES[0].id
            : state.defaultPresentationThemeId,
      }
    }),
  renameTheme: (id, name) =>
    set((state) => ({
      themes: state.themes.map((t) =>
        t.id === id && !t.builtin ? { ...t, name, updatedAt: Date.now() } : t,
      ),
    })),
  // Blank (Black) is the default theme. New decks and the theme designer open
  // to it instead of a styled preset.
  defaultPresentationThemeId: "builtin-pres-black",
  setDefaultPresentationTheme: (id) => set({ defaultPresentationThemeId: id }),

  // Theme designer. Reuses the editor draft and master mode.
  themeEditingId: null,
  themeDraftName: "",
  openThemeDesigner: (themeId) => {
    const theme = themeId ? get().themes.find((t) => t.id === themeId) : undefined
    const master = theme ? structuredClone(theme.master) : defaultMaster()
    const sample = blankSlide(master)
    const now = Date.now()
    set({
      // Reuse the editor's draft and master mode, so the Slides parts edit
      // `draft.master` directly. isEditorOpen stays false, so the deck Studio
      // stays closed and the presentation theme Studio shows this draft.
      draft: {
        id: uid(),
        title: "Theme",
        size: { w: SLIDE_W, h: SLIDE_H },
        master,
        slides: [sample],
        createdAt: now,
        updatedAt: now,
      },
      activeSlideId: sample.id,
      masterMode: true,
      selectedIds: [],
      past: [],
      future: [],
      themeEditingId: theme?.id ?? "new",
      themeDraftName: theme?.name ?? "New theme",
    })
  },
  closeThemeDesigner: () =>
    set({
      draft: null,
      activeSlideId: null,
      masterMode: false,
      selectedIds: [],
      past: [],
      future: [],
      themeEditingId: null,
    }),
  saveThemeDesigner: () => {
    const { draft, themeEditingId, themeDraftName, themes } = get()
    if (!draft) return
    const now = Date.now()
    const master = structuredClone(draft.master)
    const existing = themes.find((t) => t.id === themeEditingId)
    if (!existing || existing.builtin) {
      // A new theme or an edited built-in saves as a new custom theme.
      const theme: PresentationTheme = {
        id: uid(),
        name: themeDraftName.trim() || "Untitled theme",
        builtin: false,
        pinned: false,
        createdAt: now,
        updatedAt: now,
        master,
      }
      set((s) => ({ themes: [...s.themes, theme], themeEditingId: theme.id }))
    } else {
      set((s) => ({
        themes: s.themes.map((t) =>
          t.id === themeEditingId
            ? { ...t, name: themeDraftName.trim() || t.name, master, updatedAt: now }
            : t,
        ),
      }))
    }
  },
  setThemeDraftName: (themeDraftName) => set({ themeDraftName }),

  // Editor
  isEditorOpen: false,
  editingId: null,
  draft: null,
  activeSlideId: null,
  masterMode: false,
  selectedIds: [],
  past: [],
  future: [],
  buildPreviewToken: 0,
  buildPreviewing: false,

  openNew: () => {
    const p = blankPresentation()
    // Seed the new deck from the default presentation theme, if one is set.
    const { defaultPresentationThemeId, themes } = get()
    const theme = defaultPresentationThemeId
      ? themes.find((t) => t.id === defaultPresentationThemeId)
      : null
    if (theme) {
      p.master = structuredClone(theme.master)
      p.slides = p.slides.map((s) => ({
        ...s,
        background: structuredClone(theme.master.background),
      }))
    }
    set({
      isEditorOpen: true,
      themeEditingId: null,
      // A deck does not record its theme, so none counts as applied until one
      // is applied or saved in this deck. Otherwise "Update theme" would
      // overwrite a theme this deck never used.
      activeThemeId: null,
      editingId: p.id,
      draft: p,
      activeSlideId: p.slides[0]?.id ?? null,
      masterMode: false,
      selectedIds: [],
      past: [],
      future: [],
    })
  },
  openEditor: (id) => {
    const found = get().items.find((i) => i.id === id)
    if (!found) return
    const draft = migratePresentation(structuredClone(found), defaultMaster)
    set({
      isEditorOpen: true,
      themeEditingId: null,
      activeThemeId: null,
      editingId: id,
      draft,
      activeSlideId: draft.slides[0]?.id ?? null,
      masterMode: false,
      selectedIds: [],
      past: [],
      future: [],
    })
  },
  closeEditor: () =>
    set({
      isEditorOpen: false,
      themeEditingId: null,
      editingId: null,
      draft: null,
      activeSlideId: null,
      masterMode: false,
      selectedIds: [],
      past: [],
      future: [],
    }),
  saveEditor: () => {
    const { draft } = get()
    if (!draft) return
    get().upsert({ ...draft, updatedAt: Date.now() })
  },

  setActiveSlide: (slideId) => set({ activeSlideId: slideId, masterMode: false, selectedIds: [] }),
  setMasterMode: (on) => set({ masterMode: on, selectedIds: [] }),
  setSelection: (ids) => set({ selectedIds: ids }),

  snapshot: () => {
    const { draft, past, activeSlideId } = get()
    if (!draft) return
    const copy = structuredClone(draft)
    activeAt.set(copy, activeSlideId)
    set({ past: [...past, copy].slice(-HISTORY_LIMIT), future: [] })
  },

  addSlide: () => {
    const { draft } = get()
    if (!draft) return
    get().snapshot()
    const slide = blankSlide(draft.master)
    set({
      draft: { ...draft, slides: [...draft.slides, slide] },
      activeSlideId: slide.id,
      masterMode: false,
      selectedIds: [],
    })
  },
  duplicateSlide: (slideId) => {
    const { draft } = get()
    if (!draft) return
    const idx = draft.slides.findIndex((s) => s.id === slideId)
    if (idx === -1) return
    get().snapshot()
    const copy: Slide = {
      ...structuredClone(draft.slides[idx]),
      id: uid(),
      elements: draft.slides[idx].elements.map((e) => ({ ...structuredClone(e), id: uid() })),
    }
    const slides = [...draft.slides]
    slides.splice(idx + 1, 0, copy)
    set({ draft: { ...draft, slides }, activeSlideId: copy.id, masterMode: false, selectedIds: [] })
  },
  deleteSlide: (slideId) => {
    const { draft, activeSlideId } = get()
    if (!draft || draft.slides.length <= 1) return
    get().snapshot()
    const idx = draft.slides.findIndex((s) => s.id === slideId)
    const slides = draft.slides.filter((s) => s.id !== slideId)
    const nextActive =
      activeSlideId === slideId
        ? (slides[Math.min(idx, slides.length - 1)]?.id ?? null)
        : activeSlideId
    set({ draft: { ...draft, slides }, activeSlideId: nextActive, selectedIds: [] })
  },
  reorderSlides: (from, to) => {
    const { draft } = get()
    if (!draft || from === to) return
    get().snapshot()
    const slides = [...draft.slides]
    const [moved] = slides.splice(from, 1)
    slides.splice(to, 0, moved)
    set({ draft: { ...draft, slides } })
  },

  addText: () => {
    const s = get()
    if (!s.draft) return
    s.snapshot()
    const el = makeText(editableElements(get()), get().draft!.master.textDefaults)
    set({
      draft: withEditableElements(get().draft!, s.masterMode, s.activeSlideId, (e) => [...e, el]),
      selectedIds: [el.id],
    })
  },
  addShape: (shape) => {
    const s = get()
    if (!s.draft) return
    s.snapshot()
    const el = makeShape(editableElements(get()), shape, get().draft!.master.shapeDefaults)
    set({
      draft: withEditableElements(get().draft!, s.masterMode, s.activeSlideId, (e) => [...e, el]),
      selectedIds: [el.id],
    })
  },
  addImage: (src, naturalW, naturalH, place) => {
    const s = get()
    if (!s.draft) return
    const at = place ?? { masterMode: s.masterMode, slideId: s.activeSlideId }
    const there = at.masterMode
      ? s.draft.master.elements
      : s.draft.slides.find((x) => x.id === at.slideId)?.elements
    if (!there) return
    s.snapshot()
    const el = makeImage(there, src, naturalW, naturalH)
    // Select the photo only when it lands on the slide in view.
    const here = at.masterMode ? s.masterMode : !s.masterMode && at.slideId === s.activeSlideId
    set({
      draft: withEditableElements(get().draft!, at.masterMode, at.slideId, (e) => [...e, el]),
      ...(here && { selectedIds: [el.id] }),
    })
  },
  addVideo: (src, path) => {
    const s = get()
    if (!s.draft) return
    s.snapshot()
    const el = makeVideo(editableElements(get()), src, path)
    set({
      draft: withEditableElements(get().draft!, s.masterMode, s.activeSlideId, (e) => [...e, el]),
      selectedIds: [el.id],
    })
  },
  updateElement: (id, patch, history = true) => {
    const s = get()
    if (!s.draft) return
    if (history) s.snapshot()
    set({
      draft: withEditableElements(get().draft!, s.masterMode, s.activeSlideId, (els) =>
        els.map((e) => (e.id === id ? applyElementPatch(e, patch) : e)),
      ),
    })
  },
  updateElementNested: (id, path, value, history = true) => {
    const s = get()
    if (!s.draft) return
    if (history) s.snapshot()
    set({
      draft: withEditableElements(get().draft!, s.masterMode, s.activeSlideId, (els) =>
        els.map((e) =>
          e.id === id
            ? (setNestedValue(
                e as unknown as Record<string, unknown>,
                path,
                value,
              ) as unknown as SlideElement)
            : e,
        ),
      ),
    })
  },
  updateSlideBackgroundNested: (path, value) => {
    const { draft, activeSlideId, masterMode } = get()
    if (!draft) return
    get().snapshot()
    if (masterMode) {
      // Editing the master background re-skins every slide (whole-deck).
      const master = setNestedValue(
        draft.master as unknown as Record<string, unknown>,
        `background.${path}`,
        value,
      ) as unknown as SlideMaster
      const slides = draft.slides.map((s) => ({
        ...s,
        background: structuredClone(master.background),
      }))
      set({ draft: { ...draft, master, slides } })
      return
    }
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((s) =>
          s.id === activeSlideId
            ? (setNestedValue(
                s as unknown as Record<string, unknown>,
                `background.${path}`,
                value,
              ) as unknown as Slide)
            : s,
        ),
      },
    })
  },
  resetSlideBackgroundToMaster: () => {
    const { draft, activeSlideId } = get()
    if (!draft || !activeSlideId) return
    get().snapshot()
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((s) =>
          s.id === activeSlideId
            ? { ...s, background: structuredClone(draft.master.background) }
            : s,
        ),
      },
    })
  },
  updateMasterTextDefaults: (patch, history = true) => {
    const { draft } = get()
    if (!draft) return
    if (history) get().snapshot()
    set({
      draft: {
        ...draft,
        master: { ...draft.master, textDefaults: { ...draft.master.textDefaults, ...patch } },
      },
    })
  },
  updateMasterShapeDefaults: (patch, history = true) => {
    const { draft } = get()
    if (!draft) return
    if (history) get().snapshot()
    set({
      draft: {
        ...draft,
        master: { ...draft.master, shapeDefaults: { ...draft.master.shapeDefaults, ...patch } },
      },
    })
  },
  updateTransition: (patch, history = true) => {
    const { draft, activeSlideId, masterMode } = get()
    if (!draft) return
    if (history) get().snapshot()
    if (masterMode) {
      set({
        draft: {
          ...draft,
          master: {
            ...draft.master,
            transition: { ...(draft.master.transition ?? DEFAULT_TRANSITION), ...patch },
          },
        },
      })
      return
    }
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((s) =>
          s.id === activeSlideId
            ? {
                ...s,
                transition: {
                  ...(s.transition ?? draft.master.transition ?? DEFAULT_TRANSITION),
                  ...patch,
                },
              }
            : s,
        ),
      },
    })
  },
  previewBuilds: () => {
    const { draft, activeSlideId, masterMode } = get()
    if (!draft) return
    const slide = masterMode ? null : (draft.slides.find((s) => s.id === activeSlideId) ?? null)
    const elements = masterMode ? draft.master.elements : (slide?.elements ?? [])
    const animated = elements.filter((e) => e.animation && e.animation.type !== "none")
    if (animated.length === 0) return
    // Hold the preview long enough for the slowest build (+ settle buffer), capped.
    const totalMs = animated.reduce(
      (max, e, i) =>
        Math.max(max, i * 150 + (e.animation?.delayMs ?? 0) + (e.animation?.durationMs ?? 0)),
      0,
    )
    set((s) => ({ buildPreviewToken: s.buildPreviewToken + 1, buildPreviewing: true }))
    if (buildPreviewTimer) clearTimeout(buildPreviewTimer)
    buildPreviewTimer = setTimeout(
      () => set({ buildPreviewing: false }),
      Math.min(15000, totalMs + 1500),
    )
  },
  setTitle: (title) => {
    const { draft } = get()
    if (!draft) return
    set({ draft: { ...draft, title } })
  },

  undo: () => {
    const { past, future, draft, activeSlideId } = get()
    if (past.length === 0 || !draft) return
    const prev = past[past.length - 1]
    activeAt.set(draft, activeSlideId)
    set({
      // The title has no history, so undo keeps the current one.
      draft: { ...prev, title: draft.title },
      past: past.slice(0, -1),
      future: [draft, ...future].slice(0, HISTORY_LIMIT),
      activeSlideId: restoredActive(draft, prev, activeSlideId),
      selectedIds: [],
    })
  },
  redo: () => {
    const { past, future, draft, activeSlideId } = get()
    if (future.length === 0 || !draft) return
    const next = future[0]
    activeAt.set(draft, activeSlideId)
    set({
      draft: { ...next, title: draft.title },
      future: future.slice(1),
      past: [...past, draft].slice(-HISTORY_LIMIT),
      activeSlideId: restoredActive(draft, next, activeSlideId),
      selectedIds: [],
    })
  },

  commitElements: (fn, history = true) => {
    const s = get()
    if (!s.draft) return
    if (history) s.snapshot()
    set({ draft: withEditableElements(get().draft!, s.masterMode, s.activeSlideId, fn) })
  },
  patchElements: (patches, history = true) => {
    get().commitElements(
      (els) => els.map((e) => (patches[e.id] ? applyElementPatch(e, patches[e.id]) : e)),
      history,
    )
  },
  addElements: (incoming) => {
    const s = get()
    if (!s.draft || incoming.length === 0) return
    s.snapshot()
    let z = nextZ(editableElements(s))
    const els = incoming.map((e) => ({ ...e, zIndex: z++ }))
    set({
      draft: withEditableElements(s.draft, s.masterMode, s.activeSlideId, (cur) => [
        ...cur,
        ...els,
      ]),
      selectedIds: els.map((e) => e.id),
    })
  },
  insertSlide: (afterId, given) => {
    const { draft } = get()
    if (!draft) return
    get().snapshot()
    const slide = given ?? blankSlide(draft.master)
    const idx = afterId ? draft.slides.findIndex((x) => x.id === afterId) : -1
    const slides = [...draft.slides]
    slides.splice(idx === -1 ? slides.length : idx + 1, 0, slide)
    set({
      draft: { ...draft, slides },
      activeSlideId: slide.id,
      masterMode: false,
      selectedIds: [],
    })
  },
  replaceSlide: (slideId, content, history = true) => {
    const { draft } = get()
    if (!draft) return
    if (history) get().snapshot()
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((x) =>
          x.id === slideId
            ? {
                ...x,
                background: structuredClone(content.background),
                elements: content.elements.map((e) => ({ ...structuredClone(e), id: uid() })),
              }
            : x,
        ),
      },
      selectedIds: [],
    })
  },
  duplicateSlides: (ids) => {
    const { draft } = get()
    if (!draft || ids.length === 0) return
    get().snapshot()
    const want = new Set(ids)
    const slides: Slide[] = []
    let lastCopy: string | null = null
    for (const x of draft.slides) {
      slides.push(x)
      if (!want.has(x.id)) continue
      const copy: Slide = {
        ...structuredClone(x),
        id: uid(),
        elements: x.elements.map((e) => ({ ...structuredClone(e), id: uid() })),
      }
      slides.push(copy)
      lastCopy = copy.id
    }
    set({
      draft: { ...draft, slides },
      activeSlideId: lastCopy,
      masterMode: false,
      selectedIds: [],
    })
  },
  deleteSlides: (ids) => {
    const { draft, activeSlideId } = get()
    if (!draft) return
    const gone = new Set(ids)
    const slides = draft.slides.filter((x) => !gone.has(x.id))
    // A deck always keeps one slide.
    if (slides.length === 0 || slides.length === draft.slides.length) return
    get().snapshot()
    const firstGone = draft.slides.findIndex((x) => gone.has(x.id))
    const nextActive =
      activeSlideId && gone.has(activeSlideId)
        ? slides[Math.min(firstGone, slides.length - 1)].id
        : activeSlideId
    set({ draft: { ...draft, slides }, activeSlideId: nextActive, selectedIds: [] })
  },
  moveSlides: (ids, to) => {
    const { draft } = get()
    if (!draft || ids.length === 0) return
    const want = new Set(ids)
    const moving = draft.slides.filter((x) => want.has(x.id))
    const rest = draft.slides.filter((x) => !want.has(x.id))
    const at = Math.max(0, Math.min(to, rest.length))
    const slides = [...rest.slice(0, at), ...moving, ...rest.slice(at)]
    if (slides.every((x, i) => x === draft.slides[i])) return
    get().snapshot()
    set({ draft: { ...draft, slides } })
  },
  setSlidesHidden: (ids, hidden) => {
    const { draft } = get()
    if (!draft) return
    get().snapshot()
    const want = new Set(ids)
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((x) => {
          if (!want.has(x.id)) return x
          const next = { ...x }
          if (hidden) next.hidden = true
          else delete next.hidden
          return next
        }),
      },
    })
  },
  setSlidesTransition: (ids, spec, history = true) => {
    const { draft } = get()
    if (!draft) return
    if (history) get().snapshot()
    const want = ids ? new Set(ids) : null
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((x) =>
          !want || want.has(x.id) ? { ...x, transition: { ...spec } } : x,
        ),
      },
    })
  },
  setSlideBackground: (bg, history = true) => {
    const { draft, activeSlideId, masterMode } = get()
    if (!draft) return
    if (history) get().snapshot()
    if (masterMode) {
      // Slides still on the old master background follow it. Slides with their own keep it.
      const old = draft.master.background
      set({
        draft: {
          ...draft,
          master: { ...draft.master, background: structuredClone(bg) },
          slides: draft.slides.map((x) =>
            sameValue(x.background, old) ? { ...x, background: structuredClone(bg) } : x,
          ),
        },
      })
      return
    }
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((x) =>
          x.id === activeSlideId ? { ...x, background: structuredClone(bg) } : x,
        ),
      },
    })
  },
  setBackgroundOnAll: (bg) => {
    const { draft } = get()
    if (!draft) return
    get().snapshot()
    set({
      draft: {
        ...draft,
        slides: draft.slides.map((x) => ({ ...x, background: structuredClone(bg) })),
      },
    })
  },
}))

// The deck library persists to presentations-library.json.

interface ItemsTrigger {
  items: Presentation[]
}
interface ThemesTrigger {
  themes: PresentationTheme[]
  activeThemeId: string | null
  defaultPresentationThemeId: string | null
}

let libStore: Store | null = null
let themeStore: Store | null = null
let libHydration: Promise<void> | null = null
let themeHydration: Promise<void> | null = null
let libTimer: ReturnType<typeof setTimeout> | null = null
let themeTimer: ReturnType<typeof setTimeout> | null = null
/** The library's last write. It resolves true once that write reached the disk. */
let libPending: Promise<boolean> = Promise.resolve(true)
/** True when the last library write failed, so the next flush writes again. */
let libUnsaved = false
/** The library as the file last held it. Null until hydration reads it. */
let savedItems: Presentation[] | null = null
/**
 * The library last handed to the store plugin, from the start of its save.
 * The plugin keeps it in memory and writes it on a later save and when Hark
 * exits, so it can reach the file while its save runs or after it failed.
 */
let heldItems: Presentation[] | null = null
/** Whether the library file held a list of decks when it loaded. */
let fileHadItems = false
/**
 * Whether `savedItems` is what the library file holds. It is once a save in
 * this window wrote the file, or when this window is the first of the process
 * and so read the file from disk. A reloaded window loads the store plugin's
 * copy in memory instead, which a failed save never wrote.
 */
let libKnown = false
/** The themes file's last write. It resolves true once that write reached the disk. */
let themePending: Promise<boolean> = Promise.resolve(true)
/** True when the last themes write failed, so the next flush writes again. */
let themeUnsaved = false
/** True once the themes file has been read, so a write cannot replace what was never loaded. */
let themesLoaded = false
const SAVE_DEBOUNCE_MS = 500

async function getLibStore(): Promise<Store> {
  if (!libStore) libStore = await openStore("presentations-library.json")
  return libStore
}
async function getThemeStore(): Promise<Store> {
  if (!themeStore) themeStore = await openStore("presentation-themes.json")
  return themeStore
}

export function hydratePresentations(): Promise<void> {
  if (libHydration) return libHydration
  libHydration = (async () => {
    const store = await getLibStore()
    const raw = await store.get("items")
    if (raw !== undefined && raw !== null) {
      // A bad deck rejects before anything is published or saved, so startup
      // reports the library and its file stays as it was.
      const bad = firstBad(raw, "presentations", isPresentation)
      if (bad !== -1) throw new Error(`Presentation ${bad + 1} is not a valid deck`)
    }
    const saved = raw as Presentation[] | undefined
    savedItems = Array.isArray(saved) ? saved : []
    fileHadItems = Array.isArray(saved)
    if (saved && Array.isArray(saved)) {
      const ids = new Set(saved.map((p) => p.id))
      const withSample = ids.has(SAMPLE_PRESENTATION.id) ? saved : [...saved, SAMPLE_PRESENTATION]
      const migrated = withSample
        // Bring decks from older versions up to date: master defaults, Studio fields.
        .map((p) => migratePresentation(p, defaultMaster))
        // Rendered-PowerPoint decks store slide PNG paths; recompute their
        // display URLs from disk (asset URLs aren't persisted, like media).
        .map(rehydratePptxDeck)
      usePresentationStore.setState({ items: migrated })
    }
    usePresentationStore.subscribe((state: ItemsTrigger, prev: ItemsTrigger) => {
      if (state.items === prev.items) return
      if (libTimer) clearTimeout(libTimer)
      libTimer = setTimeout(writeLibrary, SAVE_DEBOUNCE_MS)
    })
  })()
  return libHydration
}

/** Runs before each library write, which waits for it. False stops the write. */
let beforeLibraryWrite: () => Promise<unknown> = () => Promise.resolve()

/** Whether a schedule row copies a deck that `decks` leaves out. */
let needsScheduleFirst: (decks: Presentation[]) => boolean = () => false

/**
 * Have each library write wait for `fn` first. The schedule uses this so a
 * row's copy of a deck is on disk before the deck's delete is.
 */
export function writeBeforeLibrary(
  fn: () => Promise<unknown>,
  when: (decks: Presentation[]) => boolean,
): void {
  beforeLibraryWrite = fn
  needsScheduleFirst = when
}

function writeLibrary(): Promise<boolean> {
  if (libTimer) clearTimeout(libTimer)
  libTimer = null
  libPending = libPending.then(async () => {
    // A write that leaves out a deck a schedule row still copies waits for
    // the schedule first, so the row's copy is on disk before the deck is
    // gone. A failed schedule write holds that library write back. A write
    // that keeps every scheduled deck does not wait, so the library holds a
    // re-render the schedule file does not yet name.
    if (
      needsScheduleFirst(usePresentationStore.getState().items) &&
      (await beforeLibraryWrite()) === false
    ) {
      libUnsaved = true
      return false
    }
    return persistItems(usePresentationStore.getState().items)
  })
  return libPending
}

/**
 * Write the library now instead of after the pause, and wait for it. Resolves
 * true only once the latest decks are on disk, and false if the write failed
 * or the library never loaded.
 */
export async function flushPresentations(): Promise<boolean> {
  // A load that failed was reported at startup. The flush answers false, so
  // Done and a quit ask instead of failing.
  if (libHydration) await libHydration.catch(() => {})
  if (savedItems === null) return false
  return libTimer || libUnsaved ? writeLibrary() : libPending
}

export function hydratePresentationThemes(): Promise<void> {
  if (themeHydration) return themeHydration
  themeHydration = (async () => {
    const store = await getThemeStore()
    const raw = await store.get("customThemes")
    if (raw !== undefined && raw !== null) {
      // A bad theme rejects before anything is published or saved, as decks do.
      const bad = firstBad(raw, "presentation themes", isPresentationTheme)
      if (bad !== -1) throw new Error(`Presentation theme ${bad + 1} is not a valid theme`)
    }
    const custom = (raw as PresentationTheme[] | undefined)?.map((t) => ({
      ...t,
      master: withMasterDefaults(t.master),
    }))
    const activeId = (await store.get("activeThemeId")) as string | undefined
    const defaultId = (await store.get("defaultPresentationThemeId")) as string | undefined
    const patch: Partial<PresentationState> = {}
    if (custom && custom.length > 0) {
      patch.themes = [...BUILTIN_PRESENTATION_THEMES, ...custom]
    }
    if (activeId) patch.activeThemeId = activeId
    if (defaultId) patch.defaultPresentationThemeId = defaultId
    if (Object.keys(patch).length > 0) usePresentationStore.setState(patch)

    usePresentationStore.subscribe((state: ThemesTrigger, prev: ThemesTrigger) => {
      if (
        state.themes === prev.themes &&
        state.activeThemeId === prev.activeThemeId &&
        state.defaultPresentationThemeId === prev.defaultPresentationThemeId
      )
        return
      if (themeTimer) clearTimeout(themeTimer)
      themeTimer = setTimeout(writeThemes, SAVE_DEBOUNCE_MS)
    })
    themesLoaded = true
  })()
  return themeHydration
}

function writeThemes(): Promise<boolean> {
  if (themeTimer) clearTimeout(themeTimer)
  themeTimer = null
  themePending = themePending.then(() => persistThemes(usePresentationStore.getState()))
  return themePending
}

/**
 * Write the themes now instead of after the pause, and wait for it. Resolves
 * true only once the latest themes are on disk, and false if the write failed
 * or the file never loaded, so a failed read is not written over.
 */
export async function flushPresentationThemes(): Promise<boolean> {
  if (themeHydration) await themeHydration.catch(() => {})
  if (!themesLoaded) return false
  return themeTimer || themeUnsaved ? writeThemes() : themePending
}

/** Save the library. Resolves true once the file holds `items`. */
async function persistItems(items: Presentation[]): Promise<boolean> {
  let saved = false
  await saveOrReport("presentations-library.json", "presentations", async () => {
    const store = await getLibStore()
    const held = heldItems
    heldItems = items
    await store.set("items", items).catch((e: unknown) => {
      heldItems = held
      throw e
    })
    await store.save()
    savedItems = items
    libKnown = true
    saved = true
  })
  libUnsaved = !saved
  return saved
}

/**
 * Save the library now instead of after the delay. Resolves false when the
 * save failed or the library never loaded, so the file was not written.
 */
export function saveLibraryNow(): Promise<boolean> {
  if (savedItems === null) return Promise.resolve(false)
  return writeLibrary()
}

/**
 * The slide paths for PowerPoint deck `id` that the library file holds, or
 * may yet hold once a save that started lands. Null while what the file
 * holds is not known, as in a reloaded window before a save.
 */
export function savedSlidePaths(id: string): string[] | null {
  if (!libKnown) return null
  return [savedItems, heldItems].flatMap((items) => {
    const deck = items?.find((p) => p.id === id)
    return deck?.source?.kind === "pptx" ? deck.source.slidePaths : []
  })
}

/** The boot cleanup of deck folders, once startup has called it. */
let deckCleanup: Promise<void> = Promise.resolve()

/**
 * Resolves once the boot cleanup of deck folders has finished. An import
 * waits for it before it renders, so the cleanup never sees a new deck's
 * folder that its keep list could not name.
 */
export function afterDeckCleanup(): Promise<void> {
  return deckCleanup
}

/**
 * Remove the folders of PowerPoint decks that neither saved file uses.
 * Startup calls this at every boot, with the saved schedule, or with null
 * when the library or the schedule did not load. A schedule row shows frames
 * from its deck's folder, so the folder stays while a saved row names the
 * deck, even after the library dropped it. Rust removes folders only at the
 * first boot of the process. A reloaded window reads the store plugin's copy
 * in memory, which can differ from the file after a failed save. A boot that
 * cannot tell which folders are unused passes null and still counts as that
 * first boot. Rust says whether this was the first boot. If it was, this
 * window read both files from disk, so a re-render knows what they name.
 */
export function cleanupRenderedDecks(schedule: readonly ScheduleItem[] | null): Promise<void> {
  deckCleanup = removeUnusedDecks(schedule)
  return deckCleanup
}

async function removeUnusedDecks(schedule: readonly ScheduleItem[] | null): Promise<void> {
  let keepIds: string[] | null = null
  let keepRenders: Record<string, string[]> | null = null
  if (schedule && savedItems && fileHadItems) {
    const keep = new Set(savedItems.filter((p) => p.source?.kind === "pptx").map((p) => p.id))
    for (const item of schedule) if (item.kind === "presentation") keep.add(item.presentationId)
    try {
      // After the operator window reloads, the outputs can still show a frame
      // from a deck that was removed while it was live. Keep that folder.
      const live = await invoke<{ slide?: Slide | null } | null>("get_live_output")
      const liveSrc = live?.slide?.background.image?.src ?? ""
      const held = deckFrame(liveSrc)
      if (held) keep.add(held.id)
      keepIds = [...keep]
      keepRenders = rendersNamed([liveSrc, ...savedSources(savedItems, schedule)])
    } catch {
      // Without the outputs' frame, no folder is known to be unused.
    }
  }
  try {
    if ((await invoke<boolean>("cleanup_pptx", { keepIds, keepRenders })) === true) {
      if (savedItems !== null) libKnown = true
      scheduleFileRead()
    }
  } catch {
    // Folders that stay are removed at a later boot.
  }
}

/** Every slide path and image URL the saved library and schedule hold. */
function savedSources(
  library: readonly Presentation[],
  schedule: readonly ScheduleItem[],
): string[] {
  const out: string[] = []
  for (const deck of library) {
    if (deck.source?.kind !== "pptx") continue
    out.push(...deck.source.slidePaths)
    for (const s of deck.slides) out.push(s.background.image?.src ?? "")
  }
  for (const item of schedule) {
    if (item.kind !== "presentation") continue
    for (const s of item.slides) out.push(s.background.image?.src ?? "")
  }
  return out
}

/**
 * The render folders each deck's frames in `sources` point into, by deck id,
 * with "" for frames at the top of the deck folder. Rust removes the other
 * renders of these decks at the first boot.
 */
function rendersNamed(sources: readonly string[]): Record<string, string[]> {
  const named = new Map<string, Set<string>>()
  for (const src of sources) {
    const frame = deckFrame(src)
    if (!frame) continue
    const folders = named.get(frame.id) ?? new Set<string>()
    folders.add(frame.folder)
    named.set(frame.id, folders)
  }
  return Object.fromEntries([...named].map(([id, folders]) => [id, [...folders]]))
}

/**
 * The deck and render folder a slide path or image URL points into. The
 * folder is `r<millis>`, or "" for frames at the top of the deck folder.
 */
function deckFrame(src: string): { id: string; folder: string } | null {
  let text = src
  try {
    text = decodeURIComponent(src)
  } catch {
    // Not URL-encoded. Read it as it is.
  }
  const m = /[\\/]pptx[\\/]([^\\/]+)[\\/](?:(r\d+)[\\/])?slide\d+\.png/.exec(text)
  return m ? { id: m[1], folder: m[2] ?? "" } : null
}

/** Save the themes. Resolves true once the file holds them. */
async function persistThemes(state: ThemesTrigger): Promise<boolean> {
  let saved = false
  await saveOrReport("presentation-themes.json", "presentation themes", async () => {
    const store = await getThemeStore()
    await store.set(
      "customThemes",
      state.themes.filter((t) => !t.builtin),
    )
    await store.set("activeThemeId", state.activeThemeId)
    await store.set("defaultPresentationThemeId", state.defaultPresentationThemeId)
    await store.save()
    saved = true
  })
  themeUnsaved = !saved
  return saved
}
