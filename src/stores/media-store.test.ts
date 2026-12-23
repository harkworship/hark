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

import { useBroadcastStore } from "./broadcast-store"
import { deleteLeftovers, hydrateMedia, useMediaStore } from "./media-store"
import { blankPresentation, usePresentationStore } from "./presentation-store"
import { useScheduleStore } from "./schedule-store"
import type { MediaItem } from "@/types"

const PATH = "/data/media/clouds.mp4"
const SRC = `asset://localhost/${encodeURIComponent(PATH)}`

const clouds = {
  id: "m1",
  kind: "video",
  name: "clouds",
  path: PATH,
  src: SRC,
  fit: "cover",
  loop: true,
  mute: true,
} as MediaItem

const countdown = { endsAtEpochMs: 1, message: "Starting soon", onZero: "hold" } as const

const backdrop = { path: PATH, fit: "cover", loop: true, mute: true } as const

const start = {
  broadcast: useBroadcastStore.getState(),
  decks: usePresentationStore.getState(),
  schedule: useScheduleStore.getState(),
}

/** What the backend finds named in the saved files. */
let saved: string[] = []
/** The file is open somewhere and can't be deleted. */
let busy = false

function backend(command: string, args: { paths: string[] }) {
  if (command === "unused_media")
    return Promise.resolve(args.paths.filter((path) => !saved.includes(path)))
  return busy ? Promise.reject(new Error("in use")) : Promise.resolve()
}

beforeEach(() => {
  saved = []
  busy = false
  useBroadcastStore.setState(start.broadcast, true)
  usePresentationStore.setState(start.decks, true)
  useScheduleStore.setState(start.schedule, true)
  useMediaStore.setState({ items: [clouds], leftovers: [] })
  invoke.mockReset().mockImplementation(backend)
})

const deleted = () => invoke.mock.calls.filter(([name]) => name === "delete_media").length

/** Remove the video from the library, and say whether its file was deleted too. */
async function fileGoesToo(): Promise<boolean> {
  useMediaStore.getState().removeItem("m1")
  expect(useMediaStore.getState().items).toEqual([])
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
  await deleteLeftovers()
  const gone = deleted() > 0
  expect(useMediaStore.getState().leftovers).toEqual(gone ? [] : [PATH])
  return gone
}

describe("removing something from the media library", () => {
  it("deletes its file when nothing uses it", async () => {
    expect(await fileGoesToo()).toBe(true)
    expect(invoke).toHaveBeenCalledWith("delete_media", { path: PATH })
  })

  it("keeps a file only a saved file names, such as a deck that can't be opened", async () => {
    saved = [PATH]
    expect(await fileGoesToo()).toBe(false)
  })

  it("deletes a file it kept once nothing uses it any more", async () => {
    saved = [PATH]
    expect(await fileGoesToo()).toBe(false)
    saved = []
    await deleteLeftovers()
    expect(invoke).toHaveBeenLastCalledWith("delete_media", { path: PATH })
    expect(useMediaStore.getState().leftovers).toEqual([])
  })

  it("tries again later when the file couldn't be deleted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    busy = true
    useMediaStore.getState().removeItem("m1")
    await deleteLeftovers()
    expect(useMediaStore.getState().leftovers).toEqual([PATH])
    busy = false
    await deleteLeftovers()
    expect(useMediaStore.getState().leftovers).toEqual([])
  })

  it("leaves a file that was imported again since", async () => {
    saved = [PATH]
    expect(await fileGoesToo()).toBe(false)
    saved = []
    useMediaStore.getState().addItems([clouds])
    await deleteLeftovers()
    expect(deleted()).toBe(0)
    expect(useMediaStore.getState().leftovers).toEqual([])
  })

  it("keeps the file a theme plays behind the words", async () => {
    const [theme] = useBroadcastStore.getState().themes
    const moving = {
      ...theme,
      id: "moving",
      background: { ...theme.background, type: "video" as const, video: backdrop },
    }
    useBroadcastStore.setState((s) => ({ themes: [...s.themes, moving] }))
    expect(await fileGoesToo()).toBe(false)
  })

  it("keeps the file of a schedule row", async () => {
    useScheduleStore.getState().addMedia(clouds)
    expect(await fileGoesToo()).toBe(false)
  })

  it("keeps the file behind a countdown on screen", async () => {
    useBroadcastStore.setState({
      programCountdown: { ...countdown, backgroundVideoPath: PATH },
    })
    expect(await fileGoesToo()).toBe(false)
  })

  it("keeps the file Blank is holding", async () => {
    useBroadcastStore.setState({ preBlackMedia: clouds })
    expect(await fileGoesToo()).toBe(false)
  })

  it("keeps a video a deck plays, named by its path", async () => {
    const deck = blankPresentation()
    deck.slides[0].background = {
      type: "video",
      color: "#000000",
      video: { ...backdrop, src: SRC },
    }
    usePresentationStore.setState({ items: [deck] })
    expect(await fileGoesToo()).toBe(false)
  })

  it("keeps a photo a deck shows, named by its address", async () => {
    const deck = blankPresentation()
    deck.slides[0].background = {
      type: "image",
      color: "#000000",
      image: { src: SRC, fit: "cover" },
    }
    usePresentationStore.setState({ items: [deck] })
    expect(await fileGoesToo()).toBe(false)
  })
})

it("remembers what is still on the disk after a restart", async () => {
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
