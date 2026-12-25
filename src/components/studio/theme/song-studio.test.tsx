// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// The hymnal the operator has, for the tests that read one. Empty means no
// hymnal. While `gate` is set, searches wait for it, and `read` can hold up or
// fail the reading of one hymn.
const hymnal = vi.hoisted(() => ({
  songs: [] as Song[],
  gate: null as Promise<void> | null,
  read: null as ((id: number) => Promise<void>) | null,
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: { id?: number; query?: string }) => {
    if (cmd === "list_system_fonts") return Promise.resolve([])
    if (cmd === "list_songs") return Promise.resolve(hymnal.songs)
    if (cmd === "search_songs") {
      const q = (args?.query ?? "").toLowerCase()
      const found = hymnal.songs.filter(
        (s) => String(s.number).startsWith(q) || s.title.toLowerCase().includes(q),
      )
      return (hymnal.gate ?? Promise.resolve()).then(() => found)
    }
    if (cmd === "get_song") {
      const song = hymnal.songs.find((s) => s.id === args?.id) ?? null
      return (hymnal.read?.(args!.id!) ?? Promise.resolve()).then(() => song)
    }
    return Promise.resolve(undefined)
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
// The themes file on disk, so a test can see whether anything was written.
const disk = vi.hoisted(() => ({ save: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: disk.save })),
}))

import type { Song } from "@/types"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ThemeDesigner } from "@/components/broadcast/theme-designer"
import { useBroadcastStore, useSongStore } from "@/stores"
import { island } from "@/engine/island"
import { forgetSongs } from "@/search/data"
import { renderVerse } from "@/lib/verse-renderer"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { songSlides } from "@/stores/schedule-store"
import { themeUi, useThemeUi } from "./studio-ui"
import { SONG_LOOKS } from "./song-looks"
import {
  lookChorusTileTheme,
  lookTileTheme,
  TILE_CHORUS,
  TILE_CHORUS_LINE,
  TILE_LINE,
  TILE_ONE,
} from "./tiles"
import { BUNDLED_FONTS } from "./fonts"
import { colourLuminance, contrastRatio } from "@/lib/readability"
import { HOVER_DELAY_MS, setPhoto, showHymn } from "./actions"
import { pass } from "@/test/clock"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

// Those at 1200 pt get 45 s. The sample hymn splits into many more slides
// there, each with its own thumbnail and readability check.

const bs = () => useBroadcastStore.getState()
const d = () => bs().draftTheme!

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

let root: Root | undefined
let host: HTMLElement

/** Open the designer on the Song tab, the way the Themes button does. */
function open() {
  bs().setDesignerOpen(true)
  host = document.createElement("div")
  document.body.appendChild(host)
  const shown = createRoot(host)
  root = shown
  act(() =>
    shown.render(
      <TooltipProvider>
        <ThemeDesigner />
      </TooltipProvider>,
    ),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  hymnal.songs = []
  hymnal.gate = null
  hymnal.read = null
  forgetSongs()
  island.reset()
  useSongStore.setState({ selectedSong: null, selectedHymnal: "sda" })
  useBroadcastStore.setState({
    themes: [...BUILTIN_THEMES],
    scriptureThemeId: BUILTIN_THEMES[0].id,
    songThemeId: BUILTIN_THEMES[1].id,
    designerTab: "song",
    draftTheme: null,
    editingThemeId: null,
  })
  // A fresh session starts on the sample hymn.
  themeUi.reset(null, "scripture")
})

afterEach(() => {
  // The looks drawer's own tests never open the designer.
  if (root) {
    act(() => root?.unmount())
    host.remove()
    root = undefined
  }
  bs().setDesignerOpen(false)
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
  if (/^H[1-6]$/.test(el.tagName)) return "heading"
  if (el.tagName === "ASIDE") return "complementary"
  if (el.tagName === "INPUT" && (el as HTMLInputElement).type === "text") return "textbox"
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

/** Let async loads and the readability check run. */
const settle = () => pass(200)

const studio = () => get("dialog", "Song theme studio")
const stageCanvas = () =>
  document.querySelector<HTMLCanvasElement>("[data-testid=theme-stage-canvas]")!
const saveButton = () => get("button", "Save for all hymns")
const lookTile = (name: string) => get("button", new RegExp(`^${name}, `))
const slideButtons = () => all("button", /^Slide \d/)
const shownVerse = (): VerseRenderData => {
  const s = themeUi.get()
  return s.samples[s.sample].verse
}
const hymnName = () => document.querySelector("[data-testid=hymn-name]")!.textContent ?? ""
const scope = () => document.querySelector("[data-testid=hymn-scope]")!.textContent ?? ""
const picker = () => document.querySelector<HTMLButtonElement>("[data-testid=hymn-picker]")!
const slideNames = () => slideButtons().map((b) => b.getAttribute("aria-label"))

/** Type into a controlled input the way a person does. */
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function pixels(c: HTMLCanvasElement): Uint8ClampedArray {
  return c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data
}

function diff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Infinity
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
  return n
}

/** Draw a slide with `theme` the way the output does, at the stage's scale. */
function outputRender(
  theme: BroadcastTheme,
  verse: VerseRenderData,
  like: HTMLCanvasElement,
): Uint8ClampedArray {
  const c = document.createElement("canvas")
  c.width = like.width
  c.height = like.height
  renderVerse(c.getContext("2d")!, theme, verse, { scale: themeUi.get().fitScale })
  return pixels(c)
}

const HYMN: Song = {
  id: 7,
  number: 100,
  title: "Great Is Thy Faithfulness",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    { position: 1, label: "Verse 1", kind: "verse", text: "Great is Thy faithfulness" },
    { position: 2, label: "Refrain", kind: "refrain", text: "Great is Thy faithfulness!" },
    { position: 3, label: "Verse 2", kind: "verse", text: "Summer and winter" },
  ],
}

