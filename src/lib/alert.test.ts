import { describe, expect, it } from "vitest"
import {
  acrossAt,
  blankIn,
  FIRST_WORDS,
  HARK_LOOK,
  MAX_SAVED_WORDS,
  MAX_WORDS,
  planAlert,
  readAlert,
  readLook,
  readWords,
  startAlert,
  tidyWords,
  timeLeft,
  wordsWithGaps,
  type AlertLook,
} from "./alert"
import { hardToRead } from "./alert-contrast"

const WIDE = 16 / 9
const SCREEN = 1920
/** Words this share of a 1920 wide screen at the look's own size, wider or narrower with the size. */
const wide = (share: number, look: AlertLook = HARK_LOOK) => {
  return (size: number) => (share * SCREEN * size) / look.size
}

describe("how an alert runs", () => {
  it("keeps words that fit still, and moves only the ones that don't", () => {
    expect(planAlert(HARK_LOOK, WIDE, wide(0.9))).toEqual({ size: 72, passMs: null })
    expect(planAlert(HARK_LOOK, WIDE, wide(1.2)).passMs).toBe(19_800)
  })

  it("counts the same words as too long on a squarer screen", () => {
    expect(planAlert(HARK_LOOK, 4 / 3, wide(0.9)).passMs).not.toBeNull()
  })

  it("moves short words only when the operator picked Always scroll", () => {
    const look: AlertLook = { ...HARK_LOOK, motion: "always" }
    expect(planAlert(look, WIDE, wide(0.5)).passMs).toBe(13_500)
  })

  it("never moves words when the computer asks for less motion", () => {
    const look: AlertLook = { ...HARK_LOOK, motion: "always" }
    expect(planAlert(look, WIDE, wide(3), true).passMs).toBeNull()
  })

  it("brings still words down until they fit two lines", () => {
    const look: AlertLook = { ...HARK_LOOK, motion: "still" }
    expect(planAlert(look, WIDE, wide(1.5)).size).toBe(72)
    const { size } = planAlert(look, WIDE, wide(3))
    expect(size).toBeLessThan(72)
    expect(wide(3)(size)).toBeLessThanOrEqual(2 * SCREEN * 0.92)
  })

  it("ends still words after their seconds, and moving words after their last trip", () => {
    const still = startAlert("a", "Hi", HARK_LOOK, { size: 72, passMs: null }, 1000)
    expect(still.end).toBe(31_000)
    const moving = startAlert("a", "Hi", HARK_LOOK, { size: 72, passMs: 20_000 }, 1000)
    expect(moving.end).toBe(61_000)
  })

  it("stays until it is removed when the operator picked that", () => {
    const look = { ...HARK_LOOK, leaves: 0, times: 0 }
    for (const passMs of [null, 20_000]) {
      expect(startAlert("a", "Hi", look, { size: 72, passMs }, 0).end).toBeNull()
    }
  })

  it("puts moving words where the clock says, so a window that opens late joins in step", () => {
    const alert = { passMs: 10_000, start: 5000 }
    expect(acrossAt(alert, 4000)).toBe(0)
    expect(acrossAt(alert, 7500)).toBe(0.25)
    expect(acrossAt(alert, 27_500)).toBe(0.25)
    expect(acrossAt({ passMs: null, start: 0 }, 99)).toBe(0)
  })

  it("says how long is left, or how long it has been up", () => {
    expect(timeLeft({ start: 0, end: 30_000 }, 6400)).toBe("24 s")
    expect(timeLeft({ start: 0, end: 125_000 }, 0)).toBe("2 min 5 s")
    expect(timeLeft({ start: 0, end: 10 }, 5000)).toBe("0 s")
    expect(timeLeft({ start: 0, end: null }, 59_000)).toBe("Up 59 s")
    expect(timeLeft({ start: 0, end: null }, 200_000)).toBe("Up 3 min")
  })
})

describe("the words", () => {
  it("puts them on one line and keeps them short enough to read", () => {
    expect(tidyWords("  Car 21 \n is   blocking\tthe gate ")).toBe("Car 21 is blocking the gate")
    expect(tidyWords("a".repeat(500))).toHaveLength(MAX_WORDS)
  })

  it("finds the blank to fill, and draws a line for it", () => {
    expect(blankIn("Parent of [number], please come")).toEqual({ name: "number", from: 10, to: 18 })
    expect(blankIn("Lunch is ready [] now")).toBeNull()
    expect(wordsWithGaps("Car [plate] by [gate]")).toBe("Car ____ by ____")
  })
})

describe("what was saved", () => {
  it("keeps every good value and puts the rest back to Hark's own", () => {
    const mine: AlertLook = { ...HARK_LOOK, size: 90, place: "bottom", times: 0, band: "#000000" }
    expect(readLook(JSON.parse(JSON.stringify(mine)))).toEqual(mine)
    const broken = { size: "90", place: "left", times: 400, band: "red", font: " ", enter: 7 }
    expect(readLook(broken)).toEqual(HARK_LOOK)
    for (const none of [null, undefined, 4, "x", []]) expect(readLook(none)).toEqual(HARK_LOOK)
  })

  it("holds sizes and speeds to what the sliders allow", () => {
    expect(readLook({ size: 9000, speed: 0.01, strength: -4 })).toMatchObject({
      size: 120,
      speed: 5,
      strength: 30,
    })
  })

  it("reads saved words once each, and an empty list stays empty", () => {
    expect(readWords(["Lunch", " Lunch ", 4, "", null, "Car"])).toEqual(["Lunch", "Car"])
    expect(readWords([])).toEqual([])
    expect(readWords("Lunch")).toEqual(FIRST_WORDS)
    expect(readWords(Array.from({ length: 90 }, (_, i) => `Line ${i}`))).toHaveLength(
      MAX_SAVED_WORDS,
    )
  })

  it("takes an alert as it was sent, and nothing that isn't one", () => {
    const up = startAlert("a", "Hi", HARK_LOOK, { size: 31, passMs: 20_000 }, 1000)
    expect(readAlert(JSON.parse(JSON.stringify(up)))).toEqual(up)
    for (const bad of [null, "x", {}, { ...up, words: " " }, { ...up, start: "now" }]) {
      expect(readAlert(bad)).toBeNull()
    }
  })
})

describe("words that are hard to read", () => {
  it("passes Hark's own look and says what to change on a weak one", () => {
    expect(hardToRead(HARK_LOOK)).toBeNull()
    expect(hardToRead({ colour: "#ffffff", band: "#ffd23f", strength: 100 })).toBe(
      "Hard to read from the back. Try black words.",
    )
  })

  it("counts a see-through band over the brightest and the darkest picture", () => {
    expect(hardToRead({ colour: "#ffffff", band: "#1b458f", strength: 30 })).toBe(
      "Hard to read from the back. Make the band stronger.",
    )
  })
})
