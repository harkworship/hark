import { create } from "zustand"
import { invoke } from "@tauri-apps/api/core"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { firstBad, isBroadcastTheme } from "@/lib/saved-shape"
import type { BroadcastTheme, VerseRenderData, MediaItem, Slide, CountdownState } from "@/types"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { normalizeLegacyTransition, resolveTransition } from "@/lib/transition"
import { nextBuildStep } from "@/lib/element-builds"
import { slideFrameKeys } from "@/lib/slide-frame"
import { normalizeTheme } from "@/lib/theme-normalize"
import { keepOwnArea } from "@/lib/song-style"
import { useSettingsStore } from "@/stores/settings-store"
import { BLACK_TRANSITION, DEFAULT_TRANSITION } from "@/types/transition"
import type { TransitionSpec } from "@/types/transition"

/** Which per-type default a broadcast theme is. The live output picks themes by this. */
export type ThemeKind = "scripture" | "song"

/** The default broadcast theme for a content kind. Scripture is the fallback. */
export function pickThemeForKind(
  themes: BroadcastTheme[],
  scriptureThemeId: string,
  songThemeId: string,
  kind: ThemeKind | null,
): BroadcastTheme {
  const id = kind === "song" ? songThemeId : scriptureThemeId
  return themes.find((t) => t.id === id) ?? themes[0]
}

interface BroadcastState {
  themes: BroadcastTheme[]
  /** Per-type default themes; the live output picks by the program's content kind. */
  scriptureThemeId: string
  songThemeId: string
  /** Which type the Theme Designer is editing. Drives the library's "set as default". */
  designerTab: ThemeKind | "presentation" | "summary"

  // `preview` is what the operator is lining up. `program` is what is on the
  // live output window, and the output window only ever shows `program`.
  // `take()` copies preview to program.
  //
  // Each stage has two layers. The bare field is the text layer
  // (VerseRenderData) and the `*Media` field is an image or video drawn behind
  // it. A verse or song has media null. A media library item has an
  // empty-segment text layer with media set. The output payload is
  // `{ theme, verse, media }`.
  preview: VerseRenderData | null
  previewMedia: MediaItem | null
  previewSlide: Slide | null
  program: VerseRenderData | null
  programMedia: MediaItem | null
  programSlide: Slide | null
  /** A live pre-service countdown. Never shown together with a verse, media or slide. */
  programCountdown: CountdownState | null
  /** Keep Blank active even without a frame to restore, including after a timer ends. */
  holdAutomatic: boolean
  /** Holds the program while the screen is blacked, so `B` can restore it. */
  preBlackProgram: VerseRenderData | null
  preBlackMedia: MediaItem | null
  preBlackSlide: Slide | null
  /** A countdown blanked with `B`. It keeps its end time, so it comes back where it would be. */
  preBlackCountdown: CountdownState | null
  /** Content kind staged / live / blacked, so the output picks the right per-type theme. */
  previewKind: ThemeKind | null
  /**
   * Counts every write to Preview, a clear included. Work that waits, such as
   * a verse lookup, compares it to tell whether Preview changed meanwhile.
   */
  previewRev: number
  /**
   * Counts every screen command: Take, a slide put on screen, Clear, Black
   * (even on an empty screen), a click build, a countdown. A lookup that goes
   * on screen when it lands compares it, so it never undoes a newer command.
   */
  programRev: number
  programKind: ThemeKind | null
  preBlackKind: ThemeKind | null
  /**
   * Which schedule item and slide Program shows, as a key the schedule store
   * builds. Null for a one-off take. The on-air markers compare it to the live
   * cursor, so a restore after Black can never mark the wrong item live.
   */
  programSource: string | null
  preBlackSource: string | null
  /** Frame keys for the live program's background and optional foreground. They drive the transition. */
  programBackgroundKey: string
  programForegroundKey: string | null
  /** Transition resolved for the live program. Slide wins over theme, theme over global. */
  programTransition: TransitionSpec
  /** Click-to-build cursor: how many of the live slide's click builds are revealed. */
  programBuildStep: number
  /** Build cursor saved while blacked, restored with the program. */
  preBlackBuildStep: number

