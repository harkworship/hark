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

// jsdom has no container queries, so this checks the classes that make the
// header compact. Measured in Chrome, the title and full controls need 210px
// inside the header's padding, so they go compact below 16rem (256px). A
// 1280px window gives a 288px header and keeps the full Take. A 1024px window
// gives 160px and goes compact.
const NARROW = "@max-3xs/panel-header:"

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

  it("keeps Take readable and off the title in a narrow header", async () => {
    await act(async () => root.render(<PreviewPanel />))
    const header = document.querySelector<HTMLElement>('[data-slot="panel-header"]')!

    // The controls wrap under the title rather than covering it.
    expect(header.className).toContain("flex-wrap")
    // The header is the container, so a container variant on it never applies.
    expect(header.className).not.toContain("@max-")
    expect(header.firstElementChild!.className).toContain("whitespace-nowrap")

    const take = [...header.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Take"),
    )!
    expect(take.className).toContain(`${NARROW}px-2.5`)
    // The key hint and arrow leave; the word Take stays.
    expect(take.querySelector("kbd")!.className).toContain(`${NARROW}hidden`)
    expect(take.querySelector("svg")!.getAttribute("class")).toContain(`${NARROW}hidden`)

    expect(header.querySelector('button[aria-label="Clear preview"]')).not.toBeNull()
  })

  it("fits the frame to both the body's width and height", async () => {
    // The empty state sits in the body when nothing is cued, so cue a verse.
    useBroadcastStore.setState({
      preview: { reference: "John 3:16", text: "For God so loved the world", translation: "KJV" },
    } as never)
    await act(async () => root.render(<PreviewPanel />))
    const body = document.querySelector('[data-slot="preview-panel"]')!.lastElementChild!
    const frame = body.firstElementChild!
    expect(body.className).toContain("[container-type:size]")
    expect(frame.className).toContain("w-[min(100cqw,100cqh*16/9)]")
    expect(frame.className).not.toMatch(/(^|\s)w-full(\s|$)/)
  })
})
