// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("mode", () => {
  it("starts from the saved mode and paints it before render", async () => {
    localStorage.setItem("hark.mode", "booth")
    vi.resetModules()
    const { applyMode, getMode } = await import("./mode")
    applyMode()
    expect(getMode()).toBe("booth")
    expect(document.documentElement.dataset.mode).toBe("booth")
  })

  it("toggles, saves and tells subscribers", async () => {
    localStorage.removeItem("hark.mode")
    vi.resetModules()
    const { getMode, toggleMode } = await import("./mode")
    expect(getMode()).toBe("light")
    toggleMode()
    expect(document.documentElement.dataset.mode).toBe("booth")
    expect(localStorage.getItem("hark.mode")).toBe("booth")
    toggleMode()
    expect(document.documentElement.dataset.mode).toBe("light")
    expect(localStorage.getItem("hark.mode")).toBe("light")
  })

  it("re-renders a component that reads it", async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    localStorage.removeItem("hark.mode")
    vi.resetModules()
    const { toggleMode, useMode } = await import("./mode")
    const host = document.body.appendChild(document.createElement("div"))
    const root = createRoot(host)
    function Shown() {
      return createElement("span", null, useMode())
    }

    act(() => root.render(createElement(Shown)))
    expect(host.textContent).toBe("light")
    act(() => toggleMode())
    expect(host.textContent).toBe("booth")

    act(() => root.unmount())
    host.remove()
  })
})
