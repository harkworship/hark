import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const file = vi.hoisted(() => ({
  data: new Map<string, unknown>(),
  saves: 0,
  checkFails: null as string | null,
}))

vi.mock("@tauri-apps/plugin-store", () => ({
  load: () =>
    Promise.resolve({
      get: (key: string) => Promise.resolve(file.data.get(key)),
      set: (key: string, value: unknown) => {
        file.data.set(key, structuredClone(value))
        return Promise.resolve()
      },
      save: () => {
        file.saves++
        return Promise.resolve()
      },
    }),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) =>
    cmd === "check_saved_file" && file.checkFails
      ? Promise.reject(file.checkFails)
      : Promise.resolve(undefined),
}))

type Persist = typeof import("./sermon-summary-persist")
type Store = typeof import("./sermon-summary-store")
let persist: Persist
let summary: Store["useSermonSummaryStore"]

async function boot() {
  vi.resetModules()
  persist = await import("./sermon-summary-persist")
  summary = (await import("./sermon-summary-store")).useSermonSummaryStore
}

beforeEach(() => {
  vi.useFakeTimers()
  file.data.clear()
  file.saves = 0
  file.checkFails = null
})
afterEach(() => vi.useRealTimers())

const draft = () => file.data.get("draft") as { current: unknown; earlier: unknown[] }

