import { expect, it } from "vitest"
import type { SlideElement } from "@/types"
import { elementBoxStyle } from "./slide-style"

it("puts an element where it sits on the slide, with its turn", () => {
  const el = { x: 10, y: 20, w: 300, h: 40, opacity: 0.5, zIndex: 3, rotation: 0 } as SlideElement
  expect(elementBoxStyle(el)).toEqual({
    position: "absolute",
    left: 10,
    top: 20,
    width: 300,
    height: 40,
    transform: undefined,
    opacity: 0.5,
    zIndex: 3,
  })
  expect(elementBoxStyle({ ...el, rotation: -15 }).transform).toBe("rotate(-15deg)")
})
