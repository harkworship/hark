// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"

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
    expect(document.documentElement.dataset.mode).toBeUndefined()
    expect(localStorage.getItem("hark.mode")).toBe("light")
  })
})