  // Designer state
  isDesignerOpen: boolean
  editingThemeId: string | null
  draftTheme: BroadcastTheme | null

  // Theme management
  saveTheme: (theme: BroadcastTheme) => void
  deleteTheme: (id: string) => void
  setDefaultTheme: (kind: ThemeKind, id: string) => void
  setDesignerTab: (tab: ThemeKind | "presentation" | "summary") => void

  // Staging / live
  setPreview: (
    item: VerseRenderData | null,
    media?: MediaItem | null,
    slide?: Slide | null,
    kind?: ThemeKind | null,
  ) => void
  take: () => void
  /** Set Program directly, skipping Preview. Live slide-advance uses this. */
  setProgram: (
    item: VerseRenderData | null,
    media?: MediaItem | null,
    slide?: Slide | null,
    kind?: ThemeKind | null,
    source?: string | null,
  ) => void
  /**
   * Patch the live media layer's settings (fit/loop/mute/paused/…) and re-push.
   * Any `seekToken` or `restartToken` asks for a seek or restart, and the store
   * gives it the next token.
   */
  setProgramMedia: (patch: Partial<MediaItem>) => void
  /** Patch the staged media layer's settings (no effect on the live output). */
  setPreviewMedia: (patch: Partial<MediaItem>) => void
  /** Report the live program video's playback position (from the monitor). */
  clearProgram: () => void
  /** Black the live screen; press again to restore the previous program. */
  toggleBlack: () => void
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

  // Designer actions
  setDesignerOpen: (open: boolean) => void
  startEditing: (themeId: string) => void
  updateDraft: (updates: Partial<BroadcastTheme>) => void
  /** Put back a whole draft exactly as it was, for undo and redo. */
  replaceDraft: (theme: BroadcastTheme) => void
  saveDraft: () => void
  discardDraft: () => void
}

/** The media last sent to the output, as `id|src`, or null. */
let takenMedia: string | null = null
/** Counts each new clip or image sent to the output. Sent with the frame. */
let mediaTake = 0

/**
 * The seek token the output's player must not apply when it mounts: one that
 * came with the media from an earlier take, or one a restart has replaced.
 */
let staleSeek: number | undefined
/** The restart and seek tokens last sent, to spot a restart or a seek. */
let sentRestart: number | undefined
let sentSeek: number | undefined
/**
 * Counts each new take, seek and restart of the live clip. It never goes back
 * down, so the main window can tell an output event sent before the latest
 * one from an event sent after it. A fresh copy of the clip taken in place
 * drops its tokens, which moves neither player, so it does not count.
 */
let mediaRev = 0
/**
 * Numbers every seek and restart of the live clip. It never goes back down,
 * so a fresh copy of a clip never reuses a token the output has applied: the
 * output would take the new seek for one it already made and skip it.
 */
let playbackToken = 0

/** The take number of the media now on the output. */
export function currentMediaTake(): number {
  return mediaTake
}

/** The playback revision of the media now on the output. */
export function currentMediaRev(): number {
  return mediaRev
}

/** The media as the output gets it, without a seek that is not this take's. */
function outputMedia(media: MediaItem | null): MediaItem | null {
  if (!media || media.seekToken === undefined || media.seekToken !== staleSeek) return media
  return { ...media, seekToken: undefined, seekTime: undefined }
}

/** Push the live frame (content, transition keys, build cursor) to Rust, which owns it and forwards it to the live-output window. */
function pushToOutput(
  theme: BroadcastTheme,
  verse: VerseRenderData | null,
  media: MediaItem | null,
  slide: Slide | null,
  countdown: CountdownState | null,
  backgroundKey: string,
  foregroundKey: string | null,
  transition: TransitionSpec,
  buildStep: number,
  cut: number | undefined,
): Promise<boolean> {
  const key = media ? `${media.id}|${media.src}` : null
  const newTake = key !== takenMedia
  const seeked = media?.seekToken !== undefined && media.seekToken !== sentSeek
  const restarted = media?.restartToken !== undefined && media.restartToken !== sentRestart
  if (newTake) {
    takenMedia = key
    if (key) mediaTake++
    staleSeek = media?.seekToken
  } else if (media && media.restartToken !== sentRestart) {
    staleSeek = media.seekToken
  }
  sentRestart = media?.restartToken
  sentSeek = media?.seekToken
  if (media?.seekToken !== staleSeek) staleSeek = undefined
  if (media && (newTake || seeked || restarted)) mediaRev++
  return invoke("set_live_output", {
    payload: {
      theme,
      verse,
      media: outputMedia(media),
      mediaTake,
      mediaRev,
      slide,
      countdown,
      backgroundKey,
      foregroundKey,
      transition,
      buildStep,
      cut,
    },
  }).then(
    () => true,
    () => false,
  )
}

