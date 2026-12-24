/** The drawer that is open, under its title. */
import type { ThemeTab } from "../studio-ui"
import { useThemeUi, themeUi } from "../studio-ui"
import { refocusIfLost } from "../focus"
import { StudioDrawer } from "../../shell"
import { LooksDrawer } from "./looks-drawer"
import { LayoutsDrawer } from "./layouts-drawer"
import { SectionsDrawer } from "./sections-drawer"
import { SongTextDrawer } from "./song-text-drawer"
import { TextDrawer } from "./text-drawer"
import { BackgroundDrawer } from "./background-drawer"
import { BrandDrawer } from "./brand-drawer"
import { LayersDrawer } from "./layers-drawer"

const TITLES: Record<ThemeTab, string> = {
  looks: "Looks",
  layouts: "Layouts",
  sections: "Sections",
  text: "Text",
  background: "Background",
  brand: "Brand",
  layers: "Layers",
}

export function ThemeDrawer() {
  const tab = useThemeUi((s) => s.tab)
  const song = useThemeUi((s) => s.mode === "song")
  return (
    <StudioDrawer
      title={TITLES[tab]}
      onCollapse={() => {
        themeUi.set({ drawerOpen: false })
        refocusIfLost()
      }}
    >
      {tab === "looks" && <LooksDrawer />}
      {tab === "layouts" && <LayoutsDrawer />}
      {tab === "sections" && <SectionsDrawer />}
      {tab === "text" && (song ? <SongTextDrawer /> : <TextDrawer />)}
      {tab === "background" && <BackgroundDrawer />}
      {tab === "brand" && <BrandDrawer />}
      {tab === "layers" && <LayersDrawer />}
    </StudioDrawer>
  )
}
