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
