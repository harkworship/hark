// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fadeEdges } from "./fade-edges"

describe("a scrolling box that fades what it cuts off", () => {
  let box: HTMLElement
  let resized: () => void
  const watched = new Set<Element>()
  let stop: (() => void) | undefined

  const tall = (words: number, room: number) => {
    Object.defineProperty(box, "scrollHeight", { value: words, configurable: true })
    Object.defineProperty(box, "clientHeight", { value: room, configurable: true })
  }
  const scrollTo = (top: number) => {
    box.scrollTop = top
    box.dispatchEvent(new Event("scroll"))
  }
  const faded = () => [
    box.hasAttribute("data-more-above") && "above",
    box.hasAttribute("data-more-below") && "below",
  ]

  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(tell: () => void) {
          resized = tell
        }
        observe = (el: Element) => watched.add(el)
        disconnect = () => watched.clear()
      },
    )
    box = document.createElement("div")
    box.append(document.createElement("ul"))
    tall(300, 100)
    stop = fadeEdges(box)
  })

  afterEach(() => {
    stop?.()
    vi.unstubAllGlobals()
  })

  it("fades only the ends that hide more", () => {
    expect(faded()).toEqual([false, "below"])
    scrollTo(80)
    expect(faded()).toEqual(["above", "below"])
    // The end, which can come out part of a pixel short.
    scrollTo(199.4)
    expect(faded()).toEqual(["above", false])
  })

  it("fades nothing once everything fits", () => {
    tall(100, 100)
    resized()
    expect(faded()).toEqual([false, false])
  })

  it("follows the size of what it holds, also when that is swapped for something else", async () => {
    const rows = document.createElement("ol")
    box.replaceChildren(rows)
    await vi.waitFor(() => expect([...watched]).toEqual([box, rows]))
  })

  it("stops when the box goes", () => {
    stop?.()
    expect(watched.size).toBe(0)
    scrollTo(80)
    expect(faded()).toEqual([false, "below"])
  })
})
