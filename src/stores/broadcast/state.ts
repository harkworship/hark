/**
 * What the broadcast store holds, one interface per job.
 *
 * `preview` is what the operator is lining up. `program` is what is on the
 * live output window, and the output window only ever shows `program`.
 * `take()` copies preview to program.
 *
 * Each stage has two layers. The bare field is the text layer
 * (VerseRenderData) and the `*Media` field is an image or video drawn behind
 * it. A verse or song has media null. A media library item has an
 * empty-segment text layer with media set. The output payload is
 * `{ theme, verse, media }`.
 */
import type { BroadcastTheme, VerseRenderData, MediaItem, Slide, CountdownState } from "@/types"
import type { LogoUp } from "@/lib/logo"
import type { TransitionSpec } from "@/types/transition"
import type { StateCreator } from "zustand"

/** Which per-type default a broadcast theme is. The live output picks themes by this. */
export type ThemeKind = "scripture" | "song"

/** The scripture and song themes, and which one each kind of content uses. Saved. */
export interface ThemesState {
  themes: BroadcastTheme[]
  /** Per-type default themes; the live output picks by the program's content kind. */
  scriptureThemeId: string
  songThemeId: string
  saveTheme: (theme: BroadcastTheme) => void
  deleteTheme: (id: string) => void
  setDefaultTheme: (kind: ThemeKind, id: string) => void
}

/** What the operator is lining up. The room never sees it. */
export interface PreviewState {
  preview: VerseRenderData | null
  previewMedia: MediaItem | null
  previewSlide: Slide | null
  /** Content kind staged / live / blacked, so the output picks the right per-type theme. */
  previewKind: ThemeKind | null
  /**
   * Counts every write to Preview, a clear included. Work that waits, such as
   * a verse lookup, compares it to tell whether Preview changed meanwhile.
   */
  previewRev: number
  setPreview: (
    item: VerseRenderData | null,
    media?: MediaItem | null,
    slide?: Slide | null,
    kind?: ThemeKind | null,
  ) => void
  /** Patch the staged media layer's settings (no effect on the live output). */
  setPreviewMedia: (patch: Partial<MediaItem>) => void
}

/** What is on the live output window, and the actions that change it. */
export interface ProgramState {
  program: VerseRenderData | null
  programMedia: MediaItem | null
  programSlide: Slide | null
  /** A live pre-service countdown. Never shown together with a verse, media or slide. */
  programCountdown: CountdownState | null
  programKind: ThemeKind | null
  /**
   * Counts every screen command: Take, a slide put on screen, Clear, Black
   * (even on an empty screen), a click build, a countdown. A lookup that goes
   * on screen when it lands compares it, so it never undoes a newer command.
   */
  programRev: number
  /**
   * Which schedule item and slide Program shows, as a key the schedule store
   * builds. Null for a one-off take. The on-air markers compare it to the live
   * cursor, so a restore after Black can never mark the wrong item live.
   */
  programSource: string | null
  /** Frame keys for the live program's background and optional foreground. They drive the transition. */
  programBackgroundKey: string
  programForegroundKey: string | null
  /** Transition resolved for the live program. Slide wins over theme, theme over global. */
  programTransition: TransitionSpec
  /** Click-to-build cursor: how many of the live slide's click builds are revealed. */
  programBuildStep: number
  take: () => void
  /** Set Program directly, skipping Preview. Live slide-advance uses this. */
  setProgram: (
    item: VerseRenderData | null,
    media?: MediaItem | null,
    slide?: Slide | null,
    kind?: ThemeKind | null,
    source?: string | null,
    /** How many of the slide's click builds are already showing. None unless given. */
    builds?: number,
  ) => void
  /**
   * Patch the live media layer's settings (fit/loop/mute/paused/…) and re-push.
   * Any `seekToken` or `restartToken` asks for a seek or restart, and the store
   * gives it the next token.
   */
  setProgramMedia: (patch: Partial<MediaItem>) => void
  /** Report the live program video's playback position (from the monitor). */
  clearProgram: () => void
  /** Put a pre-service countdown live (replaces any current program content). */
  startCountdown: (countdown: CountdownState) => void
  /** Clear the live countdown (goes to black). */
  stopCountdown: () => void
  /**
   * Re-push the current program to the output window (after it opens / theme
   * change). With `cut`, the room window replaces its frame at once and
   * says so (see `LivePayload.cut`). Resolves true once the backend has the
   * frame, false when nothing was sent.
   */
  syncProgramToOutput: (cut?: number) => Promise<boolean>
  /**
   * Consume one click-build step (Page Down/Up) on the live slide. Returns true
   * when a step was consumed; false lets the caller advance the slide instead.
   */
  stepProgramBuild: (delta: 1 | -1) => boolean
}

