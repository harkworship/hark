// @vitest-environment jsdom
import { act } from "react"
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
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { TooltipProvider } from "@/components/ui/tooltip"
import { usePresentationStore } from "@/stores/presentation-store"
import { SlidesStudio } from "./slides-studio"
import { studioUi } from "./studio-ui"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const ps = () => usePresentationStore.getState()

// The stage measures itself; give it a real size so the canvas renders.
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
  Element.prototype.scrollBy ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia
})

let root: Root
let host: HTMLElement

/** A three slide deck; the first slide holds a text box under a shape. */
function openDeck() {
  ps().openNew()
  ps().addSlide()
  ps().addSlide()
  const first = ps().draft!.slides[0].id
  ps().setActiveSlide(first)
  ps().addText()
  ps().addShape("rect")
  usePresentationStore.setState({ selectedIds: [], past: [], future: [] })
}

const els = () => {
  const s = ps()
  return s.draft!.slides.find((x) => x.id === s.activeSlideId)!.elements
}
const shape = () => els().find((e) => e.type === "shape")!
const order = () => ps().draft!.slides.map((s) => s.id)

beforeEach(() => {
  studioUi.reset()
  openDeck()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() =>
    root.render(
      <TooltipProvider>
        <SlidesStudio />
      </TooltipProvider>,
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  usePresentationStore.setState({ isEditorOpen: false, draft: null })
})

// A small accessible-name lookup, so the tests find controls the way a screen
// reader would rather than by class.
function nameOf(el: Element): string {
  const label = el.getAttribute("aria-label")
  if (label) return label
  const by = el.getAttribute("aria-labelledby")
  if (by)
    return by
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ")
      .trim()
  return (el.textContent ?? "").replace(/\s+/g, " ").trim()
}

function roleOf(el: Element): string | null {
  const role = el.getAttribute("role")
  if (role) return role
  if (el.tagName === "BUTTON") return "button"
  if (el.tagName === "MAIN") return "main"
  if (el.tagName === "ASIDE") return "complementary"
  return null
}

function all(role: string, name: string | RegExp): HTMLElement[] {
  return [...document.body.querySelectorAll<HTMLElement>("*")].filter((el) => {
    if (roleOf(el) !== role) return false
    const n = nameOf(el)
    return typeof name === "string" ? n === name : name.test(n)
  })
}

function get(role: string, name: string | RegExp): HTMLElement {
  const hits = all(role, name)
  if (hits.length !== 1) throw new Error(`Found ${hits.length} ${role} named ${String(name)}`)
  return hits[0]
}

function key(target: Element, k: string, mods: KeyboardEventInit = {}) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods }),
    )
  })
}

function click(el: HTMLElement, init: MouseEventInit = {}) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }))
  })
}

