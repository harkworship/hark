import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (p: string) => p,
}))

vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({
    get: vi.fn(),
    set: vi.fn(),
    save: vi.fn(),
  }),
}))

describe("presentation store master defaults + slide background", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("updateMasterTextDefaults / updateMasterShapeDefaults merge into the master", async () => {
    const { usePresentationStore } = await import("./presentation-store")
    const s = usePresentationStore.getState()
    s.openThemeDesigner()

    s.updateMasterTextDefaults({ fontSize: 96, color: "#ff0000" })
    s.updateMasterTextDefaults({ align: "left" }) // merge, don't replace
    expect(usePresentationStore.getState().draft!.master.textDefaults).toMatchObject({
      fontSize: 96,
      color: "#ff0000",
      align: "left",
    })

    s.updateMasterShapeDefaults({ fill: "#123456", radius: 40 })
    expect(usePresentationStore.getState().draft!.master.shapeDefaults).toMatchObject({
      fill: "#123456",
      radius: 40,
    })
  })

  it("new text/shape elements inherit the master defaults", async () => {
    const { usePresentationStore } = await import("./presentation-store")
    const s = usePresentationStore.getState()
    s.openThemeDesigner()
    s.updateMasterTextDefaults({ fontSize: 50 })
    s.updateMasterShapeDefaults({ fill: "#abcdef" })
    s.addText()
    s.addShape("rect")

    const els = usePresentationStore.getState().draft!.master.elements
    const text = els.find((e) => e.type === "text")!
    const shape = els.find((e) => e.type === "shape")!
    expect(text.type === "text" && text.fontSize).toBe(50)
    expect(shape.type === "shape" && shape.fill).toBe("#abcdef")
  })

  it("resetSlideBackgroundToMaster copies the master background onto the active slide", async () => {
    const { usePresentationStore } = await import("./presentation-store")
    const s = usePresentationStore.getState()
    s.openNew() // a normal deck: masterMode off, one active slide

    const slideId = usePresentationStore.getState().activeSlideId!
    // Override only the slide's background…
    usePresentationStore.getState().updateSlideBackgroundNested("type", "solid")
    usePresentationStore.getState().updateSlideBackgroundNested("color", "#ff00ff")
    const overridden = usePresentationStore.getState().draft!.slides.find((x) => x.id === slideId)!
    expect(overridden.background.color).toBe("#ff00ff")

    // …then re-inherit the master.
    usePresentationStore.getState().resetSlideBackgroundToMaster()
    const slide = usePresentationStore.getState().draft!.slides.find((x) => x.id === slideId)!
    const master = usePresentationStore.getState().draft!.master.background
    expect(slide.background).toEqual(master)
  })
})

describe("a deck library that failed to load", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("is never written by a flush, so the file keeps its saved copy", async () => {
    const set = vi.fn()
    const save = vi.fn()
    const { load } = await import("@tauri-apps/plugin-store")
    vi.mocked(load).mockResolvedValue({
      get: vi.fn().mockRejectedValue(new Error("unreadable")),
      set,
      save,
    } as never)
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")

    await expect(hydratePresentations()).rejects.toThrow("unreadable")
    // The defaults in memory are not the file's decks.
    usePresentationStore.getState().openNew()
    usePresentationStore.getState().saveEditor()

    // The flush says nothing was saved, so Done and a quit can ask.
    expect(await flushPresentations()).toBe(false)
    expect(set).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it("answers a flush with false when the library was never loaded", async () => {
    const set = vi.fn()
    const save = vi.fn()
    const { load } = await import("@tauri-apps/plugin-store")
    vi.mocked(load).mockResolvedValue({ get: vi.fn(), set, save } as never)
    const { flushPresentations, usePresentationStore } = await import("./presentation-store")
    usePresentationStore.getState().openNew()
    usePresentationStore.getState().saveEditor()

    // Nothing is known about the file, so the flush must not say it is saved.
    expect(await flushPresentations()).toBe(false)
    expect(set).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
})

describe("a themes file that failed to load", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("answers a themes flush with false and leaves the file alone", async () => {
    const set = vi.fn()
    const save = vi.fn()
    const { load } = await import("@tauri-apps/plugin-store")
    vi.mocked(load).mockResolvedValue({
      get: vi.fn(async (k: string) => (k === "customThemes" ? [{ nope: true }] : undefined)),
      set,
      save,
    } as never)
    const { hydratePresentationThemes, flushPresentationThemes, usePresentationStore } =
      await import("./presentation-store")

    await expect(hydratePresentationThemes()).rejects.toThrow("not a valid theme")
    // A theme saved in the Studio is in memory only. The file still holds the operator's own.
    const s = usePresentationStore.getState()
    s.openThemeDesigner()
    s.saveThemeDesigner()
    expect(usePresentationStore.getState().themes.some((t) => !t.builtin)).toBe(true)

    // So Done says it was not saved, and nothing is written over the file.
    expect(await flushPresentationThemes()).toBe(false)
    expect(set).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
})

describe("a saved deck whose master lacks newer fields", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("loads with the master defaults filled in, with or without a master", async () => {
    const slide = { id: "s1", background: { type: "solid", color: "#000000" }, elements: [] }
    const old = {
      id: "old",
      title: "Old deck",
      size: { w: 1920, h: 1080 },
      slides: [slide],
      createdAt: 0,
      updatedAt: 0,
    }
    const saved = [
      {
        ...old,
        id: "a",
        master: { background: { type: "solid", color: "#111111" }, elements: [] },
      },
      { ...old, id: "b" },
    ]
    const { load } = await import("@tauri-apps/plugin-store")
    vi.mocked(load).mockResolvedValue({
      get: vi.fn(async (key: string) => (key === "items" ? saved : undefined)),
      set: vi.fn(),
      save: vi.fn(),
    } as never)
    const { hydratePresentations, usePresentationStore } = await import("./presentation-store")
    await hydratePresentations()

    const items = usePresentationStore.getState().items
    const a = items.find((p) => p.id === "a")!
    // The migration fills what withMasterDefaults would, so the load needs
    // no second pass for it.
    expect(a.master.background).toMatchObject({ color: "#111111" })
    expect(a.master.textDefaults).toEqual({})
    expect(a.master.shapeDefaults).toEqual({})
    const b = items.find((p) => p.id === "b")!
    expect(b.master.textDefaults).toBeDefined()
    expect(b.master.shapeDefaults).toBeDefined()
  })
})
