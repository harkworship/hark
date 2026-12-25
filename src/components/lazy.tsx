import { useState, type ComponentProps, type ComponentType } from "react"
import { loadLater } from "@/components/load-later"
import { Overlay } from "@/components/overlay"
import { saveBeforeLeaving } from "@/components/studio/save-on-close"
import { Loader } from "@/components/ui/loader"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"

/**
 * Mount a heavy component the first time `open` turns true, then keep it
 * mounted so closing still animates and reopening is instant. Until then the
 * browser never downloads or parses its code: the Studio and the theme
 * designer.
 */
function onFirstOpen<P extends { onCloseAutoFocus?: (e: Event) => void } = object>(
  overlay: Omit<ComponentProps<typeof Overlay>, "children">,
  load: () => Promise<ComponentType<P>>,
) {
  const { useOpen } = overlay
  const Component = loadLater(load)
  return function Gate(props: P) {
    const open = useOpen()
    const [wanted, setWanted] = useState(open)
    if (open && !wanted) setWanted(true)
    if (!wanted) return null
    return (
      <Overlay {...overlay} onCloseAutoFocus={props.onCloseAutoFocus}>
        <Component
          {...props}
          fallback={
            <div className="fixed inset-0 z-50 grid place-items-center bg-canvas text-on-canvas">
              <Loader size={32} label="Opening the editor" />
            </div>
          }
        />
      </Overlay>
    )
  }
}

export const SlidesStudio = onFirstOpen(
  {
    name: "Studio",
    useOpen: () => usePresentationStore((s) => s.isEditorOpen),
    // As its own Done does: the deck reaches the disk first.
    close: async () => {
      if (await saveBeforeLeaving("studio")) usePresentationStore.getState().closeEditor()
    },
  },
  () => import("@/components/studio/slides/slides-studio").then((m) => m.SlidesStudio),
)

export const ThemeDesigner = onFirstOpen(
  {
    name: "Theme designer",
    useOpen: () => useBroadcastStore((s) => s.isDesignerOpen),
    close: () => {
      useBroadcastStore.getState().setDesignerOpen(false)
      usePresentationStore.getState().closeThemeDesigner()
    },
    note: "Closing this drops theme changes you haven't saved.",
  },
  () => import("@/components/broadcast/theme-designer").then((m) => m.ThemeDesigner),
)
