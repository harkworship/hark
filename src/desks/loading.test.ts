// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// A model of the files on disk, the check_saved_file, keep_saved_copy and
// set_saved_value commands and tauri-plugin-store 2.4. The plugin swallows a parse error and
// opens an empty store (store.rs), and on exit it saves every store it has
// open (lib.rs). Loading a file that is open hands back that store, and
// closing one takes it out of the list a moment later. The check is the
// real command's rule: a store file must parse as one JSON object, and a file
// that does not is copied to <file>.corrupt.
const { disk, open, handles, quit, isStoreFile, spoken, broken } = vi.hoisted(() => {
  const disk = new Map<string, string>()
  const open = new Map<string, Map<string, unknown>>()
  const handles = new Map<string, unknown>()
  const isStoreFile = (text: string) => {
    try {
      const v: unknown = JSON.parse(text)
      return typeof v === "object" && v !== null && !Array.isArray(v)
    } catch {
      return false
    }
  }
  const quit = () => {
    for (const [name, entries] of open) disk.set(name, JSON.stringify(Object.fromEntries(entries)))
  }
  return {
    disk,
    open,
    handles,
    quit,
    isStoreFile,
    spoken: [] as string[],
    /** Makes a read of the store fail, as a plugin error would. */
    broken: { get: false },
  }
})
// What the store tells a screen reader, in order.
vi.mock("./said", async (real) => ({
  ...(await real<typeof import("./said")>()),
  say: (text: string) => spoken.push(text),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { name: string; key: string; value: unknown; order: number }) => {
    if (cmd === "set_saved_value") {
      // Writes to the store Hark has open, as the plugin's own set does.
      const entries = open.get(args.name)
      if (!entries) return Promise.reject(new Error(`${args.name} is not open`))
      entries.set(args.key, args.value)
      return Promise.resolve(args.order)
    }
    if (cmd === "saved_order") return Promise.resolve(0)
    const text = disk.get(args.name)
    if (cmd === "keep_saved_copy") {
      if (text !== undefined) disk.set(`${args.name}.corrupt`, text)
      return Promise.resolve()
    }
    if (cmd !== "check_saved_file") return Promise.reject(new Error(`unexpected ${cmd}`))
    if (text === undefined || isStoreFile(text)) return Promise.resolve()
    disk.set(`${args.name}.corrupt`, text)
    return Promise.reject(
      new Error(`${args.name} does not parse. A copy is kept at ${args.name}.corrupt`),
    )
  },
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: (name: string) => {
    if (handles.has(name)) return Promise.resolve(handles.get(name))
    const text = disk.get(name) ?? "{}"
    // The plugin logs a parse error and opens an empty store.
    const data = isStoreFile(text) ? (JSON.parse(text) as Record<string, unknown>) : {}
    const entries = new Map(Object.entries(data))
    open.set(name, entries)
    const handle = {
      get: (k: string) =>
        broken.get
          ? Promise.reject(new Error("store read failed"))
          : Promise.resolve(entries.get(k)),
      set: (k: string, v: unknown) => Promise.resolve(void entries.set(k, v)),
      length: () => Promise.resolve(entries.size),
      save: () => Promise.resolve(void disk.set(name, JSON.stringify(Object.fromEntries(entries)))),
      close: () =>
        new Promise<void>((r) =>
          setTimeout(() => {
            open.delete(name)
            handles.delete(name)
            r()
          }, 0),
        ),
    }
    handles.set(name, handle)
    return Promise.resolve(handle)
  },
}))

// Each test loads a fresh store module, since hydration runs once per module.
async function freshStore() {
  vi.resetModules()
  return import("./store")
}

const BAD = '{"saved":{"desks":[{"id":"main","name":"Fro'
const GOOD = JSON.stringify({
  saved: { desks: [{ id: "youth", name: "Youth", pieces: {} }], activeId: "youth" },
})
const WRONG_SHAPE = '{"saved":{"desks":{}}}'
const savedOnDisk = () =>
  (JSON.parse(disk.get("desks.json")!) as { saved: { desks: { name: string }[] } }).saved

