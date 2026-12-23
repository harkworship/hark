import { describe, expect, it } from "vitest"
import type { SlideElement, TextElement } from "@/types/presentation"
import {
  alignEls,
  cloneEls,
  copyStyle,
  distributeEls,
  elementLabel,
  groupEls,
  moveLayer,
  pasteStyleEls,
  restackEls,
  slideTitle,
  toggleLockEls,
  ungroupEls,
  withGroups,
} from "./ops"
import { dropIndex, gapAt, rangeIds, shiftIndex } from "./slide-order"
import { shapeEl, textEl } from "./templates"

function layers(): SlideElement[] {
  return [
    shapeEl({ id: "a", shape: "rect", x: 0, y: 0, w: 100, h: 100 }, 1),
    shapeEl({ id: "b", shape: "rect", x: 300, y: 0, w: 100, h: 100 }, 2),
    shapeEl({ id: "c", shape: "rect", x: 900, y: 0, w: 100, h: 100 }, 3),
    shapeEl({ id: "d", shape: "rect", x: 500, y: 0, w: 100, h: 100 }, 4),
  ]
}

const order = (els: SlideElement[]) => [...els].sort((p, q) => p.zIndex - q.zIndex).map((e) => e.id)

describe("stacking", () => {
  it("brings forward one step, keeping picked items in order", () => {
    expect(order(restackEls(layers(), ["a", "b"], "forward"))).toEqual(["c", "a", "b", "d"])
  })

  it("sends backward one step", () => {
    expect(order(restackEls(layers(), ["d"], "backward"))).toEqual(["a", "b", "d", "c"])
  })

  it("brings to front and sends to back", () => {
    expect(order(restackEls(layers(), ["b"], "front"))).toEqual(["a", "c", "d", "b"])
    expect(order(restackEls(layers(), ["c", "d"], "back"))).toEqual(["c", "d", "a", "b"])
  })

  it("rewrites stacking as 1..n and leaves the list order alone", () => {
    const out = restackEls(layers(), ["a"], "front")
    expect(out.map((e) => e.id)).toEqual(["a", "b", "c", "d"])
    expect(out.map((e) => e.zIndex).sort()).toEqual([1, 2, 3, 4])
  })

  it("moveLayer drops an item at a place in the top-first list", () => {
    // Top first is d, c, b, a. Put a at the top.
    expect(order(moveLayer(layers(), "a", 0))).toEqual(["b", "c", "d", "a"])
    expect(order(moveLayer(layers(), "d", 3))).toEqual(["d", "a", "b", "c"])
    expect(moveLayer(layers(), "nope", 0).map((e) => e.zIndex)).toEqual([1, 2, 3, 4])
  })
})

describe("groups and locks", () => {
  it("groups two or more and grows a selection to the whole group", () => {
    const grouped = groupEls(layers(), ["a", "c"])
    expect(grouped[0].groupId).toBeDefined()
    expect(grouped[0].groupId).toBe(grouped[2].groupId)
    expect(withGroups(grouped, ["a"])).toEqual(["a", "c"])
    expect(groupEls(layers(), ["a"])).toEqual(layers())
  })

  it("ungroups", () => {
    const out = ungroupEls(groupEls(layers(), ["a", "c"]), ["a", "c"])
    expect(out.every((e) => e.groupId === undefined)).toBe(true)
  })

  it("locks a mixed selection, and unlocks when all are locked", () => {
    const once = toggleLockEls(layers(), ["a", "b"])
    expect(once.filter((e) => e.locked).map((e) => e.id)).toEqual(["a", "b"])
    const twice = toggleLockEls(once, ["a", "b"])
    expect(twice.some((e) => e.locked)).toBe(false)
  })

  it("clones with new ids, the offset and fresh shared group ids", () => {
    const grouped = groupEls(layers(), ["a", "b"])
    const copies = cloneEls(grouped.slice(0, 2), 20)
    expect(copies[0].id).not.toBe("a")
    expect(copies[0].x).toBe(20)
    expect(copies[0].groupId).toBe(copies[1].groupId)
    expect(copies[0].groupId).not.toBe(grouped[0].groupId)
  })
})

describe("align and distribute on elements", () => {
  it("lines a single item up with the slide", () => {
    const out = alignEls(layers(), ["a"], "center")
    expect(out[0].x).toBe(910)
  })

  it("skips locked items", () => {
    const els = toggleLockEls(layers(), ["b"])
    const out = alignEls(els, ["a", "b", "c"], "left")
    expect(out.find((e) => e.id === "b")!.x).toBe(300)
    expect(out.find((e) => e.id === "c")!.x).toBe(0)
  })

  it("spreads three or more evenly", () => {
    const out = distributeEls(layers(), ["a", "b", "c"], "x")
    expect(out.find((e) => e.id === "b")!.x).toBe(450)
  })
})

