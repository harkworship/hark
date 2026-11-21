// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { order, stopAll, load, saveOnClose, translations, engine, error, render } = vi.hoisted(
  () => {
    const order: string[] = []
    return {
      order,
      stopAll: vi.fn(() => {
        order.push("stopAll")
        return Promise.resolve()
      }),
      load: vi.fn((): Promise<string[]> => {
        order.push("load")
        return Promise.resolve([])
      }),
      saveOnClose: vi.fn(() => Promise.resolve()),
      translations: vi.fn(() => Promise.resolve()),
      engine: vi.fn((failed: (part: string, e: unknown) => void) => {
        order.push("engine")
        void failed
        return () => {}
      }),
      error: vi.fn(),
      render: vi.fn(() => order.push("render")),
    }
  },
)

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }))
vi.mock("@/App", () => ({ default: () => null }))
vi.mock("@/components/crash-card", () => ({ CrashCard: () => null }))
vi.mock("@/components/error-boundary", () => ({
  ErrorBoundary: ({ children }: { children: unknown }) => children,
}))
vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock("@/hooks/use-bible", () => ({ bibleActions: { loadTranslations: translations } }))
vi.mock("@/engine", () => ({ startEngine: engine }))
vi.mock("@/engine/notify", () => ({ notify: { error } }))
vi.mock("@/engine/transcription", () => ({ transcription: { stopAll } }))
vi.mock("@/lib/save-on-close", () => ({ saveOnClose }))
vi.mock("@/lib/startup", () => ({ loadSavedData: load, PRESENTATIONS: "presentations" }))

import type { Root } from "react-dom/client"
import { boot } from "./boot"

const root = { render, unmount: vi.fn() } as unknown as Root

beforeEach(() => {
  order.length = 0
  vi.clearAllMocks()
  load.mockImplementation(() => {
    order.push("load")
    return Promise.resolve([])
  })
  vi.spyOn(console, "error").mockImplementation(() => {})
})

/** The next load reports these parts as not loaded. */
function loads(failed: string[]) {
  load.mockImplementationOnce(() => {
    order.push("load")
    return Promise.resolve(failed)
  })
}

describe("boot", () => {
  it("stops the old session, loads saved data, renders, then starts the engine", async () => {
    await boot(root)

    expect(order).toEqual(["stopAll", "load", "render", "engine"])
    expect(saveOnClose).toHaveBeenCalledTimes(1)
    expect(translations).toHaveBeenCalledTimes(1)
    expect(error).not.toHaveBeenCalled()
  })

  it("still renders when loading rejects, says so, and sets up no save on close", async () => {
    load.mockImplementation(() => {
      order.push("load")
      return Promise.reject(new Error("disk"))
    })
    await boot(root)

    expect(order).toEqual(["stopAll", "load", "render", "engine"])
    expect(error).toHaveBeenCalledWith("Hark did not finish loading saved data")
    expect(saveOnClose).not.toHaveBeenCalled()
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

  describe("when the stop at boot hangs", () => {
    afterEach(() => vi.useRealTimers())

    it("loads and renders after 5 seconds and says the stop was not confirmed", async () => {
      vi.useFakeTimers()
      stopAll.mockImplementationOnce(() => {
        order.push("stopAll")
        return new Promise<void>(() => {})
      })
      const booted = boot(root)
      await vi.advanceTimersByTimeAsync(4999)
      expect(order).toEqual(["stopAll"])

      await vi.advanceTimersByTimeAsync(1)
      await booted

      expect(order).toEqual(["stopAll", "load", "render", "engine"])
      expect(error).toHaveBeenCalledTimes(1)
      expect(error).toHaveBeenCalledWith("Hark could not confirm that listening stopped")
    })

    it("says nothing when the stop answers in time", async () => {
      vi.useFakeTimers()
      await boot(root)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(error).not.toHaveBeenCalled()
    })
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

  it("sets up no save on close when the presentations library did not load", async () => {
    loads(["presentations"])
    await boot(root)

    expect(saveOnClose).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith(
      "Some saved data did not load",
      expect.objectContaining({ detail: expect.stringContaining("Not loaded: presentations.") }),
    )
    expect(order).toEqual(["stopAll", "load", "render", "engine"])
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
