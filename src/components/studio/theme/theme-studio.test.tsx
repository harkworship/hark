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
import { useSettingsStore } from "@/stores/settings-store"
import { filterCss } from "@/lib/element-look"
import { themeUi, useThemeUi } from "./studio-ui"
import { SAMPLES } from "./samples"
import { STOCK_LOOKS } from "./looks"
import { HOVER_DELAY_MS, playLength } from "./actions"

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
  if (el.tagName === "INPUT" && ["text", "search", ""].includes(el.getAttribute("type") ?? ""))
    return "textbox"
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

function wait(ms: number) {
  return act(() => new Promise<void>((r) => setTimeout(r, ms)))
}

/** A pointer event. jsdom has no PointerEvent, so it is a MouseEvent with an id. */
function pointer(target: EventTarget, type: string, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init })
  Object.defineProperty(ev, "pointerId", { value: 1 })
  act(() => {
    target.dispatchEvent(ev)
  })
}

/** Press, move in steps, and let go, the way a mouse drag arrives. */
function drag(from: Element, dx: number, dy: number, init: MouseEventInit = {}) {
  pointer(from, "pointerdown", { clientX: 100, clientY: 100, ...init })
  for (let i = 1; i <= 4; i++)
    pointer(window, "pointermove", {
      clientX: 100 + (dx * i) / 4,
      clientY: 100 + (dy * i) / 4,
      ...init,
    })
  pointer(window, "pointerup", { clientX: 100 + dx, clientY: 100 + dy, ...init })
}

