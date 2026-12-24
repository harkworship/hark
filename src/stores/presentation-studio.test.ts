import { beforeEach, describe, expect, it, vi } from "vitest"
import type {
  Presentation,
  ShapeElement,
  SlideBackground,
  SlideElement,
  SlideMaster,
} from "@/types/presentation"
import { PRESENTATION_VERSION } from "@/types/presentation"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { ELEMENTS } from "@/components/studio/slides/templates"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (p: string) => p,
}))

vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

/** A fresh store with a five slide deck open, slide ids s0..s4. */
async function openDeck() {
  const { usePresentationStore } = await import("./presentation-store")
  const s = usePresentationStore.getState()
  s.openNew()
  for (let i = 0; i < 4; i++) usePresentationStore.getState().insertSlide(null)
  const draft = usePresentationStore.getState().draft!
  usePresentationStore.setState({
    draft: { ...draft, slides: draft.slides.map((x, i) => ({ ...x, id: `s${i}` })) },
    activeSlideId: "s0",
    past: [],
    future: [],
  })
  const get = () => usePresentationStore.getState()
  const ids = () => get().draft!.slides.map((x) => x.id)
  return { get, ids, store: usePresentationStore }
}

describe("Studio slide actions with undo and redo", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("moveSlides moves a picked group as one step and undoes back", async () => {
    const { get, ids } = await openDeck()
    get().moveSlides(["s1", "s2"], 2)
    expect(ids()).toEqual(["s0", "s3", "s1", "s2", "s4"])
    expect(get().past).toHaveLength(1)
    get().undo()
    expect(ids()).toEqual(["s0", "s1", "s2", "s3", "s4"])
    get().redo()
    expect(ids()).toEqual(["s0", "s3", "s1", "s2", "s4"])
  })

  it("drops what was undone once a new edit is made", async () => {
    const { get, ids } = await openDeck()
    get().moveSlides(["s1"], 3)
    get().undo()
    expect(get().future).toHaveLength(1)
    get().setSlidesHidden(["s2"], true)
    expect(get().future).toEqual([])
    get().redo()
    expect(ids()).toEqual(["s0", "s1", "s2", "s3", "s4"])
    expect(get().draft!.slides[2].hidden).toBe(true)
  })

  it("moveSlides to the same place takes no undo step", async () => {
    const { get } = await openDeck()
    get().moveSlides(["s1"], 1)
    expect(get().past).toHaveLength(0)
  })

  it("setSlidesHidden hides and shows slides", async () => {
    const { get } = await openDeck()
    get().setSlidesHidden(["s1", "s3"], true)
    expect(
      get()
        .draft!.slides.filter((x) => x.hidden)
        .map((x) => x.id),
    ).toEqual(["s1", "s3"])
    get().setSlidesHidden(["s1"], false)
    expect("hidden" in get().draft!.slides[1]).toBe(false)
    get().undo()
    get().undo()
    expect(get().draft!.slides.some((x) => x.hidden)).toBe(false)
  })

  it("deleteSlides picks a new active slide and always keeps one", async () => {
    const { get, ids } = await openDeck()
    get().setActiveSlide("s2")
    get().deleteSlides(["s2", "s3"])
    expect(ids()).toEqual(["s0", "s1", "s4"])
    expect(get().activeSlideId).toBe("s4")
    get().deleteSlides(["s0", "s1", "s4"])
    expect(ids()).toEqual(["s0", "s1", "s4"])
    get().undo()
    expect(ids()).toHaveLength(5)
  })

  it("deleteSlides at the end of the deck opens the slide that is now last", async () => {
    const { get } = await openDeck()
    get().setActiveSlide("s4")
    get().deleteSlides(["s4"])
    expect(get().activeSlideId).toBe("s3")
    get().setActiveSlide("s2")
    get().deleteSlides(["s1", "s2", "s3"])
    expect(get().activeSlideId).toBe("s0")
  })

  it("duplicateSlides puts each copy after its slide with new element ids", async () => {
    const { get, ids } = await openDeck()
    get().addText()
    const original = get().draft!.slides[0].elements[0].id
    get().duplicateSlides(["s0"])
    expect(ids()).toHaveLength(6)
    const copy = get().draft!.slides[1]
    expect(copy.id).not.toBe("s0")
    expect(copy.elements[0].id).not.toBe(original)
    expect(get().activeSlideId).toBe(copy.id)
  })

  it("replaceSlide swaps content with new ids and keeps the transition", async () => {
    const { get } = await openDeck()
    get().setSlidesTransition(["s0"], DEFAULT_TRANSITION)
    const { textEl } = await import("@/components/studio/slides/templates")
    const content = {
      background: { type: "solid" as const, color: "#123456" },
      elements: [textEl({ id: "keep", text: "Hi", x: 0, y: 0, w: 10, h: 10 })],
    }
    get().replaceSlide("s0", content)
    const s0 = get().draft!.slides[0]
    expect(s0.background.color).toBe("#123456")
    expect(s0.transition?.type).toBe("fade")
    expect(s0.elements).toHaveLength(1)
    expect(s0.elements[0].id).not.toBe("keep")
    get().undo()
    expect(get().draft!.slides[0].background.color).not.toBe("#123456")
  })

  it("setBackgroundOnAll gives every slide the background in one step", async () => {
    const { get } = await openDeck()
    get().setBackgroundOnAll({ type: "solid", color: "#abcdef" })
    expect(get().draft!.slides.every((x) => x.background.color === "#abcdef")).toBe(true)
    expect(get().past).toHaveLength(1)
    get().undo()
    expect(get().draft!.slides.some((x) => x.background.color === "#abcdef")).toBe(false)
  })

  it("setSlidesTransition sets some slides or all of them", async () => {
    const { get } = await openDeck()
    const fade = DEFAULT_TRANSITION
    get().setSlidesTransition(["s1"], fade)
    expect(get().draft!.slides.map((x) => x.transition?.type ?? null)).toEqual([
      null,
      "fade",
      null,
      null,
      null,
    ])
    get().setSlidesTransition(null, { ...fade, type: "zoom" })
    expect(get().draft!.slides.every((x) => x.transition?.type === "zoom")).toBe(true)
    get().undo()
    expect(get().draft!.slides[1].transition?.type).toBe("fade")
  })

  it("commitElements and patchElements are one undo step each", async () => {
    const { get } = await openDeck()
    get().addElements([ELEMENTS[0].make(get().draft!.master.shapeDefaults)])
    const id = get().draft!.slides[0].elements[0].id
    const before = get().past.length
    get().patchElements({ [id]: { x: 777 } })
    expect(get().draft!.slides[0].elements[0].x).toBe(777)
    expect(get().past.length).toBe(before + 1)
    get().undo()
    expect(get().draft!.slides[0].elements[0].x).not.toBe(777)
  })

  it("resizing a path shape stretches its outline, and undo brings the old one back", async () => {
    const { get } = await openDeck()
    const base = ELEMENTS[0].make(get().draft!.master.shapeDefaults)
    const arrow = { ...base, type: "shape", shape: "path", w: 200, h: 100, path: "M0 25 L200 50 Z" }
    get().addElements([arrow as SlideElement])
    const id = get().draft!.slides[0].elements[0].id
    const path = () => (get().draft!.slides[0].elements[0] as ShapeElement).path
    get().patchElements({ [id]: { w: 100, h: 200 } })
    expect(path()).toBe("M0 50 L100 100 Z")
    get().updateElement(id, { w: 50 })
    expect(path()).toBe("M0 50 L50 100 Z")
    get().undo()
    get().undo()
    expect(path()).toBe("M0 25 L200 50 Z")
  })

  it("addElements stacks on top and selects the new items", async () => {
    const { get } = await openDeck()
    get().addElements([ELEMENTS[0].make(get().draft!.master.shapeDefaults)])
    const first = get().draft!.slides[0].elements[0]
    get().addElements([{ ...first, id: "new", zIndex: 0 }])
    const added = get().draft!.slides[0].elements.find((e) => e.id === "new")!
    expect(added.zIndex).toBeGreaterThan(first.zIndex)
    expect(get().selectedIds).toEqual(["new"])
  })

  it("insertSlide adds after the given slide and opens it", async () => {
    const { get, ids } = await openDeck()
    get().insertSlide("s1")
    expect(ids()[2]).toBe(get().activeSlideId)
    expect(ids()).toHaveLength(6)
  })
})

