import { beforeEach, describe, expect, it, vi } from "vitest"

const mockGet = vi.fn()

vi.mock("@tauri-apps/plugin-store", () => ({
  load: () => Promise.resolve({ get: mockGet, set: vi.fn(), save: vi.fn() }),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => Promise.resolve(undefined),
  convertFileSrc: (path: string) => `asset://${path}`,
}))

const video = (id: string, volume: unknown) => ({
  id,
  kind: "video",
  path: `/${id}.mp4`,
  name: id,
  fit: "cover",
  loop: false,
  mute: false,
  volume,
})

/** Saved volumes as they load, keyed by clip id. A video's volume must be 0 to 1 or setting it throws. */
const VOLUMES = [
  ["loud", 2, 1],
  ["negative", -0.5, 0],
  ["half", 0.5, 0.5],
  ["none", undefined, undefined],
  ["nan", Number.NaN, undefined],
  ["text", "1", undefined],
] as const

describe("saved video volume", () => {
  beforeEach(() => {
    mockGet.mockReset()
    vi.resetModules()
  })

  it("is kept between 0 and 1 when the media library loads", async () => {
    mockGet.mockResolvedValue(VOLUMES.map(([id, saved]) => video(id, saved)))
    const { hydrateMedia, useMediaStore } = await import("./media-store")
    await hydrateMedia()

    const items = useMediaStore.getState().items
    for (const [id, , loaded] of VOLUMES)
      expect(items.find((m) => m.id === id)?.volume, id).toBe(loaded)
    expect(items.find((m) => m.id === "nan")).not.toHaveProperty("volume")
  })

  it("is kept between 0 and 1 when the service plan loads", async () => {
    mockGet.mockResolvedValue(
      VOLUMES.map(([id, saved]) => ({
        kind: "media",
        id: `m-${id}`,
        media: { ...video(id, saved), src: `asset:///${id}.mp4` },
        source: "manual",
        confidence: 1,
        addedAt: 0,
      })),
    )
    const { hydrateSchedule, useScheduleStore } = await import("./schedule-store")
    await hydrateSchedule()

    const items = useScheduleStore.getState().items
    for (const [id, , loaded] of VOLUMES) {
      const item = items.find((i) => i.id === `m-${id}`)
      expect(item?.kind === "media" && item.media.volume, id).toBe(loaded)
    }
  })
})
