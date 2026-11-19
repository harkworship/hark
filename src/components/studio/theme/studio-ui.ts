import { create } from "zustand"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { Readability } from "@/lib/readability"

export type ThemeTab = "looks" | "text" | "background" | "brand" | "layers"

export type ThemePanel = "fonts" | "effects" | "adjust" | "filters"

/**
 * What is picked on the slide: a text role, the background, the shade or an
 * overlay id (the logo is an overlay).
 */
export type ThemeTarget = "verse" | "reference" | "background" | "shade" | (string & {})

export interface LookTrial {
  id: string
  name: string
  /** The draft with the look on it. Only the canvas draws it. */
  theme: BroadcastTheme
}

/** A look under the pointer or keyboard focus. Only the canvas draws it. */
export interface LookHover {
  id: string
  theme: BroadcastTheme
}

/**
 * A Play transition run. It mounts on black, then `on` turns true and the
 * output's own transition brings in `theme` with `verse`.
 */
export interface PlayRun {
  /** New for each click, so a second click starts again from black. */
  id: number
  theme: BroadcastTheme
  verse: VerseRenderData
  on: boolean
}

export interface Upload {
  kind: "image" | "video"
  /** A data URL for an image, the media path for a video. */
  src: string
}

interface ThemeStudioUi {
  tab: ThemeTab
  drawerOpen: boolean
  panel: ThemePanel | null
  sel: ThemeTarget | null
  /** A look on trial. Nothing is saved or sent live while it is set. */
  trial: LookTrial | null
  /** A look shown while a tile is hovered or focused. No bar, no change to the draft. */
  hover: LookHover | null
  /** Which sample verse the stage shows. */
  sample: number
  /** Readability of each sample. Null when it can't be measured. */
  readability: (Readability | null)[]
  compare: boolean
  /** Where the Before and After split sits, 0 to 1 across the slide. */
  compareAt: number
  edgeGuide: boolean
  /** Zoom as a factor of the design size. Null fits the slide to the stage. */
  zoom: number | null
  fitScale: number
  /** The draft as it was last saved, so the top bar knows about unsaved changes. */
  savedDraft: BroadcastTheme | null
  past: BroadcastTheme[]
  future: BroadcastTheme[]
  confirm: "save" | "leave" | null
  /** True while a menu or popover is open, so the hint row shows only Esc. */
  menuOpen: boolean
  /** The Play transition run, or null when it is not playing. */
  play: PlayRun | null
  /** True while double-click has the photo ready to drag inside the frame. */
  movePhoto: boolean
  /** Fonts picked this session, newest first. */
  recentFonts: string[]
  /** Pictures and videos uploaded this session, newest first. */
  uploads: Upload[]
  /** Set after the brand kit was applied, so the drawer can offer Undo. */
  brandApplied: boolean
}

const initial: ThemeStudioUi = {
  tab: "looks",
  drawerOpen: true,
  panel: null,
  sel: null,
  trial: null,
  hover: null,
  sample: 0,
  readability: [null, null, null],
  compare: false,
  compareAt: 0.4,
  edgeGuide: true,
  zoom: null,
  fitScale: 0.5,
  savedDraft: null,
  past: [],
  future: [],
  confirm: null,
  menuOpen: false,
  play: null,
  movePhoto: false,
  recentFonts: [],
  uploads: [],
  brandApplied: false,
}

/** Theme Studio view state. Nothing here is saved with the theme. */
export const useThemeUi = create<ThemeStudioUi>(() => ({ ...initial }))

export const themeUi = {
  set: (patch: Partial<ThemeStudioUi>) => useThemeUi.setState(patch),
  get: () => useThemeUi.getState(),
  /**
   * A clean view for a new session. Recent fonts and uploads stay, and so
   * does the fit, which the stage may have measured already.
   */
  reset: (savedDraft: BroadcastTheme | null) => {
    const { recentFonts, uploads, fitScale } = useThemeUi.getState()
    useThemeUi.setState({ ...initial, recentFonts, uploads, fitScale, savedDraft })
  },
  openTab: (tab: ThemeTab) => {
    const s = useThemeUi.getState()
    // Clicking the open tab folds the drawer away.
    if (s.tab === tab && s.drawerOpen && !s.panel) useThemeUi.setState({ drawerOpen: false })
    else useThemeUi.setState({ tab, drawerOpen: true, panel: null })
  },
  /** Open a side panel, or close it when it is already open. */
  togglePanel: (panel: ThemePanel) => {
    const s = useThemeUi.getState()
    useThemeUi.setState({ panel: s.panel === panel ? null : panel })
  },
}