/** The transition a media frame enters with. Media always uses the global default. */
export function mediaTransition(
  globalDefault: TransitionSpec = useSettingsStore.getState().defaultTransition,
): TransitionSpec {
  return resolveTransition({ global: globalDefault })
}

/**
 * Work out the AnimatePresence frame keys (background plus optional
 * foreground) and the resolved transition for the current program. Keys come
 * from content identity, so re-pushing the same content (a live theme edit, a
 * media-settings patch) keeps the keys and does not animate. The background
 * key is the background's identity, so it stays put when only the verse or
 * elements change and nothing flashes. The foreground key is the content's
 * identity, so text and elements animate.
 *
 * Presentation slides take their transition from the slide or its master,
 * verses and songs from the broadcast theme, and everything else from the
 * global default. Media always uses the global default. Black and countdown fade.
 */
function deriveProgramFrame(
  s: BroadcastState,
  theme: BroadcastTheme,
  globalDefault: TransitionSpec,
): { backgroundKey: string; foregroundKey: string | null; transition: TransitionSpec } {
  if (s.programCountdown) {
    return { backgroundKey: "__countdown__", foregroundKey: null, transition: BLACK_TRANSITION }
  }
  if (s.programSlide) {
    return {
      ...slideFrameKeys(s.programSlide),
      transition: resolveTransition({ slide: s.programSlide.transition, global: globalDefault }),
    }
  }
  // A hymn's title slide has no lyric lines, but its number and title are words on the slide.
  const hasVerseText =
    !!s.program && (s.program.segments.length > 0 || s.program.song?.kind === "title")
  if (s.programMedia && !hasVerseText) {
    return {
      backgroundKey: `media:${s.programMedia.id}`,
      foregroundKey: null,
      transition: mediaTransition(globalDefault),
    }
  }
  if (hasVerseText && s.program) {
    const sig = `${s.program.reference}|${s.program.segments.map((seg) => seg.text).join("¶")}`
    return {
      backgroundKey: `versebg:${theme.id}:${theme.background.type}`,
      foregroundKey: `verse:${sig}`,
      transition: resolveTransition({ theme: theme.transition, global: globalDefault }),
    }
  }
  return { backgroundKey: "__black__", foregroundKey: null, transition: BLACK_TRANSITION }
}

/** The theme the current program kind shows is the one being edited, so edits reach the room. */
function editsGoLive(
  state: Pick<
    BroadcastState,
    "draftTheme" | "editingThemeId" | "programKind" | "songThemeId" | "scriptureThemeId"
  >,
): boolean {
  if (!state.draftTheme) return false
  const liveThemeId = state.programKind === "song" ? state.songThemeId : state.scriptureThemeId
  return state.editingThemeId === liveThemeId
}

/** True while unsaved edits to a theme show on the room screen as they are made. */
export function isEditingOnScreen(s: BroadcastState): boolean {
  return editsGoLive(s) && isOnAir(s)
}

function emitDraftToBroadcast(state: BroadcastState): void {
  if (!state.draftTheme) return
  // When editing the theme the current program kind uses, push the draft so
  // edits show live on the output window. The content and so the frame key are
  // unchanged, so the look updates without re-animating. A new transition takes
  // effect on the next content change.
  if (editsGoLive(state)) {
    const globalDefault = useSettingsStore.getState().defaultTransition
    const { backgroundKey, foregroundKey, transition } = deriveProgramFrame(
      state,
      state.draftTheme,
      globalDefault,
    )
    void pushToOutput(
      state.draftTheme,
      state.program,
      state.programMedia,
      state.programSlide,
      state.programCountdown,
      backgroundKey,
      foregroundKey,
      transition,
      state.programBuildStep,
      undefined,
    )
  }
}