describe("template preview", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("a trial leaves the deck and its history alone until Use", async () => {
    const { get } = await openDeck()
    const { previewTemplate, leaveTemplate, keepTemplate } =
      await import("@/components/studio/slides/template-preview")
    const { TEMPLATES } = await import("@/components/studio/slides/templates")
    const { studioUi } = await import("@/components/studio/slides/studio-ui")
    get().addText()
    const draft = get().draft
    const before = structuredClone(draft!.slides[0].elements)
    const pastLen = get().past.length

    previewTemplate(TEMPLATES[0])
    previewTemplate(TEMPLATES[1])
    expect(get().draft).toBe(draft)
    expect(get().past.length).toBe(pastLen)
    expect(studioUi.get().templatePreview?.name).toBe(TEMPLATES[1].name)

    leaveTemplate()
    expect(studioUi.get().templatePreview).toBeNull()
    expect(get().draft).toBe(draft)
    expect(get().future).toEqual([])

    previewTemplate(TEMPLATES[2])
    keepTemplate()
    expect(studioUi.get().templatePreview).toBeNull()
    expect(get().draft!.slides[0].elements).not.toEqual(before)
    expect(get().past.length).toBe(pastLen + 1)
    get().undo()
    expect(get().draft!.slides[0].elements).toEqual(before)
  })

  it("does nothing in master mode", async () => {
    const { get } = await openDeck()
    const { previewTemplate } = await import("@/components/studio/slides/template-preview")
    const { TEMPLATES } = await import("@/components/studio/slides/templates")
    const { studioUi } = await import("@/components/studio/slides/studio-ui")
    get().setMasterMode(true)
    previewTemplate(TEMPLATES[0])
    expect(studioUi.get().templatePreview).toBeNull()
  })
})

