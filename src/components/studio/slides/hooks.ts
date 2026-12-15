/** Store reads the Slides designer's panels and toolbars share. */
import { useRef } from "react"
import { useShallow } from "zustand/react/shallow"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Presentation, Slide, SlideElement } from "@/types/presentation"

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

/**
 * True while the presentation theme Studio has its scratch draft open. The
 * Slides parts it shares read this to act on the theme instead of a deck.
 */
export function useThemeMode(): boolean {
  return usePresentationStore((s) => s.themeEditingId !== null)
}

/** The slide being edited. Null in master mode. */
export function useActiveSlide(): Slide | null {
  return usePresentationStore((s) =>
    s.masterMode || !s.draft
      ? null
      : (s.draft.slides.find((x) => x.id === s.activeSlideId) ?? null),
  )
}

/**
 * Colour drags take one undo step: the first live change snapshots, the rest
 * write without history, and a single click is one normal step. A drag whose
 * step an undo took away, or that moved on to another `scope` (another item
 * or slide), starts a new step, and its release returns null: write nothing.
 */
export function useOneStep(scope = "") {
  const started = useRef<{ snap: Presentation | undefined; scope: string } | null>(null)
  return (final: boolean): boolean | null => {
    const d = started.current
    const open = !!d && d.scope === scope && usePresentationStore.getState().past.at(-1) === d.snap
    if (final) {
      started.current = null
      // The drag's step was undone, or it was on something else: its release writes nothing.
      if (d && !open) return null
      return !open
    }
    if (!open) {
      usePresentationStore.getState().snapshot()
      started.current = { snap: usePresentationStore.getState().past.at(-1), scope }
    }
    return false
  }
}
