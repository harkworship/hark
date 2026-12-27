/** Questions about what is on air, and what Blank, Clear and Logo do to it. */
import { hasWordsOver } from "@/lib/slide-frame"
import type { CountdownState, VerseRenderData } from "@/types"
import type { BroadcastState } from "./state"

/** Blank or Logo is on. It holds the item, automatic showing, or both. */
export function isHeld(s: Pick<BroadcastState, "cover">): boolean {
  return s.cover === "black" || isLogoUp(s)
}

/** The room sees the logo, and none of what is held. */
export function isLogoUp(s: Pick<BroadcastState, "cover">): boolean {
  return s.cover === "logo"
}

/** Clear is on: the room sees the item's background and nothing else. */
export function isCleared(s: Pick<BroadcastState, "cover">): boolean {
  return s.cover === "clear"
}

type Shown = Pick<BroadcastState, "program" | "programMedia" | "programSlide" | "programCountdown">

/** Whether a verse has words to draw. A hymn's title slide has no lines, but its title counts. */
export function hasVerseText(verse: VerseRenderData | null): verse is VerseRenderData {
  return verse !== null && (verse.segments.length > 0 || verse.song?.kind === "title")
}

/**
 * Whether Clear would leave a background behind. A picture or video shown by
 * itself, and a slide that is one whole picture, have nothing over theirs.
 */
export function clears(s: Shown): boolean {
  if (s.programCountdown) return true
  if (s.programSlide) return hasWordsOver(s.programSlide)
  return hasVerseText(s.program)
}

/** A go-black countdown past its deadline. */
export function countdownEnded(c: CountdownState | null): boolean {
  return c !== null && c.onZero === "black" && c.endsAtEpochMs <= Date.now()
}

/** True while anything is on the output: a verse, media, a slide or a countdown. */
export function isOnAir(s: Shown): boolean {
  return (
    s.program !== null ||
    s.programMedia !== null ||
    s.programSlide !== null ||
    s.programCountdown !== null
  )
}

/** Whether the room sees anything Hark put there: an item, its background, or the logo. */
export function roomSees(s: Shown & Pick<BroadcastState, "cover">): boolean {
  return isOnAir(s) || isLogoUp(s)
}

/** Whether the audience NDI feed shows what is taken. It draws verses and song words only. */
export function feedCarries(s: Shown): boolean {
  return (
    s.program !== null &&
    s.programMedia === null &&
    s.programSlide === null &&
    s.programCountdown === null
  )
}

/**
 * Nothing over the screen and nothing held. New content on Program replaces
 * what Blank or Logo was holding, so a later press can't bring back an item the
 * operator moved past, and it takes any cover off, so the room sees what was
 * just shown.
 */
export const UNCOVERED = {
  cover: "none",
  logoUp: null,
  preBlackProgram: null,
  preBlackMedia: null,
  preBlackAt: null,
  preBlackEnded: false,
  preBlackSlide: null,
  preBlackCountdown: null,
  preBlackKind: null,
  preBlackSource: null,
  preBlackBuildStep: 0,
  preBlackCleared: false,
} satisfies Partial<BroadcastState>
