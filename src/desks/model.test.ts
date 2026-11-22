import { afterEach, describe, expect, it, vi } from "vitest"
import {
  altKey,
  cleanLayout,
  COLS,
  fits,
  freeSpot,
  inBounds,
  type Layout,
  missingPieces,
  PIECES,
  piecesOn,
  ROWS,
  shift,
  shortcutFor,
  templateLayout,
  upgradeLayout,
} from "./model"

describe("templates", () => {
  it.each(["main", "worship", "sermon"] as const)(
    "%s has no overlaps and stays on the grid",
    (t) => {
      const layout = templateLayout(t)
      for (const id of piecesOn(layout)) expect(fits(layout, id, layout[id]!)).toBe(true)
    },
  )

  const area = (layout: Layout) =>
    piecesOn(layout).reduce((n, id) => n + layout[id]!.w * layout[id]!.h, 0)

  it("Main fills the whole grid with every piece but the sermon ones", () => {
    const layout = templateLayout("main")
    expect(piecesOn(layout)).toEqual(PIECES.filter((id) => id !== "summary" && id !== "timer"))
    expect(area(layout)).toBe(COLS * ROWS)
  })

  it("Sermon fills the whole grid with the summary and the timer", () => {
    const layout = templateLayout("sermon")
    expect(piecesOn(layout)).toEqual([
      "schedule",
      "transcript",
      "preview",
      "program",
      "summary",
      "timer",
    ])
    expect(area(layout)).toBe(COLS * ROWS)
    // At 1024x600 the timer needs 230 px or its buttons hide in the piece's
    // scroll. Rows 6 to 11 hold the fixed search strip and the four last
    // rows, about 256 px there.
    expect(layout.timer).toEqual({ x: 0, y: 6, w: 3, h: 6 })
  })

  it("Main puts the pieces where the Figma Live screen has them", () => {
    expect(templateLayout("main")).toEqual({
      schedule: { x: 0, y: 0, w: 3, h: 8 },
      transcript: { x: 0, y: 8, w: 3, h: 4 },
      captions: { x: 3, y: 0, w: 6, h: 2 },
      preview: { x: 3, y: 2, w: 3, h: 4 },
      program: { x: 6, y: 2, w: 3, h: 4 },
      search: { x: 3, y: 6, w: 6, h: 2 },
      slides: { x: 3, y: 8, w: 6, h: 4 },
      heard: { x: 9, y: 0, w: 3, h: 12 },
    })
  })

  it("hands out a fresh copy each time", () => {
    const a = templateLayout("main")
    a.preview!.x = 9
    expect(templateLayout("main").preview!.x).toBe(3)
  })
})

describe("upgradeLayout", () => {
  const oldMain: Layout = {
    schedule: { x: 0, y: 0, w: 3, h: 6 },
    transcript: { x: 0, y: 6, w: 3, h: 6 },
    preview: { x: 3, y: 0, w: 3, h: 5 },
    program: { x: 6, y: 0, w: 3, h: 5 },
    slides: { x: 3, y: 5, w: 6, h: 2 },
    search: { x: 3, y: 7, w: 6, h: 5 },
    heard: { x: 9, y: 0, w: 3, h: 12 },
  }

  it("moves a Main never changed by hand to the new layout, with the captions", () => {
    expect(upgradeLayout(oldMain)).toEqual(templateLayout("main"))
  })

  it("leaves a desk the operator changed as it is", () => {
    const mine = { ...oldMain, heard: { x: 9, y: 0, w: 3, h: 11 } }
    expect(upgradeLayout(mine)).toBe(mine)
    const fresh = templateLayout("main")
    expect(upgradeLayout(fresh)).toBe(fresh)
  })
})

describe("fits and inBounds", () => {
  const layout: Layout = { preview: { x: 0, y: 0, w: 4, h: 4 } }

  it("refuses a spot that covers another piece", () => {
    expect(fits(layout, "program", { x: 3, y: 3, w: 2, h: 2 })).toBe(false)
    expect(fits(layout, "program", { x: 4, y: 0, w: 2, h: 2 })).toBe(true)
  })

  it("lets a piece overlap its own old spot", () => {
    expect(fits(layout, "preview", { x: 1, y: 1, w: 4, h: 4 })).toBe(true)
  })

  it("refuses spots off the grid, under the minimum or not whole cells", () => {
    expect(inBounds({ x: 11, y: 0, w: 2, h: 2 })).toBe(false)
    expect(inBounds({ x: 0, y: 0, w: 1, h: 4 })).toBe(false)
    expect(inBounds({ x: 0.5, y: 0, w: 2, h: 2 })).toBe(false)
    expect(inBounds({ x: -1, y: 0, w: 2, h: 2 })).toBe(false)
  })
})