/** Blank can hold a frame, automatic showing, or both. */
export function isHeld(
  s: Pick<
    BroadcastState,
    "holdAutomatic" | "preBlackProgram" | "preBlackMedia" | "preBlackSlide" | "preBlackCountdown"
  >,
): boolean {
  return (
    s.holdAutomatic ||
    s.preBlackProgram !== null ||
    s.preBlackMedia !== null ||
    s.preBlackSlide !== null ||
    s.preBlackCountdown !== null
  )
}

/** A go-black countdown past its deadline. */
function countdownEnded(c: CountdownState | null): boolean {
  return c !== null && c.onZero === "black" && c.endsAtEpochMs <= Date.now()
}

/** True while anything is on the output: a verse, media, a slide or a countdown. */
export function isOnAir(
  s: Pick<BroadcastState, "program" | "programMedia" | "programSlide" | "programCountdown">,
): boolean {
  return (
    s.program !== null ||
    s.programMedia !== null ||
    s.programSlide !== null ||
    s.programCountdown !== null
  )
}

/** Whether the audience NDI feed shows what is taken. It draws verses and song words only. */
export function feedCarries(
  s: Pick<BroadcastState, "program" | "programMedia" | "programSlide" | "programCountdown">,
): boolean {
  return (
    s.program !== null &&
    s.programMedia === null &&
    s.programSlide === null &&
    s.programCountdown === null
  )
}

/**
 * Reads the Preview counter. Work that cues after a wait, like a chapter
 * load, reads it first and cues only if it has not moved, so a late reply
 * never replaces what the operator cued meanwhile.
 */
export const currentPreviewRevision = (): number => useBroadcastStore.getState().previewRev
export const currentProgramRevision = (): number => useBroadcastStore.getState().programRev

let screenAsks = 0

/**
 * A ticket for a screen command that waits on a lookup, taken when the
 * operator asks. It holds while nothing newer was asked for and nothing
 * changed the screen meanwhile, so the last thing asked for wins, not the
 * first lookup to come back.
 */
export function screenTicket(): () => boolean {
  const mine = ++screenAsks
  const rev = currentProgramRevision()
  return () => screenAsks === mine && currentProgramRevision() === rev
}

/**
 * Nothing held behind Blank screen. New content on Program replaces what Black
 * was holding, so a later `B` can't bring back an item the operator moved past.
 */
export const NO_BLACK_SNAPSHOT = {
  holdAutomatic: false,
  preBlackProgram: null,
  preBlackMedia: null,
  preBlackSlide: null,
  preBlackCountdown: null,
  preBlackKind: null,
  preBlackSource: null,
  preBlackBuildStep: 0,
} satisfies Partial<BroadcastState>
const NOTHING_HELD = NO_BLACK_SNAPSHOT