describe("migration", () => {
  const master = (): SlideMaster => ({
    background: { type: "solid", color: "#000000" },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  })

  it("fills in what older decks left out", async () => {
    const { migratePresentation } = await import("@/lib/presentation-migrate")
    const old = {
      id: "p",
      title: 5,
      slides: [
        {
          id: "a",
          hidden: "yes",
          elements: [
            { id: "e1", type: "shape", shape: "rect", x: 10, y: 10, w: 0, h: 50 },
            { id: "e2", type: "image", src: "x", x: 0, y: 0, w: 10, h: 10, opacity: 4, locked: 1 },
            { type: "text" },
            null,
          ],
        },
      ],
    } as unknown as Presentation
    const p = migratePresentation(old, master)
    expect(p.version).toBe(PRESENTATION_VERSION)
    expect(p.title).toBe("Untitled")
    expect(p.master).toEqual(master())
    const slide = p.slides[0]
    expect("hidden" in slide).toBe(false)
    expect(slide.background).toEqual({ type: "solid", color: "#000000" })
    expect(slide.elements.map((e) => e.id)).toEqual(["e1", "e2"])
    const [shape, image] = slide.elements
    expect(shape).toMatchObject({ w: 1, rotation: 0, opacity: 1, zIndex: 1 })
    expect(image).toMatchObject({ opacity: 1, zIndex: 2, fit: "contain" })
    expect("locked" in image).toBe(false)
    // Decks from before decks had a size are 1920x1080.
    expect(p.size).toEqual({ w: 1920, h: 1080 })
  })

  it("keeps a deck's own size", async () => {
    const { migratePresentation } = await import("@/lib/presentation-migrate")
    const { SAMPLE_PRESENTATION } = await import("@/lib/sample-presentation")
    const square = { ...structuredClone(SAMPLE_PRESENTATION), size: { w: 1024, h: 768 } }
    expect(migratePresentation(square, master).size).toEqual({ w: 1024, h: 768 })
  })

  it("keeps a crop inside the picture", async () => {
    const { migrateElement } = await import("@/lib/presentation-migrate")
    const img = {
      id: "i",
      type: "image",
      src: "x",
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      fit: "cover",
      crop: { x: 0.8, y: -1, w: 0.5, h: 0.5 },
    }
    const out = migrateElement(img as never, 0)
    // It slides back inside the picture and keeps its size, as the crop tool does.
    expect(out.type === "image" && out.crop).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 })
    // A crop with no height shows no picture, so it goes.
    const flat = migrateElement({ ...img, crop: { x: 0, y: 0, w: 1, h: 0 } } as never, 0)
    expect(flat.type === "image" && flat.crop).toBeNull()
  })

  it("opens again every crop the crop tool can make", async () => {
    const { migrateElement } = await import("@/lib/presentation-migrate")
    const { applyCrop, clampRect } = await import("@/components/studio/crop")
    // The smallest crop, hard against the right edge of a 1920 px picture.
    const full = { x: 0, y: 0, w: 1920, h: 1080 }
    const rect = clampRect({ x: 1920, y: 0, w: 1, h: 1080 }, full)
    expect(rect).toEqual({ x: 1904, y: 0, w: 16, h: 1080 })
    const { box, crop } = applyCrop(full, rect)
    const img = { id: "i", type: "image", src: "x", ...box, fit: "cover", crop } as never
    const out = migrateElement(img, 0)
    expect(out.type === "image" && out.crop).toEqual(crop)
  })

  it("is safe to run twice", async () => {
    const { migratePresentation } = await import("@/lib/presentation-migrate")
    const { SAMPLE_PRESENTATION } = await import("@/lib/sample-presentation")
    const once = migratePresentation(structuredClone(SAMPLE_PRESENTATION), master)
    expect(migratePresentation(structuredClone(once), master)).toEqual(once)
  })

  it("visibleSlides skips hidden slides, even when all are hidden", async () => {
    const { visibleSlides } = await import("@/lib/presentation-migrate")
    const bg = { type: "solid" as const, color: "#000" }
    const a = { id: "a", background: bg, elements: [] }
    const b = { id: "b", background: bg, elements: [], hidden: true }
    expect(visibleSlides([a, b]).map((x) => x.id)).toEqual(["a"])
    expect(visibleSlides([b])).toEqual([])
  })
})

