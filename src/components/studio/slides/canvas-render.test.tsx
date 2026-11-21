// @vitest-environment jsdom
import { act, Profiler } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => Promise.resolve(cmd === "list_system_fonts" ? [] : undefined)),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { TooltipProvider } from "@/components/ui/tooltip"
import { usePresentationStore } from "@/stores/presentation-store"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { SlidesCanvas } from "./canvas"
import { studioUi } from "./studio-ui"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const ps = () => usePresentationStore.getState()

class SizedObserver {
  private cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb
  }
  observe(target: Element) {
    this.cb(
      [{ target, contentRect: { width: 1280, height: 720 } } as unknown as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    )
  }
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = SizedObserver as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
})

let root: Root
let host: HTMLElement
let commits = 0

beforeEach(() => {
  studioUi.reset()
  ps().openNew()
  ps().insertSlide(null)
  ps().insertSlide(null)
  ps().setActiveSlide(ps().draft!.slides[0].id)
  ps().addText()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  commits = 0
  act(() =>
    root.render(
      <TooltipProvider>
        <Profiler id="canvas" onRender={() => commits++}>
          <SlidesCanvas />
        </Profiler>
      </TooltipProvider>,
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  usePresentationStore.setState({ isEditorOpen: false, draft: null })
})

/** Commits the canvas made while `change` ran. */
function rendersDuring(change: () => void): number {
  const before = commits
  act(change)
  return commits - before
}

describe("the Slides canvas subscription", () => {
  it("renders when the slide in view changes, so the count means something", () => {
    const id = ps().draft!.slides[0].elements[0].id
    expect(rendersDuring(() => ps().updateElement(id, { x: 10 }))).toBeGreaterThan(0)
  })

  it("does not render for a change to a slide that is not in view", () => {
    const other = ps().draft!.slides[1]
    expect(
      rendersDuring(() => {
        ps().setSlidesHidden([other.id], true)
        ps().setSlidesTransition([other.id], { ...DEFAULT_TRANSITION, type: "fade" })
      }),
    ).toBe(0)
  })

  it("does not render for the title or for fields outside the deck", () => {
    expect(
      rendersDuring(() => {
        ps().setTitle("Easter")
        usePresentationStore.setState({ items: [], activeThemeId: "x" })
      }),
    ).toBe(0)
  })
})
