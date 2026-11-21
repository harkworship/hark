import { lazy, Suspense } from "react"
import { useBroadcastStore } from "@/stores"
import { ThemeStudio } from "@/components/studio/theme/theme-studio"

const ClassicThemeDesigner = lazy(() =>
  import("@/components/broadcast/classic-theme-designer").then((m) => ({
    default: m.ClassicThemeDesigner,
  })),
)

/**
 * The theme designer. The store starts editing the tab's default theme as it
 * opens. Scripture and Song themes have the Studio, a new session for each.
 * Presentation keeps its older designer, which loads only when its tab is
 * picked.
 */
export function ThemeDesigner({
  onCloseAutoFocus,
}: {
  /** Where focus goes when the designer closes, if not where it was when it opened. */
  onCloseAutoFocus?: (e: Event) => void
}) {
  const designerTab = useBroadcastStore((s) => s.designerTab)
  if (designerTab !== "presentation") {
    return <ThemeStudio key={designerTab} kind={designerTab} onCloseAutoFocus={onCloseAutoFocus} />
  }
  return (
    <Suspense fallback={null}>
      <ClassicThemeDesigner onCloseAutoFocus={onCloseAutoFocus} />
    </Suspense>
  )
}
