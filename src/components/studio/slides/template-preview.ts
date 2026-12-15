/**
 * Trying a template on a slide. The trial only shows over the canvas: the
 * deck, its saves and its undo history never see it. Use writes it to the
 * slide as one undo step. Go back, or any change to the deck or the slide on
 * show, ends it with the slide as it was.
 */
import { usePresentationStore } from "@/stores/presentation-store"
import { buildTemplate, type SlideTemplate } from "./templates"
import { studioUi } from "./studio-ui"

const ps = () => usePresentationStore.getState()

/** Show a template over the slide without changing the deck. */
export function previewTemplate(t: SlideTemplate) {
  const s = ps()
  const slide = s.draft?.slides.find((x) => x.id === s.activeSlideId)
  if (!s.draft || !slide || s.masterMode) return
  studioUi.set({
    templatePreview: {
      slideId: slide.id,
      name: t.name,
      content: buildTemplate(t, s.draft.master, s.draft.size),
    },
    panel: null,
    crop: null,
    editingTextId: null,
  })
  // Nothing under the trial can be picked, so the keys can't change it unseen.
  s.setSelection([])
}

/** Put the template on the slide, as one undo step. */
export function keepTemplate() {
  const open = studioUi.get().templatePreview
  if (!open) return
  studioUi.set({ templatePreview: null })
  ps().replaceSlide(open.slideId, open.content)
}

/** End the trial. The slide was never changed, so there is nothing to undo. */
export function leaveTemplate() {
  studioUi.set({ templatePreview: null })
}