describe("loading desks.json", () => {
  beforeEach(() => {
    disk.clear()
    open.clear()
    handles.clear()
    spoken.length = 0
    broken.get = false
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps a file that does not parse through a quit with no changes", async () => {
    disk.set("desks.json", BAD)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    const { island } = await import("@/engine/island")
    await hydrateDesks()
    expect(desks.get().activeId).toBe("main")

    await flushDesks()
    quit()
    expect(disk.get("desks.json")).toBe(BAD)
    expect(disk.get("desks.json.corrupt")).toBe(BAD)
    expect(island.get().notice?.title).toBe("Saved desks did not load")
  })

  it("keeps the warning up past the usual 8 seconds", async () => {
    vi.useFakeTimers()
    try {
      disk.set("desks.json", BAD)
      const { hydrateDesks } = await freshStore()
      const { island } = await import("@/engine/island")
      await hydrateDesks()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(island.get().notice?.title).toBe("Saved desks did not load")
    } finally {
      vi.useRealTimers()
    }
  })

  it("never writes over a file that does not parse, even after a change", async () => {
    disk.set("desks.json", BAD)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    await hydrateDesks()

    desks.rename("main", "Front")
    await flushDesks()
    quit()
    expect(disk.get("desks.json")).toBe(BAD)
  })

  it("warns once while the file is refused, and saves again once it is gone", async () => {
    disk.set("desks.json", BAD)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    const { island } = await import("@/engine/island")
    await hydrateDesks()
    expect(island.get().notice?.detail).toContain("Desk changes are not saved while it is there.")

    // Each switch saves and is refused, but the switch notice and its way back stay up.
    island.reset()
    desks.switchTo("sermon")
    await flushDesks()
    expect(island.get().notice?.title).toBe("Sermon desk")
    desks.switchTo("worship")
    await flushDesks()
    expect(island.get().notice?.title).toBe("Worship desk")
    expect(disk.get("desks.json")).toBe(BAD)

    // The operator moves the file away. The next save works.
    disk.delete("desks.json")
    desks.switchTo("sermon")
    await flushDesks()
    expect(JSON.parse(disk.get("desks.json")!)).toMatchObject({ saved: { activeId: "sermon" } })
    expect(island.get().notice?.title).toBe("Sermon desk")
  })

  it("writes nothing for a missing file until the operator changes something", async () => {
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    await hydrateDesks()

    await flushDesks()
    expect(disk.get("desks.json")).toBeUndefined()

    desks.rename("main", "Front")
    await flushDesks()
    const saved = JSON.parse(disk.get("desks.json")!) as { saved: { desks: { name: string }[] } }
    expect(saved.saved.desks[0]!.name).toBe("Front")
  })

  it("takes desks restored while Hark is open, rather than writing over them", async () => {
    disk.set("desks.json", BAD)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    const { island } = await import("@/engine/island")
    await hydrateDesks()

    // The operator puts a good backup back while Hark is open.
    disk.set("desks.json", GOOD)
    desks.rename("main", "Front")
    await flushDesks()
    expect(desks.get().desks.map((d) => d.name)).toEqual(["Youth"])
    expect(desks.get().activeId).toBe("youth")
    expect(island.get().notice?.title).toBe("Saved desks loaded")
    quit()
    expect(disk.get("desks.json")).toBe(GOOD)

    // From then on changes save as normal.
    desks.rename("youth", "Teens")
    await flushDesks()
    expect(savedOnDisk().desks[0]!.name).toBe("Teens")
  })

  it("says an edit was not kept when Done loads desks restored while Hark is open", async () => {
    disk.set("desks.json", BAD)
    const { desks, hydrateDesks } = await freshStore()
    await hydrateDesks()

    // The operator puts a good backup back, then edits Main and presses Done.
    disk.set("desks.json", GOOD)
    desks.startEdit()
    desks.removePiece("heard")
    desks.finishEdit()
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))

    expect(desks.get().activeId).toBe("youth")
    expect(spoken.at(-1)).toBe("Main changes not kept. Hark loaded the desks saved in desks.json.")
    expect(spoken).not.toContain("Main saved")
  })

  it("tells a file from an older Hark, with no desks in it, from no file", async () => {
    const OLD = JSON.stringify({ desks: [{ id: "main", name: "Front" }] })
    disk.set("desks.json", OLD)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    const { island } = await import("@/engine/island")
    await hydrateDesks()
    expect(island.get().notice?.title).toBe("Saved desks did not load")

    desks.rename("main", "Lobby")
    await flushDesks()
    expect(disk.get("desks.json.corrupt")).toBe(OLD)
    expect(savedOnDisk().desks[0]!.name).toBe("Lobby")
  })

  it("lets go of the store when reading it fails, so the exit save can not write it back", async () => {
    disk.set("desks.json", GOOD)
    broken.get = true
    const { desks, hydrateDesks } = await freshStore()
    const { island } = await import("@/engine/island")
    await hydrateDesks()
    expect(desks.get().activeId).toBe("main")
    expect(island.get().notice?.title).toBe("Saved desks did not load")
    // Nothing is in the way of a save, so the notice must not say there is.
    expect(island.get().notice?.detail).not.toContain("not saved")

    await new Promise((r) => setTimeout(r, 0))
    // The operator fixes the file by hand. A quit leaves it as they made it.
    const FIXED = GOOD.replace("Youth", "Teens")
    disk.set("desks.json", FIXED)
    quit()
    expect(disk.get("desks.json")).toBe(FIXED)
  })

  it("warns about desks of the wrong shape and keeps a copy before the first write", async () => {
    disk.set("desks.json", WRONG_SHAPE)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    const { island } = await import("@/engine/island")
    await hydrateDesks()
    expect(desks.get().activeId).toBe("main")
    expect(island.get().notice?.title).toBe("Saved desks did not load")

    // A quit with no change leaves the file alone.
    quit()
    expect(disk.get("desks.json")).toBe(WRONG_SHAPE)
    expect(disk.get("desks.json.corrupt")).toBeUndefined()

    desks.rename("main", "Front")
    await flushDesks()
    expect(disk.get("desks.json.corrupt")).toBe(WRONG_SHAPE)
    expect(savedOnDisk().desks[0]!.name).toBe("Front")
  })

  it("lets go of a file that held no desks, so the exit save can not write it back", async () => {
    disk.set("desks.json", WRONG_SHAPE)
    const { hydrateDesks } = await freshStore()
    await hydrateDesks()
    await new Promise((r) => setTimeout(r, 0))
    disk.set("desks.json", GOOD)
    quit()
    expect(disk.get("desks.json")).toBe(GOOD)
  })

  it("reads the file itself again after a load that found no desks, not the store it let go", async () => {
    disk.set("desks.json", WRONG_SHAPE)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    await hydrateDesks()

    // Right away, before the close is through, a good file is back and the
    // operator changes something.
    disk.set("desks.json", GOOD)
    desks.rename("main", "Front")
    await flushDesks()
    expect(desks.get().desks.map((d) => d.name)).toEqual(["Youth"])
    expect(disk.get("desks.json")).toBe(GOOD)
  })

  it("warns again when a save fails after the desks change", async () => {
    disk.set("desks.json", BAD)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    const { island } = await import("@/engine/island")
    await hydrateDesks()
    island.reset()

    desks.rename("main", "Front")
    expect(await flushDesks()).toBe("failed")
    expect(island.get().notice?.title).toBe("Desks were not saved")
    expect(island.get().notice?.id).toBe("desks-file")

    // A desk switch does not bring it back, but the next change does.
    island.reset()
    desks.switchTo("sermon")
    await flushDesks()
    expect(island.get().notice?.title).toBe("Sermon desk")
    desks.rename("main", "Lobby")
    await flushDesks()
    expect(island.get().notice?.title).toBe("Desks were not saved")
  })
})
