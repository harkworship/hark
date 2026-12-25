import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BUILTIN_PRESENTATION_THEMES } from "@/lib/builtin-presentation-themes"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"

const { mockLoad, mockInvoke, broken } = vi.hoisted(() => ({
  mockLoad: vi.fn(),
  mockInvoke: vi.fn(),
  broken: new Set<string>(),
}))

vi.mock("@tauri-apps/plugin-store", () => ({ load: mockLoad }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
  convertFileSrc: (path: string) => path,
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: () => Promise.resolve([]),
  primaryMonitor: () => Promise.resolve(null),
  currentMonitor: () => Promise.resolve(null),
}))

/** Saved values by file and key. A file in `broken` fails to open. */
const saved: Record<string, Record<string, unknown>> = {
  "settings.json": { gain: 1.7 },
  "schedule.json": { items: [] },
}

async function start() {
  vi.resetModules()
  const { loadSavedData } = await import("./startup")
  const { useSettingsStore } = await import("@/stores/settings-store")
  return { ...(await loadSavedData()), settings: useSettingsStore }
}

/** A deck with one slide and a master, with `patch` laid over it. */
function deck(patch: Record<string, unknown>) {
  const background = { type: "solid", color: "#000000" }
  return {
    id: "d1",
    title: "Deck",
    slides: [{ id: "s1", background, elements: [] }],
    master: { background, elements: [], textDefaults: {}, shapeDefaults: {} },
    ...patch,
  }
}

/** A bulleted text element saved without its text. */
const listWithoutText = { id: "e1", type: "text", list: "bullet" }

/** Theme overlays as the Scripture and Song designer saves them. */
const box = { x: 10, y: 20, w: 300, h: 200, rotation: 0, opacity: 1, zIndex: 1 }
const shapeOverlay = {
  ...box,
  id: "o1",
  layer: "behind",
  type: "shape",
  shape: "rect",
  fill: "#3b82f6",
  fillType: "gradient",
  fillGradient: { type: "linear", angle: 0, stops: [{ position: 0, color: "#000000" }] },
  stroke: "#ffffff",
  strokeWidth: 0,
  radius: 16,
  shadow: null,
}
const imageOverlay = {
  ...box,
  id: "o2",
  layer: "front",
  type: "image",
  src: "data:image/png;base64,AA==",
  fit: "contain",
}

/** The backend's answers. Decks come from the "presentations-library.json" entry of `saved`. */
function backend(cmd: string) {
  if (cmd === "set_active_translation") return Promise.resolve({ translation_id: 1, revision: 1 })
  if (cmd === "decks_open") {
    if (broken.has("presentations-library.json")) return Promise.reject(new Error("unreadable"))
    const items = (saved["presentations-library.json"]?.items ?? []) as unknown[]
    return Promise.resolve({ decks: items.map((d) => JSON.stringify(d)), skipped: [], moved: 0 })
  }
  if (cmd === "decks_write") return Promise.resolve({ failed: [], indexError: null })
  return Promise.resolve(undefined)
}

/** Longer than any store waits before it saves a change. */
const PAST_SAVE_MS = 600

/**
 * Every write to a saved file from here on, in order: the copy kept of a
 * damaged one as "copy", and each save as the ids of the items it holds.
 */
function recordWrites() {
  const writes: { file: string; wrote: unknown }[] = []
  mockLoad.mockImplementation((file: string) => {
    const values = { ...saved[file] }
    return Promise.resolve({
      get: (key: string) => Promise.resolve(values[key]),
      set: (key: string, value: unknown) => Promise.resolve(void (values[key] = value)),
      length: () => Promise.resolve(Object.keys(values).length),
      close: () => Promise.resolve(),
      save: () => {
        const list = (values.items ?? values.customThemes ?? []) as { id: string }[]
        writes.push({ file, wrote: list.map((x) => x.id) })
        return Promise.resolve()
      },
    })
  })
  mockInvoke.mockImplementation((cmd: string, args?: { name: string }) => {
    if (cmd === "keep_saved_copy") writes.push({ file: args!.name, wrote: "copy" })
    return backend(cmd)
  })
  return (file: string) => writes.filter((w) => w.file === file).map((w) => w.wrote)
}