describe("Song theme studio", () => {
  describe("opening", () => {
    beforeEach(open)

    it("opens on the Song default theme with the Song rail", () => {
      expect(studio()).toBeTruthy()
      expect(d().id).toBe(BUILTIN_THEMES[1].id)
      for (const tab of ["Looks", "Layouts", "Sections", "Text", "Background", "Brand", "Layers"])
        expect(get("button", tab)).toBeTruthy()
      expect(stageCanvas()).toBeTruthy()
      expect(saveButton()).toHaveProperty("disabled", true)
      expect(studio().textContent).toContain("Song theme · Saving makes your own copy")
      // The stage draws hymn slides, not verses.
      expect(themeUi.get().mode).toBe("song")
      expect(shownVerse().song).toBeTruthy()
    })

    it("shows the sample hymn when no hymnal can be read, and says it is a sample", async () => {
      await settle()
      expect(hymnName()).toBe("When We All Get to Heaven")
      expect(picker().textContent).toBe("633SampleWhen We All Get to Heaven")
      expect(scope()).toBe("All hymns")
      // One page per slide, the label under each, and the chorus is tagged once.
      expect(slideButtons()).toHaveLength(5)
      expect(slideButtons()[1].textContent).toBe("Chorus2 · Chorus")
      expect(slideButtons()[0].textContent).toBe("1 · Verse 1")
      // The Song strip has no Play. Zoom and Fit stay.
      expect(all("button", /Play transition/)).toHaveLength(0)
      expect(get("button", "Fit")).toBeTruthy()
    })

    it("gives every button in the studio a name", () => {
      for (const tab of ["Looks", "Layouts", "Sections", "Text", "Background", "Brand", "Layers"]) {
        click(get("button", tab))
        const unnamed = [...studio().querySelectorAll("button")].filter((b) => !nameOf(b))
        expect(unnamed.map((b) => `${tab}: ${b.outerHTML.slice(0, 160)}`)).toEqual([])
      }
    })

    it("steps through the slides with the page strip and PgDn, PgUp", () => {
      click(slideButtons()[2])
      expect(themeUi.get().sample).toBe(2)
      expect(slideButtons()[2].getAttribute("aria-pressed")).toBe("true")
      key(stageCanvas(), "PageDown")
      expect(themeUi.get().sample).toBe(3)
      key(stageCanvas(), "PageUp")
      key(stageCanvas(), "PageUp")
      expect(themeUi.get().sample).toBe(1)
      // The header names the text once it is picked.
      expect(scope()).toBe("All hymns")
      act(() => themeUi.set({ sel: "verse" }))
      expect(scope()).toBe("All hymns · Chorus text")
      click(slideButtons()[0])
      expect(scope()).toBe("All hymns · Verse text")
    })
  })

  it("shows the hymn open in the Songs panel", async () => {
    useSongStore.setState({ selectedSong: HYMN })
    open()
    await settle()
    expect(hymnName()).toBe("Great Is Thy Faithfulness")
    expect(picker().textContent).toBe("100Great Is Thy Faithfulness")
    expect(studio().textContent).not.toMatch(/\bSample\b/)
    expect(slideButtons()).toHaveLength(3)
    // A refrain is a chorus.
    expect(slideButtons()[1].textContent).toContain("Chorus")
  })

  it("shows the strip's arrows as soon as a longer hymn is drawn", async () => {
    useSongStore.setState({ selectedSong: HYMN })
    // jsdom lays nothing out: tiles 128 px wide, in 600 px.
    const layout = [
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(600),
      vi
        .spyOn(Element.prototype, "scrollWidth", "get")
        .mockImplementation(() => slideButtons().length * 128),
    ]
    try {
      open()
      await settle()
      expect(slideButtons()).toHaveLength(3)
      const later = document.querySelector<HTMLElement>('[aria-label="Later slides"]')!
      expect(later.hidden).toBe(true)
      act(() => showHymn({ ...HYMN, sections: Array(9).fill(HYMN.sections[0]) }))
      expect(slideButtons()).toHaveLength(9)
      expect(later.hidden).toBe(false)
      act(() => showHymn(HYMN))
      expect(later.hidden).toBe(true)
    } finally {
      layout.forEach((spy) => spy.mockRestore())
    }
  })

  it("keeps the picked slide in view when a drawer takes room from the strip", async () => {
    useSongStore.setState({ selectedSong: HYMN })
    const brought: (string | null)[] = []
    const scrolls = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      brought.push(this.getAttribute("aria-label"))
    })
    try {
      open()
      await settle()
      click(slideButtons()[2])
      brought.length = 0
      resized(document.querySelector("[data-strip-list]")!)
      expect(brought).toEqual([slideButtons()[2].getAttribute("aria-label")])
    } finally {
      scrolls.mockRestore()
    }
  })

  it("greys the strip's arrow at the end it has been scrolled to", async () => {
    useSongStore.setState({ selectedSong: HYMN })
    // jsdom lays nothing out: three tiles of 400 px, in 600 px.
    const layout = [
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(600),
      vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(1200),
    ]
    try {
      open()
      await settle()
      const strip = document.querySelector<HTMLElement>("[data-strip-list]")!
      const greyed = () =>
        ["Earlier slides", "Later slides"].map((n) => get("button", n).matches(":disabled"))
      expect(greyed()).toEqual([true, false])
      const scrollTo = (x: number) => {
        strip.scrollLeft = x
        act(() => void strip.dispatchEvent(new Event("scroll")))
      }
      scrollTo(300)
      expect(greyed()).toEqual([false, false])
      scrollTo(600)
      expect(greyed()).toEqual([false, true])
      scrollTo(0)
      expect(greyed()).toEqual([true, false])
    } finally {
      layout.forEach((spy) => spy.mockRestore())
    }
  })

  it("reads the first hymn of the chosen hymnal when none is open", async () => {
    hymnal.songs = [HYMN]
    open()
    await settle()
    expect(hymnName()).toContain("Great Is Thy Faithfulness")
    expect(themeUi.get().hymn?.sample).toBe(false)
  })

  describe("looks", () => {
    beforeEach(open)

    it("previews a song look on the canvas only, and Go back restores it", async () => {
      const before = d()
      await frames()
      const drawn = pixels(stageCanvas())
      click(lookTile("Night sky"))
      await frames()
      expect(get("toolbar", "Look preview")).toBeTruthy()
      expect(d()).toBe(before)
      expect(diff(pixels(stageCanvas()), drawn)).toBeGreaterThan(0)
      expect(saveButton()).toHaveProperty("disabled", true)
      expect(studio().textContent).toContain("Use or go back first")

      click(get("button", "Go back"))
      await frames()
      expect(all("toolbar", "Look preview")).toHaveLength(0)
      expect(d()).toBe(before)
      expect(diff(pixels(stageCanvas()), drawn)).toBe(0)
      expect(bs().themes).toEqual(BUILTIN_THEMES)
    })

    it("cuts a long look name short in the preview bar and keeps it whole in a tooltip", () => {
      click(lookTile("Night sky"))
      const bar = get("toolbar", "Look preview")
      const name = bar.querySelector<HTMLElement>("[data-look-name]")!
      expect(name.textContent).toBe("Night sky")
      expect(name.title).toBe("Night sky")
      // jsdom does no layout. Chrome at 1024x600 checks the widths.
      expect(name.className).toMatch(/\bmin-w-0\b/)
      expect(name.className).toMatch(/\btruncate\b/)
      expect(name.parentElement!.className).toMatch(/\bmin-w-0\b/)
      // On a narrow stage "Previewing" leaves its room to the name.
      expect(name.previousElementSibling!.className).toContain("@max-[700px]/stage:sr-only")
      expect(bar.className).toMatch(/\bmin-w-0\b/)
      expect(get("group", "See the look on").className).toMatch(/\bshrink-0\b/)
    })

    it("Use this look keeps the look and its chorus, and leaves the layout", () => {
      const night = SONG_LOOKS.find((l) => l.name === "Night sky")!.source
      click(get("button", "Layouts"))
      click(get("button", "Lower third"))
      click(get("button", "Looks"))
      click(lookTile("Night sky"))
      click(get("button", "Use this look"))
      expect(d().background).toEqual(night.background)
      expect(d().song?.chorus?.text.color).toBe("#f2c86b")
      expect(d().song?.layout).toBe("lower-third")
      expect(saveButton()).toHaveProperty("disabled", false)
      // Still nothing saved until Save.
      expect(bs().themes).toEqual(BUILTIN_THEMES)
    })

    it("Esc goes back from a preview, one step at a time", async () => {
      const before = d()
      const tile = lookTile("Paper")
      act(() => tile.focus())
      await pass(HOVER_DELAY_MS + 20)
      click(tile)
      expect(themeUi.get().trial).not.toBeNull()
      key(stageCanvas(), "Escape")
      key(stageCanvas(), "Escape")
      expect(themeUi.get().trial).toBeNull()
      expect(themeUi.get().hover).toBeNull()
      expect(d()).toBe(before)
      // Esc never closes the studio.
      key(stageCanvas(), "Escape")
      expect(studio()).toBeTruthy()
    })
  })

  describe("layouts", () => {
    beforeEach(open)

    const scopeLine = () => document.querySelector("[data-testid=layout-scope]")!.textContent

    it("starts with Include choruses off, so a layout changes verses only", () => {
      click(get("button", "Layouts"))
      const before = songDesignOf(d()).layout
      expect(scopeLine()).toBe("Editing: verses in all hymns")
      expect(get("switch", "Include choruses").getAttribute("aria-checked")).toBe("false")
      expect(get("heading", "Verse layouts")).toBeTruthy()
      expect(studio().textContent).toContain("Title slide keeps its own layout.")
      click(get("button", "Split with title"))
      expect(d().song?.layout).toBe("split-title")
      expect(d().song?.chorusLayout).toBe(before)
      expect(get("button", "Split with title").getAttribute("aria-pressed")).toBe("true")
      // One undo step back to the layout before.
      click(get("button", "Undo"))
      expect(songDesignOf(d()).layout).not.toBe("split-title")
    })

    it("says which layout the choruses keep, while they keep one", () => {
      click(get("button", "Layouts"))
      click(get("button", "Two columns"))
      expect(studio().textContent).toContain("Choruses keep Centred.")
      click(get("switch", "Include choruses"))
      expect(studio().textContent).not.toContain("Choruses keep")
    })

    it("turns Include choruses on and off again, and choruses follow while on", () => {
      click(get("button", "Layouts"))
      click(get("switch", "Include choruses"))
      expect(scopeLine()).toBe("Editing: verses and choruses in all hymns")
      expect(get("heading", "Verse and chorus layouts")).toBeTruthy()
      click(get("button", "Two columns"))
      expect(songDesignOf(d()).layout).toBe("two-columns")
      expect(songDesignOf(d()).chorusLayout).toBeNull()
      click(get("switch", "Include choruses"))
      expect(scopeLine()).toBe("Editing: verses in all hymns")
      click(get("button", "Centred"))
      expect(songDesignOf(d()).layout).toBe("centred")
      expect(songDesignOf(d()).chorusLayout).toBe("two-columns")
    })

    it("shows the fit, never below 24 pt", async () => {
      // Big enough that one word runs over. Below that, a line is cut into
      // pieces that keep the layout size, and there's no fit to show.
      act(() => bs().updateDraft({ verseText: { ...d().verseText, fontSize: 1200 } }))
      await frames()
      const fit = themeUi.get().fit!
      expect(fit.layout).toBe(1200)
      expect(fit.size).toBeGreaterThanOrEqual(24)
      expect(fit.size).toBeLessThan(1200)
      const chip = document.querySelector("[data-testid=fit-chip]")!
      expect(chip.textContent).toBe(`Layout 1200 pt · Fitted to ${fit.size} pt`)
      // Outside the slide, in the row with the layout bar.
      const row = document.querySelector("[data-testid=stage-toolbar-row]")!
      expect(row.contains(chip)).toBe(true)
      click(get("button", "Layouts"))
      expect(row.contains(get("group", "Layout"))).toBe(true)
      expect(get("group", "Slide").contains(chip)).toBe(false)
    })
  })

  describe("a theme with its own text area", () => {
    const own: BroadcastTheme = {
      ...BUILTIN_THEMES[1],
      id: "own",
      name: "Own area",
      builtin: false,
      song: { ...songDesignOf(BUILTIN_THEMES[1]), ownArea: true },
    }
    beforeEach(() => {
      useBroadcastStore.setState({ themes: [...BUILTIN_THEMES, own], songThemeId: own.id })
      open()
    })

    it("marks no layout until one is picked, and a pick drops the own area", () => {
      click(get("button", "Layouts"))
      const pressed = () =>
        [...get("group", "Layouts").querySelectorAll("button")].filter(
          (b) => b.getAttribute("aria-pressed") === "true",
        )
      expect(pressed()).toHaveLength(0)
      expect(studio().textContent).toContain("Hymns use this theme's own text area.")
      click(get("button", "Centred"))
      expect(d().song?.ownArea).toBeUndefined()
      expect(pressed().map((b) => b.getAttribute("aria-label"))).toEqual(["Centred"])
      expect(studio().textContent).not.toContain("Hymns use this theme's own text area.")

      // The layout in use, picked again, is no change to undo or save.
      const [was, steps] = [d(), themeUi.get().past.length]
      click(get("button", "Centred"))
      expect(themeUi.get().past).toHaveLength(steps)
      expect(d()).toBe(was)
    })
  })

  describe("sections", () => {
    beforeEach(open)

    it("styles the chorus apart, and the output draws it", async () => {
      click(get("button", "Sections"))
      click(get("button", "Chorus"))
      expect(isChorus()).toBe(true)
      const same = get("switch", "Same as verses")
      expect(same.getAttribute("aria-checked")).toBe("true")
      click(same)
      expect(d().song?.chorus).not.toBeNull()
      click(get("button", "Chorus colour #f2c86b"))
      expect(d().song?.chorus?.text.color).toBe("#f2c86b")
      expect(d().verseText.color).not.toBe("#f2c86b")

      // The stage draws the chorus the way the output does, and not like a verse.
      await frames()
      const canvas = stageCanvas()
      const chorusSlide = shownVerse()
      const asVerse = { ...d(), song: { ...songDesignOf(d()), chorus: null } }
      expect(diff(pixels(canvas), outputRender(d(), chorusSlide, canvas))).toBe(0)
      expect(diff(outputRender(asVerse, chorusSlide, canvas), pixels(canvas))).toBeGreaterThan(0)

      // A verse slide is untouched by the chorus style.
      click(slideButtons()[0])
      await frames()
      const verse = shownVerse()
      expect(diff(outputRender(d(), verse, canvas), outputRender(asVerse, verse, canvas))).toBe(0)
    })

    it("puts the chorus back to the verses' look, still styled apart", () => {
      click(get("button", "Sections"))
      click(get("button", "Chorus"))
      click(get("switch", "Same as verses"))
      click(get("button", "Chorus colour #f2c86b"))
      click(get("button", "Reset chorus style"))
      expect(d().song?.chorus?.text.color).toBe(d().verseText.color)
      expect(get("switch", "Same as verses").getAttribute("aria-checked")).toBe("false")
      click(get("button", "Chorus colour #f2c86b"))
      expect(d().song?.chorus?.text.color).toBe("#f2c86b")
    })

    it("says choruses use the verses' darkness only while they do", () => {
      act(() => setPhoto("data:image/png;base64,c2VjdGlvbnM="))
      click(get("button", "Sections"))
      const says = () => studio().textContent!.includes("Choruses use the verse darkness")
      expect(says()).toBe(false)
      click(get("button", "Chorus"))
      expect(says()).toBe(true)
      click(get("switch", "Same as verses"))
      expect(says()).toBe(false)
    })

    it("sets the letter case of verses, the chorus and the title", () => {
      click(get("button", "Sections"))
      click(get("button", "CAPITALS"))
      expect(d().verseText.textTransform).toBe("uppercase")

      click(get("button", "Chorus"))
      // While the chorus looks like the verses, its case follows them.
      expect(get("button", "Title Case")).toHaveProperty("disabled", true)
      click(get("switch", "Same as verses"))
      click(get("button", "Title Case"))
      expect(d().song?.chorus?.text.textTransform).toBe("capitalize")
      expect(d().verseText.textTransform).toBe("uppercase")

      // The stage's title block is a "Title" button too, so pick the part in the drawer.
      const parts = get("group", "Part of the hymn")
      click([...parts.querySelectorAll("button")].find((b) => b.textContent === "Title")!)
      click(get("button", "As written"))
      expect(d().reference.textTransform).toBe("none")
      expect(d().reference.uppercase).toBe(false)
    })
  })

  describe("saving", () => {
    beforeEach(open)

    it("saves a copy for all hymns through the store", () => {
      click(get("button", "Layouts"))
      click(get("button", "Left aligned"))
      expect(saveButton()).toHaveProperty("disabled", false)
      click(saveButton())
      const saved = bs().themes.find((t) => !t.builtin)!
      expect(saved.song?.layout).toBe("left-aligned")
      expect(bs().songThemeId).toBe(saved.id)
      // Scripture keeps its own theme.
      expect(bs().scriptureThemeId).toBe(BUILTIN_THEMES[0].id)
      expect(saveButton()).toHaveProperty("disabled", true)
      expect(studio().textContent).toContain("Song theme · Used for all hymns")
    })

    it("puts the hymn theme back when the disk refuses the save, then saves on a second press", async () => {
      click(get("button", "Layouts"))
      click(get("button", "Left aligned"))
      disk.save.mockImplementationOnce(() => Promise.reject(new Error("No space left on device")))
      click(saveButton())
      await settle()
      expect(bs().themes).toEqual(BUILTIN_THEMES)
      expect(bs().songThemeId).toBe(BUILTIN_THEMES[1].id)
      expect(studio().textContent).toContain("Not saved")
      expect(d().song?.layout).toBe("left-aligned")
      click(saveButton())
      await settle()
      expect(
        bs()
          .themes.filter((t) => !t.builtin)
          .map((t) => t.id),
      ).toEqual([bs().songThemeId])
      expect(studio().textContent).toContain("All changes saved")
      act(() => island.reset())
    })

    it("puts a song theme you made to use for all hymns while it is open", () => {
      click(get("button", "New theme"))
      expect(bs().songThemeId).toBe(BUILTIN_THEMES[1].id)
      key(get("button", `${d().name} options`), "Enter")
      click(get("menuitem", "Use for all hymns"))
      expect(bs().songThemeId).toBe(d().id)
    })

    it("never saves a look on trial", () => {
      click(lookTile("Bold"))
      key(stageCanvas(), "s", { ctrlKey: true })
      expect(bs().themes).toEqual(BUILTIN_THEMES)
      expect(themeUi.get().trial).not.toBeNull()
    })

    it("saves nothing on Ctrl+S when nothing changed, so a built-in gets no copy", async () => {
      disk.save.mockClear()
      key(stageCanvas(), "s", { ctrlKey: true })
      await settle()
      expect(bs().themes).toEqual(BUILTIN_THEMES)
      expect(bs().songThemeId).toBe(BUILTIN_THEMES[1].id)
      expect(disk.save).not.toHaveBeenCalled()
      expect(saveButton()).toHaveProperty("disabled", true)
    })
  })

  describe("switching kind", () => {
    beforeEach(open)

    it("opens the Scripture Studio on its own theme", async () => {
      key(get("button", /^Song/), "Enter")
      click(get("menuitem", "Scripture"))
      expect(bs().designerTab).toBe("scripture")
      expect(get("dialog", "Scripture theme studio")).toBeTruthy()
      expect(d().id).toBe(BUILTIN_THEMES[0].id)
      expect(themeUi.get().mode).toBe("scripture")
      await settle()
    })

    it("keeps the Scripture Studio's own verses when a hymn read before the switch arrives late", async () => {
      let arrive = () => {}
      const slow = new Promise<void>((r) => (arrive = r))
      act(() => root!.unmount())
      host.remove()
      hymnal.songs = [HYMN]
      hymnal.read = () => slow
      open()
      await settle()
      key(get("button", /^Song/), "Enter")
      click(get("menuitem", "Scripture"))
      const verses = themeUi.get().samples
      arrive()
      await settle()
      expect(themeUi.get().samples).toBe(verses)
      expect(themeUi.get().hymn).toBeNull()
    })

    it("asks before dropping unsaved changes", () => {
      click(get("button", "Layouts"))
      click(get("button", "Two columns"))
      key(get("button", /^Song/), "Enter")
      click(get("menuitem", "Scripture"))
      expect(get("alertdialog", /Save changes/)).toBeTruthy()
      click(get("button", "Don't save"))
      expect(bs().designerTab).toBe("scripture")
      expect(d().id).toBe(BUILTIN_THEMES[0].id)
      expect(bs().themes).toEqual(BUILTIN_THEMES)
    })
  })
})

