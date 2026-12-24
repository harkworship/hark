import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const disk: Record<string, unknown> = {}
/** Every source name written for the audience feed, in order. */
const namesWritten: unknown[] = []
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: () =>
    Promise.resolve({
      get: (key: string) => Promise.resolve(disk[key]),
      set: (key: string, value: unknown) => {
        disk[key] = value
        if (key === "audience") namesWritten.push((value as { sourceName: string }).sourceName)
        return Promise.resolve()
      },
      save: vi.fn(() => Promise.resolve()),
    }),
}))

/** What the two outputs look like once `saved` has loaded into a fresh store. */
async function loaded(saved: Record<string, unknown>) {
  Object.assign(disk, saved)
  const { hydrateNdi, useNdiStore } = await import("./ndi-store")
  await hydrateNdi()
  const { audience, stage } = useNdiStore.getState()
  return { audience, stage }
}

beforeEach(() => {
  vi.resetModules()
  for (const key of Object.keys(disk)) delete disk[key]
  namesWritten.length = 0
})

describe("the saved NDI outputs", () => {
  it("come back as they were saved, and always off", async () => {
    const saved = {
      sourceName: "Church stream",
      resolution: "r1080p",
      frameRate: "fps5994",
      alphaMode: "premultipliedAlpha",
    }
    const { audience, stage } = await loaded({ audience: { ...saved, enabled: true } })
    expect(audience).toEqual({ ...saved, enabled: false })
    expect(stage).toMatchObject({ sourceName: "Hark (Stage)", alphaMode: "noneOpaque" })
  })

  it("keep their usual setting where the file holds one NDI can't use", async () => {
    const { audience, stage } = await loaded({
      audience: { sourceName: "  ", resolution: "r8k", frameRate: 30, alphaMode: "straightAlpha" },
      stage: "damaged",
    })
    expect(audience).toEqual({
      enabled: false,
      sourceName: "Hark (Audience)",
      resolution: "r720p",
      frameRate: "fps30",
      alphaMode: "straightAlpha",
    })
    expect(stage).toEqual({
      enabled: false,
      sourceName: "Hark (Stage)",
      resolution: "r720p",
      frameRate: "fps30",
      alphaMode: "noneOpaque",
    })
  })
})

describe("saving the NDI outputs", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  async function typing(...names: string[]) {
    const { flushNdi, hydrateNdi, useNdiStore } = await import("./ndi-store")
    await hydrateNdi()
    for (const sourceName of names) {
      useNdiStore.getState().setOutput("audience", { sourceName })
      await vi.advanceTimersByTimeAsync(100)
    }
    return { flushNdi, useNdiStore }
  }

  it("writes a source name once, when the typing stops", async () => {
    await typing("C", "Ch", "Chu", "Church")
    expect(namesWritten).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(namesWritten).toEqual(["Church"])
  })

  it("writes a change still waiting when Hark closes, and nothing when none is", async () => {
    const { flushNdi } = await typing("Church")
    await flushNdi()
    expect(namesWritten).toEqual(["Church"])
    await flushNdi()
    await vi.advanceTimersByTimeAsync(1000)
    expect(namesWritten).toEqual(["Church"])
  })

  it("never saves that a feed was on, so Hark doesn't send by itself next time", async () => {
    const { flushNdi, useNdiStore } = await typing()
    useNdiStore.getState().setOutput("stage", { enabled: true, resolution: "r1080p" })
    await flushNdi()
    expect(disk.stage).toEqual({
      sourceName: "Hark (Stage)",
      resolution: "r1080p",
      frameRate: "fps30",
      alphaMode: "noneOpaque",
    })
  })
})

describe("the word about see-through", () => {
  it("comes the first time a see-through feed starts, and never again after a restart", async () => {
    const first = await import("./ndi-store")
    await first.hydrateNdi()
    expect(first.firstSeeThroughStart()).toBe(true)
    expect(first.firstSeeThroughStart()).toBe(false)
    await vi.waitFor(() => expect(disk.seeThroughTold).toBe(true))
    vi.resetModules()
    const next = await import("./ndi-store")
    await next.hydrateNdi()
    expect(next.firstSeeThroughStart()).toBe(false)
  })
})
