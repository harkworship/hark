import { beforeEach, describe, expect, it, vi } from "vitest"

const saved = vi.hoisted(() => ({ data: {} as Record<string, unknown>, writes: 0, broken: false }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => {
    if (saved.broken) return Promise.reject(new Error("bad file"))
    return Promise.resolve({
      get: (key: string) => Promise.resolve(saved.data[key]),
      set: (key: string, value: unknown) => {
        saved.data[key] = value
        return Promise.resolve()
      },
      save: () => {
        saved.writes++
        return Promise.resolve()
      },
    })
  }),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

beforeEach(() => {
  vi.resetModules()
  saved.data = {}
  saved.writes = 0
  saved.broken = false
})

describe("the saved alert look and words", () => {
  it("comes back as it was left, and writes nothing it was not asked to", async () => {
    saved.data = { look: { band: "#000000", size: "huge" }, words: ["Lunch"] }
    const { flushAlerts, hydrateAlerts, useAlerts } = await import("./alert-store")
    await hydrateAlerts()
    expect(useAlerts.getState().look).toMatchObject({ band: "#000000", size: 72 })
    expect(useAlerts.getState().words).toEqual(["Lunch"])
    await flushAlerts()
    expect(saved.writes).toBe(0)
  })

  it("saves a change when Hark closes before the usual moment has passed", async () => {
    const { flushAlerts, hydrateAlerts, useAlerts } = await import("./alert-store")
    await hydrateAlerts()
    useAlerts.getState().setLook({ place: "bottom" })
    useAlerts.getState().setWords(["Car"])
    await flushAlerts()
    expect(saved.data.look).toMatchObject({ place: "bottom" })
    expect(saved.data.words).toEqual(["Car"])
    expect(saved.writes).toBe(1)
  })

  it("says so and leaves the file alone when it can't be read", async () => {
    saved.broken = true
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { flushAlerts, hydrateAlerts, useAlerts } = await import("./alert-store")
    const { island } = await import("@/engine/island")
    await hydrateAlerts()
    expect(JSON.stringify(island.get())).toContain("did not load")
    useAlerts.getState().setLook({ place: "bottom" })
    await flushAlerts()
    expect(saved.writes).toBe(0)
  })

  it("does not write an alert that is only on the screen", async () => {
    const { flushAlerts, hydrateAlerts, useAlerts } = await import("./alert-store")
    await hydrateAlerts()
    useAlerts.setState({ up: null })
    await flushAlerts()
    expect(saved.writes).toBe(0)
  })
})
