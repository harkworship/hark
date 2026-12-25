// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { order, stopAll, load, saveOnClose, names, retry, opened, engine, error, render } =
  vi.hoisted(() => {
    const order: string[] = []
    return {
      order,
      stopAll: vi.fn(() => {
        order.push("stopAll")
        return Promise.resolve()
      }),
      load: vi.fn((): Promise<{ failed: string[]; unopenedDecks: (string | null)[] }> => {
        order.push("load")
        return Promise.resolve({ failed: [], unopenedDecks: [], leftOut: [] })
      }),
      saveOnClose: vi.fn(() => Promise.resolve()),
      names: vi.fn(() => Promise.resolve(true)),
      retry: vi.fn(() => Promise.resolve()),
      opened: vi.fn(() => Promise.resolve(true)),
      engine: vi.fn((failed: (part: string, e: unknown) => void) => {
        order.push("engine")
        void failed
        return () => {}
      }),
      error: vi.fn(),
      render: vi.fn(() => order.push("render")),
    }
  })

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }))
vi.mock("@/app/App", () => ({ default: () => null }))
vi.mock("@/components/crash-card", () => ({ CrashCard: () => null }))
vi.mock("@/components/error-boundary", () => ({
  ErrorBoundary: ({ children }: { children: unknown }) => children,
}))
vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock("@/engine", () => ({ startEngine: engine }))
vi.mock("@/engine/notify", () => ({ notify: { error } }))
vi.mock("@/engine/transcription", () => ({ transcription: { stopAll } }))
vi.mock("@/components/studio/save-on-close", () => ({ saveOnClose }))
vi.mock("@/app/startup", () => ({ loadSavedData: load }))
vi.mock("@/lib/key-notice", () => ({ announceKeyChanges: vi.fn() }))
vi.mock("@/app/library-notice", () => ({ announceLibraryFault: opened }))
vi.mock("@/app/bible-names", () => ({ readBibleNames: names, retryBibleNames: retry }))
vi.mock("@/stores/settings-store", () => ({
  takeKeyNotice: () => null,
  useSettingsStore: { getState: () => ({ hotkeys: {} }) },
}))

import type { Root } from "react-dom/client"
import { boot } from "./boot"

const root = { render, unmount: vi.fn() } as unknown as Root

beforeEach(() => {
  order.length = 0
  vi.clearAllMocks()
  load.mockImplementation(() => {
    order.push("load")
    return Promise.resolve({ failed: [], unopenedDecks: [], leftOut: [] })
  })
  vi.spyOn(console, "error").mockImplementation(() => {})
})

/** The next load reports these parts as not loaded, decks that didn't open, and items left out. */
function loads(
  failed: string[],
  unopenedDecks: (string | null)[] = [],
  leftOut: { part: string; count: number }[] = [],
) {
  load.mockImplementationOnce(() => {
    order.push("load")
    return Promise.resolve({ failed, unopenedDecks, leftOut })
  })
}