export const useBroadcastStore = create<BroadcastState>((set, get) => ({
  themes: [...BUILTIN_THEMES],
  scriptureThemeId: BUILTIN_THEMES[0].id,
  songThemeId: BUILTIN_THEMES[0].id,
  designerTab: "scripture",
  preview: null,
  previewMedia: null,
  previewSlide: null,
  program: null,
  programMedia: null,
  programSlide: null,
  programCountdown: null,
  holdAutomatic: false,
  preBlackProgram: null,
  preBlackMedia: null,
  preBlackSlide: null,
  preBlackCountdown: null,
  previewKind: null,
  previewRev: 0,
  programRev: 0,
  programKind: null,
  preBlackKind: null,
  programSource: null,
  preBlackSource: null,
  programBackgroundKey: "__black__",
  programForegroundKey: null,
  programTransition: DEFAULT_TRANSITION,
  programBuildStep: 0,
  preBlackBuildStep: 0,
  isDesignerOpen: false,
  editingThemeId: null,
  draftTheme: null,

  saveTheme: (theme) =>
    set((s) => ({
      themes: s.themes.some((t) => t.id === theme.id)
        ? s.themes.map((t) => (t.id === theme.id ? theme : t))
        : [...s.themes, theme],
    })),
  deleteTheme: (id) => {
    const s = get()
    if (!s.themes.some((t) => t.id === id && !t.builtin)) return
    // A default that goes with the theme falls back to the first built-in.
    const fallback = BUILTIN_THEMES[0].id
    set({
      themes: s.themes.filter((t) => t.id !== id),
      ...(s.scriptureThemeId === id && { scriptureThemeId: fallback }),
      ...(s.songThemeId === id && { songThemeId: fallback }),
    })
    get().syncProgramToOutput()
  },
  setDefaultTheme: (kind, id) => {
    set(kind === "song" ? { songThemeId: id } : { scriptureThemeId: id })
    // The default changed, so re-render whatever is live with the new look.
    get().syncProgramToOutput()
  },
  setDesignerTab: (designerTab) => set({ designerTab }),

  setPreview: (preview, media = null, slide = null, kind = null) =>
    set((s) => ({
      preview,
      previewMedia: media,
      previewSlide: slide,
      previewKind: kind,
      previewRev: s.previewRev + 1,
    })),
  take: () => {
    set((s) => ({
      program: s.preview,
      programMedia: s.previewMedia,
      programSlide: s.previewSlide,
      programKind: s.previewKind,
      programSource: null,
      programCountdown: null,
      programBuildStep: 0,
      programRev: s.programRev + 1,
      ...(s.preview || s.previewMedia || s.previewSlide ? NOTHING_HELD : {}),
    }))
    get().syncProgramToOutput()
  },
  setProgram: (program, media = null, slide = null, kind = null, source = null) => {
    set({
      program,
      programMedia: media,
      programSlide: slide,
      programKind: kind,
      programSource: source,
      programCountdown: null,
      programBuildStep: 0,
      programRev: get().programRev + 1,
      ...(program || media || slide ? NOTHING_HELD : {}),
    })
    get().syncProgramToOutput()
  },
  setProgramMedia: (patch) => {
    const current = get().programMedia
    if (!current) return
    const next = { ...current, ...patch }
    if (patch.seekToken !== undefined) next.seekToken = ++playbackToken
    if (patch.restartToken !== undefined) next.restartToken = ++playbackToken
    set({ programMedia: next })
    get().syncProgramToOutput()
  },
  setPreviewMedia: (patch) => {
    const current = get().previewMedia
    if (!current) return
    set({ previewMedia: { ...current, ...patch } })
  },
  clearProgram: () => {
    set({
      program: null,
      programMedia: null,
      programSlide: null,
      programKind: null,
      programSource: null,
      programCountdown: null,
      programBuildStep: 0,
      programRev: get().programRev + 1,
      ...NOTHING_HELD,
    })
    get().syncProgramToOutput()
  },
  startCountdown: (countdown) => {
    set({
      program: null,
      programMedia: null,
      programSlide: null,
      programKind: null,
      programSource: null,
      programCountdown: countdown,
      programBuildStep: 0,
      programRev: get().programRev + 1,
      ...NOTHING_HELD,
    })
    get().syncProgramToOutput()
  },
  // Stops a held countdown too. The screens stay blank.
  stopCountdown: () => {
    set((s) => ({ programCountdown: null, preBlackCountdown: null, programRev: s.programRev + 1 }))
    get().syncProgramToOutput()
  },
  toggleBlack: () => {
    const s = get()
    const holdAutomatic = useSettingsStore.getState().autoTake
    if (
      s.program !== null ||
      s.programMedia !== null ||
      s.programSlide !== null ||
      s.programCountdown !== null
    ) {
      set({
        holdAutomatic,
        preBlackProgram: s.program,
        preBlackMedia: s.programMedia,
        preBlackSlide: s.programSlide,
        preBlackCountdown: s.programCountdown,
        preBlackKind: s.programKind,
        preBlackSource: s.programSource,
        preBlackBuildStep: s.programBuildStep,
        program: null,
        programMedia: null,
        programSlide: null,
        programKind: null,
        programSource: null,
        programCountdown: null,
        programBuildStep: 0,
        programRev: s.programRev + 1,
      })
    } else if (isHeld(s)) {
      set({
        program: s.preBlackProgram,
        programMedia: s.preBlackMedia,
        programSlide: s.preBlackSlide,
        // A go-black countdown that ran out while blank has nothing left to show.
        programCountdown: countdownEnded(s.preBlackCountdown) ? null : s.preBlackCountdown,
        programKind: s.preBlackKind,
        programSource: s.preBlackSource,
        programBuildStep: s.preBlackBuildStep,
        programRev: s.programRev + 1,
        ...NO_BLACK_SNAPSHOT,
      })
    } else {
      // Nothing to hide, but the operator still asked for a dark screen.
      set({ holdAutomatic, programRev: s.programRev + 1 })
    }
    get().syncProgramToOutput()
  },
  syncProgramToOutput: (cut) => {
    const s = get()
    const theme = pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, s.programKind)
    if (!theme) return Promise.resolve(false)
    const globalDefault = useSettingsStore.getState().defaultTransition
    const { backgroundKey, foregroundKey, transition } = deriveProgramFrame(s, theme, globalDefault)
    set({
      programBackgroundKey: backgroundKey,
      programForegroundKey: foregroundKey,
      programTransition: transition,
    })
    return pushToOutput(
      theme,
      s.program,
      s.programMedia,
      s.programSlide,
      s.programCountdown,
      backgroundKey,
      foregroundKey,
      transition,
      s.programBuildStep,
      cut,
    )
  },
  stepProgramBuild: (delta) => {
    const s = get()
    if (!s.programSlide) return false
    const next = nextBuildStep(s.programSlide, s.programBuildStep, delta)
    if (next === null) return false
    set({ programBuildStep: next, programRev: s.programRev + 1 })
    get().syncProgramToOutput()
    return true
  },

  // Designer
  setDesignerOpen: (isDesignerOpen) => {
    if (!isDesignerOpen) {
      const wasLive = !!get().draftTheme
      set({ isDesignerOpen, editingThemeId: null, draftTheme: null })
      // An unsaved draft may have been on the output. Put the saved theme back.
      if (wasLive) get().syncProgramToOutput()
      return
    }
    set({ isDesignerOpen })
    // Open on the default theme for the tab, unless a theme is already being edited.
    const s = get()
    if (s.draftTheme) return
    const id = s.designerTab === "song" ? s.songThemeId : s.scriptureThemeId
    const theme = s.themes.find((t) => t.id === id) ?? s.themes[0]
    if (theme) get().startEditing(theme.id)
  },
  startEditing: (themeId) => {
    const theme = get().themes.find((t) => t.id === themeId)
    if (!theme) return
    set({
      editingThemeId: themeId,
      draftTheme: { ...theme, updatedAt: Date.now() },
    })
  },
  updateDraft: (updates) => {
    set((s) => ({
      draftTheme: s.draftTheme ? { ...s.draftTheme, ...updates, updatedAt: Date.now() } : null,
    }))
    emitDraftToBroadcast(get())
  },
  replaceDraft: (theme) => {
    if (!get().draftTheme) return
    set({ draftTheme: theme })
    emitDraftToBroadcast(get())
  },
  saveDraft: () => {
    const { draftTheme } = get()
    if (!draftTheme) return
    // If editing a builtin, save as a new custom theme. A name the operator
    // typed is kept. The builtin's own name gets "(Custom)" so the two differ.
    if (draftTheme.builtin) {
      const original = get().themes.find((t) => t.id === draftTheme.id)
      const renamed = !!original && original.name !== draftTheme.name
      const customTheme = {
        ...draftTheme,
        id: crypto.randomUUID(),
        name: renamed ? draftTheme.name : `${draftTheme.name} (Custom)`,
        builtin: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const songTab = get().designerTab === "song"
      const builtinId = draftTheme.id
      set((s) => ({
        themes: [...s.themes, customTheme],
        // The copy takes over as the default for the tab being edited only when
        // the built-in it came from was that default. Otherwise the default and
        // the room stay as they were.
        ...(songTab
          ? s.songThemeId === builtinId && { songThemeId: customTheme.id }
          : s.scriptureThemeId === builtinId && { scriptureThemeId: customTheme.id }),
        editingThemeId: customTheme.id,
        draftTheme: customTheme,
      }))
    } else {
      get().saveTheme(draftTheme)
    }
  },
  discardDraft: () => {
    const { editingThemeId } = get()
    if (editingThemeId) {
      get().startEditing(editingThemeId)
    }
  },
}))

