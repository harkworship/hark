// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { forcedColorRules } from "@/test/forced-colors"
import { looseLabels } from "@/test/hidden-labels"
import { Badge } from "./badge"
import { Button } from "./button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu"
import { PieceShell } from "./piece"
import { RadioGroup, RadioGroupItem } from "./radio-group"
import { Slider } from "./slider"
import { Switch } from "./switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const source = import.meta.glob<string>("/src/components/**/!(*.test).tsx", {
  query: "?raw",
  import: "default",
  eager: true,
})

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

describe("hidden labels in a list", () => {
  it("keeps a button's or a tag's with it at every size, so the list scrolls them", () => {
    const sizes = ["default", "xs", "sm", "lg", "icon", "icon-xs", "icon-sm", "icon-lg"] as const
    const el = render(
      <div className="overflow-y-auto">
        {sizes.map((size) => (
          <Button key={size} size={size}>
            <span className="sr-only">{size}</span>
          </Button>
        ))}
        <Badge>
          <span className="sr-only">tag</span>
        </Badge>
      </div>,
    )
    expect(looseLabels(el)).toEqual([])
  })

  it("holds anything else a list lets out inside its piece", () => {
    const el = render(<PieceShell />)
    expect(el.firstElementChild!.className).toMatch(/(^|\s)relative(\s|$)/)
    expect(el.firstElementChild!.className).toContain("overflow-hidden")
  })
})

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

  it.each([
    ["xs", 24, "after:-inset-y-[7px]"],
    ["icon-xs", 24, "after:-inset-[7px]"],
    ["sm", 32, "after:-inset-y-[3px]"],
    ["icon-sm", 32, "after:-inset-[3px]"],
  ] as const)("presses the %s size over 36 px of height", (size, drawn, area) => {
    const el = render(<Button size={size}>Add</Button>)
    const cls = el.querySelector("button")!.className.split(" ")
    expect(cls).toEqual(expect.arrayContaining(["relative", "after:absolute", area]))
    // The area starts inside the 1 px border on each side.
    const px = Number(area.match(/(\d+)px/)![1])
    expect(drawn - 2 + 2 * px).toBe(36)
    expect(cls).toContain(`${size.startsWith("icon") ? "size" : "h"}-${drawn / 4}`)
  })

  it("is never cut back to its drawn size where a small one is used", () => {
    const cut = Object.entries(source).flatMap(([path, text]) =>
      text
        .split(/<Button\b/)
        .slice(1)
        .map((after) => after.split("</Button>")[0]!)
        .filter((button) => /size="(icon-)?xs"/.test(button))
        // Clipping is fine on one that takes no room, as long as it stops once the button shows.
        .filter(
          (button) =>
            /[\s"](static|after:(hidden|static))[\s"]/.test(button) ||
            (/[\s"]overflow-(hidden|clip)[\s"]/.test(button) &&
              !/group-hover:overflow-visible.*focus-visible:overflow-visible/.test(button)),
        )
        .map((button) => `${path}: ${button.trim()}`),
    )
    expect(cut).toEqual([])
  })
})

describe("the press area of the small controls", () => {
  it("is at least 36 px high on a switch, a slider and a menu's row", () => {
    render(
      <>
        <Switch aria-label="Loop" />
        <Slider value={[1]} />
        <DropdownMenu open>
          <DropdownMenuTrigger>More</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Rename</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
    )
    const classes = (selector: string) => document.querySelector(selector)!.className.split(" ")
    // 32 px drawn and 2 px more on each side.
    expect(classes('[role="switch"]')).toEqual(
      expect.arrayContaining(["relative", "h-8", "after:absolute", "after:-inset-0.5"]),
    )
    // 20 px drawn and 8 px more above and below.
    expect(classes('[data-slot="slider"]')).toEqual(
      expect.arrayContaining(["relative", "h-5", "before:absolute", "before:-inset-y-2"]),
    )
    expect(classes('[role="menuitem"]')).toContain("min-h-9")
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
    expect(thumb.className).toContain("after:-inset-2")
  })
})

