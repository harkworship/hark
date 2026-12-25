import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { ELEMENTS } from "@/components/studio/slides/templates"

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
    s.addElements([ELEMENTS[0].make(usePresentationStore.getState().draft!.master.shapeDefaults)])

    const els = usePresentationStore.getState().draft!.master.elements
    const text = els.find((e) => e.type === "text")!
    const shape = els.find((e) => e.type === "shape")!
    expect(text.type === "text" && text.fontSize).toBe(50)
    expect(shape.type === "shape" && shape.fill).toBe("#abcdef")
  })
})

function deckOf(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Deck ${id}`,
    size: { w: 1920, h: 1080 },
    master: {
      background: { type: "solid", color: "#000000", gradient: null, image: null },
      elements: [],
      textDefaults: {},
      shapeDefaults: {},
    },
    slides: [
      {
        id: `${id}-s1`,
        background: { type: "solid", color: "#111111", gradient: null, image: null },
        elements: [],
      },
    ],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }
}

interface WriteCall {
  saves: { id: string; json: string }[]
  deletes: string[]
  order: string[]
}

/** A stand-in for the deck commands: what `decks_open` returns and what `decks_write` receives. */
async function fakeDecks(opened: {
  decks: unknown[]
  skipped?: { id: string; title: string | null }[]
  moved?: number
}) {
  const { invoke } = await import("@tauri-apps/api/core")
  const writes: WriteCall[] = []
  let failIds: string[] = []
  let indexError: string | null = null
  vi.mocked(invoke).mockImplementation((async (cmd: string, args?: unknown) => {
    if (cmd === "decks_open") {
      return {
        decks: opened.decks.map((d) => JSON.stringify(d)),
        skipped: opened.skipped ?? [],
        moved: opened.moved ?? 0,
      }
    }
    if (cmd === "decks_write") {
      const call = args as WriteCall
      writes.push(call)
      return {
        failed: [...call.saves.map((x) => x.id), ...call.deletes]
          .filter((id) => failIds.includes(id))
          .map((id) => ({ id, error: "disk full" })),
        indexError,
      }
    }
    return undefined
  }) as never)
  return {
    writes,
    failWith: (ids: string[]) => (failIds = ids),
    /** Decks save, but the list that names and orders them doesn't. */
    failIndexWith: (error: string | null) => (indexError = error),
  }
}

describe("a deck library that failed to load", () => {
  beforeEach(async () => {
    vi.resetModules()
    // The mock outlives the reset, with every write the other tests made.
    const { invoke } = await import("@tauri-apps/api/core")
    vi.mocked(invoke).mockReset()
  })

  it("is never written by a flush, so the disk keeps its saved copy", async () => {
    const { invoke } = await import("@tauri-apps/api/core")
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === "decks_open") throw new Error("unreadable")
      return undefined
    }) as never)
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")

    await expect(hydratePresentations()).rejects.toThrow("unreadable")
    // The defaults in memory are not the disk's decks.
    usePresentationStore.getState().openNew()
    usePresentationStore.getState().saveEditor()

    // The flush says nothing was saved, so Done and a quit can ask.
    expect(await flushPresentations()).toBe(false)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "decks_write")).toBe(false)
  })

  it("answers a flush with false when the library was never loaded", async () => {
    const { invoke } = await import("@tauri-apps/api/core")
    const { flushPresentations, usePresentationStore } = await import("./presentation-store")
    usePresentationStore.getState().openNew()
    usePresentationStore.getState().saveEditor()

    expect(await flushPresentations()).toBe(false)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "decks_write")).toBe(false)
  })
})

describe("saving the deck library", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("writes only the decks that changed, and keeps the order", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a"), deckOf("b"), deckOf("c")] })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()

    // Nothing changed since the load, so nothing is written.
    expect(await flushPresentations()).toBe(true)
    expect(disk.writes).toHaveLength(0)

    usePresentationStore.setState((st) => ({
      items: st.items.map((p) => (p.id === "b" ? { ...p, title: "Renamed" } : p)),
    }))
    expect(await flushPresentations()).toBe(true)
    expect(disk.writes).toHaveLength(1)
    expect(disk.writes[0].saves.map((x) => x.id)).toEqual(["b"])
    expect(JSON.parse(disk.writes[0].saves[0].json).title).toBe("Renamed")
    expect(disk.writes[0].deletes).toEqual([])
    expect(disk.writes[0].order.slice(0, 3)).toEqual(["a", "b", "c"])

    // Written once, so a second flush has nothing left to do.
    expect(await flushPresentations()).toBe(true)
    expect(disk.writes).toHaveLength(1)
  })

  it("waits for a pause in the edits, then writes them once", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a")] })
    const { hydratePresentations, usePresentationStore } = await import("./presentation-store")
    await hydratePresentations()
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())

    for (const title of ["S", "Su", "Sun", "Sund", "Sunda", "Sunday"]) {
      usePresentationStore.setState((st) => ({
        items: st.items.map((p) => (p.id === "a" ? { ...p, title } : p)),
      }))
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(disk.writes).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1000)
    expect(disk.writes).toHaveLength(1)
    expect(JSON.parse(disk.writes[0].saves[0].json).title).toBe("Sunday")
  })

  it("turns only the slides that changed into text while the Studio is open", async () => {
    const slides = ["s1", "s2", "s3"].map((id) => ({ ...deckOf("a").slides[0], id }))
    const disk = await fakeDecks({ decks: [deckOf("a", { slides })] })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()
    const ps = usePresentationStore.getState
    ps().openEditor("a")
    const turned: string[] = []
    for (const s of ps().draft!.slides)
      Object.defineProperty(s, "toJSON", { value: () => (turned.push(s.id), { ...s }) })
    const save = async (slideId: string, color: string) => {
      ps().setActiveSlide(slideId)
      ps().setSlideBackground({ type: "solid", color })
      ps().saveEditor()
      turned.length = 0
      expect(await flushPresentations()).toBe(true)
      const again = [...turned]
      const { json } = disk.writes.at(-1)!.saves[0]
      expect(json).toBe(JSON.stringify(ps().items.find((p) => p.id === "a")))
      return again
    }
    expect(await save("s1", "#222222")).toEqual(["s2", "s3"])
    expect(await save("s1", "#333333")).toEqual([])
    expect(await save("s2", "#444444")).toEqual([])

    // The text is let go with the Studio, so a later save starts over.
    ps().closeEditor()
    usePresentationStore.setState((st) => ({
      items: st.items.map((p) => (p.id === "a" ? { ...p, title: "Renamed" } : p)),
    }))
    turned.length = 0
    expect(await flushPresentations()).toBe(true)
    expect(turned).toEqual(["s3"])
  })

  it("tries a delete that failed again on the next save", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a"), deckOf("b")] })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()

    disk.failWith(["b"])
    usePresentationStore.setState((st) => ({ items: st.items.filter((p) => p.id !== "b") }))
    expect(await flushPresentations()).toBe(false)
    disk.failWith([])
    expect(await flushPresentations()).toBe(true)
    expect(disk.writes.map((w) => w.deletes)).toEqual([["b"], ["b"]])
  })

  it("sends a delete for a deck that is gone, and a reorder without rewriting decks", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a"), deckOf("b"), deckOf("c")] })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()

    usePresentationStore.setState((st) => ({ items: st.items.filter((p) => p.id !== "b") }))
    await flushPresentations()
    expect(disk.writes[0].deletes).toEqual(["b"])
    expect(disk.writes[0].saves).toEqual([])

    usePresentationStore.setState((st) => ({ items: [...st.items].reverse() }))
    await flushPresentations()
    expect(disk.writes[1].saves).toEqual([])
    expect(disk.writes[1].order[0]).not.toBe("a")
  })

  it("answers a flush with whether the latest state reached the disk, and retries a failed deck", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a"), deckOf("b")] })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()
    const { notify } = await import("@/engine/notify")
    const error = vi.spyOn(notify, "error").mockImplementation(() => undefined as never)
    vi.spyOn(console, "error").mockImplementation(() => {})

    disk.failWith(["a"])
    usePresentationStore.setState((st) => ({
      items: st.items.map((p) => ({ ...p, title: `${p.title}!` })),
    }))
    expect(await flushPresentations()).toBe(false)
    expect(error).toHaveBeenCalledWith(
      "Could not save the presentations",
      expect.objectContaining({ id: "save-failed:decks" }),
    )

    // Only the deck that failed goes again.
    disk.failWith([])
    expect(await flushPresentations()).toBe(true)
    const last = disk.writes[disk.writes.length - 1]
    expect(last.saves.map((x) => x.id)).toEqual(["a"])
  })

  it("says how many of the edited and deleted decks did not reach the disk, and why", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a"), deckOf("b"), deckOf("c"), deckOf("d")] })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()
    const { island } = await import("@/engine/island")
    vi.spyOn(console, "error").mockImplementation(() => {})

    // One deck edited, two deleted, and one of those deletes fails.
    disk.failWith(["c"])
    usePresentationStore.setState((st) => ({
      items: st.items
        .filter((p) => p.id !== "b" && p.id !== "c")
        .map((p) => (p.id === "a" ? { ...p, title: "Edited" } : p)),
    }))
    expect(await flushPresentations()).toBe(false)
    expect(island.get().errors).toMatchObject([
      {
        title: "Could not save the presentations",
        detail: expect.stringContaining("1 of 3 presentations could not be written (disk full)"),
      },
    ])
  })

  it("says so when the list of decks can't be written, and writes it again on the next save", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a"), deckOf("b"), deckOf("c")] })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()
    const { island } = await import("@/engine/island")
    vi.spyOn(console, "error").mockImplementation(() => {})

    disk.failIndexWith("disk full")
    usePresentationStore.setState((st) => ({
      items: st.items
        .filter((p) => p.id !== "b")
        .map((p) => (p.id === "a" ? { ...p, title: "Edited" } : p))
        .reverse(),
    }))
    expect(await flushPresentations()).toBe(false)
    expect(island.get().errors).toMatchObject([
      { title: "Could not save the presentations", detail: expect.stringContaining("disk full") },
    ])

    disk.failIndexWith(null)
    expect(await flushPresentations()).toBe(true)
    // The decks themselves were written, so only the list goes again.
    const order = usePresentationStore.getState().items.map((p) => p.id)
    expect(disk.writes).toHaveLength(2)
    expect(disk.writes[1]).toEqual({ saves: [], deletes: [], order })
  })

  it("never writes or deletes a deck that did not load, and reports it", async () => {
    const disk = await fakeDecks({
      decks: [deckOf("a"), { id: "bad", title: "Harvest", nope: true }, { id: "worse" }],
      skipped: [{ id: "gone", title: "Easter" }],
    })
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    // Startup names the ones that didn't open, where the name is known.
    expect(await hydratePresentations()).toEqual(["Easter", "Harvest", null])

    // The good deck still loads and saves.
    expect(usePresentationStore.getState().items.some((p) => p.id === "a")).toBe(true)
    usePresentationStore.setState((st) => ({
      items: st.items.map((p) => (p.id === "a" ? { ...p, title: "Edited" } : p)),
    }))
    expect(await flushPresentations()).toBe(true)
    const sent = disk.writes.flatMap((w) => [...w.saves.map((x) => x.id), ...w.deletes])
    expect(sent).toEqual(["a"])
  })

  it("moves pictures embedded as data URLs out of a changed deck before it is written", async () => {
    const disk = await fakeDecks({ decks: [deckOf("a")] })
    const { invoke } = await import("@tauri-apps/api/core")
    const base = vi.mocked(invoke).getMockImplementation()!
    vi.mocked(invoke).mockImplementation((async (cmd: string, args?: unknown) => {
      if (cmd === "media_from_data_urls") {
        return (args as { urls: string[] }).urls.map(() => "deck-media/0123456789abcdef.png")
      }
      return base(cmd, args as never)
    }) as never)
    const { hydratePresentations, flushPresentations, usePresentationStore } =
      await import("./presentation-store")
    await hydratePresentations()

    usePresentationStore.setState((st) => ({
      items: st.items.map((p) =>
        p.id === "a"
          ? {
              ...p,
              slides: [
                {
                  ...p.slides[0],
                  background: {
                    type: "image" as const,
                    color: "#000",
                    gradient: null,
                    image: { src: "data:image/png;base64,AAAA", fit: "cover" as const },
                  },
                },
              ],
            }
          : p,
      ),
    }))
    expect(await flushPresentations()).toBe(true)
    const json = disk.writes[0].saves[0].json
    expect(json).not.toContain("base64")
    expect(json).toContain("deck-media/0123456789abcdef.png")
    // The store holds the slim copy too, and it is not written a second time.
    const a = usePresentationStore.getState().items.find((p) => p.id === "a")!
    expect(a.slides[0].background.image?.src).toBe("deck-media/0123456789abcdef.png")
    expect(await flushPresentations()).toBe(true)
    expect(disk.writes).toHaveLength(1)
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
      get: vi.fn(async (k: string) => (k === "customThemes" ? { nope: true } : undefined)),
      set,
      save,
    } as never)
    const { hydratePresentationThemes, flushPresentationThemes, usePresentationStore } =
      await import("./presentation-store")

    await expect(hydratePresentationThemes()).rejects.toThrow("not a list")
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
    await fakeDecks({
      decks: [
        {
          ...old,
          id: "a",
          master: { background: { type: "solid", color: "#111111" }, elements: [] },
        },
        { ...old, id: "b" },
      ],
    })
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

describe("changing a deck's canvas shape", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("reflows slide and master elements to 1:1 square and undoes cleanly", async () => {
    const { usePresentationStore } = await import("./presentation-store")
    const ps = () => usePresentationStore.getState()
    ps().openNew()
    ps().addText()
    const before = structuredClone(ps().draft!.slides[0].elements[0])
    expect(ps().draft!.size).toEqual({ w: 1920, h: 1080 })

    ps().setDeckSize({ w: 1080, h: 1080 })
    const square = ps().draft!
    expect(square.size).toEqual({ w: 1080, h: 1080 })
    const el = square.slides[0].elements[0]
    expect(el.x).toBeGreaterThanOrEqual(0)
    expect(el.x + el.w).toBeLessThanOrEqual(1080)
    expect(el.y + el.h).toBeLessThanOrEqual(1080)

    // Newly added text centres inside the square frame.
    ps().addText()
    const added = ps().draft!.slides[0].elements[1]
    expect(added.x).toBeGreaterThan(0)
    expect(added.x + added.w).toBeLessThanOrEqual(1080)

    // Undo removes the added text, then restores the original 16:9 size and box.
    ps().undo()
    ps().undo()
    expect(ps().draft!.size).toEqual({ w: 1920, h: 1080 })
    expect(ps().draft!.slides[0].elements[0]).toMatchObject({
      x: before.x,
      y: before.y,
      w: before.w,
      h: before.h,
    })
  })

  it("starts new decks at 4:3 (1440×1080) when a 1024×768 projector is selected", async () => {
    const { useOutputStore } = await import("./output-store")
    const { usePresentationStore } = await import("./presentation-store")
    useOutputStore.setState({
      monitor: {
        name: "Epson XGA",
        position: { x: 1024, y: 0 },
        size: { width: 1024, height: 768 },
      },
    })
    usePresentationStore.getState().openNew()
    expect(usePresentationStore.getState().draft!.size).toEqual({ w: 1440, h: 1080 })
  })
})

describe("summary themes in the store", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  const stored = async (themes: unknown[]) => {
    const set = vi.fn()
    const { load } = await import("@tauri-apps/plugin-store")
    vi.mocked(load).mockResolvedValue({
      get: vi.fn(async (k: string) => (k === "customThemes" ? themes : undefined)),
      set,
      save: vi.fn(),
    } as never)
    return set
  }
  const mine = async (id: string, extra: Record<string, unknown> = {}) => {
    const { BUILTIN_SUMMARY_THEMES } = await import("@/lib/builtin-presentation-themes")
    const base = BUILTIN_SUMMARY_THEMES.find((t) => t.id === "builtin-sum-notes")!
    return { ...base, id, name: id, builtin: false, ...extra }
  }

  it("loads an old theme file whose themes have no kind", async () => {
    const old = await mine("old", { kind: undefined })
    delete (old as { kind?: unknown }).kind
    await stored([old])
    const { hydratePresentationThemes, usePresentationStore } = await import("./presentation-store")
    await hydratePresentationThemes()
    const t = usePresentationStore.getState().themes.find((x) => x.id === "old")
    expect(t).toBeDefined()
    expect(t!.kind).toBeUndefined()
  })

  it("loads a summary theme and keeps its kind", async () => {
    await stored([await mine("sum", { kind: "summary" })])
    const { hydratePresentationThemes, usePresentationStore } = await import("./presentation-store")
    await hydratePresentationThemes()
    expect(usePresentationStore.getState().themes.find((x) => x.id === "sum")?.kind).toBe("summary")
  })

  it.each([
    ["with a shape Hark knows", {}],
    ["with parts Hark can't read", { master: { layers: [] } }],
  ])("skips a theme of an unknown kind %s, says so, and keeps it in the file", async (_, extra) => {
    const future = await mine("future", { kind: "poster", ...extra })
    const set = await stored([await mine("sum", { kind: "summary" }), future])
    const { notify } = await import("@/engine/notify")
    const info = vi.spyOn(notify, "info")
    const { hydratePresentationThemes, flushPresentationThemes, usePresentationStore } =
      await import("./presentation-store")
    expect(await hydratePresentationThemes()).toBe(0)
    const ids = usePresentationStore.getState().themes.map((t) => t.id)
    expect(ids).toContain("sum")
    expect(ids).not.toContain("future")
    expect(info).toHaveBeenCalledWith(expect.stringContaining("Skipped a theme"))
    // Saving another theme writes the file, and the skipped one stays in it.
    usePresentationStore.getState().openThemeDesigner("builtin-sum-notes", "summary")
    usePresentationStore.getState().saveThemeDesigner()
    expect(await flushPresentationThemes()).toBe(true)
    const written = set.mock.calls.filter((c) => c[0] === "customThemes").at(-1)![1]
    expect(written).toContainEqual(future)
  })

  it("editing a built-in summary theme saves a Notes copy, then Notes copy 2", async () => {
    await stored([])
    const { hydratePresentationThemes, usePresentationStore } = await import("./presentation-store")
    await hydratePresentationThemes()
    const s = () => usePresentationStore.getState()
    s().openThemeDesigner("builtin-sum-notes", "summary")
    expect(s().themeDraftName).toBe("Notes copy")
    s().saveThemeDesigner()
    const first = s().themes.find((t) => t.name === "Notes copy")
    expect(first?.kind).toBe("summary")
    expect(first?.builtin).toBe(false)
    s().openThemeDesigner("builtin-sum-notes", "summary")
    expect(s().themeDraftName).toBe("Notes copy 2")
  })

  it("opens a built-in presentation theme as a copy, so two themes never share a name", async () => {
    await stored([])
    const { hydratePresentationThemes, usePresentationStore } = await import("./presentation-store")
    await hydratePresentationThemes()
    const s = () => usePresentationStore.getState()
    const { id, name } = s().themes.find((t) => t.builtin && t.kind !== "summary")!
    s().openThemeDesigner(id)
    expect(s().themeDraftName).toBe(`${name} copy`)
    s().saveThemeDesigner()
    // Saved again, it's the same theme.
    s().openThemeDesigner(s().themeEditingId!)
    expect(s().themeDraftName).toBe(`${name} copy`)
    s().openThemeDesigner(id)
    expect(s().themeDraftName).toBe(`${name} copy 2`)
  })

  it("refuses to delete a theme in use today", async () => {
    await stored([await mine("sum", { kind: "summary" })])
    const { hydratePresentationThemes, usePresentationStore } = await import("./presentation-store")
    await hydratePresentationThemes()
    usePresentationStore.getState().setInUseThemeIds(["sum"])
    usePresentationStore.getState().deleteTheme("sum")
    expect(usePresentationStore.getState().themes.some((t) => t.id === "sum")).toBe(true)
    usePresentationStore.getState().setInUseThemeIds([])
    usePresentationStore.getState().deleteTheme("sum")
    expect(usePresentationStore.getState().themes.some((t) => t.id === "sum")).toBe(false)
  })
})
