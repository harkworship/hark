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

// The file dialogs hand back whatever the test sets here.
const picked = vi.hoisted(() => ({ image: null as string | null, video: null as string | null }))
vi.mock("@/lib/theme-designer-files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/theme-designer-files")>()),
  pickThemeBackgroundImage: vi.fn(() => Promise.resolve(picked.image)),
  pickThemeBackgroundVideo: vi.fn(() => Promise.resolve(picked.video)),
}))

import type { BroadcastTheme } from "@/types/broadcast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ThemeDesigner } from "@/components/broadcast/theme-designer"
import { useBroadcastStore } from "@/stores"
import { renderVerse } from "@/lib/verse-renderer"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { themeUi } from "./studio-ui"
import { SAMPLES } from "./samples"
import { STOCK_LOOKS } from "./looks"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const bs = () => useBroadcastStore.getState()
const d = () => bs().draftTheme!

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
  Element.prototype.setPointerCapture ??= () => {}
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

beforeEach(() => {
  picked.image = null
  picked.video = null
  useBroadcastStore.setState({
    themes: [...BUILTIN_THEMES],
    scriptureThemeId: BUILTIN_THEMES[0].id,
    songThemeId: BUILTIN_THEMES[0].id,
    designerTab: "scripture",
    draftTheme: null,
    editingThemeId: null,
  })
  bs().setDesignerOpen(true)
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() =>
    root.render(
      <TooltipProvider>
        <ThemeDesigner />
      </TooltipProvider>,
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  bs().setDesignerOpen(false)
})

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
  const forLabel = el.id
    ? [...document.querySelectorAll("label")].find((l) => l.htmlFor === el.id)
    : null
  if (forLabel) return (forLabel.textContent ?? "").trim()
  return (el.textContent ?? "").replace(/\s+/g, " ").trim()
}

function roleOf(el: Element): string | null {
  const role = el.getAttribute("role")
  if (role) return role
  if (el.tagName === "BUTTON") return "button"
  if (el.tagName === "MAIN") return "main"
  if (el.tagName === "ASIDE") return "complementary"
  if (el.tagName === "SECTION" && el.hasAttribute("aria-label")) return "region"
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

function click(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
  })
}

async function frames(n = 2) {
  for (let i = 0; i < n; i++)
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

/** Let the readability check run; it waits for changes to settle. */
async function settle() {
  await act(() => new Promise<void>((r) => setTimeout(r, 200)))
}

const PHOTO =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=="

const studio = () => get("dialog", "Scripture theme studio")
const slide = () => get("group", "Slide")
const stageCanvas = () =>
  document.querySelector<HTMLCanvasElement>("[data-testid=theme-stage-canvas]")!
const saveButton = () => get("button", "Save theme")
const lookTile = (name: string) => get("button", new RegExp(`^${name}, `))

/** The pixels a canvas holds, for comparing two renders. */
function pixels(c: HTMLCanvasElement): Uint8ClampedArray {
  return c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data
}

/** How many bytes differ between two images. Zero means the same picture. */
function diff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Infinity
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
  return n
}

/** Draw `theme` the way the output does, at the stage's scale. */
function outputRender(theme: BroadcastTheme, like: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement("canvas")
  c.width = like.width
  c.height = like.height
  const ctx = c.getContext("2d")!
  renderVerse(ctx, theme, SAMPLES[0].verse, { scale: themeUi.get().fitScale })
  return c
}

/** Set a Radix slider found by its label, with the keyboard. */
function nudgeSlider(label: string, times: number) {
  const thumb = get("slider", label)
  act(() => thumb.focus())
  for (let i = 0; i < times; i++) key(thumb, "ArrowRight")
}

