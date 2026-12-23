import { beforeEach, describe, expect, it, vi } from "vitest"

const disk: Record<string, unknown> = {}
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: () =>
    Promise.resolve({
      get: (key: string) => Promise.resolve(disk[key]),
      set: vi.fn(),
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

describe("the saved NDI outputs", () => {
  beforeEach(() => {
    vi.resetModules()
    for (const key of Object.keys(disk)) delete disk[key]
  })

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
