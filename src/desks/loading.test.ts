// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// A model of the files on disk, the check_saved_file command and
// tauri-plugin-store 2.4. The plugin swallows a parse error and opens an
// empty store (store.rs), and on exit it saves every store it has open
// (lib.rs). The check is the real command's rule: a store file must parse as
// one JSON object, and a file that does not is copied to <file>.corrupt.
const { disk, open, quit, isStoreFile } = vi.hoisted(() => {
  const disk = new Map<string, string>()
  const open = new Map<string, Map<string, unknown>>()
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
  return { disk, open, quit, isStoreFile }
})
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { name: string }) => {
    if (cmd !== "check_saved_file") return Promise.reject(new Error(`unexpected ${cmd}`))
    const text = disk.get(args.name)
    if (text === undefined || isStoreFile(text)) return Promise.resolve()
    disk.set(`${args.name}.corrupt`, text)
    return Promise.reject(
      new Error(`${args.name} does not parse. A copy is kept at ${args.name}.corrupt`),
    )
  },
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: (name: string) => {
    const text = disk.get(name) ?? "{}"
    // The plugin logs a parse error and opens an empty store.
    const data = isStoreFile(text) ? (JSON.parse(text) as Record<string, unknown>) : {}
    const entries = new Map(Object.entries(data))
    open.set(name, entries)
    return Promise.resolve({
      get: (k: string) => Promise.resolve(entries.get(k)),
      set: (k: string, v: unknown) => Promise.resolve(void entries.set(k, v)),
      save: () => Promise.resolve(void disk.set(name, JSON.stringify(Object.fromEntries(entries)))),
    })
  },
}))
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: () => Promise.resolve(() => {}) }),
}))

// Each test loads a fresh store module, since hydration runs once per module.
async function freshStore() {
  vi.resetModules()
  return import("./store")
}

const BAD = '{"saved":{"desks":[{"id":"main","name":"Fro'

describe("loading desks.json", () => {
  beforeEach(() => {
    disk.clear()
    open.clear()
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
})