describe("copy and paste style", () => {
  it("pastes text style onto text and only opacity onto other kinds", () => {
    const source = textEl({ id: "s", text: "Big", x: 0, y: 0, w: 10, h: 10, fontSize: 120 })
    source.opacity = 0.5
    const target = textEl({
      id: "t",
      text: "Small",
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      paragraphs: [{ runs: [{ text: "Small", fontWeight: 800, fontSize: 20 }], fontSize: 20 }],
    })
    const shape = shapeEl({ id: "u", shape: "rect", x: 0, y: 0, w: 10, h: 10 })
    const out = pasteStyleEls([target, shape], ["t", "u"], copyStyle(source))
    const t = out[0] as TextElement
    expect(t.fontSize).toBe(120)
    expect(t.text).toBe("Small")
    expect(t.paragraphs![0].runs[0]).toEqual({ text: "Small" })
    // The line follows the pasted size, not the small text that was there.
    expect(t.paragraphs![0].fontSize).toBeUndefined()
    expect(out[1].opacity).toBe(0.5)
    expect(out[1].type).toBe("shape")
  })
})

describe("labels", () => {
  it("names items for the layer list", () => {
    expect(elementLabel(textEl({ text: "Hello\nworld", x: 0, y: 0, w: 1, h: 1 }))).toBe("Hello")
    expect(elementLabel(shapeEl({ shape: "ellipse", x: 0, y: 0, w: 1, h: 1 }))).toBe("Circle")
    expect(
      elementLabel({ ...shapeEl({ shape: "rect", x: 0, y: 0, w: 1, h: 1 }), name: "Bar" }),
    ).toBe("Bar")
  })

  it("titles a slide by its biggest text", () => {
    const els = [
      textEl({ text: "small print", x: 0, y: 0, w: 1, h: 1, fontSize: 20 }),
      textEl({ text: "Welcome home", x: 0, y: 500, w: 1, h: 1, fontSize: 120 }),
    ]
    expect(slideTitle(els)).toBe("Welcome home")
    expect(slideTitle([])).toBe("Untitled")
    // Text hidden in the Studio isn't on the slide, so it doesn't name it.
    expect(slideTitle([els[0]!, { ...els[1]!, hidden: true }])).toBe("small print")
    expect(slideTitle([textEl({ text: "x".repeat(40), x: 0, y: 0, w: 1, h: 1 })])).toHaveLength(24)
    const lockup = [
      {
        ...textEl({ text: "the", x: 158, y: 200, w: 100, h: 60, fontSize: 64 }),
        name: "Series title connector",
      },
      {
        ...textEl({ text: "Lantern", x: 134, y: 260, w: 500, h: 160, fontSize: 160 }),
        name: "Series title",
      },
      {
        ...textEl({ text: "on the", x: 158, y: 420, w: 140, h: 60, fontSize: 64 }),
        name: "Series title connector",
      },
      {
        ...textEl({ text: "Path", x: 134, y: 480, w: 400, h: 160, fontSize: 160 }),
        name: "Series title",
      },
    ]
    expect(slideTitle(lockup)).toBe("The Lantern on the Path")
  })
})

describe("slide order", () => {
  const slides = ["a", "b", "c", "d", "e"].map((id) => ({ id }))

  it("dropIndex counts without the moving slides", () => {
    // Dropping b and c after d (gap 4) puts them at index 2 of a, d, e.
    expect(dropIndex(slides, ["b", "c"], 4)).toBe(2)
    expect(dropIndex(slides, ["d"], 0)).toBe(0)
    expect(dropIndex(slides, ["a"], 5)).toBe(4)
  })

  it("shiftIndex moves by places and clamps", () => {
    expect(shiftIndex(slides, ["b", "c"], 1)).toBe(2)
    expect(shiftIndex(slides, ["b"], -5)).toBe(0)
    expect(shiftIndex(slides, ["d"], 9)).toBe(4)
    expect(shiftIndex(slides, ["x"], 1)).toBe(0)
  })

  it("rangeIds takes every slide between two, either way", () => {
    expect(rangeIds(slides, "d", "b")).toEqual(["b", "c", "d"])
    expect(rangeIds(slides, null, "c")).toEqual(["c"])
    expect(rangeIds(slides, "a", "zz")).toEqual([])
  })

  it("gapAt picks the near side of a tile", () => {
    expect(gapAt(2, 10, 0, 100)).toBe(2)
    expect(gapAt(2, 60, 0, 100)).toBe(3)
  })
})
