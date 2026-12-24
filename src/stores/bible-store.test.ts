import { beforeEach, describe, expect, it, vi } from "vitest"

const mockGet = vi.fn()
const mockSet = vi.fn()
const mockSave = vi.fn()
const mockLoad = vi.fn()
const mockInvoke = vi.fn()

vi.mock("@tauri-apps/plugin-store", () => ({
  load: (...args: unknown[]) => mockLoad(...args),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

describe("bible store persistence", () => {
  beforeEach(async () => {
    mockGet.mockReset()
    mockSet.mockReset()
    mockSave.mockReset()
    mockLoad.mockReset()
    mockInvoke.mockReset()
    mockLoad.mockResolvedValue({
      get: mockGet,
      set: mockSet,
      save: mockSave,
    })
    mockInvoke.mockImplementation((_cmd: string, args?: { translationId?: number }) =>
      Promise.resolve({ translation_id: args?.translationId ?? 1, revision: 1 }),
    )
    vi.resetModules()
  })

  describe("hydrateBibleStore", () => {
    it("loads from bible.json and sets stored translation in Zustand", async () => {
      mockGet.mockResolvedValue(5)
      const { hydrateBibleStore, useBibleStore } = await import("./bible-store")

      await hydrateBibleStore()

      expect(mockLoad).toHaveBeenCalledWith("bible.json", { autoSave: false, defaults: {} })
      expect(mockGet).toHaveBeenCalledWith("activeTranslationId")
      expect(useBibleStore.getState().activeTranslationId).toBe(5)
    })

    it("invokes set_active_translation with the hydrated value", async () => {
      mockGet.mockResolvedValue(5)
      const { hydrateBibleStore } = await import("./bible-store")

      await hydrateBibleStore()

      expect(mockInvoke).toHaveBeenCalledWith("set_active_translation", {
        translationId: 5,
      })
    })

    it("leaves default (1) when stored value is null and still pushes to Rust", async () => {
      mockGet.mockResolvedValue(null)
      const { hydrateBibleStore, useBibleStore } = await import("./bible-store")

      await hydrateBibleStore()

      expect(useBibleStore.getState().activeTranslationId).toBe(1)
      expect(mockInvoke).toHaveBeenCalledWith("set_active_translation", {
        translationId: 1,
      })
    })

    it("leaves default (1) when stored value is undefined and still pushes to Rust", async () => {
      mockGet.mockResolvedValue(undefined)
      const { hydrateBibleStore, useBibleStore } = await import("./bible-store")

      await hydrateBibleStore()

      expect(useBibleStore.getState().activeTranslationId).toBe(1)
      expect(mockInvoke).toHaveBeenCalledWith("set_active_translation", {
        translationId: 1,
      })
    })

    it("stays on Rust's Bible when the saved one was removed", async () => {
      mockGet.mockResolvedValue(1001)
      mockInvoke.mockImplementation((cmd: string, args?: { translationId?: number }) => {
        if (cmd === "get_active_translation") return Promise.resolve(1)
        if (args?.translationId === 1001) return Promise.reject("Translation ID 1001 not found")
        return Promise.resolve({ translation_id: args?.translationId, revision: 2 })
      })
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const { hydrateBibleStore, useBibleStore } = await import("./bible-store")

      await hydrateBibleStore()

      expect(useBibleStore.getState().activeTranslationId).toBe(1)
    })

    it("never shows the saved Bible before Rust has it", async () => {
      mockGet.mockResolvedValue(1001)
      let seen: number | undefined
      const { hydrateBibleStore, useBibleStore } = await import("./bible-store")
      mockInvoke.mockImplementation((cmd: string, args?: { translationId?: number }) => {
        seen ??= useBibleStore.getState().activeTranslationId
        if (cmd === "get_active_translation") return Promise.resolve(1)
        if (args?.translationId === 1001) return Promise.reject("Translation ID 1001 not found")
        return Promise.resolve({ translation_id: args?.translationId, revision: 2 })
      })
      vi.spyOn(console, "warn").mockImplementation(() => {})

      await hydrateBibleStore()

      expect(seen).toBe(1)
    })

    it("rejects when the saved translation cannot load, so startup can report it", async () => {
      mockLoad.mockRejectedValue(new Error("store not available"))
      const { hydrateBibleStore, useBibleStore } = await import("./bible-store")

      await expect(hydrateBibleStore()).rejects.toThrow("store not available")
      expect(useBibleStore.getState().activeTranslationId).toBe(1)
    })
  })

  describe("initBiblePersistence", () => {
    it("tells the operator when saving the translation could not start", async () => {
      mockLoad.mockRejectedValue(new Error("no store"))
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
      const { initBiblePersistence } = await import("./bible-store")
      await initBiblePersistence()

      const { island } = await import("@/engine/island")
      expect(island.get().errors).toEqual([
        expect.objectContaining({ title: "Hark could not start saving the Bible translation" }),
      ])
      errorSpy.mockRestore()
    })

    it("writes to bible.json when activeTranslationId changes", async () => {
      vi.useFakeTimers()
      const { initBiblePersistence, useBibleStore } = await import("./bible-store")

      await initBiblePersistence()
      useBibleStore.setState({ activeTranslationId: 3 })

      await vi.advanceTimersByTimeAsync(500)

      expect(mockSet).toHaveBeenCalledWith("activeTranslationId", 3)
      expect(mockSave).toHaveBeenCalled()
      vi.useRealTimers()
    })

    it("debounces rapid changes and only persists the last value", async () => {
      vi.useFakeTimers()
      const { initBiblePersistence, useBibleStore } = await import("./bible-store")

      await initBiblePersistence()
      useBibleStore.setState({ activeTranslationId: 2 })
      await vi.advanceTimersByTimeAsync(200)
      useBibleStore.setState({ activeTranslationId: 3 })
      await vi.advanceTimersByTimeAsync(200)
      useBibleStore.setState({ activeTranslationId: 4 })
      await vi.advanceTimersByTimeAsync(500)

      expect(mockSet).toHaveBeenCalledTimes(1)
      expect(mockSet).toHaveBeenCalledWith("activeTranslationId", 4)
      vi.useRealTimers()
    })

    // Vitest fails the run on an unhandled rejection, so this also covers that.
    it("reports a failed save instead of leaving the rejection unhandled", async () => {
      vi.useFakeTimers()
      mockSave.mockRejectedValue(new Error("disk full"))
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        const { initBiblePersistence, useBibleStore } = await import("./bible-store")
        await initBiblePersistence()
        useBibleStore.setState({ activeTranslationId: 3 })
        await vi.advanceTimersByTimeAsync(500)
        vi.useRealTimers()
        await new Promise((r) => setTimeout(r, 0))

        const { island } = await import("@/engine/island")
        expect(island.get().errors).toEqual([
          expect.objectContaining({
            title: "Could not save the Bible translation",
            id: "save-failed:bible.json",
          }),
        ])
      } finally {
        errorSpy.mockRestore()
        vi.useRealTimers()
      }
    })

    it("handles store load failure gracefully without throwing", async () => {
      mockLoad.mockRejectedValue(new Error("disk error"))
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
      const { initBiblePersistence } = await import("./bible-store")

      await initBiblePersistence()

      expect(errorSpy).toHaveBeenCalledWith(
        "[bible] Failed to init persistence subscription",
        expect.any(Error),
      )
      errorSpy.mockRestore()
    })
  })
})