function isChorus(): boolean {
  return useThemeUi.getState().samples[useThemeUi.getState().sample].verse.song?.kind === "chorus"
}

const GRACE: Song = {
  id: 8,
  number: 108,
  title: "Amazing Grace",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    {
      position: 1,
      label: "Verse 1",
      kind: "verse",
      text: "Amazing grace! how sweet the sound\nThat saved a wretch like me!\nI once was lost, but now am found,\nWas blind, but now I see.",
    },
    {
      position: 2,
      label: "Verse 2",
      kind: "verse",
      text: "'Twas grace that taught\nmy heart to fear",
    },
  ],
}

/** Six sections of four lines: 13 slides with a title slide and 2 lines a slide. */
const LONG: Song = {
  ...GRACE,
  id: 9,
  number: 633,
  title: "When We All Get to Heaven",
  sections: ["Verse 1", "Chorus", "Verse 2", "Verse 3", "Verse 4", "Verse 5"].map((label, i) => ({
    position: i + 1,
    label,
    kind: label === "Chorus" ? "chorus" : "verse",
    text: `${label} line one\n${label} line two\n${label} line three\n${label} line four`,
  })),
}

/**
 * A layout-less ResizeObserver with sizes for the stage and the toolbar row:
 * the stage gets `stage`, the layout bar 472 px (its width with Include
 * choruses on), the fit chip 200 px, and the row the width it was given.
 */
