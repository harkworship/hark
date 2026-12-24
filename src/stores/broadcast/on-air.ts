/** Questions about what is on air and what Blank is holding. */
import type { CountdownState } from "@/types"
import type { BroadcastState } from "./state"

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
export function countdownEnded(c: CountdownState | null): boolean {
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
 * Nothing held behind Blank screen. New content on Program replaces what Black
 * was holding, so a later `B` can't bring back an item the operator moved past.
 */
export const NO_BLACK_SNAPSHOT = {
  holdAutomatic: false,
  preBlackProgram: null,
  preBlackMedia: null,
  preBlackAt: null,
  preBlackEnded: false,
  preBlackSlide: null,
  preBlackCountdown: null,
  preBlackKind: null,
  preBlackSource: null,
  preBlackBuildStep: 0,
} satisfies Partial<BroadcastState>
