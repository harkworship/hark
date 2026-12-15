import { useBroadcastStore } from "@/stores"
import { ThemeStudio } from "@/components/studio/theme/theme-studio"
import { PresThemeStudio } from "@/components/studio/pres-theme/pres-theme-studio"

/**
 * The theme designer. Each kind has its own Studio, a new session for each
 * switch. Scripture and Song themes start editing the tab's default theme as
 * the designer opens. A Presentation theme opens in its own scratch draft.
 */
export function ThemeDesigner({
  onCloseAutoFocus,
}: {
  /** Where focus goes when the designer closes, if not where it was when it opened. */
  onCloseAutoFocus?: (e: Event) => void
}) {
  const designerTab = useBroadcastStore((s) => s.designerTab)
  if (designerTab === "presentation" || designerTab === "summary") {
    return (
      <PresThemeStudio key={designerTab} kind={designerTab} onCloseAutoFocus={onCloseAutoFocus} />
    )
  }
  return <ThemeStudio key={designerTab} kind={designerTab} onCloseAutoFocus={onCloseAutoFocus} />
}
