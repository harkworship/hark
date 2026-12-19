import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { moveMedia } from "@/lib/media-move"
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
import { sameValue } from "@/lib/same-value"
import { scheduleFileRead } from "@/stores/schedule-store"
import { flattenParagraphs, stripRunProp, RUN_STYLE_KEYS, type RunStyleKey } from "@/lib/rich-text"
import { SAMPLE_PRESENTATION } from "@/lib/sample-presentation"
import {
  ALL_BUILTIN_THEMES,
  BUILTIN_PRESENTATION_THEMES,
  BUILTIN_SUMMARY_THEMES,
} from "@/lib/builtin-presentation-themes"
import { notify } from "@/engine/notify"
import { copyThemeName, SUMMARY_NEW_FROM } from "@/lib/summary-theme"
import { useSettingsStore } from "@/stores/settings-store"
import { useOutputStore } from "@/stores/output-store"
import { migratePresentation } from "@/lib/presentation-migrate"
import { reflowSlideElements, stageResolution } from "@/lib/screen-geometry"
import { fitShapePath } from "@/lib/shape-path"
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

const DEFAULT_SIZE = { w: SLIDE_W, h: SLIDE_H }

function centered(w: number, h: number, size: { w: number; h: number } = DEFAULT_SIZE) {
  return { x: Math.round((size.w - w) / 2), y: Math.round((size.h - h) / 2) }
}

