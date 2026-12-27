/** Moves the light with the music: how it rises, settles, rests and gives up. */
import { colourParts, frozen, withStrength, type SoundDrawer } from "@/lib/sound-drawer"
import type { SoundLevel, SoundLight } from "@/types/sound-background"

/** Seconds the light takes to follow a rise, a fall and a change of colour. */
const RISE = 0.18
const FALL = 0.8
const RECOLOUR = 0.3
/** Seconds it takes to pick up speed, so a drum beat swells instead of flickering. */
const EASE = 0.12

const FRAME_MS = 1000 / 30
/** A refresh this close to its time counts, or a hair's difference would skip one. */
const EARLY_MS = 4
/** With no level for this long the input has gone, and the light settles. */
const STALE_MS = 500
/** Below this the light can't be seen to move. */
const STILL = 0.004

/**
 * Two of these in a row with too few frames, and the computer can't keep up.
 * A window that is hidden gets a frame or two a second and isn't behind.
 */
const CHECK_MS = 5000
const TOO_FEW = 18
const HIDDEN = 3

export interface SoundMotion {
  show: (light: SoundLight) => void
  hear: (level: SoundLevel) => void
  /** Draw what is there again, as after the canvas changes shape. */
  redraw: () => void
  stop: () => void
}

/**
 * Drives `drawer` while there is music, at 30 frames a second at most. In
 * silence it draws nothing, so a quiet hall costs nothing. `still` never moves.
 */
export function soundMotion(
  drawer: SoundDrawer,
  first: SoundLight,
  { still, onBehind }: { still: boolean; onBehind: () => void },
): SoundMotion {
  let light = first
  let aim = colourParts(first.colours)
  const colours = aim.slice()
  let target: SoundLevel = { low: 0, mid: 0, high: 0 }
  const followed: SoundLevel = { low: 0, mid: 0, high: 0 }
  const level: SoundLevel = { low: 0, mid: 0, high: 0 }
  let heardAt = 0
  let time = 0

  let frame: number | undefined
  let running = false
  let last = 0
  let due = 0
  let checkFrom = 0
  let frames = 0
  let slow = 0

  const loudest = (l: SoundLevel) => Math.max(l.low, l.mid, l.high)

  const redraw = () => {
    if (still) drawer.draw(frozen(light))
    else drawer.draw({ look: light.look, light: light.light, colours, level, time })
  }

  const check = (now: number) => {
    frames++
    const ms = now - checkFrom
    if (ms < CHECK_MS) return
    const rate = (frames * 1000) / ms
    slow = rate < TOO_FEW && rate > HIDDEN ? slow + 1 : 0
    checkFrom = now
    frames = 0
    if (slow >= 2) {
      slow = 0
      onBehind()
    }
  }

  const tick = (now: number) => {
    next()
    // Counted in screen refreshes, since a timer lands unevenly and the light would stutter.
    if (now < due - EARLY_MS) return
    due = now + FRAME_MS
    const dt = Math.min(0.1, Math.max(0, now - last) / 1000)
    last = now
    if (now - heardAt > STALE_MS) target = { low: 0, mid: 0, high: 0 }
    const want = withStrength(target, light.strength)
    for (const part of ["low", "mid", "high"] as const) {
      const by = want[part] > followed[part] ? RISE : FALL
      followed[part] += (want[part] - followed[part]) * (1 - Math.exp(-dt / by))
      level[part] += (followed[part] - level[part]) * (1 - Math.exp(-dt / EASE))
    }
    for (let i = 0; i < colours.length; i++) {
      colours[i]! += (aim[i]! - colours[i]!) * (1 - Math.exp(-dt / RECOLOUR))
    }
    time += dt * (0.6 + 0.8 * light.strength) * Math.min(1, loudest(level) * 3)
    redraw()
    if (loudest(level) < STILL && loudest(target) === 0) {
      running = false
      rest()
      return
    }
    check(now)
  }
  const next = () => {
    frame = requestAnimationFrame(tick)
  }
  const rest = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
  }

  redraw()
  return {
    show: (now) => {
      light = now
      aim = colourParts(now.colours)
      if (running) return
      colours.set(aim)
      redraw()
    },
    hear: (heard) => {
      if (still) return
      target = heard
      heardAt = performance.now()
      if (running || loudest(heard) === 0) return
      running = true
      last = due = checkFrom = heardAt
      frames = slow = 0
      next()
    },
    redraw,
    stop: rest,
  }
}