class MeasuredObserver {
  static stage = { width: 564, height: 290 }
  static live = new Set<MeasuredObserver>()
  private cb: ResizeObserverCallback
  private targets = new Set<Element>()
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb
    MeasuredObserver.live.add(this)
  }
  static sizeOf(el: HTMLElement) {
    if (el.dataset.testid === "theme-stage") return MeasuredObserver.stage
    if (el.hasAttribute("data-stage-bar")) return { width: el.textContent ? 472 : 0, height: 56 }
    if (el.hasAttribute("data-stage-chip")) return { width: el.textContent ? 200 : 0, height: 24 }
    if (el.dataset.testid === "stage-toolbar-row")
      return { width: parseFloat(el.style.width), height: 56 }
    return { width: 1280, height: 720 }
  }
  observe(target: Element) {
    this.targets.add(target)
    this.fire()
  }
  fire() {
    this.cb(
      [...this.targets].map(
        (target) =>
          ({
            target,
            contentRect: MeasuredObserver.sizeOf(target as HTMLElement),
          }) as unknown as ResizeObserverEntry,
      ),
      this as unknown as ResizeObserver,
    )
  }
  unobserve() {}
  disconnect() {
    MeasuredObserver.live.delete(this)
  }
  /** What a browser does after a layout change: tell every observer again. */
  static fireAll() {
    act(() => {
      for (const o of [...MeasuredObserver.live]) o.fire()
    })
  }
}

