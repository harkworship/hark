/** Changes to the open deck's list of slides. Each takes one undo step. */
import type { Slide } from "@/types"
import { blankSlide, uid } from "./new-parts"
import type { SlidesState, Part } from "./state"

export const slideEdits: Part<SlidesState> = (set, get) => ({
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
        ? slides[Math.min(firstGone, slides.length - 1)]!.id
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
})
