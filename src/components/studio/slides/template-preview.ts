/**
 * Trying a template on a slide. The first try takes one undo step, later
 * tries swap in place, and Go back puts the slide back as it was.
 */
import { usePresentationStore } from "@/stores/presentation-store"
import { buildTemplate, type SlideTemplate } from "./templates"
import { studioUi } from "./studio-ui"

const ps = () => usePresentationStore.getState()

/** Show a template on the slide without committing to it yet. */
export function previewTemplate(t: SlideTemplate) {
  const s = ps()
  const slide = s.draft?.slides.find((x) => x.id === s.activeSlideId)
  if (!s.draft || !slide || s.masterMode) return
  const content = buildTemplate(t, s.draft.master)
  const open = studioUi.get().templatePreview
  if (open && open.slideId === slide.id) {
    // Trying another one replaces the preview without another undo step.
    s.replaceSlide(slide.id, content, false)
    studioUi.set({ templatePreview: { ...open, name: t.name } })
    return
  }
  const before = structuredClone({ background: slide.background, elements: slide.elements })
  const pastLen = s.past.length
  s.replaceSlide(slide.id, content)
  studioUi.set({
    templatePreview: { slideId: slide.id, name: t.name, before, pastLen },
    panel: null,
  })
}

export function keepTemplate() {
  studioUi.set({ templatePreview: null })
}

/** Put the slide back the way it was before the preview. */
export function leaveTemplate() {
  const open = studioUi.get().templatePreview
  if (!open) return
  studioUi.set({ templatePreview: null })
  const s = ps()
  if (s.past.length === open.pastLen + 1) s.undo()
  else s.replaceSlide(open.slideId, open.before)
}
