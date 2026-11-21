import { describe, expect, it } from "vitest"
import {
  elapsedMs,
  isFresh,
  isRunning,
  msToNextChange,
  nearWindow,
  pause,
  phaseAnnouncement,
  phaseAt,
  progress,
  standingText,
  start,
  STOPPED,
} from "./sermon-timer"

const MIN = 60_000

describe("sermon clock", () => {
  it("counts up from the start", () => {
    const c = start(STOPPED, 1_000)
    expect(isRunning(c)).toBe(true)
    expect(isFresh(c)).toBe(false)
    expect(elapsedMs(c, 1_000)).toBe(0)
    expect(elapsedMs(c, 61_000)).toBe(MIN)
  })

  it("holds still while paused and carries on from there", () => {
    const running = start(STOPPED, 0)
    const paused = pause(running, 10 * MIN)
    expect(isRunning(paused)).toBe(false)
    expect(elapsedMs(paused, 50 * MIN)).toBe(10 * MIN)

    const resumed = start(paused, 50 * MIN)
    expect(elapsedMs(resumed, 52 * MIN)).toBe(12 * MIN)
  })

  it("ignores a second start or pause", () => {
    const running = start(STOPPED, 0)
    expect(start(running, 5_000)).toBe(running)
    const paused = pause(running, 5_000)
    expect(pause(paused, 9_000)).toBe(paused)
  })

  it("is fresh again after a reset, but not while paused", () => {
    expect(isFresh(STOPPED)).toBe(true)
    expect(isFresh(pause(start(STOPPED, 0), 1_000))).toBe(false)
  })

  it("never counts backwards if the system clock steps back", () => {
    expect(elapsedMs(start(STOPPED, 10_000), 5_000)).toBe(0)
  })
})

describe("phase", () => {
  const target = 35 * MIN

  it("is under until five minutes before the target", () => {
    expect(phaseAt(0, target)).toBe("under")
    expect(phaseAt(30 * MIN - 1, target)).toBe("under")
  })

  it("is near for the last five minutes", () => {
    expect(phaseAt(30 * MIN, target)).toBe("near")
    expect(phaseAt(target - 1, target)).toBe("near")
  })

  it("is over from the target on", () => {
    expect(phaseAt(target, target)).toBe("over")
    expect(phaseAt(target + 20 * MIN, target)).toBe("over")
  })

  it("warns for the last fifth of a short sermon", () => {
    expect(nearWindow(10 * MIN)).toBe(2 * MIN)
    expect(nearWindow(60 * MIN)).toBe(5 * MIN)
    expect(phaseAt(7 * MIN, 10 * MIN)).toBe("under")
    expect(phaseAt(8 * MIN, 10 * MIN)).toBe("near")
  })
})

describe("readout", () => {
  it("wakes on the next whole second", () => {
    expect(msToNextChange(0)).toBe(1000)
    expect(msToNextChange(12_250)).toBe(750)
    expect(msToNextChange(12_999)).toBe(1)
  })

  it("fills the bar up to the target and stops there", () => {
    expect(progress(0, 10 * MIN)).toBe(0)
    expect(progress(5 * MIN, 10 * MIN)).toBe(0.5)
    expect(progress(15 * MIN, 10 * MIN)).toBe(1)
  })

  it("says the time left, rounded so it adds up with the clock", () => {
    // 24:16.4 shows on the clock, so 10:44 is left of 35:00.
    expect(standingText(24 * MIN + 16_400, 35 * MIN)).toBe("10:44 left")
    expect(standingText(0, 35 * MIN)).toBe("35:00 left")
  })

  it("says the time over once the target passes", () => {
    expect(standingText(35 * MIN, 35 * MIN)).toBe("0:00 over")
    expect(standingText(37 * MIN + 5_000, 35 * MIN)).toBe("2:05 over")
  })

  it("announces only the phase changes that matter", () => {
    expect(phaseAnnouncement("under", 35 * MIN, 10 * MIN)).toBe("")
    expect(phaseAnnouncement("near", 35 * MIN, 30 * MIN)).toBe("Sermon timer: 5 minutes left")
    expect(phaseAnnouncement("near", 5 * MIN, 4 * MIN)).toBe("Sermon timer: 1 minute left")
    expect(phaseAnnouncement("near", 2 * MIN, 2 * MIN - 24_000)).toBe(
      "Sermon timer: 24 seconds left",
    )
    // The target moved from 45 to 35 at 33:10: say what the screen says.
    expect(phaseAnnouncement("near", 35 * MIN, 33 * MIN + 10_000)).toBe(
      "Sermon timer: 1 minute 50 seconds left",
    )
    expect(phaseAnnouncement("over", 35 * MIN, 36 * MIN)).toBe("Sermon timer: past the target")
  })
})
