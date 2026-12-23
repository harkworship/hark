import { create } from "zustand"
import { forgetAddedColours } from "../added-colours"
import type { Box } from "../geometry"
import type { CropRatio } from "../crop"
import type { CopiedStyle } from "./ops"
import type { Slide, SlideElement } from "@/types/presentation"
import type { SampleId } from "@/lib/summary-samples"

/** Where the deck stands against the disk. "failed" means the last write didn't land. */
export type SaveState = "saved" | "saving" | "failed"

/** "themes" is only in the presentation theme Studio. */
export type LibraryTab =
  | "themes"
  | "templates"
  | "elements"
  | "text"
  | "uploads"
  | "background"
  | "layers"

export type SidePanel =
  | "effects"
  | "filters"
  | "adjust"
  | "frame"
  | "position"
  | "colour"
  | "animate"
  | "transition"
  /** The theme's default text and shape styles. Only in the presentation theme Studio. */
  | "defaults"

/** What the colour panel is painting. */
export type ColourTarget = "text" | "fill" | "stroke" | "background"

export interface CropState {
  id: string
  /** The whole picture on the page, in design pixels. */
  full: Box
  /** The crop rectangle inside `full`. */
  rect: Box
  ratio: CropRatio
}

export interface TemplatePreview {
  slideId: string
  name: string
  /** What the slide would hold. It shows over the canvas and is not in the deck. */
  content: Pick<Slide, "background" | "elements">
}

interface StudioUi {
  view: "canvas" | "grid"
  tab: LibraryTab
  edgeGuide: boolean
  drawerOpen: boolean
  panel: SidePanel | null
  colourTarget: ColourTarget
  /** Zoom as a factor of the design size. Null fits the slide to the stage. */
  zoom: number | null
  /** The scale the stage last fitted to, so the % readout means something. */
  fitScale: number
  editingTextId: string | null
  crop: CropState | null
  /** True while a menu or popover is open, so the hint row shows only Esc. */
  menuOpen: boolean
  /** The sample a summary theme is shown with. */
  sample: SampleId
  templatePreview: TemplatePreview | null
  saveState: SaveState
  /** Selected slide ids in the grid and strip. */
  slideSel: string[]
  clipboard: SlideElement[] | null
  pasteCount: number
  copiedStyle: CopiedStyle | null
  /** Pressed state of B, I and U while typing inside a text box. */
  inline: {
    bold: boolean
    italic: boolean
    underline: boolean
    /** The size a run sets at the selection, or null for the box's own size. */
    fontSize: number | null
    /** The font a run sets at the selection, or null for the box's own font. */
    fontFamily: string | null
    /** The colour a run sets at the selection, or null for the box's own colour. */
    color: string | null
  } | null
}

const initial: StudioUi = {
  view: "canvas",
  tab: "templates",
  edgeGuide: false,
  drawerOpen: true,
  panel: null,
  colourTarget: "text",
  zoom: null,
  fitScale: 0.5,
  editingTextId: null,
  crop: null,
  menuOpen: false,
  sample: "short",
  templatePreview: null,
  saveState: "saved",
  slideSel: [],
  clipboard: null,
  pasteCount: 0,
  copiedStyle: null,
  inline: null,
}

/** Studio view state. Nothing here is saved with the deck. */
export const useStudioUi = create<StudioUi>(() => ({ ...initial }))

export const studioUi = {
  set: (patch: Partial<StudioUi>) => useStudioUi.setState(patch),
  get: () => useStudioUi.getState(),
  /**
   * Back to a clean view, keeping the clipboard so copy works across decks. The
   * stage only measures its fit when its size changes, so that stays too.
   */
  reset: () => {
    const { clipboard, copiedStyle, fitScale } = useStudioUi.getState()
    useStudioUi.setState({ ...initial, clipboard, copiedStyle, fitScale })
    forgetAddedColours()
  },
  openTab: (tab: LibraryTab) => {
    const s = useStudioUi.getState()
    // Clicking the open tab folds the drawer away.
    if (s.tab === tab && s.drawerOpen && !s.panel) useStudioUi.setState({ drawerOpen: false })
    else useStudioUi.setState({ tab, drawerOpen: true, panel: null })
  },
  /** Open a side panel. The drawer folds away while it is open. */
  openPanel: (panel: SidePanel | null) => {
    const s = useStudioUi.getState()
    useStudioUi.setState({ panel: s.panel === panel ? null : panel })
  },
  openColour: (target: ColourTarget) =>
    useStudioUi.setState({ panel: "colour", colourTarget: target }),
}

export const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2]

/** The next zoom step in or out from the current scale. */
export function stepZoom(current: number, dir: 1 | -1): number {
  if (dir > 0)
    return ZOOM_STEPS.find((z) => z > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!
  return [...ZOOM_STEPS].reverse().find((z) => z < current - 0.001) ?? ZOOM_STEPS[0]!
}
