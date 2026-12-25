/** Changes to the elements of the slide or master being edited. Each takes one undo step. */

import { nextZ, makeText, makeImage, makeVideo } from "./new-parts"
import { editableElements, withEditableElements, applyElementPatch } from "./edit-elements"
import type { ElementsState, Part } from "./state"

export const elementEdits: Part<ElementsState> = (set, get) => ({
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
  commitElements: (fn, history = true) => {
    const s = get()
    if (!s.draft) return
    if (history) s.snapshot()
    set({ draft: withEditableElements(get().draft!, s.masterMode, s.activeSlideId, fn) })
  },
  patchElements: (patches, history = true) => {
    get().commitElements(
      (els) => els.map((e) => (patches[e.id] ? applyElementPatch(e, patches[e.id]!) : e)),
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
})