const opened = (file: string) => mockLoad.mock.calls.filter(([name]) => name === file).length

beforeEach(() => {
  vi.useFakeTimers()
  broken.clear()
  mockInvoke.mockReset().mockImplementation(backend)
  mockLoad.mockReset().mockImplementation((file: string) => {
    if (broken.has(file)) return Promise.reject(new Error(`${file} is unreadable`))
    const values = saved[file] ?? {}
    return Promise.resolve({
      get: (key: string) => Promise.resolve(values[key]),
      set: () => Promise.resolve(),
      save: () => Promise.resolve(),
      length: () => Promise.resolve(Object.keys(values).length),
      close: () => Promise.resolve(),
    })
  })
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => void vi.useRealTimers())

describe("a deck font that will not load", () => {
  afterEach(() => vi.unstubAllGlobals())

  /** Start Hark with these deck fonts, none of which load. Returns the notice up afterwards. */
  async function startWithout(...families: string[]) {
    vi.stubGlobal("document", { fonts: { add: vi.fn(), delete: vi.fn() } })
    vi.stubGlobal(
      "FontFace",
      class {
        load = () => Promise.reject(new Error("damaged"))
      },
    )
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "deck_fonts"
        ? Promise.resolve(
            families.map((family) => ({ family, weight: 400, style: "normal", path: family })),
          )
        : backend(cmd),
    )
    await start()
    const { island } = await import("@/engine/island")
    await vi.advanceTimersByTimeAsync(3000)
    return island.get().notice
  }

  it("is named to the operator", async () => {
    const notice = await startWithout("Gotham")
    expect(notice).toMatchObject({ tone: "warn", title: "The font Gotham didn't load" })
  })

  it("shares one warning with the others that failed", async () => {
    const notice = await startWithout("Gotham", "Lato")
    expect(notice).toMatchObject({ tone: "warn", title: "2 deck fonts didn't load" })
    expect(notice?.detail).toContain("Gotham, Lato")
  })
})

