import { lazy, Suspense, useState, type ComponentType } from "react"
import { Loader } from "@/components/ui/loader"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"

/**
 * Mount a heavy component the first time `open` turns true, then keep it
 * mounted so closing still animates and reopening is instant. Until then the
 * browser never downloads or parses its code: the Studio and the theme
 * designer.
 */
function onFirstOpen<P extends object = object>(
  useOpen: () => boolean,
  load: () => Promise<ComponentType<P>>,
) {
  const Component = lazy(() => load().then((c) => ({ default: c })))
  return function Gate(props: P) {
    const open = useOpen()
    const [wanted, setWanted] = useState(open)
    if (open && !wanted) setWanted(true)
    if (!wanted) return null
    return (
      <Suspense
        fallback={
          <div className="fixed inset-0 z-50 grid place-items-center bg-canvas text-on-canvas">
            <Loader size={32} label="Opening the editor" />
          </div>
        }
      >
        <Component {...props} />
      </Suspense>
    )
  }
}

export const SlidesStudio = onFirstOpen(
  () => usePresentationStore((s) => s.isEditorOpen),
  () => import("@/components/studio/slides/slides-studio").then((m) => m.SlidesStudio),
)

export const ThemeDesigner = onFirstOpen(
  () => useBroadcastStore((s) => s.isDesignerOpen),
  () => import("@/components/broadcast/theme-designer").then((m) => m.ThemeDesigner),
)
