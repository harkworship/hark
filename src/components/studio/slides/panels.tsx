/**
 * The side panel's deep settings. Quick changes live on the toolbar. These
 * are the ones that need room: effects, photo looks, exact position, colour,
 * animation and the slide transition.
 */
import { Helper, SidePanel as PanelFrame } from "../shell"
import { refocusIfLost } from "./actions"
import { useSelected } from "./hooks"
import { DefaultsPanel } from "../pres-theme/defaults-panel"
import { studioUi, useStudioUi, type ColourTarget, type SidePanel } from "./studio-ui"
import { EffectsPanel } from "./panels/effects"
import { FiltersPanel, AdjustPanel, FramePanel } from "./panels/photo"
import { PositionPanel } from "./panels/position"
import { ColourPanel } from "./panels/colour"
import { AnimatePanel } from "./panels/animate"
import { TransitionPanel } from "./panels/transition"

const COLOUR_TITLES: Record<ColourTarget, string> = {
  text: "Text colour",
  fill: "Fill colour",
  stroke: "Border colour",
  background: "Background",
}

const TITLES: Record<SidePanel, string> = {
  effects: "Effects",
  filters: "Filters",
  adjust: "Adjust",
  frame: "Frame",
  position: "Position",
  colour: "Colour",
  animate: "Animate",
  transition: "Transition",
  defaults: "Default styles",
}

/** The open side panel, or nothing. */
export function StudioSidePanel() {
  const panel = useStudioUi((s) => s.panel)
  const target = useStudioUi((s) => s.colourTarget)
  const sel = useSelected()
  if (!panel) return null
  const close = () => {
    studioUi.openPanel(null)
    refocusIfLost()
  }
  const first = sel[0]
  const title =
    panel === "colour"
      ? target === "stroke" && first?.type === "shape" && first.shape === "line"
        ? "Line colour"
        : COLOUR_TITLES[target]
      : TITLES[panel]

  let body: React.ReactNode = null
  if (panel === "transition") body = <TransitionPanel />
  else if (panel === "defaults") body = <DefaultsPanel />
  else if (panel === "colour") body = <ColourPanel />
  else if (!first) body = <Helper>Pick something on the slide first.</Helper>
  else if (panel === "position") body = <PositionPanel sel={sel} />
  else if (panel === "animate") body = <AnimatePanel sel={sel} />
  else if (panel === "effects" && first.type === "text") body = <EffectsPanel el={first} />
  else if (panel === "filters" && first.type === "image") body = <FiltersPanel el={first} />
  else if (panel === "adjust" && first.type === "image") body = <AdjustPanel el={first} />
  else if (panel === "frame" && first.type === "image") body = <FramePanel el={first} />
  else body = <Helper>This setting isn't for the selected item.</Helper>

  return (
    <PanelFrame title={title} onClose={close}>
      {body}
    </PanelFrame>
  )
}
