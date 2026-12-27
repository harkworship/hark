/** What is on the live output window, and the actions that change it. */
import { nextBuildStep } from "@/lib/element-builds"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { countdownGone } from "./cover"
import { programFrame, programTheme, pushToOutput } from "./output"
import { isCleared, UNCOVERED } from "./on-air"
import { nextPlaybackToken } from "./playback"
import type { Part, ProgramState } from "./state"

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
      ...(s.preview || s.previewMedia || s.previewSlide || isCleared(s) ? UNCOVERED : {}),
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
      ...(program || media || slide || isCleared(get()) ? UNCOVERED : {}),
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
      ...UNCOVERED,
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
      ...UNCOVERED,
    })
    void get().syncProgramToOutput()
  },
  // Stops a held countdown too. The screens stay blank.
  stopCountdown: () => {
    set((s) => ({ ...countdownGone(s), programCountdown: null, programRev: s.programRev + 1 }))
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
    })
    return pushToOutput(frame, cut)
  },
  stepProgramBuild: (delta) => {
    const s = get()
    if (!s.programSlide || isCleared(s)) return false
    const next = nextBuildStep(s.programSlide, s.programBuildStep, delta)
    if (next === null) return false
    set({ programBuildStep: next, programRev: s.programRev + 1 })
    void get().syncProgramToOutput()
    return true
  },
})