/**
 * What stands between the item on screen and the room, one at a time. Under
 * `black` and `logo` the item is moved to `preBlack*`, and the room sees
 * nothing or the logo. Under `clear` it stays on Program, still on air, and
 * only its background is drawn.
 */
export type Cover = "none" | "black" | "clear" | "logo"

/** Blank, Clear and Logo, and what they are holding, so pressing one again brings the item back. */
export interface CoverState {
  cover: Cover
  /** What the room sees while the cover is `logo`, and null at any other time. */
  logoUp: LogoUp | null
  /** Holds the program while the screen is blacked or shows the logo, so the same key can restore it. */
  preBlackProgram: VerseRenderData | null
  preBlackMedia: MediaItem | null
  /** Where a held video was, in seconds. The engine says, as it plays the clip. Null when unknown. */
  preBlackAt: number | null
  /** The held video had already ended. The engine says this too. */
  preBlackEnded: boolean
  preBlackSlide: Slide | null
  /** A countdown blanked with `B`. It keeps its end time, so it comes back where it would be. */
  preBlackCountdown: CountdownState | null
  preBlackKind: ThemeKind | null
  preBlackSource: string | null
  /** Build cursor saved while blacked, restored with the program. */
  preBlackBuildStep: number
  /** Clear was on when Blank was pressed, so a phone that lifts Blank does not bring the words back. */
  preBlackCleared: boolean
  /** Black the live screen; press again to restore the previous program. */
  toggleBlack: () => void
  /**
   * Take everything but the background off the screen; press again to bring it
   * back. Under Blank it brings the held item up already cleared. When there is
   * nothing to clear the screen stays as it is, and the island says why, with
   * a button for `logo` if the caller gives one.
   */
  toggleClear: (logo?: () => void) => void
  /** Show the logo in the item's place, or this one in place of the logo that is up. */
  showLogo: (logo: LogoUp) => void
  /** Take the logo down and bring back the item it covers. */
  hideLogo: () => void
  /** The logo that is up moves on to its next slide, and round to the first again. */
  nextLogoSlide: () => void
}

/** The theme designer and its draft. */
export interface DesignerState {
  /** Which type the Theme Designer is editing. Drives the library's "set as default". */
  designerTab: ThemeKind | "presentation" | "summary"
  setDesignerTab: (tab: ThemeKind | "presentation" | "summary") => void
  isDesignerOpen: boolean
  editingThemeId: string | null
  draftTheme: BroadcastTheme | null
  setDesignerOpen: (open: boolean) => void
  startEditing: (themeId: string) => void
  updateDraft: (updates: Partial<BroadcastTheme>) => void
  /** Put back a whole draft exactly as it was, for undo and redo. */
  replaceDraft: (theme: BroadcastTheme) => void
  saveDraft: () => void
  discardDraft: () => void
}

export type BroadcastState = ThemesState & PreviewState & ProgramState & CoverState & DesignerState

/** One part of the store. It reads and writes the whole of it. */
export type Part<T> = StateCreator<BroadcastState, [], [], T>