describe("the sermon summary draft on disk", () => {
  it("is written a moment after each rewrite and each edit", async () => {
    await boot()
    await persist.hydrateSermonSummary()
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    expect(file.saves).toBe(0)
    await vi.advanceTimersByTimeAsync(600)
    expect(draft().current).toMatchObject({ paragraphs: ["Grace."], words: 120 })

    summary.getState().editPoint(0, "Grace.", "Grace alone.")
    await vi.advanceTimersByTimeAsync(600)
    expect(draft().current).toMatchObject({
      paragraphs: ["Grace alone."],
      mine: [{ replaced: "Grace." }],
    })
  })

  it("is written once for changes that come close together", async () => {
    await boot()
    await persist.hydrateSermonSummary()
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    await vi.advanceTimersByTimeAsync(300)
    summary.getState().editPoint(0, "Grace.", "Grace alone.")
    await vi.advanceTimersByTimeAsync(300)
    summary.getState().editPoint(0, "Grace alone.", "By grace alone.")
    await vi.advanceTimersByTimeAsync(2000)
    expect(file.saves).toBe(1)
    expect(draft().current).toMatchObject({ paragraphs: ["By grace alone."] })
  })

  it("keeps the title through a restart, and reads an older draft that has none", async () => {
    await boot()
    await persist.hydrateSermonSummary()
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1, "Grace alone")
    await persist.flushSermonSummary()
    expect(draft().current).toMatchObject({ title: "Grace alone" })

    const saved = file.data.get("draft") as { current: Record<string, unknown> }
    delete saved.current.title
    file.data.set("draft", saved)
    await boot()
    await persist.hydrateSermonSummary()
    expect(summary.getState().earlier).toMatchObject([{ paragraphs: ["Grace."], title: "" }])
  })

  it("is written at once by the close-time flush", async () => {
    await boot()
    await persist.hydrateSermonSummary()
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    expect(await persist.flushSermonSummary()).toBe(true)
    expect(draft().current).toMatchObject({ paragraphs: ["Grace."] })
  })

  it("leaves no current draft once the points are saved", async () => {
    await boot()
    await persist.hydrateSermonSummary()
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    await persist.flushSermonSummary()
    summary.getState().markSaved(summary.getState().generation, "Grace.")
    await persist.flushSermonSummary()
    expect(draft().current).toBeNull()
  })

  it("comes back on the next launch as an earlier summary, not in the new sermon", async () => {
    await boot()
    await persist.hydrateSermonSummary()
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    summary.getState().editPoint(0, "Grace.", "Grace alone.")
    await persist.flushSermonSummary()

    await boot()
    await persist.hydrateSermonSummary()
    const s = summary.getState()
    expect(s.paragraphs).toEqual([])
    expect(s.earlier).toMatchObject([
      { paragraphs: ["Grace alone."], mine: [{ replaced: "Grace." }], draft: true },
    ])
  })

  it("is cleared from the file when the earlier summary is saved or dismissed", async () => {
    await boot()
    await persist.hydrateSermonSummary()
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    await persist.flushSermonSummary()

    await boot()
    await persist.hydrateSermonSummary()
    const [e] = summary.getState().earlier
    summary.getState().removeEarlier(e!.id)
    await persist.flushSermonSummary()
    expect(draft()).toEqual({ current: null, earlier: [] })
  })

  it("is never written over when the file does not load", async () => {
    file.data.set("draft", { current: { paragraphs: "not a list" }, earlier: [] })
    await boot()
    await expect(persist.hydrateSermonSummary()).rejects.toThrow(/not valid/)
    const before = structuredClone(file.data.get("draft"))
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    await persist.flushSermonSummary()
    await vi.advanceTimersByTimeAsync(600)
    expect(file.saves).toBe(0)
    expect(file.data.get("draft")).toEqual(before)
  })

  const kept = (title: string, more: Record<string, unknown> = {}) => ({
    paragraphs: [`About ${title}.`],
    mine: [null],
    ids: [title],
    dropped: [],
    startedAt: 1000,
    title,
    words: 50,
    ...more,
  })

  it("brings back every earlier summary in order, marking only the ones never finished", async () => {
    file.data.set("draft", {
      current: kept("Now"),
      earlier: [kept("First", { draft: true }), kept("Second"), kept("Third", { draft: "yes" })],
    })
    await boot()
    await persist.hydrateSermonSummary()
    const { earlier } = summary.getState()
    expect(earlier.map((e) => [e.title, e.draft])).toEqual([
      ["First", true],
      ["Second", false],
      ["Third", false],
      ["Now", true],
    ])
    expect(earlier[1]).toMatchObject(kept("Second"))
    // Each can be saved or dismissed on its own.
    expect(new Set(earlier.map((e) => e.id)).size).toBe(4)
    // The one in progress is written as an earlier one, so it can't come back twice.
    await persist.flushSermonSummary()
    expect(draft()).toMatchObject({ current: null })
    expect(draft().earlier).toHaveLength(4)
  })

  it.each([
    ["no time it started", { startedAt: undefined }],
    ["no count of its words", { words: "50" }],
    ["points that aren't words", { paragraphs: [7] }],
    ["fewer names than points", { ids: [] }],
    ["more of the operator's marks than points", { mine: [null, null] }],
  ])(
    "says which earlier summary is damaged, one with %s, and leaves the file be",
    async (_, bad) => {
      const saved = { current: null, earlier: [kept("First"), kept("Second", bad)] }
      file.data.set("draft", saved)
      await boot()
      await expect(persist.hydrateSermonSummary()).rejects.toThrow("Earlier summary 2")
      summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
      await persist.flushSermonSummary()
      expect(file.data.get("draft")).toEqual(saved)
    },
  )

  it.each([
    ["a draft that isn't a record", "Grace."],
    ["earlier summaries that aren't a list", { current: null, earlier: "Grace." }],
  ])("refuses %s, and leaves the file be", async (_, saved) => {
    file.data.set("draft", saved)
    await boot()
    await expect(persist.hydrateSermonSummary()).rejects.toThrow(/not a/)
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    await persist.flushSermonSummary()
    expect(file.data.get("draft")).toEqual(saved)
  })

  it("is never written over when the backend refuses a file that does not parse", async () => {
    file.checkFails = "The file is damaged. A copy was kept."
    await boot()
    await expect(persist.hydrateSermonSummary()).rejects.toMatch(/damaged/)
    summary.getState().applyResult("Grace.", ["Grace."], 120, 1)
    await persist.flushSermonSummary()
    expect(file.saves).toBe(0)
  })
})
