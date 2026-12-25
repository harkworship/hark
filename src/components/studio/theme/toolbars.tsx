/** The bar above the slide: one for the words, the background, the logo and the shade. */
import { useThemeUi } from "./studio-ui"
import { TextBar } from "./toolbars/text-bar"
import { BackgroundBar } from "./toolbars/background-bar"
import { LogoBar } from "./toolbars/logo-bar"
import { LabelBar } from "./toolbars/label-bar"
import { ShadeBar } from "./toolbars/shade-bar"
import { LookBar } from "./toolbars/look-bar"
import { LayoutBar } from "./toolbars/layout-bar"

/** The toolbar for whatever is picked on the slide. */
export function ThemeToolbar() {
  const previewing = useThemeUi((s) => !!s.trial)
  const sel = useThemeUi((s) => s.sel)
  if (previewing) return <LookBar />
  if (sel === "verse" || sel === "reference")
    return <TextBar role={sel === "verse" ? "verse" : "reference"} />
  if (sel === "background") return <BackgroundBar />
  if (sel === "logo") return <LogoBar />
  if (sel === "label") return <LabelBar />
  if (sel === "shade") return <ShadeBar />
  return <LayoutBar />
}
