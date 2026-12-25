import { expect, it } from "vitest"
import { textEl } from "@/components/studio/slides/templates"
import type { SlideElement } from "@/types/presentation"
import { slideTitle } from "./slide-title"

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

it("titles a slide whose words are all in filled shapes or a table", () => {
  const body = (text: string, fontSize: number) => ({ text, fontSize })
  const shape = (text: string, fontSize: number, y: number) =>
    ({ type: "shape", x: 0, y, text: body(text, fontSize) }) as SlideElement
  const table = {
    type: "table",
    x: 0,
    y: 300,
    cells: [[{ text: body("9:00", 32) }, null], [{ text: body("Prayer", 32) }]],
  } as SlideElement
  expect(slideTitle([shape("Aside", 28, 0), shape("Harvest Sunday", 90, 400)])).toBe(
    "Harvest Sunday",
  )
  expect(slideTitle([table])).toBe("9:00")
  expect(slideTitle([table, shape("Order of service", 64, 0)])).toBe("Order of service")
})
