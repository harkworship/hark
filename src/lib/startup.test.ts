import { beforeEach, describe, expect, it, vi } from "vitest"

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
  return { failed: await loadSavedData(), settings: useSettingsStore }
}

const opened = (file: string) => mockLoad.mock.calls.filter(([name]) => name === file).length

beforeEach(() => {
  broken.clear()
  mockInvoke.mockReset().mockResolvedValue(undefined)
  mockLoad.mockReset().mockImplementation((file: string) => {
    if (broken.has(file)) return Promise.reject(new Error(`${file} is unreadable`))
    const values = saved[file] ?? {}
    return Promise.resolve({
      get: (key: string) => Promise.resolve(values[key]),
      set: () => Promise.resolve(),
      save: () => Promise.resolve(),
    })
  })
  vi.spyOn(console, "error").mockImplementation(() => {})
})

// Each test imports every store fresh, which is slow on a busy machine.
describe("loadSavedData", { timeout: 30_000 }, () => {
  it("names a schedule that did not load and still loads and starts the rest", async () => {
    broken.add("schedule.json")

    const { failed, settings } = await start()

    expect(failed).toEqual(["schedule"])
    expect(settings.getState().gain).toBe(1.7)
    // Bible persistence opened its own handle, and stage sync pushed once.
    expect(opened("bible.json")).toBe(2)
    expect(mockInvoke).toHaveBeenCalledWith("set_stage_data", expect.anything())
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
        : Promise.resolve(undefined),
    )

    const { failed } = await start()
    const { useScheduleStore } = await import("@/stores/schedule-store")
    useScheduleStore.setState({ items: [] })
    await new Promise((r) => setTimeout(r, 600))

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
      await new Promise((r) => setTimeout(r, 600))
      expect(saves).not.toContain("schedule.json")
    } finally {
      saved["schedule.json"] = original
    }
  })

  // Each parses as JSON but holds an item a panel would crash on.
  it.each([
    ["presentations-library.json", "items", [{ id: "d1", title: "Deck" }], "presentations"],
    ["media-library.json", "items", [{ id: "m1", kind: "image", path: "/a.png" }], "media library"],
    [
      "broadcast-themes.json",
      "customThemes",
      [{ id: "t1", name: "Mine", background: {} }],
      "scripture and song themes",
    ],
  ])("reports %s with an invalid item and never saves over it", async (file, key, items, part) => {
    saved[file] = { [key]: items }
    const saves: string[] = []
    mockLoad.mockImplementation((name: string) => {
      const values = saved[name] ?? {}
      return Promise.resolve({
        get: (k: string) => Promise.resolve(values[k]),
        set: () => Promise.resolve(),
        save: () => {
          saves.push(name)
          return Promise.resolve()
        },
      })
    })

    try {
      const { failed } = await start()
      expect(failed).toEqual([part])

      // A change this session must not write over the saved file.
      const [{ usePresentationStore }, { useMediaStore }, { useBroadcastStore }] =
        await Promise.all([
          import("@/stores/presentation-store"),
          import("@/stores/media-store"),
          import("@/stores/broadcast-store"),
        ])
      usePresentationStore.setState({ items: [] })
      useMediaStore.setState({ items: [] })
      useBroadcastStore.setState({ themes: [...useBroadcastStore.getState().themes] })
      await new Promise((r) => setTimeout(r, 600))
      expect(saves).not.toContain(file)
    } finally {
      delete saved[file]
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

  it("reports nothing when everything loads", async () => {
    const { failed } = await start()
    expect(failed).toEqual([])
  })
})
