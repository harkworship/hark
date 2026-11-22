// @vitest-environment jsdom
import { act, createElement, useEffect } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

import { FIT_SCALE_VAR, useFitScale } from "./use-fit-scale"

function sized(width: number, height: number) {
  const el = document.createElement("div")
  Object.defineProperty(el, "offsetWidth", { value: width })
  Object.defineProperty(el, "offsetHeight", { value: height })
  return el
}

function windowSize(width: number, height: number) {
  vi.stubGlobal("innerWidth", width)
  vi.stubGlobal("innerHeight", height)
}

function fitRef() {
  const got: { fit?: ReturnType<typeof useFitScale> } = {}
  function Probe() {
    const fit = useFitScale()
    useEffect(() => {
      got.fit = fit
    }, [fit])
    return null
  }
  const root = createRoot(document.createElement("div"))
  act(() => root.render(createElement(Probe)))
  act(() => root.unmount())
  return got.fit!
}

const pageScale = () => document.documentElement.style.getPropertyValue(FIT_SCALE_VAR)

describe("useFitScale", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.documentElement.style.removeProperty(FIT_SCALE_VAR)
  })

  it("shrinks a window that would fill a small screen, and its menus with it", () => {
    windowSize(1024, 640)
    const el = sized(1040, 700)
    const fit = fitRef()

    const unfit = fit(el)

    // 640 * 0.82 / 700 is under 0.8, so the floor holds.
    expect(el.style.scale).toBe("0.8")
    expect(pageScale()).toBe("0.8")

    unfit?.()
    expect(pageScale()).toBe("")
  })

  it("leaves a window alone on a screen with room for it", () => {
    windowSize(1920, 1080)
    const el = sized(1040, 600)
    const fit = fitRef()

    fit(el)

    expect(el.style.scale).toBe("")
    expect(pageScale()).toBe("")
  })

  it("fits again when the screen gets smaller", () => {
    windowSize(1920, 1080)
    const el = sized(1000, 500)
    const fit = fitRef()
    const unfit = fit(el)

    windowSize(1100, 900)
    window.dispatchEvent(new Event("resize"))

    expect(Number(el.style.scale)).toBeCloseTo(0.902)
    unfit?.()
  })
})
