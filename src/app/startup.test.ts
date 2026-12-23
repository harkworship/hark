import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ALL_BUILTIN_THEMES, BUILTIN_PRESENTATION_THEMES } from "@/lib/builtin-presentation-themes"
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
vi.mock("@tauri-apps/api/window", () => ({ availableMonitors: () => Promise.resolve([]) }))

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

  it("reports a schedule with an invalid item and never publishes or saves it", async () => {
    const original = saved["schedule.json"]
    saved["schedule.json"] = { items: [null] }
    const saves: string[] = []
    mockLoad.mockImplementation((file: string) => {
      const values = saved[file] ?? {}
      return Promise.resolve({
        get: (key: string) => Promise.resolve(values[key]),
        set: () => Promise.resolve(),
        length: () => Promise.resolve(Object.keys(values).length),
        close: () => Promise.resolve(),
        save: () => {
          saves.push(file)
          return Promise.resolve()
        },
      })
    })

    try {
      const { failed } = await start()
      const { useScheduleStore } = await import("@/stores/schedule-store")
      expect(failed).toEqual(["schedule"])
      expect(useScheduleStore.getState().items).toEqual([])

      // An edit this session must not write over the saved file.
      useScheduleStore.setState({ items: [] })
      await vi.advanceTimersByTimeAsync(PAST_SAVE_MS)
      expect(saves).not.toContain("schedule.json")
    } finally {
      saved["schedule.json"] = original
    }
  })

  // Each parses as JSON but holds an item a panel would crash on.
  it.each([
    ["presentations-library.json", "items", [{ id: "d1", title: "Deck" }], "presentations"],
    // The thumbnail reads master.elements.length.
    ["presentations-library.json", "items", [deck({ master: {} })], "presentations"],
    // The slide view reads slide.background.type.
    [
      "presentations-library.json",
      "items",
      [deck({ slides: [{ id: "s1", elements: [] }] })],
      "presentations",
    ],
    ["media-library.json", "items", [{ id: "m1", kind: "image", path: "/a.png" }], "media library"],
    [
      "broadcast-themes.json",
      "customThemes",
      [{ id: "t1", name: "Mine", background: {} }],
      "scripture and song themes",
    ],
    // The verse canvas reads theme.resolution.width.
    [
      "broadcast-themes.json",
      "customThemes",
      [{ ...structuredClone(BUILTIN_THEMES[0]), id: "t1", builtin: false, resolution: undefined }],
      "scripture and song themes",
    ],
    // The theme picker reads theme.master.background.
    ["presentation-themes.json", "customThemes", [{}], "presentation themes"],
    // The slide view splits a list text element's `text` by line.
    [
      "presentations-library.json",
      "items",
      [deck({ slides: [{ id: "s1", background: {}, elements: [listWithoutText] }] })],
      "presentations",
    ],
    // The thumbnail draws the master's elements the same way.
    [
      "presentation-themes.json",
      "customThemes",
      [
        {
          ...structuredClone(BUILTIN_PRESENTATION_THEMES[0]),
          id: "p1",
          builtin: false,
          master: { background: {}, elements: [listWithoutText] },
        },
      ],
      "presentation themes",
    ],
    // The verse canvas scales theme.layout.padding.
    [
      "broadcast-themes.json",
      "customThemes",
      [{ ...structuredClone(BUILTIN_THEMES[0]), id: "t1", builtin: false, layout: {} }],
      "scripture and song themes",
    ],
    // The image collector and the verse canvas read every overlay entry.
    [
      "broadcast-themes.json",
      "customThemes",
      [{ ...structuredClone(BUILTIN_THEMES[0]), id: "t1", builtin: false, overlays: [null] }],
      "scripture and song themes",
    ],
    [
      "broadcast-themes.json",
      "customThemes",
      [{ ...structuredClone(BUILTIN_THEMES[0]), id: "t1", builtin: false, overlays: [{}] }],
      "scripture and song themes",
    ],
    // A gradient fill builds a canvas gradient from the box.
    [
      "broadcast-themes.json",
      "customThemes",
      [
        {
          ...structuredClone(BUILTIN_THEMES[0]),
          id: "t1",
          builtin: false,
          overlays: [{ ...shapeOverlay, x: "10" }],
        },
      ],
      "scripture and song themes",
    ],
    // An ellipse with a negative size throws when drawn.
    [
      "broadcast-themes.json",
      "customThemes",
      [
        {
          ...structuredClone(BUILTIN_THEMES[0]),
          id: "t1",
          builtin: false,
          overlays: [{ ...shapeOverlay, shape: "ellipse", w: -300 }],
        },
      ],
      "scripture and song themes",
    ],
    [
      "broadcast-themes.json",
      "customThemes",
      [
        {
          ...structuredClone(BUILTIN_THEMES[0]),
          id: "t1",
          builtin: false,
          overlays: [{ ...shapeOverlay, fillGradient: { type: "linear", stops: [null] } }],
        },
      ],
      "scripture and song themes",
    ],
    // A deck inside a schedule item is drawn by the same thumbnail.
    [
      "schedule.json",
      "items",
      [{ ...deck({ master: {} }), id: "i1", kind: "presentation" }],
      "schedule",
    ],
    [
      "schedule.json",
      "items",
      [
        {
          ...deck({ slides: [{ id: "s1", background: {}, elements: [listWithoutText] }] }),
          id: "i1",
          kind: "presentation",
        },
      ],
      "schedule",
    ],
  ])("reports %s with invalid item %# and never saves over it", async (file, key, items, part) => {
    const original = saved[file]
    saved[file] = { [key]: items }
    const saves: string[] = []
    mockLoad.mockImplementation((name: string) => {
      const values = saved[name] ?? {}
      return Promise.resolve({
        get: (k: string) => Promise.resolve(values[k]),
        set: () => Promise.resolve(),
        length: () => Promise.resolve(Object.keys(values).length),
        close: () => Promise.resolve(),
        save: () => {
          saves.push(name)
          return Promise.resolve()
        },
      })
    })

    try {
      const { failed, unopenedDecks } = await start()
      // A damaged deck is counted. The decks beside it still load and save.
      if (part === "presentations")
        expect({ failed, unopenedDecks }).toEqual({ failed: [], unopenedDecks: 1 })
      else expect({ failed, unopenedDecks }).toEqual({ failed: [part], unopenedDecks: 0 })

      // A change this session must not write over the saved file.
      const [
        { usePresentationStore },
        { useMediaStore },
        { useBroadcastStore },
        { useScheduleStore },
      ] = await Promise.all([
        import("@/stores/presentation-store"),
        import("@/stores/media-store"),
        import("@/stores/broadcast-store"),
        import("@/stores/schedule-store"),
      ])
      expect(usePresentationStore.getState().themes).toEqual(ALL_BUILTIN_THEMES)
      usePresentationStore.setState({
        items: [],
        themes: [...usePresentationStore.getState().themes],
      })
      useMediaStore.setState({ items: [] })
      useBroadcastStore.setState({ themes: [...useBroadcastStore.getState().themes] })
      useScheduleStore.setState({ items: [] })
      await vi.advanceTimersByTimeAsync(PAST_SAVE_MS)
      expect(saves).not.toContain(file)
      // A deck that did not load is never sent to be written or deleted.
      for (const [cmd, args] of mockInvoke.mock.calls) {
        if (cmd !== "decks_write") continue
        const { saves: sent, deletes } = args as { saves: { id: string }[]; deletes: string[] }
        expect([...sent.map((d) => d.id), ...deletes]).not.toContain("d1")
      }
    } finally {
      if (original) saved[file] = original
      else delete saved[file]
    }
  })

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
      const { failed } = await start()
      expect(failed).toEqual(["scripture and song themes"])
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

  it("removes no file when a deck didn't open, since that deck may use it", async () => {
    saved["media-library.json"] = { items: [], leftovers: ["/old.mp4"] }
    saved["presentations-library.json"] = { items: [deck({}), deck({ id: "d2", master: {} })] }
    try {
      const { failed, unopenedDecks } = await start()
      expect({ failed, unopenedDecks }).toEqual({ failed: [], unopenedDecks: 1 })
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
