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
// The themes file on disk. A test can make a write wait or fail.
const disk = vi.hoisted(() => ({ save: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: disk.save })),
}))

// The file dialogs hand back whatever the test sets here.
const picked = vi.hoisted(() => ({ image: null as string | null, video: null as string | null }))
vi.mock("@/lib/theme-designer-files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/theme-designer-files")>()),
  pickThemeBackgroundImage: vi.fn(() => Promise.resolve(picked.image)),
  pickThemeBackgroundVideo: vi.fn(() => Promise.resolve(picked.video)),
}))

import { invoke } from "@tauri-apps/api/core"
import type { BroadcastTheme, ThemeImageOverlay } from "@/types/broadcast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ThemeDesigner } from "@/components/broadcast/theme-designer"
import { useBroadcastStore } from "@/stores"
import { island } from "@/engine/island"
import { renderVerse } from "@/lib/verse-renderer"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { EMPTY_KIT, useBrandStore } from "@/stores/brand-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { filterCss } from "@/lib/element-look"
import { themeUi, useThemeUi } from "./studio-ui"
import { SAMPLES } from "./samples"
import { STOCK_LOOKS } from "./looks"
import { pickThemeBackgroundImage, pickThemeBackgroundVideo } from "@/lib/theme-designer-files"
import {
  HOVER_DELAY_MS,
  isDirty,
  openTheme,
  placeLogo,
  playLength,
  readCache,
  save,
  setAdjust,
  undo,
} from "./actions"
import { stageImages, tileImages } from "./photo-caches"
import { pass } from "@/test/clock"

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

/** The computer's "reduce motion" setting. The motion library reads it once, then listens. */
const lessMotion = Object.assign(new EventTarget(), { matches: false })
function reduceMotion(on: boolean) {
  lessMotion.matches = on
  lessMotion.dispatchEvent(new Event("change"))
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = SizedObserver as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
  window.matchMedia = ((q: string) =>
    q.includes("reduce")
      ? lessMotion
      : Object.assign(new EventTarget(), { matches: false })) as typeof window.matchMedia
})

let root: Root
let host: HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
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

