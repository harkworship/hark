// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    const { opened, written } = await import("@/test/deck-commands")
    if (cmd === "decks_open") return opened(disk.items)
    if (cmd === "decks_write") {
      if (disk.hold) await disk.hold
      if (disk.fail) throw new Error("disk full")
      disk.items = written(disk.items, args)
      disk.sent.push((args as { saves: { id: string }[] }).saves.map((d) => d.id))
      disk.writes++
      return { failed: [], indexError: null }
    }
    return cmd === "list_system_fonts" ? [] : undefined
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
const { askMock } = vi.hoisted(() => ({ askMock: vi.fn() }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: askMock, open: vi.fn(), save: vi.fn() }))
// A disk the tests control: a write can be held back or made to fail.
const disk = vi.hoisted(() => ({
  items: null as unknown,
  writes: 0,
  /** The deck ids each write carried. */
  sent: [] as string[][],
  hold: null as Promise<void> | null,
  fail: false,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { closeNewLook, useNewLookUi } from "@/engine/ai-deck/new-look-ui"
import { island } from "@/engine/island"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  flushPresentations,
  hydratePresentations,
  usePresentationStore,
} from "@/stores/presentation-store"
import { useMediaStore } from "@/stores/media-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { Presentation, TextElement, TextParagraph } from "@/types/presentation"
import { fontStack } from "@/lib/font-stack"
import { FIXTURE_ELEMENTS } from "@/lib/__fixtures__/render-deck"
import { effectiveParagraphs } from "@/lib/rich-text"
import { saveOnClose } from "../save-on-close"
import { intersects } from "../geometry"
import { liveText } from "./actions"
import { boxOf } from "./canvas-gestures"
import { previewTemplate } from "./template-preview"
import { ELEMENTS, TEMPLATES } from "./templates"
import { toggleHiddenEls, toggleLockEls } from "./ops"
import { slideLayers } from "@/components/broadcast/slide-layers"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { enter } from "@/test/keys"
import { SlidesStudio } from "./slides-studio"
import { studioUi } from "./studio-ui"
import { TRANSITION_PRESETS, slideMenu } from "./menus"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const ps = () => usePresentationStore.getState()

// The stage measures itself; give it a real size so the canvas renders.
class SizedObserver {
  /** Every element being watched, and how to tell its watcher it has a new size. */
  static watched = new Map<Element, Set<() => void>>()
  private stops: (() => void)[] = []
  private cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb
  }
  observe(target: Element) {
    const tell = () =>
      this.cb(
        [{ target, contentRect: { width: 1280, height: 720 } } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      )
    const told = SizedObserver.watched.get(target) ?? new Set()
    SizedObserver.watched.set(target, told.add(tell))
    this.stops.push(() => told.delete(tell))
    tell()
  }
  unobserve() {}
  disconnect() {
    this.stops.forEach((stop) => stop())
  }
}
/** Say these elements have a new size, as the browser does after it lays them out. */
const resized = (...els: Element[]) =>
  act(() => els.forEach((el) => SizedObserver.watched.get(el)?.forEach((tell) => tell())))

beforeAll(async () => {
  await hydratePresentations()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = SizedObserver as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.scrollBy ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  document.queryCommandState ??= () => false
  document.execCommand ??= () => false
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia
})

let root: Root
let host: HTMLElement

/** Add a preset shape the way the Elements drawer does. */
function addShape(id: "square" | "circle") {
  ps().addElements([ELEMENTS.find((e) => e.id === id)!.make(ps().draft!.master.shapeDefaults)])
}

/** A three slide deck; the first slide holds a text box under a shape. */
function openDeck() {
  ps().openNew()
  ps().insertSlide(null)
  ps().insertSlide(null)
  const first = ps().draft!.slides[0].id
  ps().setActiveSlide(first)
  ps().addText()
  addShape("square")
  usePresentationStore.setState({ selectedIds: [], past: [], future: [] })
}

const els = () => {
  const s = ps()
  return s.draft!.slides.find((x) => x.id === s.activeSlideId)!.elements
}
const shape = () => els().find((e) => e.type === "shape")!
const order = () => ps().draft!.slides.map((s) => s.id)

/**
 * The clock the typing history reads. It stands still, so a slow machine can't
 * stretch a pause between two keys past the point where typing splits into
 * two undo steps. A test moves it to make a pause.
 */
let clock = 1000
beforeEach(() => {
  clock = 1000
  vi.spyOn(performance, "now").mockImplementation(() => clock)
  Object.assign(disk, { hold: null, fail: false })
  askMock.mockReset()
  // The Studio shows the island's notice, and some notices have an Undo button.
  island.reset()
  studioUi.reset()
  usePresentationStore.setState({ items: [] })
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
  vi.mocked(performance.now).mockRestore()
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

function rightClick(el: Element) {
  act(() => {
    const at = { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 }
    el.dispatchEvent(new MouseEvent("contextmenu", at))
  })
}

const studio = () => get("dialog", "Slides studio")
const canvas = () => get("application", /^Slide canvas/)

function focusCanvas() {
  const c = canvas()
  act(() => c.focus())
  return c
}

/**
 * Drag a tile or row to one side of another and let go. jsdom has no sizes, so 0
 * is the middle. As in WebKitGTK, a drag that carries nothing is offered to nothing.
 * `between` is a place it passes on the way and is let go on, such as the landing line.
 */
function dragSlide(
  from: Element,
  to: Element,
  side: "before" | "after",
  letGo = "drop",
  between?: Element,
) {
  const carried = new Map<string, string>()
  const dataTransfer = {
    setData: (type: string, data: string) => void carried.set(type, data),
    getData: (type: string) => carried.get(type) ?? "",
  }
  const send = (el: Element, type: string) => {
    const e = new Event(type, { bubbles: true, cancelable: true })
    const at = side === "before" ? -1 : 1
    Object.assign(e, { dataTransfer, clientX: at, clientY: at })
    act(() => void el.dispatchEvent(e))
    return e.defaultPrevented
  }
  send(from, "dragstart")
  if (carried.size > 0) {
    const last = between ?? to
    let taken = send(to, "dragover")
    if (between) taken = send(between, "dragover")
    // A page drops nothing on a spot that didn't take the last move over it.
    send(last, letGo === "drop" && !taken ? "dragend" : letGo)
  }
}

describe("SlidesStudio", () => {
  it("gives every button in the studio a name", () => {
    const unnamed = [...studio().querySelectorAll("button")].filter((b) => !nameOf(b))
    expect(unnamed.map((b) => b.outerHTML.slice(0, 120))).toEqual([])
  })

  // jsdom has no layout, so these check the classes that keep the 1024 wide
  // window readable: the stage label and the hint row.
  describe("narrow stage", () => {
    it("gives the slide strip the room of the zoom steps and Grid view's words", () => {
      const step = "@max-[640px]/stage:hidden"
      expect(get("button", "Zoom in").className).toContain(step)
      expect(get("button", "Zoom out").className).toContain(step)
      expect(get("button", /^Zoom .*Pick a size/).className).not.toContain(step)
      const grid = get("button", "Grid view")
      expect(grid.querySelector("span")!.className).toContain("@max-[640px]/stage:sr-only")
    })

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

    it("folds the end of the text bar into More, where every folded tool still works", () => {
      const text = els().find((e) => e.type === "text")!
      act(() => usePresentationStore.setState({ selectedIds: [text.id] }))
      const bar = get("toolbar", "Text tools")
      // Effects, Position and Animate sit in a group that shows only on a
      // stage 1200px or wider. jsdom lays nothing out, so here it is folded.
      const folds = bar.querySelector<HTMLElement>("[data-folds]")!
      expect(folds.className).toContain("hidden")
      expect(folds.className).toContain("@min-[1200px]/stage:flex")
      expect([...folds.querySelectorAll("button")].map(nameOf)).toEqual([
        "Effects",
        "Position",
        "Animate",
      ])
      // The words on a button hide with the fold, and its name stays.
      const colour = get("button", "Text colour")
      expect(colour.querySelector(".hidden")?.textContent).toBe("Colour")
      // More is on the arrow path: Left from the first tool wraps to it.
      const font = get("button", /^Font: /)
      act(() => font.focus())
      key(font, "ArrowLeft")
      const more = get("button", "More")
      expect(document.activeElement).toBe(more)
      key(more, "Enter")
      for (const name of ["Effects", "Position", "Animate"]) get("menuitem", name)
      click(get("menuitem", "Effects"))
      expect(studioUi.get().panel).toBe("effects")
    })

    it("keeps Cancel and Apply on a crop bar at 1024 wide with the drawer open", () => {
      act(() => ps().addImage("photo.png", 1600, 900))
      click(get("button", "Crop"))
      const bar = get("toolbar", "Crop tools")
      // Under 1200px the shapes fold into one menu and Reset shows its icon.
      const shapes = bar.querySelector<HTMLElement>("[data-crop-shapes]")!
      expect(shapes.className).toContain("hidden")
      expect(shapes.className).toContain("@min-[1200px]/stage:flex")
      const menu = get("button", "Shape: Free")
      expect(menu.className).toContain("@min-[1200px]/stage:hidden")
      expect(get("button", "Reset").querySelector(".hidden")?.textContent).toBe("Reset")
      // Under 760px the size boxes go too. That is the stage at 1024 wide
      // with the drawer open.
      const size = bar.querySelector<HTMLElement>("[data-crop-size]")!
      expect(size.className).toContain("hidden")
      expect(size.className).toContain("@min-[760px]/stage:flex")
      // Cancel and Apply never hide, and keep their words.
      for (const name of ["Cancel", "Apply crop"]) {
        const b = get("button", name)
        expect(b.className).toContain("shrink-0")
        for (let el: HTMLElement | null = b; el && el !== bar; el = el.parentElement)
          expect(el.className).not.toMatch(/(^|\s)hidden(\s|$)/)
      }
      // The menu picks a shape the same way the buttons do.
      act(() => menu.focus())
      key(menu, "Enter")
      click(get("menuitem", /^16:9/))
      expect(studioUi.get().crop?.ratio).toBe("16:9")
      expect(nameOf(get("button", "Shape: 16:9"))).toBe("Shape: 16:9")
      click(get("button", "Apply crop"))
      expect(studioUi.get().crop).toBeNull()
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

  describe("converted PowerPoint items", () => {
    // One run per kind. All of them on one slide took 2.5 s and timed out on a busy machine.
    it.each(["table", "charts", "media", "shapes"])(
      "picks, nudges, resizes, deletes and undoes converted %s",
      (group) => {
        const kinds = FIXTURE_ELEMENTS[group]
        act(() => ps().addElements(kinds.map((e) => ({ ...e }))))
        usePresentationStore.setState({ selectedIds: [], past: [], future: [] })
        const c = focusCanvas()
        // Tab walks the slide in reading order, not in the order they were added.
        const seen = new Set<string>()
        for (let i = 0; i < 2 * els().length; i++) {
          key(c, "Tab")
          const [id] = ps().selectedIds
          if (!kinds.some((k) => k.id === id)) continue
          seen.add(id)
          const at = () => els().find((e) => e.id === id)!
          const { x, w } = at()
          key(c, "ArrowRight")
          expect(at().x).toBe(x + 1)
          key(c, "ArrowRight", { altKey: true })
          expect(at().w).toBe(w + 1)
        }
        expect([...seen].sort()).toEqual(kinds.map((k) => k.id).sort())
        const count = els().length
        key(c, "Delete")
        expect(els()).toHaveLength(count - 1)
        key(c, "z", { ctrlKey: true })
        expect(els()).toHaveLength(count)
        expect(() => ps().saveEditor()).not.toThrow()
        const saved = ps().items.find((p) => p.id === ps().draft!.id)!
        const kept = saved.slides.flatMap((x) => x.elements).map((e) => e.type)
        expect(kept).toEqual(expect.arrayContaining([...new Set(kinds.map((k) => k.type))]))
      },
    )

    it("covers every converted kind between those runs", () => {
      const types = ["table", "charts", "media", "shapes"].flatMap((k) =>
        FIXTURE_ELEMENTS[k].map((e) => e.type),
      )
      expect(types).toEqual(expect.arrayContaining(["table", "chart", "audio", "preview", "video"]))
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

    it.each([
      ["Alt and an arrow (back a page)", "ArrowLeft", { altKey: true }],
      ["Alt, Shift and an arrow", "ArrowRight", { altKey: true, shiftKey: true }],
      ["an arrow (scroll)", "ArrowDown", {}],
      ["Ctrl D (bookmark)", "d", { ctrlKey: true }],
      ["Ctrl A (select the whole window)", "a", { ctrlKey: true }],
    ])("stops the browser acting on %s as well", (_, k, mods) => {
      const c = focusCanvas()
      act(() => ps().setSelection([shape().id]))
      const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods })
      act(() => void c.dispatchEvent(ev))
      expect(ev.defaultPrevented).toBe(true)
    })

    describe("with several items picked, one of them locked and one hidden", () => {
      /** The text and square of the deck, with a locked square and a hidden circle over them. */
      function openMixed() {
        const last = () => els().at(-1)!.id
        const [text, rect] = els().map((e) => e.id)
        let locked = ""
        let hidden = ""
        act(() => {
          addShape("square")
          locked = last()
          ps().commitElements((list) => toggleLockEls(list, [locked]))
          addShape("circle")
          hidden = last()
          ps().commitElements((list) => toggleHiddenEls(list, [hidden]))
          usePresentationStore.setState({
            selectedIds: [text!, rect!, locked],
            past: [],
            future: [],
          })
        })
        return { c: focusCanvas(), text: text!, rect: rect!, locked, hidden }
      }
      const at = (id: string) => {
        const e = els().find((x) => x.id === id)!
        return [e.x, e.y]
      }
      const ids = () => els().map((e) => e.id)

      it("Delete leaves the locked one, focus stays on the canvas, and undo brings the rest back", async () => {
        const { c, text, rect, locked, hidden } = openMixed()
        key(c, "Delete")
        await frames()
        expect(ids()).toEqual([locked, hidden])
        expect(ps().selectedIds).toEqual([])
        expect(document.activeElement).toBe(c)
        key(c, "z", { ctrlKey: true })
        expect(ids()).toEqual([text, rect, locked, hidden])
        expect(ps().past).toHaveLength(0)
      })

      it("an arrow moves all but the locked one", () => {
        const { c, text, rect, locked } = openMixed()
        const was = [at(text), at(rect), at(locked)]
        key(c, "ArrowRight", { shiftKey: true })
        expect([at(text), at(rect), at(locked)]).toEqual([
          [was[0]![0]! + 10, was[0]![1]],
          [was[1]![0]! + 10, was[1]![1]],
          was[2],
        ])
      })

      it("Select all takes the locked one and passes the hidden one", () => {
        const { c, text, rect, locked } = openMixed()
        key(c, "a", { ctrlKey: true })
        expect(ps().selectedIds).toEqual([text, rect, locked])
      })

      it("Duplicate picks the copies, which can be moved, in one undo step", () => {
        const { c, text, locked } = openMixed()
        const before = ids()
        key(c, "d", { ctrlKey: true })
        const copies = els().slice(before.length)
        expect(copies).toHaveLength(3)
        expect(ps().selectedIds).toEqual(copies.map((e) => e.id))
        expect(copies.some((e) => e.locked)).toBe(false)
        expect([copies[0]!.x, copies[0]!.y]).toEqual(at(text).map((n) => n! + 24))
        expect(els().find((e) => e.id === locked)?.locked).toBe(true)
        key(c, "z", { ctrlKey: true })
        expect(ids()).toEqual(before)
      })

      it("copies keep the order the items are stacked in, not the order they were added", () => {
        const { c, text, rect } = openMixed()
        // The text was added first. Bring it over the square, then copy the two.
        act(() => ps().setSelection([text]))
        key(c, "]", { ctrlKey: true })
        const z = (id: string) => els().find((e) => e.id === id)!.zIndex
        expect(z(text)).toBeGreaterThan(z(rect))
        act(() => ps().setSelection([text, rect]))
        key(c, "d", { ctrlKey: true })
        const copy = (type: string) =>
          els().find((e) => e.type === type && ps().selectedIds.includes(e.id))!
        expect(copy("text").zIndex).toBeGreaterThan(copy("shape").zIndex)
      })

      it("each Paste lands a step further on, on whichever slide is open", () => {
        const { c, text } = openMixed()
        const [x] = at(text)
        const count = els().length
        key(c, "c", { ctrlKey: true })
        key(c, "v", { ctrlKey: true })
        key(c, "v", { ctrlKey: true })
        const texts = els().filter((e) => e.type === "text")
        expect(texts.map((e) => e.x)).toEqual([x, x! + 24, x! + 48])
        expect(els()).toHaveLength(count + 6)
        act(() => ps().setActiveSlide(order()[1]!))
        key(canvas(), "v", { ctrlKey: true })
        expect(els()).toHaveLength(3)
      })

      describe("dragged with the mouse", () => {
        const pointer = (
          to: EventTarget,
          type: string,
          x = 0,
          y = 0,
          held: MouseEventInit = {},
        ) => {
          const at = { button: 0, clientX: x, clientY: y, ...held }
          const ev = new MouseEvent(type, { bubbles: true, cancelable: true, ...at })
          Object.defineProperty(ev, "pointerId", { value: 1 })
          act(() => void to.dispatchEvent(ev))
        }
        /** Lets go of the snapping, so a move is the pointer's own. */
        const ALT = { altKey: true }
        const page = () => document.querySelector<HTMLElement>("[data-studio-canvas]")!
        const item = (id: string) => document.querySelector(`[data-eid="${id}"]`)!
        /** Slide pixels for so many on the screen, by how large the page is drawn. */
        const slide = (px: number) => (px * ps().draft!.size.w) / parseFloat(page().style.width)

        it("moves all but the locked one, in one undo step", () => {
          const { c, text, rect, locked } = openMixed()
          const was = [at(text), at(rect), at(locked)]
          pointer(item(rect), "pointerdown")
          pointer(window, "pointermove", 20, 10, ALT)
          pointer(window, "pointermove", 60, 30, ALT)
          expect(at(rect)).toEqual(was[1])
          pointer(window, "pointerup", 60, 30, ALT)
          const moved = ([x, y]: number[]) => [
            Math.round(x! + slide(60)),
            Math.round(y! + slide(30)),
          ]
          expect([at(text), at(rect), at(locked)]).toEqual([moved(was[0]!), moved(was[1]!), was[2]])
          expect(ps().past).toHaveLength(1)
          key(c, "z", { ctrlKey: true })
          expect([at(text), at(rect), at(locked)]).toEqual(was)
        })

        it("goes back on Esc, with no undo step and the same items picked", () => {
          const { c, text, rect, locked } = openMixed()
          const was = [at(text), at(rect)]
          pointer(item(rect), "pointerdown")
          pointer(window, "pointermove", 60, 30)
          key(c, "Escape")
          pointer(window, "pointerup", 60, 30)
          expect([at(text), at(rect)]).toEqual(was)
          expect(ps().past).toHaveLength(0)
          expect(ps().selectedIds).toEqual([text, rect, locked])
        })

        it("picks just the one clicked when the mouse doesn't move", () => {
          const { rect } = openMixed()
          pointer(item(rect), "pointerdown")
          pointer(window, "pointerup")
          expect(ps().selectedIds).toEqual([rect])
          expect(ps().past).toHaveLength(0)
        })

        it("resizes from a corner, keeping the shape and the far corner, in one undo step", () => {
          const { c, rect } = openMixed()
          act(() => ps().setSelection([rect]))
          const was = shape()
          const corner = [...document.querySelectorAll<HTMLElement>("[data-studio-handle]")].find(
            (h) => h.style.cursor === "se-resize",
          )!
          pointer(corner, "pointerdown")
          pointer(window, "pointermove", 60, 10)
          expect(shape()).toEqual(was)
          pointer(window, "pointerup", 60, 10)
          // The corner runs along the diagonal: 60 across and 10 down is 35 of each.
          const w = Math.round(was.w + slide(35))
          expect(shape()).toMatchObject({ x: was.x, y: was.y, w, h: w })
          expect(ps().past).toHaveLength(1)
          key(c, "z", { ctrlKey: true })
          expect(shape()).toEqual(was)
        })

        it("turns an item by its handle, in one undo step", () => {
          const { c, rect } = openMixed()
          act(() => ps().setSelection([rect]))
          const { x, y, w, h } = shape()
          const [cx, cy] = [(x + w / 2) / slide(1), (y + h / 2) / slide(1)]
          // From under the middle round to its left is a quarter turn.
          pointer(
            document.querySelector("[data-studio-handle][title=Rotate]")!,
            "pointerdown",
            cx,
            cy + 100,
          )
          pointer(window, "pointermove", cx - 100, cy, { shiftKey: true })
          // The frame turns with the item while it is still held.
          const handle = document.querySelector("[data-studio-handle][title=Rotate]")!
          expect(handle.closest<HTMLElement>("[style*=rotate]")!.style.transform).toBe(
            "rotate(90deg)",
          )
          pointer(window, "pointerup", cx - 100, cy, { shiftKey: true })
          expect(shape().rotation).toBe(90)
          expect(ps().past).toHaveLength(1)
          key(c, "z", { ctrlKey: true })
          expect(shape().rotation).toBe(0)
        })

        /** What part of the slide lies under the handle that turns the picked item. */
        const underTurn = () => {
          const { left, top } = document.querySelector<HTMLElement>(
            "[data-studio-handle][title=Rotate]",
          )!.style
          const b = els().find((e) => ps().selectedIds.includes(e.id))!
          const from = (css: string, start: number, size: number) => {
            const [, share, sign, px] = /([\d.]+)% ([+-]) (-?[\d.]+)px/.exec(css)!
            return start + (Number(share) / 100) * size + slide(Number(sign + "1") * Number(px))
          }
          return { x: from(left, b.x, b.w), y: from(top, b.y, b.h), w: slide(28), h: slide(28) }
        }

        it("keeps the handle that turns a box off the words of the others", () => {
          click(get("button", "Try Title on this slide"), { shiftKey: true })
          const [title, line] = els()
          const pick = (el = title) => act(() => ps().setSelection([el!.id]))
          pick(title)
          expect(intersects(underTurn(), line!)).toBe(false)
          expect(underTurn().y).toBeLessThan(title!.y)
          pick(line)
          expect(underTurn().y).toBeGreaterThan(line!.y + line!.h)

          // With words above and below the box, it goes beside it.
          act(() => ps().addText())
          act(() => ps().updateElement(els()[2]!.id, { ...boxOf(title!), y: line!.y + line!.h }))
          pick(line)
          expect(underTurn().x).toBeGreaterThan(line!.x + line!.w)
        })

        it("keeps the handle that turns a box in reach when its foot is off the slide", () => {
          const { rect } = openMixed()
          act(() => ps().updateElement(rect, { x: 800, y: 900, w: 300, h: 400 }))
          act(() => ps().setSelection([rect]))
          expect(underTurn().y).toBeLessThan(900)
        })

        /** What the label under a held item says, or null while it is hidden. */
        const label = () => {
          const shown = [...page().querySelectorAll<HTMLElement>("div")].find(
            (n) => !n.firstElementChild && n.style.display === "block" && n.textContent,
          )
          return shown?.textContent ?? null
        }

        it("says the size or the turn under an item only while its handle is held", () => {
          const { rect } = openMixed()
          act(() => ps().setSelection([rect]))
          const handle = (find: (h: HTMLElement) => boolean) =>
            [...document.querySelectorAll<HTMLElement>("[data-studio-handle]")].find(find)!
          expect(label()).toBeNull()
          pointer(
            handle((h) => h.style.cursor === "se-resize"),
            "pointerdown",
          )
          pointer(window, "pointermove", 40, 40)
          const side = Math.round(shape().w + slide(40))
          expect(label()).toBe(`${side} × ${side}`)
          pointer(window, "pointerup", 40, 40)
          expect(label()).toBeNull()

          const { x, y, w, h } = shape()
          const [cx, cy] = [(x + w / 2) / slide(1), (y + h / 2) / slide(1)]
          pointer(
            handle((n) => n.title === "Rotate"),
            "pointerdown",
            cx,
            cy + 100,
          )
          pointer(window, "pointermove", cx - 100, cy, { shiftKey: true })
          expect(label()).toBe("90°")
          pointer(window, "pointerup", cx - 100, cy, { shiftKey: true })
          expect(label()).toBeNull()
        })

        it("snaps to the middle of the slide, with a line there until it is let go", () => {
          const { rect } = openMixed()
          const middle = (ps().draft!.size.w - shape().w) / 2
          act(() => {
            ps().updateElement(rect, { x: Math.round(middle + slide(40)), y: 40 }, false)
            ps().setSelection([rect])
          })
          const lines = () => page().querySelectorAll('[style*="--color-action"]').length
          // 3 px short of the middle on the screen is near enough to snap.
          pointer(item(rect), "pointerdown")
          pointer(window, "pointermove", -37, 0)
          expect(lines()).toBeGreaterThan(0)
          pointer(window, "pointerup", -37, 0)
          expect(shape().x).toBe(middle)
          expect(lines()).toBe(0)
          // Alt lets it rest where the pointer leaves it.
          pointer(item(rect), "pointerdown")
          pointer(window, "pointermove", 4, 0, ALT)
          expect(lines()).toBe(0)
          pointer(window, "pointerup", 4, 0, ALT)
          expect(shape().x).toBe(Math.round(middle + slide(4)))
        })

        it("keeps a drag with Shift held on the one line it follows most", () => {
          const { rect } = openMixed()
          act(() => ps().setSelection([rect]))
          const { x, y } = shape()
          pointer(item(rect), "pointerdown")
          const held = { shiftKey: true, altKey: true }
          pointer(window, "pointermove", 60, 20, held)
          pointer(window, "pointerup", 60, 20, held)
          expect([shape().x, shape().y]).toEqual([Math.round(x + slide(60)), y])
        })

        it("picks what a box drawn from the empty slide touches, but nothing hidden", () => {
          const { text, rect, locked } = openMixed()
          pointer(page(), "pointerdown", 1, 1)
          expect(ps().selectedIds).toEqual([])
          pointer(window, "pointermove", 1200, 700)
          const drawn = () =>
            [...page().querySelectorAll<HTMLElement>("div")].filter(
              (n) => n.style.display === "block",
            )
          expect(drawn()).toHaveLength(1)
          pointer(window, "pointerup", 1200, 700)
          expect(drawn()).toHaveLength(0)
          expect(ps().selectedIds).toEqual([text, rect, locked])
          expect(ps().past).toHaveLength(0)
        })

        it("adds what a box drawn with Shift touches to what is picked", () => {
          const { text, rect } = openMixed()
          act(() => {
            ps().updateElement(rect, { x: 0, y: 0, w: 100, h: 100 }, false)
            ps().setSelection([text])
          })
          const shift = { shiftKey: true }
          pointer(page(), "pointerdown", 1, 1, shift)
          pointer(window, "pointermove", 30, 30, shift)
          pointer(window, "pointerup", 30, 30, shift)
          expect(ps().selectedIds).toEqual([text, rect])
        })
      })

      it("Cut takes away and pastes back the same items, so the locked one isn't doubled", () => {
        const { c, locked, hidden } = openMixed()
        key(c, "x", { ctrlKey: true })
        expect(ids()).toEqual([locked, hidden])
        key(c, "v", { ctrlKey: true })
        expect(els().slice(2)).toHaveLength(2)
      })
    })

    it("stops once on each group and leaves after the last one", () => {
      // Two groups whose members interleave in the stack: A, B, A, B.
      addShape("square")
      addShape("circle")
      usePresentationStore.setState({ selectedIds: [] })
      const [t, r1, r2, r3] = els()
      ps().commitElements((list) =>
        list.map((e) =>
          e.id === t.id || e.id === r2.id
            ? { ...e, groupId: "A" }
            : e.id === r1.id || e.id === r3.id
              ? { ...e, groupId: "B" }
              : e,
        ),
      )
      const c = focusCanvas()
      key(c, "Tab")
      expect([...ps().selectedIds].sort()).toEqual([t.id, r2.id].sort())
      key(c, "Tab")
      expect([...ps().selectedIds].sort()).toEqual([r1.id, r3.id].sort())
      const ev = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
      act(() => void c.dispatchEvent(ev))
      expect(ps().selectedIds).toEqual([])
      expect(ev.defaultPrevented).toBe(false)
    })

    it("goes on past the whole group after editing the text in it", () => {
      act(() => {
        ps().addText()
        addShape("circle")
      })
      const [, square, words, circle] = els().map((e) => e.id)
      act(() => {
        ps().commitElements((list) =>
          list.map((e) => (e.id === square || e.id === words ? { ...e, groupId: "A" } : e)),
        )
        ps().setSelection([])
      })
      act(() => {
        document
          .querySelector(`[data-eid="${words}"]`)!
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }))
      })
      key(get("textbox", "Text box. Esc to finish."), "Escape")
      expect(document.activeElement).toBe(canvas())
      key(canvas(), "Tab")
      expect(ps().selectedIds).toEqual([circle])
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
    const trialShown = () => document.querySelector("[data-template-trial]")

    it("tries a template over the slide, then Go back leaves the slide as it was", async () => {
      const draft = ps().draft
      click(get("button", "Try Title on this slide"))
      expect(trialShown()).not.toBeNull()
      expect(ps().draft).toBe(draft)
      expect(get("button", "Use on slide 1")).toBeTruthy()

      const back = get("button", "Go back")
      act(() => back.focus())
      click(back)
      await frames()
      expect(trialShown()).toBeNull()
      expect(ps().draft).toBe(draft)
      expect(all("toolbar", "Template preview")).toHaveLength(0)
      // Nothing was undone, so there is nothing to redo.
      expect(get("button", "Redo")).toHaveProperty("disabled", true)
      // The bar went away under the focus, so focus lands on the canvas.
      expect(document.activeElement).toBe(canvas())
    })

    it("keeps the canvas keys off the slide under a trial", () => {
      // One change first, so Undo would have something to take back.
      const c = focusCanvas()
      key(c, "a", { ctrlKey: true })
      key(c, "ArrowRight")
      usePresentationStore.setState({ selectedIds: [] })
      const draft = ps().draft
      click(get("button", "Try Title on this slide"))
      act(() => c.focus())

      const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
      act(() => void c.dispatchEvent(tab))
      // Tab picks nothing and leaves the canvas.
      expect(tab.defaultPrevented).toBe(false)
      expect(ps().selectedIds).toEqual([])
      for (const [k, mods] of [
        ["Delete", {}],
        ["ArrowRight", {}],
        ["Enter", {}],
        ["a", { ctrlKey: true }],
        ["d", { ctrlKey: true }],
        ["v", { ctrlKey: true }],
        ["z", { ctrlKey: true }],
      ] as const) {
        key(c, k, mods)
        expect(ps().selectedIds).toEqual([])
        expect(ps().draft).toBe(draft)
        expect(trialShown()).not.toBeNull()
      }

      // Esc goes back, and the keys reach the slide again.
      key(c, "Escape")
      expect(trialShown()).toBeNull()
      key(c, "Tab")
      expect(ps().selectedIds).toHaveLength(1)
    })

    it("Use on slide N keeps the template as one undo step", async () => {
      const before = els().map((e) => e.id)
      click(get("button", "Try Title on this slide"))
      const use = get("button", "Use on slide 1")
      act(() => use.focus())
      click(use)
      await frames()
      const used = els().map((e) => e.id)
      expect(used).not.toEqual(before)
      expect(trialShown()).toBeNull()
      expect(all("toolbar", "Template preview")).toHaveLength(0)
      expect(document.activeElement).toBe(canvas())

      key(canvas(), "z", { ctrlKey: true })
      expect(els().map((e) => e.id)).toEqual(before)
      key(canvas(), "z", { ctrlKey: true, shiftKey: true })
      expect(els().map((e) => e.id)).toEqual(used)
    })

    it("moving to another slide or adding one ends the trial and keeps the slide", () => {
      const [first, second] = order()
      const before = els().map((e) => e.id)
      click(get("button", "Try Title on this slide"))
      click(get("button", /^Slide 2,/))
      expect(ps().activeSlideId).toBe(second)
      expect(trialShown()).toBeNull()
      expect(all("toolbar", "Template preview")).toHaveLength(0)

      ps().setActiveSlide(first)
      click(get("button", "Try Title on this slide"))
      click(get("button", "Add slide"))
      expect(trialShown()).toBeNull()
      expect(
        ps()
          .draft!.slides.find((x) => x.id === first)!
          .elements.map((e) => e.id),
      ).toEqual(before)
      // Undo takes away the new slide and nothing else.
      key(focusCanvas(), "z", { ctrlKey: true })
      expect(order()).toHaveLength(3)
      expect(els().map((e) => e.id)).toEqual(before)
      expect(get("button", "Redo")).toHaveProperty("disabled", false)
    })

    describe("saving", () => {
      // The deck as the disk holds it, which is what survives a quit.
      const onDisk = () =>
        (disk.items as Presentation[] | null)?.find((p) => p.id === ps().draft!.id)
      const diskSlide = () =>
        onDisk()!
          .slides.find((x) => x.id === ps().activeSlideId)!
          .elements.map((e) => e.id)
      const saveLabel = () => get("status", /saved|Saving/).textContent
      const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
      const hold = () => {
        let release = () => {}
        disk.hold = new Promise<void>((r) => (release = r))
        return async () => {
          disk.hold = null
          release()
          await wait(0)
        }
      }
      const nudge = () => {
        const c = focusCanvas()
        key(c, "Tab")
        key(c, "Tab")
        key(c, "ArrowRight")
      }

      beforeEach(async () => {
        ps().saveEditor()
        await flushPresentations()
        vi.useFakeTimers()
      })
      afterEach(() => vi.useRealTimers())

      it("says saved only once the write is on disk, and writes once per pause", async () => {
        const writes = disk.writes
        const c = focusCanvas()
        key(c, "Tab")
        key(c, "Tab")
        for (let i = 0; i < 3; i++) key(c, "ArrowRight")
        const x = shape().x
        expect(saveLabel()).toBe("Saving")
        const release = hold()
        await wait(700)
        // The deck went to the disk, but the disk hasn't finished.
        expect(saveLabel()).toBe("Saving")
        expect(onDisk()!.slides[0].elements.find((e) => e.type === "shape")?.x).not.toBe(x)
        await release()
        expect(saveLabel()).toBe("All changes saved")
        expect(onDisk()!.slides[0].elements.find((e) => e.type === "shape")?.x).toBe(x)
        expect(disk.writes).toBe(writes + 1)
      })

      it("keeps saying Saving when a slow write lands after a newer change", async () => {
        nudge()
        const release = hold()
        await wait(700)
        key(canvas(), "ArrowRight")
        await release()
        expect(saveLabel()).toBe("Saving")
        await wait(700)
        expect(saveLabel()).toBe("All changes saved")
      })

      it("saves a new deck as it opens, and says Saving until it is on disk", async () => {
        act(() => usePresentationStore.setState({ isEditorOpen: false, draft: null }))
        const release = hold()
        act(() => openDeck())
        const id = ps().draft!.id
        expect(ps().items.some((p) => p.id === id)).toBe(true)
        expect(saveLabel()).toBe("Saving")
        await release()
        expect(saveLabel()).toBe("All changes saved")
        expect(onDisk()).toBeDefined()
      })

      it("writes only the deck being edited, not the rest of the library", async () => {
        const other = { ...ps().items[0], id: "other-deck", title: "Other" }
        act(() => usePresentationStore.setState((st) => ({ items: [...st.items, other] })))
        await wait(700)
        expect(onDisk()).toBeDefined()
        disk.sent.length = 0

        nudge()
        await wait(700)
        expect(disk.sent).toEqual([[ps().draft!.id]])
      })

      it("says not saved when the write fails, with a warning sign until it is", async () => {
        const warned = () =>
          !!get("status", /saved|Saving/).querySelector("svg.lucide-triangle-alert")
        expect(warned()).toBe(false)
        disk.fail = true
        nudge()
        await wait(700)
        expect(saveLabel()).toBe("Not saved")
        expect(warned()).toBe(true)
        disk.fail = false
        key(canvas(), "ArrowRight")
        await wait(700)
        expect(saveLabel()).toBe("All changes saved")
        expect(warned()).toBe(false)
      })

      it("a failed write says so only while it is the newest, and a later change is saved", async () => {
        nudge()
        const release = hold()
        disk.fail = true
        await wait(700)
        key(canvas(), "ArrowRight")
        await release()
        // The write that failed is old news: a newer change is on its way.
        expect(saveLabel()).toBe("Saving")
        await wait(700)
        expect(saveLabel()).toBe("Not saved")
        disk.fail = false
        key(canvas(), "ArrowRight")
        expect(saveLabel()).toBe("Saving")
        await wait(700)
        expect(saveLabel()).toBe("All changes saved")
        expect(onDisk()!.slides[0].elements.find((e) => e.type === "shape")?.x).toBe(shape().x)
      })

      it("saves an undo made after a save, like any other change", async () => {
        const was = shape().x
        nudge()
        await wait(700)
        expect(saveLabel()).toBe("All changes saved")
        key(canvas(), "z", { ctrlKey: true })
        expect(shape().x).toBe(was)
        expect(saveLabel()).toBe("Saving")
        await wait(700)
        expect(saveLabel()).toBe("All changes saved")
        expect(onDisk()!.slides[0].elements.find((e) => e.type === "shape")?.x).toBe(was)
      })

      it("never saves a template on trial and saves once it is used", async () => {
        const before = els().map((e) => e.id)
        click(get("button", "Try Title on this slide"))
        await wait(2000)
        expect(diskSlide()).toEqual(before)
        expect(saveLabel()).toBe("Trial not saved")

        click(get("button", "Use on slide 1"))
        await wait(700)
        expect(diskSlide()).toEqual(els().map((e) => e.id))
        expect(diskSlide()).not.toEqual(before)
        expect(saveLabel()).toBe("All changes saved")
      })

      it("saves a change made just before the trial", async () => {
        nudge()
        const moved = shape().x
        click(get("button", "Try Title on this slide"))
        await wait(2000)
        expect(onDisk()!.slides[0].elements.find((e) => e.type === "shape")?.x).toBe(moved)
      })

      it("Done waits for the disk before closing", async () => {
        nudge()
        const moved = shape().x
        const release = hold()
        click(get("button", "Done"))
        await wait(0)
        // Still open while the write runs.
        expect(ps().isEditorOpen).toBe(true)
        await release()
        expect(ps().isEditorOpen).toBe(false)
        expect(
          (disk.items as Presentation[])[0].slides[0].elements.find((e) => e.type === "shape")?.x,
        ).toBe(moved)
      })

      it("Done saves an edit made while its write runs before closing", async () => {
        nudge()
        const release = hold()
        click(get("button", "Done"))
        await wait(0)
        act(() => ps().setTitle("Renamed during Done"))
        await release()
        expect(ps().isEditorOpen).toBe(false)
        expect((disk.items as Presentation[])[0].title).toBe("Renamed during Done")
        expect(askMock).not.toHaveBeenCalled()
      })

      it("Done saves a name still in its field when the write it waited on lands", async () => {
        nudge()
        const release = hold()
        click(get("button", "Done"))
        await wait(0)
        // The name is typed while the write runs, and the field still has focus.
        click(get("button", /^Name: .*Rename$/))
        const field = studio().querySelector<HTMLInputElement>('input[aria-label="Name"]')!
        expect(document.activeElement).toBe(field)
        field.value = "Typed during Done"
        await release()
        expect(ps().isEditorOpen).toBe(false)
        expect((disk.items as Presentation[])[0].title).toBe("Typed during Done")
        expect(askMock).not.toHaveBeenCalled()
      })

      it("Done asks before closing when the write fails, even after a failed autosave", async () => {
        disk.fail = true
        nudge()
        await wait(700)
        // The autosave failed first. Done must still ask, not close.
        expect(saveLabel()).toBe("Not saved")
        askMock.mockResolvedValueOnce(false)
        click(get("button", "Done"))
        await wait(0)
        expect(askMock).toHaveBeenCalledTimes(1)
        expect(askMock.mock.calls[0][1]).toMatchObject({
          okLabel: "Close anyway",
          cancelLabel: "Keep editing",
        })
        expect(ps().isEditorOpen).toBe(true)
        expect(saveLabel()).toBe("Not saved")

        askMock.mockResolvedValueOnce(true)
        click(get("button", "Done"))
        await wait(0)
        expect(ps().isEditorOpen).toBe(false)
      })

      it("Done closes without asking once the disk works again", async () => {
        disk.fail = true
        nudge()
        await wait(700)
        disk.fail = false
        const moved = shape().x
        click(get("button", "Done"))
        await wait(0)
        expect(askMock).not.toHaveBeenCalled()
        expect(ps().isEditorOpen).toBe(false)
        expect(
          (disk.items as Presentation[])[0].slides[0].elements.find((e) => e.type === "shape")?.x,
        ).toBe(moved)
      })
    })

    it("Shift-click adds the template as a new slide instead", () => {
      click(get("button", "Try Title on this slide"), { shiftKey: true })
      expect(ps().draft!.slides).toHaveLength(4)
      expect(all("toolbar", "Template preview")).toHaveLength(0)
    })

    it("Undo and Redo of a new template slide open a slide that exists", () => {
      const [first] = order()
      click(get("button", "Try Title on this slide"), { shiftKey: true })
      const added = ps().activeSlideId!
      studioUi.set({ slideSel: [first, added] })
      key(focusCanvas(), "z", { ctrlKey: true })
      expect(order()).not.toContain(added)
      // Back on the slide the template was added from, with its items on the canvas.
      expect(ps().activeSlideId).toBe(first)
      expect(canvas().getAttribute("aria-label")).toMatch(/^Slide canvas\. 2 items/)
      const strip = (n: number) => get("button", new RegExp(`^Slide ${n},`))
      expect(strip(1).getAttribute("aria-current")).toBe("page")
      expect(strip(1).tabIndex).toBe(0)
      expect(studioUi.get().slideSel).toEqual([first])

      key(canvas(), "z", { ctrlKey: true, shiftKey: true })
      expect(ps().activeSlideId).toBe(added)
      expect(strip(order().indexOf(added) + 1).getAttribute("aria-current")).toBe("page")
    })
  })

  describe("focus", () => {
    it("lands on the canvas when the studio opens from a button outside it", () => {
      act(() => usePresentationStore.setState({ isEditorOpen: false, draft: null }))
      const opener = document.createElement("button")
      document.body.appendChild(opener)
      try {
        act(() => opener.focus())
        act(() => openDeck())
        expect(document.activeElement).toBe(canvas())
        act(() => ps().setSelection([shape().id]))
        const { x } = shape()
        key(document.activeElement!, "ArrowRight")
        expect(shape().x).toBe(x + 1)
      } finally {
        opener.remove()
      }
    })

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

    it("goes back to the picked box when a drawer tab is pressed with the mouse", () => {
      act(() => ps().setSelection([shape().id]))
      const before = els().length
      const tab = get("button", "Layers")
      act(() => tab.focus())
      click(tab, { detail: 1 })
      expect(studioUi.get().tab).toBe("layers")
      key(document.activeElement!, "Delete")
      expect(els()).toHaveLength(before - 1)
      expect(els().some((e) => e.type === "shape")).toBe(false)
    })

    it("stays on a drawer tab pressed from the keyboard, so Tab goes on from there", () => {
      const tab = get("button", "Layers")
      act(() => tab.focus())
      click(tab)
      expect(studioUi.get().tab).toBe("layers")
      expect(document.activeElement).toBe(tab)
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

    it("keeps an item's shape when its W or H is typed in Position", () => {
      focusCanvas()
      act(() => ps().updateElement(shape().id, { w: 400, h: 200 }, false))
      act(() => ps().setSelection([shape().id]))
      click(get("button", "Position"))
      const size = (label: "W" | "H", value: string) => {
        const box = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            box,
            value,
          )
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        key(box, "Enter")
        return [shape().w, shape().h]
      }
      expect(size("W", "600")).toEqual([600, 300])
      expect(size("H", "100")).toEqual([200, 100])
      click(get("button", "Keep shape: on"))
      expect(size("W", "500")).toEqual([500, 100])
    })

    it("Esc in a Position box drops what was typed and closes the panel", async () => {
      focusCanvas()
      act(() => ps().setSelection([shape().id]))
      const { x } = shape()
      const steps = ps().past.length
      click(get("button", "Position"))
      const box = document.querySelector<HTMLInputElement>('input[aria-label="X"]')!
      act(() => box.focus())
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "999")
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      key(box, "Escape")
      expect(box.value).toBe(String(x))
      await frames(3)
      expect(all("complementary", "Position")).toHaveLength(0)
      expect(document.activeElement).toBe(canvas())
      expect(shape().x).toBe(x)
      expect(ps().past).toHaveLength(steps)
      key(canvas(), "ArrowRight")
      expect(shape().x).toBe(x + 1)
    })
  })

  describe("adding to the slide from the library", () => {
    const { Image: RealImage } = globalThis
    /** Lets the photo that was picked finish loading. */
    let loaded: () => void = () => {}
    beforeEach(() => {
      globalThis.Image = class {
        naturalWidth = 1600
        naturalHeight = 900
        onload = () => {}
        set src(_: string) {
          loaded = () => this.onload()
        }
      } as unknown as typeof Image
      const file = { path: "/clip", fit: "cover", loop: false, mute: false } as const
      useMediaStore.setState({
        items: [
          { ...file, id: "photo", name: "Photo", kind: "image", src: "photo.png" },
          { ...file, id: "clip", name: "Clip", kind: "video", src: "clip.mp4" },
        ],
      })
    })
    afterEach(() => {
      globalThis.Image = RealImage
      useMediaStore.setState({ items: [] })
    })

    /** Open a tab and press one of its tiles, which takes focus as a mouse press does. */
    async function add(tab: "text" | "elements" | "uploads", tile: string) {
      act(() => studioUi.set({ tab, drawerOpen: true, panel: null }))
      const button = get("button", tile)
      act(() => button.focus())
      click(button)
      await act(async () => loaded())
    }

    it.each([
      ["a text box", "text", "Add a heading"],
      ["a shape", "elements", "Add square"],
      ["a photo", "uploads", "Add Photo to the slide"],
      ["a video", "uploads", "Add Clip to the slide"],
    ] as const)("hands the keys to %s just added", async (_what, tab, tile) => {
      const before = els().length
      await add(tab, tile)
      expect(els()).toHaveLength(before + 1)
      const added = els().at(-1)!
      key(document.activeElement!, "ArrowRight")
      expect(els().at(-1)!.x).toBe(added.x + 1)
      key(document.activeElement!, "d", { ctrlKey: true })
      expect(els()).toHaveLength(before + 2)
      key(document.activeElement!, "Delete")
      expect(els()).toHaveLength(before + 1)
    })

    it("puts each new text box clear of the words already there, while there is room", async () => {
      act(() => ps().setActiveSlide(order()[1]!))
      const box = () => els().map(({ x, y, w, h }) => ({ x, y, w, h }))
      await add("text", "Add a heading")
      const [heading] = box()
      await add("text", "Add body text")
      expect(box()[0]).toEqual(heading)
      const body = box()[1]!
      expect(body.y).toBeGreaterThanOrEqual(heading!.y + heading!.h)
      expect(body.y + body.h).toBeLessThanOrEqual(1080)
      await add("text", "Add a subheading")
      expect(box()[2]!.y).toBeGreaterThanOrEqual(body.y + body.h)

      // No room is left, so the next two step aside and hide nothing whole.
      await add("text", "Add a heading")
      await add("text", "Add a heading")
      const taken = box().map((b) => `${b.x},${b.y}`)
      expect(new Set(taken).size).toBe(5)
      expect(box()[3]).toEqual({ ...heading, x: heading!.x + 24, y: heading!.y + 24 })
      expect(box().slice(0, 2)).toEqual([heading, body])
    })

    it.each([
      ["shape", "elements", "Add square"],
      ["photo", "uploads", "Add Photo to the slide"],
      ["video", "uploads", "Add Clip to the slide"],
    ] as const)("puts a %s added again a step aside of the first", async (_what, tab, tile) => {
      act(() => ps().setActiveSlide(order()[1]!))
      for (let i = 0; i < 3; i++) await add(tab, tile)
      const { x, y } = els()[0]!
      expect(els().map((e) => [e.x - x, e.y - y])).toEqual([
        [0, 0],
        [24, 24],
        [48, 48],
      ])
    })

    it("adds no video whose file can't be read, and says so", async () => {
      act(() => studioUi.set({ tab: "uploads", drawerOpen: true, panel: null }))
      const before = ps().draft
      const tile = get("button", "Add Clip to the slide")
      act(() => void tile.querySelector("video")!.dispatchEvent(new Event("error")))
      click(tile)
      expect(ps().draft).toBe(before)
      expect(island.get().errors.at(-1)).toMatchObject({
        title: "Couldn't use Clip",
        detail:
          "The file may be damaged or gone. Open it on this computer to check it, or add another copy.",
      })
    })

    it("draws every shape on its tile, filled or as an outline", () => {
      act(() => studioUi.set({ tab: "elements", drawerOpen: true, panel: null }))
      for (const e of ELEMENTS) {
        const icon = get("button", `Add ${e.label.toLowerCase()}`).querySelector<HTMLElement>(
          "span[aria-hidden]",
        )!
        const filled = e.make(ps().draft!.master.shapeDefaults).fill !== "transparent"
        const { background, border } = icon.style
        expect([background !== "transparent", border.includes("solid")], e.label).toEqual([
          filled,
          !filled,
        ])
      }
    })

    it("leaves the keys in a field the operator went to while a photo loaded", async () => {
      act(() => studioUi.set({ tab: "uploads", drawerOpen: true, panel: null }))
      click(get("button", "Add Photo to the slide"))
      click(get("button", /^Name: .*Rename$/))
      const name = document.activeElement
      expect(name?.tagName).toBe("INPUT")
      await act(async () => loaded())
      expect(els().some((e) => e.type === "image")).toBe(true)
      expect(document.activeElement).toBe(name)
    })

    it("hands the keys to the canvas when a template is added as a new slide", () => {
      act(() => studioUi.set({ tab: "templates", drawerOpen: true, panel: null }))
      const add = all("button", /^Add .* as a new slide$/)[0]!
      act(() => add.focus())
      click(add)
      expect(order()).toHaveLength(4)
      expect(document.activeElement).toBe(canvas())
    })
  })

  describe("a text edit ends with its box and its focus", () => {
    const handles = () => document.querySelectorAll("[data-studio-handle]").length
    const text = () => els().find((e) => e.type === "text")
    /** Select the text box, open it with Enter and type into it. */
    function startTyping() {
      const c = focusCanvas()
      act(() => ps().setSelection([text()!.id]))
      key(c, "Enter")
      const box = get("textbox", "Text box. Esc to finish.")
      act(() => {
        box.textContent = "Typed"
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      return box
    }

    it("Esc in a side panel opened while typing goes back to the text box", async () => {
      const box = startTyping()
      const id = text()!.id
      click(get("button", "Position"))
      const close = get("button", "Close Position")
      act(() => close.focus())
      expect(studioUi.get().editingTextId).toBe(id)
      key(close, "Escape")
      await frames(3)
      expect(all("complementary", "Position")).toHaveLength(0)
      // Still typing, in the box, so an arrow moves the caret and not the box.
      expect(document.activeElement).toBe(box)
      const { x } = text()!
      key(box, "ArrowRight")
      expect(text()!.x).toBe(x)
      // Esc ends the edit: the handles come back and the arrow moves the box.
      key(box, "Escape")
      expect(studioUi.get().editingTextId).toBeNull()
      expect(document.activeElement).toBe(canvas())
      expect(handles()).toBeGreaterThan(0)
      key(canvas(), "ArrowRight")
      expect(text()!.x).toBe(x + 1)
    })

    it("focus that reaches the canvas while typing ends the edit", () => {
      startTyping()
      const id = text()!.id
      const { x } = text()!
      click(get("button", "Position"))
      act(() => document.querySelector<HTMLInputElement>('input[aria-label="X"]')!.focus())
      const c = focusCanvas()
      expect(studioUi.get().editingTextId).toBeNull()
      expect(ps().selectedIds).toEqual([id])
      expect(handles()).toBeGreaterThan(0)
      key(c, "ArrowRight")
      expect(text()!.x).toBe(x + 1)
    })

    it.each(["Delete", "Hide"])("More > %s while typing ends the edit", async (name) => {
      startTyping()
      const more = get("button", "More")
      act(() => more.focus())
      expect(studioUi.get().editingTextId).not.toBeNull()
      key(more, "Enter")
      click(get("menuitem", new RegExp(`^${name}`)))
      // The edit ends with the box, before focus moves anywhere.
      expect(text()?.hidden ?? true).toBe(true)
      expect(studioUi.get().editingTextId).toBeNull()
      expect(studioUi.get().inline).toBeNull()
      await frames(3)
      // A delete takes the toolbar away, so focus lands on the canvas. A hide
      // keeps the box selected and its toolbar, so focus stays on More.
      if (name === "Delete") expect(document.activeElement).toBe(canvas())
      // The shape takes handles and the arrow moves it.
      const c = focusCanvas()
      key(c, "Tab")
      expect(ps().selectedIds).toEqual([shape().id])
      expect(handles()).toBeGreaterThan(0)
      const { x } = shape()
      key(c, "ArrowRight")
      expect(shape().x).toBe(x + 1)
      // The hint row no longer offers typing keys.
      expect(studio().querySelector("[data-hint-row]")!.textContent).not.toContain("Stop typing")
    })

    it("keys typed in one box take one undo step", () => {
      const before = structuredClone(text()!)
      const box = startTyping()
      act(() => {
        box.textContent = "Typed more"
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      expect(ps().past).toHaveLength(1)
      const undo = get("button", "Undo")
      act(() => undo.focus())
      click(undo)
      expect(text()).toEqual(before)
    })

    describe("once focus has passed through a side panel", () => {
      const hints = () => studio().querySelector("[data-hint-row]")!.textContent
      const editors = () => all("textbox", "Text box. Esc to finish.")
      /** A real click: the control takes focus, then the click lands. */
      function press(el: HTMLElement) {
        act(() => el.focus())
        click(el)
      }
      /** Type in the box, open Position and put focus in its X field. */
      function typeThenX() {
        const before = structuredClone(text()!)
        startTyping()
        click(get("button", "Position"))
        act(() => document.querySelector<HTMLInputElement>('input[aria-label="X"]')!.focus())
        expect(studioUi.get().editingTextId).toBe(before.id)
        return before
      }

      it("Undo on the top bar ends the edit, so the box shows the old text", () => {
        const before = typeThenX()
        press(get("button", "Undo"))
        expect(text()).toEqual(before)
        expect(studioUi.get().editingTextId).toBeNull()
        expect(editors()).toHaveLength(0)
        expect(hints()).not.toContain("Stop typing")
      })

      it("Ctrl Z on a panel button, then Esc, lands on the canvas and keeps the redo", async () => {
        const before = typeThenX()
        const close = get("button", "Close Position")
        act(() => close.focus())
        key(close, "z", { ctrlKey: true })
        expect(text()).toEqual(before)
        expect(studioUi.get().editingTextId).toBeNull()
        key(close, "Escape")
        await frames(3)
        // Not the old box, which would write its typed text back on the next key.
        expect(editors()).toHaveLength(0)
        expect(document.activeElement).toBe(canvas())
        expect(ps().past).toHaveLength(0)
        expect(ps().future).toHaveLength(1)
        key(canvas(), "y", { ctrlKey: true })
        expect(text()).not.toEqual(before)
        expect(ps().past).toHaveLength(1)
      })

      it("Elements > Add square ends the edit, and the square takes handles", () => {
        typeThenX()
        press(get("button", "Elements"))
        press(get("button", "Add square"))
        expect(studioUi.get().editingTextId).toBeNull()
        const [picked] = ps().selectedIds
        expect(els().find((e) => e.id === picked)?.type).toBe("shape")
        expect(handles()).toBeGreaterThan(0)
        expect(hints()).not.toContain("Stop typing")
      })
    })

    it("Ctrl Z on the Position button while typing ends the edit with the old text", () => {
      const before = structuredClone(text()!)
      startTyping()
      const position = get("button", "Position")
      act(() => position.focus())
      expect(studioUi.get().editingTextId).toBe(before.id)
      key(position, "z", { ctrlKey: true })
      expect(text()).toEqual(before)
      expect(studioUi.get().editingTextId).toBeNull()
      expect(all("textbox", "Text box. Esc to finish.")).toHaveLength(0)
    })
  })

  describe("transition panel", () => {
    afterEach(() => useSettingsStore.setState({ defaultTransition: DEFAULT_TRANSITION }))

    it("shows the Screens default a slide with no transition airs with, until one is picked", () => {
      useSettingsStore.setState({ defaultTransition: { ...DEFAULT_TRANSITION, type: "flip" } })
      expect(ps().draft!.master.transition).toBeUndefined()
      act(() => studioUi.openPanel("transition"))
      // The Studio has no Flip chip, so the note names it and no chip claims to be on.
      expect(studio().textContent).toContain(
        "Flip (3D), the default in Screens. Pick one to give this slide its own.",
      )
      const chips = TRANSITION_PRESETS.map((t) => get("button", t.label))
      expect(chips.filter((b) => b.getAttribute("aria-pressed") === "true")).toEqual([])
      expect(slideMenu(ps().activeSlideId!)).toContainEqual(
        expect.objectContaining({ label: "Transition · Flip (3D)" }),
      )

      click(get("button", "Fade"))
      const active = ps().draft!.slides.find((x) => x.id === ps().activeSlideId)!
      expect(active.transition?.type).toBe("fade")
      expect(get("button", "Fade").getAttribute("aria-pressed")).toBe("true")
      expect(studio().textContent).not.toContain("the default in Screens")
    })
  })

  describe("a slide's own transition", () => {
    const active = () => ps().draft!.slides.find((x) => x.id === ps().activeSlideId)!
    const directions = () => all("button", /^Moves /)

    beforeEach(() => act(() => studioUi.openPanel("transition")))

    it("asks which way only for one that moves, and keeps the way picked", () => {
      click(get("button", "Fade"))
      expect(directions()).toHaveLength(0)
      click(get("button", "Push"))
      click(get("button", "Moves up"))
      expect(active().transition).toMatchObject({ type: "slide", direction: "up" })
      expect(directions().map((b) => b.getAttribute("aria-pressed"))).toEqual([
        "false",
        "false",
        "true",
        "false",
      ])
      click(get("button", "Slide"))
      expect(active().transition).toMatchObject({ type: "cover", direction: "up" })
    })

    it("has no speed to set and nothing to play for None", () => {
      const play = () => get("button", "Play") as HTMLButtonElement
      click(get("button", "Fade"))
      expect(all("slider", "Speed")).toHaveLength(1)
      expect(play().disabled).toBe(false)
      click(get("button", "None"))
      expect(all("slider", "Speed")).toHaveLength(0)
      expect(play().disabled).toBe(true)
    })

    it("goes on every slide from Use on all slides, in one undo step", () => {
      click(get("button", "Zoom"))
      const steps = ps().past.length
      click(get("button", "Use on all slides"))
      expect(ps().draft!.slides.map((x) => x.transition?.type)).toEqual(["zoom", "zoom", "zoom"])
      expect(ps().past).toHaveLength(steps + 1)
    })
  })

  describe("animate panel", () => {
    // Picking an entrance plays it, which keeps the mouse off the slide for two seconds.
    afterEach(() => usePresentationStore.setState({ buildPreviewing: false }))

    const text = () => els().find((e) => e.type === "text")!
    const NAMES = ["None", "Fade", "Pop", "Zoom", "Wipe", "Rise", "Slide in"]
    const marked = () =>
      NAMES.filter((n) => get("button", n).getAttribute("aria-pressed") === "true")
    const open = (...ids: string[]) =>
      act(() => {
        ps().setSelection(ids)
        studioUi.set({ panel: "animate" })
      })

    it("marks the entrance an item has, and None takes it away", () => {
      open(text().id)
      expect(marked()).toEqual(["None"])
      expect((get("button", "Play") as HTMLButtonElement).disabled).toBe(true)
      click(get("button", "Rise"))
      expect(text().animation).toMatchObject({ type: "fly", direction: "up", trigger: "auto" })
      expect(marked()).toEqual(["Rise"])
      expect((get("button", "Play") as HTMLButtonElement).disabled).toBe(false)
      click(get("button", "Slide in"))
      expect(text().animation).toMatchObject({ type: "fly", direction: "left" })
      expect(marked()).toEqual(["Slide in"])
      click(get("button", "Zoom"))
      expect(marked()).toEqual(["Zoom"])
      click(get("button", "None"))
      expect(text().animation).toBeUndefined()
      expect(marked()).toEqual(["None"])
    })

    it("keeps its start, speed and delay when another entrance is picked", () => {
      open(text().id)
      click(get("button", "Fade"))
      expect(get("button", "With the slide").getAttribute("aria-pressed")).toBe("true")
      click(get("button", "On click"))
      key(get("slider", "Speed"), "ArrowRight")
      key(get("slider", "Delay"), "ArrowRight")
      const set = { trigger: "click", durationMs: 600, delayMs: 100 }
      expect(text().animation).toMatchObject({ type: "fade", ...set })
      click(get("button", "Pop"))
      expect(text().animation).toMatchObject({ type: "pop", ...set })
      expect(get("button", "On click").getAttribute("aria-pressed")).toBe("true")
    })

    it("offers a line at a time for words alone, and an order for one item", () => {
      const byLine = () =>
        [...document.querySelectorAll("label")].some((l) => /One line/.test(l.textContent!))
      open(text().id)
      click(get("button", "Fade"))
      expect([byLine(), all("group", "Animation order").length]).toEqual([true, 1])
      open(shape().id)
      click(get("button", "Fade"))
      expect([byLine(), all("group", "Animation order").length]).toEqual([false, 1])
      open(text().id, shape().id)
      expect([byLine(), all("group", "Animation order").length]).toEqual([false, 0])
    })

    it("puts an item later in the order, and no later than last", () => {
      open(text().id, shape().id)
      click(get("button", "Fade"))
      open(text().id)
      click(get("button", "Bigger animation order"))
      expect(text().animation?.order).toBe(1)
      expect((get("button", "Bigger animation order") as HTMLButtonElement).disabled).toBe(true)
    })
  })

  describe("effects panel", () => {
    const text = () => els().find((e) => e.type === "text") as TextElement
    const tile = (name: string) => get("button", `Ag${name}`)

    beforeEach(() =>
      act(() => {
        ps().setSelection([text().id])
        studioUi.openPanel("effects")
      }),
    )

    it("shows on each tile the effect it gives, and plain words on None", () => {
      const look = (name: string) => {
        const { textShadow, webkitTextStroke } = tile(name).querySelector<HTMLElement>(
          "span[style], [aria-hidden]",
        )!.style
        return `${textShadow}${webkitTextStroke}`
      }
      expect(look("None")).toBe("")
      const drawn = ["Shadow", "Lift", "Glow", "Outline", "Hollow", "Echo", "Neon"].map(look)
      expect(drawn).not.toContain("")
      expect(new Set(drawn).size).toBe(7)
    })

    it("offers a strength and a colour only for an effect that uses them", () => {
      const offers = () => [
        all("slider", "Intensity").length === 1,
        studio().textContent!.includes("Effect colour"),
      ]
      expect(offers()).toEqual([false, false])
      click(tile("Glow"))
      expect(offers()).toEqual([true, true])
      // Lift is a soft shadow in black, whatever colour is picked.
      click(tile("Lift"))
      expect(offers()).toEqual([true, false])
      click(tile("None"))
      expect(text().effect).toBeNull()
      expect(offers()).toEqual([false, false])
    })

    it("keeps the colour picked through another effect, until Auto lets it go", () => {
      const auto = () => get("button", "Auto").getAttribute("aria-pressed")
      click(tile("Glow"))
      expect(auto()).toBe("true")
      click(get("button", /ffb020/i))
      expect(auto()).toBe("false")
      click(tile("Neon"))
      expect(text().effect).toMatchObject({ type: "neon", color: "#ffb020" })
      click(get("button", "Auto"))
      expect(text().effect?.color).toBeUndefined()
      expect(auto()).toBe("true")
    })
  })

  describe("the bar over the slide", () => {
    const bars = () => all("toolbar", /tools$|^Locked item$/).map(nameOf)
    const add = (type: string) => {
      const el = Object.values(FIXTURE_ELEMENTS)
        .flat()
        .find((e) => e.type === type)!
      act(() => ps().addElements([{ ...el }]))
      return () => els().find((e) => e.type === type)!
    }

    it("has a video's own switches, and none of them for a table", () => {
      add("table")
      expect(bars()).toEqual(["Slide tools"])
      add("video")
      expect(bars()).toEqual(["Video tools"])
    })

    it("turns a video's repeat and sound on and off", () => {
      const video = add("video") as () => { loop?: boolean; mute?: boolean }
      const pressed = (name: string) => get("button", name).getAttribute("aria-pressed") === "true"
      act(() => ps().updateElement(ps().selectedIds[0]!, { loop: false, mute: true }, false))
      expect([pressed("Loop"), pressed("Sound")]).toEqual([false, false])
      click(get("button", "Loop"))
      click(get("button", "Sound"))
      expect(video()).toMatchObject({ loop: true, mute: false })
      expect([pressed("Loop"), pressed("Sound")]).toEqual([true, true])
      click(get("button", "Sound"))
      expect(video()).toMatchObject({ loop: true, mute: true })
    })

    it("widens a shape's border from its slider", () => {
      act(() => ps().setSelection([shape().id]))
      const width = () => (shape() as { strokeWidth?: number }).strokeWidth
      const was = width()!
      click(get("button", "Border and corners"))
      key(get("slider", "Border width"), "ArrowRight")
      expect(width()).toBe(was + 1)
    })

    it("offers only Unlock on a locked item, which brings its tools back", () => {
      act(() => {
        ps().commitElements((list) => toggleLockEls(list, [shape().id]))
        ps().setSelection([shape().id])
      })
      expect(bars()).toEqual(["Locked item"])
      click(get("button", "Unlock"))
      expect(shape().locked).toBeFalsy()
      expect(bars()).toEqual(["Shape tools"])
    })

    it("spaces three items evenly, and says when two are too few", () => {
      act(() => {
        addShape("circle")
        ps().commitElements((list) => list.map((e, i) => ({ ...e, x: [0, 150, 900][i]!, w: 100 })))
      })
      const ids = els().map((e) => e.id)
      const across = () => {
        key(get("button", "Distribute"), "Enter")
        return get("menuitem", "Space evenly across")
      }
      act(() => ps().setSelection(ids.slice(0, 2)))
      expect(across().getAttribute("aria-disabled")).toBe("true")
      expect(document.body.textContent).toContain("Pick three or more items")
      key(get("menuitem", "Space evenly across"), "Escape")

      act(() => ps().setSelection(ids))
      click(across())
      expect(els().map((e) => e.x)).toEqual([0, 450, 900])
    })

    it("changes the deck's shape from the menu, which ticks the one in use", () => {
      const open = () => key(get("button", /^Slide shape: /), "Enter")
      const ticked = () =>
        all("menuitem", / · /)
          .filter((m) => m.querySelector('[aria-label="On"]'))
          .map((m) => nameOf(m).split(" · ")[0])
      open()
      expect(ticked()).toEqual(["16:9"])
      click(get("menuitem", /^4:3 · Standard/))
      expect(ps().draft!.size).toEqual({ w: 1440, h: 1080 })
      expect(ps().past).toHaveLength(1)
      expect(all("button", "Slide shape: 4:3")).toHaveLength(1)
      open()
      expect(ticked()).toEqual(["4:3"])
      key(get("menuitem", /^4:3 · Standard/), "Escape")
    })
  })

  describe("preview", () => {
    // Slide 1 has a click build and a hidden click build, slide 2 is hidden.
    function buildDeck() {
      const d = ps().draft!
      const click = { type: "fade", durationMs: 300, delayMs: 0, trigger: "click" } as const
      const [first, second, third] = d.slides
      usePresentationStore.setState({
        draft: {
          ...d,
          slides: [
            {
              ...first,
              elements: first.elements.map((e, n) => ({
                ...e,
                animation: click,
                hidden: n === 0 ? true : undefined,
              })),
            },
            { ...second, hidden: true },
            third,
          ],
        },
      })
    }
    const counter = () => document.querySelector("[role=dialog][aria-label^=Preview] [aria-live]")!

    it("plays builds and slides the way the output does, skipping hidden ones", () => {
      buildDeck()
      click(get("button", "Preview"))
      const preview = get("dialog", /^Preview, slide 1 of 2$/)
      // The same background and foreground layers the live output draws.
      expect(preview.querySelector('[data-slide-layer="background"]')).toBeTruthy()
      expect(preview.querySelector('[data-slide-layer="foreground"]')).toBeTruthy()
      expect(counter().textContent).toBe("1 of 2 · Build 0 of 1")
      key(preview, "ArrowRight")
      expect(counter().textContent).toBe("1 of 2 · Build 1 of 1")
      expect(get("dialog", /^Preview, slide 1 of 2$/)).toBe(preview)
      // The hidden build takes no press and the hidden slide is not shown.
      key(preview, "ArrowRight")
      expect(get("dialog", /^Preview, slide 2 of 2$/)).toBe(preview)
      expect(counter().textContent).toBe("2 of 2")
      expect(get("button", "Next slide").hasAttribute("disabled")).toBe(true)
      // Back lands on the slide as it was left, then takes its builds off.
      key(preview, "ArrowLeft")
      expect(counter().textContent).toBe("1 of 2 · Build 1 of 1")
      key(preview, "ArrowLeft")
      expect(counter().textContent).toBe("1 of 2 · Build 0 of 1")
    })

    it("keeps undo, redo and zoom keys from the deck behind", () => {
      const c = focusCanvas()
      key(c, "Tab")
      key(c, "ArrowRight", { shiftKey: true })
      key(c, "z", { ctrlKey: true })
      const before = ps().draft
      const zoom = studioUi.get().zoom
      expect(ps().future).toHaveLength(1)

      click(get("button", "Preview"))
      const preview = get("dialog", /^Preview, slide 1 of 3$/)
      for (const mods of [{}, { shiftKey: true }]) {
        key(preview, "z", { ctrlKey: true, ...mods })
        expect(ps().draft).toBe(before)
        expect(ps().future).toHaveLength(1)
      }
      key(preview, "y", { ctrlKey: true })
      expect(ps().draft).toBe(before)
      for (const k of ["=", "-", "0"]) {
        key(preview, k, { ctrlKey: true })
        expect(studioUi.get().zoom).toBe(zoom)
      }
      // Tab still goes round inside the preview.
      const close = get("button", "Close preview")
      act(() => close.focus())
      key(close, "Tab")
      expect(preview.contains(document.activeElement)).toBe(true)
    })

    it("keeps focus inside while open, leaves Space to its buttons and gives focus back", async () => {
      buildDeck()
      const open = get("button", "Preview")
      act(() => open.focus())
      click(open)
      await frames()
      const preview = get("dialog", /^Preview, slide 1 of 2$/)
      expect(document.activeElement).toBe(preview)

      // Tab past the last button comes round to the first one in the preview.
      const close = get("button", "Close preview")
      act(() => close.focus())
      key(close, "Tab")
      expect(preview.contains(document.activeElement)).toBe(true)
      expect(document.activeElement).not.toBe(close)
      // Focus can't land on the studio behind.
      act(() => get("button", "Done").focus())
      expect(preview.contains(document.activeElement)).toBe(true)

      // Space on Close preview is the button's, not a step forward.
      act(() => close.focus())
      const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })
      act(() => void close.dispatchEvent(space))
      expect(space.defaultPrevented).toBe(false)
      expect(counter().textContent).toBe("1 of 2 · Build 0 of 1")
      // Space on the preview itself still steps.
      key(preview, " ")
      expect(counter().textContent).toBe("1 of 2 · Build 1 of 1")

      click(close)
      await act(() => new Promise((r) => setTimeout(r, 0)))
      expect(all("dialog", /^Preview/)).toHaveLength(0)
      expect(document.activeElement).toBe(open)
    })

    it("says why nothing shows when every slide is hidden", () => {
      const d = ps().draft!
      usePresentationStore.setState({
        draft: { ...d, slides: d.slides.map((x) => ({ ...x, hidden: true })) },
      })
      click(get("button", "Preview"))
      const preview = get("dialog", "Preview, nothing to show")
      expect(preview.textContent).toContain("Every slide is hidden, so nothing shows on screen.")
      expect(preview.querySelector("[data-slide-layer]")).toBeNull()
      click(get("button", "Close preview"))
      expect(all("dialog", /^Preview/)).toHaveLength(0)
    })
  })

  describe("slide grid", () => {
    function openGrid() {
      click(get("button", "Grid view"))
      const first = get("option", /^Slide 1,/)
      act(() => first.focus())
      return first
    }

    it("puts options straight under the listbox, each with its own menu button", () => {
      click(get("button", "Grid view"))
      const list = get("listbox", /^Slides\./)
      const items = [...list.children]
      expect(items).toHaveLength(3)
      for (const li of items) {
        expect(li.getAttribute("role")).toBe("presentation")
        const option = li.querySelector('[role="option"]')!
        expect(option.parentElement).toBe(li)
        // The menu button sits beside the option, not inside it.
        const menu = [...li.querySelectorAll("button")].find((b) => nameOf(b).endsWith(" options"))!
        expect(option.contains(menu)).toBe(false)
      }
    })

    it("has Tab go from the slide with focus to its own menu button, and skip the others", async () => {
      const stops = () => all("button", /^Slide \d options$/).filter((b) => b.tabIndex === 0)
      const first = openGrid()
      expect(stops().map(nameOf)).toEqual(["Slide 1 options"])
      key(first, "ArrowRight")
      await frames()
      expect(stops().map(nameOf)).toEqual(["Slide 2 options"])
    })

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

    it("opens on a slide just added, so Delete can't take the one picked before it", async () => {
      const [, second] = order()
      click(get("button", /^Slide 2,/))
      click(get("button", "Add slide"))
      const added = ps().activeSlideId!
      click(get("button", "Grid view"))
      const tile = get("option", /^Slide 3,/)
      expect(tile.getAttribute("aria-selected")).toBe("true")
      expect(get("option", /^Slide 2,/).getAttribute("aria-selected")).toBe("false")
      act(() => tile.focus())
      key(tile, "Delete")
      await frames()
      expect(order()).toContain(second)
      expect(order()).not.toContain(added)
    })

    it("picks a slide added from the grid, so Back to slide opens it", () => {
      openGrid()
      click(get("option", /^Slide 1,/))
      click(get("button", "Add slide"))
      const added = order()[3]
      expect(get("option", /^Slide 4,/).getAttribute("aria-selected")).toBe("true")
      expect(get("option", /^Slide 1,/).getAttribute("aria-selected")).toBe("false")
      click(get("button", "Back to slide"))
      expect(ps().activeSlideId).toBe(added)
    })

    it("hands the keys to a slide added from the grid, so Delete takes it off again", async () => {
      openGrid()
      const before = order()
      const add = get("button", "Add slide")
      act(() => add.focus())
      click(add)
      await frames()
      expect(order()).toHaveLength(4)
      key(document.activeElement!, "Delete")
      expect(order()).toEqual(before)
    })

    it("opens a slide's menu on a right-click on its tile, for every slide picked with it", async () => {
      const ids = order()
      openGrid()
      click(get("option", /^Slide 1,/))
      click(get("option", /^Slide 2,/), { ctrlKey: true })
      rightClick(get("option", /^Slide 3,/))
      expect(get("menuitem", /^Delete/).textContent).toBe("DeleteDel")
      key(get("menuitem", /^Delete/), "Escape")
      rightClick(get("option", /^Slide 1,/))
      click(get("menuitem", /^Delete 2 slides/))
      await frames(3)
      expect(order()).toEqual([ids[2]])
    })

    it("goes back to the picked slide when a drawer tab is pressed with the mouse", () => {
      const ids = order()
      openGrid()
      click(get("option", /^Slide 2,/))
      const tab = get("button", "Layers")
      act(() => tab.focus())
      click(tab, { detail: 1 })
      key(document.activeElement!, "Delete")
      expect(order()).toEqual([ids[0], ids[2]])
    })

    it("keeps the active slide marked when another tile is selected", () => {
      ps().setActiveSlide(order()[1])
      click(get("button", "Grid view"))
      click(get("option", /^Slide 3,/))
      const [first, second, third] = all("option", /./)
      expect(third.getAttribute("aria-selected")).toBe("true")
      expect(second.getAttribute("aria-selected")).toBe("false")
      // The selection ring moved, but the slide on the canvas still says so.
      expect(second.getAttribute("aria-current")).toBe("page")
      expect(second.querySelector("[data-current-mark]")?.textContent).toBe("On canvas")
      expect(first.querySelector("[data-current-mark]")).toBeNull()
      expect(third.querySelector("[data-current-mark]")).toBeNull()
    })

    it("redraws only the tiles whose marks change when one is picked", () => {
      openGrid()
      click(get("option", /^Slide 1,/))
      // Each tile reads its slide's items for its title every time it draws.
      const drawn: number[] = []
      ps().draft!.slides.forEach((s, i) => {
        const { elements } = s
        Object.defineProperty(s, "elements", {
          get: () => (drawn.push(i + 1), elements),
          configurable: true,
          enumerable: true,
        })
      })
      click(get("option", /^Slide 3,/))
      expect([...new Set(drawn)]).toEqual([1, 3])
    })

    it("Esc goes back to the slide being edited, not the selected tile", async () => {
      const [first, second] = order()
      const tile = openGrid()
      key(tile, "ArrowRight")
      await frames()
      expect(studioUi.get().slideSel).toEqual([second])
      const other = get("option", /^Slide 2,/)
      expect(document.activeElement).toBe(other)
      key(other, "Escape")
      await frames()
      expect(all("main", "All slides")).toHaveLength(0)
      expect(ps().activeSlideId).toBe(first)
      expect(document.activeElement).toBe(canvas())
    })

    it("Enter on a tile opens that slide with focus on the canvas", async () => {
      const [first, second] = order()
      ps().setActiveSlide(second)
      const tile = openGrid()
      key(tile, "Enter")
      await frames()
      expect(all("main", "All slides")).toHaveLength(0)
      expect(ps().activeSlideId).toBe(first)
      expect(document.activeElement).toBe(canvas())
      // The canvas has the keys: Tab picks an item and an arrow moves it.
      key(document.activeElement!, "Tab")
      const [id] = ps().selectedIds
      const x = () => els().find((e) => e.id === id)!.x
      const before = x()
      key(document.activeElement!, "ArrowRight")
      expect(x()).toBe(before + 1)
    })

    it("Esc before the canvas is measured still lands on the canvas", async () => {
      const tile = openGrid()
      // The stage reports its size late, so the page is not there when Esc lands.
      const late: (() => void)[] = []
      globalThis.ResizeObserver = class extends SizedObserver {
        override observe(target: Element) {
          late.push(() => super.observe(target))
        }
      } as unknown as typeof ResizeObserver
      try {
        key(tile, "Escape")
        await frames()
        expect(all("main", "All slides")).toHaveLength(0)
        expect(all("application", /^Slide canvas/)).toHaveLength(0)
        act(() => late.forEach((f) => f()))
      } finally {
        globalThis.ResizeObserver = SizedObserver as unknown as typeof ResizeObserver
      }
      expect(document.activeElement).toBe(canvas())
      key(document.activeElement!, "Tab")
      const [id] = ps().selectedIds
      const x = () => els().find((e) => e.id === id)!.x
      const before = x()
      key(document.activeElement!, "ArrowRight")
      expect(x()).toBe(before + 1)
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

    it.each([
      ["Shift and an arrow", (el: Element) => key(el, "ArrowRight", { shiftKey: true })],
      ["Shift and a click", () => click(get("option", /^Slide 2,/), { shiftKey: true })],
    ])(
      "picks from the slide with focus on %s, after a delete took the first one",
      async (_, extend) => {
        const first = openGrid()
        key(first, "Enter", { shiftKey: false })
        openGrid()
        click(get("option", /^Slide 1,/))
        key(get("option", /^Slide 1,/), "Delete")
        await frames()
        const [now, next] = order()
        extend(document.activeElement!)
        expect(studioUi.get().slideSel).toEqual([now, next])
      },
    )

    it("picks from the slide already picked when the first click has Shift", () => {
      const ids = order()
      ps().setActiveSlide(ids[2]!)
      openGrid()
      click(get("option", /^Slide 2,/), { shiftKey: true })
      expect(studioUi.get().slideSel).toEqual([ids[1], ids[2]])
    })

    it("picks from the slide Esc left picked", () => {
      const ids = order()
      const first = openGrid()
      click(first)
      key(first, "ArrowRight", { shiftKey: true })
      const second = get("option", /^Slide 2,/)
      key(second, "Escape")
      expect(studioUi.get().slideSel).toEqual([ids[1]])
      key(second, "ArrowRight", { shiftKey: true })
      expect(studioUi.get().slideSel).toEqual([ids[1], ids[2]])
    })

    it("closes the side panel, which has nothing to set in the grid", () => {
      act(() => studioUi.set({ panel: "adjust" }))
      openGrid()
      expect(studioUi.get().panel).toBeNull()
    })

    it("says a deck keeps one slide when Del would take them all", () => {
      act(() => island.reset())
      const ids = order()
      const first = openGrid()
      key(first, "a", { ctrlKey: true })
      key(first, "Delete")
      expect(order()).toEqual(ids)
      expect(island.get().notice?.title).toBe("A deck keeps at least one slide")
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

    it("drags every slide picked, or just the one held when it isn't picked", () => {
      const ids = order()
      const tile = (n: number) => get("option", new RegExp(`^Slide ${n},`))
      key(openGrid(), "ArrowRight", { shiftKey: true })
      dragSlide(tile(1), tile(3), "after")
      expect(order()).toEqual([ids[2], ids[0], ids[1]])
      expect(get("status", "Moved 2 slides to position 2")).toBeTruthy()
      dragSlide(tile(1), tile(2), "after")
      expect(order()).toEqual([ids[0], ids[2], ids[1]])
    })

    it("takes a slide let go on the landing line between two tiles", () => {
      const ids = order()
      const tile = (n: number) => get("option", new RegExp(`^Slide ${n},`))
      openGrid()
      dragSlide(tile(1), tile(2), "after", "drop", tile(1).closest("ul")!)
      expect(order()).toEqual([ids[1], ids[0], ids[2]])
    })

    it("shows one landing line, before the next tile or after the last one", () => {
      const tile = (n: number) => get("option", new RegExp(`^Slide ${n},`))
      openGrid()
      const lines = () =>
        [1, 2, 3].map((n) => {
          const line = tile(n).closest("li")!.querySelector("span.bg-action")
          if (!line) return null
          return line.className.includes("-left-") ? "before" : "after"
        })
      dragSlide(tile(3), tile(1), "after", "dragover")
      expect(lines()).toEqual([null, "before", null])
      dragSlide(tile(1), tile(3), "after", "dragover")
      expect(lines()).toEqual([null, null, "after"])
      dragSlide(tile(1), tile(3), "after", "dragend")
      expect(lines()).toEqual([null, null, null])
    })

    it("moves and deletes only the slide with focus when it isn't one of those picked", () => {
      const ids = order()
      const first = openGrid()
      key(first, "a", { ctrlKey: true })
      key(first, " ")
      key(first, "ArrowRight", { ctrlKey: true })
      expect(order()).toEqual([ids[1], ids[0], ids[2]])
      key(first, "Delete")
      expect(order()).toEqual([ids[1], ids[2]])
    })

    it("puts the keys on the slide after the gap when several go", async () => {
      act(() => ps().duplicateSlides(order()))
      const ids = order()
      openGrid()
      click(get("option", /^Slide 2,/))
      click(get("option", /^Slide 4,/), { shiftKey: true })
      act(() => get("option", /^Slide 4,/).focus())
      key(get("option", /^Slide 4,/), "Delete")
      await frames()
      expect(order()).toEqual([ids[0], ids[4], ids[5]])
      expect(document.activeElement?.getAttribute("data-grid-button")).toBe(ids[4])
    })

    it("duplicates and deletes every slide picked", () => {
      const ids = order()
      const first = openGrid()
      key(first, "ArrowRight", { shiftKey: true })
      key(first, "d", { ctrlKey: true })
      expect(order()).toHaveLength(5)
      key(first, "Delete")
      const left = order()
      expect(left).toHaveLength(3)
      expect(left).not.toContain(ids[0])
      expect(left).not.toContain(ids[1])
    })

    it("keeps the keys on a slide after a delete from a slide's menu or the bar", async () => {
      const ids = order()
      openGrid()
      const dots = document.querySelector<HTMLElement>(
        `[data-grid-slide="${ids[0]}"] [aria-label$=" options"]`,
      )!
      act(() => dots.focus())
      key(dots, "Enter")
      click(get("menuitem", /^Delete/))
      await frames(3)
      expect(order()).toEqual([ids[1], ids[2]])
      expect(nameOf(document.activeElement!)).toMatch(/^Slide 1,/)

      act(() => ps().duplicateSlides(order()))
      key(document.activeElement!, "ArrowRight", { shiftKey: true })
      const bar = get("button", "Delete")
      act(() => bar.focus())
      click(bar)
      await frames(3)
      expect(order()).toHaveLength(2)
      expect(nameOf(document.activeElement!)).toMatch(/^Slide \d,/)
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

    it("has one menu button that Tab stops at, the slide being edited's", () => {
      const stops = () => all("button", /^Slide \d options$/).filter((b) => b.tabIndex === 0)
      expect(stops().map(nameOf)).toEqual(["Slide 1 options"])
      key(get("button", /^Slide 1,/), "ArrowRight")
      expect(stops().map(nameOf)).toEqual(["Slide 2 options"])
    })

    it("steps between slides with the arrows", () => {
      const ids = order()
      const strip = get("button", /^Slide 1,/)
      act(() => strip.focus())
      key(strip, "ArrowRight")
      expect(ps().activeSlideId).toBe(ids[1])
    })

    it("puts a dragged slide where it is dropped, in one undo step", () => {
      const ids = order()
      const strip = (n: number) => get("button", new RegExp(`^Slide ${n},`))
      const steps = ps().past.length
      dragSlide(strip(1), strip(2), "after")
      expect(order()).toEqual([ids[1], ids[0], ids[2]])
      expect(ps().past).toHaveLength(steps + 1)
      dragSlide(strip(3), strip(1), "before")
      expect(order()).toEqual([ids[2], ids[1], ids[0]])
      dragSlide(strip(1), strip(3), "after", "dragend")
      expect(order()).toEqual([ids[2], ids[1], ids[0]])
    })

    it("takes a slide let go on the landing line in the strip", () => {
      const ids = order()
      const strip = (n: number) => get("button", new RegExp(`^Slide ${n},`))
      dragSlide(strip(1), strip(2), "after", "drop", get("group", /^Slides\. Arrows/))
      expect(order()).toEqual([ids[1], ids[0], ids[2]])
    })

    /** The slide whose thumb has focus in the strip. */
    const onThumb = () => document.activeElement?.getAttribute("data-strip-button")
    /** Press an entry in the "…" menu of a slide in the strip. */
    function fromMenu(id: string, entry: RegExp) {
      const dots = document.querySelector<HTMLElement>(
        `[data-strip-slide="${id}"] [aria-label$=" options"]`,
      )!
      act(() => dots.focus())
      key(dots, "Enter")
      click(get("menuitem", entry))
    }

    it("says the menu closed when the slide goes and takes the menu with it", async () => {
      const [first] = order()
      fromMenu(first!, /^Delete/)
      await frames(3)
      expect(order()).not.toContain(first)
      expect(studioUi.get().menuOpen).toBe(false)
    })

    it("names no keys in a slide's menu that only work in the grid", async () => {
      const ids = order()
      const dots = document.querySelector<HTMLElement>(
        `[data-strip-slide="${ids[0]}"] [aria-label$=" options"]`,
      )!
      act(() => dots.focus())
      key(dots, "Enter")
      expect(get("menuitem", /^Duplicate/).textContent).toBe("Duplicate")
      expect(get("menuitem", /^Delete/).textContent).toBe("Delete")
    })

    it("hands the keys to the slide being edited when Grid view opens", async () => {
      const button = get("button", "Grid view")
      act(() => button.focus())
      click(button)
      await frames(3)
      expect(document.activeElement?.getAttribute("data-grid-button")).toBe(ps().activeSlideId)
    })

    it("hands the keys to the canvas when the library folds away", async () => {
      const button = get("button", "Fold the library away")
      act(() => button.focus())
      click(button)
      await frames(3)
      expect(studioUi.get().drawerOpen).toBe(false)
      expect(document.activeElement).toBe(canvas())
    })

    it("keeps focus on the slide it steps to or moves", async () => {
      const ids = order()
      const strip = get("button", /^Slide 1,/)
      act(() => strip.focus())
      key(strip, "ArrowRight")
      await frames()
      expect(onThumb()).toBe(ids[1])
      key(document.activeElement!, "ArrowRight", { altKey: true })
      await frames()
      expect(order()).toEqual([ids[0], ids[2], ids[1]])
      expect(onThumb()).toBe(ids[1])
      // Past the end it stays where it is and takes no undo step.
      const steps = ps().past.length
      key(document.activeElement!, "ArrowRight", { altKey: true })
      await frames()
      expect(order()).toEqual([ids[0], ids[2], ids[1]])
      expect(ps().past).toHaveLength(steps)
      key(document.activeElement!, "z", { ctrlKey: true })
      await frames()
      expect(order()).toEqual(ids)
      expect(onThumb()).toBe(ids[1])
    })

    it("takes the keys along to the slide Undo brings back", async () => {
      const ids = order()
      click(get("button", /^Slide 2,/))
      act(() => get("button", /^Slide 2,/).focus())
      key(document.activeElement!, "Delete")
      await frames()
      expect(onThumb()).toBe(ids[2])
      key(document.activeElement!, "z", { ctrlKey: true })
      await frames()
      expect(ps().activeSlideId).toBe(ids[1])
      expect(onThumb()).toBe(ids[1])
      // So Delete takes the slide on the canvas again, not the one after it.
      key(document.activeElement!, "Delete")
      expect(order()).toEqual([ids[0], ids[2]])
    })

    it("deletes the slide with the keys on Delete, and goes to the one in its place", async () => {
      const ids = order()
      click(get("button", /^Slide 2,/))
      act(() => get("button", /^Slide 2,/).focus())
      key(document.activeElement!, "Delete")
      await frames()
      expect(order()).toEqual([ids[0], ids[2]])
      expect(ps().activeSlideId).toBe(ids[2])
      expect(onThumb()).toBe(ids[2])
      expect(get("status", "Slide deleted")).toBeTruthy()
      key(document.activeElement!, "Backspace")
      await frames()
      expect(order()).toEqual([ids[0]])
      expect(onThumb()).toBe(ids[0])
      // The last slide stays, and Hark says why.
      key(document.activeElement!, "Delete")
      expect(order()).toEqual([ids[0]])
      expect(island.get().notice?.title).toBe("A deck keeps at least one slide")
      key(document.activeElement!, "z", { ctrlKey: true })
      key(document.activeElement!, "z", { ctrlKey: true })
      expect(order()).toEqual(ids)
    })

    it("gives the keys to a slide that Add slide makes, so Delete takes it away again", async () => {
      const ids = order()
      const add = get("button", "Add slide")
      act(() => add.focus())
      click(add)
      await frames()
      expect(order()).toHaveLength(4)
      expect(onThumb()).toBe(ps().activeSlideId)
      key(document.activeElement!, "Delete")
      expect(order()).toEqual(ids)
    })

    it("opens a slide's menu on a right-click on its picture", async () => {
      const ids = order()
      rightClick(get("button", /^Slide 2,/))
      expect(document.body.textContent).toContain("Slide 2 · ")
      click(get("menuitem", /^Delete/))
      await frames(3)
      expect(order()).toEqual([ids[0], ids[2]])
      expect(studioUi.get().menuOpen).toBe(false)
    })

    it("has no menu on a right-click between slides", () => {
      rightClick(get("group", /^Slides\. Arrows/))
      expect(all("menuitem", /^Delete/)).toHaveLength(0)
    })

    it("deletes the slide its menu is on, opens the one in its place, and undo brings it back", async () => {
      const ids = order()
      fromMenu(ids[0]!, /^Delete/)
      await frames(3)
      expect(order()).toEqual([ids[1], ids[2]])
      expect(ps().activeSlideId).toBe(ids[1])
      // The menu went with its slide, so the keys go back to the canvas.
      expect(document.activeElement).toBe(canvas())
      key(canvas(), "z", { ctrlKey: true })
      expect(order()).toEqual(ids)
      expect(ps().activeSlideId).toBe(ids[0])
    })

    it("duplicates the slide its menu is on and opens the copy", async () => {
      const ids = order()
      fromMenu(ids[0]!, /^Duplicate/)
      await frames(3)
      expect(order()).toHaveLength(4)
      expect([order()[0], ...order().slice(2)]).toEqual(ids)
      expect(ps().activeSlideId).toBe(order()[1])
    })

    it("acts on every slide picked in the grid, and only on one that isn't picked", async () => {
      const ids = order()
      act(() => studioUi.set({ slideSel: [ids[0]!, ids[1]!] }))
      fromMenu(ids[2]!, /^Hide slide$/)
      await frames(3)
      expect(ps().draft!.slides.map((x) => !!x.hidden)).toEqual([false, false, true])
      fromMenu(ids[0]!, /^Delete 2 slides/)
      await frames(3)
      expect(order()).toEqual([ids[2]])
    })

    describe("with more slides than fit", () => {
      const list = () => get("group", /^Slides\./)
      const arrow = (way: "left" | "right") => {
        const b = document.querySelector<HTMLElement>(`[aria-label="Scroll slides ${way}"]`)
        return !!b && !b.hidden
      }
      /** jsdom lays nothing out: 132 px slides, 14 apart, in 600 px less 40 for each arrow. */
      const PAD = 8
      let width = 600
      const room = () => width - (arrow("left") ? 40 : 0) - (arrow("right") ? 40 : 0)
      const edgesOf = (i: number) => ({ left: PAD + i * 146, right: PAD + i * 146 + 132 })
      const inView = (i: number) =>
        edgesOf(i).left >= list().scrollLeft && edgesOf(i).right <= list().scrollLeft + room()

      let layout: { mockRestore: () => void }[]
      beforeEach(() => {
        width = 600
        const scrolls = vi.spyOn(Element.prototype, "scrollIntoView")
        layout = [
          scrolls,
          vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(room),
          vi
            .spyOn(Element.prototype, "scrollWidth", "get")
            .mockImplementation(() => edgesOf(order().length - 1).right + PAD),
        ]
        scrolls.mockImplementation(function (this: Element) {
          const id = this.closest<HTMLElement>("[data-strip-slide]")?.dataset.stripSlide
          if (!id) return
          const { left, right } = edgesOf(order().indexOf(id))
          const pad = list().classList.contains("scroll-px-2") ? PAD : 0
          const was = list().scrollLeft
          if (left - pad < was) list().scrollLeft = left - pad
          else if (right + pad > was + room()) list().scrollLeft = right + pad - room()
          if (list().scrollLeft !== was) list().dispatchEvent(new Event("scroll"))
        })
      })
      afterEach(() => layout.forEach((spy) => spy.mockRestore()))

      it("brings an added slide into view and shows the way back", () => {
        expect(arrow("left") || arrow("right")).toBe(false)
        act(() => ps().setActiveSlide(order()[2]!))
        for (let i = 3; i < 8; i++) {
          click(get("button", "Add slide"))
          expect(ps().activeSlideId).toBe(order()[i])
          expect(inView(i)).toBe(true)
        }
        expect(arrow("left")).toBe(true)
        expect(arrow("right")).toBe(false)
      })

      it("keeps the slide on the canvas in view when a drawer takes room from the strip", () => {
        act(() => ps().duplicateSlides(order()))
        act(() => ps().setActiveSlide(order()[5]!))
        expect(inView(5)).toBe(true)
        width = 380
        resized(list().parentElement!, list())
        expect(inView(5)).toBe(true)
        expect(arrow("left")).toBe(true)
        expect(arrow("right")).toBe(false)
      })

      it("leaves the strip where it was scrolled to by hand", () => {
        act(() => ps().duplicateSlides(order()))
        act(() => ps().setActiveSlide(order()[0]!))
        list().scrollLeft = 200
        act(() => void list().dispatchEvent(new Event("scroll")))
        expect(arrow("left")).toBe(true)
        // The arrow that came takes some of the strip's own width.
        resized(list())
        expect(list().scrollLeft).toBe(200)
        expect(inView(0)).toBe(false)
      })

      it("shows the arrow for slides added out of view", () => {
        act(() => ps().duplicateSlides(order()))
        act(() => ps().setActiveSlide(order()[0]!))
        expect(inView(0)).toBe(true)
        expect(arrow("left")).toBe(false)
        expect(arrow("right")).toBe(true)
      })

      it("shows the whole last slide on End, and the first on Home", async () => {
        act(() => ps().duplicateSlides(order()))
        act(() => ps().setActiveSlide(order()[0]!))
        const first = get("button", /^Slide 1,/)
        act(() => first.focus())
        key(first, "End")
        await frames()
        expect(inView(5)).toBe(true)
        expect(arrow("right")).toBe(false)
        key(get("button", /^Slide 6,/), "Home")
        await frames()
        expect(inView(0)).toBe(true)
        expect(arrow("left")).toBe(false)
      })
    })
  })

  describe("a font picked for a selection across paragraphs", () => {
    const text = () => els().find((e) => e.type === "text")!
    /** Open a box holding two paragraphs, each with its own alignment. */
    function openTwoParagraphs() {
      const id = text().id
      act(() =>
        ps().updateElement(
          id,
          {
            // jsdom does not inherit font-weight, so the box reads back 400.
            fontWeight: 400,
            fontFamily: "Inter",
            align: "left",
            paragraphs: [
              { runs: [{ text: "First" }], align: "center" },
              { runs: [{ text: "Second" }], align: "right" },
            ],
          },
          false,
        ),
      )
      const c = focusCanvas()
      act(() => ps().setSelection([id]))
      key(c, "Enter")
      return get("textbox", "Text box. Esc to finish.")
    }
    function selectText(box: HTMLElement, from: [number, number], to: [number, number]) {
      const [a, b] = [...box.children].map((d) => d.firstChild!)
      const nodes = [a, b]
      const r = document.createRange()
      r.setStart(nodes[from[0]], from[1])
      r.setEnd(nodes[to[0]], to[1])
      act(() => {
        const s = window.getSelection()!
        s.removeAllRanges()
        s.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
    }
    function pickFont(font: string) {
      click(get("button", /^Font: /))
      click(get("option", font))
    }

    it("keeps both paragraphs and their alignment when both are selected whole", () => {
      const box = openTwoParagraphs()
      selectText(box, [0, 0], [1, 6])
      pickFont("Georgia")
      expect(text().paragraphs).toEqual([
        { runs: [{ text: "First", fontFamily: "Georgia" }], align: "center" },
        { runs: [{ text: "Second", fontFamily: "Georgia" }], align: "right" },
      ])
    })

    it("styles only the selected part of each paragraph", () => {
      const box = openTwoParagraphs()
      selectText(box, [0, 2], [1, 3])
      pickFont("Georgia")
      expect(text().paragraphs).toEqual([
        {
          runs: [{ text: "Fi" }, { text: "rst", fontFamily: "Georgia" }],
          align: "center",
        },
        {
          runs: [{ text: "Sec", fontFamily: "Georgia" }, { text: "ond" }],
          align: "right",
        },
      ])
      // The selection still covers what was styled, so a second pick restyles it.
      const s = window.getSelection()!
      expect(s.toString()).toBe("rstSec")
    })
  })

  describe("styling typed text", () => {
    const text = () => els().find((e) => e.type === "text")!
    /** Open a box holding `paragraphs`. Opening it selects all its text. */
    function openBox(paragraphs: TextParagraph[], fontSize = 48) {
      const id = text().id
      act(() =>
        ps().updateElement(
          id,
          { fontWeight: 400, fontFamily: "Inter", color: "#ffffff", fontSize, paragraphs },
          false,
        ),
      )
      const c = focusCanvas()
      act(() => ps().setSelection([id]))
      key(c, "Enter")
      // A browser says the box's select-all changed the selection; jsdom does not.
      act(() => void document.dispatchEvent(new Event("selectionchange")))
      return get("textbox", "Text box. Esc to finish.")
    }
    const runs = () => text().paragraphs!.map((p) => p.runs)
    const sizeInput = () => all("group", "Font size")[0].querySelector("input") as HTMLInputElement

    it("shows the box's numbers while typing and renumbers a new line", () => {
      const auto = { bullet: { auto: "arabicPeriod" } }
      const box = openBox([
        { ...auto, runs: [{ text: "One" }] },
        { ...auto, runs: [{ text: "Two" }] },
      ])
      const marks = () => Array.from(box.children, (c) => (c as HTMLElement).dataset.mark)
      expect(marks()).toEqual(["1.", "2."])
      // Enter copies the line's element, marks and all.
      const copy = box.children[0].cloneNode(true) as HTMLElement
      copy.textContent = "Half"
      act(() => {
        box.children[0].after(copy)
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      expect(marks()).toEqual(["1.", "2.", "3."])
      expect(runs()).toEqual([[{ text: "One" }], [{ text: "Half" }], [{ text: "Two" }]])
    })

    it("keeps a drag on the canvas from selecting the slide's words, but not typing", () => {
      const box = openBox([{ runs: [{ text: "Grace" }] }])
      expect(canvas().parentElement!.parentElement!.className).toContain("select-none")
      expect(box.className).toContain("select-text")
    })

    it("steps the size of a typed selection from the selection's size", () => {
      openBox([{ runs: [{ text: "Grace" }] }])
      expect(sizeInput().value).toBe("48")
      click(get("button", "Bigger font size"))
      click(get("button", "Bigger font size"))
      expect(runs()).toEqual([[{ text: "Grace", fontSize: 56 }]])
      expect(sizeInput().value).toBe("56")
      click(get("button", "Smaller font size"))
      expect(runs()).toEqual([[{ text: "Grace", fontSize: 52 }]])
      expect(sizeInput().value).toBe("52")
    })

    it("takes a small paragraph's own size off when the whole box is resized", () => {
      const box = openBox([
        { fontSize: 20, runs: [{ text: "Grace", fontSize: 20 }] },
        { fontSize: 16, runs: [{ text: "", fontSize: 16 }] },
      ])
      const line = box.children[0] as HTMLElement
      expect(line.style.fontSize).toBe("20px")
      // A caret, not a selection: size then changes the whole box.
      act(() => window.getSelection()!.collapse(line, 0))
      act(() => void document.dispatchEvent(new Event("selectionchange")))
      click(get("button", "Bigger font size"))
      expect(line.style.fontSize).toBe("")
      expect(line.querySelector("span")).toBeNull()
      expect(text().paragraphs).toEqual([{ runs: [{ text: "Grace" }] }, { runs: [{ text: "" }] }])
      // Typing after it does not bring the empty line's old size back.
      line.textContent = "Graces"
      act(() => void box.dispatchEvent(new Event("input", { bubbles: true })))
      expect(text().paragraphs).toEqual([{ runs: [{ text: "Graces" }] }, { runs: [{ text: "" }] }])
    })

    it("keeps the colour a typed-text drag ended on when the square loses the pointer", () => {
      openBox([{ runs: [{ text: "Grace" }] }])
      click(get("button", "Text colour"))
      const square = get("slider", "Saturation and brightness")
      square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
      square.setPointerCapture = () => {}
      square.hasPointerCapture = () => true
      const pointer = (type: string, x: number) => {
        const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: x })
        Object.defineProperty(ev, "pointerId", { value: 1 })
        act(() => void square.dispatchEvent(ev))
      }
      pointer("pointerdown", 20)
      pointer("pointermove", 30)
      // The browser takes the pointer back with no place of its own.
      pointer("lostpointercapture", 0)
      const colour = runs()[0][0].color
      expect(colour).toMatch(/^#[0-9a-f]{6}$/)
      expect(colour).not.toBe("#ffffff")
    })

    it("shows the font and colour of a typed selection, not the box's own", () => {
      openBox([{ runs: [{ text: "Grace", fontFamily: "Georgia", color: "#ff0000" }] }])
      const dot = () =>
        get("button", "Text colour").querySelector<HTMLElement>("span[aria-hidden]")!.style
          .background
      expect(get("button", /^Font: /).getAttribute("aria-label")).toBe("Font: Georgia")
      expect(dot()).toBe("rgb(255, 0, 0)")
      click(get("button", /^Font: /))
      click(get("option", "Arial"))
      // The font alone changing is enough for the toolbar to follow.
      expect(get("button", /^Font: /).getAttribute("aria-label")).toBe("Font: Arial")
      act(() => void liveText.current!.style("color", "#00ff00"))
      act(() => void document.dispatchEvent(new Event("selectionchange")))
      expect(get("button", /^Font: /).getAttribute("aria-label")).toBe("Font: Arial")
      expect(dot()).toBe("rgb(0, 255, 0)")
      // Once typing ends, the toolbar shows the box's own again.
      key(get("textbox", "Text box. Esc to finish."), "Escape")
      expect(get("button", /^Font: /).getAttribute("aria-label")).toBe("Font: Inter")
      expect(dot()).toBe("rgb(255, 255, 255)")
    })

    it("leaves no empty run behind for the caret to type into", () => {
      const box = openBox([{ runs: [{ text: "Gr", color: "#ff0000" }, { text: "ace" }] }])
      const red = box.querySelector("span")!.firstChild!
      const r = document.createRange()
      r.setStart(red, 0)
      r.setEnd(box.firstElementChild!.lastChild!, 3)
      act(() => {
        const s = window.getSelection()!
        s.removeAllRanges()
        s.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
      click(get("button", "Bigger font size"))
      expect(box.textContent).toBe("Grace")
      expect([...box.querySelectorAll("span")].filter((s) => !s.textContent)).toEqual([])
    })

    it("picks a second font over two paragraphs that already have one", () => {
      openBox([{ runs: [{ text: "First" }] }, { runs: [{ text: "Second" }] }])
      for (const font of ["Georgia", "Arial"]) {
        click(get("button", /^Font: /))
        click(get("option", font))
      }
      expect(runs()).toEqual([
        [{ text: "First", fontFamily: "Arial" }],
        [{ text: "Second", fontFamily: "Arial" }],
      ])
    })

    it("turns a red word white with the rest, and keeps a bold run bold", () => {
      openBox([
        {
          runs: [
            { text: "Bold", fontWeight: 700 },
            { text: " and " },
            { text: "red", color: "#ff0000" },
          ],
        },
      ])
      // The colour panel's pick, on release, over the whole box.
      act(() => void liveText.current!.style("color", "#ffffff"))
      expect(runs()).toEqual([[{ text: "Bold", fontWeight: 700 }, { text: " and red" }]])
    })

    /** Paste with `html` and `plain` on the clipboard, as a copy from a web page has. */
    function paste(box: HTMLElement, plain: string, html = "") {
      const event = new Event("paste", { bubbles: true, cancelable: true })
      const data: Record<string, string> = { "text/plain": plain, "text/html": html }
      Object.defineProperty(event, "clipboardData", {
        value: { getData: (type: string) => data[type] ?? "", types: Object.keys(data) },
      })
      act(() => void box.dispatchEvent(event))
      return event
    }

    it("pastes a web page's verse as plain paragraphs in the box's own style", () => {
      const box = openBox([{ runs: [{ text: "Old" }] }])
      const event = paste(
        box,
        "For God so loved the world,\r\nthat he gave\n\nJohn 3:16",
        '<div style="font-size:12px;color:#222;font-family:Times"><p>For God so loved the world,' +
          "<br>that he gave</p><p>John 3:16</p></div>",
      )
      expect(event.defaultPrevented).toBe(true)
      expect(runs()).toEqual([
        [{ text: "For God so loved the world," }],
        [{ text: "that he gave" }],
        [{ text: "" }],
        [{ text: "John 3:16" }],
      ])
      // The caret ends after the pasted text, so typing carries on there.
      const s = window.getSelection()!
      expect(s.isCollapsed).toBe(true)
      expect(s.anchorNode?.textContent).toBe("John 3:16")
      expect(s.anchorOffset).toBe("John 3:16".length)
    })

    it("pastes at the caret and splits the paragraph there, keeping its runs", () => {
      const box = openBox([
        { runs: [{ text: "Grace " }, { text: "mercy", color: "#00ff00" }], align: "right" },
      ])
      const r = document.createRange()
      r.setStart(box.firstChild!.firstChild!, 6)
      r.collapse(true)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(r)
      })
      paste(box, "and\npeace ")
      expect(text().paragraphs).toEqual([
        { runs: [{ text: "Grace and" }], align: "right" },
        { runs: [{ text: "peace " }, { text: "mercy", color: "#00ff00" }], align: "right" },
      ])
    })

    it("airs the pasted, refonted, resized and recoloured text as the Studio shows it", () => {
      // A browser's computed style inherits the size from the span around a
      // run; jsdom's does not, so this test gives it that.
      const own = window.getComputedStyle.bind(window)
      const inherited = vi.spyOn(window, "getComputedStyle").mockImplementation((elt, pseudo) => {
        const cs = own(elt, pseudo)
        if (cs.fontSize || !elt.parentElement) return cs
        const fontSize = window.getComputedStyle(elt.parentElement).fontSize
        return new Proxy(cs, {
          get: (t, k) => (k === "fontSize" ? fontSize : Reflect.get(t, k)),
        })
      })
      const box = openBox([
        { runs: [{ text: "For God " }, { text: "so", color: "#ff0000" }] },
        { runs: [{ text: "loved", fontFamily: "Georgia" }] },
      ])
      // The caret at the end, then a verse reference pasted from a web page.
      const end = document.createRange()
      end.selectNodeContents(box)
      end.collapse(false)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(end)
      })
      paste(box, " the world\nJohn 3:16", '<p style="color:#111;font-size:11px">x</p>')
      const all = document.createRange()
      all.selectNodeContents(box)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(all)
        document.dispatchEvent(new Event("selectionchange"))
      })
      click(get("button", /^Font: /))
      click(get("option", "Arial"))
      click(get("button", "Bigger font size"))
      click(get("button", "Bigger font size"))
      act(() => void liveText.current!.style("color", "#00ff00"))

      // Save, cue the slide from the schedule's deck and take it, as Program does.
      act(() => ps().saveEditor())
      const deck = ps().items.find((p) => p.id === ps().draft!.id)!
      act(() => {
        scheduleActions.cuePresentation(deck, 0)
        scheduleActions.commitLive()
      })
      const live = useBroadcastStore.getState().programSlide!
      expect(live.id).toBe(deck.slides[0].id)
      // Draw it with the output window's own layers.
      const out = document.createElement("div")
      document.body.appendChild(out)
      const outRoot = createRoot(out)
      act(() => outRoot.render(<>{slideLayers(live, DEFAULT_TRANSITION, 0).foreground}</>))
      const drawn = [...out.querySelectorAll<HTMLElement>("span")].filter((n) =>
        n.textContent?.trim(),
      )
      expect(drawn.map((n) => n.textContent)).toEqual([
        "For God so",
        "loved the world",
        "John 3:16",
      ])
      for (const n of drawn) {
        expect(n.style.fontFamily).toBe(fontStack("Arial"))
        expect(n.style.fontSize).toBe("56px")
        expect(n.style.color).toBe("rgb(0, 255, 0)")
      }
      act(() => outRoot.unmount())
      out.remove()
      inherited.mockRestore()
    })

    it("leaves the caret in the new empty paragraph after a paste that ends a line", () => {
      const box = openBox([{ runs: [{ text: "Amen" }] }])
      paste(box, "Psalm 23\n")
      expect(runs()).toEqual([[{ text: "Psalm 23" }], [{ text: "" }]])
      const s = window.getSelection()!
      expect(s.anchorNode).toBe(box.lastChild)
      expect(box.lastChild?.firstChild?.nodeName).toBe("BR")
    })

    describe("a paste over text across paragraphs", () => {
      const TWO: TextParagraph[] = [
        { runs: [{ text: "Grace to you" }] },
        { runs: [{ text: "and peace" }] },
      ]
      /** What the open box shows, one string per paragraph. */
      const shows = (box: HTMLElement) => [...box.childNodes].map((n) => n.textContent)
      function selectRange(r: Range) {
        act(() => {
          window.getSelection()!.removeAllRanges()
          window.getSelection()!.addRange(r)
          document.dispatchEvent(new Event("selectionchange"))
        })
      }

      it("puts the text in the box's one paragraph when opening selected both", () => {
        const box = openBox(TWO)
        paste(box, "Hope")
        expect(runs()).toEqual([[{ text: "Hope" }]])
        expect(shows(box)).toEqual(["Hope"])
        expect(box.children[0].nodeName).toBe("DIV")
      })

      it("puts the text in when both paragraphs' text is selected, as Ctrl+A does", () => {
        const box = openBox(TWO)
        const r = document.createRange()
        r.setStart(box.children[0].firstChild!, 0)
        r.setEnd(box.children[1].firstChild!, "and peace".length)
        selectRange(r)
        paste(box, "Hope")
        expect(runs()).toEqual([[{ text: "Hope" }]])
        expect(shows(box)).toEqual(["Hope"])
      })

      it("joins the paragraphs around the text from mid paragraph to mid paragraph", () => {
        const box = openBox(TWO)
        const r = document.createRange()
        r.setStart(box.children[0].firstChild!, "Grace ".length)
        r.setEnd(box.children[1].firstChild!, "and ".length)
        selectRange(r)
        paste(box, "X ")
        expect(runs()).toEqual([[{ text: "Grace X peace" }]])
        expect(shows(box)).toEqual(["Grace X peace"])
        // Lines still split from where the text went.
        paste(box, "and\n")
        expect(runs()).toEqual([[{ text: "Grace X and" }], [{ text: "peace" }]])
        expect(shows(box)).toEqual(["Grace X and", "peace"])
      })

      it("puts the text in a paragraph after Delete left the box holding a line break", () => {
        const box = openBox(TWO)
        // What Chrome leaves after Delete takes all the text.
        act(() => {
          box.innerHTML = "<br>"
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        const r = document.createRange()
        r.setStart(box, 0)
        selectRange(r)
        paste(box, "Hope")
        expect(runs()).toEqual([[{ text: "Hope" }]])
        expect(box.innerHTML).toBe("<div>Hope</div>")
      })

      it("puts typed text left straight in the box into the paragraph with the paste", () => {
        const box = openBox(TWO)
        act(() => {
          box.innerHTML = "Amen<br>"
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        const r = document.createRange()
        r.setStart(box.firstChild!, 4)
        selectRange(r)
        paste(box, " and amen")
        expect(runs()).toEqual([[{ text: "Amen and amen" }]])
        expect(box.innerHTML).toBe("<div>Amen and amen</div>")
      })

      it("gives a box the browser emptied a paragraph for the text", () => {
        const box = openBox(TWO)
        act(() => {
          box.replaceChildren()
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        const r = document.createRange()
        r.setStart(box, 0)
        selectRange(r)
        paste(box, "Hope")
        expect(runs()).toEqual([[{ text: "Hope" }]])
        expect(box.innerHTML).toBe("<div>Hope</div>")
      })

      it("keeps lines left straight in the box on either side of a paragraph in order", () => {
        const box = openBox(TWO)
        act(() => {
          box.innerHTML = "Amen<div>and</div>amen"
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        const r = document.createRange()
        r.setStart(box.lastChild!, 4)
        selectRange(r)
        paste(box, "!")
        expect(runs()).toEqual([[{ text: "Amen" }], [{ text: "and" }], [{ text: "amen!" }]])
        expect(box.innerHTML).toBe("<div>Amen</div><div>and</div><div>amen!</div>")
      })

      it("joins paragraphs held as p, as a dropped web page leaves them", () => {
        const box = openBox(TWO)
        act(() => {
          box.innerHTML = "<p>Grace to you</p><p>and peace</p>"
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        const r = document.createRange()
        r.setStart(box.children[0].firstChild!, "Grace ".length)
        r.setEnd(box.children[1].firstChild!, "and ".length)
        selectRange(r)
        paste(box, "X ")
        expect(runs()).toEqual([[{ text: "Grace X peace" }]])
        expect(box.innerHTML).toBe("<p>Grace X peace</p>")
      })
    })

    it("keeps the selection when the clipboard holds no text, only a picture", () => {
      const box = openBox([{ runs: [{ text: "Grace" }] }, { runs: [{ text: "peace" }] }])
      const event = paste(box, "", '<img src="data:image/png;base64,AAAA">')
      expect(event.defaultPrevented).toBe(true)
      expect(runs()).toEqual([[{ text: "Grace" }], [{ text: "peace" }]])
      expect(box.textContent).toBe("Gracepeace")
      expect(window.getSelection()!.toString()).toBe("Gracepeace")
    })

    describe("a drop on the open box", () => {
      const TWO: TextParagraph[] = [
        { runs: [{ text: "Grace to you" }] },
        { runs: [{ text: "and peace" }] },
      ]
      const WEB = '<p style="color:#123456;font-size:11px;font-family:Times"><b>Amen</b></p>'
      /** Drop `plain` and `html` with the text under the pointer at `at`. */
      function drop(box: HTMLElement, at: [Node, number], plain: string, html = "") {
        const event = new Event("drop", { bubbles: true, cancelable: true })
        const data: Record<string, string> = { "text/plain": plain, "text/html": html }
        Object.defineProperty(event, "dataTransfer", {
          value: { getData: (type: string) => data[type] ?? "" },
        })
        Object.defineProperty(document, "caretPositionFromPoint", {
          configurable: true,
          value: () => ({ offsetNode: at[0], offset: at[1] }),
        })
        try {
          act(() => void box.dispatchEvent(event))
        } finally {
          delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint
        }
        return event
      }

      it("puts text dragged in from another app where it lands, as plain text", () => {
        const box = openBox(TWO)
        const event = drop(box, [box.children[0].firstChild!, 12], " Amen\nSecond line", WEB)
        expect(event.defaultPrevented).toBe(true)
        expect(runs()).toEqual([
          [{ text: "Grace to you Amen" }],
          [{ text: "Second line" }],
          [{ text: "and peace" }],
        ])
        expect(box.querySelectorAll("span, b, p")).toHaveLength(0)
        const s = window.getSelection()!
        expect([s.anchorNode?.textContent, s.anchorOffset]).toEqual(["Second line", 11])
        // A size with the caret there is the box's, as after a paste.
        click(get("button", "Bigger font size"))
        expect(text().fontSize).toBe(52)
        expect(box.querySelectorAll("span")).toHaveLength(0)
      })

      it("puts nothing in where the text under the pointer is not the box's", () => {
        const box = openBox(TWO)
        const event = drop(box, [document.body, 0], "Amen")
        expect(event.defaultPrevented).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace to you" }], [{ text: "and peace" }]])
        expect(document.body.textContent).not.toContain("Amen")
      })

      it("leaves a word moved inside the box to the browser's own move", () => {
        const box = openBox(TWO)
        act(() => void box.children[0].dispatchEvent(new Event("dragstart", { bubbles: true })))
        expect(drop(box, [box.children[1].firstChild!, 9], "to").defaultPrevented).toBe(false)
        act(() => void box.children[0].dispatchEvent(new Event("dragend", { bubbles: true })))
        expect(drop(box, [box.children[1].firstChild!, 9], "!").defaultPrevented).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace to you" }], [{ text: "and peace!" }]])
      })

      it("puts nothing in for a drag that holds no text, only a file", () => {
        const box = openBox(TWO)
        const event = drop(box, [box.children[0].firstChild!, 0], "")
        expect(event.defaultPrevented).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace to you" }], [{ text: "and peace" }]])
        expect(box.textContent).toBe("Grace to youand peace")
      })
    })

    describe("a caret in a run with its own style", () => {
      /** A 48 px box with one word at 56 px, Georgia and red. */
      function caretInWord() {
        const box = openBox([
          {
            runs: [
              { text: "Grace " },
              { text: "to", fontSize: 56, fontFamily: "Georgia", color: "#ff0000" },
              { text: " you" },
            ],
          },
        ])
        const word = box.querySelector("span")!.firstChild!
        const r = document.createRange()
        r.setStart(word, 1)
        act(() => {
          window.getSelection()!.removeAllRanges()
          window.getSelection()!.addRange(r)
          document.dispatchEvent(new Event("selectionchange"))
        })
        return box
      }
      /** Type a key in the box, which saves what it shows. */
      const typed = (box: HTMLElement) =>
        act(() => void box.dispatchEvent(new Event("input", { bubbles: true })))
      const styled = (box: HTMLElement, prop: "fontSize" | "fontFamily" | "color") =>
        [...box.querySelectorAll<HTMLElement>("span")].filter((n) => n.style[prop])

      it("shows and steps the box's size, and the word at the caret follows", () => {
        const box = caretInWord()
        expect(sizeInput().value).toBe("48")
        for (const size of [52, 56]) {
          click(get("button", "Bigger font size"))
          expect(text().fontSize).toBe(size)
          expect(sizeInput().value).toBe(String(size))
          expect(runs()).toEqual([
            [
              { text: "Grace " },
              { text: "to", fontFamily: "Georgia", color: "#ff0000" },
              { text: " you" },
            ],
          ])
          expect(styled(box, "fontSize")).toEqual([])
          typed(box)
          expect(runs()[0][1]).toEqual({ text: "to", fontFamily: "Georgia", color: "#ff0000" })
        }
      })

      it("keeps the caret where it was in a word whose only style was its size", () => {
        const box = openBox([
          { runs: [{ text: "Grace " }, { text: "to", fontSize: 56 }, { text: " you" }] },
        ])
        const word = box.querySelector("span")!.firstChild!
        const r = document.createRange()
        r.setStart(word, 1)
        act(() => {
          window.getSelection()!.removeAllRanges()
          window.getSelection()!.addRange(r)
          document.dispatchEvent(new Event("selectionchange"))
        })
        click(get("button", "Bigger font size"))
        expect(box.innerHTML).toBe('<div style="">Grace to you</div>')
        const s = window.getSelection()!
        expect([s.anchorNode, s.anchorOffset]).toEqual([word, 1])
        // A second press before the browser reports the moved caret keeps it too.
        click(get("button", "Bigger font size"))
        expect([s.anchorNode, s.anchorOffset]).toEqual([word, 1])
      })

      it("takes no undo step for a Bold that changes nothing after a box-wide size", () => {
        caretInWord()
        click(get("button", "Bigger font size"))
        const steps = ps().past.length
        click(get("button", "Bold"))
        expect(ps().past).toHaveLength(steps)
      })

      it("shows and sets the box's font, and the word at the caret follows", () => {
        const box = caretInWord()
        const font = () => get("button", /^Font: /).getAttribute("aria-label")
        expect(font()).toBe("Font: Inter")
        click(get("button", /^Font: /))
        click(get("option", "Arial"))
        expect(text().fontFamily).toBe("Arial, sans-serif")
        expect(font()).toBe("Font: Arial")
        expect(styled(box, "fontFamily")).toEqual([])
        typed(box)
        expect(runs()).toEqual([
          [{ text: "Grace " }, { text: "to", fontSize: 56, color: "#ff0000" }, { text: " you" }],
        ])
      })

      it("shows and sets the box's colour, and the word at the caret follows", () => {
        const box = caretInWord()
        click(get("button", "Text colour"))
        const hex = () =>
          document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!
        expect(hex().value).toBe("#FFFFFF")
        act(() => {
          hex().focus()
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            hex(),
            "#00ff00",
          )
          hex().dispatchEvent(new Event("input", { bubbles: true }))
        })
        key(hex(), "Enter")
        expect(text().color).toBe("#00ff00")
        expect(styled(box, "color")).toEqual([])
        typed(box)
        expect(runs()).toEqual([
          [
            { text: "Grace " },
            { text: "to", fontSize: 56, fontFamily: "Georgia" },
            { text: " you" },
          ],
        ])
      })
    })

    it("opens the colour panel on a typed selection's colour", () => {
      const box = openBox([{ runs: [{ text: "red", color: "#ff0000" }, { text: " word" }] }])
      const r = document.createRange()
      r.selectNodeContents(box.querySelector("span")!)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
      click(get("button", "Text colour"))
      const hex = document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!
      expect(hex.value).toBe("#FF0000")
    })

    it("opens the colour panel on the box's colour once a template trial ended the typing", () => {
      const box = openBox([{ runs: [{ text: "red", color: "#ff0000" }, { text: " word" }] }])
      const r = document.createRange()
      r.selectNodeContents(box.querySelector("span")!)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
      click(get("button", "Try Title on this slide"))
      expect(studioUi.get().editingTextId).toBeNull()
      click(get("button", "Go back"))
      act(() => ps().setSelection([text().id]))
      click(get("button", "Text colour"))
      const hex = document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!
      expect(hex.value).toBe("#FFFFFF")
    })

    it("drops a typed hex on Esc, and closing the field sends nothing", () => {
      act(() => ps().updateElement(text().id, { color: "#ffffff" }, false))
      act(() => ps().setSelection([text().id]))
      click(get("button", "Text colour"))
      const hex = () => document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!
      act(() => {
        hex().focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          hex(),
          "#00ff00",
        )
        hex().dispatchEvent(new Event("input", { bubbles: true }))
      })
      const field = hex()
      act(() => {
        field.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        )
        // The blur can come before the field has drawn itself again.
        field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
      })
      expect(text().color).toBe("#ffffff")
      if (field.isConnected) expect(field.value).toBe("#FFFFFF")
    })

    it("moves through the fonts with the arrows from one Tab stop, and Enter picks", () => {
      act(() => ps().updateElement(text().id, { fontFamily: "Inter" }, false))
      act(() => ps().setSelection([text().id]))
      click(get("button", /^Font: /))
      const options = () => all("option", /./)
      const stops = () => options().filter((o) => o.tabIndex === 0)
      expect(stops()).toHaveLength(1)
      expect(stops()[0].getAttribute("aria-selected")).toBe("true")
      const [first, second] = options()
      act(() => first.focus())
      key(first, "ArrowDown")
      expect(document.activeElement).toBe(second)
      expect(stops()).toEqual([second])
      key(second, "End")
      expect(document.activeElement).toBe(options().at(-1))
      expect(text().fontFamily).toBe("Inter")
    })

    it("goes from the font search to the list with Down, where Tab would land", () => {
      act(() => ps().updateElement(text().id, { fontFamily: "Inter" }, false))
      act(() => ps().setSelection([text().id]))
      click(get("button", /^Font: /))
      const search = document.querySelector<HTMLElement>('input[aria-label="Search fonts"]')!
      act(() => search.focus())
      key(search, "ArrowDown")
      expect(document.activeElement?.getAttribute("role")).toBe("option")
      expect(document.activeElement?.getAttribute("aria-selected")).toBe("true")
      expect(text().fontFamily).toBe("Inter")
    })

    it("sends a hex typed again after a swatch changed the colour Enter sent", () => {
      act(() => ps().updateElement(text().id, { color: "#ffffff" }, false))
      act(() => ps().setSelection([text().id]))
      click(get("button", "Text colour"))
      const hex = () => document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!
      const type = (v: string) =>
        act(() => {
          hex().focus()
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hex(), v)
          hex().dispatchEvent(new Event("input", { bubbles: true }))
        })
      type("#00ff00")
      key(hex(), "Enter")
      expect(text().color).toBe("#00ff00")
      click(all("button", "#000000")[0])
      expect(text().color).toBe("#000000")
      type("#00ff00")
      act(() => hex().blur())
      expect(text().color).toBe("#00ff00")
    })

    it("reads a selection that starts at the end of the run before it from the run it holds", () => {
      const box = openBox([{ runs: [{ text: "Grace " }, { text: "to", color: "#ff0000" }] }])
      const r = document.createRange()
      r.setStart(box.querySelector("div")!.firstChild!, 6)
      r.setEnd(box.querySelector("span")!.firstChild!, 2)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
      click(get("button", "Text colour"))
      const hex = document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!
      expect(hex.value).toBe("#FF0000")
    })

    it("colours a typed selection on Enter in the hex field and keeps focus there", () => {
      const box = openBox([{ runs: [{ text: "Grace to you" }] }])
      const r = document.createRange()
      r.setStart(box.querySelector("div")!.firstChild!, 6)
      r.setEnd(box.querySelector("div")!.firstChild!, 8)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
      click(get("button", "Text colour"))
      const hex = document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!
      act(() => {
        hex.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          hex,
          "#0000ff",
        )
        hex.dispatchEvent(new Event("input", { bubbles: true }))
      })
      key(hex, "Enter")
      expect(document.activeElement).toBe(hex)
      expect(box.querySelectorAll('span[style*="color"]')).toHaveLength(1)
      expect(runs()).toEqual([
        [{ text: "Grace " }, { text: "to", color: "#0000ff" }, { text: " you" }],
      ])
    })

    it("lets typing in the box through once the key that brought focus back is done", async () => {
      const box = openBox([{ runs: [{ text: "Grace to you" }] }])
      const r = document.createRange()
      r.setStart(box.querySelector("div")!.firstChild!, 6)
      r.setEnd(box.querySelector("div")!.firstChild!, 8)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
      act(() => get("button", "Bold").focus())
      click(get("button", "Bold"))
      expect(document.activeElement).toBe(box)
      // The Enter that pressed the button lands in the box, now focused.
      const enter = new InputEvent("beforeinput", {
        inputType: "insertParagraph",
        bubbles: true,
        cancelable: true,
      })
      box.dispatchEvent(enter)
      expect(enter.defaultPrevented).toBe(true)
      await act(() => new Promise((done) => setTimeout(done, 0)))
      const typing = new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "a",
        bubbles: true,
        cancelable: true,
      })
      box.dispatchEvent(typing)
      expect(typing.defaultPrevented).toBe(false)
    })

    /** Select from `a` to `b`, each a text node and offset. */
    function selectFrom(a: [Node, number], b: [Node, number] = a) {
      const r = document.createRange()
      r.setStart(...a)
      r.setEnd(...b)
      act(() => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(r)
        document.dispatchEvent(new Event("selectionchange"))
      })
    }
    /** Put `html` in the box as Chrome leaves it after a key, and let the box save it. */
    function chromeLeaves(box: HTMLElement, html: string) {
      act(() => {
        box.innerHTML = html
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
    }
    const textNodes = (n: Node) => {
      const out: Text[] = []
      const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT)
      for (let t = w.nextNode(); t; t = w.nextNode()) out.push(t as Text)
      return out
    }
    /** Find `word` in the box's text and select it. */
    function selectWord(box: HTMLElement, word: string) {
      const t = textNodes(box).find((n) => n.data.includes(word))!
      const at = t.data.indexOf(word)
      selectFrom([t, at], [t, at + word.length])
    }

    /** Type `text` at the caret a key at a time, as the browser does. */
    function typeIn(box: HTMLElement, text: string) {
      for (const ch of text) {
        act(() => {
          const e = new InputEvent("beforeinput", {
            inputType: "insertText",
            data: ch,
            bubbles: true,
            cancelable: true,
          })
          box.dispatchEvent(e)
          if (e.defaultPrevented) return
          const s = window.getSelection()!
          const r = s.getRangeAt(0)
          r.deleteContents()
          const c = r.startContainer
          if (c instanceof Text) {
            const at = r.startOffset
            c.insertData(at, ch)
            s.collapse(c, at + 1)
          } else {
            const t = document.createTextNode(ch)
            r.insertNode(t)
            s.collapse(t, 1)
          }
          box.dispatchEvent(new Event("input", { bubbles: true }))
          document.dispatchEvent(new Event("selectionchange"))
        })
      }
    }

    describe("underline set around the text", () => {
      it("keeps the box's underline on text typed in it", () => {
        act(() => ps().updateElement(text().id, { underline: true }, false))
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        const t = box.querySelector("div")!.firstChild as Text
        act(() => {
          t.appendData("!")
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        expect(runs()).toEqual([[{ text: "Grace!" }]])
      })

      it("keeps a sentence's underline on a word made bigger inside it", () => {
        const box = openBox([{ runs: [{ text: "Grace to you", underline: true }] }])
        const t = box.querySelector("span")!.firstChild!
        selectFrom([t, 6], [t, 8])
        click(get("button", "Bigger font size"))
        expect(box.querySelector("span span")).not.toBeNull()
        expect(runs()).toEqual([
          [
            { text: "Grace ", underline: true },
            { text: "to", underline: true, fontSize: 52 },
            { text: " you", underline: true },
          ],
        ])
      })
    })

    describe("a restyle then a delete", () => {
      it("keeps the alignment of a box emptied down to one bare paragraph", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        chromeLeaves(box, '<div style="text-align: right"></div>')
        expect(text().paragraphs).toEqual([{ runs: [{ text: "" }], align: "right" }])
      })

      it("leaves no empty text beside the restyled part", () => {
        const box = openBox([{ runs: [{ text: "Grace to" }] }, { runs: [{ text: "you all" }] }])
        const [a, b] = [...box.children].map((d) => d.firstChild!)
        selectFrom([a, 3], [b, 7])
        click(get("button", "Bigger font size"))
        expect(textNodes(box).map((t) => t.data)).toEqual(["Gra", "ce to", "you all"])
      })

      it("saves no line for an empty paragraph the open box shows at no height", () => {
        const box = openBox([{ runs: [{ text: "Grace to" }] }, { runs: [{ text: "you all" }] }])
        // What Chrome left after Bigger over "ce to / you all", then Backspace.
        chromeLeaves(box, '<div style="">Gra</div><div style=""></div>')
        expect(runs()).toEqual([[{ text: "Gra" }]])
        // An empty paragraph with a line break shows a line, so it stays.
        chromeLeaves(box, '<div style="">Gra</div><div style=""><br></div>')
        expect(runs()).toEqual([[{ text: "Gra" }], [{ text: "" }]])
      })
    })

    const hex = () => document.querySelector<HTMLInputElement>('input[aria-label="Hex colour"]')!

    describe("leaving the hex field", () => {
      const tabThrough = () =>
        act(() => {
          hex().focus()
          hex().blur()
        })

      it("keeps a closed box's red word and takes no undo step", () => {
        act(() =>
          ps().updateElement(
            text().id,
            {
              color: "#ffffff",
              paragraphs: [{ runs: [{ text: "Grace " }, { text: "to", color: "#ff0000" }] }],
            },
            false,
          ),
        )
        act(() => ps().setSelection([text().id]))
        click(get("button", "Text colour"))
        const steps = ps().past.length
        tabThrough()
        expect(runs()).toEqual([[{ text: "Grace " }, { text: "to", color: "#ff0000" }]])
        expect(ps().past).toHaveLength(steps)
      })

      it("leaves a typed selection that starts red and goes on white as it was", () => {
        const box = openBox([{ runs: [{ text: "Grace ", color: "#ff0000" }, { text: "to you" }] }])
        selectFrom([box.querySelector("span")!.firstChild!, 0], [box.firstChild!.lastChild!, 6])
        click(get("button", "Text colour"))
        expect(hex().value).toBe("#FF0000")
        tabThrough()
        expect(runs()).toEqual([[{ text: "Grace ", color: "#ff0000" }, { text: "to you" }]])
        expect(box.querySelectorAll('span[style*="color"]')).toHaveLength(1)
      })

      it("takes no undo step for a shape's fill", () => {
        act(() => ps().setSelection([shape().id]))
        click(get("button", "Fill colour"))
        const steps = ps().past.length
        tabThrough()
        expect(ps().past).toHaveLength(steps)
      })
    })

    describe("Chrome's font tags", () => {
      it("are cleared by a box-wide colour set with the caret", () => {
        const box = openBox([
          { runs: [{ text: "Grace", color: "#ff0000" }] },
          { runs: [{ text: "to you", color: "#ff0000" }] },
        ])
        // Typing over both red paragraphs, as Chrome writes it.
        chromeLeaves(box, '<div style=""><font color="#ff0000">x</font></div>')
        const x = textNodes(box)[0]
        selectFrom([x, 1])
        click(get("button", "Text colour"))
        act(() => {
          hex().focus()
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            hex(),
            "#00ff00",
          )
          hex().dispatchEvent(new Event("input", { bubbles: true }))
        })
        key(hex(), "Enter")
        expect(text().color).toBe("#00ff00")
        expect(box.querySelectorAll('font, [style*="color"]')).toHaveLength(0)
        expect(runs()).toEqual([[{ text: "x" }]])
      })

      it("show their font, and the box's font set with the caret clears it", () => {
        const box = openBox([
          { runs: [{ text: "Grace", fontFamily: "Georgia" }] },
          { runs: [{ text: "to you", fontFamily: "Georgia" }] },
        ])
        chromeLeaves(box, '<div style=""><font face="Georgia">xy</font></div>')
        const x = textNodes(box)[0]
        selectFrom([x, 0], [x, 2])
        expect(get("button", /^Font: /).getAttribute("aria-label")).toBe("Font: Georgia")
        selectFrom([x, 1])
        click(get("button", /^Font: /))
        click(get("option", "Arial"))
        expect(text().fontFamily).toBe("Arial, sans-serif")
        expect(box.querySelectorAll('font, [style*="font-family"]')).toHaveLength(0)
      })

      it("keep the caret where it was once they are spans", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        act(() => {
          box.innerHTML = '<div><font color="#ff0000" size="7">xy</font></div>'
        })
        const x = textNodes(box)[0]
        selectFrom([x, 1])
        act(() => void box.dispatchEvent(new Event("input", { bubbles: true })))
        const span = box.querySelector("span")!
        expect(span.style.color).toBe("rgb(255, 0, 0)")
        expect(span.style.fontSize).toBe("xxx-large")
        const s = window.getSelection()!
        expect([s.anchorNode, s.anchorOffset]).toEqual([x, 1])
      })

      it("give a tag's own style colour over its colour attribute", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        chromeLeaves(box, '<div><font color="#ff0000" style="color: rgb(0, 0, 255)">x</font></div>')
        expect(box.querySelector("span")!.style.color).toBe("rgb(0, 0, 255)")
        expect(runs()).toEqual([[{ text: "x", color: "#0000ff" }]])
      })
    })

    it("leaves one size run on a word stepped up three times and down three", () => {
      const box = openBox([{ runs: [{ text: "Grace to you" }] }])
      const t = box.querySelector("div")!.firstChild!
      selectFrom([t, 6], [t, 8])
      for (let i = 0; i < 3; i++) click(get("button", "Bigger font size"))
      expect(box.querySelectorAll("span")).toHaveLength(1)
      for (let i = 0; i < 3; i++) click(get("button", "Smaller font size"))
      expect(runs()).toEqual([[{ text: "Grace to you" }]])
      const sized = [...box.querySelectorAll<HTMLElement>("span")].filter((n) => n.style.fontSize)
      expect(sized.map((n) => [n.textContent, n.style.fontSize])).toEqual([["to", "48px"]])
    })

    it("keeps the size of the rest of a sized run when one word in it is made bigger", () => {
      const box = openBox([{ runs: [{ text: "Grace " }, { text: "to you", fontSize: 56 }] }])
      const t = box.querySelector("span")!.firstChild!
      selectFrom([t, 0], [t, 2])
      click(get("button", "Bigger font size"))
      const r = runs()[0]
      expect(r.map((x) => x.text)).toEqual(["Grace ", "to", " you"])
      expect(r[2]).toEqual({ text: " you", fontSize: 56 })
      expect(r[1].fontSize).toBeGreaterThan(56)
    })

    it("gives the open box's joined text the letter spacing the slider sets", () => {
      const box = openBox([{ runs: [{ text: "Grace" }] }, { runs: [{ text: "to you" }] }])
      // Backspace at the start of the second line, as Chrome joins them.
      chromeLeaves(box, '<div style="">Grace<span style="letter-spacing: 0px;">to you</span></div>')
      const t = textNodes(box)[1]
      selectFrom([t, 2])
      click(get("button", "Paragraph"))
      key(get("slider", "Letter spacing"), "ArrowRight")
      expect(text().letterSpacing).toBe(1)
      expect(box.querySelectorAll('[style*="letter-spacing"]')).toHaveLength(0)
      // Back in the box, the caret is in the text it was in.
      act(() => liveText.current!.focus())
      const s = window.getSelection()!
      expect([s.anchorNode, s.anchorOffset]).toEqual([t, 2])
      act(() => void box.dispatchEvent(new Event("input", { bubbles: true })))
      expect(runs()).toEqual([[{ text: "Graceto you" }]])
    })

    describe("a paste or a drop", () => {
      it("is one undo step of its own, so Ctrl+Z takes back only the paste", () => {
        const box = openBox([{ runs: [{ text: "" }] }])
        selectFrom([box.firstChild!, 0])
        typeIn(box, "Grace")
        paste(box, " Hope\r\nand peace")
        expect(box.textContent).toBe("Grace Hopeand peace")
        expect(runs()).toEqual([[{ text: "Grace Hope" }], [{ text: "and peace" }]])
        key(box, "z", { ctrlKey: true })
        expect(box.textContent).toBe("Grace")
        expect(runs()).toEqual([[{ text: "Grace" }]])
        key(box, "z", { ctrlKey: true, shiftKey: true })
        expect(runs()).toEqual([[{ text: "Grace Hope" }], [{ text: "and peace" }]])
      })

      it("puts a drop in where it lands, as one undo step", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        const t = box.querySelector("div")!.firstChild!
        const event = new Event("drop", { bubbles: true, cancelable: true })
        Object.defineProperty(event, "dataTransfer", {
          value: { getData: (type: string) => (type === "text/plain" ? " Amen" : "") },
        })
        Object.defineProperty(document, "caretPositionFromPoint", {
          configurable: true,
          value: () => ({ offsetNode: t, offset: 5 }),
        })
        try {
          act(() => void box.dispatchEvent(event))
        } finally {
          delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint
        }
        expect(runs()).toEqual([[{ text: "Grace Amen" }]])
        key(box, "z", { ctrlKey: true })
        expect(runs()).toEqual([[{ text: "Grace" }]])
      })

      it("puts the text in a paragraph after Delete left the box holding a line break", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }, { runs: [{ text: "to you" }] }])
        chromeLeaves(box, "<br>")
        selectFrom([box, 0])
        paste(box, "Hope")
        expect(box.firstElementChild?.nodeName).toBe("DIV")
        expect(runs()).toEqual([[{ text: "Hope" }]])
      })
    })

    describe("the open box's own undo", () => {
      it("takes back a restyle on typed text without garbling it", () => {
        const box = openBox([{ runs: [{ text: "x" }] }])
        selectFrom([textNodes(box)[0], 0])
        typeIn(box, "The Lord is my shepherd")
        selectWord(box, "is")
        click(get("button", "Bigger font size"))
        expect(runs()).toEqual([
          [{ text: "The Lord " }, { text: "is", fontSize: 52 }, { text: " my shepherdx" }],
        ])
        key(box, "z", { ctrlKey: true })
        expect(box.textContent).toBe("The Lord is my shepherdx")
        expect(box.querySelector("span")).toBeNull()
        expect(runs()).toEqual([[{ text: "The Lord is my shepherdx" }]])
        expect(window.getSelection()!.toString()).toBe("is")
        // Typing goes back a word at a time.
        key(box, "z", { ctrlKey: true })
        expect(runs()).toEqual([[{ text: "The Lord is myx" }]])
        // Redo brings both back, by either key.
        key(box, "z", { ctrlKey: true, shiftKey: true })
        expect(runs()).toEqual([[{ text: "The Lord is my shepherdx" }]])
        key(box, "y", { ctrlKey: true })
        expect(runs()).toEqual([
          [{ text: "The Lord " }, { text: "is", fontSize: 52 }, { text: " my shepherdx" }],
        ])
        expect(box.textContent).toBe("The Lord is my shepherdx")
      })

      it("takes back typing after a pause apart from the typing before it", () => {
        const box = openBox([{ runs: [{ text: "x" }] }])
        selectFrom([textNodes(box)[0], 0])
        typeIn(box, "Gra")
        clock = 2500
        typeIn(box, "ce")
        expect(runs()).toEqual([[{ text: "Gracex" }]])
        key(box, "z", { ctrlKey: true })
        expect(runs()).toEqual([[{ text: "Grax" }]])
        key(box, "z", { ctrlKey: true })
        expect(runs()).toEqual([[{ text: "x" }]])
      })

      it("drops the typing it took back once something else is typed", () => {
        const box = openBox([{ runs: [{ text: "x" }] }])
        selectFrom([textNodes(box)[0], 0])
        typeIn(box, "Gra")
        key(box, "z", { ctrlKey: true })
        expect(runs()).toEqual([[{ text: "x" }]])
        typeIn(box, "Ho")
        key(box, "z", { ctrlKey: true, shiftKey: true })
        expect(runs()).toEqual([[{ text: "Hox" }]])
      })

      it("puts a word moved inside the box back in one step", () => {
        const box = openBox([
          { runs: [{ text: "Grace to you" }] },
          { runs: [{ text: "and peace" }] },
        ])
        const was = runs()
        const browser = (inputType: string, edit: () => void) =>
          act(() => {
            box.dispatchEvent(new InputEvent("beforeinput", { inputType, bubbles: true }))
            edit()
            box.dispatchEvent(new InputEvent("input", { inputType, bubbles: true }))
          })
        // The browser takes the word out, moves the caret to the drop, then puts it in.
        selectWord(box, "to ")
        browser("deleteByDrag", () => window.getSelection()!.getRangeAt(0).deleteContents())
        const second = textNodes(box).at(-1)!
        selectFrom([second, 4])
        browser("insertFromDrop", () => second.insertData(4, "to "))
        expect(runs()).toEqual([[{ text: "Grace you" }], [{ text: "and to peace" }]])
        key(box, "z", { ctrlKey: true })
        expect(runs()).toEqual(was)
      })

      it("answers the browser's own undo and redo, as from the Edit menu", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectWord(box, "Grace")
        click(get("button", "Bigger font size"))
        const history = (inputType: string) => {
          const e = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true })
          act(() => void box.dispatchEvent(e))
          return e.defaultPrevented
        }
        expect(history("historyUndo")).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace" }]])
        expect(history("historyRedo")).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace", fontSize: 52 }]])
      })

      it("hands an undo past the box's first state on to the studio's undo", () => {
        act(() => ps().updateElement(shape().id, { x: shape().x + 40 }))
        const x = shape().x
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectFrom([textNodes(box)[0], 5])
        typeIn(box, "!")
        key(box, "z", { ctrlKey: true })
        // The typing goes first, with the box still open.
        expect(studioUi.get().editingTextId).toBe(text().id)
        expect(runs()).toEqual([[{ text: "Grace" }]])
        // The next one saves the newest state and hands on, so the studio's
        // undo takes the whole typing and its redo can bring it back.
        key(box, "z", { ctrlKey: true })
        expect(studioUi.get().editingTextId).toBeNull()
        expect(shape().x).toBe(x)
        key(canvas(), "z", { ctrlKey: true })
        expect(shape().x).toBe(x - 40)
      })
    })

    describe("undo and redo that run past the box's first state", () => {
      /** Press Ctrl+Z or Ctrl+Shift+Z where focus is: in the box, else the studio. */
      const press = (shift = false) => {
        const open = document.querySelector<HTMLElement>("[data-studio-text-editor]")
        key(open ?? canvas(), "z", { ctrlKey: true, shiftKey: shift })
      }
      const saved = () =>
        effectiveParagraphs(text() as TextElement)
          .map((p) => p.runs.map((r) => r.text).join(""))
          .join("|")

      it("keeps the typing when undo walks back to the first state and redo follows", () => {
        act(() => ps().updateElement(shape().id, { x: shape().x + 40 }))
        const moved = shape().x
        const box = openBox([{ runs: [{ text: "x" }] }])
        selectFrom([textNodes(box)[0], 0])
        typeIn(box, " one two three")
        const typed = saved()
        expect(typed).toBe(" one two threex")
        for (let i = 0; i < 4; i++) press()
        // The deck now holds the typing, so the studio's undo took it as one step.
        expect(studioUi.get().editingTextId).toBeNull()
        expect(saved()).toBe("x")
        expect(shape().x).toBe(moved)
        for (let i = 0; i < 4; i++) press(true)
        expect(saved()).toBe(typed)
        expect(shape().x).toBe(moved)
      })

      it("brings back typing made after a restyle, once undone and redone", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectFrom([textNodes(box)[0], 5])
        typeIn(box, " abc")
        click(get("button", "Bigger font size"))
        selectFrom([textNodes(box).at(-1)!, textNodes(box).at(-1)!.length])
        typeIn(box, " def")
        const typed = saved()
        expect(typed).toBe("Grace abc def")
        for (let i = 0; i < 6; i++) press()
        expect(saved()).toBe("Grace")
        const after = () => document.querySelector("[data-studio-text-editor]")
        for (let i = 0; i < 6; i++) press(true)
        expect(after() ? box.textContent : saved()).toBe(typed)
        expect(saved()).toBe(typed)
      })

      it("keeps the box open when there is nothing to undo or redo", () => {
        openBox([{ runs: [{ text: "Grace" }] }])
        press()
        expect(studioUi.get().editingTextId).toBe(text().id)
        press(true)
        expect(studioUi.get().editingTextId).toBe(text().id)
      })

      it("restores the typing in the open box, the deck and the closed slide", () => {
        act(() => ps().updateElement(shape().id, { x: shape().x + 40 }))
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectFrom([textNodes(box)[0], 5])
        typeIn(box, "!")
        press()
        expect(box.textContent).toBe("Grace")
        press(true)
        expect(box.textContent).toBe("Grace!")
        expect(saved()).toBe("Grace!")
        press()
        press()
        expect(saved()).toBe("Grace")
        press(true)
        expect(saved()).toBe("Grace!")
        const shown = document.querySelector(`[data-eid="${text().id}"]`)!
        expect(shown.textContent).toBe("Grace!")
      })
    })

    describe("the keys for bold, italic and underline", () => {
      const pressed = (name: string) => get("button", name).getAttribute("aria-pressed")

      it.each([
        ["Bold", "b"],
        ["Italic", "i"],
        ["Underline", "u"],
      ])("%s follows its key while typing", (name, letter) => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        // As WebKit has it: Ctrl+B and Ctrl+I restyle the words and Ctrl+U does nothing.
        const on = new Set<string>()
        const toggle = (cmd: string) => on.delete(cmd) || !!on.add(cmd)
        const exec = vi.spyOn(document, "execCommand").mockImplementation(toggle)
        const state = vi
          .spyOn(document, "queryCommandState")
          .mockImplementation((cmd) => on.has(cmd) || !!box.querySelector(`[style*=${cmd}]`))
        const press = () => {
          const ev = new KeyboardEvent("keydown", {
            key: letter,
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          })
          act(() => void box.dispatchEvent(ev))
          if (ev.defaultPrevented || letter === "u") return
          toggle(name.toLowerCase())
          act(() => void box.dispatchEvent(new Event("input", { bubbles: true })))
        }
        try {
          selectFrom([textNodes(box)[0], 0], [textNodes(box)[0], 5])
          expect(pressed(name)).toBe("false")
          press()
          expect(pressed(name)).toBe("true")
          press()
          expect(pressed(name)).toBe("false")
        } finally {
          exec.mockRestore()
          state.mockRestore()
        }
      })

      it("Bold follows the caret between plain and bold words", () => {
        const box = openBox([
          { runs: [{ text: "Grace " }, { text: "to", fontWeight: 700 }, { text: " you" }] },
        ])
        // jsdom answers no queryCommandState, so this reads the word at the caret.
        const state = vi.spyOn(document, "queryCommandState").mockImplementation((cmd) => {
          const at = window.getSelection()!.anchorNode?.parentElement?.closest("span")
          return cmd === "bold" && at?.style.fontWeight === "700"
        })
        try {
          for (const [word, on] of [
            ["Grace ", "false"],
            ["to", "true"],
            [" you", "false"],
          ]) {
            selectFrom([textNodes(box).find((n) => n.data === word)!, 1])
            expect(pressed("Bold")).toBe(on)
          }
        } finally {
          state.mockRestore()
        }
      })

      it("do for a picked box what the buttons say they do", () => {
        const c = focusCanvas()
        act(() => ps().updateElement(text().id, { fontWeight: 400 }, false))
        act(() => ps().setSelection([text().id]))
        const keys = { Bold: "b", Italic: "i", Underline: "u" }
        for (const [name, letter] of Object.entries(keys)) {
          key(c, letter, { ctrlKey: true })
          expect(pressed(name)).toBe("true")
        }
        expect(text()).toMatchObject({ fontWeight: 700, italic: true, underline: true })
        expect(ps().past).toHaveLength(3)
        for (const [name, letter] of Object.entries(keys)) {
          key(c, letter, { ctrlKey: true })
          expect(pressed(name)).toBe("false")
        }
        expect(text()).toMatchObject({ fontWeight: 400, italic: false, underline: false })
        act(() => ps().commitElements((list) => toggleLockEls(list, [text().id])))
        key(c, "b", { ctrlKey: true })
        expect(text().fontWeight).toBe(400)
      })
    })

    describe("underline in a box that draws it", () => {
      it("undoes a selection's underline change apart from the typing before it", () => {
        act(() => ps().updateElement(text().id, { underline: true }, false))
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectFrom([textNodes(box)[0], 5])
        typeIn(box, " abc")
        act(() => void window.getSelection()!.selectAllChildren(box))
        act(() => void document.dispatchEvent(new Event("selectionchange")))
        click(get("button", "Underline"))
        expect(text().underline).toBe(false)
        key(box, "z", { ctrlKey: true })
        expect(text().underline).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace abc" }]])
      })

      it("undoes an underline change with nothing typed first, and keeps the box open", () => {
        act(() => ps().updateElement(text().id, { underline: true }, false))
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        click(get("button", "Underline"))
        expect(text().underline).toBe(false)
        key(box, "z", { ctrlKey: true })
        expect(studioUi.get().editingTextId).toBe(text().id)
        expect(text().underline).toBe(true)
      })

      it("turns the whole box's underline off for a caret", () => {
        act(() => ps().updateElement(text().id, { underline: true }, false))
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        // A browser reads underline at the caret while the box draws it.
        const state = vi
          .spyOn(document, "queryCommandState")
          .mockImplementation((cmd) => cmd === "underline")
        try {
          selectFrom([textNodes(box)[0], 2])
          expect(get("button", "Underline").getAttribute("aria-pressed")).toBe("true")
          click(get("button", "Underline"))
        } finally {
          state.mockRestore()
        }
        expect(text().underline).toBe(false)
        expect(box.style.textDecoration).toBe("none")
        expect(get("button", "Underline").getAttribute("aria-pressed")).toBe("false")
        typeIn(box, "z")
        expect(runs()).toEqual([[{ text: "Grzace" }]])
        expect(text().underline).toBe(false)
      })

      it("leaves the words plain after an undo in a box that never set an underline", () => {
        act(() => ps().updateElement(text().id, { underline: undefined }, false))
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectFrom([textNodes(box)[0], 5])
        typeIn(box, " abc")
        key(box, "z", { ctrlKey: true })
        expect(runs()).toEqual([[{ text: "Grace" }]])
        expect(text().underline).toBeFalsy()
      })

      it("undoes a caret's underline change as its own step and keeps the typing", () => {
        act(() => ps().updateElement(text().id, { underline: true }, false))
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectFrom([textNodes(box)[0], 5])
        typeIn(box, " abc")
        click(get("button", "Underline"))
        expect(text().underline).toBe(false)
        key(box, "z", { ctrlKey: true })
        expect(text().underline).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace abc" }]])
      })
    })

    describe("focus after an undo that clears the selection", () => {
      it("returns to the canvas after Ctrl+Z, the top bar Undo and Ctrl+Shift+Z", async () => {
        // A frame an earlier test left could put focus on the canvas itself.
        await frames()
        const id = text().id
        const c = focusCanvas()
        act(() => ps().setSelection([id]))
        const italic = get("button", "Italic")
        act(() => italic.focus())
        click(italic)
        // The selection clears, the toolbar goes, and focus has nowhere to stay.
        key(italic, "z", { ctrlKey: true })
        await frames()
        expect(document.activeElement).toBe(c)
        click(get("button", "Redo"))
        act(() => ps().setSelection([id]))
        click(get("button", "Italic"))
        const undo = get("button", "Undo")
        act(() => undo.focus())
        click(undo)
        // Undo has nothing left to take, so it goes disabled and drops focus.
        act(() => undo.blur())
        await frames()
        expect(document.activeElement).toBe(canvas())
        // Redo that takes the selected element away again does the same.
        act(() => ps().commitElements((els) => els.filter((e) => e.id !== id)))
        act(() => ps().undo())
        act(() => ps().setSelection([id]))
        const bold = get("button", "Bold")
        act(() => bold.focus())
        key(bold, "z", { ctrlKey: true, shiftKey: true })
        expect(bold.isConnected).toBe(false)
        await frames()
        expect(document.activeElement).toBe(canvas())
      })
    })

    describe("focus outside the open box", () => {
      // Chrome moves focus into an editable box a range is added in.
      let addRange: typeof Selection.prototype.addRange
      beforeEach(() => {
        addRange = Selection.prototype.addRange
        Selection.prototype.addRange = function (r: Range) {
          addRange.call(this, r)
          const host = r.startContainer.parentElement?.closest<HTMLElement>("[contenteditable]")
          if (host && document.activeElement !== host) host.focus()
        }
      })
      afterEach(() => {
        Selection.prototype.addRange = addRange
      })

      it("stays on the Letter spacing slider while it steps the open box", () => {
        const box = openBox([{ runs: [{ text: "Grace" }] }])
        selectFrom([textNodes(box)[0], 2])
        click(get("button", "Paragraph"))
        const slider = get("slider", "Letter spacing")
        act(() => slider.focus())
        // Chrome leaves the page selection in the box when a control takes
        // focus. jsdom moves it, so put it back.
        act(() => void window.getSelection()!.collapse(textNodes(box)[0], 2))
        for (let i = 0; i < 3; i++) key(document.activeElement!, "ArrowRight")
        expect(document.activeElement).toBe(get("slider", "Letter spacing"))
        expect(studioUi.get().editingTextId).toBe(text().id)
        expect(text().letterSpacing).toBe(3)
        expect(box.style.letterSpacing).toBe("3px")
      })

      it("stays on Hue and the saturation square while they colour a typed word", () => {
        const box = openBox([
          { runs: [{ text: "Grace " }, { text: "to", color: "#cc0000" }, { text: " you" }] },
        ])
        selectWord(box, "to")
        click(get("button", "Text colour"))
        const seen = new Set<string>()
        const word = () => runs()[0].find((r) => r.text === "to")?.color
        for (const [name, k] of [
          ["Hue", "ArrowRight"],
          ["Saturation and brightness", "ArrowUp"],
        ]) {
          const control = get("slider", name)
          act(() => control.focus())
          for (let i = 0; i < 3; i++) {
            key(control, k)
            expect(document.activeElement).toBe(control)
            expect(runs()[0].map((r) => r.text)).toEqual(["Grace ", "to", " you"])
            seen.add(word()!)
          }
        }
        // Each step took the colour on from the last.
        expect(seen.size).toBe(6)
      })

      it("colours the kept word when the page selection has moved elsewhere in the box", () => {
        const box = openBox([
          { runs: [{ text: "Grace " }, { text: "to", color: "#cc0000" }, { text: " you" }] },
        ])
        selectWord(box, "to")
        click(get("button", "Text colour"))
        const hue = get("slider", "Hue")
        act(() => hue.focus())
        // A restyle made with focus outside the box leaves the page selection
        // where it was, so it can sit anywhere in the box. Only the kept one counts.
        act(() => void window.getSelection()!.collapse(textNodes(box)[0], 0))
        key(hue, "ArrowRight")
        const [grace, to, you] = runs()[0]
        expect([grace.text, to.text, you.text]).toEqual(["Grace ", "to", " you"])
        expect(grace.color).toBeUndefined()
        expect(to.color).not.toBe("#cc0000")
        expect(studioUi.get().panel).toBe("colour")
        expect(studioUi.get().editingTextId).toBe(text().id)
        expect(box.querySelectorAll('span[style*="color"]')).toHaveLength(1)
      })
    })

    describe("underline on part of an underlined box", () => {
      /** Whether the closed slide draws a line under the run that reads `t`. */
      function drawn(t: string) {
        const shown = document.querySelector(`[data-eid="${text().id}"]`)!
        const span = [...shown.querySelectorAll("span")].find((n) => n.textContent === t)!
        let on = false
        for (let e: HTMLElement | null = span; e && e !== shown; e = e.parentElement)
          on ||= e.style.textDecoration.includes("underline")
        return on
      }

      it("turns off for a selected word, and the closed slide shows the same", () => {
        act(() => ps().updateElement(text().id, { underline: true }, false))
        const box = openBox([{ runs: [{ text: "Grace to you" }] }])
        selectWord(box, "to")
        click(get("button", "Underline"))
        expect(text().underline).toBe(false)
        expect(runs()).toEqual([
          [{ text: "Grace ", underline: true }, { text: "to" }, { text: " you", underline: true }],
        ])
        expect(box.style.textDecoration).toBe("none")
        expect(window.getSelection()!.toString()).toBe("to")
        // Pressed again, the word takes it back.
        click(get("button", "Underline"))
        expect(runs()).toEqual([[{ text: "Grace to you", underline: true }]])
        key(box, "z", { ctrlKey: true })
        key(box, "z", { ctrlKey: true })
        expect(text().underline).toBe(true)
        expect(runs()).toEqual([[{ text: "Grace to you" }]])
        key(box, "z", { ctrlKey: true, shiftKey: true })
        key(box, "Escape")
        expect([drawn("Grace "), drawn("to"), drawn(" you")]).toEqual([true, false, true])
      })

      it("leaves a word its colour when its underline goes", () => {
        const box = openBox([
          { runs: [{ text: "Grace " }, { text: "to", underline: true, color: "#ff0000" }] },
        ])
        selectWord(box, "to")
        click(get("button", "Underline"))
        expect(runs()).toEqual([[{ text: "Grace " }, { text: "to", color: "#ff0000" }]])
      })

      it("opens a box with a run that has it off without drawing it there", () => {
        act(() => ps().updateElement(text().id, { underline: true }, false))
        const box = openBox([{ runs: [{ text: "Grace " }, { text: "to", underline: false }] }])
        expect(box.style.textDecoration).toBe("none")
        const t = textNodes(box)[0]
        act(() => {
          t.appendData("!")
          box.dispatchEvent(new Event("input", { bubbles: true }))
        })
        expect(runs()).toEqual([[{ text: "Grace !" }, { text: "to", underline: false }]])
        expect(text().underline).toBe(true)
        key(box, "Escape")
        expect([drawn("Grace !"), drawn("to")]).toEqual([true, false])
      })
    })
  })

  describe("undo steps", () => {
    /** Three nudges of the shape, all undone, so three redo steps wait. */
    function threeRedos() {
      const c = focusCanvas()
      act(() => ps().setSelection([shape().id]))
      for (let n = 0; n < 3; n++) key(c, "ArrowRight")
      for (let n = 0; n < 3; n++) key(c, "z", { ctrlKey: true })
      expect(ps().future).toHaveLength(3)
      expect(ps().past).toHaveLength(0)
      // Undo clears the selection.
      act(() => ps().setSelection([shape().id]))
      return c
    }

    it("a text box left without typing keeps redo and adds no step", () => {
      const c = threeRedos()
      const text = els().find((e) => e.type === "text")!
      act(() => ps().setSelection([text.id]))
      key(c, "Enter")
      expect(studioUi.get().editingTextId).toBe(text.id)
      key(get("textbox", "Text box. Esc to finish."), "Escape")
      expect(studioUi.get().editingTextId).toBeNull()
      expect(ps().future).toHaveLength(3)
      expect(ps().past).toHaveLength(0)
      key(c, "y", { ctrlKey: true })
      expect(ps().future).toHaveLength(2)
    })

    it("a text box opened, then deleted from More without typing, is one undo step", () => {
      const c = focusCanvas()
      const text = els().find((e) => e.type === "text")!
      act(() => ps().setSelection([text.id]))
      key(c, "Enter")
      expect(studioUi.get().editingTextId).toBe(text.id)
      const more = get("button", "More")
      act(() => more.focus())
      key(more, "Enter")
      click(get("menuitem", /^Delete/))
      expect(ps().past).toHaveLength(1)
      key(canvas(), "z", { ctrlKey: true })
      expect(els().find((e) => e.id === text.id)).toEqual(text)
      expect(ps().past).toHaveLength(0)
    })

    it("a text box with typing in it is one undo step", () => {
      const c = threeRedos()
      const text = els().find((e) => e.type === "text")!
      act(() => ps().setSelection([text.id]))
      key(c, "Enter")
      const box = get("textbox", "Text box. Esc to finish.")
      act(() => {
        box.textContent = "Typed"
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      key(box, "Escape")
      expect(ps().past).toHaveLength(1)
      expect(ps().future).toHaveLength(0)
      key(c, "z", { ctrlKey: true })
      expect(els().find((e) => e.id === text.id)).toEqual(text)
    })

    it("a text box typed in and typed back adds no step and keeps redo", () => {
      // jsdom does not inherit font-weight, so the box reads back 400. A box
      // at 400 reads back as it is, as a browser reads back any weight.
      const id = els().find((e) => e.type === "text")!.id
      act(() => ps().updateElement(id, { fontWeight: 400 }, false))
      const c = threeRedos()
      const text = els().find((e) => e.type === "text")!
      act(() => ps().setSelection([text.id]))
      key(c, "Enter")
      const box = get("textbox", "Text box. Esc to finish.")
      const was = box.innerHTML
      act(() => {
        box.textContent = "Typed"
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      expect(ps().past).toHaveLength(1)
      act(() => {
        box.innerHTML = was
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      key(box, "Escape")
      expect(els().find((e) => e.id === text.id)).toEqual(text)
      expect(ps().past).toHaveLength(0)
      expect(ps().future).toHaveLength(3)
      key(c, "y", { ctrlKey: true })
      expect(ps().future).toHaveLength(2)
    })

    it("a text box typed back with a full history keeps the oldest step", () => {
      const id = els().find((e) => e.type === "text")!.id
      act(() => ps().updateElement(id, { fontWeight: 400 }, false))
      // Fifty moves of the shape fill the history.
      const x = shape().x
      act(() => {
        for (let n = 1; n <= 50; n++) ps().updateElement(shape().id, { x: x + n })
      })
      expect(ps().past).toHaveLength(50)
      const oldest = ps().past[0]
      const c = focusCanvas()
      act(() => ps().setSelection([id]))
      key(c, "Enter")
      const box = get("textbox", "Text box. Esc to finish.")
      const was = box.innerHTML
      act(() => {
        box.textContent = "Typed"
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      act(() => {
        box.innerHTML = was
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      key(box, "Escape")
      expect(ps().past).toHaveLength(50)
      expect(ps().past[0]).toBe(oldest)
      // All fifty undo back to where the shape started.
      act(() => {
        for (let n = 0; n < 50; n++) ps().undo()
      })
      expect(shape().x).toBe(x)
    })

    it("a text box typed back after another step keeps that step", () => {
      const id = els().find((e) => e.type === "text")!.id
      act(() => ps().updateElement(id, { fontWeight: 400 }, false))
      const c = focusCanvas()
      const text = els().find((e) => e.type === "text")!
      act(() => ps().setSelection([text.id]))
      key(c, "Enter")
      const box = get("textbox", "Text box. Esc to finish.")
      const was = box.innerHTML
      act(() => {
        box.textContent = "Typed"
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      act(() => {
        box.innerHTML = was
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
      // A step that is not the typing's, taken while the box is still open.
      const x = shape().x
      act(() => ps().updateElement(shape().id, { x: x + 10 }))
      expect(ps().past).toHaveLength(2)
      key(box, "Escape")
      expect(shape().x).toBe(x + 10)
      expect(ps().past).toHaveLength(2)
      key(c, "z", { ctrlKey: true })
      expect(shape().x).toBe(x)
    })

    it("a held arrow is one undo step and keeps the steps before it", () => {
      const c = focusCanvas()
      act(() => ps().setSelection([shape().id]))
      // An earlier step: a turn of 15°.
      key(c, "ArrowRight", { altKey: true, shiftKey: true })
      const x = shape().x
      // Held for longer than the history holds: one press, then 60 repeats.
      key(c, "ArrowRight")
      for (let n = 0; n < 60; n++) key(c, "ArrowRight", { repeat: true })
      expect(shape().x).toBe(x + 61)
      expect(ps().past).toHaveLength(2)
      key(c, "z", { ctrlKey: true })
      expect(shape().x).toBe(x)
      expect(shape().rotation).toBe(15)
      key(c, "z", { ctrlKey: true })
      expect(shape().rotation).toBe(0)
    })

    it("a held arrow after an undo opens its own step", () => {
      const c = focusCanvas()
      act(() => ps().setSelection([shape().id]))
      const x = shape().x
      key(c, "ArrowRight")
      key(c, "z", { ctrlKey: true })
      act(() => ps().setSelection([shape().id]))
      // A repeat with no first press of its own after the undo still takes a step.
      key(c, "ArrowRight", { repeat: true })
      expect(shape().x).toBe(x + 1)
      key(c, "z", { ctrlKey: true })
      expect(shape().x).toBe(x)
    })

    it("a slider press that changes nothing keeps redo and adds no step", () => {
      threeRedos()
      click(get("button", "Position"))
      const thumb = get("slider", "Transparency")
      // Transparency is already 0, so Home changes nothing.
      key(thumb, "Home")
      expect(ps().future).toHaveLength(3)
      expect(ps().past).toHaveLength(0)
      key(thumb, "ArrowRight")
      expect(shape().opacity).toBe(0.99)
      expect(ps().past).toHaveLength(1)
      key(thumb, "z", { ctrlKey: true })
      expect(shape().opacity).toBe(1)
    })
  })

  describe("lock", () => {
    it("turns off the place, size, rotation and transparency fields", () => {
      act(() => ps().setSelection([shape().id]))
      click(get("button", "Position"))
      const fields = ["X", "Y", "W", "H", "Rotate"].map(
        (n) => document.querySelector<HTMLInputElement>(`input[aria-label="${n}"]`)!,
      )
      expect(fields.every((f) => !f.disabled)).toBe(true)

      const lock = document.getElementById(
        [...document.querySelectorAll("label")].find((l) => l.textContent === "Lock")!.htmlFor,
      )!
      click(lock)
      expect(shape().locked).toBe(true)
      for (const f of fields) {
        expect(f.disabled).toBe(true)
        act(() => f.focus())
        expect(document.activeElement).not.toBe(f)
      }
      const thumb = get("slider", "Transparency")
      expect(thumb.hasAttribute("data-disabled")).toBe(true)
      const before = shape()
      key(thumb, "ArrowRight")
      expect(shape()).toBe(before)
    })
  })

  it("saves the name on Enter and leaves the field closed", () => {
    click(get("button", /^Name: .*Rename$/))
    studio().querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value = "Harvest Sunday"
    enter(act)
    expect(studio().querySelector('input[aria-label="Name"]')).toBeNull()
    expect(document.activeElement).toBe(get("button", "Name: Harvest Sunday. Rename"))
    // The name has the keys again, so the next Enter does rename.
    enter(act)
    expect(document.activeElement).toBe(studio().querySelector('input[aria-label="Name"]'))
  })

  it("quitting while the name field has focus saves the name typed in it", async () => {
    const id = ps().draft!.id
    click(get("button", /^Name: .*Rename$/))
    const field = studio().querySelector<HTMLInputElement>('input[aria-label="Name"]')!
    expect(document.activeElement).toBe(field)
    field.value = "Harvest Sunday"

    let close!: (e: { preventDefault: () => void }) => Promise<void>
    await saveOnClose({
      onCloseRequested: async (h: typeof close) => {
        close = h
        return () => {}
      },
    } as never)
    const event = { preventDefault: vi.fn() }
    await act(() => close(event))

    expect(event.preventDefault).not.toHaveBeenCalled()
    const saved = (disk.items as Presentation[]).find((p) => p.id === id)
    expect(saved?.title).toBe("Harvest Sunday")
  })

  describe("closing", () => {
    /** Close the Studio, then open it again from `opener` as its own button would. */
    async function openFrom(opener: HTMLElement) {
      act(() => ps().closeEditor())
      opener.focus()
      act(() => openDeck())
      await vi.waitFor(() => expect(document.activeElement).toBe(pageOf()))
    }
    const pageOf = () => document.querySelector("[data-studio-canvas]")
    let opener: HTMLButtonElement
    beforeEach(() => {
      opener = document.body.appendChild(document.createElement("button"))
    })
    afterEach(() => opener.remove())

    it("gives the keys back to what opened it", async () => {
      await openFrom(opener)
      act(() => ps().closeEditor())
      await vi.waitFor(() => expect(document.activeElement).toBe(opener))
    })

    it("gives the keys to the dialog it was opened from when its button has gone", async () => {
      const library = document.body.appendChild(document.createElement("div"))
      library.dataset.slot = "dialog-content"
      library.dataset.state = "open"
      library.tabIndex = -1
      library.append(opener)
      await openFrom(opener)
      opener.remove()
      act(() => ps().closeEditor())
      await vi.waitFor(() => expect(document.activeElement).toBe(library))
      library.remove()
    })
  })

  describe("adding a photo from Uploads", () => {
    // Photos load their size before they are added. Each load waits here
    // until the test finishes it.
    const loads: (() => void)[] = []
    /** Photos in the library, named as given. */
    const photos = (...names: string[]) =>
      names.map(
        (name) =>
          ({
            id: name,
            kind: "image",
            src: `${name.toLowerCase()}.png`,
            path: `/media/${name.toLowerCase()}.png`,
            name,
            fit: "cover",
            loop: false,
            mute: false,
          }) as never,
      )
    /** The photo's file is damaged, so its loads fail. */
    let damaged = false
    const RealImage = globalThis.Image
    beforeEach(() => {
      loads.length = 0
      damaged = false
      globalThis.Image = class {
        naturalWidth = 1600
        naturalHeight = 900
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_: string) {
          loads.push(() => (damaged ? this.onerror : this.onload)?.())
        }
      } as unknown as typeof Image
      useMediaStore.setState({ items: photos("Photo", "Other") })
      act(() => studioUi.openTab("uploads"))
    })
    afterEach(() => {
      globalThis.Image = RealImage
      useMediaStore.setState({ items: [] })
    })
    const images = (slideId: string) =>
      ps()
        .draft!.slides.find((x) => x.id === slideId)!
        .elements.filter((e) => e.type === "image")

    it("lands on the slide it was picked on, though the operator moved on while it loaded", async () => {
      const [first, second] = order()
      click(get("button", "Add Photo to the slide"))
      act(() => ps().setActiveSlide(second))
      await act(async () => loads.forEach((done) => done()))

      expect(images(first)).toHaveLength(1)
      expect(images(second)).toHaveLength(0)
      expect(ps().selectedIds).toEqual([])
    })

    it("is dropped when another deck opened while it loaded", async () => {
      click(get("button", "Add Photo to the slide"))
      act(() => ps().openNew())
      const other = ps().draft!.id
      await act(async () => loads.forEach((done) => done()))

      expect(ps().draft!.id).toBe(other)
      expect(ps().draft!.slides.flatMap((x) => x.elements)).toEqual([])
    })

    it.each([
      ["on the slide", "uploads", "Add Photo to the slide"],
      ["behind the words", "background", "Use Photo as the background"],
    ] as const)("puts no damaged photo %s, and says so", async (_where, tab, tile) => {
      damaged = true
      const before = ps().draft
      act(() => studioUi.set({ tab, drawerOpen: true, panel: null }))
      click(get("button", tile))
      await act(async () => loads.forEach((done) => done()))

      expect(ps().draft).toBe(before)
      expect(island.get().errors.at(-1)).toMatchObject({
        title: "Couldn't use Photo",
        detail:
          "The file may be damaged or gone. Open it on this computer to check it, or add another copy.",
      })
    })

    it("takes the last photo's notice away once another goes in", async () => {
      damaged = true
      click(get("button", "Add Photo to the slide"))
      await act(async () => loads.splice(0).forEach((done) => done()))
      expect(island.get().errors).toHaveLength(1)
      damaged = false
      click(get("button", "Add Other to the slide"))
      await act(async () => loads.splice(0).forEach((done) => done()))
      expect(island.get().errors).toEqual([])
    })

    describe("as the background", () => {
      const background = (id: string) => ps().draft!.slides.find((x) => x.id === id)!.background
      beforeEach(() => act(() => studioUi.openTab("background")))

      it("lands on the slide it was picked for, though the operator moved on while it loaded", async () => {
        const [first, second] = order()
        const plain = background(second)
        click(get("button", "Use Photo as the background"))
        act(() => ps().setActiveSlide(second))
        await act(async () => loads.forEach((done) => done()))

        expect(background(first)).toMatchObject({ type: "image", image: { src: "photo.png" } })
        expect(background(second)).toBe(plain)
        expect(ps().past).toHaveLength(1)
      })

      it.each([
        ["in the order they were picked", [0, 1]],
        ["the other way round", [1, 0]],
      ])("keeps the last of two quick picks when they load %s", async (_how, turns) => {
        const [first] = order()
        click(get("button", "Use Photo as the background"))
        click(get("button", "Use Other as the background"))
        for (const at of turns) await act(async () => loads[at]!())
        expect(background(first)).toMatchObject({ type: "image", image: { src: "other.png" } })
      })

      it("keeps the first of two quick picks when the second can't be read", async () => {
        const [first] = order()
        click(get("button", "Use Photo as the background"))
        click(get("button", "Use Other as the background"))
        await act(async () => loads[0]!())
        damaged = true
        await act(async () => loads[1]!())
        expect(background(first)).toMatchObject({ type: "image", image: { src: "photo.png" } })
      })

      it("gives way to a colour picked after an older photo came up", async () => {
        const [first] = order()
        click(get("button", "Use Photo as the background"))
        click(get("button", "Use Other as the background"))
        await act(async () => loads[0]!())
        click(get("button", "Gradient 1"))
        await act(async () => loads[1]!())
        expect(background(first).type).toBe("gradient")
      })

      it("gives way to a colour picked while it loaded", async () => {
        const [first] = order()
        click(get("button", "Use Photo as the background"))
        click(get("button", "Gradient 1"))
        await act(async () => loads.forEach((done) => done()))
        expect(background(first).type).toBe("gradient")
      })
    })
  })

  describe("crop", () => {
    const photo = () => els().find((e) => e.type === "image")!

    it("Ctrl Z under an open crop ends it, so the next crop starts where the photo is", () => {
      act(() => ps().addImage("photo.png", 1600, 900))
      const start = { x: photo().x, y: photo().y }
      const c = focusCanvas()
      key(c, "ArrowRight", { shiftKey: true })
      expect(photo().x).not.toBe(start.x)

      key(c, "Enter")
      expect(studioUi.get().crop).not.toBeNull()
      key(c, "z", { ctrlKey: true })
      expect(photo()).toMatchObject(start)
      expect(studioUi.get().crop).toBeNull()

      // Undo clears the selection. Enter then opens a fresh crop on the photo
      // where it is now, and applies it.
      act(() => ps().setSelection([photo().id]))
      key(c, "Enter")
      expect(studioUi.get().crop?.full).toMatchObject(start)
      key(c, "Enter")
      expect(studioUi.get().crop).toBeNull()
      expect(photo()).toMatchObject(start)
    })

    it("Ctrl Y under an open crop ends it too", () => {
      act(() => ps().addImage("photo.png", 1600, 900))
      const c = focusCanvas()
      key(c, "ArrowRight", { shiftKey: true })
      key(c, "z", { ctrlKey: true })
      act(() => ps().setSelection([photo().id]))
      key(c, "Enter")
      expect(studioUi.get().crop).not.toBeNull()
      key(c, "y", { ctrlKey: true })
      expect(studioUi.get().crop).toBeNull()
    })

    it("Crop on the photo bar puts focus on the canvas, so Enter applies it", () => {
      act(() => ps().addImage("photo.png", 1600, 900))
      const crop = get("button", "Crop")
      act(() => crop.focus())
      click(crop)
      expect(studioUi.get().crop).not.toBeNull()
      expect(document.activeElement).toBe(canvas())
      key(document.activeElement!, "Enter")
      expect(studioUi.get().crop).toBeNull()
    })

    for (const end of ["Apply crop", "Cancel"]) {
      it(`${end} on the crop bar puts focus back on the canvas, so an arrow nudges`, async () => {
        act(() => ps().addImage("photo.png", 1600, 900))
        click(get("button", "Crop"))
        const button = get("button", end)
        act(() => button.focus())
        click(button)
        await frames()
        expect(all("toolbar", "Crop tools")).toHaveLength(0)
        expect(document.activeElement).toBe(canvas())

        const x = photo().x
        key(document.activeElement!, "ArrowRight")
        expect(photo().x).toBe(x + 1)
      })
    }

    it("sizes and moves the crop with the arrows, until Enter keeps it or Esc drops it", () => {
      act(() => ps().addImage("photo.png", 1600, 900))
      const was = photo()
      const c = focusCanvas()
      const cut = () => {
        key(c, "Enter")
        key(c, "ArrowLeft", { altKey: true })
        for (let i = 0; i < 9; i++) key(c, "ArrowUp", { altKey: true })
        key(c, "ArrowRight")
        for (let i = 0; i < 4; i++) key(c, "ArrowDown")
      }
      cut()
      expect(studioUi.get().crop!.rect).toEqual({ x: 1, y: 4, w: was.w - 1, h: was.h - 9 })
      key(c, "Escape")
      expect(studioUi.get().crop).toBeNull()
      expect(photo()).toEqual(was)

      cut()
      key(c, "Enter")
      expect(photo()).toMatchObject({ x: was.x + 1, y: was.y + 4, w: was.w - 1, h: was.h - 9 })
    })

    it("lays each side's handle along its side, and squares the corners", () => {
      act(() => ps().addImage("photo.png", 1600, 900))
      click(get("button", "Crop"))
      const lies = (at: string) => {
        const { width, height } = [...studio().querySelectorAll<HTMLElement>("[style]")].find(
          (e) => e.style.cursor === `${at}-resize`,
        )!.style
        return Math.sign(parseFloat(width) - parseFloat(height))
      }
      expect(["n", "s"].map(lies)).toEqual([1, 1])
      expect(["e", "w"].map(lies)).toEqual([-1, -1])
      expect(["nw", "ne", "sw", "se"].map(lies)).toEqual([0, 0, 0, 0])
    })

    it("moving to another slide ends the crop and leaves no crop bar", () => {
      const ids = order()
      act(() => ps().addImage("photo.png", 1600, 900))
      click(get("button", "Crop"))
      expect(get("toolbar", "Crop tools")).toBeTruthy()
      const strip = get("button", /^Slide 1,/)
      act(() => strip.focus())
      key(strip, "ArrowRight")
      expect(ps().activeSlideId).toBe(ids[1])
      expect(studioUi.get().crop).toBeNull()
      expect(all("toolbar", "Crop tools")).toHaveLength(0)
    })
  })

  describe("photo flip", () => {
    /** The part of the source picture the slide shows across its box, left to right. */
    function shown(img: HTMLImageElement): [number, number] {
      const L = parseFloat(img.style.left) / 100
      const W = parseFloat(img.style.width) / 100
      // A flip mirrors the <img> about its own middle.
      if (img.style.transform.startsWith("scale(-1")) return [(L + W) / W, (L + W - 1) / W]
      return [-L / W, (1 - L) / W]
    }
    const photo = () => els().find((e) => e.type === "image")!
    const slideImg = () =>
      studio().querySelector<HTMLImageElement>(`[data-eid="${photo().id}"] img`)!

    it("keeps the cropped part of the photo, mirrored, on the slide and in the crop", () => {
      act(() => ps().addImage("photo.png", 1500, 500))
      const box = { x: photo().x, y: photo().y, w: photo().w, h: photo().h }
      // Keep the left third.
      act(() =>
        ps().updateElement(photo().id, { crop: { x: 0, y: 0, w: 1 / 3, h: 1 }, fit: "stretch" }),
      )
      expect(shown(slideImg())[0]).toBeCloseTo(0)
      expect(shown(slideImg())[1]).toBeCloseTo(1 / 3)

      const flip = get("button", "Flip")
      act(() => flip.focus())
      key(flip, "Enter")
      click(get("menuitem", /^Flip horizontal/))

      // The box still shows the left third of the photo, now running right to left.
      const [from, to] = shown(slideImg())
      expect(from).toBeCloseTo(1 / 3)
      expect(to).toBeCloseTo(0)
      expect(photo()).toMatchObject(box)

      // The crop opens on that same part of the photo.
      act(() => ps().setSelection([photo().id]))
      click(get("button", "Crop"))
      const { full, rect } = studioUi.get().crop!
      expect(rect.x).toBeCloseTo(full.w * (2 / 3))
      expect(full.x + rect.x).toBeCloseTo(box.x)
      // On the flipped picture, the right third shows the photo's left third.
      expect(1 - (rect.x + rect.w) / full.w).toBeCloseTo(0)
      expect(1 - rect.x / full.w).toBeCloseTo(1 / 3)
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

    it("deletes the row's item with Delete, a sound included, and leaves a locked one", () => {
      const sound = FIXTURE_ELEMENTS.media.find((e) => e.type === "audio")!
      act(() => ps().addElements([{ ...sound }]))
      usePresentationStore.setState({ selectedIds: [], past: [], future: [] })
      click(get("button", "Layers"))
      const has = () => els().some((e) => e.id === sound.id)
      const row = () => document.querySelector<HTMLElement>(`[data-layer="${sound.id}"]`)!
      const count = els().length
      // A sound has its own mark in the list, not the one shapes use.
      expect(row().querySelector("svg.lucide-volume-2")).not.toBeNull()

      act(() => ps().commitElements((list) => toggleLockEls(list, [sound.id])))
      act(() => row().focus())
      key(row(), "Delete")
      expect(has()).toBe(true)
      act(() => ps().commitElements((list) => toggleLockEls(list, [sound.id])))

      act(() => row().focus())
      key(row(), "Delete")
      expect(has()).toBe(false)
      expect(els()).toHaveLength(count - 1)
      // Focus stays in the list, on the row that took its place.
      expect(document.activeElement?.getAttribute("data-layer")).toBeTruthy()
      act(() => ps().undo())
      expect(has()).toBe(true)
    })

    const row = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`)!

    it("acts on the row's own item, whatever else is picked", () => {
      act(() => addShape("circle"))
      const [text, rect, circle] = els().map((e) => e.id)
      act(() => ps().setSelection([text!, rect!]))
      click(get("button", "Layers"))

      const other = (verb: string) =>
        [...row(circle!).closest("li")!.querySelectorAll<HTMLElement>("button")].find((b) =>
          nameOf(b).startsWith(verb),
        )!
      click(other("Hide "))
      click(other("Lock "))
      expect(els().map((e) => [!!e.hidden, !!e.locked])).toEqual([
        [false, false],
        [false, false],
        [true, true],
      ])

      // The square is one of two picked, but only its row was asked to go.
      act(() => row(rect!).focus())
      key(row(rect!), "Delete")
      expect(els().map((e) => e.id)).toEqual([text, circle])
    })

    it("picks more rows with Shift, and lets go of one the same way", () => {
      const [text, rect] = els().map((e) => e.id)
      click(get("button", "Layers"))
      click(row(text!))
      click(row(rect!), { shiftKey: true })
      expect(ps().selectedIds).toEqual([text, rect])
      click(row(text!), { shiftKey: true })
      expect(ps().selectedIds).toEqual([rect])
    })

    it("drags a row to its landing line, above the next row or under the last", () => {
      act(() => addShape("circle"))
      const ids = els().map((e) => e.id)
      const [text, rect, circle] = ids as [string, string, string]
      click(get("button", "Layers"))
      // Top first: circle, rect, text.
      const li = (id: string) => row(id).closest("li")!
      const lines = () =>
        [circle, rect, text].map((id) => {
          const line = li(id).querySelector("span.bg-action")
          if (!line) return null
          return line.className.includes("-top-") ? "above" : "under"
        })
      dragSlide(li(text), li(circle), "after", "dragover")
      expect(lines()).toEqual([null, "above", null])
      dragSlide(li(circle), li(text), "after", "dragover")
      expect(lines()).toEqual([null, null, "under"])
      dragSlide(li(circle), li(text), "after")
      expect(lines()).toEqual([null, null, null])
      expect([...els()].sort((a, b) => b.zIndex - a.zIndex).map((e) => e.id)).toEqual([
        rect,
        text,
        circle,
      ])
    })

    it("puts a row let go in the middle of the list where its landing line was", () => {
      act(() => addShape("circle"))
      const [text, rect, circle] = els().map((e) => e.id) as [string, string, string]
      click(get("button", "Layers"))
      const li = (id: string) => row(id).closest("li")!
      // Top first: circle, rect, text. The line shows between the last two.
      dragSlide(li(circle), li(rect), "after")
      expect([...els()].sort((a, b) => b.zIndex - a.zIndex).map((e) => e.id)).toEqual([
        rect,
        circle,
        text,
      ])
    })

    it("takes a row let go on the landing line between two rows", () => {
      const [text, rect] = els().map((e) => e.id) as [string, string]
      click(get("button", "Layers"))
      const li = (id: string) => row(id).closest("li")!
      dragSlide(li(rect), li(text), "after", "drop", li(text).parentElement!)
      expect([...els()].sort((a, b) => b.zIndex - a.zIndex).map((e) => e.id)).toEqual([text, rect])
    })

    it("moves between rows with the arrows, and goes back to the canvas once the last is gone", async () => {
      const [text, rect] = els().map((e) => e.id)
      click(get("button", "Layers"))
      act(() => row(rect!).focus())
      key(row(rect!), "ArrowDown")
      expect(document.activeElement).toBe(row(text!))
      key(row(text!), "Delete")
      expect(document.activeElement).toBe(row(rect!))
      key(row(rect!), "Delete")
      await frames()
      expect(els()).toHaveLength(0)
      expect(document.activeElement).toBe(canvas())
    })
  })

  it("shows a notice inside the Studio, which covers the island, and Dismiss works there", () => {
    act(() => island.reset())
    act(() => island.notify({ tone: "success", title: "Theme saved" }))
    const studio = document.querySelector("[data-studio-root]")!
    const slot = studio.querySelector<HTMLElement>('[data-slot="dialog-notices"]')
    expect(slot?.textContent).toContain("Theme saved")
    const dismiss = slot?.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')
    expect(dismiss?.className).not.toContain("hidden")
    act(() => dismiss?.click())
    expect(studio.querySelector('[data-slot="dialog-notices"]')).toBeNull()
  })
})

describe("the on air sign", () => {
  const sign = () => document.querySelector("[data-testid=deck-on-air]")
  const airFirstSlide = (deck: Presentation) => {
    act(() => {
      useOutputStore.setState({ outputOpen: true })
      scheduleActions.cuePresentation(deck, 0)
      scheduleActions.commitLive()
    })
  }
  afterEach(() => {
    act(() => {
      useBroadcastStore.getState().clearProgram()
      useScheduleStore.setState({
        liveItem: null,
        cuedItem: null,
        liveSlideIndex: 0,
        liveGap: null,
      })
    })
  })

  it("shows while the deck being edited is on air, and says when changes show", () => {
    expect(sign()).toBeNull()
    act(() => ps().saveEditor())
    airFirstSlide(ps().items.find((p) => p.id === ps().draft!.id)!)
    expect(sign()?.textContent).toContain("On air")
    expect(sign()?.textContent).toContain("changes show when the slide changes")
  })

  it("stays away for another deck on air, and when nothing is on air", () => {
    act(() => ps().saveEditor())
    const other: Presentation = { ...ps().draft!, id: "other-deck", title: "Other" }
    act(() => ps().upsert(other))
    airFirstSlide(other)
    expect(sign()).toBeNull()
    act(() => useBroadcastStore.getState().clearProgram())
    expect(sign()).toBeNull()
  })
})

describe("New look in the top bar", () => {
  const button = () => get("button", "New look") as HTMLButtonElement
  afterEach(() => act(closeNewLook))

  it("opens for this deck with an edit made a moment ago already saved", async () => {
    const id = ps().draft!.id
    act(() => ps().setTitle("Just renamed"))
    await act(async () => button().click())
    expect(useNewLookUi.getState().deckId).toBe(id)
    expect(ps().items.find((p) => p.id === id)?.title).toBe("Just renamed")
  })

  it("waits for a template on trial to be kept or dropped", () => {
    expect(button().disabled).toBe(false)
    act(() => previewTemplate(TEMPLATES[0]!))
    expect(button().disabled).toBe(true)
  })
})

describe("colour panel", () => {
  const panelTitle = () => document.querySelector("aside h2")?.textContent
  const slideBackground = () =>
    ps().draft!.slides.find((s) => s.id === ps().activeSlideId)!.background

  it("names what it colours in its title", () => {
    act(() => ps().setSelection([shape().id]))
    click(get("button", "Fill colour"))
    expect(panelTitle()).toBe("Fill colour")
    click(get("button", "Border colour"))
    expect(panelTitle()).toBe("Border colour")
    act(() => ps().setSelection([]))
    click(get("button", "Background colour"))
    expect(panelTitle()).toBe("Background")
  })

  it("calls a line's border a line colour", () => {
    act(() =>
      ps().addElements([
        ELEMENTS.find((e) => e.id === "line")!.make(ps().draft!.master.shapeDefaults),
      ]),
    )
    click(get("button", "Line colour"))
    expect(panelTitle()).toBe("Line colour")
  })

  it("makes a gradient from the slide's colour, and opens it to edit", () => {
    act(() => studioUi.set({ tab: "background", drawerOpen: true, panel: null }))
    expect(slideBackground().type).toBe("solid")
    click(get("button", "Make your own"))
    expect(slideBackground().type).toBe("gradient")
    expect(panelTitle()).toBe("Background")
  })

  it("turns a shape's fill into a gradient in one undo step, and back", () => {
    act(() => ps().setSelection([shape().id]))
    click(get("button", "Fill colour"))
    const steps = ps().past.length
    click(get("button", "Gradient"))
    const el = shape()
    expect(el.type === "shape" && el.fillType).toBe("gradient")
    expect(el.type === "shape" && el.fillGradient?.stops).toHaveLength(2)
    expect(ps().past).toHaveLength(steps + 1)
    act(() => ps().undo())
    expect(shape().type === "shape" && (shape() as { fillType?: string }).fillType).not.toBe(
      "gradient",
    )
    act(() => ps().redo())
    act(() => ps().setSelection([shape().id]))
    click(get("button", "Solid"))
    expect((shape() as { fillType?: string }).fillType).toBe("solid")
    expect(ps().past).toHaveLength(steps + 2)
  })

  it("edits a gradient background's angle", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    expect(slideBackground().type).toBe("gradient")
    expect(slideBackground().gradient?.angle).toBe(180)
    const steps = ps().past.length
    const angle = get("slider", "Angle")
    key(angle, "ArrowRight")
    act(() => {
      angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
    })
    expect(slideBackground().gradient?.angle).toBe(181)
    expect(ps().past).toHaveLength(steps + 1)
  })

  it("ends an angle drag when the window loses focus mid-drag", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    const steps = ps().past.length
    const angle = get("slider", "Angle")
    // A drag that never sees its release: the window loses focus instead.
    key(angle, "ArrowRight")
    act(() => {
      window.dispatchEvent(new Event("blur"))
    })
    const stops = slideBackground().gradient!.stops
    click(get("button", "Reverse"))
    expect(ps().past).toHaveLength(steps + 2)
    // A later release on the slider doesn't put the old stops back.
    act(() => {
      angle.dispatchEvent(new Event("pointerup", { bubbles: true }))
    })
    expect(slideBackground().gradient?.angle).toBe(181)
    expect(slideBackground().gradient?.stops.map((x) => x.color)).toEqual(
      [...stops].reverse().map((x) => x.color),
    )
  })

  it("opens a saved gradient that has no stops", () => {
    act(() =>
      ps().setSlideBackground({
        type: "gradient",
        color: "#123456",
        gradient: { type: "linear", angle: 180, stops: [] },
      }),
    )
    act(() => studioUi.openColour("background"))
    expect(get("button", "Stop 1, 0%")).toBeTruthy()
    expect(get("button", "Stop 2, 100%")).toBeTruthy()
  })

  it("opens a saved gradient that leaves its stops out", () => {
    act(() =>
      ps().setSlideBackground({
        type: "gradient",
        color: "#123456",
        gradient: { type: "linear", angle: 180 } as never,
      }),
    )
    act(() => studioUi.openColour("background"))
    expect(get("button", "Stop 2, 100%")).toBeTruthy()
  })

  it("leaves the next slide alone when an angle drag is cut off by moving to it", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    const first = ps().activeSlideId!
    const next = ps().draft!.slides.find((s) => s.id !== first)!
    const before = structuredClone(next.background)
    // The angle key is still down when the operator moves to the next slide.
    key(get("slider", "Angle"), "ArrowRight")
    act(() => ps().setActiveSlide(next.id))
    expect(slideBackground()).toEqual(before)
    // Undo takes back the angle, not anything on the next slide.
    act(() => ps().undo())
    expect(ps().draft!.slides.find((s) => s.id === first)!.background.gradient?.angle).toBe(180)
  })

  it("keeps an undo made while dragging a stop", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    const handle = get("button", "Stop 1, 0%")
    const bar = handle.parentElement!
    bar.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 36 }) as DOMRect
    let held = false
    bar.setPointerCapture = () => {
      held = true
    }
    bar.hasPointerCapture = () => held
    const pointer = (type: string, clientX: number) => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX })
      Object.defineProperty(ev, "pointerId", { value: 1 })
      act(() => {
        ;(type === "pointerdown" ? handle : bar).dispatchEvent(ev)
      })
    }
    pointer("pointerdown", 0)
    pointer("pointermove", 30)
    expect(slideBackground().gradient?.stops[0].position).toBe(30)
    act(() => ps().undo())
    pointer("pointerup", 30)
    expect(slideBackground().gradient?.stops[0].position).toBe(0)
    act(() => ps().redo())
    expect(slideBackground().gradient?.stops[0].position).toBe(30)
  })

  describe("Update theme", () => {
    const mine = () => ps().themes.find((t) => t.name === "Mine")!
    /** Save the deck's look as a theme, change the look, then press Update theme. */
    function update() {
      island.reset()
      act(() => {
        ps().saveMasterAsTheme("Mine")
        ps().setMasterMode(true)
        ps().setSlideBackground({ type: "solid", color: "#123456", gradient: null, image: null })
        ps().setMasterMode(false)
        studioUi.openTab("background")
      })
      const before = mine()
      click(get("button", "Update theme"))
      expect(mine().master.background.color).toBe("#123456")
      const { notice } = island.get()
      expect(notice).toMatchObject({ title: "Updated Mine", action: { label: "Undo" } })
      return { before, undo: () => act(() => notice!.action!.run()) }
    }
    afterEach(() => {
      act(() => ps().deleteTheme(mine().id))
    })

    it("can be undone, which puts the old theme back", () => {
      const { before, undo } = update()
      undo()
      expect(mine()).toEqual(before)
      // The deck keeps its look, only the saved theme goes back.
      expect(ps().draft!.master.background.color).toBe("#123456")
    })

    it("can still be undone once saving has moved the theme's pictures to files", () => {
      const { before, undo } = update()
      act(() => usePresentationStore.setState({ themes: ps().themes.map((t) => ({ ...t })) }))
      undo()
      expect(mine()).toEqual(before)
    })

    it("is not undone over a later change to the theme", () => {
      const { undo } = update()
      const later = { ...mine(), updatedAt: mine().updatedAt + 5000 }
      act(() =>
        usePresentationStore.setState({
          themes: ps().themes.map((t) => (t.id === later.id ? later : t)),
        }),
      )
      undo()
      expect(mine()).toBe(later)
      expect(island.get().notice).toMatchObject({
        title: "Couldn't undo",
        detail: "The theme has changed since.",
      })
    })
  })

  it("opens Background on a saved gradient that leaves its stops out", () => {
    act(() =>
      ps().setSlideBackground({
        type: "gradient",
        color: "#123456",
        gradient: { type: "linear", angle: 180 } as never,
      }),
    )
    act(() => studioUi.openTab("background"))
    expect(get("button", "Gradient 1")).toBeTruthy()
  })

  it("leaves the next slide's gradient alone when a stop drag moves to it", () => {
    const first = ps().activeSlideId!
    const next = ps().draft!.slides.find((s) => s.id !== first)!.id
    act(() => {
      ps().setActiveSlide(next)
      ps().setSlideBackground({
        type: "gradient",
        color: "#ff0000",
        gradient: {
          type: "linear",
          angle: 90,
          stops: [
            { color: "#ff0000", position: 0 },
            { color: "#0000ff", position: 100 },
          ],
        },
      })
      ps().setActiveSlide(first)
    })
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    const handle = get("button", "Stop 1, 0%")
    const bar = handle.parentElement!
    bar.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 36 }) as DOMRect
    bar.setPointerCapture = () => {}
    bar.hasPointerCapture = () => true
    const pointer = (el: Element, type: string, clientX: number) => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX })
      Object.defineProperty(ev, "pointerId", { value: 1 })
      act(() => {
        el.dispatchEvent(ev)
      })
    }
    pointer(handle, "pointerdown", 0)
    pointer(bar, "pointermove", 30)
    const before = structuredClone(ps().draft!.slides.find((s) => s.id === next)!.background)
    // The operator moves to the next slide with the button still held.
    act(() => ps().setActiveSlide(next))
    pointer(bar, "pointermove", 40)
    pointer(bar, "pointerup", 40)
    expect(slideBackground()).toEqual(before)
  })

  it("stops a colour square drag at the slide it started on", () => {
    act(() => studioUi.openColour("background"))
    const first = ps().activeSlideId!
    const next = ps().draft!.slides.find((s) => s.id !== first)!.id
    const square = get("slider", "Saturation and brightness")
    square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
    square.setPointerCapture = () => {}
    square.hasPointerCapture = () => true
    const pointer = (type: string, x: number) => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: x })
      Object.defineProperty(ev, "pointerId", { value: 1 })
      act(() => {
        square.dispatchEvent(ev)
      })
    }
    pointer("pointerdown", 20)
    pointer("pointermove", 30)
    const before = structuredClone(ps().draft!.slides.find((s) => s.id === next)!.background)
    // The operator moves to the next slide with the button still held.
    act(() => ps().setActiveSlide(next))
    pointer("pointermove", 60)
    pointer("pointerup", 60)
    expect(slideBackground()).toEqual(before)
  })

  it("gives a drag after a cancelled one its own undo step", () => {
    act(() => studioUi.openColour("background"))
    const square = get("slider", "Saturation and brightness")
    square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
    square.setPointerCapture = () => {}
    const pointer = (type: string, x: number) => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: x })
      Object.defineProperty(ev, "pointerId", { value: 1 })
      act(() => {
        square.dispatchEvent(ev)
      })
    }
    pointer("pointerdown", 20)
    pointer("pointercancel", 20)
    const first = slideBackground().color
    pointer("pointerdown", 60)
    pointer("pointerup", 60)
    expect(slideBackground().color).not.toBe(first)
    act(() => ps().undo())
    expect(slideBackground().color).toBe(first)
  })

  it("keeps an undo made while dragging a colour", () => {
    act(() => studioUi.openColour("background"))
    const before = structuredClone(slideBackground())
    const square = get("slider", "Saturation and brightness")
    square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
    square.setPointerCapture = () => {}
    const pointer = (type: string, x: number) => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: x })
      Object.defineProperty(ev, "pointerId", { value: 1 })
      act(() => {
        square.dispatchEvent(ev)
      })
    }
    pointer("pointerdown", 20)
    expect(slideBackground().color).not.toBe(before.color)
    act(() => ps().undo())
    pointer("pointerup", 30)
    expect(slideBackground()).toEqual(before)
  })

  it("starts a new angle step after the window lost focus with the key down", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    const angle = get("slider", "Angle")
    key(angle, "ArrowRight")
    const once = slideBackground().gradient!.angle
    // The key comes up in another window, so this one never hears it.
    act(() => void window.dispatchEvent(new Event("blur")))
    key(angle, "ArrowRight")
    act(() => {
      angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
    })
    expect(slideBackground().gradient!.angle).not.toBe(once)
    act(() => ps().undo())
    expect(slideBackground().gradient!.angle).toBe(once)
  })

  it("keeps a slide with its own background when a master drag passes it", () => {
    const g = (angle: number) => ({
      type: "gradient" as const,
      color: "#112233",
      gradient: {
        type: "linear" as const,
        angle,
        stops: [
          { color: "#112233", position: 0 },
          { color: "#445566", position: 100 },
        ],
      },
    })
    const [a, b] = ps().draft!.slides.map((s) => s.id)
    act(() => {
      ps().setMasterMode(true)
      ps().setSlideBackground(g(180))
      ps().setMasterMode(false)
      ps().setActiveSlide(b)
      ps().setSlideBackground(g(181))
      ps().setMasterMode(true)
    })
    act(() => studioUi.openColour("background"))
    const angle = get("slider", "Angle")
    key(angle, "ArrowRight")
    key(angle, "ArrowRight", { repeat: true })
    act(() => {
      angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
    })
    const angleOf = (id: string) =>
      ps().draft!.slides.find((s) => s.id === id)!.background.gradient?.angle
    expect(ps().draft!.master.background.gradient?.angle).toBe(182)
    expect(angleOf(a)).toBe(182)
    expect(angleOf(b)).toBe(181)
  })

  it("turns the next slide to a gradient after an angle drag was cut off on the last", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    const first = ps().activeSlideId!
    const next = ps().draft!.slides.find((s) => s.id !== first)!.id
    key(get("slider", "Angle"), "ArrowRight")
    act(() => ps().setActiveSlide(next))
    click(get("button", "Gradient"))
    expect(slideBackground().type).toBe("gradient")
  })

  it("takes a click on a shape whose angle drag was undone and that was picked again", () => {
    act(() => ps().setSelection([shape().id]))
    click(get("button", "Fill colour"))
    click(get("button", "Gradient"))
    key(get("slider", "Angle"), "ArrowRight")
    act(() => ps().undo())
    act(() => ps().setSelection([]))
    act(() => ps().setSelection([shape().id]))
    act(() => studioUi.openColour("fill"))
    click(get("button", "Solid"))
    expect(shape().fillType).toBe("solid")
  })

  it("keeps the background editor's picked stop and added colours when a shape is picked", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    act(() => get("button", "Stop 2, 100%").focus())
    expect(get("button", "Stop 2, 100%").getAttribute("aria-pressed")).toBe("true")
    // A colour no document or default swatch has yet, so adding it shows one more swatch.
    act(() => {
      const bg = slideBackground()
      const [a, b] = bg.gradient!.stops
      ps().setSlideBackground({
        ...bg,
        gradient: { ...bg.gradient!, stops: [a, { ...b, color: "#13579b" }] },
      })
    })
    click(get("button", "Add this colour to document colours"))
    expect(all("button", "#13579b")).toHaveLength(1)
    act(() => ps().setSelection([shape().id]))
    expect(get("button", "Stop 2, 100%").getAttribute("aria-pressed")).toBe("true")
    expect(all("button", "#13579b")).toHaveLength(1)
  })

  it("keeps a colour added to the document colours until another deck opens", async () => {
    act(() => {
      ps().setSelection([shape().id])
      ps().updateElement(shape().id, { fill: "#13579b" })
      studioUi.openColour("fill")
    })
    click(get("button", "Add this colour to document colours"))
    act(() => ps().updateElement(shape().id, { fill: "#224466" }))
    act(() => studioUi.openPanel(null))
    expect(all("button", "#13579b")).toHaveLength(0)
    act(() => studioUi.openColour("background"))
    expect(all("button", "#13579b")).toHaveLength(1)

    act(() => studioUi.reset())
    act(() => studioUi.openColour("background"))
    expect(all("button", "#13579b")).toHaveLength(0)
  })

  it("keeps an undo made mid-drag when the angle is let go", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    const angle = get("slider", "Angle")
    key(angle, "ArrowRight")
    expect(slideBackground().gradient?.angle).toBe(181)
    act(() => ps().undo())
    expect(slideBackground().gradient?.angle).toBe(180)
    act(() => {
      angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
    })
    expect(slideBackground().gradient?.angle).toBe(180)
    act(() => ps().redo())
    expect(slideBackground().gradient?.angle).toBe(181)
  })

  it("moves a stop from its handle with the keyboard", () => {
    act(() => studioUi.openColour("background"))
    click(get("button", "Gradient"))
    key(get("button", "Stop 1, 0%"), "ArrowRight", { shiftKey: true })
    expect(slideBackground().gradient?.stops[0].position).toBe(10)
    expect(get("button", "Remove stop").hasAttribute("disabled")).toBe(true)
  })
})
