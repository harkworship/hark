// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// The hymnal the operator has, for the tests that read one. Empty means no hymnal.
const hymnal = vi.hoisted(() => ({ songs: [] as Song[] }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: { id?: number }) => {
    if (cmd === "list_system_fonts") return Promise.resolve([])
    if (cmd === "list_songs") return Promise.resolve(hymnal.songs)
    if (cmd === "get_song")
      return Promise.resolve(hymnal.songs.find((s) => s.id === args?.id) ?? null)
    return Promise.resolve(undefined)
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import type { Song } from "@/types"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ThemeDesigner } from "@/components/broadcast/theme-designer"
import { useBroadcastStore, useSongStore } from "@/stores"
import { renderVerse } from "@/lib/verse-renderer"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { themeUi, useThemeUi } from "./studio-ui"
import { SONG_LOOKS } from "./song-looks"
import { HOVER_DELAY_MS } from "./actions"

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

/** Open the designer on the Song tab, the way the Themes button does. */
function open() {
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
}

beforeEach(() => {
  hymnal.songs = []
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

function wait(ms: number) {
  return act(() => new Promise<void>((r) => setTimeout(r, ms)))
}

/** Let async loads and the readability check run. */
async function settle() {
  await wait(200)
}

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
      expect(hymnName()).toContain("633 · When We All Get to Heaven")
      expect(studio().textContent).toContain("Sample")
      // One page per slide, and the chorus is marked.
      expect(slideButtons()).toHaveLength(5)
      expect(slideButtons()[1].textContent).toContain("Chorus")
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
      expect(hymnName()).toContain("Chorus text")
    })
  })

  it("shows the hymn open in the Songs panel", async () => {
    useSongStore.setState({ selectedSong: HYMN })
    open()
    await settle()
    expect(hymnName()).toContain("100 · Great Is Thy Faithfulness")
    expect(studio().textContent).not.toMatch(/\bSample\b/)
    expect(slideButtons()).toHaveLength(3)
    // A refrain is a chorus.
    expect(slideButtons()[1].textContent).toContain("Chorus")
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
      await wait(HOVER_DELAY_MS + 20)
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

    it("switches the layout for verses in all hymns, and choruses follow", () => {
      click(get("button", "Layouts"))
      expect(document.querySelector("[data-testid=layout-scope]")!.textContent).toBe(
        "Editing: verses and choruses in all hymns",
      )
      click(get("button", "Split with title"))
      expect(d().song?.layout).toBe("split-title")
      expect(get("button", "Split with title").getAttribute("aria-pressed")).toBe("true")
      // One undo step back to the layout before.
      click(get("button", "Undo"))
      expect(songDesignOf(d()).layout).not.toBe("split-title")
    })

    it("keeps choruses on their layout with Include choruses off", () => {
      click(get("button", "Layouts"))
      const before = songDesignOf(d()).layout
      click(get("switch", "Include choruses"))
      expect(document.querySelector("[data-testid=layout-scope]")!.textContent).toBe(
        "Editing: verses in all hymns",
      )
      click(get("button", "Two columns"))
      expect(d().song?.layout).toBe("two-columns")
      expect(d().song?.chorusLayout).toBe(before)
    })

    it("shows the fit, never below 24 pt", async () => {
      act(() => bs().updateDraft({ verseText: { ...d().verseText, fontSize: 400 } }))
      await frames()
      const fit = themeUi.get().fit!
      expect(fit.layout).toBe(400)
      expect(fit.size).toBeGreaterThanOrEqual(24)
      expect(fit.size).toBeLessThan(400)
      expect(document.querySelector("[data-testid=fit-chip]")!.textContent).toBe(
        `Layout 400 pt · Fitted to ${fit.size} pt`,
      )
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

    it("never saves a look on trial", () => {
      click(lookTile("Bold"))
      key(stageCanvas(), "s", { ctrlKey: true })
      expect(bs().themes).toEqual(BUILTIN_THEMES)
      expect(themeUi.get().trial).not.toBeNull()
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