describe("studio helpers", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("stepZoom walks the zoom steps both ways", async () => {
    const { stepZoom } = await import("@/components/studio/slides/studio-ui")
    expect(stepZoom(0.5, 1)).toBe(0.67)
    expect(stepZoom(0.6, -1)).toBe(0.5)
    expect(stepZoom(2, 1)).toBe(2)
    expect(stepZoom(0.1, -1)).toBe(0.1)
  })

  it("scaleText scales the type and its runs with the box", async () => {
    const { scaleText } = await import("@/components/studio/slides/actions")
    const { textEl } = await import("@/components/studio/slides/templates")
    const el = textEl({
      text: "Hi",
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      fontSize: 60,
      letterSpacing: 2,
      paragraphs: [{ runs: [{ text: "Hi", fontSize: 30 }], fontSize: 30 }],
    })
    const out = scaleText(el, 1.5)
    expect(out.fontSize).toBe(90)
    expect(out.letterSpacing).toBe(3)
    expect(out.paragraphs![0].runs[0].fontSize).toBe(45)
    expect(out.paragraphs![0].fontSize).toBe(45)
    expect(scaleText(el, 0.01).fontSize).toBe(4)
  })

  it("every template builds with the deck's font and fits the slide", async () => {
    const { TEMPLATES, buildTemplate } = await import("@/components/studio/slides/templates")
    const { SLIDE_W, SLIDE_H } = await import("@/types/presentation")
    const m: SlideMaster = {
      background: { type: "solid", color: "#101010" },
      elements: [],
      textDefaults: { fontFamily: "Lora, serif" },
      shapeDefaults: {},
    }
    for (const t of TEMPLATES) {
      const built = buildTemplate(t, m)
      expect(built.background.color).toBe("#101010")
      for (const e of built.elements) {
        if (e.type === "text") expect(e.fontFamily).toBe("Lora, serif")
        expect(e.x).toBeGreaterThanOrEqual(0)
        expect(e.x + e.w).toBeLessThanOrEqual(SLIDE_W)
        expect(e.y + e.h).toBeLessThanOrEqual(SLIDE_H)
      }
    }
  })

  describe("words on a light deck", () => {
    const white = { type: "solid", color: "#ffffff" } as const
    const deck = (m: Partial<SlideMaster>): SlideMaster => ({
      background: white,
      elements: [],
      textDefaults: {},
      shapeDefaults: {},
      ...m,
    })
    const photo = { type: "image", x: 0, y: 0, w: 1920, h: 1080 } as SlideElement
    const load = async () => ({
      ...(await import("@/components/studio/slides/templates")),
      ...(await import("@/lib/readability")),
    })

    it("every template and text style reads on the white deck an imported PowerPoint gets", async () => {
      const { TEMPLATES, TEXT_STYLES, buildTemplate, textStyleEl, colourLuminance, contrastRatio } =
        await load()
      const onWhite = (c: string) => contrastRatio(colourLuminance(c), 1)
      for (const t of TEMPLATES) {
        for (const e of buildTemplate(t, deck({})).elements) {
          if (t.id === "lower-third") continue
          if (e.type === "text") expect(onWhite(e.color), t.name).toBeGreaterThan(4.5)
          if (e.type === "shape") expect(onWhite(e.fill), t.name).toBeGreaterThan(4.5)
        }
      }
      for (const s of TEXT_STYLES) {
        expect(onWhite(textStyleEl(s, deck({})).color), s.label).toBeGreaterThan(4.5)
      }
    })

    it("the lower third keeps white words on its own dark bar", async () => {
      const { TEMPLATES, buildTemplate } = await load()
      const t = TEMPLATES.find((x) => x.id === "lower-third")!
      const colours = (m: SlideMaster) =>
        buildTemplate(t, m).elements.map((e) => (e.type === "text" ? e.color : ""))
      expect(colours(deck({}))).toEqual(["", "#ffffff", "#c9c9c9"])
    })

    it("dark, coloured, photo and video decks keep white words", async () => {
      const { TEMPLATES, buildTemplate } = await load()
      const title = (m: Partial<SlideMaster>) => {
        const e = buildTemplate(TEMPLATES[0], deck(m)).elements[0]
        return e.type === "text" && e.color
      }
      const stops = (a: string, b: string) => ({
        background: {
          type: "gradient" as const,
          color: "#000000",
          gradient: {
            type: "linear" as const,
            angle: 0,
            stops: [
              { color: a, position: 0 },
              { color: b, position: 100 },
            ],
          },
        },
      })
      expect(title({ background: { type: "solid", color: "#1e3a5f" } })).toBe("#ffffff")
      expect(title({ background: { type: "solid", color: "#3b82f6" } })).toBe("#ffffff")
      expect(title({ background: { type: "image", color: "#ffffff" } })).toBe("#ffffff")
      expect(title({ background: { type: "video", color: "#ffffff" } })).toBe("#ffffff")
      expect(title({ elements: [photo] })).toBe("#ffffff")
      expect(title(stops("#1c1917", "#7c2d12"))).toBe("#ffffff")
      expect(title(stops("#fff7e0", "#ffd7a8"))).toBe("#111111")
    })

    it("a text style goes by the slide it lands on, and the theme's colour wins", async () => {
      const { TEXT_STYLES, textStyleEl } = await load()
      const heading = TEXT_STYLES[0]
      const size = { w: 1920, h: 1080 }
      const on = (background: SlideBackground, elements: SlideElement[] = [], m = deck({})) =>
        textStyleEl(heading, m, size, { background, elements }).color
      expect(on(white)).toBe("#111111")
      expect(on({ type: "solid", color: "#000000" })).toBe("#ffffff")
      expect(on({ type: "solid", color: "#101010ff" })).toBe("#ffffff")
      expect(on(white, [photo])).toBe("#ffffff")
      expect(on(white, [], deck({ textDefaults: { color: "#7c2d12" } }))).toBe("#7c2d12")
    })
  })
})

