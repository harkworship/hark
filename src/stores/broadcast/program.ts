/** What is on the live output window, and the actions that change it. */
import { nextBuildStep } from "@/lib/element-builds"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { programFrame, programTheme, pushToOutput } from "./output"
import { NO_BLACK_SNAPSHOT } from "./on-air"
import type { Part, ProgramState } from "./state"

/**
 * Numbers every seek and restart of the live clip. It never goes back down,
 * so a fresh copy of a clip never reuses a token the output has applied: the
 * output would take the new seek for one it already made and skip it.
 */
let playbackToken = 0
export const nextPlaybackToken = () => ++playbackToken

export const program: Part<ProgramState> = (set, get) => ({
  program: null,
  programMedia: null,
  programSlide: null,
  programCountdown: null,
  programKind: null,
  programRev: 0,
  programSource: null,
  programBackgroundKey: "__black__",
  programForegroundKey: null,
  programTransition: DEFAULT_TRANSITION,
  programSound: null,
  programBuildStep: 0,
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
      ...(s.preview || s.previewMedia || s.previewSlide ? NO_BLACK_SNAPSHOT : {}),
    }))
    void get().syncProgramToOutput()
  },
  setProgram: (program, media = null, slide = null, kind = null, source = null, builds = 0) => {
    set({
      program,
      programMedia: media,
      programSlide: slide,
      programKind: kind,
      programSource: source,
      programCountdown: null,
      programBuildStep: builds,
      programRev: get().programRev + 1,
      ...(program || media || slide ? NO_BLACK_SNAPSHOT : {}),
    })
    void get().syncProgramToOutput()
  },
  setProgramMedia: (patch) => {
    const current = get().programMedia
    if (!current) return
    const next = { ...current, ...patch }
    if (patch.seekToken !== undefined) next.seekToken = nextPlaybackToken()
    if (patch.restartToken !== undefined) next.restartToken = nextPlaybackToken()
    const moves = patch.seekToken !== undefined || patch.restartToken !== undefined
    // Blank paused it on its last frame. These set it going again.
    if (current.ended && (moves || patch.loop)) {
      next.ended = undefined
      next.paused = patch.paused
    }
    set({ programMedia: next })
    void get().syncProgramToOutput()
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
      ...NO_BLACK_SNAPSHOT,
    })
    void get().syncProgramToOutput()
  },
  startCountdown: (countdown) => {
    // One that is already over would only take down what the room sees.
    if (countdown.endsAtEpochMs <= Date.now()) return
    set({
      program: null,
      programMedia: null,
      programSlide: null,
      programKind: null,
      programSource: null,
      programCountdown: countdown,
      programBuildStep: 0,
      programRev: get().programRev + 1,
      ...NO_BLACK_SNAPSHOT,
    })
    void get().syncProgramToOutput()
  },
  // Stops a held countdown too. The screens stay blank.
  stopCountdown: () => {
    set((s) => ({ programCountdown: null, preBlackCountdown: null, programRev: s.programRev + 1 }))
    void get().syncProgramToOutput()
  },
  syncProgramToOutput: (cut) => {
    const s = get()
    const theme = programTheme(s)
    if (!theme) return Promise.resolve(false)
    const frame = programFrame(s, theme)
    set({
      programBackgroundKey: frame.backgroundKey,
      programForegroundKey: frame.foregroundKey,
      programTransition: frame.transition,
      programSound: frame.sound,
    })
    return pushToOutput(frame, cut)
  },
  stepProgramBuild: (delta) => {
    const s = get()
    if (!s.programSlide) return false
    const next = nextBuildStep(s.programSlide, s.programBuildStep, delta)
    if (next === null) return false
    set({ programBuildStep: next, programRev: s.programRev + 1 })
    void get().syncProgramToOutput()
    return true
  },
})
