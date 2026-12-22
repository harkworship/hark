import { afterEach, beforeEach, expect, it, vi } from "vitest"

const disk = vi.hoisted(() => ({
  kit: undefined as unknown,
  /** Why the file does not parse, when it doesn't. */
  corrupt: null as string | null,
  full: false,
  saves: 0,
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) =>
    cmd === "check_saved_file" && disk.corrupt ? Promise.reject(disk.corrupt) : Promise.resolve(),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: async () => ({
    get: async () => disk.kit,
    set: async (_key: string, kit: unknown) => {
      if (disk.full) throw "No space left on device"
      disk.kit = kit
    },
    save: async () => {
      disk.saves++
    },
  }),
}))

/** A fresh copy of the store, as after a restart, with the island it reports to. */
async function restart() {
  vi.resetModules()
  const { island } = await import("@/engine/island")
  return { ...(await import("./brand-store")), error: () => island.get().errors.at(-1) ?? null }
}
const LATER = 1000

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(disk, { kit: undefined, corrupt: null, full: false, saves: 0 })
})
afterEach(() => vi.useRealTimers())

it("keeps the brand kit across a restart", async () => {
  const before = await restart()
  await before.hydrateBrandKit()
  before.useBrandStore.getState().addColour("#38D6FF")
  await vi.advanceTimersByTimeAsync(LATER)
  expect(disk.saves).toBe(1)

  const after = await restart()
  await after.hydrateBrandKit()
  expect(after.brandKit().colours).toEqual(["#38d6ff"])
  expect(after.error()).toBeNull()
})

it("says a kit it can't read did not load, and leaves the saved one alone", async () => {
  disk.kit = { logo: null, colours: ["#38d6ff"], fonts: { verse: null, reference: null } }
  disk.corrupt = "brand-kit.json does not parse"
  const { hydrateBrandKit, useBrandStore, error } = await restart()
  await hydrateBrandKit()
  expect(error()).toMatchObject({ tone: "error", title: "The brand kit did not load" })

  useBrandStore.getState().addColour("#ffffff")
  await vi.advanceTimersByTimeAsync(LATER)
  expect(disk.saves).toBe(0)
  expect(disk.kit).toMatchObject({ colours: ["#38d6ff"] })
})

it("says when a change to the kit is not saved", async () => {
  disk.full = true
  vi.spyOn(console, "error").mockImplementation(() => {})
  const { hydrateBrandKit, useBrandStore, error } = await restart()
  await hydrateBrandKit()
  useBrandStore.getState().addColour("#ffffff")
  await vi.advanceTimersByTimeAsync(LATER)
  expect(error()).toMatchObject({ tone: "error", title: "Could not save the brand kit" })
})
