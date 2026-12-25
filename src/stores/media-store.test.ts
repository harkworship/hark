import { beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.hoisted(() => vi.fn())
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}))

/** What is saved in media-library.json. */
const disk = vi.hoisted(() => new Map<string, unknown>())
vi.mock("@/lib/saved-store", async (original) => ({
  ...(await original<typeof import("@/lib/saved-store")>()),
  openStore: () =>
    Promise.resolve({
      get: (key: string) => Promise.resolve(disk.get(key)),
      set: (key: string, value: unknown) => Promise.resolve(void disk.set(key, value)),
      save: () => Promise.resolve(),
    }),
}))

import { deleteLeftovers, hydrateMedia, useMediaStore } from "./media-store"
import type { MediaItem } from "@/types"

const video = (name: string): MediaItem => ({
  id: name,
  kind: "video",
  name,
  path: `/data/media/${name}`,
  src: `asset://localhost/${name}`,
  fit: "cover",
  loop: true,
  mute: true,
})

const clouds = video("clouds.mp4")
const rain = video("rain.mp4")

/** What the backend finds named in the saved files. */
let saved: string[] = []
/** Files that are open somewhere and can't be deleted. */
let busy: string[] = []

function backend(command: string, args: { paths: string[]; path: string }) {
  if (command === "unused_media")
    return Promise.resolve(args.paths.filter((path) => !saved.includes(path)))
  return busy.includes(args.path) ? Promise.reject(new Error("in use")) : Promise.resolve()
}

beforeEach(() => {
  saved = []
  busy = []
  disk.clear()
  useMediaStore.setState({ items: [clouds, rain], leftovers: [] })
  invoke.mockReset().mockImplementation(backend)
})

const deleted = () =>
  invoke.mock.calls.filter(([name]) => name === "delete_media").map(([, args]) => args.path)
const leftovers = () => useMediaStore.getState().leftovers
const remove = (...items: MediaItem[]) =>
  items.forEach((item) => useMediaStore.getState().removeItem(item.id))

describe("removing something from the media library", () => {
  it("leaves the file alone, as an open editor or a running import may use it", () => {
    remove(clouds)
    expect(useMediaStore.getState().items).toEqual([rain])
    expect(leftovers()).toEqual([clouds.path])
    expect(invoke).not.toHaveBeenCalled()
  })

  it("deletes the file at the next start when nothing saved names it", async () => {
    remove(clouds, rain)
    saved = [rain.path]
    await deleteLeftovers()
    expect(deleted()).toEqual([clouds.path])
    expect(leftovers()).toEqual([rain.path])

    saved = []
    await deleteLeftovers()
    expect(deleted()).toEqual([clouds.path, rain.path])
    expect(leftovers()).toEqual([])
  })

  it("goes on to the next file when one can't be deleted, and tries that one again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    remove(clouds, rain)
    busy = [clouds.path]
    await deleteLeftovers()
    expect(leftovers()).toEqual([clouds.path])
    busy = []
    await deleteLeftovers()
    expect(leftovers()).toEqual([])
  })

  it("deletes nothing when the saved files can't be checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    remove(clouds)
    invoke.mockRejectedValue(new Error("no answer"))
    await deleteLeftovers()
    expect(deleted()).toEqual([])
    expect(leftovers()).toEqual([clouds.path])
  })

  it("keeps a file that was imported again", async () => {
    remove(clouds)
    useMediaStore.getState().addItems([{ ...clouds, id: "again" }])
    expect(leftovers()).toEqual([])
    await deleteLeftovers()
    expect(invoke).not.toHaveBeenCalled()
  })

  it("keeps a file that is imported again while the saved files are checked", async () => {
    remove(clouds)
    invoke.mockImplementation((command: string, args: { paths: string[]; path: string }) => {
      useMediaStore.getState().addItems([{ ...clouds, id: "again" }])
      return backend(command, args)
    })
    await deleteLeftovers()
    expect(deleted()).toEqual([])
  })

  it("keeps a file the library has under a name that Windows or a Mac takes for the same", async () => {
    const [composed, apart] = ["Caf\u00e9.mp4", "cafe\u0301.MP4"].map(video)
    useMediaStore.setState({ items: [composed, apart] })
    remove(composed)
    await deleteLeftovers()
    expect(deleted()).toEqual([])

    remove(apart)
    await deleteLeftovers()
    expect(deleted()).toEqual([composed.path, apart.path])
  })

  it("keeps a file a saved file names with its accents written the other way", async () => {
    const composed = video("Caf\u00e9.mp4")
    useMediaStore.setState({ items: [composed] })
    saved = [video("Cafe\u0301.mp4").path]
    remove(composed)
    await deleteLeftovers()
    expect(deleted()).toEqual([])
  })
})

it("remembers what is still on the disk after a restart", async () => {
  useMediaStore.setState({ items: [] })
  disk.set("leftovers", ["/data/media/rain.mp4", 7])
  await hydrateMedia()
  expect(useMediaStore.getState().leftovers).toEqual(["/data/media/rain.mp4"])

  vi.useFakeTimers()
  try {
    await deleteLeftovers()
    await vi.advanceTimersByTimeAsync(1000)
    expect(disk.get("leftovers")).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

it("has everything set on a clip back at the next start", async () => {
  /** Hark as it starts, with the library read from the disk. */
  const start = async () => {
    vi.resetModules()
    const store = await import("./media-store")
    await store.hydrateMedia()
    return store
  }
  const set: MediaItem = {
    ...clouds,
    src: `asset://localhost/${encodeURIComponent(clouds.path)}`,
    fit: "contain",
    loop: false,
    mute: false,
    volume: 0.4,
    onEnd: "black",
    inPoint: 12,
    outPoint: 95,
    frame: { zoom: 1.5, x: 0.2, y: 0.8, flip: true, brightness: 10, contrast: -10 },
    addedAt: 1_700_000_000_000,
  }
  const first = await start()
  first.useMediaStore.setState({ items: [set] })
  await first.flushMedia()

  expect((await start()).useMediaStore.getState().items).toEqual([set])
})
