/** Store reads the Slides designer's panels and toolbars share. */
import { useShallow } from "zustand/react/shallow"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide, SlideElement } from "@/types/presentation"

type State = ReturnType<typeof usePresentationStore.getState>

function editable(s: State): SlideElement[] {
  if (!s.draft) return []
  if (s.masterMode) return s.draft.master.elements
  return s.draft.slides.find((x) => x.id === s.activeSlideId)?.elements ?? []
}

/** The elements of the slide being edited, or of the master. */
export function useCurrentElements(): SlideElement[] {
  return usePresentationStore(editable)
}

/** The selected elements, in their slide order. */
export function useSelected(): SlideElement[] {
  return usePresentationStore(
    useShallow((s) => {
      const ids = new Set(s.selectedIds)
      return editable(s).filter((e) => ids.has(e.id))
    }),
  )
}

/** The type of the first selected element, so a caller re-renders only when that changes. */
export function useFirstSelectedType(): SlideElement["type"] | null {
  return usePresentationStore((s) => {
    const id = s.selectedIds[0]
    return id ? (editable(s).find((e) => e.id === id)?.type ?? null) : null
  })
}

/** The slide being edited. Null in master mode. */
export function useActiveSlide(): Slide | null {
  return usePresentationStore((s) =>
    s.masterMode || !s.draft
      ? null
      : (s.draft.slides.find((x) => x.id === s.activeSlideId) ?? null),
  )
}
