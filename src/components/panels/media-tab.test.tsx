// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, exists } = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve([])),
  exists: vi.fn<(path: string) => Promise<boolean>>(),
}))
vi.mock("@tauri-apps/plugin-fs", () => ({ exists }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import type { MediaItem } from "@/types"
import { MediaTab } from "./media-tab"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

const clip: MediaItem = {
  id: "v1",
  kind: "video",
  src: "asset://localhost/clip.mp4",
  path: "/media/clip.mp4",
  name: "Welcome loop",
  fit: "cover",
  loop: true,
  mute: true,
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  invoke.mockClear()
  exists.mockReset()
  useMediaStore.setState({ items: [clip] })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Render the tab, then fail the clip's thumbnail with the file there or not. */
async function failThumbnail(fileThere: boolean) {
  exists.mockResolvedValue(fileThere)
  await act(async () => root.render(<MediaTab />))
  const video = host.querySelector("video")!
  await act(async () => {
    video.dispatchEvent(new Event("error"))
  })
  for (let i = 0; i < 3; i++) await act(async () => {})
  expect(exists).toHaveBeenCalledWith(clip.path)
}

describe("a media tile that won't show", () => {
  it("says the file is missing when it is gone", async () => {
    await failThumbnail(false)
    expect(host.textContent).toContain("File missing")
    expect(host.textContent).not.toContain("Can't play")
  })

  it("says it can't play a file that is there", async () => {
    await failThumbnail(true)
    expect(host.textContent).toContain("Can't play this file")
    expect(host.textContent).not.toContain("File missing")
  })
})

describe("a video tile", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("loads its picture once it scrolls into view, and keeps it", async () => {
    const watchers: ((near: boolean) => void)[] = []
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
          watchers.push((near) => seen([{ isIntersecting: near }]))
        }
        observe() {}
        disconnect() {}
      },
    )
    await act(async () => root.render(<MediaTab />))
    const video = host.querySelector("video")!
    act(() => watchers[0]?.(false))
    expect(video.getAttribute("src")).toBeNull()
    act(() => watchers[0]?.(true))
    expect(video.getAttribute("src")).toBe(clip.src)
    act(() => watchers[0]?.(false))
    expect(video.getAttribute("src")).toBe(clip.src)
  })
})

describe("a double-click on a media tile", () => {
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((b) => b.title === name)!
  const twice = (el: Element) =>
    act(async () => el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
  const onScreen = () => useBroadcastStore.getState().program

  beforeEach(() => useBroadcastStore.getState().clearProgram())
  afterEach(() => {
    useBroadcastStore.getState().clearProgram()
    localStorage.clear()
  })

  it("shows it", async () => {
    await act(async () => root.render(<MediaTab />))
    await twice(host.querySelector('[draggable="true"]')!)
    expect(onScreen()).not.toBeNull()
  })

  it.each(["large", "list"])(
    "shows nothing on a button or in the name, in the %s view",
    async (view) => {
      localStorage.setItem("hark.mediaView", view)
      await act(async () => root.render(<MediaTab />))
      await twice(button("Add to schedule"))
      await act(async () => button("Rename").click())
      await twice(host.querySelector("input:not([type=file])")!)
      expect(onScreen()).toBeNull()
    },
  )
})
