import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { speechCanContinue } from "@/engine/first-launch"
import {
  HEARD,
  SCHEDULE,
  START,
  TILES,
  press,
  previewPart,
  screenPart,
  type PracticeKey,
} from "./practice"

/** Keys pressed a second apart, slower than the settle after Show. */
const run = (...keys: PracticeKey[]) => keys.reduce((p, k, i) => press(p, k, i * 1000), START)

describe("the practice on the Keys step", () => {
  it("starts with Psalm 23 cued and John 3:16 on the practice screen", () => {
    expect(previewPart(START)).toBe("Psalm 23:1")
    expect(screenPart(START)).toBe("John 3:16")
    expect(START.tried.size).toBe(0)
  })

  it("shows what's in Preview, and Blank hides it and brings it back", () => {
    const shown = run("take")
    expect(screenPart(shown)).toBe("Psalm 23:1")
    expect(shown.said).toBe(
      `Psalm 23:1 is on the practice screen. ${SCHEDULE[1].title} is cued in Preview.`,
    )
    const blank = press(shown, "blank")
    expect(blank.cover).toBe("black")
    expect(screenPart(blank)).toBe("Psalm 23:1")
    const back = press(blank, "blank")
    expect(back.cover).toBe("none")
    expect(back.said).toBe("Psalm 23:1 is back.")
    // Show after Blank puts the screen back too.
    expect(run("blank", "take").cover).toBe("none")
  })

  it("keeps the same part while blanked, like the real screen", () => {
    const p = run("blank", "liveNext", "lastSlide")
    expect(p.cover).toBe("black")
    expect(screenPart(p)).toBe("John 3:16")
    expect(p.said).toBe("The screen is blanked. Press Blank to bring it back.")
    expect(screenPart(press(p, "blank"))).toBe("John 3:16")
  })

  it("clears the words, keeps the part, and takes the place of Blank", () => {
    const p = run("blank", "clear", "liveNext")
    expect(p.cover).toBe("clear")
    expect(screenPart(p)).toBe("John 3:16")
    expect(p.said).toBe("The words are cleared. Press Clear to bring them back.")
    expect(press(p, "blank").cover).toBe("black")
    expect(press(p, "clear")).toMatchObject({ cover: "none", said: "John 3:16 is back." })
    expect(run("clear", "take").cover).toBe("none")
  })

  it("steps Preview and On screen apart, and stops at the ends", () => {
    const p = run("nextSlide", "nextSlide", "nextSlide")
    expect(previewPart(p)).toBe("Psalm 23:3")
    expect(screenPart(p)).toBe("John 3:16")
    expect(previewPart(press(START, "prevSlide"))).toBe("Psalm 23:1")
    const s = run("liveNext", "liveNext")
    expect(screenPart(s)).toBe("John 3:17")
    expect(previewPart(s)).toBe("Psalm 23:1")
    expect(screenPart(press(s, "firstSlide"))).toBe("John 3:16")
    expect(screenPart(run("take", "lastSlide"))).toBe("Psalm 23:3")
  })

  it("cues the next item once Show puts this one on screen, like the desk", () => {
    const twice = run("take", "take")
    expect(screenPart(twice)).toBe("John 3:16")
    expect(previewPart(twice)).toBe(SCHEDULE[2].parts[0])
    const last = run("nextItem", "nextItem", "take")
    expect(last.preview).toBeNull()
    expect(last.said).toBe(`${SCHEDULE[2].parts[0]} is on the practice screen.`)
    expect(press(last, "take", 9000).said).toBe("Preview is empty. Cue an item first.")
    expect(press(last, "prevItem").preview).toEqual({ at: SCHEDULE.length - 2, part: 0 })
    expect(press(last, "nextItem").preview).toEqual({ at: SCHEDULE.length - 1, part: 0 })
  })

  it("holds a quick second Show while Preview settles, like the desk", () => {
    const once = press(START, "take", 1000)
    const quick = press(once, "take", 1100)
    expect(screenPart(quick)).toBe("Psalm 23:1")
    expect(quick.said).toBe("Preview just moved on. Check it, then Show it.")
    expect(screenPart(press(once, "take", 2000))).toBe("John 3:16")
    // A step that can't move Preview doesn't count as a new look.
    const still = press(once, "prevSlide", 1050)
    expect(press(still, "take", 1100).said).toBe("Preview just moved on. Check it, then Show it.")
  })

  it("cues the next and previous item from the start of it", () => {
    const p = run("nextSlide", "nextItem")
    expect(p.preview).toEqual({ at: 1, part: 0 })
    expect(p.said).toBe(`${SCHEDULE[1].title} is cued in Preview.`)
    expect(run("nextItem", "nextItem", "nextItem").preview?.at).toBe(SCHEDULE.length - 1)
    expect(run("prevItem").preview?.at).toBe(0)
  })

  it("shows what Hark heard from either heard key", () => {
    expect(screenPart(run("showHeard"))).toBe(HEARD.parts[0])
    expect(screenPart(run("blank", "showTopHeard"))).toBe(HEARD.parts[0])
    expect(run("blank", "showTopHeard").cover).toBe("none")
  })

  it("only says what the finder keys open", () => {
    const p = run("findSong", "openBible", "openLibrary")
    expect(screenPart(p)).toBe("John 3:16")
    expect(previewPart(p)).toBe("Psalm 23:1")
    expect(p.said).toBe("In Hark, this opens the library of songs, media and slides.")
  })

  it("counts a tile once, whichever of its keys was pressed", () => {
    expect(run("prevSlide", "nextSlide").tried).toEqual(new Set(["preview"]))
    const all = run(
      "take",
      "blank",
      "showHeard",
      "nextSlide",
      "liveNext",
      "nextItem",
      "findSong",
      "openBible",
      "openLibrary",
    )
    expect(all.tried.size).toBe(TILES.length)
  })

  it("leaves keys it doesn't use alone", () => {
    expect(press(START, "editDesk")).toBe(START)
    const help = press(START, "help")
    expect(help.tried.size).toBe(0)
    expect(help.said).toBe("In Hark, ? shows every key.")
  })
})

describe("whether Hearing can move on", () => {
  it("needs a key that passed its check for Deepgram", () => {
    expect(speechCanContinue(null, false, true, false, false)).toBe(false)
    expect(speechCanContinue("dg", false, false, false, true)).toBe(true)
  })

  it("lets speech on this computer move on while its model downloads", () => {
    expect(speechCanContinue(null, true, true, false, false)).toBe(true)
    expect(speechCanContinue(null, true, false, true, false)).toBe(true)
    // Stopped part way, or a processor too old to run it.
    expect(speechCanContinue(null, true, false, false, false)).toBe(false)
    expect(speechCanContinue(null, true, true, false, true)).toBe(false)
  })
})