// Themes persist through tauri-plugin-store.

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null

async function getThemeStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await openStore("broadcast-themes.json")
  }
  return tauriStore
}

export function hydrateBroadcastThemes(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    const store = await getThemeStore()
    const rawThemes = await store.get("customThemes")
    if (rawThemes !== undefined && rawThemes !== null) {
      // A bad theme rejects before anything is published or saved, so startup
      // reports the themes and their file stays as it was.
      const bad = firstBad(rawThemes, "themes", isBroadcastTheme)
      if (bad !== -1) throw new Error(`Theme ${bad + 1} is not a valid theme`)
    }
    const customThemes = rawThemes as BroadcastTheme[] | undefined
    const scriptureId = (await store.get("scriptureThemeId")) as string | undefined
    const songId = (await store.get("songThemeId")) as string | undefined
    // Older saves had one active theme. It seeds both per-type defaults.
    const legacyId = (await store.get("activeThemeId")) as string | undefined
    // Saves from before the Song designer have no format. Their hymns keep
    // the text area they were made with.
    const format = (await store.get("themeFormat")) as number | undefined

    const patch: Partial<BroadcastState> = {}
    if (customThemes && Array.isArray(customThemes) && customThemes.length > 0) {
      // Older saves stored the transition as `{type:"scale", duration}`.
      // Coerce it into the current TransitionSpec shape.
      const migrated = customThemes.map((t) => {
        const theme = normalizeTheme({
          ...t,
          transition: normalizeLegacyTransition(t.transition),
        })
        return (format ?? 1) < THEME_FORMAT ? keepOwnArea(theme) : theme
      })
      patch.themes = [...BUILTIN_THEMES, ...migrated]
    }
    if (scriptureId ?? legacyId) patch.scriptureThemeId = (scriptureId ?? legacyId)!
    if (songId ?? legacyId) patch.songThemeId = (songId ?? legacyId)!

    if (Object.keys(patch).length > 0) {
      useBroadcastStore.setState(patch)
    }

    // Save on change, debounced.
    useBroadcastStore.subscribe((state, prevState) => {
      const changed =
        state.themes !== prevState.themes ||
        state.scriptureThemeId !== prevState.scriptureThemeId ||
        state.songThemeId !== prevState.songThemeId
      if (!changed) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(() => persistBroadcastThemes(useBroadcastStore.getState()))
      }, SAVE_DEBOUNCE_MS)
    })
  })()
  return hydrationPromise
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 500
/** 2: themes saved with the Song designer. */
const THEME_FORMAT = 2

async function writeBroadcastThemes(state: BroadcastState): Promise<void> {
  const store = await getThemeStore()
  const customThemes = state.themes.filter((t) => !t.builtin)
  await store.set("customThemes", customThemes)
  await store.set("scriptureThemeId", state.scriptureThemeId)
  await store.set("songThemeId", state.songThemeId)
  await store.set("themeFormat", THEME_FORMAT)
  await store.save()
}

function persistBroadcastThemes(state: BroadcastState): Promise<void> {
  return saveOrReport("broadcast-themes.json", "scripture and song themes", () =>
    writeBroadcastThemes(state),
  )
}

/**
 * Write the themes to disk now, after any write already under way. Rejects
 * when the write fails, so the Studio can say so.
 */
export function saveBroadcastThemes(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  const write = pendingSave.then(() => writeBroadcastThemes(useBroadcastStore.getState()))
  pendingSave = write.catch(() => undefined)
  return write
}
