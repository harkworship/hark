// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve(null)),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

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

  it("leaves Rust a copy so the window opens in the same colour next time", async () => {
    localStorage.setItem("hark.mode", "booth")
    vi.resetModules()
    invoke.mockClear()
    const { applyMode, toggleMode } = await import("./mode")
    applyMode()
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith("remember_window_mode", { booth: true }),
    )
    toggleMode()
    expect(invoke).toHaveBeenLastCalledWith("remember_window_mode", { booth: false })
  })

  it("goes back to Booth when only Rust's copy outlived a power cut", async () => {
    localStorage.removeItem("hark.mode")
    vi.resetModules()
    invoke.mockClear()
    invoke.mockResolvedValueOnce(true)
    const { applyMode, getMode } = await import("./mode")
    applyMode()
    await vi.waitFor(() => expect(getMode()).toBe("booth"))
    expect(document.documentElement.dataset.mode).toBe("booth")
    expect(localStorage.getItem("hark.mode")).toBe("booth")
    expect(invoke).not.toHaveBeenCalledWith("remember_window_mode", { booth: false })
  })

  it("goes back to Booth when a power cut left the page with an older Light", async () => {
    localStorage.setItem("hark.mode", "light")
    vi.resetModules()
    invoke.mockClear()
    invoke.mockResolvedValueOnce(true)
    const { applyMode, getMode } = await import("./mode")
    applyMode()
    await vi.waitFor(() => expect(getMode()).toBe("booth"))
    expect(localStorage.getItem("hark.mode")).toBe("booth")
    expect(invoke).not.toHaveBeenCalledWith("remember_window_mode", { booth: false })
  })

  it("goes back to Light when a power cut left the page with an older Booth", async () => {
    localStorage.setItem("hark.mode", "booth")
    vi.resetModules()
    invoke.mockResolvedValueOnce(false)
    const { applyMode, getMode } = await import("./mode")
    applyMode()
    await vi.waitFor(() => expect(getMode()).toBe("light"))
    expect(localStorage.getItem("hark.mode")).toBe("light")
  })

  it("keeps a mode picked while Rust's copy was still being read", async () => {
    localStorage.removeItem("hark.mode")
    vi.resetModules()
    let answer: (booth: boolean) => void = () => {}
    invoke.mockReturnValueOnce(new Promise<unknown>((resolve) => (answer = resolve)))
    const { applyMode, getMode, toggleMode } = await import("./mode")
    applyMode()
    toggleMode()
    toggleMode()
    answer(true)
    await Promise.resolve()
    expect(getMode()).toBe("light")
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
