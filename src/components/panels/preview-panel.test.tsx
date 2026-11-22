// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { PreviewPanel } from "./preview-panel"
import { useBroadcastStore } from "@/stores"

describe("preview header", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("shows a Glacier Show button with the key hint, and steps the cue with the round arrows", async () => {
    useBroadcastStore.setState({
      preview: { reference: "John 3:16", text: "For God so loved the world", translation: "KJV" },
    } as never)
    await act(async () => root.render(<PreviewPanel />))
    const controls = document.querySelector('[data-slot="preview-controls"]')!
    const show = controls.querySelector<HTMLButtonElement>("button")!
    expect(show.textContent).toContain("Show")
    expect(show.getAttribute("data-variant")).toBe("default")
    expect(show.getAttribute("aria-keyshortcuts")).toBe("Space Enter")
    const round = [...controls.querySelectorAll("button")].slice(1)
    expect(round.map((b) => b.getAttribute("aria-label"))).toEqual(["Previous item", "Next item"])
    for (const b of round) expect(b.getAttribute("data-variant")).toBe("secondary")
    expect(document.querySelector('[data-slot="badge"]')!.textContent).toBe("Next")
  })

  it("disables Show with nothing cued and keeps Clear preview in the ··· menu", async () => {
    useBroadcastStore.setState({ preview: null, previewMedia: null, previewSlide: null })
    await act(async () => root.render(<PreviewPanel />))
    const show = document.querySelector<HTMLButtonElement>('[data-slot="preview-controls"] button')!
    expect(show.disabled).toBe(true)
    expect(document.querySelector('[data-slot="badge"]')).toBeNull()
    const header = document.querySelector('[data-slot="panel-header"]')!
    expect(header.querySelector('button[aria-label="Clear preview"]')).toBeNull()
    expect(header.querySelector('[data-slot="piece-menu"]')).not.toBeNull()
  })

  it("fits the frame to both the body's width and height", async () => {
    // The empty state sits in the body when nothing is cued, so cue a verse.
    useBroadcastStore.setState({
      preview: { reference: "John 3:16", text: "For God so loved the world", translation: "KJV" },
    } as never)
    await act(async () => root.render(<PreviewPanel />))
    const body = document.querySelector('[data-slot="preview-monitor"]')!
    const frame = body.firstElementChild!
    expect(body.className).toContain("[container-type:size]")
    expect(frame.className).toContain("w-[min(100cqw,100cqh*16/9)]")
    expect(frame.className).not.toMatch(/(^|\s)w-full(\s|$)/)
  })
})