// The panels' selected and live states. panels/forced-colors.test.tsx checks
// these on the real panels.
const PANEL_STATES = [
  '[aria-pressed="true"]',
  '[aria-pressed="true"] *',
  '[data-slot="segment"][data-state="checked"]',
  '[data-slot="tabs-trigger"][data-state="active"]',
  '[data-slot="tabs-trigger"][data-state="active"] *',
  "[data-live]",
  '[data-slot="live-dot"]',
  '[data-slot="slide-list"] [data-state="in-preview"]',
]

describe("forced colours", () => {
  // Contrast Themes repaint every background as Canvas. index.css opts the
  // custom control parts out and paints them in system colours. jsdom cannot
  // match the media query, so this reads the rules and checks that each one
  // targets a part the controls really render.
  const rules = forcedColorRules()
  const decl = (sel: string) => rules.get(sel)?.replace(/\s+/g, " ") ?? ""

  it("targets every switch, slider, radio and checkbox part the controls render", () => {
    render(
      <>
        <Switch checked={false} />
        <Switch checked />
        <Switch checked disabled />
        <Slider value={[40]} />
        <Slider value={[40]} disabled />
        <RadioGroup value="b">
          <RadioGroupItem value="a" />
          <RadioGroupItem value="b" />
          <RadioGroupItem value="c" disabled />
        </RadioGroup>
        <RadioGroup value="d" disabled>
          <RadioGroupItem value="d" />
        </RadioGroup>
        <input type="checkbox" defaultChecked />
      </>,
    )
    expect(rules.size).toBeGreaterThan(10)
    for (const sel of rules.keys()) {
      if (sel === ":focus-visible" || PANEL_STATES.includes(sel)) continue
      expect(document.querySelector(sel), sel).not.toBeNull()
    }
  })

  it("draws each control state in a system colour that shows on Canvas", () => {
    const parts = [
      '[data-slot="switch"]',
      '[data-slot="switch-thumb"]',
      '[data-slot="slider-track"]',
      '[data-slot="slider-range"]',
      '[data-slot="slider-thumb"]',
      '[data-slot="radio-group-item"]',
      '[data-slot="radio-group-indicator"] > span',
    ]
    for (const p of parts) expect(decl(p), p).toContain("forced-color-adjust: none")

    // Off: a ButtonText edge and knob. On: Highlight with a HighlightText knob.
    expect(decl('[data-slot="switch"]')).toContain("box-shadow: inset 0 0 0 1px ButtonText")
    expect(decl('[data-slot="switch-thumb"]')).toContain("background: ButtonText")
    expect(decl('[data-slot="switch"][data-state="checked"]')).toContain("background: Highlight")
    expect(
      decl('[data-slot="switch"][data-state="checked"] > [data-slot="switch-thumb"]'),
    ).toContain("background: HighlightText")

    expect(decl('[data-slot="slider-track"]')).toContain("background: ButtonText")
    expect(decl('[data-slot="slider-range"]')).toContain("background: Highlight")
    expect(decl('[data-slot="slider-thumb"]')).toContain("background: Highlight")

    expect(decl('[data-slot="radio-group-item"]')).toContain("border-color: ButtonText")
    expect(decl('[data-slot="radio-group-item"][data-state="checked"]')).toContain(
      "background: Highlight",
    )
    expect(decl('[data-slot="radio-group-indicator"] > span')).toContain(
      "background: HighlightText",
    )

    // Disabled parts use GrayText at full strength.
    expect(decl('[data-slot="switch"]:disabled')).toContain("opacity: 1")
    expect(decl('[data-slot="switch"]:disabled > [data-slot="switch-thumb"]')).toContain(
      "background: GrayText",
    )
    expect(decl('[data-slot="slider"][data-disabled] [data-slot="slider-thumb"]')).toContain(
      "background: GrayText",
    )

    // The checkbox goes back to the native box and mark.
    expect(decl('input[type="checkbox"]')).toContain("appearance: auto")
    expect(decl('input[type="checkbox"]')).toContain("background: none")

    // The focus outline comes last, so it wins over the part rules.
    expect([...rules.keys()].at(-1)).toBe(":focus-visible")
  })
})
