// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}))

import { SlideBackgroundVideo } from "@/components/presentation/slide-view"
import { fileUrl, setMediaRoot } from "@/lib/media-ref"

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  setMediaRoot("/data/hark")
})

function videoSrc(path: string): string | null {
  const host = document.createElement("div")
  const root = createRoot(host)
  act(() =>
    root.render(<SlideBackgroundVideo video={{ path, fit: "cover", loop: true, mute: true }} />),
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