describe("boot", () => {
  it("stops the old session, loads saved data, renders, then starts the engine", async () => {
    await boot(root)

    expect(order).toEqual(["stopAll", "load", "render", "engine"])
    expect(saveOnClose).toHaveBeenCalledTimes(1)
    expect(names).toHaveBeenCalledTimes(1)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(retry).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it("has the Bibles' names before the first paint, so no verse changes its label", async () => {
    let came!: (named: boolean) => void
    names.mockReturnValueOnce(new Promise((r) => (came = r)))
    const booted = boot(root)
    await vi.waitFor(() => expect(order).toContain("load"))
    await Promise.resolve()
    expect(render).not.toHaveBeenCalled()
    came(true)
    await booted
    expect(render).toHaveBeenCalledOnce()
  })

  it.each([
    ["tries for the names again when the first read failed", true, 1],
    ["leaves the names when the library didn't open, which has its own message", false, 0],
  ])("%s", async (_, library, times) => {
    names.mockResolvedValueOnce(false)
    opened.mockResolvedValueOnce(library)
    await boot(root)
    await Promise.resolve()

    expect(order).toEqual(["stopAll", "load", "render", "engine"])
    expect(retry).toHaveBeenCalledTimes(times)
  })

  describe("startup loader", () => {
    let screen: HTMLElement
    let parts: HTMLElement[]
    let animate: ReturnType<typeof vi.fn>
    const delays = () =>
      animate.mock.contexts.map((el, i) => [
        (el as HTMLElement).dataset.name,
        (animate.mock.calls[i][1] as KeyframeAnimationOptions).delay,
      ])
    beforeEach(() => {
      vi.useFakeTimers()
      screen = document.createElement("div")
      screen.id = "boot"
      const make = (attr: string, value: string, name: string) => {
        const el = document.createElement("div")
        el.setAttribute(attr, value)
        el.dataset.name = name
        return el
      }
      parts = [
        make("data-slot", "top-bar", "bar"),
        make("data-piece", "", "a"),
        make("data-piece", "", "b"),
        // Portaled out of the top bar, so it has to be named on its own.
        make("data-slot", "island", "island"),
      ]
      document.body.append(screen, ...parts)
      animate = vi.fn()
      Element.prototype.animate = animate as unknown as Element["animate"]
    })
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      for (const el of [screen, ...parts]) el.remove()
      delete (Element.prototype as Partial<Element>).animate
    })

    it("eases the logo out, then removes the screen and lets the pieces rise in", async () => {
      vi.spyOn(performance, "now").mockReturnValue(2000)
      await boot(root)

      expect(screen.isConnected).toBe(true)
      // Three quick frames show the app under the loader has been drawn.
      vi.advanceTimersToNextFrame()
      vi.advanceTimersToNextFrame()
      expect(screen.dataset.leaving).toBeUndefined()
      vi.advanceTimersToNextFrame()
      expect(screen.dataset.leaving).toBe("")
      expect(animate).not.toHaveBeenCalled()
      vi.advanceTimersByTime(200)
      expect(screen.isConnected).toBe(false)
      // Opacity and movement for each: the top bar and island at once, then the pieces in turn.
      expect(delays()).toEqual([
        ["bar", 0],
        ["bar", 0],
        ["a", 40],
        ["a", 40],
        ["b", 70],
        ["b", 70],
        ["island", 0],
        ["island", 0],
      ])
    })

    it("keeps the logo while frames come slowly, and leaves after a while regardless", async () => {
      vi.spyOn(performance, "now").mockReturnValue(2000)
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb))
      const frame = (at: number) => frames.shift()!(at)
      await boot(root)

      // A first start: the GPU is still getting ready and frames are far apart.
      frame(100)
      frame(400)
      frame(430)
      frame(800)
      expect(screen.dataset.leaving).toBeUndefined()
      // Then they come quickly.
      frame(816)
      frame(832)
      expect(screen.dataset.leaving).toBe("")
      expect(frames).toHaveLength(0)
    })

    it("lets the logo go after two seconds when frames stop", async () => {
      vi.spyOn(performance, "now").mockReturnValue(2000)
      vi.stubGlobal("requestAnimationFrame", () => 0)
      await boot(root)

      vi.advanceTimersByTime(1999)
      expect(screen.dataset.leaving).toBeUndefined()
      vi.advanceTimersByTime(1)
      expect(screen.dataset.leaving).toBe("")
      vi.advanceTimersByTime(200)
      expect(screen.isConnected).toBe(false)
    })

    it("skips the logo's exit when the app is ready before the logo shows", async () => {
      vi.spyOn(performance, "now").mockReturnValue(120)
      await boot(root)

      expect(screen.isConnected).toBe(false)
      expect(animate).toHaveBeenCalledTimes(8)
    })

    it("only fades, with no movement, when the system asks for less motion", async () => {
      vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") }))
      vi.spyOn(performance, "now").mockReturnValue(120)
      await boot(root)

      expect(animate).toHaveBeenCalledTimes(4)
      for (const [frames] of animate.mock.calls) {
        expect(frames).toEqual([{ opacity: 0 }, { opacity: 1 }])
      }
    })
  })

  it("still renders when loading rejects, says so, and sets up no save on close", async () => {
    load.mockImplementation(() => {
      order.push("load")
      return Promise.reject(new Error("disk"))
    })
    await boot(root)

    expect(order).toEqual(["stopAll", "load", "render", "engine"])
    expect(error).toHaveBeenCalledWith("Hark did not finish loading saved data")
    expect(saveOnClose).toHaveBeenCalledTimes(1)
  })

  it("still renders when the stop at boot rejects", async () => {
    stopAll.mockImplementationOnce(() => {
      order.push("stopAll")
      return Promise.reject(new Error("bridge"))
    })
    await boot(root)

    expect(order).toEqual(["stopAll", "load", "render", "engine"])
    expect(error).not.toHaveBeenCalled()
    expect(saveOnClose).toHaveBeenCalledTimes(1)
  })

  it("names the parts that did not load, and keeps saving on close for the others", async () => {
    loads(["schedule", "songs"])
    await boot(root)

    expect(error).toHaveBeenCalledWith(
      "Some saved data did not load",
      expect.objectContaining({ detail: expect.stringContaining("Not loaded: schedule, songs.") }),
    )
    expect(saveOnClose).toHaveBeenCalledTimes(1)
    expect(order).toEqual(["stopAll", "load", "render", "engine"])
  })

  it("saves the rest on close when the presentations library did not load", async () => {
    loads(["presentations"])
    await boot(root)

    expect(saveOnClose).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith(
      "Some saved data did not load",
      expect.objectContaining({ detail: expect.stringContaining("Not loaded: presentations.") }),
    )
    expect(order).toEqual(["stopAll", "load", "render", "engine"])
  })

  it.each([
    [["Easter"], "1 presentation couldn't be opened", "“Easter” stays on disk as it is."],
    [[null], "1 presentation couldn't be opened", "It stays on disk as it is."],
    [
      ["Easter", "Harvest"],
      "2 presentations couldn't be opened",
      "“Easter” and “Harvest” stay on disk as they are.",
    ],
    [
      ["Easter", null],
      "2 presentations couldn't be opened",
      "“Easter” and 1 more stay on disk as they are.",
    ],
    [[null, null], "2 presentations couldn't be opened", "They stay on disk as they are."],
    [
      ["A", "B", "C", "D", null],
      "5 presentations couldn't be opened",
      "“A”, “B”, “C” and 2 more stay on disk as they are.",
    ],
  ])(
    "names the damaged decks %j, and doesn't say the others are missing",
    async (names, title, detail) => {
      loads([], names)
      await boot(root)

      expect(error.mock.calls).toEqual([[title, { detail }]])
      expect(saveOnClose).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    [
      [{ part: "schedule", count: 1 }],
      "1 saved item couldn't be opened",
      "Left out: 1 from the schedule. Add it again if you need to. A copy of the old file is kept.",
    ],
    [
      [
        { part: "schedule", count: 1 },
        { part: "media library", count: 2 },
      ],
      "3 saved items couldn't be opened",
      "Left out: 1 from the schedule, 2 from the media library. Add them again if you need to. A copy of the old file is kept.",
    ],
  ])("counts the items left out of the lists that loaded, once", async (leftOut, title, detail) => {
    loads([], [], leftOut)
    await boot(root)

    expect(error.mock.calls).toEqual([[title, { detail }]])
  })

  it("says which engine part did not start", async () => {
    await boot(root)
    const failed = engine.mock.calls[0]![0]
    failed("mic", new Error("no listener"))

    expect(error).toHaveBeenCalledWith("Hark's mic did not start", {
      detail: "Error: no listener",
    })
  })
})