function makeText(
  elements: SlideElement[],
  defaults: Partial<TextElement> = {},
  size: { w: number; h: number } = DEFAULT_SIZE,
): TextElement {
  const w = Math.min(1000, Math.round(size.w * 0.85))
  const h = Math.min(200, Math.round(size.h * 0.25))
  return {
    id: uid(),
    type: "text",
    ...centered(w, h, size),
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

function makeImage(
  elements: SlideElement[],
  src: string,
  naturalW: number,
  naturalH: number,
  size: { w: number; h: number } = DEFAULT_SIZE,
): ImageElement {
  const maxW = size.w * 0.7
  const maxH = size.h * 0.7
  const ratio = Math.min(maxW / naturalW, maxH / naturalH, 1)
  const w = Math.round(naturalW * ratio) || Math.min(600, Math.round(size.w * 0.55))
  const h = Math.round(naturalH * ratio) || Math.min(400, Math.round(size.h * 0.4))
  return {
    id: uid(),
    type: "image",
    ...centered(w, h, size),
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

function makeVideo(
  elements: SlideElement[],
  src: string,
  path?: string,
  size: { w: number; h: number } = DEFAULT_SIZE,
): VideoElement {
  const w = Math.round(size.w * 0.5)
  const h = Math.round((w * 9) / 16)
  return {
    id: uid(),
    type: "video",
    ...centered(w, h, size),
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

/** The slide that was open when each history entry was taken. */
const activeAt = new WeakMap<Presentation, string | null>()

/** The deck theme that was applied when each history entry was taken. */
const themeAt = new WeakMap<Presentation, string | null>()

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

/** The applied theme to show after Undo or Redo lands on `to`, if it still exists. */
function restoredTheme(to: Presentation, themes: readonly PresentationTheme[]): string | null {
  const id = themeAt.get(to) ?? null
  return id && themes.some((t) => t.id === id) ? id : null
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
  /** Delete one of your themes. A theme in `inUseThemeIds` is kept. */
  deleteTheme: (id: string) => void
  /** Themes today's sermon summary deck is drawn with. The summary deck sets it. These can't be deleted. */
  inUseThemeIds: string[]
  setInUseThemeIds: (ids: string[]) => void
  /** Theme seeded into NEW decks (persisted). */
  defaultPresentationThemeId: string | null
  setDefaultPresentationTheme: (id: string) => void

  // Theme designer. Reuses the editor draft and master mode.
  themeEditingId: string | null
  themeDraftName: string
  /** What the theme being designed is for. */
  themeDraftKind: "presentation" | "summary"
  openThemeDesigner: (themeId?: string, kind?: "presentation" | "summary") => void
  closeThemeDesigner: () => void
  saveThemeDesigner: () => void
  setThemeDraftName: (name: string) => void

  // Editor
  isEditorOpen: boolean
  editingId: string | null
  /** The deck Studio and the Presentation theme Studio both edit this draft. Their modals keep them apart. */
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

  addText: () => void
  /**
   * Add a photo to `place`, or to the master or slide being edited when no
   * place is given. Nothing is added when that slide is gone.
   */
  addImage: (src: string, naturalW: number, naturalH: number, place?: ElementPlace) => void
  addVideo: (src: string, path?: string) => void
  updateElement: (id: string, patch: Partial<SlideElement>, history?: boolean) => void
  /** Merge into the master's default text/shape styles (new elements inherit these). */
  updateMasterTextDefaults: (patch: Partial<TextElement>, history?: boolean) => void
  updateMasterShapeDefaults: (patch: Partial<ShapeElement>, history?: boolean) => void
  /** Change the master as a whole, as one undo step. */
  replaceMaster: (change: (master: SlideMaster) => SlideMaster) => void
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
  /** Change the draft deck's canvas shape (e.g. 16:9, 4:3, 1:1) and reflow elements. */
  setDeckSize: (size: { w: number; h: number }) => void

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
  change: (els: SlideElement[]) => SlideElement[],
): Presentation {
  // Every Studio edit comes through here, so this is where a resized path shape gets its outline redrawn.
  const fn = (els: SlideElement[]) => {
    const next = change(els)
    if (!next.some((e) => e.type === "shape" && e.shape === "path")) return next
    const was = new Map(els.map((e) => [e.id, e]))
    return next.map((e) => {
      const prev = was.get(e.id)
      return prev ? fitShapePath(prev, e) : e
    })
  }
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
  themes: [...ALL_BUILTIN_THEMES],
  inUseThemeIds: [],
  setInUseThemeIds: (inUseThemeIds) =>
    set((s) => (sameValue(s.inUseThemeIds, inUseThemeIds) ? s : { inUseThemeIds })),
  activeThemeId: null,
  applyTheme: (id) => {
    const { themes, draft } = get()
    const theme = themes.find((t) => t.id === id)
    if (!theme || !draft) return
    get().snapshot()
    const master = structuredClone(theme.master)
    master.elements = reflowSlideElements(master.elements, DEFAULT_SIZE, draft.size)
    // Slides still on the old master background follow the theme. Slides with
    // their own background keep it.
    const old = draft.master.background
    const slides = draft.slides.map((s) =>
      sameValue(s.background, old) ? { ...s, background: structuredClone(master.background) } : s,
    )
    set({ draft: { ...draft, master, slides }, activeThemeId: id })
  },
  saveMasterAsTheme: (name) => {
    const { draft, themes } = get()
    if (!draft) return
    const now = Date.now()
    const master = structuredClone(draft.master)
    master.elements = reflowSlideElements(master.elements, draft.size, DEFAULT_SIZE)
    const theme: PresentationTheme = {
      id: uid(),
      name: name.trim() || "Untitled theme",
      builtin: false,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      master,
    }
    set({ themes: [...themes, theme], activeThemeId: theme.id })
  },
  overwriteTheme: (id) => {
    const { draft, themes } = get()
    if (!draft) return
    const theme = themes.find((t) => t.id === id)
    if (!theme || theme.builtin) return // built-ins can't be overwritten
    const master = structuredClone(draft.master)
    master.elements = reflowSlideElements(master.elements, draft.size, DEFAULT_SIZE)
    set({
      themes: themes.map((t) => (t.id === id ? { ...t, master, updatedAt: Date.now() } : t)),
    })
  },
  deleteTheme: (id) =>
    set((state) => {
      const gone = state.themes.find((t) => t.id === id && !t.builtin)
      if (!gone || state.inUseThemeIds.includes(id)) return state
      return {
        themes: state.themes.filter((t) => t.id !== id),
        // A deleted default goes back to the first built-in, so new decks still get a master.
        defaultPresentationThemeId:
          state.defaultPresentationThemeId === id
            ? BUILTIN_PRESENTATION_THEMES[0].id
            : state.defaultPresentationThemeId,
      }
    }),
  // Blank (Black) is the default theme. New decks and the theme designer open
  // to it instead of a styled preset.
  defaultPresentationThemeId: "builtin-pres-black",
  setDefaultPresentationTheme: (id) => set({ defaultPresentationThemeId: id }),

  // Theme designer. Reuses the editor draft and master mode.
  themeEditingId: null,
  themeDraftName: "",
  themeDraftKind: "presentation",
  openThemeDesigner: (themeId, kind) => {
    const theme = themeId ? get().themes.find((t) => t.id === themeId) : undefined
    const themeKind = theme ? (theme.kind ?? "presentation") : (kind ?? "presentation")
    const fresh =
      themeKind === "summary"
        ? structuredClone(
            (
              BUILTIN_SUMMARY_THEMES.find((t) => t.id === SUMMARY_NEW_FROM) ??
              BUILTIN_SUMMARY_THEMES[0]
            ).master,
          )
        : defaultMaster()
    const master = theme ? structuredClone(theme.master) : fresh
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
      // A built-in is never edited in place, so a summary look opens as its own copy.
      themeDraftName: theme
        ? theme.builtin && themeKind === "summary"
          ? copyThemeName(theme.name, get().themes)
          : theme.name
        : themeKind === "summary"
          ? "New summary theme"
          : "New theme",
      themeDraftKind: themeKind,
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
    const { draft, themeEditingId, themeDraftName, themes, themeDraftKind } = get()
    if (!draft) return
    const now = Date.now()
    const master = structuredClone(draft.master)
    const existing = themes.find((t) => t.id === themeEditingId)
    if (!existing || existing.builtin) {
      // A new theme or an edited built-in saves as a new custom theme.
      const kind = existing?.kind ?? themeDraftKind
      const theme: PresentationTheme = {
        id: uid(),
        name: themeDraftName.trim() || "Untitled theme",
        ...(kind === "summary" && { kind }),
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
    const target = stageResolution(useOutputStore.getState().monitor?.size)
    p.size = { w: target.width, h: target.height }
    // Seed the new deck from the default presentation theme, if one is set.
    const { defaultPresentationThemeId, themes } = get()
    const theme = defaultPresentationThemeId
      ? themes.find((t) => t.id === defaultPresentationThemeId)
      : null
    if (theme) {
      p.master = structuredClone(theme.master)
      p.master.elements = reflowSlideElements(p.master.elements, DEFAULT_SIZE, p.size)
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
    // Every writer builds a new draft, so the reference is a safe snapshot.
    activeAt.set(draft, activeSlideId)
    themeAt.set(draft, get().activeThemeId)
    set({ past: [...past, draft].slice(-HISTORY_LIMIT), future: [] })
  },

  addText: () => {
    const s = get()
    if (!s.draft) return
    s.snapshot()
    const el = makeText(editableElements(get()), get().draft!.master.textDefaults, s.draft.size)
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
    const el = makeImage(there, src, naturalW, naturalH, s.draft.size)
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
    const el = makeVideo(editableElements(get()), src, path, s.draft.size)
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
  replaceMaster: (change) => {
    const { draft } = get()
    if (!draft) return
    get().snapshot()
    set({ draft: { ...draft, master: change(draft.master) } })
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
            transition: {
              ...(draft.master.transition ?? useSettingsStore.getState().defaultTransition),
              ...patch,
            },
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
                  ...(s.transition ??
                    draft.master.transition ??
                    useSettingsStore.getState().defaultTransition),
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
  setDeckSize: (size) => {
    const { draft } = get()
    if (!draft || (draft.size.w === size.w && draft.size.h === size.h)) return
    get().snapshot()
    const from = draft.size
    set({
      draft: {
        ...draft,
        size,
        master: {
          ...draft.master,
          elements: reflowSlideElements(draft.master.elements, from, size),
        },
        slides: draft.slides.map((s) => ({
          ...s,
          elements: reflowSlideElements(s.elements, from, size),
        })),
        updatedAt: Date.now(),
      },
    })
  },

  undo: () => {
    const { past, future, draft, activeSlideId } = get()
    if (past.length === 0 || !draft) return
    const prev = past[past.length - 1]
    activeAt.set(draft, activeSlideId)
    themeAt.set(draft, get().activeThemeId)
    set({
      activeThemeId: restoredTheme(prev, get().themes),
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
    themeAt.set(draft, get().activeThemeId)
    set({
      activeThemeId: restoredTheme(next, get().themes),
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
      // A drag writes without history after its first step, so it asks the deck as
      // the drag found it, or a slide it passes on the way would start to follow.
      const base = (!history && get().past.at(-1)) || draft
      const old = base.master.background
      const own = new Set(base.slides.filter((x) => !sameValue(x.background, old)).map((x) => x.id))
      set({
        draft: {
          ...draft,
          master: { ...draft.master, background: structuredClone(bg) },
          slides: draft.slides.map((x) =>
            own.has(x.id) ? x : { ...x, background: structuredClone(bg) },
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

// The deck library persists as one folder per deck, decks/<id>/deck.json, with
// an index beside them. Pictures live in the shared deck-media folder and a
// deck names them by ref. The work runs in Rust, off the main thread.

interface DecksOpened {
  decks: string[]
  skipped: string[]
  moved: number
}
interface DecksWritten {
  failed: { id: string; error: string }[]
  indexError: string | null
}

interface ItemsTrigger {
  items: Presentation[]
}
interface ThemesTrigger {
  themes: PresentationTheme[]
  activeThemeId: string | null
  defaultPresentationThemeId: string | null
}

let themeStore: Store | null = null
let libHydration: Promise<void> | null = null
let themeHydration: Promise<void> | null = null
let libTimer: ReturnType<typeof setTimeout> | null = null
let themeTimer: ReturnType<typeof setTimeout> | null = null
/** The library's last write. It resolves true once that write reached the disk. */
let libPending: Promise<boolean> = Promise.resolve(true)
/** True when the last library write failed, so the next flush writes again. */
let libUnsaved = false
/** Each deck as the disk last held it. Null until hydration reads the library. */
let savedById: Map<string, Presentation> | null = null
/** The library's order as the disk last held it. */
let savedOrder: string[] = []
/** `savedById` as a list, for the cleanup of rendered decks. */
let savedItems: Presentation[] | null = null
/**
 * Decks handed to the last write. A write that failed may still have landed,
 * so the cleanup of rendered decks treats their slide paths as held.
 */
let heldItems: Presentation[] = []
/** Decks on disk that did not load. They are never written or deleted. */
const skippedIds = new Set<string>()
/** Whether the library on disk held decks and all of them loaded. */
let fileHadItems = false
/** Whether `savedItems` is what the disk holds. It is once the library has loaded. */
let libKnown = false
/** The themes file's last write. It resolves true once that write reached the disk. */
let themePending: Promise<boolean> = Promise.resolve(true)
/** True when the last themes write failed, so the next flush writes again. */
let themeUnsaved = false
/** True once the themes file has been read, so a write cannot replace what was never loaded. */
let themesLoaded = false
const SAVE_DEBOUNCE_MS = 500

async function getThemeStore(): Promise<Store> {
  if (!themeStore) themeStore = await openStore("presentation-themes.json")
  return themeStore
}

/** Move embedded pictures into the deck-media folder. A failure keeps the data URLs, which still draw. */
async function tryMove<T>(value: T): Promise<{ value: T; changed: boolean }> {
  try {
    return await moveMedia(value)
  } catch (e) {
    console.error("[decks] pictures were not moved out of a deck", e)
    return { value, changed: false }
  }
}

export function hydratePresentations(): Promise<void> {
  if (libHydration) return libHydration
  libHydration = (async () => {
    const opened = await invoke<DecksOpened>("decks_open")
    const loaded: Presentation[] = []
    let unreadable = opened.skipped.length
    for (const id of opened.skipped) skippedIds.add(id)
    for (const text of opened.decks) {
      let deck: unknown
      try {
        deck = JSON.parse(text)
      } catch {
        deck = null
      }
      if (isPresentation(deck)) {
        loaded.push(deck as Presentation)
      } else {
        // A deck that is not valid stays on disk as it is. Its id is kept
        // out of every later write and delete.
        unreadable++
        const id = (deck as { id?: unknown } | null)?.id
        if (typeof id === "string") skippedIds.add(id)
      }
    }
    const ids = new Set(loaded.map((p) => p.id))
    const withSample = ids.has(SAMPLE_PRESENTATION.id) ? loaded : [...loaded, SAMPLE_PRESENTATION]
    const migrated = withSample
      // Bring decks from older versions up to date: master defaults, Studio fields.
      .map((p) => migratePresentation(p, defaultMaster))
      // Rendered-PowerPoint decks store slide PNG paths; recompute their
      // display URLs from disk (asset URLs aren't persisted, like media).
      .map(rehydratePptxDeck)
    usePresentationStore.setState({ items: migrated })
    // The sample is part of the baseline, so it is only written once edited.
    savedById = new Map(migrated.map((p) => [p.id, p]))
    savedOrder = loaded.map((p) => p.id)
    // What the files name, as they were read, before frames are re-pointed.
    savedItems = loaded
    fileHadItems = unreadable === 0 && loaded.length > 0
    // A deck that did not load may name render folders nobody can see.
    libKnown = unreadable === 0
    usePresentationStore.subscribe((state: ItemsTrigger, prev: ItemsTrigger) => {
      if (state.items === prev.items) return
      if (libTimer) clearTimeout(libTimer)
      libTimer = setTimeout(writeLibrary, SAVE_DEBOUNCE_MS)
    })
    // The decks that did open work and save. The ones that did not stay on
    // disk as they are, and startup names the presentations as not loaded.
    if (unreadable > 0) {
      throw new Error(
        `${unreadable === 1 ? "A presentation" : `${unreadable} presentations`} could not be opened. Hark left ${unreadable === 1 ? "it" : "them"} on disk as ${unreadable === 1 ? "it is" : "they are"} and will not save over ${unreadable === 1 ? "it" : "them"}.`,
      )
    }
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
  if (savedById === null) return false
  return libTimer || libUnsaved ? writeLibrary() : libPending
}

const isKnownKind = (kind: unknown) =>
  kind === undefined || kind === "presentation" || kind === "summary"

/** Themes in the file with a kind this version does not know. Written back as they were. */
let skippedThemes: PresentationTheme[] = []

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
    // A theme made for a kind this Hark does not know is not loaded as a slide
    // theme. It stays in the file, so a newer Hark finds it again.
    const all = raw as PresentationTheme[] | undefined
    const known = all?.filter((t) => isKnownKind(t.kind))
    skippedThemes = all?.filter((t) => !isKnownKind(t.kind)) ?? []
    if (skippedThemes.length > 0) {
      notify.info(
        skippedThemes.length === 1
          ? "Skipped a theme made for a newer Hark"
          : `Skipped ${skippedThemes.length} themes made for a newer Hark`,
      )
    }
    const withDefaults = known?.map((t) => ({
      ...t,
      master: withMasterDefaults(t.master),
    }))
    // Theme pictures saved as data URLs move into deck-media, and the themes
    // file is written again without them.
    const movedThemes = withDefaults ? await tryMove(withDefaults) : null
    const custom = movedThemes?.value
    const activeId = (await store.get("activeThemeId")) as string | undefined
    const defaultId = (await store.get("defaultPresentationThemeId")) as string | undefined
    const patch: Partial<PresentationState> = {}
    if (custom && custom.length > 0) {
      patch.themes = [...ALL_BUILTIN_THEMES, ...custom]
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
    if (movedThemes?.changed) void writeThemes()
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

/**
 * Save the library. Only decks that changed since the last write are sent,
 * and a deck on disk that is gone from `items` is deleted. Resolves true once
 * the disk holds `items`.
 */
async function persistItems(items: Presentation[]): Promise<boolean> {
  let saved = false
  await saveOrReport("decks", "presentations", async () => {
    const base = savedById
    if (!base) throw new Error("The presentations did not load, so nothing was written.")
    const here = new Set(items.map((p) => p.id))
    const changed = items.filter((p) => base.get(p.id) !== p && !skippedIds.has(p.id))
    const deletes = [...base.keys()].filter((id) => !here.has(id) && !skippedIds.has(id))
    const order = items.map((p) => p.id)
    const sameOrder =
      order.length === savedOrder.length && order.every((id, i) => id === savedOrder[i])
    if (changed.length === 0 && deletes.length === 0 && sameOrder) {
      saved = true
      return
    }
    // Pictures still embedded as data URLs move out of each deck first.
    const toSave: { sent: Presentation; original: Presentation }[] = []
    for (const original of changed) {
      const moved = await tryMove(original)
      toSave.push({ sent: moved.value, original })
    }
    heldItems = toSave.map((d) => d.sent)
    const written = await invoke<DecksWritten>("decks_write", {
      saves: toSave.map((d) => ({ id: d.sent.id, json: JSON.stringify(d.sent) })),
      deletes,
      order,
    })
    const failed = new Set(written.failed.map((f) => f.id))
    const next = new Map(base)
    for (const d of toSave) if (!failed.has(d.sent.id)) next.set(d.sent.id, d.sent)
    for (const id of deletes) if (!failed.has(id)) next.delete(id)
    savedById = next
    savedItems = [...next.values()]
    if (!written.indexError) savedOrder = order
    // A deck that got its pictures moved replaces its copy in the store, so
    // the next change starts from the slim one. Only if it was not edited since.
    const swaps = toSave.filter((d) => d.sent !== d.original && !failed.has(d.sent.id))
    if (swaps.length > 0) {
      const now = usePresentationStore.getState().items
      if (swaps.some((d) => now.includes(d.original))) {
        const by = new Map(swaps.map((d) => [d.original, d.sent]))
        usePresentationStore.setState({ items: now.map((p) => by.get(p) ?? p) })
      }
    }
    if (failed.size > 0) {
      const first = written.failed[0]
      throw new Error(
        `${failed.size} of ${toSave.length + deletes.length} presentations could not be written (${first.error})`,
      )
    }
    if (written.indexError) throw new Error(written.indexError)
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
  if (savedById === null) return Promise.resolve(false)
  return writeLibrary()
}

/**
 * The slide paths for PowerPoint deck `id` that the library file holds, or
 * may yet hold once a save that started lands. Null while what the file
 * holds is not known, as in a reloaded window before a save.
 */
export function savedSlidePaths(id: string): string[] | null {
  if (!libKnown) return null
  return [savedItems ?? [], heldItems].flatMap((items) => {
    const deck = items.find((p) => p.id === id)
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
      if (savedItems !== null && skippedIds.size === 0) libKnown = true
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
    const custom = state.themes.filter((t) => !t.builtin)
    const moved = await tryMove(custom)
    await store.set("customThemes", [...moved.value, ...skippedThemes])
    await store.set("activeThemeId", state.activeThemeId)
    await store.set("defaultPresentationThemeId", state.defaultPresentationThemeId)
    await store.save()
    saved = true
    if (moved.changed && usePresentationStore.getState().themes === state.themes) {
      const by = new Map(moved.value.map((t) => [t.id, t]))
      usePresentationStore.setState({ themes: state.themes.map((t) => by.get(t.id) ?? t) })
    }
  })
  themeUnsaved = !saved
  return saved
}
