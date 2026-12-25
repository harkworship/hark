/** One right-click menu for a whole list of slides, the same as the "…" on each. */
import { useState, type MouseEvent, type PointerEvent } from "react"
import { slideMenu, slideMenuTitle } from "./menus"
import { studioUi } from "./studio-ui"

/**
 * `menu` goes on the `StudioContextMenu` around the list and `aim` on the
 * list. With `hints` the menu names the keys that do the same.
 */
export function useSlidesMenu(hints?: boolean) {
  const [slideId, setSlideId] = useState<string | null>(null)

  /** Aim the menu at the slide under the press. Between slides there is no menu. */
  const aim = (e: MouseEvent | PointerEvent) => {
    const tile = (e.target as Element).closest<HTMLElement>("[data-strip-slide], [data-grid-slide]")
    const id = tile?.dataset.stripSlide ?? tile?.dataset.gridSlide
    if (id) setSlideId(id)
    else e.preventDefault()
  }

  return {
    menu: {
      title: slideId ? slideMenuTitle(slideId) : undefined,
      spec: () => (slideId ? slideMenu(slideId, hints) : []),
      onOpenChange: (menuOpen: boolean) => studioUi.set({ menuOpen }),
    },
    aim: {
      onContextMenu: aim,
      // A long press opens it on a touch screen.
      onPointerDown: (e: PointerEvent) => {
        if (e.pointerType === "touch") aim(e)
      },
    },
  }
}
