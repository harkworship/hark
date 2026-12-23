/** The side panels: Fonts, Effects, Filters, Adjust photo and Background colour. */
import { useThemeUi } from "./studio-ui"
import { FontsPanel } from "./panels/fonts"
import { EffectsPanel } from "./panels/effects"
import { AdjustPanel, FiltersPanel } from "./panels/photo"
import { ColourPanel } from "./panels/colour"

export function ThemeSidePanel() {
  const panel = useThemeUi((s) => s.panel)
  if (panel === "fonts") return <FontsPanel />
  if (panel === "effects") return <EffectsPanel />
  if (panel === "adjust") return <AdjustPanel />
  if (panel === "filters") return <FiltersPanel />
  if (panel === "colour") return <ColourPanel />
  return null
}
