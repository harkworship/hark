// @vitest-environment jsdom
import { readFileSync } from "fs"
import path from "path"
import { act, createRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { RemoveScroll } from "./no-scroll-lock"

let root: Root | null = null
let host: HTMLDivElement | null = null

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

function mount(node: React.ReactNode) {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(node))
}

describe("no scroll lock", () => {
  // Vitest loads Radix from node_modules without the alias, so the alias
  // itself is what this checks. The app build has no react-remove-scroll.
  it("is what the app gets for react-remove-scroll", () => {
    const config = readFileSync(path.resolve(__dirname, "../../vite.config.ts"), "utf8")
    expect(config).toMatch(
      /"react-remove-scroll": path\.resolve\(__dirname, "\.\/src\/lib\/no-scroll-lock\.tsx"\)/,
    )
  })

  it("renders its child with the ref and props, minus the lock's own", () => {
    const ref = createRef<HTMLDivElement>()
    mount(
      <RemoveScroll ref={ref} allowPinchZoom shards={[]} className="pane" data-x="1">
        <span>inside</span>
      </RemoveScroll>,
    )
    const div = host!.querySelector("div.pane")!
    expect(ref.current).toBe(div)
    expect(div.getAttribute("data-x")).toBe("1")
    expect(div.hasAttribute("allowpinchzoom")).toBe(false)
    expect(div.textContent).toBe("inside")
  })

  it("never cancels a wheel event", () => {
    mount(
      <>
        <div className="behind" />
        <RemoveScroll>
          <div className="inside" />
        </RemoveScroll>
      </>,
    )
    for (const sel of [".behind", ".inside"]) {
      const e = new WheelEvent("wheel", { deltaY: 8, bubbles: true, cancelable: true })
      host!.querySelector(sel)!.dispatchEvent(e)
      expect(e.defaultPrevented).toBe(false)
    }
  })
})