describe("loadSavedData", () => {
  it("names a schedule that did not load and still loads and starts the rest", async () => {
    broken.add("schedule.json")

    const { failed, settings } = await start()

    expect(failed).toEqual(["schedule"])
    expect(settings.getState().gain).toBe(1.7)
    // Bible persistence opened its own handle, and stage sync pushed once.
    expect(opened("bible.json")).toBe(2)
    expect(mockInvoke).toHaveBeenCalledWith("set_stage_data", expect.anything())
  })

  it("brings an unsaved sermon summary draft back as an earlier summary", async () => {
    const original = saved["sermon-summary.json"]
    saved["sermon-summary.json"] = {
      draft: {
        current: {
          paragraphs: ["Grace."],
          mine: [null],
          ids: ["a"],
          dropped: [],
          startedAt: 1,
          words: 90,
        },
        earlier: [],
      },
    }
    try {
      const { failed } = await start()
      const { useSermonSummaryStore } = await import("@/stores/sermon-summary-store")
      expect(failed).toEqual([])
      expect(useSermonSummaryStore.getState().paragraphs).toEqual([])
      expect(useSermonSummaryStore.getState().earlier).toMatchObject([{ paragraphs: ["Grace."] }])
    } finally {
      if (original) saved["sermon-summary.json"] = original
      else delete saved["sermon-summary.json"]
    }
  })

  it("names a sermon summary draft that did not load", async () => {
    broken.add("sermon-summary.json")
    const { failed } = await start()
    expect(failed).toEqual(["sermon summary draft"])
  })

  it("does not start saving the translation when it did not load", async () => {
    broken.add("bible.json")

    const { failed } = await start()

    expect(failed).toEqual(["Bible translation"])
    expect(opened("bible.json")).toBe(1)
    expect(mockInvoke).toHaveBeenCalledWith("set_stage_data", expect.anything())
  })

  it("reports a file that does not parse and never opens or saves its store", async () => {
    mockInvoke.mockImplementation((cmd: string, args?: { name?: string }) =>
      cmd === "check_saved_file" && args?.name === "schedule.json"
        ? Promise.reject("schedule.json does not parse. A copy is kept at schedule.json.corrupt")
        : backend(cmd),
    )

    const { failed } = await start()
    const { useScheduleStore } = await import("@/stores/schedule-store")
    useScheduleStore.setState({ items: [] })
    await vi.advanceTimersByTimeAsync(PAST_SAVE_MS)

    expect(failed).toEqual(["schedule"])
    // The plugin would open a bad file as an empty store, so it is never asked.
    expect(opened("schedule.json")).toBe(0)
    expect(opened("settings.json")).toBe(1)
  })

  it("reports a schedule that is not a list and never publishes or saves it", async () => {
    const original = saved["schedule.json"]
    saved["schedule.json"] = { items: { 0: null } }
    const writes = recordWrites()

    try {
      const { failed, leftOut } = await start()
      const { useScheduleStore } = await import("@/stores/schedule-store")
      expect({ failed, leftOut }).toEqual({ failed: ["schedule"], leftOut: [] })
      expect(useScheduleStore.getState().items).toEqual([])

      // An edit this session must not write over the saved file.
      useScheduleStore.setState({ items: [] })
      await vi.advanceTimersByTimeAsync(PAST_SAVE_MS)
      expect(writes("schedule.json")).toEqual([])
    } finally {
      saved["schedule.json"] = original
    }
  })

  // Each parses as JSON but holds a deck a panel would crash on.
  it.each([
    [{ id: "d1", title: "Deck" }],
    // The thumbnail reads master.elements.length.
    [deck({ master: {} })],
    // The slide view reads slide.background.type.
    [deck({ slides: [{ id: "s1", elements: [] }] })],
    // The slide view splits a list text element's `text` by line.
    [deck({ slides: [{ id: "s1", background: {}, elements: [listWithoutText] }] })],
  ])("counts damaged deck %# and never saves over it", async (damaged) => {
    saved["presentations-library.json"] = { items: [damaged] }
    try {
      const { failed, unopenedDecks, leftOut } = await start()
      expect({ failed, unopenedDecks, leftOut }).toEqual({
        failed: [],
        unopenedDecks: [(damaged as { title?: string }).title ?? null],
        leftOut: [],
      })

      // A change this session must not write over the saved deck.
      const { usePresentationStore } = await import("@/stores/presentation-store")
      usePresentationStore.setState({ items: [] })
      await vi.advanceTimersByTimeAsync(PAST_SAVE_MS)
      for (const [cmd, args] of mockInvoke.mock.calls) {
        if (cmd !== "decks_write") continue
        const { saves: sent, deletes } = args as { saves: { id: string }[]; deletes: string[] }
        expect([...sent.map((d) => d.id), ...deletes]).not.toContain("d1")
      }
    } finally {
      delete saved["presentations-library.json"]
    }
  })

  /** One sound item for each list a damaged one is left out of. */
  const sound: Record<string, { key: string; item: object }> = {
    "media-library.json": {
      key: "items",
      item: { id: "good", kind: "image", path: "/b.png", name: "b", fit: "cover" },
    },
    "broadcast-themes.json": {
      key: "customThemes",
      item: { ...structuredClone(BUILTIN_THEMES[0]), id: "good", builtin: false },
    },
    "presentation-themes.json": {
      key: "customThemes",
      item: { ...structuredClone(BUILTIN_PRESENTATION_THEMES[0]), id: "good", builtin: false },
    },
    "schedule.json": {
      key: "items",
      item: {
        id: "good",
        kind: "song",
        title: "A",
        hymnalSlug: "sda",
        sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "a" }],
      },
    },
  }

  /** A theme like a built-in one, with `patch` laid over it. */
  const theme = (patch: Record<string, unknown>) => ({
    ...structuredClone(BUILTIN_THEMES[0]),
    id: "t1",
    builtin: false,
    ...patch,
  })

  // Each parses as JSON but holds an item a panel would crash on or show blank.
  it.each([
    ["media-library.json", { id: "m1", kind: "image", path: "/a.png" }, "media library"],
    // With no file there is nothing to show.
    ["media-library.json", { id: "m1", kind: "image", name: "a", path: "" }, "media library"],
    [
      "broadcast-themes.json",
      { id: "t1", name: "Mine", background: {} },
      "scripture and song themes",
    ],
    // The verse canvas reads theme.resolution.width.
    ["broadcast-themes.json", theme({ resolution: undefined }), "scripture and song themes"],
    // The verse canvas scales theme.layout.padding.
    ["broadcast-themes.json", theme({ layout: {} }), "scripture and song themes"],
    // The image collector and the verse canvas read every overlay entry.
    ["broadcast-themes.json", theme({ overlays: [null] }), "scripture and song themes"],
    ["broadcast-themes.json", theme({ overlays: [{}] }), "scripture and song themes"],
    // A gradient fill builds a canvas gradient from the box.
    [
      "broadcast-themes.json",
      theme({ overlays: [{ ...shapeOverlay, x: "10" }] }),
      "scripture and song themes",
    ],
    // An ellipse with a negative size throws when drawn.
    [
      "broadcast-themes.json",
      theme({ overlays: [{ ...shapeOverlay, shape: "ellipse", w: -300 }] }),
      "scripture and song themes",
    ],
    [
      "broadcast-themes.json",
      theme({
        overlays: [{ ...shapeOverlay, fillGradient: { type: "linear", stops: [null] } }],
      }),
      "scripture and song themes",
    ],
    // The theme picker reads theme.master.background.
    ["presentation-themes.json", {}, "presentation themes"],
    // The thumbnail draws the master's elements as the slide view does.
    [
      "presentation-themes.json",
      {
        ...structuredClone(BUILTIN_PRESENTATION_THEMES[0]),
        id: "p1",
        builtin: false,
        master: { background: {}, elements: [listWithoutText] },
      },
      "presentation themes",
    ],
    ["schedule.json", null, "schedule"],
    // Its row would be blank and Show would give an empty background.
    [
      "schedule.json",
      { id: "i1", kind: "scripture", reference: "John 3:16", verses: [] },
      "schedule",
    ],
    // A deck inside a schedule item is drawn by the same thumbnail.
    ["schedule.json", { ...deck({ master: {} }), id: "i1", kind: "presentation" }, "schedule"],
    [
      "schedule.json",
      {
        ...deck({ slides: [{ id: "s1", background: {}, elements: [listWithoutText] }] }),
        id: "i1",
        kind: "presentation",
      },
      "schedule",
    ],
  ])("leaves only the damaged item %# out of %s, and keeps a copy", async (file, damaged, part) => {
    const original = saved[file]
    const { key, item } = sound[file]!
    saved[file] = { [key]: [damaged, item] }
    const writes = recordWrites()
    try {
      const { failed, leftOut } = await start()
      expect({ failed, leftOut }).toEqual({ failed: [], leftOut: [{ part, count: 1 }] })
      // The file is written without the damaged item, and only once the copy is kept.
      await vi.advanceTimersByTimeAsync(PAST_SAVE_MS)
      expect(writes(file)).toEqual(["copy", ["good"]])
    } finally {
      if (original) saved[file] = original
      else delete saved[file]
    }
  })

  it.each(Object.entries(sound).map(([file, { key, item }]) => [file, key, item] as const))(
    "leaves %s alone when no copy of it can be kept",
    async (file, key, item) => {
      const original = saved[file]
      saved[file] = { [key]: [null, item] }
      const writes = recordWrites()
      const answer = mockInvoke.getMockImplementation()!
      mockInvoke.mockImplementation((cmd: string, args?: { name: string }) =>
        cmd === "keep_saved_copy" ? Promise.reject("The disk is full") : answer(cmd, args),
      )
      try {
        const { failed, leftOut } = await start()
        expect(failed).toHaveLength(1)
        expect(leftOut).toEqual([])

        // A change this session must not write over the saved file.
        const [{ usePresentationStore }, { useMediaStore }, { useBroadcastStore }, schedule] =
          await Promise.all([
            import("@/stores/presentation-store"),
            import("@/stores/media-store"),
            import("@/stores/broadcast-store"),
            import("@/stores/schedule-store"),
          ])
        usePresentationStore.setState((st) => ({ themes: [...st.themes] }))
        useMediaStore.setState({ items: [] })
        useBroadcastStore.setState((st) => ({ themes: [...st.themes] }))
        schedule.useScheduleStore.setState({ items: [] })
        await vi.advanceTimersByTimeAsync(PAST_SAVE_MS)
        expect(writes(file)).toEqual([])
      } finally {
        if (original) saved[file] = original
        else delete saved[file]
      }
    },
  )

  it("loads saved decks and themes that have the fields the renderers read", async () => {
    saved["presentations-library.json"] = { items: [deck({})] }
    saved["presentation-themes.json"] = {
      customThemes: [
        { ...structuredClone(BUILTIN_PRESENTATION_THEMES[0]), id: "p1", builtin: false },
      ],
    }
    saved["broadcast-themes.json"] = {
      customThemes: [
        {
          ...structuredClone(BUILTIN_THEMES[0]),
          id: "t1",
          builtin: false,
          overlays: [shapeOverlay, imageOverlay],
        },
      ],
    }
    try {
      const { failed } = await start()
      expect(failed).toEqual([])
      const { usePresentationStore } = await import("@/stores/presentation-store")
      const { useBroadcastStore } = await import("@/stores/broadcast-store")
      expect(usePresentationStore.getState().items.map((p) => p.id)).toContain("d1")
      expect(usePresentationStore.getState().themes.map((t) => t.id)).toContain("p1")
      expect(useBroadcastStore.getState().themes.map((t) => t.id)).toContain("t1")
      const { collectThemeImageUrls } = await import("@/lib/theme-images")
      expect(
        useBroadcastStore.getState().themes.flatMap((t) => collectThemeImageUrls(t)),
      ).toContain(imageOverlay.src)
    } finally {
      delete saved["presentations-library.json"]
      delete saved["presentation-themes.json"]
      delete saved["broadcast-themes.json"]
    }
  })

  it("keeps a theme with an empty overlay entry away from the image collector", async () => {
    saved["broadcast-themes.json"] = {
      customThemes: [{ ...structuredClone(BUILTIN_THEMES[0]), id: "t1", overlays: [null] }],
    }
    try {
      const { leftOut } = await start()
      expect(leftOut).toEqual([{ part: "scripture and song themes", count: 1 }])
      const { useBroadcastStore } = await import("@/stores/broadcast-store")
      const { collectThemeImageUrls } = await import("@/lib/theme-images")
      const themes = useBroadcastStore.getState().themes
      expect(themes.map((t) => t.id)).not.toContain("t1")
      expect(() => themes.flatMap((t) => collectThemeImageUrls(t))).not.toThrow()
    } finally {
      delete saved["broadcast-themes.json"]
    }
  })

  it("fills in master text and shape defaults that older saves lack", async () => {
    const background = { type: "solid", color: "#000000" }
    const bare = { background, elements: [] }
    saved["presentations-library.json"] = { items: [deck({ master: bare })] }
    saved["presentation-themes.json"] = {
      customThemes: [
        { ...structuredClone(BUILTIN_PRESENTATION_THEMES[0]), id: "p1", master: bare },
      ],
    }
    saved["schedule.json"] = {
      items: [{ ...deck({ master: bare }), id: "i1", kind: "presentation" }],
    }
    try {
      const { failed } = await start()
      expect(failed).toEqual([])
      const { usePresentationStore } = await import("@/stores/presentation-store")
      const { useScheduleStore } = await import("@/stores/schedule-store")
      const deckMaster = usePresentationStore.getState().items.find((p) => p.id === "d1")!.master
      const theme = usePresentationStore.getState().themes.find((t) => t.id === "p1")!
      const item = useScheduleStore.getState().items[0]
      for (const master of [
        deckMaster,
        theme.master,
        item.kind === "presentation" ? item.master : null,
      ]) {
        expect(master).toMatchObject({ textDefaults: {}, shapeDefaults: {} })
      }
    } finally {
      delete saved["presentations-library.json"]
      delete saved["presentation-themes.json"]
      saved["schedule.json"] = { items: [] }
    }
  })

  it("loads saved items that have the fields the panels read", async () => {
    saved["media-library.json"] = {
      items: [{ id: "m1", kind: "image", path: "/a.png", name: "a", fit: "cover" }],
    }
    try {
      const { failed } = await start()
      const { useMediaStore } = await import("@/stores/media-store")
      expect(failed).toEqual([])
      expect(useMediaStore.getState().items.map((m) => m.name)).toEqual(["a"])
    } finally {
      delete saved["media-library.json"]
    }
  })

  it("deletes a file removed from the media library earlier, unless a part did not load", async () => {
    saved["media-library.json"] = { items: [], leftovers: ["/old.mp4"] }
    mockInvoke.mockImplementation((cmd: string, args: { paths: string[] }) =>
      cmd === "unused_media" ? Promise.resolve(args.paths) : backend(cmd),
    )
    try {
      await start()
      await vi.waitFor(() =>
        expect(mockInvoke).toHaveBeenCalledWith("delete_media", { path: "/old.mp4" }),
      )

      mockInvoke.mockClear()
      broken.add("schedule.json")
      await start()
      expect(mockInvoke).not.toHaveBeenCalledWith("unused_media", expect.anything())
    } finally {
      delete saved["media-library.json"]
    }
  })

  it.each([
    [
      "a deck didn't open",
      "presentations-library.json",
      [deck({}), deck({ id: "d2", master: {} })],
      { unopenedDecks: ["Deck"], leftOut: [] },
    ],
    [
      "a schedule item was left out",
      "schedule.json",
      [{ id: "i1", kind: "presentation" }],
      { unopenedDecks: [], leftOut: [{ part: "schedule", count: 1 }] },
    ],
  ])("removes no file when %s, since that one may use it", async (_, file, items, found) => {
    const original = saved[file]
    saved["media-library.json"] = { items: [], leftovers: ["/old.mp4"] }
    saved["presentations-library.json"] = { items: [deck({})] }
    saved[file] = { items }
    try {
      expect(await start()).toMatchObject({ failed: [], ...found })
      expect(mockInvoke).not.toHaveBeenCalledWith("media_sweep")
      expect(mockInvoke).not.toHaveBeenCalledWith("unused_media", expect.anything())
      await vi.waitFor(() =>
        expect(mockInvoke).toHaveBeenCalledWith("cleanup_pptx", {
          keepIds: null,
          keepRenders: null,
        }),
      )
    } finally {
      delete saved["media-library.json"]
      delete saved["presentations-library.json"]
      if (original) saved[file] = original
    }
  })

  describe("removing PowerPoint deck folders at boot", () => {
    const pptx = (id: string) =>
      deck({ id, source: { kind: "pptx", path: "/a.pptx", slidePaths: [], renderedAt: 1 } })
    const cleanups = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "cleanup_pptx")

    // The library saved a delete of "gone" and Hark exited before the
    // schedule saved, so only the schedule still names it.
    beforeEach(() => {
      saved["presentations-library.json"] = { items: [pptx("kept")] }
      saved["schedule.json"] = {
        items: [{ ...deck({}), id: "i1", kind: "presentation", presentationId: "gone" }],
      }
    })
    afterEach(() => {
      delete saved["presentations-library.json"]
      saved["schedule.json"] = { items: [] }
    })

    it("keeps the decks the saved schedule still uses", async () => {
      const { failed } = await start()

      expect(failed).toEqual([])
      await vi.waitFor(() => expect(cleanups()).toHaveLength(1))
      expect([...cleanups()[0][1].keepIds].sort()).toEqual(["gone", "kept"])
    })

    // The deck was removed while live, then the operator window reloaded.
    it("keeps the deck whose frame the outputs still show", async () => {
      const src = `asset://localhost/${encodeURIComponent("/data/pptx/onair/r12/slide001.png")}`
      mockInvoke.mockImplementation((cmd: string) =>
        cmd === "get_live_output"
          ? Promise.resolve({ slide: { background: { image: { src } } } })
          : backend(cmd),
      )

      await start()

      await vi.waitFor(() => expect(cleanups()).toHaveLength(1))
      expect([...cleanups()[0][1].keepIds].sort()).toEqual(["gone", "kept", "onair"])
    })

    // "kept" was refreshed after its last save landed, so its newer render
    // is in no file. The saved files and the outputs name these folders, and
    // Rust removes the deck's other renders.
    it("names the render folders the saved files and the outputs show", async () => {
      const frame = (path: string) => ({
        id: path,
        background: { type: "image", color: "#000000", image: { src: path } },
        elements: [],
      })
      const url = (path: string) => `asset://localhost/${encodeURIComponent(path)}?v=1`
      saved["presentations-library.json"] = {
        items: [
          deck({
            id: "kept",
            slides: [frame(url("C:\\data\\pptx\\kept\\r100\\slide001.png"))],
            source: {
              kind: "pptx",
              path: "/a.pptx",
              slidePaths: ["C:\\data\\pptx\\kept\\r100\\slide001.png"],
              renderedAt: 1,
            },
          }),
        ],
      }
      saved["schedule.json"] = {
        items: [
          {
            ...deck({ slides: [frame(url("/data/pptx/gone/slide001.png"))] }),
            id: "i1",
            kind: "presentation",
            presentationId: "gone",
          },
          {
            ...deck({ slides: [frame(url("/data/pptx/kept/r90/slide001.png"))] }),
            id: "i2",
            kind: "presentation",
            presentationId: "kept",
          },
        ],
      }
      const src = url("/data/pptx/onair/r12/slide001.png")
      mockInvoke.mockImplementation((cmd: string) =>
        cmd === "get_live_output"
          ? Promise.resolve({ slide: { background: { image: { src } } } })
          : backend(cmd),
      )

      await start()

      await vi.waitFor(() => expect(cleanups()).toHaveLength(1))
      const { keepRenders } = cleanups()[0][1]
      expect(Object.keys(keepRenders).sort()).toEqual(["gone", "kept", "onair"])
      expect([...keepRenders.kept].sort()).toEqual(["r100", "r90"])
      expect(keepRenders.gone).toEqual([""])
      expect(keepRenders.onair).toEqual(["r12"])
    })

    // The deck's render list and its slides are read on their own, so a
    // folder only one of them names still stays.
    it("names the folders of the deck's render list and of its slides", async () => {
      saved["presentations-library.json"] = {
        items: [
          deck({
            id: "kept",
            slides: [
              {
                id: "s1",
                background: {
                  type: "image",
                  color: "#000000",
                  image: { src: "/data/pptx/kept/r90/slide002.png" },
                },
                elements: [],
              },
            ],
            source: {
              kind: "pptx",
              path: "/a.pptx",
              slidePaths: ["/data/pptx/kept/r100/slide001.png"],
              renderedAt: 1,
            },
          }),
        ],
      }

      await start()

      await vi.waitFor(() => expect(cleanups()).toHaveLength(1))
      expect([...cleanups()[0][1].keepRenders.kept].sort()).toEqual(["r100", "r90"])
    })

    // Rust removes folders only at the first boot of the process. A boot
    // that cannot decide still calls, with null, so a reload that reads the
    // store plugin's copy in memory never decides in its place.
    const keptAll = async () => {
      await vi.waitFor(() => expect(cleanups()).toHaveLength(1))
      expect(cleanups()[0][1]).toEqual({ keepIds: null, keepRenders: null })
    }

    // No library file yet, or one that never saved a list, names no decks,
    // so it cannot say which folders are unused.
    it("removes nothing when the library file holds no list", async () => {
      delete saved["presentations-library.json"]

      const { failed } = await start()

      expect(failed).toEqual([])
      await keptAll()
    })

    it.each([
      ["schedule.json", "schedule"],
      ["presentations-library.json", "presentations"],
    ])("removes nothing when %s did not load", async (file, part) => {
      broken.add(file)

      const { failed } = await start()

      expect(failed).toEqual([part])
      await keptAll()
    })

    it("removes nothing when the outputs' frame cannot be read", async () => {
      mockInvoke.mockImplementation((cmd: string) =>
        cmd === "get_live_output" ? Promise.reject(new Error("no outputs")) : backend(cmd),
      )

      await start()

      await keptAll()
    })
  })

  it("reports nothing when everything loads", async () => {
    const { failed } = await start()
    expect(failed).toEqual([])
  })
})