describe("shift", () => {
  const r = { x: 2, y: 2, w: 4, h: 4 }

  it("moves and stops at the grid edge", () => {
    expect(shift(r, 1, -1)).toEqual({ x: 3, y: 1, w: 4, h: 4 })
    expect(shift(r, 50, 50)).toEqual({ x: COLS - 4, y: ROWS - 4, w: 4, h: 4 })
    expect(shift(r, -50, -50)).toEqual({ x: 0, y: 0, w: 4, h: 4 })
  })

  it("resizes from the right and bottom, down to the minimum", () => {
    expect(shift(r, 2, 1, { right: true, bottom: true })).toEqual({ x: 2, y: 2, w: 6, h: 5 })
    expect(shift(r, -10, -10, { right: true, bottom: true })).toEqual({ x: 2, y: 2, w: 2, h: 2 })
    expect(shift(r, 50, 50, { right: true, bottom: true })).toEqual({ x: 2, y: 2, w: 10, h: 10 })
  })

  it("resizes from the left and top while the far edge stays put", () => {
    expect(shift(r, -1, -2, { left: true, top: true })).toEqual({ x: 1, y: 0, w: 5, h: 6 })
    expect(shift(r, 10, 10, { left: true, top: true })).toEqual({ x: 4, y: 4, w: 2, h: 2 })
    expect(shift(r, -10, 0, { left: true })).toEqual({ x: 0, y: 2, w: 6, h: 4 })
  })
})

describe("freeSpot", () => {
  it("picks the top left of an empty desk at the usual size", () => {
    expect(freeSpot({})).toEqual({ x: 0, y: 0, w: 4, h: 4 })
  })

  it("finds a hole and shrinks to fit it", () => {
    const layout = templateLayout("main")
    delete layout.heard
    expect(freeSpot(layout)).toEqual({ x: 9, y: 0, w: 3, h: 4 })
  })

  it("returns null on a full desk", () => {
    expect(freeSpot(templateLayout("main"))).toBeNull()
  })
})

describe("missingPieces", () => {
  it("lists what Add piece can offer", () => {
    expect(missingPieces(templateLayout("worship"))).toEqual([
      "transcript",
      "heard",
      "summary",
      "timer",
    ])
    expect(missingPieces(templateLayout("main"))).toEqual(["summary", "timer"])
    expect(missingPieces(templateLayout("sermon"))).toContain("captions")
  })
})

describe("cleanLayout", () => {
  it("keeps good spots", () => {
    const layout = templateLayout("main")
    expect(cleanLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout)
  })

  it("drops unknown pieces, bad spots and overlaps", () => {
    const raw = {
      bogus: { x: 0, y: 0, w: 2, h: 2 },
      schedule: { x: 0, y: 0, w: 4, h: 4 },
      transcript: { x: 2, y: 2, w: 4, h: 4 },
      preview: { x: 10, y: 0, w: 4, h: 4 },
      program: { x: "a", y: 0, w: 2, h: 2 },
      search: null,
      slides: { x: 4, y: 0, w: 2, h: 2 },
    }
    expect(cleanLayout(raw)).toEqual({
      schedule: { x: 0, y: 0, w: 4, h: 4 },
      slides: { x: 4, y: 0, w: 2, h: 2 },
    })
  })

  it("turns junk into an empty desk", () => {
    expect(cleanLayout(null)).toEqual({})
    expect(cleanLayout("main")).toEqual({})
  })
})

describe("shortcutFor", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("covers the first nine desks", () => {
    vi.stubGlobal("navigator", { platform: "Win32" })
    expect(shortcutFor(0)).toBe("Alt+1")
    expect(shortcutFor(8)).toBe("Alt+9")
    expect(shortcutFor(9)).toBeNull()
    expect(shortcutFor(-1)).toBeNull()
  })

  it("writes the key the way the keyboard labels it", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" })
    expect(shortcutFor(0)).toBe("⌥1")
    expect(altKey("E")).toBe("⌥E")
    vi.stubGlobal("navigator", { platform: "Linux x86_64" })
    expect(altKey("E")).toBe("Alt+E")
    // The newer client hint wins where a browser has it.
    vi.stubGlobal("navigator", { platform: "", userAgentData: { platform: "macOS" } })
    expect(altKey("E")).toBe("⌥E")
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgentData: { platform: "Windows" } })
    expect(altKey("E")).toBe("Alt+E")
  })
})