describe("Song theme studio stage in a small window", () => {
  const PAD = 32
  const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid=${id}]`)!
  const px = (v: string) => parseFloat(v || "0")

  beforeEach(() => {
    globalThis.ResizeObserver = MeasuredObserver as unknown as typeof ResizeObserver
  })
  afterEach(() => {
    globalThis.ResizeObserver = SizedObserver as unknown as typeof ResizeObserver
  })

  /** The Layouts drawer open, Include choruses on, and the fit chip showing, with one word too wide. */
  async function crowdedRow(stage: { width: number; height: number }) {
    MeasuredObserver.stage = stage
    open()
    await settle()
    click(get("button", "Layouts"))
    click(get("switch", "Include choruses"))
    act(() => bs().updateDraft({ verseText: { ...d().verseText, fontSize: 1200 } }))
    await frames()
    expect(q("fit-chip")).not.toBeNull()
    MeasuredObserver.fireAll()
    expect(themeUi.get().zoom).toBeNull()
  }

  /** Where the slide's middle sits from the stage's left edge. */
  function slideMiddle() {
    const slide = get("group", "Slide")
    // The column is as wide as the stage inside its padding, so it starts at PAD.
    expect(px(q("stage-column").style.width)).toBe(
      Math.floor(MeasuredObserver.stage.width) - PAD * 2,
    )
    return PAD + px(slide.style.marginLeft) + px(slide.style.width) / 2
  }

  it("centres the slide at 1024 and keeps the toolbar row inside the stage", async () => {
    const stage = { width: 564, height: 290 }
    await crowdedRow(stage)
    expect(slideMiddle()).toBeCloseTo(stage.width / 2, 0)
    const row = q("stage-toolbar-row")
    expect(row.contains(get("group", "Layout"))).toBe(true)
    // The bar and the chip don't fit side by side, so the chip takes its own line.
    expect(row.hasAttribute("data-chip-line")).toBe(true)
    expect(px(row.style.width)).toBeLessThanOrEqual(stage.width - PAD * 2)
    const bar = row.querySelector<HTMLElement>("[data-stage-bar]")!
    expect(px(bar.style.maxWidth)).toBeLessThanOrEqual(stage.width - PAD * 2)
    // The slide fits under the toolbar and the chip's line.
    const fit = Math.min((stage.width - PAD * 2) / 1920, (stage.height - PAD * 2 - 64 - 32) / 1080)
    expect(themeUi.get().fitScale).toBeCloseTo(fit, 6)
    expect(px(get("group", "Slide").style.width)).toBe(Math.round(1920 * fit))
  })

  it("gives no line to a fit chip that is not showing", async () => {
    // The row is 480 px: room for the 472 px bar, not for the bar and a gap.
    const stage = { width: 544, height: 290 }
    MeasuredObserver.stage = stage
    open()
    await settle()
    click(get("button", "Layouts"))
    click(get("switch", "Include choruses"))
    await frames()
    MeasuredObserver.fireAll()
    expect(document.querySelector("[data-testid=fit-chip]")).toBeNull()
    expect(px(q("stage-toolbar-row").style.width)).toBe(480)
    expect(q("stage-toolbar-row").hasAttribute("data-chip-line")).toBe(false)
    const fit = Math.min((stage.width - PAD * 2) / 1920, (stage.height - PAD * 2 - 64) / 1080)
    expect(themeUi.get().fitScale).toBeCloseTo(fit, 6)
  })

  it("keeps one row at 1440, the bar from the slide's left edge and the chip at its right", async () => {
    const stage = { width: 980, height: 600 }
    await crowdedRow(stage)
    expect(slideMiddle()).toBeCloseTo(stage.width / 2, 0)
    const row = q("stage-toolbar-row")
    expect(row.hasAttribute("data-chip-line")).toBe(false)
    const fit = Math.min((stage.width - PAD * 2) / 1920, (stage.height - PAD * 2 - 64) / 1080)
    expect(themeUi.get().fitScale).toBeCloseTo(fit, 6)
    // The spaces either side are as wide as the gap beside the slide.
    const side = px(get("group", "Slide").style.marginLeft)
    const [left, right] = [...row.querySelectorAll<HTMLElement>("span[style]")]
    expect(left.style.flex).toBe(`0 1 ${side}px`)
    expect(right.style.flex).toBe(`0 1000 ${side}px`)
  })
})

describe("Song theme studio hymns and slides", () => {
  it("picks a hymn from the list by keyboard, and focus goes back to the picker", async () => {
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    expect(hymnName()).toBe("Great Is Thy Faithfulness")
    act(() => picker().focus())
    click(picker())
    await settle()
    expect(themeUi.get().menuOpen).toBe(true)
    const search = get("combobox", "Search hymns by number or title") as HTMLInputElement
    expect(all("option", /./).map((o) => o.textContent)).toEqual([
      "100Great Is Thy FaithfulnessSDA Hymnal",
      "108Amazing GraceSDA Hymnal",
    ])
    // Search by number.
    act(() => search.focus())
    type(search, "108")
    await settle()
    expect(all("option", /./)).toHaveLength(1)
    // Then by title, and move with the arrows.
    type(search, "a")
    await settle()
    expect(all("option", /./)).toHaveLength(2)
    key(search, "ArrowDown")
    expect(search.getAttribute("aria-activedescendant")).toBe(all("option", /./)[1].id)
    key(search, "Enter")
    await settle()
    expect(hymnName()).toBe("Amazing Grace")
    expect(themeUi.get().hymn?.sample).toBe(false)
    expect(slideNames()).toEqual(["Slide 1 · Verse 1", "Slide 2 · Verse 2"])
    expect(all("listbox", "Hymns")).toHaveLength(0)
    expect(document.activeElement).toBe(picker())
    expect(themeUi.get().menuOpen).toBe(false)
  })

  it("rings the hymn search with one chalk focus ring", async () => {
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    click(picker())
    await settle()
    const search = get("combobox", "Search hymns by number or title")
    const field = search.closest("label")!
    // The field draws the ring. The input drops the base focus shadow, and
    // the field's own edge hides while the ring shows.
    expect(field.className).toMatch(/(^| )focus-within:shadow-focus( |$)/)
    expect(field.className).toMatch(/(^| )focus-within:border-transparent( |$)/)
    expect(search.className).toMatch(/(^| )shadow-none( |$)/)
    expect(search.className).toMatch(/(^| )outline-none( |$)/)
    expect(search.className).not.toMatch(/shadow-focus|ring-/)
  })

  it("waits for the search on the words typed before Enter picks", async () => {
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    click(picker())
    await settle()
    const search = get("combobox", "Search hymns by number or title") as HTMLInputElement
    act(() => search.focus())
    type(search, "108")
    await settle()
    expect(all("option", /./).map((o) => o.textContent)).toEqual(["108Amazing GraceSDA Hymnal"])
    // New words, and Enter before their search runs. The row on show was
    // found for "108", so Enter picks nothing.
    type(search, "great")
    key(search, "Enter")
    await settle()
    expect(hymnName()).toBe("Great Is Thy Faithfulness")
    expect(themeUi.get().menuOpen).toBe(true)
    // Once the rows for the words in the box are in, Enter picks.
    type(search, "108")
    await settle()
    key(search, "Enter")
    await settle()
    expect(hymnName()).toBe("Amazing Grace")
  })

  /** Open the picker and click the hymn with this title. */
  async function pickHymn(title: string) {
    click(picker())
    await settle()
    click(get("option", new RegExp(title)))
  }

  it("says a picked hymn couldn't be read, and reads it when picked again", async () => {
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    vi.spyOn(console, "error").mockImplementation(() => {})
    hymnal.read = () => Promise.reject(new Error("database is locked"))
    await pickHymn("Amazing Grace")
    await settle()
    expect(hymnName()).toBe("Great Is Thy Faithfulness")
    expect(island.get().notice?.title).toBe("Hark couldn't read Amazing Grace. Try again.")
    hymnal.read = null
    await pickHymn("Amazing Grace")
    await settle()
    expect(hymnName()).toBe("Amazing Grace")
    expect(island.get().notice).toBeNull()
  })

  it("keeps the hymn it had when the Studio starts again and no hymnal can be read", async () => {
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    await pickHymn("Amazing Grace")
    await settle()
    // The crash card takes the studio away, and Try again draws a new one.
    act(() => root!.unmount())
    host.remove()
    hymnal.songs = []
    open()
    await settle()
    expect(hymnName()).toBe("Amazing Grace")
  })

  it("says a picked hymn has no verses to show", async () => {
    hymnal.songs = [HYMN, { ...GRACE, sections: [] }]
    open()
    await settle()
    await pickHymn("Amazing Grace")
    await settle()
    expect(hymnName()).toBe("Great Is Thy Faithfulness")
    expect(island.get().notice?.title).toBe("Amazing Grace has no verses to show")
  })

  it("shows the hymn picked last when an earlier one is slower to read", async () => {
    const OLD: Song = { ...GRACE, id: 9, number: 9, title: "Old Hundredth" }
    hymnal.songs = [HYMN, GRACE, OLD]
    open()
    await settle()
    let read = () => {}
    const slow = new Promise<void>((done) => (read = done))
    hymnal.read = (id) => (id === OLD.id ? slow : Promise.resolve())
    await pickHymn("Old Hundredth")
    await pickHymn("Amazing Grace")
    await settle()
    expect(hymnName()).toBe("Amazing Grace")
    read()
    await settle()
    expect(hymnName()).toBe("Amazing Grace")
  })

  it.each([
    ["can't be read", () => Promise.reject(new Error("database is locked"))],
    ["is read", () => Promise.resolve()],
  ])("lets go of a picked hymn that %s after the Studio closed", async (_, answer) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    let read = () => {}
    const slow = new Promise<void>((done) => (read = done))
    hymnal.read = () => slow.then(answer)
    await pickHymn("Amazing Grace")
    act(() => bs().setDesignerOpen(false))
    await settle()
    expect(picker()).toBeNull()
    const shown = themeUi.get().hymn
    read()
    await settle()
    expect(island.get().notice).toBeNull()
    expect(themeUi.get().hymn).toBe(shown)
  })

  it("drops the rows for old words at once, and a late answer for them", async () => {
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    click(picker())
    await settle()
    const search = get("combobox", "Search hymns by number or title") as HTMLInputElement
    const options = () => all("option", /./).map((o) => o.textContent)
    type(search, "108")
    await settle()
    expect(options()).toEqual(["108Amazing GraceSDA Hymnal"])
    // New words: the row found for "108" goes before their search runs.
    type(search, "great")
    expect(options()).toEqual([])

    // A search for "108" is held back and answers after "great" is typed again.
    let release = () => {}
    hymnal.gate = new Promise<void>((r) => (release = r))
    type(search, "108")
    await settle()
    hymnal.gate = null
    type(search, "great")
    release()
    await pass(10)
    expect(options()).toEqual([])
    await settle()
    expect(options()).toEqual(["100Great Is Thy FaithfulnessSDA Hymnal"])
  })

  it("closes the hymn list with Esc and keeps the hymn", async () => {
    hymnal.songs = [HYMN, GRACE]
    open()
    await settle()
    act(() => picker().focus())
    click(picker())
    await settle()
    key(get("combobox", "Search hymns by number or title"), "Escape")
    await settle()
    expect(all("listbox", "Hymns")).toHaveLength(0)
    expect(document.activeElement).toBe(picker())
    expect(hymnName()).toBe("Great Is Thy Faithfulness")
    // Esc in the list is the list's, so the studio stays open.
    expect(studio()).toBeTruthy()
  })

  it("adds a title slide and splits long verses, and the output shows the same slides", async () => {
    useSongStore.setState({ selectedSong: GRACE })
    open()
    await settle()
    click(get("button", "Layouts"))
    const settings = get("button", /^Slide settings/)
    expect(settings.textContent).toContain("Title slide off · Footer on · Long parts split to fit")
    click(settings)
    // The help line says what Keep words large in Settings does to a long part.
    expect(studio().textContent).toContain(
      "Keep words large is on in Settings, so a part that would shrink splits again.",
    )
    click(get("switch", "Title slide"))
    click(get("button", "2 lines"))
    expect(get("button", /^Slide settings/).textContent).toContain(
      "Title slide on · Footer on · 2 lines max",
    )
    expect(slideNames()).toEqual([
      "Slide 1 · Title",
      "Slide 2 · Verse 1a",
      "Slide 3 · Verse 1b",
      "Slide 4 · Verse 2",
    ])
    // The schedule, the Songs panel and the output build the same slides.
    const output = songSlides(GRACE, undefined, d())
    expect(output.map((s) => s.label)).toEqual(["Title", "Verse 1a", "Verse 1b", "Verse 2"])
    const canvas = stageCanvas()
    for (const i of [0, 2]) {
      click(slideButtons()[i])
      await frames()
      expect(shownVerse()).toEqual(output[i].render)
      expect(diff(pixels(canvas), outputRender(d(), output[i].render, canvas))).toBe(0)
    }
    // The title slide draws the number and title, not the words of a verse.
    const verse1 = outputRender(d(), output[1].render, canvas)
    expect(diff(outputRender(d(), output[0].render, canvas), verse1)).toBeGreaterThan(0)

    // Undo puts today's slides back.
    click(get("button", "Undo"))
    click(get("button", "Undo"))
    expect(slideNames()).toEqual(["Slide 1 · Verse 1", "Slide 2 · Verse 2"])
  })

  it("stays on the same slide, or its section, when the slide settings change", async () => {
    useSongStore.setState({ selectedSong: LONG })
    open()
    await settle()
    const shown = () => themeUi.get().samples[themeUi.get().sample].chip
    click(get("button", "Layouts"))
    click(get("button", /^Slide settings/))
    click(get("button", "2 lines"))
    click(get("button", /Verse 2b$/))
    click(get("switch", "Title slide"))
    expect(shown()).toBe("Verse 2b")
    // Whole again, so there is no b to stay on.
    click(get("button", "Auto"))
    expect(slideNames()).toHaveLength(7)
    expect(shown()).toBe("Verse 2")
  })

  it("redraws only the thumbs whose slide changed, at most once a frame", async () => {
    useSongStore.setState({ selectedSong: LONG })
    open()
    await settle()
    const design = songDesignOf(d())
    act(() =>
      bs().updateDraft({
        song: {
          ...design,
          titleSlide: true,
          linesPerSlide: 2,
          chorus: { text: { ...d().verseText }, effect: null, darkness: 30 },
        },
      }),
    )
    await settle()
    await frames()
    const total = slideButtons().length
    expect(total).toBe(13)
    const strip = get("group", "Slides")
    let draws = 0
    const real = HTMLCanvasElement.prototype.getContext
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      ...args: unknown[]
    ) {
      if (strip.contains(this)) draws++
      return (real as (...a: unknown[]) => RenderingContext | null).apply(this, args)
    } as typeof real)
    try {
      // A chorus darkness slider, dragged through ten values in one frame.
      for (let v = 31; v <= 40; v++)
        act(() =>
          bs().updateDraft({
            song: { ...songDesignOf(d()), chorus: { ...songDesignOf(d()).chorus!, darkness: v } },
          }),
        )
      await frames()
      // Only Chorus a and Chorus b redraw, once each.
      expect(draws).toBe(2)

      draws = 0
      // A verse colour slider: the chorus is styled apart, so it stays.
      for (const c of ["#fefefe", "#fdfdfd", "#fcfcfc"])
        act(() => bs().updateDraft({ verseText: { ...d().verseText, color: c } }))
      await frames()
      expect(draws).toBe(total - 2)

      draws = 0
      // Picking a layer or a slide draws no thumb.
      act(() => themeUi.set({ sel: "verse" }))
      click(slideButtons()[5])
      await frames()
      expect(draws).toBe(0)
    } finally {
      spy.mockRestore()
    }
  })
})

describe("Song theme studio looks drawer", () => {
  const within = (root: Element, role: string, name: string | RegExp) => {
    const hits = all(role, name).filter((el) => root.contains(el))
    if (hits.length !== 1) throw new Error(`Found ${hits.length} ${role} named ${String(name)}`)
    return hits[0]
  }
  const lookNames = () =>
    all("button", /, /)
      .map((b) => b.getAttribute("aria-label")!)
      .filter((l) => SONG_LOOKS.some((k) => l.startsWith(`${k.name}, `)))
      .map((l) => l.split(", ")[0])

  it("explains a look, and filters by name, feel and chip", async () => {
    open()
    await settle()
    expect(studio().textContent).toContain(
      "A look sets background, fonts and colours. Layouts set placement.",
    )
    expect(lookNames()).toEqual(SONG_LOOKS.map((l) => l.name))
    // Every look has a feel and at least one tag, so each chip finds it.
    for (const l of SONG_LOOKS) {
      expect(l.feel).not.toBe("")
      expect(l.tags.length).toBeGreaterThan(0)
    }
    const search = get("textbox", "Search looks") as HTMLInputElement
    type(search, "gold")
    expect(lookNames()).toEqual(["Night sky"])
    type(search, "CHALK")
    expect(lookNames()).toEqual(["Chalkboard"])
    type(search, "")
    const chips = get("group", "Feel")
    for (const feel of ["calm", "bold", "classic"] as const) {
      click(within(chips, "button", new RegExp(`^${feel}$`, "i")))
      expect(lookNames()).toEqual(
        SONG_LOOKS.filter((l) => l.tags.includes(feel)).map((l) => l.name),
      )
      const on = [...chips.querySelectorAll('[aria-pressed="true"]')]
      expect(on.map((c) => c.textContent?.toLowerCase())).toEqual([feel])
    }
    click(within(chips, "button", "All"))
    expect(lookNames()).toHaveLength(SONG_LOOKS.length)
    // Nothing that does nothing.
    expect(studio().textContent).not.toMatch(/See all|Ctrl K/)
  })

  it("has a Bright gradient look drawn with no image", () => {
    const g = SONG_LOOKS.find((l) => l.name === "Gradient")!
    expect(g.feel).toBe("Bright gradient")
    expect(g.source.background.type).toBe("gradient")
    expect(g.source.background.image).toBeNull()
  })

  it("has nine looks, with a warm Sunset sky drawn with no image", () => {
    expect(SONG_LOOKS).toHaveLength(9)
    const sun = SONG_LOOKS.find((l) => l.name === "Sunset")!
    expect(sun.feel).toBe("Warm evening sky")
    expect(sun.tags).toEqual(["calm"])
    const bg = sun.source.background
    expect(bg.type).toBe("gradient")
    expect(bg.image).toBeNull()
    // Top to bottom: deep blue overhead, orange at the horizon.
    expect(bg.gradient?.type).toBe("linear")
    expect(bg.gradient?.angle).toBe(90)
    const stops = bg.gradient!.stops
    const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
    const [tr, , tb] = rgb(stops[0].color)
    const [br, bgn, bb] = rgb(stops[stops.length - 1].color)
    expect(tb).toBeGreaterThan(tr)
    expect(br).toBeGreaterThan(bgn)
    expect(bgn).toBeGreaterThan(bb)
  })

  it("keeps every look's words, chorus and title at 4.5:1 on all of its background", () => {
    for (const l of SONG_LOOKS) {
      const bg = l.source.background
      const behind = bg.gradient ? bg.gradient.stops.map((s) => s.color) : [bg.color]
      const words = [
        l.source.verseText.color,
        songDesignOf(l.source).chorus?.text.color ?? l.source.verseText.color,
        l.source.reference.color,
      ]
      for (const w of words)
        for (const b of behind)
          expect(
            contrastRatio(colourLuminance(w), colourLuminance(b)),
            `${l.name}: ${w} on ${b}`,
          ).toBeGreaterThanOrEqual(4.5)
    }
  })

  it("writes Chalkboard in the bundled hand-drawn face", () => {
    const chalk = SONG_LOOKS.find((l) => l.name === "Chalkboard")!
    expect(chalk.feel).toBe("Hand-drawn chalk")
    expect(chalk.source.verseText.fontFamily).toBe("Caveat")
    expect(BUNDLED_FONTS.map((f) => f.family)).toContain("Caveat")
  })

  it("puts the chorus line under each tile's lyric, smaller and in the look's chorus style", () => {
    const canvas = document.createElement("canvas")
    canvas.width = 136
    canvas.height = 77
    const ctx = canvas.getContext("2d")!
    // Measure about half an em a letter, like the bundled faces. The test
    // canvas falls back to much wider system fonts.
    ctx.measureText = (text: string) =>
      ({ width: 0.55 * text.length * parseFloat(/([\d.]+)px/.exec(ctx.font)![1]) }) as TextMetrics
    const scale = 136 / 1920
    expect(TILE_CHORUS.segments.map((x) => x.text).join("")).toBe(TILE_CHORUS_LINE)
    for (const l of SONG_LOOKS) {
      const main = renderVerse(ctx, lookTileTheme(l.source), TILE_ONE, { scale })!
      const chorus = renderVerse(ctx, lookChorusTileTheme(l.source), TILE_CHORUS, {
        scale,
        layer: "foreground",
      })!
      const a = main.verseRect!
      const b = chorus.verseRect!
      const mainText = main.theme.verseText
      const text = chorus.theme.verseText
      // Under the lyric, with no overlap, and inside the tile.
      expect(a.y + a.height, l.name).toBeLessThanOrEqual(b.y)
      expect(b.y + b.height, l.name).toBeLessThanOrEqual(77)
      // Smaller, on one line.
      expect(text.fontSize, l.name).toBeLessThan(mainText.fontSize)
      expect(b.height, l.name).toBeLessThan(text.fontSize * scale * text.lineHeight * 1.5)
      // In the look's chorus colour, weight and case.
      const style = songDesignOf(l.source).chorus?.text ?? l.source.verseText
      expect(text.color, l.name).toBe(style.color)
      expect(text.fontWeight, l.name).toBe(style.fontWeight)
      expect(text.fontStyle ?? "normal", l.name).toBe(style.fontStyle ?? "normal")
      expect(text.textTransform ?? "none", l.name).toBe(style.textTransform ?? "none")
    }
  })

  it("draws the chorus line on every look tile", async () => {
    const drawn = new Map<HTMLCanvasElement, string[]>()
    const real = HTMLCanvasElement.prototype.getContext
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      ...args: unknown[]
    ) {
      const ctx = (real as (...a: unknown[]) => CanvasRenderingContext2D | null).apply(this, args)
      if (ctx && !drawn.has(this)) {
        drawn.set(this, [])
        const fill = ctx.fillText.bind(ctx)
        ctx.fillText = (t: string, x: number, y: number, w?: number) => {
          drawn.get(this)!.push(t)
          fill(t, x, y, w)
        }
      }
      return ctx
    } as typeof real)
    try {
      open()
      await settle()
      await frames()
      for (const l of SONG_LOOKS) {
        const thumb = lookTile(l.name).querySelector("canvas")!
        const words = (drawn.get(thumb) ?? []).join(" ").toLowerCase()
        expect(words, l.name).toContain("heaven")
        expect(words, l.name).toContain("wondrous")
      }
    } finally {
      spy.mockRestore()
    }
  })

  it("draws each tile's lyric big enough to read, on the look's own background", () => {
    expect(TILE_ONE.segments.map((x) => x.text).join("")).toBe(TILE_LINE)
    const canvas = document.createElement("canvas")
    canvas.width = 136
    canvas.height = 77
    const ctx = canvas.getContext("2d")!
    for (const l of SONG_LOOKS) {
      const t = lookTileTheme(l.source)
      expect(t.background).toEqual(l.source.background)
      expect(t.verseText.fontFamily).toBe(l.source.verseText.fontFamily)
      const scale = 136 / t.resolution.width
      const m = renderVerse(ctx, t, TILE_ONE, { scale })!
      // At least 12 px on the tile, where the full slide drew about 4 px.
      expect(m.theme.verseText.fontSize * scale).toBeGreaterThanOrEqual(12)
    }
  })

  it("rings the look being tried, and gives the one in use one check badge", async () => {
    open()
    await settle()
    expect(
      all("button", /, /).filter((b) => b.querySelector("[data-testid=look-check]")),
    ).toHaveLength(
      all("button", /, /).filter((b) => b.getAttribute("aria-pressed") === "true").length,
    )
    click(lookTile("Paper"))
    const picked = lookTile("Paper")
    expect(picked.getAttribute("aria-pressed")).toBe("true")
    expect(picked.querySelector(".ring-chalk")).not.toBeNull()
    expect(picked.querySelector("[data-testid=look-check]")).toBeNull()
    click(get("button", "Use this look"))
    expect(lookTile("Paper").querySelector("[data-testid=look-check]")).not.toBeNull()
    expect(lookTile("Bold").querySelector("[data-testid=look-check]")).toBeNull()
  })

  it("marks the theme all hymns use, not the one Scripture uses", async () => {
    const mine = (id: string, name: string) => ({ ...BUILTIN_THEMES[1]!, id, name, builtin: false })
    useBroadcastStore.setState({
      themes: [...BUILTIN_THEMES, mine("own-1", "Sunday words"), mine("own-2", "Sunday hymns")],
      scriptureThemeId: "own-1",
      songThemeId: "own-2",
    })
    open()
    await settle()
    expect(lookTile("Sunday hymns").textContent).toContain("Default")
    expect(lookTile("Sunday words").textContent).not.toContain("Default")
  })
})

describe("Song theme studio thumbs", () => {
  /** Pictures in jsdom never load. These are solid canvases that arrive when the test says. */
  const pending: (() => void)[] = []
  const RealImage = globalThis.Image
  function fakeImages(colour: string) {
    globalThis.Image = class {
      constructor() {
        const el = document.createElement("canvas")
        el.width = 8
        el.height = 8
        const g = el.getContext("2d")!
        g.fillStyle = colour
        g.fillRect(0, 0, 8, 8)
        let loaded = false
        let src = ""
        Object.defineProperties(el, {
          complete: { get: () => loaded },
          naturalWidth: { get: () => (loaded ? 8 : 0) },
          naturalHeight: { get: () => (loaded ? 8 : 0) },
          src: {
            get: () => src,
            set: (v: string) => {
              src = v
              pending.push(() => {
                loaded = true
                el.dispatchEvent(new Event("load"))
              })
            },
          },
        })
        return el
      }
    } as unknown as typeof Image
  }
  afterEach(() => {
    globalThis.Image = RealImage
    pending.length = 0
  })

  it("draws a photo uploaded with the strip open on every strip thumb", async () => {
    open()
    await settle()
    await frames()
    fakeImages("#00ff00")
    act(() => {
      setPhoto("data:image/png;base64,c3RyaXA=")
      bs().updateDraft({
        background: { ...d().background, adjust: null, filter: null },
        textBox: { ...d().textBox, enabled: false },
      })
    })
    await frames()
    await act(async () => {
      for (const load of pending.splice(0)) load()
    })
    await frames()
    const thumbs = [...get("group", "Slides").querySelectorAll("canvas")]
    expect(thumbs.length).toBeGreaterThan(1)
    for (const c of thumbs)
      expect([...c.getContext("2d")!.getImageData(1, 1, 1, 1).data]).toEqual([0, 255, 0, 255])
  })

  it("draws no logo, shape, label or hidden layer on a layout tile", async () => {
    // A copy, so the tiles can't reuse a look drawn in an earlier test.
    const base = JSON.parse(JSON.stringify(BUILTIN_THEMES[1])) as BroadcastTheme
    // A red block over the top left, a green label at the bottom right, and the words hidden.
    const decorated: BroadcastTheme = {
      ...base,
      id: "decorated",
      builtin: false,
      overlays: [
        {
          id: "block",
          type: "shape",
          shape: "rect",
          fill: "#ff0000",
          stroke: "#000000",
          strokeWidth: 0,
          radius: 0,
          x: 0,
          y: 0,
          w: 960,
          h: 540,
          rotation: 0,
          opacity: 1,
          layer: "front",
          zIndex: 1,
        },
      ],
      label: {
        text: "ADVENT",
        fontFamily: "Inter",
        fontSize: 200,
        fontWeight: 800,
        color: "#00ff00",
        x: 1100,
        y: 800,
      },
      layers: { verse: { hidden: true } },
    }
    useBroadcastStore.setState({
      themes: [...BUILTIN_THEMES, decorated],
      songThemeId: decorated.id,
    })
    open()
    await settle()
    click(get("button", "Layouts"))
    await settle()
    await frames()
    const tile = get("button", "Centred").querySelector("canvas")!
    const px = pixels(tile)
    let red = 0
    let green = 0
    let light = 0
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]]
      if (r > 200 && g < 60 && b < 60) red++
      if (g > 200 && r < 60 && b < 60) green++
      if (r > 200 && g > 200 && b > 200) light++
    }
    expect(red).toBe(0)
    expect(green).toBe(0)
    // The words still draw.
    expect(light).toBeGreaterThan(0)
  })

  it("redraws no layout tile for a new label, logo or shape, and redraws them for a new look", async () => {
    open()
    await settle()
    click(get("button", "Layouts"))
    await settle()
    await frames()
    const tiles = get("group", "Layouts")
    let draws = 0
    const drawn = new Set<HTMLCanvasElement>()
    const real = HTMLCanvasElement.prototype.getContext
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      ...args: unknown[]
    ) {
      if (tiles.contains(this)) {
        draws++
        drawn.add(this)
      }
      return (real as (...a: unknown[]) => RenderingContext | null).apply(this, args)
    } as typeof real)
    try {
      act(() =>
        bs().updateDraft({
          label: {
            text: "Advent",
            fontFamily: "Inter",
            fontSize: 40,
            fontWeight: 600,
            color: "#ffffff",
            x: 80,
            y: 60,
          },
        }),
      )
      act(() =>
        bs().updateDraft({
          overlays: [
            {
              id: "bar",
              type: "shape",
              shape: "rect",
              fill: "#ff0000",
              stroke: "#000000",
              strokeWidth: 0,
              radius: 0,
              x: 0,
              y: 0,
              w: 400,
              h: 40,
              rotation: 0,
              opacity: 1,
              layer: "front",
              zIndex: 1,
            },
          ],
        }),
      )
      act(() => bs().updateDraft({ layers: { verse: { locked: true } } }))
      await settle()
      await frames()
      expect(draws).toBe(0)

      // A new text colour is part of the look, so every tile redraws.
      act(() => bs().updateDraft({ verseText: { ...d().verseText, color: "#fefefe" } }))
      await settle()
      await frames()
      expect(drawn.size).toBe(tiles.querySelectorAll("canvas").length)
      expect(drawn.size).toBe(6)
    } finally {
      spy.mockRestore()
    }
  })
})