/** Type into a React text field. */
function typeInto(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    el.focus()
    set.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

/** Put a 4:3 video behind the words. jsdom can't decode it, so its size is set by hand. */
function useVideo(): HTMLVideoElement {
  act(() =>
    bs().updateDraft({
      background: {
        ...d().background,
        type: "video",
        video: { path: "/clip.mp4", fit: "cover", loop: true, mute: true },
      },
    }),
  )
  const video = document.querySelector<HTMLVideoElement>("[data-theme-video]")!
  Object.defineProperties(video, { videoWidth: { value: 1440 }, videoHeight: { value: 1080 } })
  return video
}

const hints = () => document.querySelector("[data-hint-row]")!.textContent ?? ""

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

  describe("bottom bar", () => {
    it("fits the stage with a container query instead of overlapping", () => {
      // jsdom can't measure, so this checks the rule. Chrome checks the result.
      expect(get("main", "Theme").className).toContain("@container/stage")
      const bar = document.querySelector<HTMLElement>("[data-testid=stage-bottom-bar]")!
      const chips = get("group", "Try it with")
      // The chips take the room that is left and scroll inside it.
      expect(chips.className).toMatch(/\bmin-w-0\b/)
      expect(chips.className).toMatch(/\bflex-1\b/)
      expect(chips.className).toMatch(/\boverflow-x-auto\b/)
      // The play button and the zoom group never shrink under them.
      const play = get("button", "Play transition")
      const zoom = get("group", "Zoom")
      expect(play.className).toMatch(/\bshrink-0\b/)
      expect(zoom.className).toMatch(/\bshrink-0\b/)
      expect([...bar.children]).toEqual([chips, play, zoom])
      // Narrow stages drop "Try it with" and use the short names.
      const chip = get("button", "Psalm 23 (long)")
      const [full, short] = chip.querySelectorAll<HTMLElement>("span > span")
      expect(full.textContent).toBe("Psalm 23 (long)")
      expect(full.className).toContain("@max-[56rem]/stage:hidden")
      expect(short.textContent).toBe("Psalm 23")
      expect(short.className).toContain("@max-[56rem]/stage:inline")
      expect(chips.firstElementChild!.className).toContain("@max-[56rem]/stage:hidden")
      // Narrower still, the play button keeps only its icon and its name.
      expect(play.querySelector("span")!.className).toContain("@max-[40rem]/stage:sr-only")
    })
  })

  describe("hover preview", () => {
    it("shows a look on the stage after a rest, with one change in and one out", async () => {
      const before = d()
      await frames()
      const drawn = pixels(stageCanvas())
      let changes = 0
      const off = useThemeUi.subscribe((st, prev) => {
        if (st.hover !== prev.hover) changes++
      })
      const tile = lookTile("Parchment")

      pointer(tile, "pointerover", { relatedTarget: null })
      for (let i = 0; i < 20; i++) pointer(tile, "pointermove", { clientX: 10 + i })
      // Nothing yet: the pointer may only be passing.
      expect(themeUi.get().hover).toBeNull()
      await wait(HOVER_DELAY_MS + 50)
      await frames()
      expect(changes).toBe(1)
      expect(themeUi.get().hover?.id).toBe(STOCK_LOOKS.find((l) => l.name === "Parchment")!.id)
      expect(diff(pixels(stageCanvas()), drawn)).toBeGreaterThan(0)
      // No Previewing bar, the draft is untouched and nothing is on trial.
      expect(all("toolbar", "Look preview")).toHaveLength(0)
      expect(d()).toBe(before)
      expect(get("status", /All changes saved/)).toBeTruthy()
      expect(hints()).toContain("Preview")

      pointer(tile, "pointerout", { relatedTarget: document.body })
      await frames()
      expect(changes).toBe(2)
      expect(diff(pixels(stageCanvas()), drawn)).toBe(0)
      off()
    })

    it("previews on keyboard focus, and a click still starts a trial", async () => {
      const tile = lookTile("Night sky")
      act(() => tile.focus())
      await wait(HOVER_DELAY_MS + 50)
      expect(themeUi.get().hover).not.toBeNull()
      click(tile)
      expect(themeUi.get().hover).toBeNull()
      expect(get("toolbar", "Look preview")).toBeTruthy()
    })

    it("does nothing when the pointer leaves before the delay", async () => {
      const tile = lookTile("Bold sans")
      pointer(tile, "pointerover", { relatedTarget: null })
      pointer(tile, "pointerout", { relatedTarget: document.body })
      await wait(HOVER_DELAY_MS + 50)
      expect(themeUi.get().hover).toBeNull()
    })

    it("ends the preview when the Looks drawer closes under the pointer", async () => {
      const tile = lookTile("Parchment")
      pointer(tile, "pointerover", { relatedTarget: null })
      await wait(HOVER_DELAY_MS + 50)
      expect(themeUi.get().hover).not.toBeNull()
      // The tile unmounts, so no pointerout ever arrives.
      click(get("button", "Text"))
      expect(themeUi.get().hover).toBeNull()
    })
  })

  it("lists the church's own themes under Your themes", () => {
    act(() =>
      useBroadcastStore.setState({
        themes: [
          ...BUILTIN_THEMES,
          { ...BUILTIN_THEMES[1], id: "own-1", name: "Sunday night", builtin: false },
        ],
      }),
    )
    const looks = get("region", "Looks").textContent ?? ""
    expect(looks).toContain("Your themes")
    expect(looks).not.toContain("Made for")
    expect(lookTile("Sunday night")).toBeTruthy()
  })

  describe("play transition", () => {
    const reduce = (on: boolean) => {
      window.matchMedia = ((q: string) => ({
        matches: on && q.includes("reduce"),
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      })) as unknown as typeof window.matchMedia
    }
    afterEach(() => {
      reduce(false)
      useSettingsStore.setState({ defaultTransition: { ...DEFAULT_SLOW, durationMs: 400 } })
    })
    const DEFAULT_SLOW = {
      type: "fade",
      durationMs: 1000,
      easing: "ease-in-out",
      direction: "up",
    } as const

    it("runs the output's transition from black on the stage, then gets out of the way", async () => {
      useSettingsStore.setState({ defaultTransition: DEFAULT_SLOW })
      const before = d()
      click(get("button", "Play transition"))
      const layer = () => document.querySelector<HTMLElement>("[data-testid=play-layer]")
      expect(layer()).toBeTruthy()
      await frames()
      expect(layer()!.hasAttribute("data-on")).toBe(true)
      // A fade waits for black to leave, so nothing of the theme is in yet.
      expect(layer()!.querySelectorAll("canvas")).toHaveLength(0)
      await wait(1100)
      // Then the output's own frames: the background, drawn by the output's
      // renderer, and the words, still held back so they come in after it.
      const canvases = layer()!.querySelectorAll("canvas")
      expect(canvases).toHaveLength(2)
      const [bg, words] = canvases
      const ref = document.createElement("canvas")
      ref.width = bg.width
      ref.height = bg.height
      renderVerse(ref.getContext("2d")!, d(), SAMPLES[0].verse, { scale: 1, layer: "background" })
      expect(diff(pixels(bg), pixels(ref))).toBe(0)
      const wordsLayer = words.parentElement!.parentElement!
      expect(Number(wordsLayer.style.opacity)).toBeLessThan(1)
      // It takes no clicks and leaves the draft alone.
      expect(layer()!.className).toContain("pointer-events-none")
      expect(d()).toBe(before)

      // The theme's own fade: black out, the theme in, the late words and a short hold.
      expect(playLength(d(), false)).toBe(Math.round(d().transition!.durationMs * 2.45) + 700)
      expect(layer()).toBeTruthy()
      await wait(playLength(d(), false) - 1100 + 200)
      expect(layer()).toBeNull()
    })

    it("is short and plain with reduced motion", async () => {
      useSettingsStore.setState({ defaultTransition: DEFAULT_SLOW })
      expect(playLength(d(), true)).toBeLessThan(playLength(d(), false))
      reduce(true)
      click(get("button", "Play transition"))
      await frames()
      expect(document.querySelector("[data-testid=play-layer]")).toBeTruthy()
      await wait(playLength(d(), true) + 100)
      expect(document.querySelector("[data-testid=play-layer]")).toBeNull()
    })

    it("stops on Esc", async () => {
      click(get("button", "Play transition"))
      await frames()
      key(slide(), "Escape")
      expect(document.querySelector("[data-testid=play-layer]")).toBeNull()
      expect(themeUi.get().play).toBeNull()
    })

    it("keeps playing when the studio around it re-renders", async () => {
      click(get("button", "Play transition"))
      await frames()
      click(get("button", "Text"))
      expect(themeUi.get().play).not.toBeNull()
      expect(document.querySelector("[data-testid=play-layer]")).toBeTruthy()
    })
  })

  describe("label", () => {
    it("adds a label that the stage draws exactly as the output does", async () => {
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      expect(d().label?.text).toBe("Series title")
      expect(get("toolbar", "Label tools")).toBeTruthy()
      expect(get("button", "Label")).toBeTruthy()
      await frames()
      const stage = stageCanvas()
      expect(diff(pixels(stage), pixels(outputRender(d(), stage)))).toBe(0)
      // And the label is really drawn.
      expect(
        diff(pixels(stage), pixels(outputRender({ ...d(), label: null }, stage))),
      ).toBeGreaterThan(0)
    })

    it("edits, moves, hides and removes the label", () => {
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      typeInto(get("textbox", "Label text") as HTMLInputElement, "Evening service")
      expect(d().label?.text).toBe("Evening service")
      // Typing is one undo step.
      click(get("button", "Undo"))
      expect(d().label?.text).toBe("Series title")

      const x = d().label!.x
      const past = themeUi.get().past.length
      drag(get("button", "Label"), 60, 0)
      expect(d().label!.x).toBeGreaterThan(x)
      expect(themeUi.get().past.length).toBe(past + 1)

      click(get("button", "Layers"))
      click(get("button", "Hide Series title"))
      expect(d().layers?.label?.hidden).toBe(true)

      act(() => themeUi.set({ sel: "label" }))
      key(get("button", "Label"), "Delete")
      expect(d().label).toBeNull()
    })
  })

  describe("photo", () => {
    it("moves inside the frame by double-click and drag, as one undo step", () => {
      const video = useVideo()
      act(() => {
        slide().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
      })
      const mover = get("application", "Move the photo")
      expect(hints()).toContain("Move the photo inside")
      const before = d()
      const past = themeUi.get().past.length

      pointer(mover, "pointerdown", { clientX: 100, clientY: 100 })
      pointer(window, "pointermove", { clientX: 100, clientY: 140 })
      // During the drag only the DOM moves: the draft and the undo stack wait.
      expect(video.style.objectPosition).not.toBe("50% 50%")
      expect(d()).toBe(before)
      expect(themeUi.get().past.length).toBe(past)
      pointer(window, "pointermove", { clientX: 100, clientY: 160 })
      pointer(window, "pointerup", { clientX: 100, clientY: 160 })

      // Dragging down shows more of the top.
      expect(d().background.focus?.y).toBeLessThan(0.5)
      expect(d().background.focus?.x).toBe(0.5)
      expect(themeUi.get().past.length).toBe(past + 1)
      expect(video.style.objectPosition).toBe(
        `50% ${Math.round(d().background.focus!.y * 1000) / 10}%`,
      )

      click(get("button", "Undo"))
      expect(d().background.focus ?? null).toBeNull()

      key(mover, "Escape")
      expect(all("application", "Move the photo")).toHaveLength(0)
    })

    it("puts the photo back when Esc cancels a drag", () => {
      const video = useVideo()
      act(() => {
        slide().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
      })
      const before = d()
      pointer(get("application", "Move the photo"), "pointerdown", { clientX: 100, clientY: 100 })
      pointer(window, "pointermove", { clientX: 100, clientY: 160 })
      expect(video.style.objectPosition).not.toBe("50% 50%")
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))
      })
      expect(video.style.objectPosition).toBe("50% 50%")
      expect(d()).toBe(before)
    })

    it("uses a filter the output draws the same way", () => {
      const video = useVideo()
      pointer(slide(), "pointerdown")
      click(get("button", "Filters"))
      expect(get("complementary", "Filters")).toBeTruthy()
      click(get("button", "Mono"))
      expect(d().background.filter).toEqual({ type: "mono", strength: 100 })
      // The stage video is the output's own video component. A filter puts it
      // in a size container, so it is a new element.
      const filtered = document.querySelector<HTMLVideoElement>("[data-theme-video]")!
      expect(video.isConnected).toBe(false)
      expect(filtered.style.filter).toContain(filterCss("mono", 100))

      const thumb = get("slider", "Strength")
      act(() => thumb.focus())
      key(thumb, "ArrowLeft")
      expect(d().background.filter?.strength).toBe(99)
      // Each key press is one undo step, as on every Studio slider.
      click(get("button", "Undo"))
      expect(d().background.filter?.strength).toBe(100)

      click(get("button", "Original"))
      expect(d().background.filter ?? null).toBeNull()
    })
  })

  it("resizes the logo from a corner, keeping its shape with Shift", async () => {
    picked.image = PHOTO
    click(get("button", "Text"))
    await act(async () => {
      get("button", "Add the logo").click()
      await Promise.resolve()
    })
    expect(themeUi.get().sel).toBe("logo")
    expect(hints()).toContain("Keep its shape")
    const logo = () => d().overlays!.find((o) => o.type === "image" && o.role === "logo")!
    const start = { ...logo() }
    const ratio = start.w / start.h
    const past = themeUi.get().past.length

    drag(document.querySelector("[data-handle=se]")!, 80, 10, { shiftKey: true })
    expect(logo().w).toBeGreaterThan(start.w)
    expect(logo().w / logo().h).toBeCloseTo(ratio, 1)
    // The opposite corner stays put, and it is one undo step.
    expect(logo().x).toBe(start.x)
    expect(logo().y).toBe(start.y)
    expect(themeUi.get().past.length).toBe(past + 1)

    click(get("button", "Undo"))
    drag(document.querySelector("[data-handle=se]")!, 80, 10)
    expect(logo().w / logo().h).not.toBeCloseTo(ratio, 1)
  })

  it("leaves Presentation themes to their designer, loaded on demand", async () => {
    act(() => bs().setDesignerTab("presentation"))
    expect(all("dialog", "Scripture theme studio")).toHaveLength(0)
    // The classic designer is its own chunk, so it arrives a moment later.
    await act(async () => {
      await import("@/components/broadcast/classic-theme-designer")
    })
    await settle()
    expect(get("dialog", "Theme Designer")).toBeTruthy()
  })
})
