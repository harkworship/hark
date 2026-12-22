/** The deck open in Studio, and what is picked in it. */
import { useOutputStore } from "@/stores/output-store"
import { migratePresentation } from "@/lib/presentation-migrate"
import { reflowSlideElements, stageResolution } from "@/lib/screen-geometry"
import { defaultMaster, blankPresentation, DEFAULT_SIZE } from "./new-parts"
import type { EditorState, Part } from "./state"

/** Auto-dismiss timer for the editor's transient build preview. */
let buildPreviewTimer: ReturnType<typeof setTimeout> | null = null

export const editor: Part<EditorState> = (set, get) => ({
  isEditorOpen: false,
  editingId: null,
  draft: null,
  activeSlideId: null,
  masterMode: false,
  selectedIds: [],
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
  buildPreviewToken: 0,
  buildPreviewing: false,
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
})
