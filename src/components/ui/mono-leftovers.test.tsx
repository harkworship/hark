// @vitest-environment jsdom
import * as React from "react"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

const { openSettings } = vi.hoisted(() => ({ openSettings: vi.fn() }))
vi.mock("@/lib/settings-dialog", () => ({ openSettings }))

import { ApiKeyPrompt } from "./api-key-prompt"
import { ConfidenceDot } from "./confidence-dot"
import { Slider } from "./slider"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root | null = null
let host: HTMLElement | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = host = null
  document.body.innerHTML = ""
  openSettings.mockClear()
})

function render(ui: ReactNode) {
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root!.render(ui))
  return host
}

describe("ConfidenceDot", () => {
  it("has no coloured glow, so nothing red shows off air", () => {
    for (const confidence of [0.9, 0.6, 0.1]) {
      const el = render(<ConfidenceDot confidence={confidence} />).firstElementChild!
      expect(el.className).not.toMatch(/shadow|oklch/)
      act(() => root!.unmount())
      host!.remove()
      root = host = null
    }
  })
})

describe("Slider thumbs", () => {
  const thumbs = (el: HTMLElement) => el.querySelectorAll('[data-slot="slider-thumb"]').length

  it("draws one thumb when no value is given", () => {
    expect(thumbs(render(<Slider aria-label="Level" />))).toBe(1)
  })

  it("draws one thumb per value", () => {
    expect(thumbs(render(<Slider aria-label="Range" value={[10, 60]} />))).toBe(2)
  })
})

describe("ApiKeyPrompt", () => {
  function Prompt({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
    return <ApiKeyPrompt open onOpenChange={onOpenChange} service="Deepgram" />
  }
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === name)!

  it("titles the dialog in plain text with no chart colours or gradient", () => {
    render(<Prompt onOpenChange={() => {}} />)
    const title = document.querySelector('[data-slot="dialog-title"]')!
    expect(title.textContent).toBe("Deepgram API key required")
    expect(title.querySelector("span")).toBeNull()
    expect(document.body.innerHTML).not.toMatch(/chart-|linear-gradient|bg-linear|shadow-\[/)
  })

  it("keeps the default button variant so action hover and pressed apply", () => {
    render(<Prompt onOpenChange={() => {}} />)
    const classes = button("Open settings").className
    expect(classes).toMatch(/hover:bg-action-hover/)
    expect(classes).toMatch(/active:bg-action-pressed/)
    expect(classes).not.toMatch(/hover:bg-action\//)
  })

  it("opens settings after the dialog has closed, with no timer", async () => {
    vi.useFakeTimers()
    try {
      function Host() {
        const [open, setOpen] = React.useState(true)
        return <ApiKeyPrompt open={open} onOpenChange={setOpen} service="Deepgram" />
      }
      render(<Host />)
      await act(async () => button("Open settings").click())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(document.querySelector('[role="dialog"]')).toBeNull()
      expect(openSettings).toHaveBeenCalledTimes(1)
      expect(openSettings).toHaveBeenCalledWith("api-keys")
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not open settings when it is dismissed with Not now", async () => {
    function Host() {
      const [open, setOpen] = React.useState(true)
      return <ApiKeyPrompt open={open} onOpenChange={setOpen} service="Deepgram" />
    }
    render(<Host />)
    await act(async () => button("Not now").click())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(openSettings).not.toHaveBeenCalled()
  })
})
