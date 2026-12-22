/** The open deck's master, backgrounds and transitions. Each change takes one undo step. */
import { sameValue } from "@/lib/same-value"
import { useSettingsStore } from "@/stores/settings-store"
import type { LookState, Part } from "./state"

export const lookEdits: Part<LookState> = (set, get) => ({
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
  replaceMaster: (change) => {
    const { draft } = get()
    if (!draft) return
    get().snapshot()
    set({ draft: { ...draft, master: change(draft.master) } })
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
})
