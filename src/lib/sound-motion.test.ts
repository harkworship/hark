import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SoundDrawer, SoundMoment } from "@/lib/sound-drawer"
import type { SoundLight } from "@/types/sound-background"
import { soundMotion } from "./sound-motion"

const LIGHT: SoundLight = {
  look: "glow",
  colours: ["#ff0000", "#00ff00", "#0000ff", "#ffffff"],
  strength: 0.5,
  light: false,
}
const LOUD = { low: 1, mid: 1, high: 1 }

const drawn: SoundMoment[] = []
const drawer: SoundDrawer = {
  fit: () => {},
  draw: (m) => drawn.push({ ...m, level: { ...m.level }, colours: m.colours.slice() }),
}
const onBehind = vi.fn()
const start = (still = false) => soundMotion(drawer, LIGHT, { still, onBehind })
const last = () => drawn.at(-1)!

/** Play music for `ms`, a level every 40 ms as the backend sends them. */
async function play(motion: ReturnType<typeof start>, ms: number) {
  for (let t = 0; t < ms; t += 40) {
    motion.hear(LOUD)
    await vi.advanceTimersByTimeAsync(40)
  }
}

describe("sound motion", () => {
  /** How long the browser takes to give a frame. */
  let frameMs = 16
  beforeEach(() => {
    vi.useFakeTimers()
    frameMs = 16
    vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) =>
      setTimeout(() => f(performance.now()), frameMs),
    )
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id))
    drawn.length = 0
    onBehind.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("draws once and then costs nothing in a quiet hall", async () => {
    start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(drawn).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("rises with the music without a jump, at 30 frames a second at most", async () => {
    const motion = start()
    await play(motion, 1000)
    expect(drawn.length).toBeLessThanOrEqual(32)
    expect(last().level.low).toBeGreaterThan(0.7)
    const steps = drawn.slice(1).map((m, i) => m.level.low - drawn[i]!.level.low)
    expect(Math.max(...steps)).toBeLessThan(0.15)
    motion.stop()
  })

  it("draws at even gaps", async () => {
    frameMs = 1000 / 60
    const motion = start()
    const times: number[] = []
    const draw = drawer.draw
    drawer.draw = (m) => {
      times.push(performance.now())
      draw(m)
    }
    await play(motion, 2000)
    drawer.draw = draw
    motion.stop()
    const gaps = times.slice(2).map((t, i) => t - times[i + 1]!)
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(3)
  })

  it("swells with a beat instead of flickering", async () => {
    const motion = start()
    for (let beat = 0; beat < 8; beat++) {
      for (let i = 0; i < 12; i++) {
        motion.hear(i < 3 ? LOUD : { low: 0.3, mid: 0.3, high: 0.3 })
        await vi.advanceTimersByTimeAsync(40)
      }
    }
    const speeds = drawn.slice(1).map((m, i) => m.level.low - drawn[i]!.level.low)
    const kicks = speeds.slice(1).map((v, i) => Math.abs(v - speeds[i]!))
    expect(Math.max(...kicks)).toBeLessThan(0.05)
    motion.stop()
  })

  it("falls slowly when the music stops, then rests", async () => {
    const motion = start()
    await play(motion, 1000)
    const loud = last().level.low
    motion.hear({ low: 0, mid: 0, high: 0 })
    await vi.advanceTimersByTimeAsync(200)
    expect(last().level.low).toBeGreaterThan(loud * 0.6)
    await vi.advanceTimersByTimeAsync(6000)
    expect(last().level.low).toBeLessThan(0.01)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("settles by itself when the levels stop coming", async () => {
    const motion = start()
    await play(motion, 1000)
    await vi.advanceTimersByTimeAsync(7000)
    expect(last().level.low).toBeLessThan(0.01)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("never moves when asked for less movement", async () => {
    const motion = start(true)
    await play(motion, 1000)
    expect(drawn).toHaveLength(1)
    expect(last().level.low).toBeGreaterThan(0)
  })

  it("changes colour gradually while it moves, and at once at rest", async () => {
    const motion = start()
    const blue = { ...LIGHT, colours: Array<string>(4).fill("#0000ff") }
    motion.show(blue)
    expect(last().colours[0]).toBe(0)
    motion.show(LIGHT)
    await play(motion, 400)
    motion.show(blue)
    await vi.advanceTimersByTimeAsync(80)
    expect(last().colours[0]).toBeGreaterThan(0.3)
    expect(last().colours[0]).toBeLessThan(1)
    motion.stop()
  })

  it("says so when the computer can't keep up, but not when the window is hidden", async () => {
    frameMs = 1000
    const hidden = start()
    await play(hidden, 16_000)
    expect(onBehind).not.toHaveBeenCalled()
    hidden.stop()

    frameMs = 100
    const slow = start()
    await play(slow, 12_000)
    expect(onBehind).toHaveBeenCalledOnce()
    slow.stop()
  })
})
