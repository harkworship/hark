import { beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
)
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}))

import { useBroadcastStore } from "./broadcast-store"
import { useMediaStore } from "./media-store"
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

beforeEach(() => {
  useBroadcastStore.setState(start.broadcast, true)
  usePresentationStore.setState(start.decks, true)
  useScheduleStore.setState(start.schedule, true)
  useMediaStore.setState({ items: [clouds] })
  invoke.mockClear()
})

/** Remove the video from the library, and say whether its file was deleted too. */
function fileGoesToo(): boolean {
  useMediaStore.getState().removeItem("m1")
  expect(useMediaStore.getState().items).toEqual([])
  return invoke.mock.calls.some(([name]) => name === "delete_media")
}

describe("removing something from the media library", () => {
  it("deletes its file when nothing uses it", () => {
    expect(fileGoesToo()).toBe(true)
    expect(invoke).toHaveBeenCalledWith("delete_media", { path: PATH })
  })

  it("keeps the file a theme plays behind the words", () => {
    const [theme] = useBroadcastStore.getState().themes
    const moving = {
      ...theme,
      id: "moving",
      background: { ...theme.background, type: "video" as const, video: backdrop },
    }
    useBroadcastStore.setState((s) => ({ themes: [...s.themes, moving] }))
    expect(fileGoesToo()).toBe(false)
  })

  it("keeps the file of a schedule row", () => {
    useScheduleStore.getState().addMedia(clouds)
    expect(fileGoesToo()).toBe(false)
  })

  it("keeps the file behind a countdown on screen", () => {
    useBroadcastStore.setState({
      programCountdown: { ...countdown, backgroundVideoPath: PATH },
    })
    expect(fileGoesToo()).toBe(false)
  })

  it("keeps the file Blank is holding", () => {
    useBroadcastStore.setState({ preBlackMedia: clouds })
    expect(fileGoesToo()).toBe(false)
  })

  it("keeps a video a deck plays, named by its path", () => {
    const deck = blankPresentation()
    deck.slides[0].background = {
      type: "video",
      color: "#000000",
      video: { ...backdrop, src: SRC },
    }
    usePresentationStore.setState({ items: [deck] })
    expect(fileGoesToo()).toBe(false)
  })

  it("keeps a photo a deck shows, named by its address", () => {
    const deck = blankPresentation()
    deck.slides[0].background = {
      type: "image",
      color: "#000000",
      image: { src: SRC, fit: "cover" },
    }
    usePresentationStore.setState({ items: [deck] })
    expect(fileGoesToo()).toBe(false)
  })
})
