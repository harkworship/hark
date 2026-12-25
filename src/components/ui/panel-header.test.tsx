// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { PanelHeader } from "./panel-header"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root | null = null
let host: HTMLElement | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = null
})

describe("PanelHeader", () => {
  // At the 1024px minimum window a panel can be 240px wide. The title used to
  // wrap to two lines there and the buttons were cut off.
  it("keeps the title on one line and lets the controls query the header width", () => {
    host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
    act(() =>
      root!.render(
        <PanelHeader title="On screen">
          <button type="button">On screen options</button>
        </PanelHeader>,
      ),
    )
    const header = host.querySelector('[data-slot="panel-header"]')!
    const [title, controls] = header.children
    expect(title.textContent).toBe("On screen")
    expect(title.className).toContain("whitespace-nowrap")
    expect(title.className).toContain("shrink-0")
    expect(controls.className).toContain("min-w-0")
    expect(header.className).toContain("@container/panel-header")
  })

  it("puts More last, as a ghost circle named for the piece", () => {
    host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
    act(() =>
      root!.render(
        <PanelHeader title="Schedule" menu={<span>Clear schedule</span>}>
          <span>3</span>
        </PanelHeader>,
      ),
    )
    const header = host.querySelector('[data-slot="panel-header"]')!
    const [title, , more] = header.children
    // Barlow Condensed Medium 20/110%, sentence case, not the old small caps label.
    expect(title.className).toContain("font-display")
    expect(title.className).toContain("text-xl")
    expect(title.className).not.toContain("uppercase")
    expect(more.getAttribute("aria-label")).toBe("Schedule options")
    expect(more.getAttribute("aria-haspopup")).toBe("menu")
    expect(more.className).toContain("size-8")
    expect(more.className).toContain("border-ghost")
    expect(more.className).not.toMatch(/(^|\s)bg-/)
  })
})