async function frames(n = 2) {
  for (let i = 0; i < n; i++)
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

const studio = () => get("dialog", "Slides studio")
const canvas = () => get("application", /^Slide canvas/)

function focusCanvas() {
  const c = canvas()
  act(() => c.focus())
  return c
}

describe("SlidesStudio", () => {
  it("gives every button in the studio a name", () => {
    const unnamed = [...studio().querySelectorAll("button")].filter((b) => !nameOf(b))
    expect(unnamed.map((b) => b.outerHTML.slice(0, 120))).toEqual([])
  })

  // jsdom has no layout, so these check the classes that keep the 1024 wide
  // window readable: the stage label and the hint row.
  describe("narrow stage", () => {
    it("keeps the slide label whole and gives it a short form", () => {
      const stage = get("main", "Slide")
      expect(stage.className).toContain("@container/stage")
      const label = stage.querySelector("[data-stage-label]")!
      expect(label.className).toContain("whitespace-nowrap")
      expect(label.className).not.toContain("truncate")
      // The label column never shrinks below its text.
      expect(label.parentElement!.className).toContain("minmax(max-content,1fr)")
      const [full, short] = label.children
      expect(full.textContent).toBe("Slide 1 of 3")
      expect(full.className).toContain("@max-[800px]/stage:sr-only")
      expect(short.textContent).toBe("1 / 3")
      expect(short.getAttribute("aria-hidden")).toBe("true")
      expect(short.className).toContain("hidden")
      expect(short.className).toContain("@max-[800px]/stage:inline")
    })

    it("keeps each hint on one line and clips the ones that don't fit", () => {
      const row = studio().querySelector("[data-hint-row]")!
      // One line high; hints that don't fit wrap below and are clipped whole.
      expect(row.className).toContain("h-8")
      expect(row.className).toContain("flex-wrap")
      expect(row.className).toContain("overflow-hidden")
      const hints = [...row.children]
      expect(hints.map((h) => h.textContent)).toEqual([
        "Shift-clickAdd to selection",
        "DragSelect several",
        "Right-clickMore options",
      ])
      for (const h of hints) {
        expect(h.className).toContain("whitespace-nowrap")
        expect(h.className).toContain("shrink-0")
        expect(h.className).toContain("h-8")
      }
    })
  })

  describe("canvas keys", () => {
    it("picks items with Tab, nudges, resizes, rotates and deletes", () => {
      const c = focusCanvas()
      const [text, rect] = els()

      key(c, "Tab")
      expect(ps().selectedIds).toEqual([text.id])
      key(c, "Tab")
      expect(ps().selectedIds).toEqual([rect.id])
      expect(get("toolbar", /shape/i)).toBeTruthy()

      const { x, y, w, h } = shape()
      key(c, "ArrowRight")
      expect(shape().x).toBe(x + 1)
      key(c, "ArrowDown", { shiftKey: true })
      expect(shape().y).toBe(y + 10)

      key(c, "ArrowRight", { altKey: true })
      expect(shape().w).toBe(w + 1)
      key(c, "ArrowDown", { altKey: true, shiftKey: true })
      expect(shape().h).toBe(h + 10)
      key(c, "ArrowRight", { altKey: true, shiftKey: true })
      expect(shape().rotation).toBe(15)

      key(c, "Delete")
      expect(els().map((e) => e.id)).toEqual([text.id])
      expect(ps().selectedIds).toEqual([])
      expect(document.activeElement).toBe(c)
    })

    it("undoes with Ctrl Z and redoes with Ctrl Shift Z through the canvas", () => {
      const c = focusCanvas()
      key(c, "Tab")
      key(c, "Tab")
      key(c, "ArrowRight", { altKey: true, shiftKey: true })
      expect(shape().rotation).toBe(15)

      key(c, "z", { ctrlKey: true })
      expect(shape().rotation).toBe(0)
      key(c, "z", { ctrlKey: true, shiftKey: true })
      expect(shape().rotation).toBe(15)
    })

    it("lets Tab leave the canvas past the last item", () => {
      const c = focusCanvas()
      key(c, "Tab")
      key(c, "Tab")
      const ev = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
      act(() => void c.dispatchEvent(ev))
      expect(ps().selectedIds).toEqual([])
      // Not prevented, so the browser moves focus on as usual.
      expect(ev.defaultPrevented).toBe(false)
    })
  })

  describe("Esc", () => {
    it("backs out one step at a time and never closes the studio", () => {
      // A template on trial goes first.
      click(get("button", "Try Title on this slide"))
      expect(get("toolbar", "Template preview")).toBeTruthy()
      key(focusCanvas(), "Escape")
      expect(all("toolbar", "Template preview")).toHaveLength(0)
      expect(els()).toHaveLength(2)

      // Then an open side panel.
      const c = focusCanvas()
      key(c, "Tab")
      key(c, "Tab")
      click(get("button", "Position"))
      expect(get("complementary", "Position")).toBeTruthy()
      key(c, "Escape")
      expect(all("complementary", "Position")).toHaveLength(0)
      // The panel's Esc did not also drop the selection.
      expect(ps().selectedIds).toHaveLength(1)

      // Then the selection, on the canvas.
      key(c, "Escape")
      expect(ps().selectedIds).toEqual([])

      // Then the grid goes back to the canvas.
      click(get("button", "Grid view"))
      const option = get("option", /^Slide 1,/)
      act(() => option.focus())
      key(option, "Escape")
      expect(all("main", "All slides")).toHaveLength(0)
      expect(get("main", "Slide")).toBeTruthy()

      // With nothing left, Esc does nothing at all.
      key(focusCanvas(), "Escape")
      key(focusCanvas(), "Escape")
      expect(ps().isEditorOpen).toBe(true)
      expect(studio()).toBeTruthy()
    })
  })

  describe("template preview", () => {
    it("tries a template, then Go back puts the slide back", async () => {
      const before = els().map((e) => e.id)
      click(get("button", "Try Title on this slide"))
      expect(els().map((e) => e.id)).not.toEqual(before)
      expect(get("button", "Use on slide 1")).toBeTruthy()

      const back = get("button", "Go back")
      act(() => back.focus())
      click(back)
      await frames()
      expect(els().map((e) => e.id)).toEqual(before)
      expect(all("toolbar", "Template preview")).toHaveLength(0)
      // The bar went away under the focus, so focus lands on the canvas.
      expect(document.activeElement).toBe(canvas())
    })

    it("Use on slide N keeps the template as one undo step", async () => {
      const before = els().map((e) => e.id)
      click(get("button", "Try Title on this slide"))
      const tried = els().map((e) => e.id)
      const use = get("button", "Use on slide 1")
      act(() => use.focus())
      click(use)
      await frames()
      expect(els().map((e) => e.id)).toEqual(tried)
      expect(all("toolbar", "Template preview")).toHaveLength(0)
      expect(document.activeElement).toBe(canvas())

      key(canvas(), "z", { ctrlKey: true })
      expect(els().map((e) => e.id)).toEqual(before)
    })

    describe("saving", () => {
      // The deck as the library holds it, which is what survives a crash.
      const savedSlide = () => {
        const s = ps()
        const item = s.items.find((i) => i.id === s.draft!.id)!
        return item.slides.find((x) => x.id === s.activeSlideId)!.elements.map((e) => e.id)
      }
      const saveLabel = () => get("status", /saved|Saving/).textContent

      beforeEach(() => {
        ps().saveEditor()
        vi.useFakeTimers()
      })
      afterEach(() => vi.useRealTimers())

      it("saves once when the changes stop, not on every change", () => {
        const orig = ps().saveEditor
        let saves = 0
        usePresentationStore.setState({
          saveEditor: () => {
            saves++
            orig()
          },
        })
        const c = focusCanvas()
        key(c, "Tab")
        key(c, "Tab")
        for (let i = 0; i < 3; i++) key(c, "ArrowRight")
        expect(saves).toBe(0)
        expect(saveLabel()).toBe("Saving")
        act(() => void vi.advanceTimersByTime(700))
        expect(saves).toBe(1)
        expect(saveLabel()).toBe("All changes saved")
      })

      it("never saves a template on trial and saves once it is kept", () => {
        const before = els().map((e) => e.id)
        click(get("button", "Try Title on this slide"))
        const tried = els().map((e) => e.id)
        act(() => void vi.advanceTimersByTime(2000))
        expect(savedSlide()).toEqual(before)
        expect(saveLabel()).toBe("Trial not saved")

        click(get("button", "Use on slide 1"))
        expect(savedSlide()).toEqual(tried)
        expect(saveLabel()).toBe("All changes saved")
      })

      it("saves the slide as it was after Go back", () => {
        const before = els().map((e) => e.id)
        click(get("button", "Try Title on this slide"))
        act(() => void vi.advanceTimersByTime(2000))
        click(get("button", "Go back"))
        // Saved at once, and as it was, not with the trial still on it.
        expect(savedSlide()).toEqual(before)
        expect(saveLabel()).toBe("All changes saved")
        act(() => void vi.advanceTimersByTime(2000))
        expect(savedSlide()).toEqual(before)
      })

      it("saves a change made just before the trial, without the trial", () => {
        const c = focusCanvas()
        key(c, "Tab")
        key(c, "Tab")
        key(c, "ArrowRight")
        const moved = shape().x
        click(get("button", "Try Title on this slide"))
        act(() => void vi.advanceTimersByTime(2000))
        const s = ps()
        const item = s.items.find((i) => i.id === s.draft!.id)!
        const saved = item.slides[0].elements.find((e) => e.type === "shape")
        expect(saved?.x).toBe(moved)
      })
    })

    it("Shift-click adds the template as a new slide instead", () => {
      click(get("button", "Try Title on this slide"), { shiftKey: true })
      expect(ps().draft!.slides).toHaveLength(4)
      expect(all("toolbar", "Template preview")).toHaveLength(0)
    })
  })

  describe("focus", () => {
    it("lands on the canvas after deleting from the More menu", async () => {
      const c = focusCanvas()
      key(c, "Tab")
      key(c, "Tab")
      const more = get("button", "More")
      act(() => more.focus())
      key(more, "Enter")
      const del = get("menuitem", /^Delete/)
      click(del)
      await frames(3)
      expect(els()).toHaveLength(1)
      expect(document.activeElement).toBe(canvas())
      expect(studio().contains(document.activeElement)).toBe(true)
    })

    it("lands on the canvas when a side panel closes from its button", async () => {
      const c = focusCanvas()
      key(c, "Tab")
      click(get("button", "Position"))
      const close = get("button", "Close Position")
      act(() => close.focus())
      click(close)
      await frames()
      expect(document.activeElement).toBe(canvas())
    })
  })

  describe("slide grid", () => {
    function openGrid() {
      click(get("button", "Grid view"))
      const first = get("option", /^Slide 1,/)
      act(() => first.focus())
      return first
    }

    it("marks the active slide when the grid opens, as the strip does", () => {
      ps().setActiveSlide(order()[1])
      click(get("button", "Grid view"))
      const [first, second] = all("option", /./)
      expect(second.getAttribute("aria-current")).toBe("page")
      expect(second.getAttribute("aria-selected")).toBe("true")
      expect(second.className).toContain("ring-chalk")
      expect(first.getAttribute("aria-current")).toBeNull()
      expect(first.getAttribute("aria-selected")).toBe("false")
      expect(first.className).not.toContain("ring-chalk")
    })

    it("moves focus with the arrows and extends with Shift", async () => {
      const first = openGrid()
      key(first, "ArrowRight")
      await frames()
      expect(nameOf(document.activeElement!)).toMatch(/^Slide 2,/)
      key(document.activeElement!, "ArrowRight", { shiftKey: true })
      expect(all("option", /./).map((o) => o.getAttribute("aria-selected"))).toEqual([
        "false",
        "true",
        "true",
      ])
    })

    it("reorders with Ctrl and the arrows and says where the slide went", async () => {
      const ids = order()
      const first = openGrid()
      key(first, "ArrowRight", { ctrlKey: true })
      await frames()
      expect(order()).toEqual([ids[1], ids[0], ids[2]])
      expect(get("status", "Moved to position 2")).toBeTruthy()
      expect(nameOf(document.activeElement!)).toMatch(/^Slide 2,/)
    })
  })

  describe("page strip", () => {
    it("reorders with Alt and the arrows and says where the slide went", () => {
      const ids = order()
      const strip = get("button", /^Slide 1,.*Alt and arrows move it\.$/)
      act(() => strip.focus())
      key(strip, "ArrowRight", { altKey: true })
      expect(order()).toEqual([ids[1], ids[0], ids[2]])
      expect(get("status", "Moved to position 2")).toBeTruthy()
      key(strip, "ArrowLeft", { altKey: true })
      expect(order()).toEqual(ids)
      expect(get("status", "Moved to position 1")).toBeTruthy()
    })

    it("steps between slides with the arrows", () => {
      const ids = order()
      const strip = get("button", /^Slide 1,/)
      act(() => strip.focus())
      key(strip, "ArrowRight")
      expect(ps().activeSlideId).toBe(ids[1])
    })
  })

  describe("layers tab", () => {
    it("moves an item up and down the stack with Alt and the arrows", () => {
      click(get("button", "Layers"))
      const list = () => all("button", /Alt and arrows move it up or down\.$/).map(nameOf)
      // Top first: the shape sits over the text.
      expect(list()[0]).toMatch(/^Shape/)
      const row = get("button", /^Shape\. Alt and arrows/)
      act(() => row.focus())
      key(row, "ArrowDown", { altKey: true })
      expect(list()[0]).toMatch(/^New text/)
      key(document.activeElement!, "ArrowUp", { altKey: true })
      expect(list()[0]).toMatch(/^Shape/)
    })
  })
})
