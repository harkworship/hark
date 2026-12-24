import { create } from "zustand"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { Song } from "@/types"
import type { Readability } from "@/lib/readability"
import { isChorusSlide, type SongFit } from "@/lib/song-style"
import { forgetAddedColours } from "../added-colours"
import { refocusIfLost } from "./focus"
import { SAMPLES, type Sample } from "./samples"
import { SAMPLE_HYMN, firstSlide, hymnSlides } from "./hymn"
import { isNonWide, stageResolution, type ScreenSize } from "@/lib/screen-geometry"
import { useOutputStore } from "@/stores/output-store"

export type ThemeTab = "looks" | "layouts" | "sections" | "text" | "background" | "brand" | "layers"

/** Scripture themes draw verses. Song themes draw hymn slides. */
export type ThemeMode = "scripture" | "song"

/** The hymn the Song designer shows. */
export interface StudioHymn {
  title: string
  number: number | null
  /** True for the built-in sample, when no hymnal could be read. */
  sample: boolean
  /** The song itself, so its slides can be built again when the slide settings change. */
  song: Song
}

export type ThemePanel = "fonts" | "effects" | "adjust" | "filters" | "colour"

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
  mode: ThemeMode
  /** The slides the stage can show: sample verses, or the slides of one hymn. */
  samples: Sample[]
  /** The hymn on show in the Song designer. Null in Scripture. */
  hymn: StudioHymn | null
  /** How the slide on show fitted its words. Null when it is not a hymn slide. */
  fit: SongFit | null
  tab: ThemeTab
  drawerOpen: boolean
  panel: ThemePanel | null
  sel: ThemeTarget | null
  /** A look on trial. Nothing is saved or sent live while it is set. */
  trial: LookTrial | null
  /** A look shown while a tile is hovered or focused. No bar, no change to the draft. */
  hover: LookHover | null
  /** Which sample the stage shows, as an index into `samples`. */
  sample: number
  /** Readability of each sample. Null when it can't be measured. */
  readability: (Readability | null)[]
  /**
   * True when the theme on show has a video background. The check reads a
   * still drawing of the theme, which has no video frame, so it says it did
   * not check rather than give a verdict.
   */
  readSkipped: boolean
  compare: boolean
  /** Where the Before and After split sits, 0 to 1 across the slide. */
  compareAt: number
  edgeGuide: boolean
  /** Preview screen shape override in the Studio. Null follows the Main screen. */
  previewShape: ScreenSize | null
  /** Zoom as a factor of the design size. Null fits the slide to the stage. */
  zoom: number | null
  fitScale: number
  /** The draft as it was last saved, so the top bar knows about unsaved changes. */
  savedDraft: BroadcastTheme | null
  /** A save on its way to disk, or one that did not land. Null otherwise. */
  saving: "saving" | "failed" | null
  past: BroadcastTheme[]
  future: BroadcastTheme[]
  confirm: "leave" | null
  /** What to do once the leave question is answered: leave, switch kind or open another theme. */
  afterLeave: (() => void) | null
  /** The saved theme the delete question is about. */
  deleting: string | null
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
  mode: "scripture",
  samples: SAMPLES,
  hymn: null,
  fit: null,
  tab: "looks",
  drawerOpen: true,
  panel: null,
  sel: null,
  trial: null,
  hover: null,
  sample: 0,
  readability: [null, null, null],
  readSkipped: false,
  compare: false,
  compareAt: 0.4,
  edgeGuide: true,
  previewShape: null,
  zoom: null,
  fitScale: 0.5,
  savedDraft: null,
  saving: null,
  past: [],
  future: [],
  confirm: null,
  afterLeave: null,
  deleting: null,
  menuOpen: false,
  play: null,
  movePhoto: false,
  recentFonts: [],
  uploads: [],
  brandApplied: false,
}

/**
 * The screen the stage draws for: the shape picked to preview, or else the
 * main screen when it isn't widescreen. Undefined is a 16:9 screen.
 */
export function previewSize(
  shape: ScreenSize | null = useThemeUi.getState().previewShape,
): ScreenSize | undefined {
  if (shape) return shape
  const monitor = useOutputStore.getState().monitor?.size
  return isNonWide(monitor) ? stageResolution(monitor) : undefined
}

/** Theme Studio view state. Nothing here is saved with the theme. */
export const useThemeUi = create<ThemeStudioUi>(() => ({ ...initial }))

export const themeUi = {
  set: (patch: Partial<ThemeStudioUi>) => useThemeUi.setState(patch),
  get: () => useThemeUi.getState(),
  /**
   * A clean view for a new session. Recent fonts and uploads stay, and so
   * does the fit, which the stage may have measured already. A Song session
   * keeps the hymn it already has, and a new one starts on the sample hymn.
   */
  reset: (savedDraft: BroadcastTheme | null, mode: ThemeMode = "scripture") => {
    const s = useThemeUi.getState()
    const keepHymn = mode === "song" && s.mode === "song" && !!s.hymn
    const hymn =
      mode !== "song"
        ? null
        : keepHymn
          ? s.hymn
          : {
              title: SAMPLE_HYMN.title,
              number: SAMPLE_HYMN.number,
              sample: true,
              song: SAMPLE_HYMN,
            }
    // A hymn's slides follow the theme's slide settings: a title slide and split sections.
    const samples = hymn
      ? hymnSlides(hymn.song, hymn.sample, savedDraft, previewSize(null))
      : SAMPLES
    useThemeUi.setState({
      ...initial,
      mode,
      samples,
      hymn,
      sample: hymn ? Math.max(0, firstSlide(samples, false)) : 0,
      readability: samples.map(() => null),
      // Song slides have a footer and a title column near the edge, so the guide starts off.
      edgeGuide: mode !== "song",
      recentFonts: s.recentFonts,
      uploads: s.uploads,
      fitScale: s.fitScale,
      savedDraft,
    })
    forgetAddedColours()
  },
  openTab: (tab: ThemeTab) => {
    const s = useThemeUi.getState()
    // Clicking the open tab folds the drawer away.
    if (s.tab === tab && s.drawerOpen && !s.panel) useThemeUi.setState({ drawerOpen: false })
    else useThemeUi.setState({ tab, drawerOpen: true, panel: null })
    // "Edit" beside the brand fonts goes away with the drawer it is in.
    refocusIfLost()
  },
  /** Open a side panel, or close it when it is already open. */
  togglePanel: (panel: ThemePanel) => {
    const s = useThemeUi.getState()
    if (s.panel === panel) themeUi.closePanel()
    else useThemeUi.setState({ panel })
  },
  closePanel: () => {
    useThemeUi.setState({ panel: null })
    refocusIfLost()
  },
}

/** The slide on show. */
export function sampleOf(s: Pick<ThemeStudioUi, "samples" | "sample">): VerseRenderData | null {
  return s.samples[s.sample]?.verse ?? s.samples[0]?.verse ?? null
}

/** True when the Song designer shows a chorus or refrain slide. */
export function chorusOnShow(s: Pick<ThemeStudioUi, "mode" | "samples" | "sample">): boolean {
  return s.mode === "song" && isChorusSlide(sampleOf(s))
}