afterEach(async () => {
  act(() => root.unmount())
  host.remove()
  bs().setDesignerOpen(false)
  bs().clearProgram()
  useOutputStore.setState({ outputOpen: false })
  useBrandStore.setState(EMPTY_KIT)
  // jsdom starts no new frames while one is still due, so one left on this
  // test's clock would stop every animation in the tests after it.
  await pass(100)
  vi.useRealTimers()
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

/** Let `n` animation frames be drawn. */
const frames = (n = 2) => pass(n * 16)

/** Let the readability check run; it waits for changes to settle. */
const settle = () => pass(200)

/** Let a save reach the disk and come back. */
const written = () => pass(0)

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
function useVideo(w = 1440, h = 1080): HTMLVideoElement {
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
  Object.defineProperties(video, { videoWidth: { value: w }, videoHeight: { value: h } })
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

    it("stops marking a worn look when Verse numbers change, and a click puts it back on", () => {
      const parchment = STOCK_LOOKS.find((l) => l.name === "Parchment")!.source
      expect(parchment.verseNumbers.visible).toBe(true)
      click(lookTile("Parchment"))
      click(get("button", "Use this look"))
      expect(lookTile("Parchment").getAttribute("aria-pressed")).toBe("true")

      click(get("button", "Text"))
      click(get("switch", "Verse numbers"))
      expect(d().verseNumbers.visible).toBe(false)

      click(get("button", "Looks"))
      // The draft no longer wears Parchment, so the tile is not marked.
      expect(lookTile("Parchment").getAttribute("aria-pressed")).toBe("false")
      click(lookTile("Parchment"))
      expect(get("toolbar", "Look preview")).toBeTruthy()
      click(get("button", "Use this look"))
      expect(d().verseNumbers.visible).toBe(true)
      expect(lookTile("Parchment").getAttribute("aria-pressed")).toBe("true")
    })

    it("ticks only the look in use while another is tried, and rings only the one being tried", () => {
      const tiles = (mark: string) =>
        all("button", /, /)
          .filter((b) => b.querySelector(mark))
          .map((b) => b.getAttribute("aria-label")!.split(",")[0])
      const ticked = () => tiles("[data-testid=look-check]")
      const ringed = () => tiles(".ring-chalk")
      const pressed = () =>
        all("button", /, /)
          .filter((b) => b.getAttribute("aria-pressed") === "true")
          .map((b) => b.getAttribute("aria-label")!.split(",")[0])
      expect([ticked(), ringed(), pressed()]).toEqual(Array(3).fill(["Classic Dark"]))

      click(lookTile("Parchment"))
      expect(ticked()).toEqual(["Classic Dark"])
      expect(lookTile("Classic Dark").getAttribute("aria-label")).toMatch(/, in use$/)
      expect([ringed(), pressed()]).toEqual(Array(2).fill(["Parchment"]))

      click(get("button", "Use this look"))
      expect([ticked(), ringed(), pressed()]).toEqual(Array(3).fill(["Parchment"]))
      expect(lookTile("Parchment").getAttribute("aria-label")).not.toMatch(/in use$/)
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
      const [inter] = all("option", "Inter Variable")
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

  describe("a pick that arrives after another theme was opened", () => {
    const press = async (button: string, pick: typeof pickThemeBackgroundVideo, file: string) => {
      let arrive!: (file: string) => void
      vi.mocked(pick).mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)))
      await act(async () => get("button", button).click())
      act(() => openTheme(BUILTIN_THEMES[1].id))
      await act(async () => arrive(file))
    }

    it.each([
      ["Video", pickThemeBackgroundVideo, "/library/loop.mp4", "Your video is ready"],
      ["Photo", pickThemeBackgroundImage, PHOTO, "Your photo is ready"],
    ])("%s stays off it, is kept, and says so", async (button, pick, file, says) => {
      act(() => island.reset())
      click(get("button", "Background"))
      await press(button, pick, file)
      expect(d().background).toEqual(BUILTIN_THEMES[1].background)
      expect(isDirty()).toBe(false)
      expect(themeUi.get().uploads[0].src).toBe(file)
      expect(island.get().notice?.title).toBe(says)
      act(() => island.reset())
    })

    it("a logo stays off it", async () => {
      act(() => island.reset())
      click(get("button", "Text"))
      await press("Add the logo", pickThemeBackgroundImage, PHOTO)
      expect(isDirty()).toBe(false)
      expect(island.get().notice?.title).toBe("The logo wasn't added")
      act(() => island.reset())
    })
  })

  describe("a video that arrives after more work on the same theme", () => {
    /** Pick a video, do `meanwhile` while it copies, then let it arrive. */
    const pickWhile = async (meanwhile: () => void | Promise<void>) => {
      let arrive!: (file: string) => void
      vi.mocked(pickThemeBackgroundVideo).mockReturnValueOnce(
        new Promise((resolve) => (arrive = resolve)),
      )
      act(() => island.reset())
      click(get("button", "Background"))
      await act(async () => get("button", "Video").click())
      await meanwhile()
      await act(async () => arrive("/library/loop.mp4"))
    }
    const { songThemeId } = bs()
    afterEach(() =>
      act(() => {
        island.reset()
        useBroadcastStore.setState({ songThemeId, program: null, designerTab: "scripture" })
      }),
    )

    it("lands on the copy a built-in was saved as", async () => {
      await pickWhile(async () => {
        act(() => bs().updateDraft({ name: "Harvest" }))
        click(saveButton())
        await written()
        expect(d().builtin).toBe(false)
      })
      expect(d().name).toBe("Harvest")
      expect(d().background.video?.path).toBe("/library/loop.mp4")
      expect(island.get().notice).toBeNull()
    })

    it("lands on the built-in when that save fails", async () => {
      disk.save.mockImplementationOnce(() => Promise.reject(new Error("No space left on device")))
      await pickWhile(async () => {
        act(() => bs().updateDraft({ name: "Harvest" }))
        click(saveButton())
        await written()
        expect(d().builtin).toBe(true)
      })
      expect(d().background.video?.path).toBe("/library/loop.mp4")
    })

    it("leaves a background chosen since then alone, is kept, and says so", async () => {
      await pickWhile(() => click(get("button", "Gradient Ember")))
      expect(d().background.type).toBe("gradient")
      expect(themeUi.get().uploads[0].src).toBe("/library/loop.mp4")
      expect(island.get().notice?.title).toBe("Your video is ready")
    })

    it("gives way to a photo chosen after it, even when the video is ready first", async () => {
      let choose!: (file: string) => void
      vi.mocked(pickThemeBackgroundImage).mockReturnValueOnce(
        new Promise((resolve) => (choose = resolve)),
      )
      // The video lands while the photo's file window is still open.
      await pickWhile(async () => act(async () => get("button", "Photo").click()))
      expect(d().background.video?.path).toBe("/library/loop.mp4")
      await act(async () => choose(PHOTO))
      expect(d().background.type).toBe("image")
      expect(d().background.image?.url).toBe(PHOTO)
      expect(island.get().notice).toBeNull()
    })

    it("stays behind a photo that was ready before it", async () => {
      picked.image = PHOTO
      await pickWhile(async () => act(async () => get("button", "Photo").click()))
      expect(d().background.type).toBe("image")
      expect(island.get().notice?.title).toBe("Your video is ready")
    })

    it("does not count a photo window that was closed", async () => {
      picked.image = null
      await pickWhile(async () => act(async () => get("button", "Photo").click()))
      expect(d().background.video?.path).toBe("/library/loop.mp4")
    })

    it("stays off the theme once the editor was closed, even when it is open again", async () => {
      await pickWhile(() => {
        click(get("button", "Back"))
        act(() => bs().setDesignerOpen(true))
        expect(d().id).toBe(BUILTIN_THEMES[0].id)
      })
      expect(d().background).toEqual(BUILTIN_THEMES[0].background)
      expect(themeUi.get().uploads[0].src).toBe("/library/loop.mp4")
      expect(island.get().notice?.title).toBe("Your video is ready")
    })

    it.each(["Song", "Presentation", "Sermon summary"])(
      "stays off the theme once the studio moved to %s, even when it is on air",
      async (kind) => {
        act(() => bs().setProgram({ reference: "John 3:16", segments: [{ text: "For God" }] }))
        // One theme can be the default of two kinds, so its id says nothing.
        act(() => useBroadcastStore.setState({ songThemeId: BUILTIN_THEMES[0].id }))
        await pickWhile(() => {
          key(get("button", "Scripture"), "Enter")
          click(get("menuitem", kind))
          expect(bs().designerTab).not.toBe("scripture")
          vi.mocked(invoke).mockClear()
        })
        expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("set_live_output")
        expect(d().background).toEqual(BUILTIN_THEMES[0].background)
        expect(island.get().notice?.title).toBe("Your video is ready")
      },
    )

    it("stays off a theme that was left and opened again, even when it is on air", async () => {
      act(() => bs().setProgram({ reference: "John 3:16", segments: [{ text: "For God" }] }))
      await pickWhile(() => {
        act(() => openTheme(BUILTIN_THEMES[1].id))
        act(() => openTheme(BUILTIN_THEMES[0].id))
        vi.mocked(invoke).mockClear()
      })
      expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("set_live_output")
      expect(d().background).toEqual(BUILTIN_THEMES[0].background)
      expect(island.get().notice?.title).toBe("Your video is ready")
    })

    it("still lands when only the darkness changed", async () => {
      await pickWhile(() => act(() => setAdjust({ darken: 40 })))
      expect(d().background.type).toBe("video")
      expect(d().background.adjust?.darken).toBe(40)
    })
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

  describe("background colour", () => {
    it("draws a gradient tile the way the output draws it", () => {
      click(get("button", "Background"))
      click(get("button", "Gradient Ember"))
      // The tile runs top to bottom, and the canvas turns from the right, so down is 90.
      expect(d().background.type).toBe("gradient")
      expect(d().background.gradient?.angle).toBe(90)
      expect(get("button", "Gradient Ember").getAttribute("aria-pressed")).toBe("true")
      expect(get("button", "Gradient Ember").style.background).toContain("180deg")
      // A radial one is a circle as wide as the slide's longer side.
      expect(get("button", "Gradient Plum").style.background).toContain("circle farthest-side")
    })

    it("still marks a preset picked before the editor, saved with the old angle", () => {
      act(() =>
        bs().updateDraft({
          background: {
            ...d().background,
            type: "gradient",
            gradient: {
              type: "linear",
              angle: 180,
              stops: [
                { color: "#3a1c12", position: 0 },
                { color: "#0d0806", position: 100 },
              ],
            },
          },
        }),
      )
      click(get("button", "Background"))
      expect(get("button", "Gradient Ember").getAttribute("aria-pressed")).toBe("true")
      expect(get("button", "Gradient Slate").getAttribute("aria-pressed")).toBe("false")
    })

    it("makes a gradient of its own, edits it, and goes back to a solid colour", () => {
      act(() =>
        bs().updateDraft({
          background: { ...d().background, type: "solid", color: "#203040", gradient: null },
        }),
      )
      click(get("button", "Background"))
      click(get("button", "Make your own"))
      expect(d().background.type).toBe("gradient")
      expect(get("complementary", "Background")).toBeTruthy()
      expect(get("button", "Background colour").getAttribute("aria-pressed")).toBe("true")
      const made = d().background.gradient!
      expect(made.stops).toHaveLength(2)

      click(get("button", "Reverse"))
      expect(d().background.gradient?.stops.map((x) => x.color)).toEqual(
        [...made.stops].reverse().map((x) => x.color),
      )
      // One undo step takes the reverse back and keeps the gradient.
      click(get("button", "Undo"))
      expect(d().background.gradient?.stops).toEqual(made.stops)

      click(get("button", "Radial"))
      expect(d().background.gradient?.type).toBe("radial")

      click(get("button", "Solid"))
      expect(d().background.type).toBe("solid")
      expect(d().background.color).toBe(made.stops[0].color)
      expect(all("button", "Reverse")).toHaveLength(0)
    })

    it("leaves an angle undone mid-drag as it was when the key comes up", () => {
      act(() =>
        bs().updateDraft({
          background: { ...d().background, type: "solid", color: "#203040", gradient: null },
        }),
      )
      click(get("button", "Background"))
      click(get("button", "Make your own"))
      // Saved here, so the theme is clean before the drag.
      act(() => themeUi.set({ savedDraft: d() }))
      const before = structuredClone(d().background)
      const past = themeUi.get().past.length
      const angle = get("slider", "Angle")
      key(angle, "ArrowRight")
      expect(d().background.gradient?.angle).toBe(before.gradient!.angle + 1)
      click(get("button", "Undo"))
      act(() => {
        angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
      })
      expect(d().background).toEqual(before)
      expect(isDirty()).toBe(false)
      expect(themeUi.get().past).toHaveLength(past)
      // The next change is a step of its own.
      key(angle, "ArrowRight")
      expect(themeUi.get().past).toHaveLength(past + 1)
    })

    it("leaves an angle moved and brought back, then undone, clean when the key comes up", () => {
      act(() =>
        bs().updateDraft({
          background: { ...d().background, type: "solid", color: "#203040", gradient: null },
        }),
      )
      click(get("button", "Background"))
      click(get("button", "Make your own"))
      act(() => themeUi.set({ savedDraft: d() }))
      const angle = get("slider", "Angle")
      key(angle, "ArrowRight")
      key(angle, "ArrowLeft", { repeat: true })
      click(get("button", "Undo"))
      act(() => {
        angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }))
      })
      expect(isDirty()).toBe(false)
    })

    it("takes one undo step for each angle key press", () => {
      act(() =>
        bs().updateDraft({
          background: { ...d().background, type: "solid", color: "#203040", gradient: null },
        }),
      )
      click(get("button", "Background"))
      click(get("button", "Make your own"))
      const angle = get("slider", "Angle")
      const start = themeUi.get().past.length
      for (let i = 0; i < 3; i++) {
        key(angle, "ArrowRight")
        key(angle, "ArrowRight", { repeat: true })
        act(() => {
          angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
        })
      }
      expect(themeUi.get().past.length).toBe(start + 3)
    })

    it("starts a new angle step after the window lost focus with the key down", () => {
      act(() =>
        bs().updateDraft({
          background: { ...d().background, type: "solid", color: "#203040", gradient: null },
        }),
      )
      click(get("button", "Background"))
      click(get("button", "Make your own"))
      const angle = get("slider", "Angle")
      key(angle, "ArrowRight")
      const once = d().background.gradient!.angle
      // The key comes up in another window, so this one never hears it.
      act(() => void window.dispatchEvent(new Event("blur")))
      key(angle, "ArrowRight")
      act(() => {
        angle.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
      })
      expect(d().background.gradient!.angle).not.toBe(once)
      click(get("button", "Undo"))
      expect(d().background.gradient!.angle).toBe(once)
    })

    it("keeps an angle undone mid-drag off the screen when the window loses focus later", async () => {
      act(() =>
        bs().updateDraft({
          background: { ...d().background, type: "solid", color: "#203040", gradient: null },
        }),
      )
      click(get("button", "Background"))
      click(get("button", "Make your own"))
      act(() => themeUi.set({ savedDraft: d() }))
      const before = structuredClone(d().background)
      const angle = get("slider", "Angle")
      key(angle, "ArrowRight")
      // Undo is clicked with the key still down, and the key comes up over it.
      const undoButton = get("button", "Undo")
      pointer(undoButton, "pointerdown")
      pointer(undoButton, "pointerup")
      click(undoButton)
      await pass(0)
      act(() => {
        undoButton.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
        window.dispatchEvent(new Event("blur"))
      })
      expect(d().background).toEqual(before)
      expect(isDirty()).toBe(false)
    })

    it("keeps a colour drag made after an undone angle when the window loses focus", async () => {
      act(() =>
        bs().updateDraft({
          background: { ...d().background, type: "solid", color: "#203040", gradient: null },
        }),
      )
      click(get("button", "Background"))
      click(get("button", "Make your own"))
      const angle0 = d().background.gradient!.angle
      key(get("slider", "Angle"), "ArrowRight")
      // Undo is clicked with the key still down, and the key comes up over it.
      const undoButton = get("button", "Undo")
      pointer(undoButton, "pointerdown")
      pointer(undoButton, "pointerup")
      click(undoButton)
      await pass(0)
      act(() => {
        undoButton.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
      })
      expect(d().background.gradient!.angle).toBe(angle0)
      // Then a drag on the stop colour, and the operator switches windows.
      const square = get("slider", "Saturation and brightness")
      square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
      pointer(square, "pointerdown", { clientX: 20, clientY: 20 })
      const dragged = structuredClone(d().background)
      act(() => {
        window.dispatchEvent(new Event("blur"))
      })
      expect(d().background).toEqual(dragged)
      expect(d().background.gradient!.angle).toBe(angle0)
    })

    it("leaves a colour undone mid-drag as it was on release", async () => {
      click(get("button", "Background"))
      click(get("button", "More colours"))
      act(() => themeUi.set({ savedDraft: d() }))
      const before = structuredClone(d().background)
      const square = get("slider", "Saturation and brightness")
      square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
      pointer(square, "pointerdown", { clientX: 20, clientY: 20 })
      expect(d().background.color).not.toBe(before.color)
      act(() => undo())
      pointer(square, "pointerup", { clientX: 30, clientY: 30 })
      await pass(0)
      expect(d().background).toEqual(before)
      expect(isDirty()).toBe(false)
    })

    it("offers Edit on the gradient already in use", () => {
      click(get("button", "Background"))
      click(get("button", "Gradient Plum"))
      click(get("button", "Edit"))
      expect(get("complementary", "Background")).toBeTruthy()
      expect(d().background.gradient?.type).toBe("radial")
    })

    it("swaps a photo for a colour, and undo brings the photo back", async () => {
      picked.image = PHOTO
      click(get("button", "Background"))
      await act(async () => {
        get("button", "Photo").click()
        await Promise.resolve()
      })
      act(() => themeUi.set({ sel: "background" }))
      click(get("button", "Background colour"))
      expect(get("complementary", "Background").textContent).toContain(
        "takes the place of the photo",
      )
      click(get("button", "Gradient"))
      expect(d().background.type).toBe("gradient")
      click(get("button", "Undo"))
      expect(d().background.type).toBe("image")
      expect(d().background.image?.url).toBe(PHOTO)
    })
  })

  it("picks any shadow colour from More colours", () => {
    click(get("button", "Verse text"))
    click(get("button", "Effects"))
    click(get("button", "Glow"))
    click(get("button", "More colours"))
    const hex = get("textbox", "Hex colour") as HTMLInputElement
    typeInto(hex, "#12AB34")
    key(hex, "Enter")
    expect(d().textEffect?.color?.toLowerCase()).toBe("#12ab34")
    expect(all("button", /^More colours, now #12ab34$/i)).toHaveLength(1)
    // The same colour again is no change to undo or save.
    const past = themeUi.get().past
    typeInto(hex, "#12AB34")
    key(hex, "Enter")
    expect(themeUi.get().past).toBe(past)
  })

  it("draws the words on every effect's tile, and names the colour it changes", () => {
    click(get("button", "Verse text"))
    click(get("button", "Effects"))
    for (const [effect, colour] of [
      ["Glow", "Glow colour"],
      ["Highlight", "Plate colour"],
      ["Box", "Plate colour"],
    ]) {
      click(get("button", effect))
      expect(get("complementary", "Effects").textContent).toContain(colour)
    }
    const tiles = [...get("group", "Text effect").querySelectorAll("canvas")]
    expect(tiles.length).toBeGreaterThan(5)
    for (const tile of tiles) {
      // White words, on a dark tile that holds nothing else as bright.
      expect(
        pixels(tile)
          .filter((_, i) => i % 4 === 0)
          .some((red) => red > 200),
      ).toBe(true)
    }
  })

  describe("readability", () => {
    it("says easy to read on the dark default", async () => {
      await settle()
      expect(get("status", "Easy to read · John 3:16")).toBeTruthy()
    })

    it("ends a colour drag the picker closed under, so the next change is its own step", async () => {
      click(get("button", "Background"))
      click(get("button", "More colours"))
      const square = () => get("slider", "Saturation and brightness")
      const rect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
      square().getBoundingClientRect = rect
      // A whole drag on the square is one step.
      const start = themeUi.get().past.length
      pointer(square(), "pointerdown", { clientX: 20, clientY: 20 })
      pointer(square(), "pointerup", { clientX: 30, clientY: 30 })
      await pass(0)
      expect(themeUi.get().past.length).toBe(start + 1)
      // Hold on the square, Esc closes the picker, and the release lands elsewhere.
      pointer(square(), "pointerdown", { clientX: 60, clientY: 40 })
      square().hasPointerCapture = () => true
      pointer(square(), "pointermove", { clientX: 70, clientY: 45 })
      expect(themeUi.get().past.length).toBe(start + 2)
      const held = d().background
      key(square(), "Escape")
      expect(all("slider", "Saturation and brightness")).toHaveLength(0)
      // It lands on something that keeps the release to itself.
      const under = document.createElement("div")
      under.addEventListener("pointerup", (e) => e.stopPropagation())
      document.body.append(under)
      pointer(under, "pointerup", { clientX: 60, clientY: 40 })
      under.remove()
      await pass(0)
      click(get("button", "Undo"))
      expect(d().background).not.toEqual(held)
      expect(themeUi.get().future).toHaveLength(1)
      // The next colour change takes its own step and clears Redo.
      click(get("button", "More colours"))
      key(square(), "ArrowRight")
      expect(themeUi.get().past.length).toBe(start + 2)
      expect(themeUi.get().future).toHaveLength(0)
      expect((get("button", "Redo") as HTMLButtonElement).disabled).toBe(true)
      // A cancelled pointer, such as a touch the system takes, ends the drag too.
      square().getBoundingClientRect = rect
      pointer(square(), "pointerdown", { clientX: 10, clientY: 90 })
      key(square(), "Escape")
      pointer(window, "pointercancel")
      await pass(0)
      click(get("button", "More colours"))
      key(square(), "ArrowLeft")
      expect(themeUi.get().past.length).toBe(start + 4)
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

    it("checks what the output draws when a photo fails to load", async () => {
      click(get("button", "Background"))
      click(get("button", "Colour #ffffff"))
      await settle()
      expect(get("status", /^Hard to read · John 3:16/)).toBeTruthy()
      // The file is not a picture. It loads for a while, then finishes with no
      // size, as a browser does.
      const broken = "data:image/png;base64,bm90IGEgcGljdHVyZQ=="
      const loading: HTMLImageElement[] = []
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!
      const spy = vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function (
        this: HTMLImageElement,
        url: string,
      ) {
        src.set!.call(this, url)
        if (url === broken) loading.push(this)
      })
      picked.image = broken
      await act(async () => {
        get("button", "Photo").click()
        await Promise.resolve()
      })
      await settle()
      spy.mockRestore()
      expect(d().background.type).toBe("image")
      // While it loads, the check waits rather than judge a black frame.
      expect(get("status", /^Hard to read · John 3:16/)).toBeTruthy()
      expect(loading.length).toBeGreaterThan(0)
      // It fails. The output draws its plain fallback, which is dark under
      // white words, so the line must say so.
      act(() => {
        for (const img of loading) {
          Object.defineProperty(img, "complete", { value: true })
          img.dispatchEvent(new Event("error"))
        }
      })
      await settle()
      expect(get("status", "Easy to read · John 3:16")).toBeTruthy()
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

  it("saves a builtin as a new theme through the store", async () => {
    click(get("button", "Text"))
    click(get("button", "Smaller"))
    expect(get("status", /Unsaved changes/)).toBeTruthy()
    click(saveButton())
    await written()

    const saved = bs().themes.find((t) => !t.builtin)!
    expect(saved).toBeTruthy()
    expect(saved.reference.fontSize).toBe(d().reference.fontSize)
    expect(bs().scriptureThemeId).toBe(saved.id)
    expect(bs().editingThemeId).toBe(saved.id)
    expect(get("status", /All changes saved/)).toBeTruthy()
  })

  it("saves once on Ctrl+S, and not again while that save is out", async () => {
    // Nothing changed on Classic Dark: no copy, no write.
    disk.save.mockClear()
    key(slide(), "s", { ctrlKey: true })
    await written()
    expect(bs().themes).toEqual(BUILTIN_THEMES)
    expect(disk.save).not.toHaveBeenCalled()

    click(get("button", "Text"))
    click(get("button", "Smaller"))
    let land: () => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((r) => (land = r)))
    key(slide(), "s", { ctrlKey: true })
    await written()
    key(slide(), "s", { ctrlKey: true })
    await written()
    expect(disk.save).toHaveBeenCalledTimes(1)
    expect(bs().themes.filter((t) => !t.builtin)).toHaveLength(1)
    await act(async () => land())
    await written()
    expect(get("status", /All changes saved/)).toBeTruthy()
    expect(disk.save).toHaveBeenCalledTimes(1)
  })

  it("says saved only once the theme is on disk, and says so when the write fails", async () => {
    click(get("button", "Text"))
    click(get("button", "Same as verse"))
    // The write is slow: the top bar says Saving, not saved.
    let land: () => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((r) => (land = r)))
    click(saveButton())
    await written()
    expect(get("status", /^Saving$/)).toBeTruthy()
    expect(document.body.textContent).not.toContain("All changes saved")
    await act(async () => land())
    await written()
    expect(get("status", /All changes saved/)).toBeTruthy()

    // The disk refuses the next write. The changes stay unsaved and the bar says so.
    click(get("button", "Smaller"))
    disk.save.mockImplementationOnce(() => Promise.reject(new Error("No space left on device")))
    click(saveButton())
    await written()
    expect(get("status", /Not saved/)).toBeTruthy()
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false)

    // Leaving with Save and leave on a failed write keeps the Studio open.
    disk.save.mockImplementationOnce(() => Promise.reject(new Error("No space left on device")))
    click(get("button", "Back"))
    click(get("button", "Save and leave"))
    await written()
    expect(bs().isDesignerOpen).toBe(true)
    expect(get("status", /Not saved/)).toBeTruthy()

    // A save that lands clears it.
    click(saveButton())
    await written()
    expect(get("status", /All changes saved/)).toBeTruthy()
  })

  it("Don't save after a failed save puts the themes and the default back", async () => {
    const before = { s: bs().scriptureThemeId, so: bs().songThemeId }
    click(get("button", "Text"))
    click(get("button", "Same as verse"))
    disk.save.mockImplementationOnce(() => Promise.reject(new Error("No space left on device")))
    click(saveButton())
    await written()
    expect(get("status", /Not saved/)).toBeTruthy()
    expect(bs().themes).toEqual(BUILTIN_THEMES)
    expect(bs().scriptureThemeId).toBe(before.s)
    expect(bs().songThemeId).toBe(before.so)
    click(get("button", "Back"))
    click(get("button", "Don't save"))
    expect(bs().isDesignerOpen).toBe(false)
    expect(bs().themes).toEqual(BUILTIN_THEMES)
    expect(bs().scriptureThemeId).toBe(before.s)
  })

  describe("a save that settles after another theme was opened", () => {
    /** Start a save of the open built-in that the test settles later. */
    function saveOut() {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      let settle: (fail: boolean) => void = () => {}
      disk.save.mockImplementationOnce(
        () =>
          new Promise<void>(
            (resolve, reject) =>
              (settle = (fail) =>
                fail ? reject(new Error("No space left on device")) : resolve()),
          ),
      )
      click(saveButton())
      return (fail: boolean) => act(async () => settle(fail))
    }

    it("a save that lands leaves the other theme with nothing unsaved", async () => {
      const settle = saveOut()
      await written()
      act(() => openTheme(BUILTIN_THEMES[1].id))
      await settle(false)
      await written()
      expect(bs().editingThemeId).toBe(BUILTIN_THEMES[1].id)
      expect(isDirty()).toBe(false)
    })

    it("a save that fails leaves the other theme's look under its own id", async () => {
      const settle = saveOut()
      await written()
      act(() => openTheme(BUILTIN_THEMES[1].id))
      await settle(true)
      await written()
      expect(bs().editingThemeId).toBe(BUILTIN_THEMES[1].id)
      expect(bs().draftTheme?.id).toBe(BUILTIN_THEMES[1].id)
      expect(bs().draftTheme?.name).toBe(BUILTIN_THEMES[1].name)
    })

    it("a save that fails doesn't mark the other theme Not saved", async () => {
      act(() => island.reset())
      const settle = saveOut()
      await written()
      act(() => openTheme(BUILTIN_THEMES[1].id))
      await settle(true)
      await written()
      click(get("button", "Smaller"))
      expect(get("status", /Unsaved changes/)).toBeTruthy()
      // The changes went when the other theme was opened, so the notice doesn't promise them.
      const said = island.get().errors.at(-1)
      expect(said?.title).toBe("Theme not saved")
      expect(said?.detail).not.toContain("still here")
      act(() => island.reset())
    })

    it("a theme opened after a failed save starts out clean", async () => {
      const settle = saveOut()
      await written()
      await settle(true)
      await written()
      expect(get("status", /Not saved/)).toBeTruthy()
      act(() => openTheme(BUILTIN_THEMES[1].id))
      click(get("button", "Smaller"))
      expect(get("status", /Unsaved changes/)).toBeTruthy()
    })

    it("a save that fails puts back only its own theme", async () => {
      const mine: BroadcastTheme = { ...BUILTIN_THEMES[2], id: "mine", builtin: false }
      act(() => bs().saveTheme(mine))
      const settle = saveOut()
      await written()
      act(() => bs().deleteTheme("mine"))
      await settle(true)
      await written()
      // The copy of the built-in is gone, and the delete made while the write was out stays.
      expect(bs().themes).toEqual(BUILTIN_THEMES)
    })
  })

  it("keeps an edit made while the save was out as unsaved, and the next save writes it", async () => {
    click(get("button", "Text"))
    click(get("button", "Same as verse"))
    let land: () => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((r) => (land = r)))
    click(saveButton())
    await written()
    click(get("button", "Smaller"))
    const size = d().reference.fontSize
    await act(async () => land())
    await written()
    expect(get("status", /Unsaved changes/)).toBeTruthy()
    click(saveButton())
    await written()
    expect(
      bs()
        .themes.filter((t) => !t.builtin)
        .map((t) => t.reference.fontSize),
    ).toEqual([size])
    expect(get("status", /All changes saved/)).toBeTruthy()
  })

  it("counts an undo after a save as a change, and saves that too", async () => {
    const size = d().reference.fontSize
    click(get("button", "Text"))
    click(get("button", "Smaller"))
    click(saveButton())
    await written()
    click(get("button", "Undo"))
    expect(get("status", /Unsaved changes/)).toBeTruthy()
    click(saveButton())
    await written()
    expect(
      bs()
        .themes.filter((t) => !t.builtin)
        .map((t) => t.reference.fontSize),
    ).toEqual([size])
    // Redo takes the saved look away again.
    click(get("button", "Redo"))
    expect(get("status", /Unsaved changes/)).toBeTruthy()
  })

  it("stays closed, with the themes as they were, when a save out at Don't save fails", async () => {
    act(() => bs().setProgram({ reference: "John 3:16", segments: [{ text: "For God" }] }))
    click(get("button", "Text"))
    click(get("button", "Same as verse"))
    let refuse: (e: Error) => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((_, no) => (refuse = no)))
    click(saveButton())
    await written()
    click(get("button", "Back"))
    click(get("button", "Don't save"))
    vi.mocked(invoke).mockClear()
    await act(async () => refuse(new Error("No space left on device")))
    await written()
    // The room had the look that was never saved. It goes back with the default.
    const sent = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "set_live_output")
    expect(
      sent.map(([, a]) => (a as { payload: { theme: BroadcastTheme } }).payload.theme.id),
    ).toEqual([BUILTIN_THEMES[0].id])
    expect(bs().isDesignerOpen).toBe(false)
    expect(bs().themes).toEqual(BUILTIN_THEMES)
    expect(bs().scriptureThemeId).toBe(BUILTIN_THEMES[0].id)
    act(() => bs().setDesignerOpen(true))
    expect(d()).toEqual({ ...BUILTIN_THEMES[0], updatedAt: d().updatedAt })
    expect(get("status", /All changes saved/)).toBeTruthy()
    act(() => island.reset())
  })

  it("leaves on Save and leave once the save already out lands, with no second write", async () => {
    click(get("button", "Text"))
    click(get("button", "Smaller"))
    let land: () => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((r) => (land = r)))
    disk.save.mockClear()
    click(saveButton())
    await written()
    click(get("button", "Back"))
    click(get("button", "Save and leave"))
    await written()
    expect(bs().isDesignerOpen).toBe(true)
    await act(async () => land())
    await written()
    expect(bs().isDesignerOpen).toBe(false)
    expect(disk.save).toHaveBeenCalledTimes(1)
  })

  it("leaves on Save and leave with a change made while a save is out", async () => {
    click(get("button", "Text"))
    click(get("button", "Same as verse"))
    let land: () => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((r) => (land = r)))
    disk.save.mockClear()
    click(saveButton())
    await written()
    // One more change while the write is out.
    click(get("button", "Smaller"))
    const size = d().reference.fontSize
    click(get("button", "Back"))
    click(get("button", "Save and leave"))
    await written()
    // It waits for the write already out rather than start a second one beside it.
    expect(bs().isDesignerOpen).toBe(true)
    expect(disk.save).toHaveBeenCalledTimes(1)
    await act(async () => land())
    await written()
    // Then it saves the later change too, and leaves.
    expect(bs().isDesignerOpen).toBe(false)
    expect(disk.save).toHaveBeenCalledTimes(2)
    expect(bs().themes.find((t) => !t.builtin)!.reference.fontSize).toBe(size)
  })

  it("leaves on Save and leave when the write already out landed first", async () => {
    click(get("button", "Text"))
    click(get("button", "Smaller"))
    let land: () => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((r) => (land = r)))
    click(saveButton())
    await written()
    // Back while the write is out: the draft still counts as unsaved.
    click(get("button", "Back"))
    expect(get("alertdialog", /Save changes/)).toBeTruthy()
    await act(async () => land())
    await written()
    disk.save.mockClear()
    click(get("button", "Save and leave"))
    await written()
    expect(bs().isDesignerOpen).toBe(false)
    expect(disk.save).not.toHaveBeenCalled()
  })

  it("keeps the Studio open on Save and leave when the write out fails", async () => {
    click(get("button", "Text"))
    click(get("button", "Same as verse"))
    let fail: (e: Error) => void = () => {}
    disk.save.mockImplementationOnce(() => new Promise<void>((_, r) => (fail = r)))
    click(saveButton())
    await written()
    click(get("button", "Back"))
    await act(async () => fail(new Error("No space left on device")))
    await written()
    disk.save.mockImplementationOnce(() => Promise.reject(new Error("No space left on device")))
    click(get("button", "Save and leave"))
    await written()
    expect(bs().isDesignerOpen).toBe(true)
    expect(get("status", /Not saved/)).toBeTruthy()
  })

  it.each(["Scripture", "Presentation"])("lets go of its photos when %s closes", async (kind) => {
    themeUi.set({ uploads: [] })
    const pick = async (url: string) => {
      picked.image = url
      const replace = () => all("button", "Replace photo")[0] ?? all("button", "Photo")[0]
      if (!replace()) click(get("button", "Background"))
      await act(async () => {
        replace().click()
        await Promise.resolve()
      })
      await settle()
    }
    const OLD = PHOTO
    const KEPT = PHOTO + "#kept"
    await pick(KEPT)
    click(saveButton())
    await written()
    // Try a photo, then replace it. Neither is saved.
    await pick(OLD)
    await pick(PHOTO + "#another")
    const { uploads } = themeUi.get()
    themeUi.set({ uploads: [{ kind: "video", src: "/library/loop.mp4" }, ...uploads] })
    // The tile cache fills as tiles draw. Put a photo in it as they would.
    tileImages.set(KEPT, new Image())
    const caches = [stageImages, tileImages, readCache]
    for (const cache of caches) expect(cache.has(KEPT)).toBe(true)

    if (kind !== "Scripture") {
      key(get("button", /^Scripture$/), "Enter")
      click(get("menuitem", kind))
      click(get("button", "Don't save"))
    }
    click(get("button", "Back"))
    if (kind === "Scripture") click(get("button", "Don't save"))
    expect(bs().isDesignerOpen).toBe(false)
    for (const cache of caches) expect(cache.size).toBe(0)
    expect(themeUi.get().past).toEqual([])
    // What costs nothing to keep stays on offer: a video's path, and a photo a saved theme holds.
    expect(themeUi.get().uploads.map((u) => u.src)).toEqual(["/library/loop.mp4", KEPT])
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
      expect(full.className).toContain("@max-[896px]/stage:hidden")
      expect(short.textContent).toBe("Psalm 23")
      expect(short.className).toContain("@max-[896px]/stage:inline")
      expect(chips.firstElementChild!.className).toContain("@max-[896px]/stage:hidden")
      // Narrower still, the play button keeps only its icon and its name.
      expect(play.querySelector("span")!.className).toContain("@max-[640px]/stage:sr-only")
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
      await pass(HOVER_DELAY_MS + 50)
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
      await pass(HOVER_DELAY_MS + 50)
      expect(themeUi.get().hover).not.toBeNull()
      click(tile)
      expect(themeUi.get().hover).toBeNull()
      expect(get("toolbar", "Look preview")).toBeTruthy()
    })

    it("does nothing when the pointer leaves before the delay", async () => {
      const tile = lookTile("Bold sans")
      pointer(tile, "pointerover", { relatedTarget: null })
      pointer(tile, "pointerout", { relatedTarget: document.body })
      await pass(HOVER_DELAY_MS + 50)
      expect(themeUi.get().hover).toBeNull()
    })

    it("ends the preview when the Looks drawer closes under the pointer", async () => {
      const tile = lookTile("Parchment")
      pointer(tile, "pointerover", { relatedTarget: null })
      await pass(HOVER_DELAY_MS + 50)
      expect(themeUi.get().hover).not.toBeNull()
      // The tile unmounts, so no pointerout ever arrives.
      click(get("button", "Text"))
      expect(themeUi.get().hover).toBeNull()
    })
  })

  it("says edits show live while the theme on air is the one being edited", () => {
    const marker = () => document.querySelector('[data-testid="on-screen-now"]')
    // Nothing is on the output, so the edits reach no one.
    expect(marker()).toBeNull()
    const kind = bs().programKind ?? "scripture"
    useOutputStore.setState({ outputOpen: true })
    act(() =>
      useBroadcastStore.setState({
        programKind: kind,
        programCountdown: { label: "x", endsAt: Date.now() + 1000 } as never,
      }),
    )
    expect(marker()?.textContent).toContain("On screen now: edits show live")
    // Another theme is the default for what is on air, so this one is not on screen.
    act(() => useBroadcastStore.setState({ scriptureThemeId: "other", songThemeId: "other" }))
    expect(marker()).toBeNull()
    act(() => useBroadcastStore.setState({ programCountdown: null }))
    expect(marker()).toBeNull()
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

  it("cuts a long theme name short on its tile, so the tile keeps its column", () => {
    const long = "EveningServiceSundayMorningWorshipCommunionSpecialEdition"
    act(() =>
      useBroadcastStore.setState({
        themes: [
          ...BUILTIN_THEMES,
          { ...BUILTIN_THEMES[1], id: "own-1", name: long, builtin: false },
        ],
      }),
    )
    const tile = lookTile(long)
    const name = tile.querySelector<HTMLElement>("[data-tile-name]")!
    expect(name.title).toBe(long)
    // jsdom does no layout. Chrome at 1024x600 checks the widths.
    expect(name.className).toMatch(/\btruncate\b/)
    expect(tile.className).toMatch(/\bmin-w-0\b/)
    // Your own theme's tile sits in a box with its menu. That box can shrink too.
    expect(tile.parentElement!.className).toMatch(/\bmin-w-0\b/)
    // There the tile is a plain button in a block, so it must fill the box.
    expect(tile.className).toMatch(/\bw-full\b/)
  })

  describe("play transition", () => {
    afterEach(() => {
      reduceMotion(false)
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
      await pass(1100)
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
      await pass(playLength(d(), false) - 1100 + 200)
      expect(layer()).toBeNull()
    })

    it("is short and plain with reduced motion", async () => {
      useSettingsStore.setState({ defaultTransition: DEFAULT_SLOW })
      expect(playLength(d(), true)).toBeLessThan(playLength(d(), false))
      reduceMotion(true)
      click(get("button", "Play transition"))
      await frames()
      expect(document.querySelector("[data-testid=play-layer]")).toBeTruthy()
      await pass(playLength(d(), true) + 100)
      expect(document.querySelector("[data-testid=play-layer]")).toBeNull()
    })

    it("stops on Esc", async () => {
      click(get("button", "Play transition"))
      await frames()
      key(slide(), "Escape")
      expect(document.querySelector("[data-testid=play-layer]")).toBeNull()
      expect(themeUi.get().play).toBeNull()
    })

    it("plays to its end when it was stopped early and pressed again", async () => {
      const length = playLength(d(), false)
      click(get("button", "Play transition"))
      await pass(length / 2)
      key(slide(), "Escape")
      click(get("button", "Play transition"))
      await pass(length * 0.75)
      expect(themeUi.get().play).not.toBeNull()
      await pass(length / 2)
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

    it("nudges the label with the arrows, ten times as far with Shift", () => {
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      const { x, y } = d().label!
      const box = get("button", "Label")
      key(box, "ArrowRight")
      key(box, "ArrowUp", { shiftKey: true })
      expect(d().label).toMatchObject({ x: x + 1, y: y - 10 })
      click(get("button", "Undo"))
      expect(d().label).toMatchObject({ x: x + 1, y })
    })

    it("keeps Redo when the label text box only takes focus, and steps on the first change", () => {
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      click(get("button", "Undo"))
      click(get("button", "Redo"))
      typeInto(get("textbox", "Label text") as HTMLInputElement, "Evening service")
      click(get("button", "Undo"))
      const { past, future } = themeUi.get()
      expect(future).toHaveLength(1)
      const box = get("textbox", "Label text") as HTMLInputElement
      act(() => box.blur())
      act(() => box.focus())
      expect(themeUi.get().past.length).toBe(past.length)
      expect(themeUi.get().future).toHaveLength(1)
      expect((get("button", "Redo") as HTMLButtonElement).disabled).toBe(false)
      // Typing takes one step for the whole edit, and that clears Redo.
      typeInto(box, "Morning")
      typeInto(box, "Morning service")
      expect(themeUi.get().past.length).toBe(past.length + 1)
      expect(themeUi.get().future).toHaveLength(0)
      expect(d().label?.text).toBe("Morning service")
      click(get("button", "Undo"))
      expect(d().label?.text).toBe("Series title")
      // Undo while the box keeps focus: the next keystroke is a new step.
      typeInto(box, "Vespers")
      expect(themeUi.get().past.length).toBe(past.length + 1)
      expect(themeUi.get().future).toHaveLength(0)
      click(get("button", "Undo"))
      expect(d().label?.text).toBe("Series title")
      // Undo back to a keystroke's own draft: the next keystroke still steps,
      // so Redo can't bring back the size and drop the new letter.
      typeInto(box, "abc")
      const size = d().label!.fontSize
      click(get("button", "Bigger label size"))
      expect(d().label?.fontSize).toBeGreaterThan(size)
      click(get("button", "Undo"))
      expect(d().label).toMatchObject({ text: "abc", fontSize: size })
      typeInto(box, "abcd")
      expect(themeUi.get().future).toHaveLength(0)
      expect((get("button", "Redo") as HTMLButtonElement).disabled).toBe(true)
      click(get("button", "Undo"))
      expect(d().label).toMatchObject({ text: "abc", fontSize: size })
      // Redo back to a keystroke's draft starts a new run too.
      click(get("button", "Undo"))
      click(get("button", "Redo"))
      expect(d().label?.text).toBe("abc")
      typeInto(box, "abcx")
      click(get("button", "Undo"))
      expect(d().label?.text).toBe("abc")
      // A rename or a save puts in a new draft with no step: typing after it
      // is a new run, so Undo goes back to the words it kept.
      typeInto(box, "abc!")
      act(() => bs().updateDraft({ name: "Evening look" }))
      typeInto(box, "abc!?")
      click(get("button", "Undo"))
      expect(d().label?.text).toBe("abc!")
      expect(d().name).toBe("Evening look")
    })

    it("ends a typing run on a save of your own theme, which keeps the draft", async () => {
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      click(saveButton())
      await written()
      expect(d().builtin).toBe(false)
      const box = get("textbox", "Label text") as HTMLInputElement
      typeInto(box, "Easter")
      const before = d()
      click(saveButton())
      await written()
      // Saving your own theme puts in no new draft and takes no step.
      expect(d()).toBe(before)
      expect(get("status", /All changes saved/)).toBeTruthy()
      typeInto(box, "Easter 2026")
      click(get("button", "Undo"))
      expect(d().label?.text).toBe("Easter")
      click(get("button", "Undo"))
      expect(d().label?.text).toBe("Series title")
    })
  })

  describe("photo", () => {
    it("moves inside the frame by double-click and drag, as one undo step", () => {
      const video = useVideo()
      act(() => {
        slide().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
      })
      const mover = get("application", "Move the video")
      expect(hints()).toContain("Move the video inside")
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
      expect(all("application", "Move the video")).toHaveLength(0)
    })

    it("shows the photo itself on every filter's tile", () => {
      act(() =>
        bs().updateDraft({
          background: {
            ...d().background,
            type: "image",
            image: { url: PHOTO, fit: "cover", blur: 0, brightness: 100, tint: null },
          },
        }),
      )
      act(() => themeUi.set({ panel: "filters" }))
      const tiles = [...get("group", "Filter").querySelectorAll("button")]
      expect(tiles.length).toBeGreaterThan(3)
      for (const tile of tiles) {
        const shown = [...tile.querySelectorAll("span")].map((s) => s.style.backgroundImage)
        expect(shown.join("")).toContain(PHOTO)
      }
    })

    it("starts a new photo or video centred, wherever the last one was moved to", () => {
      const file = { photo: PHOTO + "#new", video: "/library/new.mp4" }
      act(() =>
        themeUi.set({
          uploads: [
            { kind: "image", src: file.photo },
            { kind: "video", src: file.video },
          ],
        }),
      )
      useVideo()
      click(get("button", "Background"))
      const moved = { x: 0.5, y: 0.2 }
      act(() => bs().updateDraft({ background: { ...d().background, focus: moved } }))
      click(get("button", "Uploaded photo"))
      expect(d().background.image?.url).toBe(file.photo)
      expect(d().background.focus ?? null).toBeNull()

      act(() => bs().updateDraft({ background: { ...d().background, focus: moved } }))
      click(get("button", "Video new.mp4"))
      expect(d().background.video?.path).toBe(file.video)
      expect(d().background.focus ?? null).toBeNull()
    })

    it("calls a video a video in every tool that changes it", () => {
      useVideo()
      click(get("button", "Background"))
      click(get("button", "Adjust video"))
      const panel = get("complementary", "Adjust video")
      expect(get("button", "Reset video")).toBeTruthy()
      expect(panel.textContent).not.toMatch(/photo/i)

      click(get("button", "Filters"))
      expect(get("complementary", "Filters").textContent).toContain("Adjust video sits on top")
      click(get("button", "Background colour"))
      expect(get("complementary", "Background").textContent).toContain("the place of the video")

      key(get("button", "Position"), "Enter")
      expect(all("menuitem", /photo/)).toHaveLength(0)
      expect(get("menuitem", "Centre the video")).toBeTruthy()
    })

    it("takes the video off with Del, as its hint and menu say", () => {
      useVideo()
      pointer(slide(), "pointerdown")
      expect(hints()).toContain("DelRemove video")
      key(slide(), "Delete")
      expect(d().background.type).toBe("solid")
      expect(d().background.video ?? null).toBeNull()
      expect(document.querySelector("[data-theme-video]")).toBeNull()

      click(get("button", "Undo"))
      expect(d().background.video?.path).toBe("/clip.mp4")
      pointer(slide(), "pointerdown")
      key(get("button", "More options"), "Enter")
      click(get("menuitem", /^Remove video/))
      expect(d().background.type).toBe("solid")
    })

    it("moves with the arrows, the way they point, and ten times as far with Shift", () => {
      useVideo()
      act(() => {
        slide().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
      })
      const mover = get("application", "Move the video")
      expect(document.activeElement).toBe(mover)
      const y = () => d().background.focus!.y
      // Down brings the picture down, which shows more of its top.
      key(mover, "ArrowDown")
      expect(y()).toBeCloseTo(0.49)
      key(mover, "ArrowUp", { shiftKey: true })
      expect(y()).toBeCloseTo(0.59)
      key(mover, "ArrowRight")
      expect(d().background.focus!.x).toBeCloseTo(0.49)
      expect(y()).toBeCloseTo(0.59)
      for (let i = 0; i < 6; i++) key(mover, "ArrowUp", { shiftKey: true })
      expect(y()).toBe(1)
    })

    it("follows the pointer on a 4:3 screen, where a wide photo moves sideways", () => {
      useVideo(1920, 1080)
      act(() => themeUi.set({ previewShape: { width: 1440, height: 1080 }, zoom: 0.5 }))
      act(() => {
        slide().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
      })
      const mover = get("application", "Move the video")
      pointer(mover, "pointerdown", { clientX: 100, clientY: 100 })
      pointer(window, "pointermove", { clientX: 124, clientY: 124 })
      pointer(window, "pointerup", { clientX: 124, clientY: 124 })
      // 24 px on the half-size stage is 48 of the 480 the photo has past the frame.
      expect(d().background.focus?.x).toBeCloseTo(0.4)
      expect(d().background.focus?.y).toBe(0.5)
    })

    it("puts the photo back when Esc cancels a drag", () => {
      const video = useVideo()
      act(() => {
        slide().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
      })
      const before = d()
      pointer(get("application", "Move the video"), "pointerdown", { clientX: 100, clientY: 100 })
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

  it("sizes the logo from its bar, keeping its shape", async () => {
    picked.image = PHOTO
    click(get("button", "Text"))
    await act(async () => {
      get("button", "Add the logo").click()
      await Promise.resolve()
    })
    const logo = () => d().overlays!.find((o) => o.type === "image" && o.role === "logo")!
    const start = { ...logo() }
    click(get("button", /^See-through /))
    nudgeSlider("Size", 20)
    expect(logo().w).toBe(start.w + 20)
    expect(logo().h).toBe(Math.round((start.h / start.w) * (start.w + 20)))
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

  it("keeps a locked logo, label and words where they are, by mouse and by key", async () => {
    picked.image = PHOTO
    click(get("button", "Text"))
    click(get("button", "Add a label"))
    await act(async () => {
      get("button", "Add the logo").click()
      await Promise.resolve()
    })
    const logo = d().overlays!.find((o) => o.type === "image" && o.role === "logo")!
    const lock = { locked: true }
    act(() =>
      bs().updateDraft({ layers: { ...d().layers, [logo.id]: lock, label: lock, verse: lock } }),
    )
    const before = d()
    const past = themeUi.get().past

    drag(document.querySelector("[data-handle=se]")!, 80, 40)
    for (const name of ["Logo", "Label", "Verse text"]) {
      drag(get("button", name), 60, 40)
      expect(get("button", name).getAttribute("aria-pressed")).toBe("true")
      key(get("button", name), "ArrowRight")
    }
    await frames()
    expect(d()).toEqual(before)
    expect(themeUi.get().past).toBe(past)
  })

  describe("undo keeps the theme it belongs to", () => {
    const own = () => bs().themes.filter((t) => !t.builtin)

    it("makes one copy of a built-in when undo comes between two saves", async () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      click(saveButton())
      await written()
      expect(own()).toHaveLength(1)
      const copy = own()[0]
      click(get("button", "Undo"))
      // Undo changed the look, not which theme is open.
      expect(d().id).toBe(copy.id)
      expect(d().builtin).toBe(false)
      click(saveButton())
      await written()
      expect(own()).toHaveLength(1)
      expect(own()[0].reference.fontSize).toBe(BUILTIN_THEMES[0].reference.fontSize)
      // Redo keeps it too.
      click(get("button", "Redo"))
      expect(d().id).toBe(copy.id)
    })

    it("keeps a new name through undo", () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      click(get("button", /^Name: .*Rename$/))
      const field = get("textbox", "Name") as HTMLInputElement
      act(() => {
        field.value = "Easter"
      })
      key(field, "Enter")
      expect(d().name).toBe("Easter")
      click(get("button", "Undo"))
      expect(d().name).toBe("Easter")
      expect(d().reference.fontSize).toBe(BUILTIN_THEMES[0].reference.fontSize)
    })

    it("ends a trial on Ctrl+Z and leaves the draft under it alone", () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      const edited = d()
      click(get("button", "Looks"))
      click(lookTile("Parchment"))
      expect(get("toolbar", "Look preview")).toBeTruthy()
      key(slide(), "z", { ctrlKey: true })
      expect(all("toolbar", "Look preview")).toHaveLength(0)
      expect(themeUi.get().trial).toBeNull()
      expect(d()).toBe(edited)
      expect(themeUi.get().past.length).toBeGreaterThan(0)
    })

    it("goes by the letter on the key, so Ctrl+Y redoes on a German keyboard", () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      const edited = d()
      // Y and Z change places on a German keyboard.
      key(slide(), "z", { ctrlKey: true, code: "KeyY" })
      expect(d()).not.toBe(edited)
      key(slide(), "y", { ctrlKey: true, code: "KeyZ" })
      expect(d()).toBe(edited)
    })

    it("puts the undo and redo steps back when Esc cancels a move", async () => {
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      click(get("button", "Smaller"))
      click(get("button", "Undo"))
      const { past, future } = themeUi.get()
      expect(future).toHaveLength(1)
      const before = d()
      const label = slide().querySelector<HTMLElement>('button[aria-label="Label"]')!
      pointer(label, "pointerdown", { clientX: 100, clientY: 100 })
      pointer(window, "pointermove", { clientX: 160, clientY: 100 })
      await frames(1)
      expect(d().label!.x).not.toBe(before.label!.x)
      // One more move waits for the next frame when Esc comes.
      pointer(window, "pointermove", { clientX: 200, clientY: 100 })
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))
      })
      expect(d()).toBe(before)
      // That move is dropped, so the frame leaves the label where it was.
      await frames(1)
      expect(d()).toBe(before)
      expect(themeUi.get().past).toBe(past)
      expect(themeUi.get().future).toBe(future)
      // Redo still has the step Esc would have wiped.
      click(get("button", "Redo"))
      expect(d().reference.fontSize).toBeLessThan(before.reference.fontSize)
    })

    it("puts the steps back when Esc cancels a logo resize", async () => {
      picked.image = PHOTO
      click(get("button", "Text"))
      await act(async () => {
        get("button", "Add the logo").click()
        await Promise.resolve()
      })
      const before = d()
      const { past, future } = themeUi.get()
      const handle = document.querySelector("[data-handle=se]")!
      pointer(handle, "pointerdown", { clientX: 100, clientY: 100 })
      pointer(window, "pointermove", { clientX: 180, clientY: 110 })
      await frames(1)
      expect(d()).not.toBe(before)
      pointer(window, "pointermove", { clientX: 220, clientY: 120 })
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))
      })
      expect(d()).toBe(before)
      await frames(1)
      expect(d()).toBe(before)
      expect(themeUi.get().past).toBe(past)
      expect(themeUi.get().future).toBe(future)
    })
  })

  describe("tried again after a crash", () => {
    /** The crash card takes the studio away, and Try again draws a new one. */
    const again = () => {
      act(() => root.unmount())
      root = createRoot(host)
      act(() =>
        root.render(
          <TooltipProvider>
            <ThemeDesigner />
          </TooltipProvider>,
        ),
      )
    }

    it("still counts the edits it finds as unsaved", () => {
      act(() => bs().updateDraft({ name: "Easter" }))
      again()
      expect(d().name).toBe("Easter")
      expect(isDirty()).toBe(true)
      click(get("button", "Back"))
      expect(themeUi.get().confirm).toBe("leave")
    })

    it("has nothing to save when nothing was edited", () => {
      again()
      expect(isDirty()).toBe(false)
    })
  })

  describe("leave dialog", () => {
    it("saves the draft under a trial on Save and leave", async () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      click(get("button", "Looks"))
      click(lookTile("Parchment"))
      click(get("button", "Back"))
      click(get("button", "Save and leave"))
      await written()
      expect(bs().isDesignerOpen).toBe(false)
      const saved = bs().themes.find((t) => !t.builtin)!
      // The draft is saved, not the look that was on trial.
      expect(saved.reference.fontSize).toBeLessThan(BUILTIN_THEMES[0].reference.fontSize)
      expect(saved.background).toEqual(BUILTIN_THEMES[0].background)
    })

    it("is modal: focus stays in it and the studio behind is hidden", () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      click(get("button", "Back"))
      const dialog = get("alertdialog", /Save changes/)
      expect(dialog.getAttribute("aria-modal")).toBe("true")
      expect(document.activeElement).toBe(get("button", "Save and leave"))
      // The studio is hidden from assistive tech while the question is up.
      expect(studio().closest("[aria-hidden=true]")).not.toBeNull()
      // Tab from the last button comes back to the first.
      key(get("button", "Save and leave"), "Tab")
      expect(document.activeElement).toBe(get("button", "Keep editing"))
      key(get("button", "Keep editing"), "Tab", { shiftKey: true })
      expect(document.activeElement).toBe(get("button", "Save and leave"))
      // Focus can't be moved behind it.
      const back = studio().querySelector<HTMLElement>('button[aria-label="Back"]')!
      act(() => back.focus())
      expect(dialog.contains(document.activeElement)).toBe(true)
    })
  })

  describe("a picked logo that goes", () => {
    beforeEach(async () => {
      picked.image = PHOTO
      click(get("button", "Text"))
      await act(async () => {
        get("button", "Add the logo").click()
        await Promise.resolve()
      })
      expect(themeUi.get().sel).toBe("logo")
    })

    it.each([
      ["Del on the stage", () => key(get("button", "Logo"), "Delete")],
      [
        "Remove in Layers",
        () => {
          click(get("button", "Layers"))
          click(all("button", "Remove logo").find((b) => b.closest("li"))!)
        },
      ],
    ])("is no longer picked after %s", (_, go) => {
      go()
      expect(d().overlays ?? []).toHaveLength(0)
      expect(themeUi.get().sel).toBeNull()
    })

    it("leaves an older theme's other picture alone when Del is pressed again", () => {
      const logo = d().overlays![0] as ThemeImageOverlay
      act(() => bs().updateDraft({ overlays: [logo, { ...logo, id: "old", role: undefined }] }))
      key(get("button", "Logo"), "Delete")
      expect(d().overlays!.map((o) => o.id)).toEqual(["old"])
      expect(themeUi.get().sel).toBeNull()
    })
  })

  it("takes the keys from the button that opened it, so Enter can't reach the desk behind", async () => {
    act(() => bs().setDesignerOpen(false))
    const behind = document.createElement("button")
    document.body.appendChild(behind)
    act(() => behind.focus())
    act(() => bs().setDesignerOpen(true))
    const studio = document.querySelector("[data-studio-root]")!
    expect(studio.contains(document.activeElement)).toBe(true)
    await frames()
    expect(document.activeElement).toBe(slide())
    behind.remove()
  })

  describe("where the keys go when their control closes", () => {
    /** Press a control the way a mouse or the keyboard does: it holds focus first. */
    async function press(el: HTMLElement) {
      act(() => el.focus())
      click(el)
      await frames()
    }

    it.each([
      ["its close button", () => press(get("button", "Close Fonts"))],
      [
        "Esc in it",
        async () => {
          const close = get("button", "Close Fonts")
          act(() => close.focus())
          key(close, "Escape")
          await frames()
        },
      ],
      [
        "Esc in its search",
        async () => {
          const search = get("textbox", "Search fonts")
          act(() => search.focus())
          key(search, "Escape")
          await frames()
        },
      ],
    ])("lands on the slide when the side panel closes from %s", async (_, close) => {
      act(() => themeUi.togglePanel("fonts"))
      expect(get("complementary", "Fonts")).toBeTruthy()
      await close()
      expect(all("complementary", "Fonts")).toHaveLength(0)
      expect(document.activeElement).toBe(slide())
    })

    it("lands on the slide when the library folds away", async () => {
      await press(get("button", "Fold the library away"))
      expect(themeUi.get().drawerOpen).toBe(false)
      expect(document.activeElement).toBe(slide())
    })

    it.each(["Go back", "Use this look"])("lands on the slide after %s", async (name) => {
      click(lookTile("Parchment"))
      await press(get("button", name))
      expect(all("toolbar", "Look preview")).toHaveLength(0)
      expect(document.activeElement).toBe(slide())
    })

    it("lands on the text being edited, so the arrows still nudge it", async () => {
      click(get("button", "Verse text"))
      act(() => themeUi.togglePanel("fonts"))
      await press(get("button", "Close Fonts"))
      const verse = all("button", "Verse text").find((b) => b.closest("[data-pick-stage]"))
      expect(document.activeElement).toBe(verse)
    })

    it("lands on the slide when Edit beside the brand fonts leaves for the brand kit", async () => {
      act(() => useBrandStore.setState({ fonts: { verse: "Geist", reference: null } }))
      act(() => themeUi.togglePanel("fonts"))
      await press(get("button", "Edit"))
      expect(all("complementary", "Fonts")).toHaveLength(0)
      expect(document.activeElement).toBe(slide())
    })

    it.each(["Apply brand kit to this theme", "Remove #d9b38c", "Remove from kit"])(
      "lands on the slide after %s in the brand kit",
      async (name) => {
        act(() => useBrandStore.setState({ colours: ["#d9b38c"], logo: PHOTO }))
        click(get("button", "Brand"))
        await press(get("button", name))
        expect(all("button", name)).toHaveLength(0)
        expect(document.activeElement).toBe(slide())
      },
    )

    it("takes one church colour for a double click, not the next one too", () => {
      act(() => useBrandStore.setState({ colours: ["#d9b38c", "#38d6ff"], logo: null }))
      click(get("button", "Brand"))
      for (const detail of [1, 2]) {
        const press = new MouseEvent("click", { bubbles: true, detail })
        act(() => void all("button", /^Remove #/)[0].dispatchEvent(press))
      }
      expect(useBrandStore.getState().colours).toEqual(["#38d6ff"])
    })

    it("lands on a label just added, so the arrows move it and Delete takes it off", async () => {
      click(get("button", "Text"))
      await press(get("button", "Add a label"))
      const { x } = d().label!
      key(document.activeElement!, "ArrowRight")
      expect(d().label!.x).toBe(x + 1)
      key(document.activeElement!, "Delete")
      expect(d().label).toBeNull()
    })

    it("goes back to the picked label when a drawer tab is pressed with the mouse", async () => {
      click(get("button", "Text"))
      await press(get("button", "Add a label"))
      const tab = get("button", "Background")
      act(() => {
        tab.focus()
        tab.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
      })
      key(document.activeElement!, "Delete")
      expect(d().label).toBeNull()
    })

    it.each([
      ["from a file", "Text", "Add the logo"],
      ["from the brand kit", "Brand", "Put the logo on this theme"],
    ])("lands on a logo just added %s", async (_from, tab, name) => {
      picked.image = PHOTO
      act(() => useBrandStore.setState({ logo: PHOTO }))
      click(get("button", tab))
      await press(get("button", name))
      const { x } = d().overlays!.at(-1)!
      key(document.activeElement!, "ArrowLeft")
      expect(d().overlays!.at(-1)!.x).toBe(x - 1)
    })

    it("lands on the slide once the hard to read line has gone with its button", async () => {
      click(get("button", "Background"))
      click(get("button", "Colour #ffffff"))
      await settle()
      await press(get("button", "Add a shade"))
      await settle()
      expect(all("button", "Add a shade")).toHaveLength(0)
      expect(document.activeElement).toBe(slide())
    })

    it("lands on the slide when the label goes, with the toolbar it was removed from", async () => {
      click(get("button", "Text"))
      await press(get("button", "Add a label"))
      key(get("button", "More options"), "Enter")
      expect(themeUi.get().menuOpen).toBe(true)
      await press(get("menuitem", /^Remove label/))
      expect(d().label).toBeNull()
      expect(document.activeElement).toBe(slide())
      // The menu went with the toolbar, so the hint row stops saying "Esc Close".
      expect(themeUi.get().menuOpen).toBe(false)
    })

    it.each(["Enter", "Escape"])("goes back to the name after %s in its field", async (k) => {
      await press(get("button", /^Name: .*Rename$/))
      key(get("textbox", "Name"), k)
      await frames()
      expect(document.activeElement).toBe(get("button", /^Name: .*Rename$/))
    })

    it("goes back to the button that asked when the answer is to stay", async () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      await press(get("button", "Back"))
      await press(get("button", "Keep editing"))
      expect(document.activeElement).toBe(get("button", "Back"))
    })

    it("goes back to a theme's own menu button when the theme is kept, and to the slide when it goes", async () => {
      const mine = { ...BUILTIN_THEMES[1], id: "own-9", name: "Mine", builtin: false }
      act(() => useBroadcastStore.setState({ themes: [...BUILTIN_THEMES, mine] }))
      const open = () => {
        const dots = get("button", "Mine options")
        act(() => dots.focus())
        key(dots, "Enter")
      }
      open()
      await press(get("menuitem", "Delete theme"))
      await press(get("button", "Keep it"))
      expect(document.activeElement).toBe(get("button", "Mine options"))

      open()
      await press(get("menuitem", "Delete theme"))
      await press(get("button", "Delete theme"))
      expect(all("button", "Mine options")).toHaveLength(0)
      expect(document.activeElement).toBe(slide())
    })

    it("leaves the keys where they are when the control that closed the panel stays", async () => {
      click(get("button", "Verse text"))
      const font = get("button", /^Font: /)
      await press(font)
      await press(font)
      expect(all("complementary", "Fonts")).toHaveLength(0)
      expect(document.activeElement).toBe(font)
    })
  })

  describe("the brand kit on a theme", () => {
    const apply = () => click(get("button", "Apply brand kit to this theme"))

    beforeEach(() => {
      act(() => useBrandStore.setState({ colours: ["#d9b38c"] }))
      click(get("button", "Brand"))
    })

    it("goes on as one step, and its Undo takes it back", () => {
      const before = d().reference.color
      apply()
      expect(d().reference.color).toBe("#d9b38c")
      const [, inTheDrawer] = all("button", "Undo")
      click(inTheDrawer!)
      expect(d().reference.color).toBe(before)
    })

    it("offers the theme's own font only when it isn't one Hark comes with", () => {
      const offered = (font: string) => {
        act(() => bs().updateDraft({ verseText: { ...d().verseText, fontFamily: font } }))
        const row = get("button", /^Verse font: /)
        key(row, "Enter")
        const own = all("menuitemcheckbox", /this theme/).concat(all("menuitem", /this theme/))
        const names = own.map(nameOf)
        if (own[0]) click(own[0])
        else key(document.activeElement!, "Escape")
        return names
      }
      expect(offered("Geist Variable")).toEqual([])
      expect(offered("Papyrus")).toEqual(["Papyrus (this theme)"])
      expect(useBrandStore.getState().fonts.verse).toBe("Papyrus")
    })

    it("ticks the font each kind of words has, and Not set lets it go", () => {
      const fonts = () => useBrandStore.getState().fonts
      /** Opens a font menu, reads what is ticked, and picks `pick`. */
      const choose = (menu: string, pick: string) => {
        key(get("button", new RegExp(`^${menu} font: `)), "Enter")
        const ticked = all("menuitem", /./).filter((m) => m.querySelector('[aria-label="On"]'))
        const names = ticked.map(nameOf)
        click(get("menuitem", pick))
        return names
      }
      expect(choose("Verse", "Barlow Condensed")).toEqual(["Not set"])
      expect(fonts()).toEqual({ verse: "Barlow Condensed", reference: null })
      expect(choose("Reference", "Geist Variable")).toEqual(["Not set"])
      expect(choose("Verse", "Not set")).toEqual(["Barlow Condensed"])
      expect(fonts()).toEqual({ verse: null, reference: "Geist Variable" })
      expect(choose("Verse", "Not set")).toEqual(["Not set"])
    })

    it("puts the kit's logo on the theme, picked, and keeps it there when it leaves the kit", () => {
      act(() => useBrandStore.setState({ logo: PHOTO }))
      const logos = () => (d().overlays ?? []).filter((o) => o.type === "image")
      expect(logos()).toHaveLength(0)
      click(get("button", "Put the logo on this theme"))
      expect(logos()).toMatchObject([{ role: "logo", src: PHOTO }])
      expect(themeUi.get().sel).toBe("logo")
      click(get("button", "Remove from kit"))
      expect(useBrandStore.getState().logo).toBeNull()
      expect(all("button", "Put the logo on this theme")).toHaveLength(0)
      expect(logos()).toHaveLength(1)
    })

    it("offers no Undo when the theme had it already, which would take back something else", () => {
      apply()
      act(() => bs().updateDraft({ name: "Sunday" }))
      act(() => themeUi.set({ brandApplied: false }))
      act(() => island.reset())
      const past = themeUi.get().past
      apply()
      expect(themeUi.get().past).toBe(past)
      expect(themeUi.get().brandApplied).toBe(false)
      expect(island.get().notice?.title).toBe("This theme has your brand kit already")
    })
  })

  describe("the font list by keyboard", () => {
    const options = () => all("option", /./)
    const stops = () => options().filter((o) => o.tabIndex === 0)

    beforeEach(() => {
      act(() => themeUi.togglePanel("fonts"))
    })

    it("has one Tab stop, on the font in use", () => {
      expect(options().length).toBeGreaterThan(3)
      expect(stops()).toHaveLength(1)
      expect(stops()[0].getAttribute("aria-selected")).toBe("true")
    })

    it("moves with the arrows, Home and End, and only Enter or a click picks", () => {
      const font = d().verseText.fontFamily
      const [first, second] = options()
      act(() => first.focus())
      key(first, "ArrowDown")
      expect(document.activeElement).toBe(second)
      expect(stops()).toEqual([second])
      key(second, "End")
      expect(document.activeElement).toBe(options().at(-1))
      key(options().at(-1)!, "Home")
      expect(document.activeElement).toBe(first)
      key(first, "ArrowUp")
      expect(document.activeElement).toBe(first)
      expect(d().verseText.fontFamily).toBe(font)
    })

    it("goes from the search to the list with Down, where Tab would land", () => {
      const search = get("textbox", "Search fonts") as HTMLInputElement
      typeInto(search, "geist")
      act(() => search.focus())
      key(search, "ArrowDown")
      expect(document.activeElement).toBe(options()[0])
    })

    it("keeps a Tab stop when the search leaves out the font in use and the one last reached", () => {
      act(() => stops()[0].focus())
      typeInto(get("textbox", "Search fonts") as HTMLInputElement, "geist")
      expect(options().length).toBeGreaterThan(1)
      expect(options().every((o) => o.getAttribute("aria-selected") === "false")).toBe(true)
      expect(stops()).toEqual([options()[0]])
    })
  })

  describe("picking what is already picked", () => {
    const steps = () => themeUi.get().past.length

    it.each<[string, () => void]>([
      ["the font in use", () => (themeUi.togglePanel("fonts"), undefined)],
      ["the solid colour in use", () => themeUi.openTab("background")],
      ["No background", () => themeUi.openTab("background")],
      ["the gradient in use", () => themeUi.openTab("background")],
    ])("%s takes no undo step and leaves nothing to save", async (what, open) => {
      act(open)
      const pick = () =>
        what === "the font in use"
          ? all("option", "Inter Variable")[0]
          : what === "No background"
            ? get("button", "No background")
            : what === "the gradient in use"
              ? all("button", /^Gradient /)[0]
              : all("button", /^Colour #/)[0]
      click(pick())
      await act(async () => {
        await save()
      })
      const [was, before] = [d(), steps()]
      expect(isDirty()).toBe(false)
      click(pick())
      expect(steps()).toBe(before)
      expect(d()).toBe(was)
      expect(isDirty()).toBe(false)
    })
  })

  describe("where the keys go in Layers", () => {
    const row = (name: string) =>
      [...document.querySelectorAll('ul[aria-label="Layers"] > li')].find((li) =>
        li.textContent?.startsWith(name),
      )!
    const focusRowName = () => document.activeElement?.closest("li")?.textContent

    beforeEach(() => {
      act(() => placeLogo(PHOTO))
      click(get("button", "Layers"))
    })

    it("marks only the row picked on the stage", () => {
      act(() => themeUi.set({ sel: "verse" }))
      const pressed = (name: string) =>
        row(name).querySelector("[aria-pressed]")!.getAttribute("aria-pressed")
      expect([pressed("Verse text"), pressed("Reference")]).toEqual(["true", "false"])
      click(row("Reference").querySelector<HTMLElement>("[aria-pressed]")!)
      expect([pressed("Verse text"), pressed("Reference")]).toEqual(["false", "true"])
    })

    it("lands on the next row after a row is removed", async () => {
      const gone = get("button", "Remove logo")
      act(() => gone.focus())
      click(gone)
      await frames()
      expect(focusRowName()).toContain("Reference")
    })

    it("lands on the row a hidden layer's Show brings back", async () => {
      click(row("Verse text").querySelector<HTMLElement>('[aria-label="Hide Verse text"]')!)
      const show = all("button", "Show Verse text").find((b) => !b.closest("li"))!
      act(() => show.focus())
      click(show)
      await frames()
      expect(d().layers?.verse?.hidden).toBe(false)
      expect(focusRowName()).toContain("Verse text")
    })

    it("shows the ring on the row, though a click moved it there", async () => {
      const focus = vi.spyOn(HTMLElement.prototype, "focus")
      click(get("button", "Remove logo"))
      await frames()
      expect(focus).toHaveBeenLastCalledWith({ focusVisible: true })
      focus.mockRestore()
    })
  })

  describe("your themes", () => {
    const own = { ...BUILTIN_THEMES[1], id: "own-1", name: "Sunday night", builtin: false }
    beforeEach(() => {
      act(() => useBroadcastStore.setState({ themes: [...BUILTIN_THEMES, own] }))
    })
    const menu = (name: string) => key(get("button", `${name} options`), "Enter")

    it("opens one of your themes without making it the default", () => {
      menu("Sunday night")
      click(get("menuitem", "Open in the studio"))
      expect(d().id).toBe("own-1")
      expect(bs().editingThemeId).toBe("own-1")
      expect(bs().scriptureThemeId).toBe(BUILTIN_THEMES[0].id)
      expect(get("status", /All changes saved/)).toBeTruthy()
      expect(studio().textContent).toContain("Not the default")
      expect(themeUi.get().past).toEqual([])
    })

    it("marks the theme Scripture uses, whichever one is open or being tried", () => {
      const marked = () =>
        all("button", /, /)
          .filter((b) => b.textContent?.includes("Default"))
          .map((b) => b.getAttribute("aria-label")!.split(",")[0])
      expect(marked()).toEqual(["Classic Dark"])
      expect(nameOf(lookTile("Classic Dark"))).toContain(", default")

      menu("Sunday night")
      click(get("menuitem", "Open in the studio"))
      click(lookTile("Parchment"))
      expect(marked()).toEqual(["Classic Dark"])
      click(get("button", "Go back"))

      menu("Sunday night")
      click(get("menuitem", "Use for Scripture"))
      expect(marked()).toEqual(["Sunday night"])
      expect(nameOf(lookTile("Classic Dark"))).not.toContain("default")
    })

    it("makes the hymns' theme Scripture's too", () => {
      act(() => bs().setDefaultTheme("song", "own-1"))
      menu("Sunday night")
      click(get("menuitem", "Use for Scripture"))
      expect(bs().scriptureThemeId).toBe("own-1")
    })

    it("asks first when there are unsaved changes", () => {
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      click(get("button", "Looks"))
      menu("Sunday night")
      click(get("menuitem", "Open in the studio"))
      expect(d().id).toBe(BUILTIN_THEMES[0].id)
      click(get("button", "Don't save"))
      expect(d().id).toBe("own-1")
    })

    it("deletes one of your themes after asking, and a default falls back", () => {
      act(() => bs().setDefaultTheme("scripture", "own-1"))
      // Built-in looks have no menu, so they can't be deleted.
      expect(all("button", /options$/).map(nameOf)).toEqual(["Sunday night options"])
      menu("Sunday night")
      expect(document.querySelector('[role="menu"]')!.textContent).not.toContain(
        "Open another theme",
      )
      click(get("menuitem", "Delete theme"))
      const ask = get("alertdialog", /Delete Sunday night/)
      expect(ask.textContent).toContain("Classic Dark takes its place")
      expect(ask.textContent).not.toContain("room")
      click(get("button", "Keep it"))
      expect(bs().themes.some((t) => t.id === "own-1")).toBe(true)

      menu("Sunday night")
      click(get("menuitem", "Delete theme"))
      click(get("button", "Delete theme"))
      expect(bs().themes.some((t) => t.id === "own-1")).toBe(false)
      expect(bs().scriptureThemeId).toBe(BUILTIN_THEMES[0].id)
      expect(all("button", /^Sunday night, /)).toHaveLength(0)
      // The studio stays on the theme it had open.
      expect(d().id).toBe(BUILTIN_THEMES[0].id)
      expect(all("alertdialog", /./)).toHaveLength(0)
    })

    describe("deleting a theme that words on screen may be in", () => {
      const question = () => {
        menu("Sunday night")
        click(get("menuitem", "Delete theme"))
        return get("alertdialog", /Delete Sunday night/).textContent
      }
      const roomChanges = "The room sees this theme now and will change to Classic Dark at once."
      beforeEach(() => {
        act(() => {
          useOutputStore.setState({ outputOpen: true })
          useBroadcastStore.setState({ songThemeId: "own-1" })
          bs().setProgram(
            { reference: "Hymn 108", segments: [{ text: "O happy day" }] },
            null,
            null,
            "song",
          )
        })
      })

      it("says the room changes, and to which theme", () => {
        expect(question()).toContain(roomChanges)
      })

      it("says so for a countdown too, which is drawn in the theme", () => {
        act(() => {
          bs().clearProgram()
          useBroadcastStore.setState({
            scriptureThemeId: "own-1",
            programCountdown: { label: "x", endsAtEpochMs: Date.now() + 1000 } as never,
          })
        })
        expect(question()).toContain(roomChanges)
        act(() => useBroadcastStore.setState({ programCountdown: null }))
      })

      it.each([
        [
          "a verse in another theme is up",
          () => useBroadcastStore.setState({ programKind: "scripture" }),
        ],
        ["nothing is up", () => bs().clearProgram()],
        ["the room screen is off", () => useOutputStore.setState({ outputOpen: false })],
      ])("doesn't say so while %s", (_when, change) => {
        act(() => void change())
        const words = question()
        expect(words).not.toContain("room")
        expect(words).toContain("Classic Dark takes its place")
      })
    })

    it("makes a new theme from the look on show", () => {
      click(get("button", "New theme"))
      const made = bs().themes.filter((t) => !t.builtin && t.id !== "own-1")
      expect(made).toHaveLength(1)
      expect(made[0].name).toBe("New theme")
      expect(d().id).toBe(made[0].id)
      expect(bs().scriptureThemeId).toBe(BUILTIN_THEMES[0].id)
      click(get("button", "New theme"))
      expect(d().name).toBe("New theme 2")
      // They look the same, so the tick says which of them is open.
      expect(lookTile("New theme").getAttribute("aria-pressed")).toBe("false")
      expect(lookTile("New theme 2").getAttribute("aria-pressed")).toBe("true")
    })

    it("puts a theme you made to use from here once it is saved", async () => {
      click(get("button", "New theme"))
      click(get("button", "Text"))
      click(get("button", "Smaller"))
      click(saveButton())
      await vi.waitFor(() => expect(get("status", /All changes saved/)).toBeTruthy())
      expect(studio().textContent).toContain("Not the default")

      click(get("button", "Looks"))
      menu("New theme")
      // It is open already, and it can't be deleted from under itself. The menu says how to.
      expect(all("menuitem", "Open in the studio")).toHaveLength(0)
      expect(get("menuitem", "Delete theme").getAttribute("aria-disabled")).toBe("true")
      expect(document.querySelector('[role="menu"]')!.textContent).toContain(
        "Open another theme to delete this one",
      )
      click(get("menuitem", "Use for Scripture"))
      expect(bs().scriptureThemeId).toBe(d().id)
      expect(studio().textContent).not.toContain("Not the default")
    })
  })

  it("says the readability check does not cover a video, and offers no fix", async () => {
    click(get("button", "Background"))
    click(get("button", "Colour #ffffff"))
    await settle()
    expect(get("status", /^Hard to read/)).toBeTruthy()
    useVideo()
    await settle()
    expect(get("status", "Not checked · The readability check does not cover video")).toBeTruthy()
    expect(all("button", "Darken photo")).toHaveLength(0)
    expect(all("button", /hard to read$/)).toHaveLength(0)
    expect(studio().textContent).not.toContain("hard-to-read")
  })

  it("lists shapes and pictures from older themes in Layers, to hide or remove", () => {
    const base = { x: 10, y: 10, w: 100, h: 100, rotation: 0, opacity: 1, zIndex: 1 }
    act(() =>
      bs().updateDraft({
        overlays: [
          {
            ...base,
            id: "box",
            type: "shape",
            shape: "rect",
            fill: "#ffffff",
            stroke: "#000000",
            strokeWidth: 0,
            radius: 0,
            layer: "behind",
          },
          {
            ...base,
            id: "pic",
            type: "image",
            src: PHOTO,
            fit: "cover",
            layer: "front",
            zIndex: 2,
          },
          {
            ...base,
            id: "logo",
            type: "image",
            role: "logo",
            src: PHOTO,
            fit: "contain",
            layer: "front",
            zIndex: 3,
          },
        ],
      }),
    )
    click(get("button", "Layers"))
    const rows = [...document.querySelectorAll('ul[aria-label="Layers"] > li')].map(
      (li) => li.querySelector("span.truncate")?.textContent,
    )
    // The logo, then the picture in front of the words; the shape behind them, over the shade.
    expect(rows).toEqual([
      "Logo",
      "Picture",
      "Reference",
      "Verse text",
      "Rectangle",
      "Shade",
      "Background",
    ])
    click(get("button", "Hide Rectangle"))
    expect(d().layers?.box?.hidden).toBe(true)
    click(get("button", "Remove Picture"))
    expect(d().overlays!.map((o) => o.id)).toEqual(["box", "logo"])
  })

  describe("render cost", () => {
    /** Wrap the studio in a Profiler and return a counter of its commits. */
    function profile(): { n: number } {
      const count = { n: 0 }
      act(() =>
        root.render(
          <Profiler id="studio" onRender={() => count.n++}>
            <TooltipProvider>
              <ThemeDesigner />
            </TooltipProvider>
          </Profiler>,
        ),
      )
      return count
    }

    /** Press on `el`, make the first move, then count commits over the rest. */
    function commitsOverDrag(el: Element, count: { n: number }): number {
      // Frames run by hand, so each move reaches the store.
      const frame = () => act(() => vi.advanceTimersToNextFrame())
      pointer(el, "pointerdown", { clientX: 100, clientY: 100 })
      // The first move takes the undo step, which turns Undo on. That one renders.
      pointer(window, "pointermove", { clientX: 104, clientY: 102 })
      frame()
      count.n = 0
      for (let i = 2; i <= 6; i++) {
        pointer(window, "pointermove", { clientX: 100 + i * 8, clientY: 100 + i * 2 })
        frame()
      }
      const n = count.n
      pointer(window, "pointerup", { clientX: 148, clientY: 112 })
      frame()
      return n
    }

    it("renders nothing while the words move with Layers, Effects or Looks open", () => {
      const count = profile()
      const words = () => slide().querySelector('button[aria-label="Verse text"]')!
      const before = d()
      // A drawer and a panel never show together, so each gets its own drag.
      click(get("button", "Layers"))
      act(() => themeUi.set({ sel: "verse" }))
      expect(document.querySelector('ul[aria-label="Layers"]')).not.toBeNull()
      expect(commitsOverDrag(words(), count)).toBe(0)
      expect(d()).not.toBe(before)

      act(() => themeUi.set({ sel: "verse", panel: "effects" }))
      expect(get("complementary", "Effects")).toBeTruthy()
      expect(commitsOverDrag(words(), count)).toBe(0)

      act(() => themeUi.set({ panel: null }))
      click(get("button", "Looks"))
      act(() => themeUi.set({ sel: "verse" }))
      expect(get("region", "Looks")).toBeTruthy()
      expect(commitsOverDrag(words(), count)).toBe(0)
    })

    it("renders nothing while the label or logo moves", async () => {
      picked.image = PHOTO
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      await act(async () => {
        get("button", "Add the logo").click()
        await Promise.resolve()
      })
      const count = profile()
      act(() => themeUi.set({ sel: "label" }))
      expect(commitsOverDrag(slide().querySelector('button[aria-label="Label"]')!, count)).toBe(0)
      act(() => themeUi.set({ sel: "logo" }))
      expect(commitsOverDrag(slide().querySelector('button[aria-label="Logo"]')!, count)).toBe(0)
      expect(commitsOverDrag(document.querySelector("[data-handle=se]")!, count)).toBe(0)
    })

    it("does not string every look on each move of the logo", async () => {
      picked.image = PHOTO
      click(get("button", "Text"))
      await act(async () => {
        get("button", "Add the logo").click()
        await Promise.resolve()
      })
      click(get("button", "Looks"))
      act(() => themeUi.set({ sel: "logo" }))
      const logo = slide().querySelector('button[aria-label="Logo"]')!
      pointer(logo, "pointerdown", { clientX: 100, clientY: 100 })
      pointer(window, "pointermove", { clientX: 104, clientY: 102 })
      await frames(1)
      const before = d()
      // Only the app's own strings count. jsdom strings colours as the canvas draws.
      const stringify = JSON.stringify
      let n = 0
      const strings = vi.spyOn(JSON, "stringify").mockImplementation((...a) => {
        // Lines: the message, this mock, the spy, then whoever called it.
        const caller = new Error().stack?.split("\n")[3] ?? ""
        if (!caller.includes("node_modules")) n++
        return stringify(...a)
      })
      for (let i = 2; i <= 6; i++) {
        pointer(window, "pointermove", { clientX: 100 + i * 8, clientY: 100 + i * 2 })
        await frames(1)
      }
      strings.mockRestore()
      pointer(window, "pointerup", { clientX: 148, clientY: 112 })
      expect(d()).not.toBe(before)
      // The logo is not part of a look, so which look the draft wears is not worked out again.
      expect(n).toBe(0)
    })
  })

  describe("live theme drags", () => {
    /** The themes sent to the output since the last clear. */
    function pushes(): BroadcastTheme[] {
      return vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "set_live_output")
        .map(([, args]) => (args as { payload: { theme: BroadcastTheme } }).payload.theme)
    }

    /** Press on `el`, make ten moves inside one frame, wait a frame, move more, let go. */
    async function dragInFrames(el: Element) {
      pointer(el, "pointerdown", { clientX: 100, clientY: 100 })
      for (let i = 1; i <= 10; i++)
        pointer(window, "pointermove", { clientX: 100 + i * 4, clientY: 100 + i })
      // Nothing goes out until the frame, then one push with the last spot.
      expect(pushes()).toHaveLength(0)
      await frames(1)
      expect(pushes()).toHaveLength(1)
      for (let i = 11; i <= 20; i++)
        pointer(window, "pointermove", { clientX: 100 + i * 4, clientY: 100 + i })
      pointer(window, "pointerup", { clientX: 180, clientY: 120 })
      // Letting go writes the last spot at once.
      expect(pushes()).toHaveLength(2)
      expect(pushes()[1]).toBe(d())
      await frames(1)
      expect(pushes()).toHaveLength(2)
    }

    it("sends the edited live theme to the output once a frame while the label or logo moves", async () => {
      picked.image = PHOTO
      click(get("button", "Text"))
      click(get("button", "Add a label"))
      await act(async () => {
        get("button", "Add the logo").click()
        await Promise.resolve()
      })
      // The theme being edited is the one the output uses.
      expect(bs().editingThemeId).toBe(bs().scriptureThemeId)
      const k = themeUi.get().fitScale

      vi.mocked(invoke).mockClear()
      const x = d().label!.x
      await dragInFrames(slide().querySelector('button[aria-label="Label"]')!)
      expect(d().label!.x).toBe(x + Math.round(80 / k))

      const logo = () => d().overlays!.find((o) => o.type === "image" && o.role === "logo")!
      vi.mocked(invoke).mockClear()
      const at = { x: logo().x, y: logo().y }
      act(() => themeUi.set({ sel: "logo" }))
      await dragInFrames(slide().querySelector('button[aria-label="Logo"]')!)
      expect(logo().x).toBe(at.x + Math.round(80 / k))
      expect(logo().y).toBe(at.y + Math.round(20 / k))

      vi.mocked(invoke).mockClear()
      const w = logo().w
      await dragInFrames(document.querySelector("[data-handle=se]")!)
      expect(logo().w).toBeGreaterThan(w)
    })

    it("draws the stage in the frame that moves the words, once, and not again on release", async () => {
      await frames(2)
      const draws = vi.spyOn(stageCanvas(), "getContext")
      // Each frame also lets settled promises run, as a browser does, so a font
      // load that is already done can't hide a second draw.
      const frame = async () => {
        act(() => vi.advanceTimersToNextFrame())
        await act(async () => {})
      }
      try {
        const words = slide().querySelector('button[aria-label="Verse text"]')!
        pointer(words, "pointerdown", { clientX: 100, clientY: 100 })
        pointer(window, "pointermove", { clientX: 140, clientY: 100 })
        expect(draws).not.toHaveBeenCalled()
        // The frame that writes the move draws it too, so the slide keeps up with the pointer.
        await frame()
        expect(draws).toHaveBeenCalledTimes(1)
        // Another move in the next frame draws once more.
        pointer(window, "pointermove", { clientX: 160, clientY: 100 })
        await frame()
        expect(draws).toHaveBeenCalledTimes(2)
        // No second draw waits behind it.
        await frame()
        expect(draws).toHaveBeenCalledTimes(2)
        // Letting go with nothing waiting writes and draws nothing.
        pointer(window, "pointerup", { clientX: 160, clientY: 100 })
        await frame()
        expect(draws).toHaveBeenCalledTimes(2)
      } finally {
        draws.mockRestore()
      }
    })

    it("sends the words to the output once a frame while they move", async () => {
      vi.mocked(invoke).mockClear()
      const x = d().layout.offsetX
      await dragInFrames(slide().querySelector('button[aria-label="Verse text"]')!)
      expect(d().layout.offsetX).toBe(x + Math.round(80 / themeUi.get().fitScale))
    })
  })

  describe("toolbar width", () => {
    it("folds Position and Effects under 1200px, and Align under 648px, into More", () => {
      click(get("button", "Text"))
      act(() => themeUi.set({ sel: "verse" }))
      const wide = document.querySelector("[data-folds=wide]")!
      const mid = document.querySelector("[data-folds=mid]")!
      expect(wide.className).toContain("@min-[1200px]/stage:flex")
      expect(mid.className).toContain("@min-[648px]/stage:flex")
      // Widths measured in Chromium (see toolbars/parts.tsx). The top row has 16px
      // padding each side and 12px gaps. Each fold point leaves room for its row.
      const at = (el: Element) => Number(/@min-\[(\d+)px\]\/stage:flex/.exec(el.className)![1])
      const WIDE_BAR = 855
      const MID_BAR = 557
      const GUIDE_WORDS = 144
      const GUIDE_ICON = 44
      expect(at(wide)).toBeGreaterThanOrEqual(32 + WIDE_BAR + 2 * 12 + 2 * GUIDE_WORDS)
      expect(at(mid)).toBeGreaterThanOrEqual(32 + MID_BAR + 12 + GUIDE_ICON)
      expect(wide.querySelector('[aria-label="Position"]')).not.toBeNull()
      expect(wide.querySelector('[aria-label="Effects"]')).not.toBeNull()
      expect(mid.querySelector('[aria-label="Align left"], [aria-label^="Align"]')).not.toBeNull()
      // Spacing keeps its icon and drops its word when narrow.
      const spacing = get("button", "Spacing")
      expect(spacing.querySelector("svg")).not.toBeNull()
      expect(spacing.querySelector("span")!.className).toContain("hidden")
      // The top row drops its caption and the guide's words under 1200px.
      const row = document.querySelector("[data-testid=stage-top-row]")!
      expect(row.textContent).toContain("Main screen")
      expect(row.querySelector("span")!.className).toMatch(/(^| )hidden( |$)/)

      // jsdom lays nothing out, so every fold reads as folded and More holds them all.
      key(get("button", "More options"), "Enter")
      expect(get("menuitem", "Align")).toBeTruthy()
      expect(get("menuitem", "Position")).toBeTruthy()
      click(get("menuitem", "Effects"))
      expect(get("complementary", "Effects")).toBeTruthy()
    })

    it("moves the words from the folded Position menu", () => {
      act(() => themeUi.set({ sel: "verse" }))
      const before = d().layout
      key(get("button", "More options"), "Enter")
      key(get("menuitem", "Position"), "ArrowRight")
      const items = all("menuitem", /./).filter((el) => el.closest("[data-side]"))
      expect(items.length).toBeGreaterThan(1)
      const top = all("menuitem", /^Top/)[0]
      click(top)
      expect(d().layout).not.toEqual(before)
    })
  })
})

describe("notices in the Theme Studio", () => {
  it("shows a notice inside the Studio, which covers the island, and Dismiss works there", () => {
    act(() => island.reset())
    act(() => island.notify({ tone: "error", title: "Could not save the theme" }))
    const studio = document.querySelector("[data-studio-root]")!
    const slot = studio.querySelector<HTMLElement>('[data-slot="dialog-notices"]')
    expect(slot?.textContent).toContain("Could not save the theme")
    const dismiss = slot?.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')
    act(() => dismiss?.click())
    expect(studio.querySelector('[data-slot="dialog-notices"]')).toBeNull()
    act(() => island.reset())
  })
})
