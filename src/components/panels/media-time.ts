import type { KeyboardEvent } from "react"

export const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

export function fmtTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, "0")}`
}

/** How far one press of an arrow moves the live video or a trim handle, in seconds. */
const SEEK_STEP = 5

/** The time a slider's key asks for, before any limits. Undefined for keys a slider doesn't use. */
export function timeForKey(e: KeyboardEvent, from: number, duration: number): number | undefined {
  if (e.altKey || e.ctrlKey || e.metaKey) return undefined
  return {
    ArrowLeft: from - SEEK_STEP,
    ArrowDown: from - SEEK_STEP,
    ArrowRight: from + SEEK_STEP,
    ArrowUp: from + SEEK_STEP,
    Home: 0,
    End: duration,
  }[e.key]
}