describe("deck-scoped state", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("a deck opened after a theme was applied does not count that theme as applied", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    store.getState().openNew()
    store.getState().saveMasterAsTheme("Easter")
    const id = store.getState().activeThemeId
    expect(id).toBeTruthy()
    store.getState().closeEditor()
    store.getState().openNew()
    expect(store.getState().activeThemeId).toBeNull()
    store.getState().applyTheme(id!)
    expect(store.getState().activeThemeId).toBe(id)
    const deckId = store.getState().items[0]?.id
    store.getState().closeEditor()
    if (deckId) {
      store.getState().openEditor(deckId)
      expect(store.getState().activeThemeId).toBeNull()
    }
  })

  it("undo and redo keep the current deck title", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    const s = store.getState()
    s.openNew()
    s.setTitle("First")
    store.getState().addText()
    store.getState().setTitle("Second")
    store.getState().undo()
    expect(store.getState().draft!.title).toBe("Second")
    expect(store.getState().draft!.slides[0].elements).toHaveLength(0)
    store.getState().redo()
    expect(store.getState().draft!.title).toBe("Second")
    expect(store.getState().draft!.slides[0].elements).toHaveLength(1)
  })

  it("a master background change moves the slides that still match it", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    store.getState().openNew()
    store.getState().insertSlide(null)
    const own = { type: "solid" as const, color: "#00ff00", gradient: null, image: null }
    const [a, b] = store.getState().draft!.slides
    store.getState().setActiveSlide(b.id)
    store.getState().setSlideBackground(own)
    store.getState().setMasterMode(true)
    const next = { ...own, color: "#123456" }
    store.getState().setSlideBackground(next)
    const d = store.getState().draft!
    expect(d.master.background.color).toBe("#123456")
    expect(d.slides.find((x) => x.id === a.id)!.background.color).toBe("#123456")
    expect(d.slides.find((x) => x.id === b.id)!.background.color).toBe("#00ff00")
    store.getState().undo()
    const u = store.getState().draft!
    expect(u.master.background.color).toBe("#000000")
    expect(u.slides.find((x) => x.id === a.id)!.background.color).toBe("#000000")
  })
})

