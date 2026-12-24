/**
 * The library drawer: templates, elements, text styles, the operator's own
 * uploads, backgrounds and the layer list. Everything here adds to or changes
 * the slide in one undo step.
 */
import { StudioDrawer } from "../shell"
import { ThemesTab } from "../pres-theme/themes-drawer"
import { refocusIfLost } from "./actions"
import { studioUi, useStudioUi, type LibraryTab } from "./studio-ui"
import { TemplatesTab } from "./library/templates-tab"
import { ElementsTab, TextTab } from "./library/insert-tabs"
import { UploadsTab } from "./library/uploads-tab"
import { BackgroundTab } from "./library/background-tab"
import { LayersTab } from "./library/layers-tab"

const TITLES: Record<LibraryTab, string> = {
  themes: "Themes",
  templates: "Templates",
  elements: "Elements",
  text: "Text",
  uploads: "Uploads",
  background: "Background",
  layers: "Layers",
}

export function StudioLibrary() {
  const tab = useStudioUi((s) => s.tab)
  return (
    <StudioDrawer
      title={TITLES[tab]}
      onCollapse={() => {
        studioUi.set({ drawerOpen: false })
        refocusIfLost()
      }}
    >
      {tab === "themes" && <ThemesTab />}
      {tab === "templates" && <TemplatesTab />}
      {tab === "elements" && <ElementsTab />}
      {tab === "text" && <TextTab />}
      {tab === "uploads" && <UploadsTab />}
      {tab === "background" && <BackgroundTab />}
      {tab === "layers" && <LayersTab />}
    </StudioDrawer>
  )
}
