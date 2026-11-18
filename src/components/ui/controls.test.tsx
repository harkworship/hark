// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { Button } from "./button"
import { RadioGroup, RadioGroupItem } from "./radio-group"
import { Slider } from "./slider"
import { Switch } from "./switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root | null = null
let host: HTMLElement | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // Radix measures the slider thumb; jsdom has no ResizeObserver.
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
})

function render(ui: ReactNode) {
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root!.render(ui))
  return host
}

/** Press a key, then let Radix's roving focus (moved on a timer) settle. */
async function key(el: Element, k: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe("Button", () => {
  // Leading-icon padding keys off svg:first-child, which skips text nodes.
  const leadingIcon = (el: HTMLElement) => el.querySelector("button > svg:first-child")

  it("treats an icon after the label as trailing", () => {
    const el = render(
      <Button>
        Next
        <svg />
      </Button>,
    )
    expect(leadingIcon(el)).toBeNull()
    expect(el.textContent).toBe("Next")
  })

  it("treats an icon before the label as leading", () => {
    const el = render(
      <Button>
        <svg />
        Back
      </Button>,
    )
    expect(leadingIcon(el)).not.toBeNull()
  })

  it("keeps text and numbers in one run so their spaces survive the flex gap", () => {
    const n = 3
    const el = render(<Button>Add {n} verses</Button>)
    const spans = el.querySelectorAll("button > span")
    expect(spans).toHaveLength(1)
    expect(spans[0].textContent).toBe("Add 3 verses")
  })

  it("gives outline circles the 3:1 control edge", () => {
    const el = render(
      <Button variant="outline" size="icon">
        <svg />
      </Button>,
    )
    const cls = el.querySelector("button")!.className
    expect(cls).toContain("border-control-line")
    expect(cls).not.toContain("border-ghost")
  })
})

describe("Switch", () => {
  it("turns on and off when clicked and reports each change", () => {
    const change = vi.fn()
    const el = render(<Switch aria-label="Loop" onCheckedChange={change} />)
    const sw = el.querySelector('[role="switch"]') as HTMLButtonElement

    expect(sw.getAttribute("aria-checked")).toBe("false")
    act(() => sw.click())
    expect(sw.getAttribute("aria-checked")).toBe("true")
    expect(sw.dataset.state).toBe("checked")
    act(() => sw.click())
    expect(change.mock.calls).toEqual([[true], [false]])
  })

  it("ignores clicks while disabled", () => {
    const change = vi.fn()
    const el = render(<Switch aria-label="Loop" disabled onCheckedChange={change} />)
    act(() => (el.querySelector('[role="switch"]') as HTMLButtonElement).click())
    expect(change).not.toHaveBeenCalled()
  })
})

describe("RadioGroup", () => {
  it("moves the choice with the arrow keys", async () => {
    const change = vi.fn()
    const el = render(
      <RadioGroup defaultValue="a" onValueChange={change}>
        <RadioGroupItem value="a" aria-label="A" />
        <RadioGroupItem value="b" aria-label="B" />
      </RadioGroup>,
    )
    const [a, b] = el.querySelectorAll('[role="radio"]') as NodeListOf<HTMLButtonElement>
    act(() => a.focus())
    await key(a, "ArrowDown")

    expect(document.activeElement).toBe(b)
    expect(b.getAttribute("aria-checked")).toBe("true")
    expect(change).toHaveBeenLastCalledWith("b")
  })
})

describe("Tabs", () => {
  it("activates the next tab with ArrowRight and marks it with the selection tokens", async () => {
    const el = render(
      <Tabs defaultValue="songs">
        <TabsList>
          <TabsTrigger value="songs">Songs</TabsTrigger>
          <TabsTrigger value="media">Media</TabsTrigger>
        </TabsList>
        <TabsContent value="songs">song list</TabsContent>
        <TabsContent value="media">media list</TabsContent>
      </Tabs>,
    )
    const [songs, media] = el.querySelectorAll('[role="tab"]') as NodeListOf<HTMLButtonElement>
    act(() => songs.focus())
    await key(songs, "ArrowRight")

    expect(document.activeElement).toBe(media)
    expect(media.getAttribute("aria-selected")).toBe("true")
    expect(el.querySelector('[role="tabpanel"][data-state="active"]')?.textContent).toBe(
      "media list",
    )
    expect(media.className).toContain("data-active:bg-sel")
    expect(media.className).toContain("data-active:text-sel-text")
    // Tab from the list lands on the panel, so it needs the focus ring.
    const panel = el.querySelector('[role="tabpanel"][data-state="active"]')!
    expect(panel.getAttribute("tabindex")).toBe("0")
    expect(panel.className).toContain("focus-visible:shadow-focus")
  })
})

describe("Slider", () => {
  it("steps with the arrow keys and jumps with Home and End", async () => {
    const change = vi.fn()
    const el = render(
      <Slider aria-label="Volume" defaultValue={[50]} step={5} onValueChange={change} />,
    )
    const thumb = el.querySelector('[role="slider"]') as HTMLElement

    await key(thumb, "ArrowRight")
    expect(thumb.getAttribute("aria-valuenow")).toBe("55")
    await key(thumb, "ArrowLeft")
    await key(thumb, "ArrowLeft")
    expect(thumb.getAttribute("aria-valuenow")).toBe("45")
    await key(thumb, "End")
    expect(thumb.getAttribute("aria-valuenow")).toBe("100")
    await key(thumb, "Home")
    expect(change).toHaveBeenLastCalledWith([0])
  })

  it("gives the 20px thumb a larger hit area", () => {
    const el = render(<Slider aria-label="Volume" defaultValue={[50]} />)
    const thumb = el.querySelector('[role="slider"]') as HTMLElement
    expect(thumb.className).toContain("size-5")
    expect(thumb.className).toContain("after:-inset-1")
  })
})