describe("theme designer sample slide", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("the sample slide follows the master background", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    store.getState().openThemeDesigner()
    const bg = { type: "solid" as const, color: "#abcdef", gradient: null, image: null }
    store.getState().setSlideBackground(bg)
    const d = store.getState().draft!
    expect(d.master.background.color).toBe("#abcdef")
    expect(d.slides[0].background.color).toBe("#abcdef")
  })
})

describe("undo history without clones", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("every undo step still holds the deck as it was, and an edit leaves other slides as the same objects", async () => {
    const { get } = await openDeck()
    const before = get().draft!
    get().setSlidesTransition(["s1"], { ...DEFAULT_TRANSITION, durationMs: 777 })
    const after = get().draft!
    expect(after.slides[2]).toBe(before.slides[2])
    expect(after.slides[1]).not.toBe(before.slides[1])
    expect(before.slides[1].transition?.durationMs).not.toBe(777)
    get().undo()
    expect(get().draft!.slides[1].transition?.durationMs).not.toBe(777)
    get().redo()
    expect(get().draft!.slides[1].transition?.durationMs).toBe(777)
  })
})

describe("what lands on the slide when something is added", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  const middle = (el: SlideElement) => ({ x: el.x + el.w / 2, y: el.y + el.h / 2 })
  const CENTRE = { x: 960, y: 540 }

  it("puts new words upright and plain in the middle, in front of the rest", async () => {
    const { get } = await openDeck()
    get().addImage("photo.png", 1920, 1080)
    get().addText()
    const [photo, words] = get().draft!.slides[0].elements
    expect(words).toMatchObject({
      type: "text",
      italic: false,
      underline: false,
      align: "center",
      vAlign: "middle",
    })
    expect(middle(words)).toEqual(CENTRE)
    expect(words.zIndex).toBeGreaterThan(photo.zIndex)
    expect(get().selectedIds).toEqual([words.id])
  })

  it.each([
    ["wide", 4000, 2000],
    ["tall", 2000, 4000],
  ])("fits a big %s picture on the slide in its own shape", async (_, w, h) => {
    const { get } = await openDeck()
    get().addImage("photo.png", w, h)
    const [photo] = get().draft!.slides[0].elements
    expect(photo.w / photo.h).toBeCloseTo(w / h, 2)
    expect(photo.w).toBeLessThan(1920)
    expect(photo.h).toBeLessThan(1080)
    expect(middle(photo)).toEqual(CENTRE)
  })

  it("keeps a small picture at its own size, so it never blurs", async () => {
    const { get } = await openDeck()
    get().addImage("logo.png", 300, 200)
    expect(get().draft!.slides[0].elements).toMatchObject([{ w: 300, h: 200 }])
  })

  it("gives a picture whose size isn't known a place it can be seen and picked", async () => {
    const { get } = await openDeck()
    get().addImage("drawing.svg", 0, 0)
    const [drawing] = get().draft!.slides[0].elements
    expect(Math.min(drawing.w, drawing.h)).toBeGreaterThan(100)
    expect(middle(drawing)).toEqual(CENTRE)
  })

  it("plays a new video silently and over again, in a wide box in the middle", async () => {
    const { get } = await openDeck()
    get().addVideo("asset://clip.mp4", "/media/clip.mp4")
    const [clip] = get().draft!.slides[0].elements
    expect(clip).toMatchObject({ type: "video", path: "/media/clip.mp4", mute: true, loop: true })
    expect(clip.w / clip.h).toBeCloseTo(16 / 9, 2)
    expect(middle(clip)).toEqual(CENTRE)
  })
})

