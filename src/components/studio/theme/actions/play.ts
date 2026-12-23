/** Playing how the words come on. */
import type { BroadcastTheme } from "@/types/broadcast"
import type { TransitionSpec } from "@/types/transition"
import {
  resolveTransition,
  reduceMotionSpec,
  transitionDurationSeconds,
  animatePresenceMode,
  FOREGROUND_DELAY_RATIO,
} from "@/lib/transition"
import { useSettingsStore } from "@/stores/settings-store"
import { sampleOf, themeUi } from "../studio-ui"
import { onStage } from "./edit"

// Play transition

/** Time after the transition before the stage goes back to the editor. */
const PLAY_HOLD_MS = 700

let playTimer: ReturnType<typeof setTimeout> | null = null
let playRuns = 0

function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
}

/** The transition this theme airs with, the same way the output resolves it. */
export function playSpec(t: BroadcastTheme): TransitionSpec {
  return resolveTransition({
    theme: t.transition,
    global: useSettingsStore.getState().defaultTransition,
  })
}

/**
 * How long a run lasts: the background, the words that start a little later,
 * any line by line reveal, then a short hold. A fade waits for black to leave
 * before the theme comes in, so it takes twice as long.
 */
export function playLength(t: BroadcastTheme, reduced = reducedMotion()): number {
  const spec = reduced ? reduceMotionSpec(playSpec(t)) : playSpec(t)
  const s = transitionDurationSeconds(spec)
  const legs = animatePresenceMode(spec) === "wait" ? 2 : 1
  const late = reduced ? 0 : s * FOREGROUND_DELAY_RATIO
  const reveal =
    !reduced && (t.textReveal?.unit ?? "none") !== "none" ? (t.textReveal?.durationMs ?? 0) : 0
  return Math.round((s * legs + late) * 1000 + reveal + PLAY_HOLD_MS)
}

/** Run the theme's transition on the stage, from black to the sample on show. */
export function playTransition(): void {
  const t = onStage()
  if (!t) return
  stopPlay()
  const verse = sampleOf(themeUi.get())
  if (!verse) return
  playRuns += 1
  themeUi.set({ play: { id: playRuns, theme: t, verse, on: false } })
}

/** The stage calls this once the black frame is on screen, so the change animates. */
export function startPlay(): void {
  const run = themeUi.get().play
  if (!run || run.on) return
  themeUi.set({ play: { ...run, on: true } })
  playTimer = setTimeout(stopPlay, playLength(run.theme))
}

export function stopPlay(): void {
  if (playTimer) clearTimeout(playTimer)
  playTimer = null
  if (themeUi.get().play) themeUi.set({ play: null })
}
