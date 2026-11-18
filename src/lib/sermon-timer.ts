import { elapsed as clockText } from "@/engine/island"

/**
 * The sermon timer's math. A count-up clock that can pause, kept as plain
 * data so the engine, the piece and the tests share one set of rules.
 */

export interface SermonClock {
  /** When the clock last started running, in ms since the epoch. Null while stopped. */
  startedAt: number | null
  /** Time counted before the last pause. */
  banked: number
}

export const STOPPED: SermonClock = { startedAt: null, banked: 0 }

/** Where the sermon stands against its target. */
export type Phase = "under" | "near" | "over"

/** The warning starts this long before the target, or sooner for a short sermon. */
export const NEAR_MS = 5 * 60_000

export function isRunning(c: SermonClock): boolean {
  return c.startedAt !== null
}

/** True before the first start and after a reset. */
export function isFresh(c: SermonClock): boolean {
  return c.startedAt === null && c.banked === 0
}

export function elapsedMs(c: SermonClock, now: number): number {
  return c.banked + (c.startedAt === null ? 0 : Math.max(0, now - c.startedAt))
}

export function start(c: SermonClock, now: number): SermonClock {
  return c.startedAt === null ? { startedAt: now, banked: c.banked } : c
}

export function pause(c: SermonClock, now: number): SermonClock {
  return c.startedAt === null ? c : { startedAt: null, banked: elapsedMs(c, now) }
}

/**
 * How long before the target the warning starts: five minutes, or the last
 * fifth of a sermon shorter than 25 minutes, so a 10 minute talk is not amber
 * for half its length.
 */
export function nearWindow(targetMs: number): number {
  return Math.min(NEAR_MS, Math.round(targetMs / 5))
}

export function phaseAt(elapsed: number, targetMs: number): Phase {
  if (elapsed >= targetMs) return "over"
  if (elapsed >= targetMs - nearWindow(targetMs)) return "near"
  return "under"
}

/**
 * How long until the readout next changes. It shows whole seconds, so that is
 * the next second boundary. Phase changes fall on whole seconds too, since
 * targets are whole minutes.
 */
export function msToNextChange(elapsed: number): number {
  return 1000 - (elapsed % 1000)
}

/** How far through the target, 0 to 1. */
export function progress(elapsed: number, targetMs: number): number {
  if (targetMs <= 0) return 1
  return Math.min(1, Math.max(0, elapsed / targetMs))
}

/**
 * The line under the bar: time left, or time over once the target passes.
 * Time left rounds up while the readout rounds down, so the two always add
 * up to the target.
 */
export function standingText(elapsed: number, targetMs: number): string {
  if (elapsed >= targetMs) return `${clockText(elapsed - targetMs)} over`
  return `${clockText(Math.ceil((targetMs - elapsed) / 1000) * 1000)} left`
}

/** What a screen reader hears when the phase changes. Silent while under. */
export function phaseAnnouncement(phase: Phase, targetMs: number): string {
  if (phase === "near") {
    const minutes = Math.round(nearWindow(targetMs) / 60_000)
    return minutes >= 1
      ? `Sermon timer: ${minutes} ${minutes === 1 ? "minute" : "minutes"} left`
      : "Sermon timer: under a minute left"
  }
  if (phase === "over") return "Sermon timer: past the target"
  return ""
}
