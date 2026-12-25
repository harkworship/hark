import { expect, it } from "vitest"
import type { SlideBackground, SlideElement } from "@/types"
import { elementBoxStyle, slideBackgroundStyle } from "./slide-style"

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

it("keeps a picture's address whole, whatever its folder is called", () => {
  // `convertFileSrc` leaves brackets and quotes as they are, and a folder
  // named after a person can have both.
  const from = (src: string) =>
    slideBackgroundStyle({ type: "image", color: "#000", image: { src, fit: "cover" } })
      .backgroundImage
  expect(from("asset://localhost/Owner%20(2)/O'Brien/slide001.png?v=1")).toBe(
    `url("asset://localhost/Owner%20(2)/O'Brien/slide001.png?v=1")`,
  )
  expect(from('a"b\\c.png')).toBe('url("a\\"b\\\\c.png")')
})

it("draws a radial background as a true circle or stretched, whichever it asks for", () => {
  const css = (shape?: "circle" | "ellipse") =>
    slideBackgroundStyle({
      type: "gradient",
      color: "#000",
      gradient: { type: "radial", shape, radius: 40, stops: [{ color: "#fff", position: 0 }] },
    } as SlideBackground).background
  expect(css("circle")).toBe("radial-gradient(circle at 50% 50%, #fff 0%)")
  expect(css("ellipse")).toBe("radial-gradient(ellipse 40% 40% at 50% 50%, #fff 0%)")
  expect(css()).toBe(css("ellipse"))
})