describe("applying a deck theme", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("keeps the background of a slide that has its own", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    const { BUILTIN_PRESENTATION_THEMES } = await import("@/lib/builtin-presentation-themes")
    const theme = BUILTIN_PRESENTATION_THEMES[1]
    store.getState().openNew()
    store.getState().insertSlide(null)
    const own = { type: "solid" as const, color: "#00ff00", gradient: null, image: null }
    const [a, b] = store.getState().draft!.slides
    store.getState().setActiveSlide(b.id)
    store.getState().setSlideBackground(own)
    const before = store.getState().draft!.master.background
    store.getState().applyTheme(theme.id)
    const d = store.getState().draft!
    expect(d.slides.find((x) => x.id === b.id)!.background).toEqual(own)
    // The slide that followed the master follows the theme.
    expect(before).not.toEqual(theme.master.background)
    expect(d.slides.find((x) => x.id === a.id)!.background).toEqual(theme.master.background)
  })

  it("changes nothing when the theme is gone or no deck is open", async () => {
    const { get } = await openDeck()
    const open = get().draft
    get().applyTheme("deleted-theme")
    expect(get().draft).toBe(open)
    expect(get().activeThemeId).toBeNull()
    // Nothing happened, so there is nothing to undo.
    expect(get().past).toEqual([])

    get().closeEditor()
    get().applyTheme(get().themes[0].id)
    expect(get().draft).toBeNull()
    expect(get().activeThemeId).toBeNull()
  })

  it("never writes a deck's look over one of Hark's own themes", async () => {
    const { get } = await openDeck()
    const own = get().themes.find((t) => t.builtin)!
    const looked = structuredClone(own)
    get().applyTheme(own.id)
    get().setMasterMode(true)
    get().setSlideBackground({ type: "solid", color: "#123456", gradient: null, image: null })
    get().overwriteTheme(own.id)
    expect(get().themes.find((t) => t.id === own.id)).toEqual(looked)
  })

  it("undo and redo bring back the theme that was applied with the master", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    const { BUILTIN_PRESENTATION_THEMES } = await import("@/lib/builtin-presentation-themes")
    const [x, y] = BUILTIN_PRESENTATION_THEMES
    store.getState().openNew()
    store.getState().applyTheme(x.id)
    store.getState().applyTheme(y.id)
    expect(store.getState().activeThemeId).toBe(y.id)
    store.getState().undo()
    expect(store.getState().activeThemeId).toBe(x.id)
    store.getState().undo()
    expect(store.getState().activeThemeId).toBeNull()
    store.getState().redo()
    expect(store.getState().activeThemeId).toBe(x.id)
    store.getState().redo()
    expect(store.getState().activeThemeId).toBe(y.id)
  })

  it("a theme saved or updated from a 4:3 deck keeps the middle in the middle on a wide one", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    const { textEl } = await import("@/components/studio/slides/templates")
    const get = () => store.getState()
    const place = (el: { x: number; y: number; w: number; h: number }) =>
      get().replaceMaster((m) => ({ ...m, elements: [textEl({ text: "Grace", ...el })] }))
    const onWide = (id: string) => {
      get().openNew()
      get().applyTheme(id)
      return get().draft!.master.elements[0]
    }
    const square = () => {
      get().openNew()
      get().setDeckSize({ w: 1440, h: 1080 })
    }
    square()
    place({ x: 620, y: 490, w: 200, h: 100 })
    get().saveMasterAsTheme("Square")
    const id = get().activeThemeId!
    expect(onWide(id)).toMatchObject({ x: 860, y: 490, w: 200, h: 100 })
    square()
    place({ x: 520, y: 440, w: 400, h: 200 })
    get().overwriteTheme(id)
    expect(onWide(id)).toMatchObject({ x: 760, y: 440, w: 400, h: 200 })
  })

  it("Update theme after an undo does not touch the theme that was applied", async () => {
    const { usePresentationStore: store } = await import("./presentation-store")
    const get = () => store.getState()
    get().openNew()
    get().saveMasterAsTheme("A")
    const a = get().activeThemeId!
    get().setMasterMode(true)
    get().setSlideBackground({ type: "solid", color: "#123456", gradient: null, image: null })
    get().saveMasterAsTheme("B")
    const b = get().activeThemeId!
    const aMaster = structuredClone(get().themes.find((t) => t.id === a)!.master)
    get().applyTheme(a)
    get().undo()
    // The master is B's again, so the applied theme is B and Update theme writes to B.
    expect(get().activeThemeId).toBe(b)
    get().overwriteTheme(get().activeThemeId!)
    expect(get().themes.find((t) => t.id === a)!.master).toEqual(aMaster)
  })
})
