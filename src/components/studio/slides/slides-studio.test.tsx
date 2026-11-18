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
// A disk the tests control: a write can be held back or made to fail.
const disk = vi.hoisted(() => ({
  staged: null as unknown,
  items: null as unknown,
  writes: 0,
  hold: null as Promise<void> | null,
  fail: false,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() =>
    Promise.resolve({
      get: vi.fn(),
      set: vi.fn((key: string, value: unknown) => {
        if (key === "items") disk.staged = structuredClone(value)
      }),
      save: vi.fn(async () => {
        if (disk.hold) await disk.hold
        if (disk.fail) throw new Error("disk full")
        disk.items = disk.staged
        disk.writes++
      }),
    }),
  ),
}))

import { TooltipProvider } from "@/components/ui/tooltip"
import {
  flushPresentations,
  hydratePresentations,
  usePresentationStore,
} from "@/stores/presentation-store"
import { island } from "@/engine/island"
import type { Presentation } from "@/types/presentation"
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

beforeAll(async () => {
  await hydratePresentations()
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
  Object.assign(disk, { hold: null, fail: false })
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

    it("stops once on each group and leaves after the last one", () => {
      // Two groups whose members interleave in the stack: A, B, A, B.
      ps().addShape("rect")
      ps().addShape("ellipse")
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

      it("says not saved when the write fails", async () => {
        disk.fail = true
        nudge()
        await wait(700)
        expect(saveLabel()).toBe("Not saved")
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

      it("Done stays open and says why when the write fails, then closes on a second try", async () => {
        disk.fail = true
        nudge()
        click(get("button", "Done"))
        await wait(0)
        expect(ps().isEditorOpen).toBe(true)
        expect(saveLabel()).toBe("Not saved")
        expect(island.get().notice?.title).toBe("The deck didn't save")
        click(get("button", "Done"))
        await wait(0)
        expect(ps().isEditorOpen).toBe(false)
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
      key(preview, "ArrowLeft")
      expect(counter().textContent).toBe("1 of 2 · Build 0 of 1")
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
