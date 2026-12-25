// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}))

import { SlideBackgroundVideo, SlideView } from "@/components/presentation/slide-view"
import { fileUrl, setMediaRoot } from "@/lib/media-ref"
import type { Slide } from "@/types/presentation"

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  setMediaRoot("/data/hark")
})

function videoSrc(path: string): string | null {
  const host = document.createElement("div")
  const root = createRoot(host)
  act(() =>
    root.render(
      <SlideBackgroundVideo video={{ path, fit: "cover", loop: true, mute: true }} videos="play" />,
    ),
  )
  const src = host.querySelector("video")?.getAttribute("src") ?? null
  act(() => root.unmount())
  return src
}

describe("video paths", () => {
  it("draws a deck-media ref from the deck picture folder", () => {
    expect(videoSrc("deck-media/0123456789abcdef.mp4")).toBe(
      "asset://localhost//data/hark/deck-media/0123456789abcdef.mp4",
    )
  })

  it("still draws a media library path as it is", () => {
    expect(videoSrc("/data/hark/media/loop.mp4")).toBe(
      "asset://localhost//data/hark/media/loop.mp4",
    )
  })

  it("names the file for every video extension a deck can carry", () => {
    for (const ext of ["mp4", "webm", "mov", "m4v", "mkv", "ogv"]) {
      expect(fileUrl(`deck-media/0123456789abcdef.${ext}`)).toBe(
        `asset://localhost//data/hark/deck-media/0123456789abcdef.${ext}`,
      )
    }
  })
})

/** A slide with sound on both its background video and a video placed on it. */
const loud = {
  id: "s",
  background: {
    type: "video",
    color: "#000000",
    gradient: null,
    video: { path: "/m/back.mp4", fit: "cover", loop: true, mute: false },
  },
  elements: [
    {
      id: "v",
      type: "video",
      path: "/m/clip.mp4",
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      rotation: 0,
      opacity: 1,
      zIndex: 1,
      fit: "contain",
      loop: false,
      mute: false,
    },
  ],
} as unknown as Slide

function videosOf(videos: "play" | "still") {
  const host = document.createElement("div")
  const root = createRoot(host)
  act(() => root.render(<SlideView slide={loud} videos={videos} />))
  const found = [...host.querySelectorAll("video")]
  act(() => root.unmount())
  return found
}

describe("videos on a slide", () => {
  it("stand still and silent in a thumbnail", () => {
    const found = videosOf("still")
    expect(found).toHaveLength(2)
    for (const v of found) {
      expect(v.autoplay).toBe(false)
      expect(v.loop).toBe(false)
      expect(v.muted).toBe(true)
      expect(v.preload).toBe("metadata")
    }
  })

  it("play with their sound where the slide is shown", () => {
    const found = videosOf("play")
    expect(found.map((v) => [v.autoplay, v.muted])).toEqual([
      [true, false],
      [true, false],
    ])
  })
})
