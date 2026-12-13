// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, files } = vi.hoisted(() => {
  /**
   * A saved data file as the store plugin holds it. `cache` is the plugin's
   * copy in memory, which outlives a window reload. `save` writes it to
   * `disk`, unless the file is read-only.
   */
  const file = () => {
    const f = {
      cache: {} as Record<string, unknown>,
      disk: {} as Record<string, unknown>,
      readOnly: false,
      get: async (key: string) => f.cache[key],
      set: async (key: string, value: unknown) => {
        f.cache[key] = value
      },
      save: async () => {
        if (f.readOnly) throw new Error("access denied")
        f.disk = { ...f.cache }
      },
    }
    return f
  }
  return {
    invokeMock: vi.fn(),
    files: { "presentations-library.json": file(), "schedule.json": file() },
  }
})
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://${p}`,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async (name: keyof typeof files) => files[name]),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))
vi.mock("@/engine/notify", () => ({
  notify: { warn: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { defaultMaster } from "@/stores/presentation-store"
import type { Presentation } from "@/types"

const library = files["presentations-library.json"]
const schedule = files["schedule.json"]

const frames = (folder: string) => [1, 2].map((i) => `/data/pptx/deck/${folder}/slide00${i}.png`)

/** The deck as a saved file holds it: slide paths, and slides that show them. */
function savedDeck(folder: string): Presentation {
  const slidePaths = frames(folder)
  return {
    id: "deck",
    title: "Deck",
    size: { w: 1920, h: 1080 },
    master: defaultMaster(),
    slides: slidePaths.map((p, i) => ({
      id: `deck-${i}`,
      background: {
        type: "image",
        color: "#000000",
        gradient: null,
        image: { src: p, fit: "contain" },
      },
      elements: [],
    })),
    source: { kind: "pptx", path: "/data/pptx/deck/source.pptx", slidePaths, renderedAt: 1 },
    createdAt: 1,
    updatedAt: 1,
  }
}

/**
 * The deck commands over `library.disk`. The decks always come from the disk,
 * so a reloaded window sees what a failed save never wrote: nothing.
 */
function deckCommands(cmd: string, args: unknown) {
  if (cmd === "decks_open") {
    const items = Array.isArray(library.disk.items) ? (library.disk.items as unknown[]) : []
    return { decks: items.map((d) => JSON.stringify(d)), skipped: [], moved: 0 }
  }
  if (cmd !== "decks_write") return undefined
  const { saves, deletes, order } = args as {
    saves: { id: string; json: string }[]
    deletes: string[]
    order: string[]
  }
  if (library.readOnly) {
    return { failed: saves.map((x) => ({ id: x.id, error: "access denied" })), indexError: null }
  }
  const byId = new Map(((library.disk.items ?? []) as Presentation[]).map((p) => [p.id, p]))
  for (const x of saves) byId.set(x.id, JSON.parse(x.json) as Presentation)
  for (const id of deletes) byId.delete(id)
  const rest = [...byId.keys()].filter((id) => !order.includes(id))
  library.disk = {
    items: [...order, ...rest].flatMap((id) => (byId.has(id) ? [byId.get(id)] : [])),
  }
  return { failed: [], indexError: null }
}

/** What `cleanup_pptx` answers: whether it is the first call of the process. */
let firstCleanup = false

/** `rerender_pptx` writes `folder`, or fails like a stopped export. */
function renderTo(folder: string | null) {
  invokeMock.mockImplementation(async (cmd: string, args: unknown) => {
    if (cmd.startsWith("decks_")) return deckCommands(cmd, args)
    if (cmd === "cleanup_pptx") return firstCleanup
    if (cmd !== "rerender_pptx") return undefined
    if (folder === null) throw "PowerPoint export failed"
    return {
      id: "deck",
      sourcePath: "/data/pptx/deck/source.pptx",
      slidePaths: frames(folder),
      width: 1,
      height: 1,
    }
  })
}

/** Load the window: fresh modules over the store plugin's copy in memory. */
async function boot() {
  vi.resetModules()
  const presentations = await import("@/stores/presentation-store")
  const schedules = await import("@/stores/schedule-store")
  await presentations.hydratePresentations()
  await schedules.hydrateSchedule()
  const { refreshRenderedDeck } = await import("./use-presentations")
  return { refresh: refreshRenderedDeck, ...presentations, ...schedules }
}

/**
 * Start Hark through startup. A new process reads both files from disk, and
 * its first cleanup says so. A reloaded window reads the plugin's copy.
 */
async function start(newProcess: boolean) {
  vi.resetModules()
  if (newProcess) for (const f of [library, schedule]) f.cache = { ...f.disk }
  firstCleanup = newProcess
  const { loadSavedData } = await import("@/lib/startup")
  await loadSavedData()
  const presentations = await import("@/stores/presentation-store")
  await presentations.afterDeckCleanup()
  const { refreshRenderedDeck } = await import("./use-presentations")
  return { refresh: refreshRenderedDeck }
}

const keeps = () =>
  invokeMock.mock.calls
    .filter(([cmd]) => cmd === "rerender_pptx")
    .map(([, args]) => (args as { keep: string[] | null }).keep)

/** Whether the render folder `name` survives a re-render passed `keep`. */
const survives = (keep: string[] | null, name: string) => keep === null || keep.includes(name)

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  invokeMock.mockReset()
  renderTo(null)
  for (const f of [library, schedule]) {
    f.readOnly = false
    f.cache = {}
    f.disk = {}
  }
  // The library file holds the deck on r1. Hark starts with the file as it is.
  library.disk = { items: [savedDeck("r1")] }
  library.cache = { ...library.disk }
  schedule.disk = { items: [] }
  schedule.cache = { ...schedule.disk }
})

describe("a re-render after the window reloads", () => {
  it("keeps the folder the read-only library file still names", async () => {
    library.readOnly = true
    const first = await boot()
    renderTo("r2")
    await first.refresh("deck")
    // The save failed. The plugin's copy names r2, the file still names r1.
    expect(library.disk.items).toEqual([savedDeck("r1")])

    const second = await boot()
    renderTo("r3")
    await second.refresh("deck")

    expect(survives(keeps().at(-1)!, "r1")).toBe(true)
  })

  it("keeps the folder the file names when the export then fails", async () => {
    library.readOnly = true
    const first = await boot()
    renderTo("r2")
    await first.refresh("deck")

    const second = await boot()
    renderTo(null)
    await second.refresh("deck")

    expect(survives(keeps().at(-1)!, "r1")).toBe(true)
    // The window reads the disk, so the deck is back on the render the disk names.
    const deck = second.usePresentationStore.getState().items.find((p) => p.id === "deck")
    expect(deck?.source).toMatchObject({ slidePaths: frames("r1") })
  })

  it("keeps the folder a schedule file that failed to save still names", async () => {
    const deck = savedDeck("r1")
    schedule.disk = {
      items: [{ ...deck, id: "row", kind: "presentation", presentationId: "deck" }],
    }
    schedule.cache = { ...schedule.disk }
    schedule.readOnly = true
    const first = await boot()
    renderTo("r2")
    await first.refresh("deck")
    // The library saved r2. Only the schedule file still names r1.
    const saved = (library.disk.items as Presentation[]).find((p) => p.id === "deck")
    expect(saved?.source).toMatchObject({ slidePaths: frames("r2") })

    const second = await boot()
    renderTo("r3")
    await second.refresh("deck")

    expect(survives(keeps().at(-1)!, "r1")).toBe(true)
  })

  it("keeps the folder the read-only library file names after the schedule saves", async () => {
    library.readOnly = true
    const first = await boot()
    renderTo("r2")
    await first.refresh("deck")

    const second = await boot()
    expect(await second.saveScheduleNow()).toBe(true)
    renderTo("r3")
    await second.refresh("deck")

    expect(survives(keeps().at(-1)!, "r1")).toBe(true)
  })

  it("keeps the folder the read-only schedule file names after the library saves", async () => {
    const deck = savedDeck("r1")
    schedule.disk = {
      items: [{ ...deck, id: "row", kind: "presentation", presentationId: "deck" }],
    }
    schedule.cache = { ...schedule.disk }
    schedule.readOnly = true
    const first = await boot()
    renderTo("r2")
    await first.refresh("deck")

    const second = await boot()
    expect(await second.saveLibraryNow()).toBe(true)
    renderTo("r3")
    await second.refresh("deck")

    expect(survives(keeps().at(-1)!, "r1")).toBe(true)
  })

  it("prunes again once both files have saved", async () => {
    const first = await boot()
    renderTo("r2")
    await first.refresh("deck")

    const second = await boot()
    expect(await second.saveLibraryNow()).toBe(true)
    expect(await second.saveScheduleNow()).toBe(true)
    renderTo("r3")
    await second.refresh("deck")

    // Both files name r2 now, so r1 can go.
    expect(keeps().at(-1)).toEqual(["r2"])
  })
})

// Each start imports every store fresh, which is slow on a busy machine.
describe("a re-render in a new session", { timeout: 30_000 }, () => {
  it("drops a render the files no longer name after a clean restart", async () => {
    const first = await start(true)
    renderTo("r2")
    await first.refresh("deck")
    expect(keeps().at(-1)).toEqual(["r1"])
    expect((library.disk.items as Presentation[])[0].source).toMatchObject({
      slidePaths: frames("r2"),
    })

    const second = await start(true)
    renderTo("r3")
    await second.refresh("deck")

    // Both files name r2 now, so r1 goes.
    expect(keeps().at(-1)).toEqual(["r2"])
  })

  it("keeps what a read-only library file names in that session", async () => {
    library.readOnly = true
    const hark = await start(true)
    renderTo("r2")
    await hark.refresh("deck")
    renderTo("r3")
    await hark.refresh("deck")

    expect(survives(keeps().at(-1)!, "r1")).toBe(true)
  })

  it("keeps every render when the schedule file did not load", async () => {
    schedule.disk = { items: "not a list" }
    const hark = await start(true)
    renderTo("r2")
    await hark.refresh("deck")

    expect(keeps().at(-1)).toBeNull()
  })

  it("keeps every render when the library file did not load", async () => {
    // A bad deck stops the library loading, and its file still names r1.
    library.disk = { items: [savedDeck("r1"), { id: "bad" }] }
    await start(true)
    const { usePresentationStore } = await import("@/stores/presentation-store")
    // The operator imports the deck again in this session.
    usePresentationStore.getState().addItems([savedDeck("r1")])
    const { refreshRenderedDeck } = await import("./use-presentations")
    renderTo("r2")
    await refreshRenderedDeck("deck")

    expect(keeps().at(-1)).toBeNull()
  })

  it("still keeps every render in a reloaded window", async () => {
    const first = await start(true)
    renderTo("r2")
    await first.refresh("deck")

    const second = await start(false)
    renderTo("r3")
    await second.refresh("deck")

    expect(keeps().at(-1)).toBeNull()
  })
})