describe("Theme Studio", () => {
  it("opens on the Scripture default theme without an effect", () => {
    expect(studio()).toBeTruthy()
    expect(d().id).toBe(BUILTIN_THEMES[0].id)
    expect(get("region", "Looks")).toBeTruthy()
    expect(stageCanvas()).toBeTruthy()
    // Nothing changed yet, so there is nothing to save.
    expect(saveButton()).toHaveProperty("disabled", true)
    expect(get("status", /All changes saved/)).toBeTruthy()
  })

  it("gives every button in the studio a name", () => {
    for (const tab of ["Looks", "Text", "Background", "Brand", "Layers"]) {
      click(get("button", tab))
      const unnamed = [...studio().querySelectorAll("button")].filter((b) => !nameOf(b))
      expect(unnamed.map((b) => `${tab}: ${b.outerHTML.slice(0, 160)}`)).toEqual([])
    }
  })

  describe("looks", () => {
    it("previews a look on the canvas only, and Go back restores it", async () => {
      const before = d()
      await frames()
      const drawn = pixels(stageCanvas())

      click(lookTile("Parchment"))
      await frames()
      expect(get("toolbar", "Look preview")).toBeTruthy()
      // The draft, and so the live output, are untouched while previewing.
      expect(d()).toBe(before)
      expect(diff(pixels(stageCanvas()), drawn)).toBeGreaterThan(0)
      // A trial can't be saved.
      expect(saveButton()).toHaveProperty("disabled", true)
      expect(studio().textContent).toContain("Use or go back first")
      expect(studio().textContent).toContain("Trial not saved")

      click(get("button", "Go back"))
      await frames()
      expect(all("toolbar", "Look preview")).toHaveLength(0)
      expect(d()).toBe(before)
      expect(diff(pixels(stageCanvas()), drawn)).toBe(0)
      expect(bs().themes).toEqual(BUILTIN_THEMES)
    })

    it("Use this look keeps it as one undo step", () => {
      const parchment = STOCK_LOOKS.find((l) => l.name === "Parchment")!.source
      const before = d()
      click(lookTile("Parchment"))
      click(get("button", "Use this look"))
      expect(d().background).toEqual(parchment.background)
      expect(d().verseText.color).toBe(parchment.verseText.color)
      // The theme keeps its own name and id.
      expect(d().id).toBe(before.id)
      expect(d().name).toBe(before.name)
      expect(saveButton()).toHaveProperty("disabled", false)

      click(get("button", "Undo"))
      expect(d()).toEqual(before)
    })

    it("Esc goes back from a preview", () => {
      const before = d()
      click(lookTile("Bold sans"))
      key(slide(), "Escape")
      expect(all("toolbar", "Look preview")).toHaveLength(0)
      expect(d()).toBe(before)
    })
  })

  describe("text", () => {
    it("changes the verse font and size in the draft", () => {
      click(get("button", "Verse text"))
      expect(get("toolbar", /verse text/i)).toBeTruthy()

      click(get("button", /^Font: /))
      const fonts = get("complementary", "Fonts")
      expect(fonts).toBeTruthy()
      // Each font is listed in its own face.
      const inter = get("option", "Inter Variable")
      expect(inter.style.fontFamily).toContain("Inter Variable")
      click(inter)
      expect(d().verseText.fontFamily).toBe("Inter Variable")
      expect(d().reference.fontFamily).toBe(BUILTIN_THEMES[0].reference.fontFamily)

      const size = d().verseText.fontSize
      click(get("button", "Bigger font size"))
      expect(d().verseText.fontSize).toBe(size + 2)
    })

    it("sets the reference to the verse size or smaller", () => {
      click(get("button", "Text"))
      click(get("button", "Same as verse"))
      expect(d().reference.fontSize).toBe(d().verseText.fontSize)
      click(get("button", "Smaller"))
      expect(d().reference.fontSize).toBeLessThan(d().verseText.fontSize)
    })
  })

  it("draws an effect on the stage exactly as the output does", async () => {
    click(get("button", "Verse text"))
    click(get("button", "Effects"))
    click(get("button", "Glow"))
    expect(d().textEffect?.kind).toBe("glow")
    await frames()

    const stage = stageCanvas()
    const out = outputRender(d(), stage)
    expect(diff(pixels(stage), pixels(out))).toBe(0)
    // And the glow is really drawn: without it the render differs.
    const plain = outputRender({ ...d(), textEffect: null }, stage)
    expect(diff(pixels(out), pixels(plain))).toBeGreaterThan(0)
  })

  it("uploads a background photo and darkens it", async () => {
    picked.image = PHOTO
    click(get("button", "Background"))
    await act(async () => {
      get("button", "Photo").click()
      await Promise.resolve()
    })
    expect(d().background.type).toBe("image")
    expect(d().background.image?.url).toBe(picked.image)

    click(get("button", "Adjust photo"))
    expect(get("complementary", "Adjust photo")).toBeTruthy()
    nudgeSlider("Darken", 3)
    expect(d().background.adjust?.darken).toBe(3)
    // One drag or key run is one undo step.
    click(get("button", "Undo"))
    expect(d().background.adjust?.darken ?? 0).toBeLessThan(3)
  })

  describe("readability", () => {
    it("says easy to read on the dark default", async () => {
      await settle()
      expect(get("status", "Easy to read · John 3:16")).toBeTruthy()
    })

    it("warns on a light background and offers a shade", async () => {
      click(get("button", "Background"))
      click(get("button", "Colour #ffffff"))
      await settle()
      expect(get("status", /^Hard to read · John 3:16/)).toBeTruthy()
      expect(get("button", "John 3:16, hard to read")).toBeTruthy()
      expect(studio().textContent).toContain("hard-to-read verses")

      click(get("button", "Add a shade"))
      await settle()
      expect(d().textBox.enabled).toBe(true)
    })

    it("checks the long sample too", async () => {
      click(get("button", "Psalm 23 (long)"))
      await settle()
      expect(get("status", "Easy to read · Psalm 23")).toBeTruthy()
    })
  })

  it("Esc backs out one step at a time and never closes the studio", async () => {
    picked.image = PHOTO
    click(get("button", "Background"))
    await act(async () => {
      get("button", "Photo").click()
      await Promise.resolve()
    })
    click(get("button", "Adjust photo"))
    click(get("switch", "Compare before and after"))
    expect(themeUi.get().compare).toBe(true)

    key(slide(), "Escape")
    // Compare went first; the panel is still open.
    expect(themeUi.get().compare).toBe(false)
    expect(get("complementary", "Adjust photo")).toBeTruthy()

    key(slide(), "Escape")
    expect(all("complementary", "Adjust photo")).toHaveLength(0)
    expect(themeUi.get().sel).toBe("background")

    key(slide(), "Escape")
    expect(themeUi.get().sel).toBeNull()

    key(slide(), "Escape")
    expect(bs().isDesignerOpen).toBe(true)
    expect(studio()).toBeTruthy()
  })

  it("saves a builtin as a new theme through the store", () => {
    click(get("button", "Text"))
    click(get("button", "Smaller"))
    expect(get("status", /Unsaved changes/)).toBeTruthy()
    click(saveButton())

    const saved = bs().themes.find((t) => !t.builtin)!
    expect(saved).toBeTruthy()
    expect(saved.reference.fontSize).toBe(d().reference.fontSize)
    expect(bs().scriptureThemeId).toBe(saved.id)
    expect(bs().editingThemeId).toBe(saved.id)
    expect(get("status", /All changes saved/)).toBeTruthy()
  })

  it("asks before leaving with unsaved changes", () => {
    click(get("button", "Text"))
    click(get("button", "Smaller"))
    click(get("button", "Back"))
    expect(get("alertdialog", /Save changes/)).toBeTruthy()
    click(get("button", "Don't save"))
    expect(bs().isDesignerOpen).toBe(false)
    expect(bs().themes).toEqual(BUILTIN_THEMES)
  })

  it("hides and locks layers, but never removes the words", () => {
    click(get("button", "Layers"))
    click(get("button", "Hide Reference"))
    expect(d().layers?.reference?.hidden).toBe(true)
    // The eye in the row, and the button under Hidden layers.
    expect(all("button", "Show Reference")).toHaveLength(2)
    click(get("button", "Lock Verse text"))
    expect(d().layers?.verse?.locked).toBe(true)
    expect(all("button", /^Remove (Verse text|Reference)/)).toHaveLength(0)
  })

  it("leaves Song themes to their designer", () => {
    act(() => bs().setDesignerTab("song"))
    expect(all("dialog", "Scripture theme studio")).toHaveLength(0)
    expect(get("dialog", "Theme Designer")).toBeTruthy()
  })
})
