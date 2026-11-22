// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

import { FrameControls } from "./frame-controls"
import type { MediaItem } from "@/types"

const photo: MediaItem = {
  id: "p1",
  kind: "image",
  src: "asset://photo.jpg",
  path: "/photo.jpg",
  name: "photo",
  fit: "contain",
  loop: false,
  mute: false,
}

describe("frame controls", () => {
  let root: Root
  let host: HTMLDivElement
  const apply = vi.fn()

  const render = (media: MediaItem) =>
    act(() => root.render(<FrameControls media={media} apply={apply} />))
  const button = (title: string) => host.querySelector<HTMLButtonElement>(`[title="${title}"]`)!

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    apply.mockClear()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("zooms in a step and says the zoom", async () => {
    await render(photo)
    expect(host.textContent).toContain("100%")
    expect(button("Zoom out").disabled).toBe(true)
    act(() => button("Zoom in").click())
    expect(apply).toHaveBeenCalledWith({ frame: expect.objectContaining({ zoom: 1.25, x: 0.5 }) })
  })

  it("moves the zoomed part with the arrow keys and resets with 0", async () => {
    await render({
      ...photo,
      frame: { zoom: 2, x: 0.5, y: 0.5, flip: false, brightness: 0, contrast: 0 },
    })
    const pad = host.querySelector<HTMLElement>('[role="group"]')!
    expect(host.querySelector('[data-slot="frame-window"]')).not.toBeNull()
    act(() => pad.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })))
    expect(apply).toHaveBeenLastCalledWith({ frame: expect.objectContaining({ x: 0.45, zoom: 2 }) })
    act(() => pad.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true })))
    expect(apply).toHaveBeenLastCalledWith({ frame: expect.objectContaining({ zoom: 1, x: 0.5 }) })
  })

  it("mirrors, and offers Reset only once something is changed", async () => {
    await render(photo)
    expect(host.textContent).not.toContain("Reset")
    act(() => button("Mirror left to right").click())
    expect(apply).toHaveBeenCalledWith({ frame: expect.objectContaining({ flip: true }) })
    await render({
      ...photo,
      frame: { zoom: 1, x: 0.5, y: 0.5, flip: true, brightness: 0, contrast: 0 },
    })
    act(() => button("Back to the picture as fitted").click())
    expect(apply).toHaveBeenLastCalledWith({ frame: undefined })
  })
})
