import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { useUiStore } from "@/stores/ui-store"
import { applyNdiOutput } from "./ndi-lifecycle"

const invoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args) as unknown,
}))
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve() }))

const saved = vi.fn()
vi.mock("@/lib/saved-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/saved-store")>()),
  saveOrReport: (...args: unknown[]) => saved(...args) as unknown,
}))
const info = vi.fn()
const warn = vi.fn()
vi.mock("@/engine/notify", () => ({
  notify: {
    info: (...args: unknown[]) => info(...args) as unknown,
    warn: (...args: unknown[]) => warn(...args) as unknown,
  },
}))

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined)
  saved.mockReset()
  info.mockReset()
  warn.mockReset()
  useNdiFeeds.setState(useNdiFeeds.getInitialState(), true)
  useNdiStore.setState(useNdiStore.getInitialState(), true)
  // Hark says a feed is see-through once a run, so only the test about that starts one.
  useNdiStore.getState().setOutput("audience", { alphaMode: "noneOpaque" })
})

describe("applyNdiOutput", () => {
  it("says once that the audience feed is see-through", async () => {
    const start = async (alphaMode: "noneOpaque" | "straightAlpha") => {
      useNdiStore.getState().setOutput("audience", { enabled: true, alphaMode })
      await applyNdiOutput("audience")
    }
    await start("noneOpaque")
    expect(info).not.toHaveBeenCalled()
    await start("straightAlpha")
    await start("straightAlpha")
    expect(info).toHaveBeenCalledTimes(1)
    expect(info.mock.calls[0][0]).toBe("The NDI feed is see-through")
    expect(saved).toHaveBeenCalledTimes(1)
  })

  it("keeps the feed on when an earlier start fails after a later On started it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    let failFirst: (error: string) => void = () => {}
    let starts = 0
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "start_ndi" && ++starts === 1) {
        return new Promise((_, reject) => (failFirst = reject))
      }
      return Promise.resolve()
    })
    const set = (enabled: boolean) => {
      useNdiStore.getState().setOutput("audience", { enabled })
      return applyNdiOutput("audience")
    }

    // On, Off, On while the first start is still out.
    const applied = [set(true), set(false), set(true)]
    await new Promise((r) => setTimeout(r, 0))
    failFirst("NDI runtime not found")
    await Promise.all(applied)

    expect(invoke.mock.calls.map(([cmd]) => cmd as string)).toEqual([
      "start_ndi",
      // The failed start asks what is running.
      "get_ndi_status",
      "stop_ndi",
      "start_ndi",
    ])
    expect(useNdiFeeds.getState().audience).toEqual({
      on: true,
      unknown: false,
      error: null,
      busy: false,
    })
  })

  it("says the feed is on when an Off fails after an earlier On started it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    let finishStart: () => void = () => {}
    let native = false
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "start_ndi") {
        return new Promise<void>((resolve) => {
          finishStart = () => {
            native = true
            resolve()
          }
        })
      }
      if (cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
      if (cmd === "get_ndi_status") return Promise.resolve(native ? { active: true } : null)
      return Promise.resolve()
    })
    const set = (enabled: boolean) => {
      useNdiStore.getState().setOutput("audience", { enabled })
      return applyNdiOutput("audience")
    }

    // On, then Off while the start is still out. The start succeeds, the stop fails.
    const applied = [set(true), set(false)]
    await new Promise((r) => setTimeout(r, 0))
    finishStart()
    await Promise.all(applied)

    expect(useNdiFeeds.getState().audience).toEqual({
      on: true,
      unknown: false,
      error: "NDI runtime busy",
      failed: "stop",
      busy: false,
    })
  })

  it("asks the backend after a failed start, and says a feed it left running is on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "start_ndi") return Promise.reject("lock poisoned")
      if (cmd === "get_ndi_status") return Promise.resolve({ active: true })
      return Promise.resolve()
    })
    useNdiStore.getState().setOutput("audience", { enabled: true })
    await applyNdiOutput("audience")

    expect(invoke).toHaveBeenCalledWith("get_ndi_status", { outputId: expect.any(String) })
    expect(useNdiFeeds.getState().audience).toEqual({
      on: true,
      unknown: false,
      error: "lock poisoned",
      failed: "start",
      busy: false,
    })
  })

  describe("a feed that couldn't start", () => {
    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      useUiStore.setState({ screens: null, screensMenu: false })
      invoke.mockImplementation((cmd: string) =>
        cmd === "start_ndi" ? Promise.reject("name in use") : Promise.resolve(null),
      )
    })
    afterEach(() => useUiStore.setState({ screens: null, screensMenu: false }))

    const turnOn = async (id: "audience" | "stage") => {
      useNdiStore.getState().setOutput(id, { enabled: true })
      await applyNdiOutput(id)
    }
    /** Press Open Screens on the notice, and say what opened. */
    const openScreens = () => {
      ;(warn.mock.lastCall![1] as { action: { run: () => void } }).action.run()
      const { screens, screensMenu } = useUiStore.getState()
      return { screens, screensMenu }
    }

    it.each([
      ["audience", "NDI stream couldn't start"],
      ["stage", "Stage NDI feed couldn't start"],
    ] as const)("names the %s feed, and turns its switch off", async (id, title) => {
      await turnOn(id)
      expect(warn.mock.calls.map(([said]) => said as string)).toEqual([title])
      expect(useNdiStore.getState()[id].enabled).toBe(false)
    })

    it("opens the Screens menu for the main feed, and setup for the stage feed, which the menu leaves out", async () => {
      await turnOn("audience")
      expect(openScreens()).toEqual({ screens: null, screensMenu: true })
      useUiStore.setState({ screensMenu: false })
      await turnOn("stage")
      expect(openScreens()).toEqual({ screens: "ndi", screensMenu: false })
    })

    it("goes to NDI in a setup window already open, not to a menu behind it", async () => {
      useUiStore.setState({ screens: "main" })
      await turnOn("audience")
      expect(openScreens()).toEqual({ screens: "ndi", screensMenu: false })
    })
  })

  it("falls back to the last confirmed state when the status cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    let finishStart: () => void = () => {}
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "start_ndi") return new Promise<void>((resolve) => (finishStart = resolve))
      if (cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
      if (cmd === "get_ndi_status") return Promise.reject("lock poisoned")
      return Promise.resolve()
    })
    const set = (enabled: boolean) => {
      useNdiStore.getState().setOutput("audience", { enabled })
      return applyNdiOutput("audience")
    }

    const applied = [set(true), set(false)]
    await new Promise((r) => setTimeout(r, 0))
    finishStart()
    await Promise.all(applied)

    expect(useNdiFeeds.getState().audience.on).toBe(true)
  })
})
