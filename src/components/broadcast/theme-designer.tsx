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
 * opens. Scripture themes have the Studio. Song and Presentation keep their
 * older designers, which load only when one of those tabs is picked.
 */
export function ThemeDesigner() {
  const designerTab = useBroadcastStore((s) => s.designerTab)
  if (designerTab === "scripture") return <ThemeStudio />
  return (
    <Suspense fallback={null}>
      <ClassicThemeDesigner />
    </Suspense>
  )
}
