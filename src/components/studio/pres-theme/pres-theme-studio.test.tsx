// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "decks_open") return Promise.resolve({ decks: [], skipped: [], moved: 0 })
    if (cmd === "decks_write") {
      disk.libWrites++
      return Promise.resolve({ failed: [], indexError: null })
    }
    return Promise.resolve(cmd === "list_system_fonts" ? [] : undefined)
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
// Two files on a disk the tests control: a themes write can be held back or fail.
const disk = vi.hoisted(() => ({
  themeWrites: 0,
  libWrites: 0,
  hold: null as Promise<void> | null,
  fail: false,
  saved: null as unknown,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn((name: string) => {
    const themes = name === "presentation-themes.json"
    let staged: unknown = null
    return Promise.resolve({
      get: vi.fn(),
      set: vi.fn(async (k: string, v: unknown) => {
        if (themes && k === "customThemes") staged = structuredClone(v)
      }),
      save: vi.fn(async () => {
        if (!themes) return
        if (disk.hold) await disk.hold
        if (disk.fail) throw new Error("disk full")
        disk.saved = staged
        disk.themeWrites++
      }),
    })
  }),
}))

import { TooltipProvider } from "@/components/ui/tooltip"
import { pass } from "@/test/clock"
import { ThemeDesigner } from "@/components/broadcast/theme-designer"
import { useBroadcastStore } from "@/stores"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { island } from "@/engine/island"
import {
  hydratePresentations,
  hydratePresentationThemes,
  usePresentationStore,
} from "@/stores/presentation-store"
import { ALL_BUILTIN_THEMES, BUILTIN_PRESENTATION_THEMES } from "@/lib/builtin-presentation-themes"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import type {
  PresentationTheme,
  ShapeElement,
  SlideElement,
  TextElement,
} from "@/types/presentation"
import { SlidesStudio } from "../slides/slides-studio"
import { studioUi } from "../slides/studio-ui"
import { isDirty, openTheme, presThemeUi } from "./actions"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const ps = () => usePresentationStore.getState()
const bs = () => useBroadcastStore.getState()
const BUILTIN = BUILTIN_PRESENTATION_THEMES[0]
const own = () => ps().themes.filter((t) => !t.builtin)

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
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = SizedObserver as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.scrollBy ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
  document.queryCommandState ??= () => false
  document.execCommand ??= () => false
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia
  await hydratePresentations()
  await hydratePresentationThemes()
})

let root: Root
let host: HTMLElement

function mount() {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() =>
    root.render(
      <TooltipProvider>
        <ThemeDesigner />
        <SlidesStudio />
      </TooltipProvider>,
    ),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(disk, { hold: null, fail: false, themeWrites: 0, libWrites: 0, saved: null })
  usePresentationStore.setState({
    themes: [...BUILTIN_PRESENTATION_THEMES],
    defaultPresentationThemeId: BUILTIN.id,
    activeThemeId: BUILTIN.id,
    draft: null,
    isEditorOpen: false,
    themeEditingId: null,
  })
  useBroadcastStore.setState({
    themes: [...BUILTIN_THEMES],
    scriptureThemeId: BUILTIN_THEMES[0].id,
    songThemeId: BUILTIN_THEMES[0].id,
    designerTab: "presentation",
    draftTheme: null,
    editingThemeId: null,
  })
  studioUi.reset()
  presThemeUi.set({ confirm: null, afterLeave: null, deleting: null, saving: null })
  bs().setDesignerOpen(true)
  mount()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  bs().setDesignerOpen(false)
  ps().closeThemeDesigner()
  usePresentationStore.setState({ isEditorOpen: false, draft: null })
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
  return (el.textContent ?? "").replace(/\s+/g, " ").trim()
}

function roleOf(el: Element): string | null {
  const role = el.getAttribute("role")
  if (role) return role
  if (el.tagName === "BUTTON") return "button"
  if (el.tagName === "MAIN") return "main"
  if (el.tagName === "ASIDE") return "complementary"
  if (el.tagName === "INPUT") return "textbox"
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

/** A pointer event. jsdom has no PointerEvent, so it is a MouseEvent with an id. */
function pointer(target: EventTarget, type: string, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init })
  Object.defineProperty(ev, "pointerId", { value: 1 })
  act(() => {
    target.dispatchEvent(ev)
  })
}

/** Let a write reach the disk and come back. */
const written = (ms = 0) => pass(ms)

const studio = () => get("dialog", "Presentation theme studio")
const doneButton = () => get("button", "Done") as HTMLButtonElement
const bar = () => get("status", /changes saved|Saving|Not saved|Unsaved/)
const open = () => ps().themeEditingId
const master = () => ps().draft!.master
const texts = () => master().elements.filter((e): e is TextElement => e.type === "text")

/** Make one edit to the master: add a text box through the Text drawer. */
function addTextBox() {
  click(get("button", "Text"))
  click(get("button", "Add a heading"))
}

/** Pick one of the Theme for entries. */
function switchTo(kind: string) {
  key(get("button", /^Presentation$/), "Enter")
  click(get("menuitem", kind))
}

const userThemes = (): PresentationTheme[] => own()

describe("Presentation theme Studio", () => {
  it("opens on the default presentation theme in master mode", () => {
    expect(studio()).toBeTruthy()
    expect(open()).toBe(BUILTIN.id)
    expect(ps().masterMode).toBe(true)
    expect(get("main", "Theme master")).toBeTruthy()
    expect(document.body.textContent).toContain("Master · behind every slide")
    expect(get("status", /All changes saved/)).toBeTruthy()
    expect(doneButton().disabled).toBe(true)
    expect(document.body.textContent).toContain("Presentation theme · Saving makes your own copy")
    // No page strip, no Master toggle, no Preview, no Templates.
    expect(all("button", "Preview")).toHaveLength(0)
    expect(all("button", "Templates")).toHaveLength(0)
    expect(all("group", /^Slides\. /)).toHaveLength(0)
    for (const t of ["Themes", "Elements", "Text", "Uploads", "Background", "Layers"])
      expect(get("button", t)).toBeTruthy()
  })

  it("keeps the deck Studio closed and the scratch draft out of the library", async () => {
    // Let the reset in beforeEach settle, so only this test's writes count.
    await written(700)
    disk.libWrites = 0
    const items = ps().items
    addTextBox()
    click(doneButton())
    await written()
    expect(ps().isEditorOpen).toBe(false)
    expect(ps().items).toBe(items)
    act(() => bs().setDesignerOpen(false))
    await written(700)
    expect(ps().items).toBe(items)
    expect(disk.libWrites).toBe(0)
  })

  it("leaves theme mode when a deck is opened over an open theme", () => {
    expect(ps().themeEditingId).not.toBeNull()
    act(() => ps().openNew())
    expect(ps().themeEditingId).toBeNull()
    expect(ps().isEditorOpen).toBe(true)
    // The deck Studio has its page strip back, and no theme Default styles.
    expect(get("group", /^Slides\. /)).toBeTruthy()
    expect(all("button", "Default styles")).toHaveLength(0)
    act(() => ps().closeEditor())
  })

  it("leaves theme mode when a saved deck is opened over an open theme", () => {
    const deck = ps().items[0]
    expect(deck).toBeTruthy()
    act(() => ps().openEditor(deck.id))
    expect(ps().themeEditingId).toBeNull()
    expect(ps().editingId).toBe(deck.id)
    act(() => ps().closeEditor())
  })

  it("drops the draft when the designer is closed from outside", () => {
    addTextBox()
    act(() => bs().setDesignerOpen(false))
    expect(ps().themeEditingId).toBeNull()
    expect(ps().draft).toBeNull()
    expect(presThemeUi.get().savedMaster).toBeNull()
  })

  describe.each(["Presentation", "Sermon summary"])("tried again after a crash, %s", (kind) => {
    /** The crash card takes the studio away, and Try again draws a new one. */
    const again = () => {
      act(() => root.unmount())
      host.remove()
      mount()
    }

    beforeEach(() => {
      act(() => usePresentationStore.setState({ themes: [...ALL_BUILTIN_THEMES] }))
      if (kind !== "Presentation") switchTo(kind)
    })

    it("finds the edits as they were, still unsaved", () => {
      const id = open()
      click(get("button", "Elements"))
      click(get("button", "Add square"))
      act(() => ps().setThemeDraftName("Easter"))
      const edited = master()
      again()
      expect(open()).toBe(id)
      expect(master()).toBe(edited)
      expect(get("button", "Name: Easter. Rename")).toBeTruthy()
      expect(isDirty()).toBe(true)
      click(get("button", "Undo"))
      expect(master().elements).toHaveLength(edited.elements.length - 1)
    })

    it("has nothing to save when nothing was edited", () => {
      again()
      expect(isDirty()).toBe(false)
    })
  })

  it("shows the themes as tiles, marks the default and opens one on click", () => {
    const custom: PresentationTheme = {
      ...ps().themes[0],
      id: "mine",
      name: "Sunday night",
      builtin: false,
    }
    act(() => usePresentationStore.setState({ themes: [...ps().themes, custom] }))
    for (const t of ps().themes) expect(get("button", `Open ${t.name}`)).toBeTruthy()
    expect(get("region", "Themes").textContent).toContain("Default")
    click(get("button", "Open Sunday night"))
    expect(open()).toBe("mine")
    expect(get("button", "Open Sunday night").getAttribute("aria-pressed")).toBe("true")
  })

  it("asks before opening another theme when there are unsaved changes", () => {
    act(() =>
      usePresentationStore.setState({
        themes: [...ps().themes, { ...ps().themes[1], id: "other", name: "Other", builtin: false }],
      }),
    )
    const other = ps().themes.at(-1)!
    addTextBox()
    click(get("button", "Themes"))
    click(get("button", `Open ${other.name}`))
    expect(get("button", "Keep editing")).toBeTruthy()
    expect(open()).toBe(BUILTIN.id)
    click(get("button", "Don't save"))
    expect(open()).toBe(other.id)
    expect(texts()).toHaveLength(0)
  })

  it("leaves out Deck themes from the Background drawer", () => {
    click(get("button", "Background"))
    expect(document.body.textContent).not.toContain("Deck themes")
    expect(document.body.textContent).toContain("Colour")
  })

  it("keeps a built-in theme when asked to delete it", () => {
    act(() => ps().deleteTheme(BUILTIN.id))
    expect(ps().themes.some((t) => t.id === BUILTIN.id)).toBe(true)
  })

  it("leaves no undo step for a colour drag that has not finished", () => {
    const before = ps().past.length
    act(() => ps().updateMasterTextDefaults({ color: "#123456" }, false))
    expect(ps().past).toHaveLength(before)
    act(() => ps().updateMasterTextDefaults({ color: "#654321" }))
    expect(ps().past).toHaveLength(before + 1)
  })

  it("adds text on the master", () => {
    addTextBox()
    expect(texts()).toHaveLength(1)
    expect(ps().draft!.slides[0].elements).toHaveLength(0)
    expect(doneButton().disabled).toBe(false)
    expect(bar().textContent).toContain("Unsaved changes")
  })

  describe("saving", () => {
    it("makes one copy of a built-in, and later saves overwrite it, across undo and redo", async () => {
      addTextBox()
      click(doneButton())
      await written()
      expect(userThemes()).toHaveLength(1)
      const copy = userThemes()[0]
      expect(open()).toBe(copy.id)
      expect(copy.master.elements).toHaveLength(1)
      // Undo and redo across the first save never make the copy a built-in again.
      click(get("button", "Undo"))
      expect(open()).toBe(copy.id)
      expect(doneButton().disabled).toBe(false)
      click(doneButton())
      await written()
      expect(userThemes()).toHaveLength(1)
      expect(userThemes()[0].master.elements).toHaveLength(0)
      click(get("button", "Redo"))
      expect(open()).toBe(copy.id)
      click(doneButton())
      await written()
      expect(userThemes()).toHaveLength(1)
      expect(userThemes()[0].master.elements).toHaveLength(1)
      expect(userThemes()[0].id).toBe(copy.id)
    })

    it("says Saved only once the file is on disk", async () => {
      let release!: () => void
      disk.hold = new Promise<void>((r) => (release = r))
      addTextBox()
      click(doneButton())
      await written()
      expect(bar().textContent).toContain("Saving")
      expect(doneButton().disabled).toBe(true)
      expect(disk.themeWrites).toBe(0)
      release()
      await written()
      expect(disk.themeWrites).toBe(1)
      expect(bar().textContent).toContain("All changes saved")
      expect((disk.saved as PresentationTheme[]).map((t) => t.name)).toEqual(["Black copy"])
    })

    it("keeps an edit made while the save was out as unsaved", async () => {
      let release!: () => void
      disk.hold = new Promise<void>((r) => (release = r))
      addTextBox()
      click(doneButton())
      await written()
      click(get("button", "Add a heading"))
      release()
      await written()
      expect(disk.themeWrites).toBe(1)
      expect(bar().textContent).toContain("Unsaved changes")
      expect(doneButton().disabled).toBe(false)
    })

    it("stays open and says Not saved when the write fails, then saves on a second Done", async () => {
      disk.fail = true
      addTextBox()
      click(doneButton())
      await written()
      expect(studio()).toBeTruthy()
      expect(bar().textContent).toContain("Not saved")
      expect(doneButton().disabled).toBe(false)
      // The failed save left no copy in the store, so the second Done makes it.
      expect(userThemes()).toHaveLength(0)
      disk.fail = false
      click(doneButton())
      await written()
      expect(userThemes()).toHaveLength(1)
      expect(disk.themeWrites).toBe(1)
      expect(bar().textContent).toContain("All changes saved")
    })

    it("says in the island, once, that the write failed", async () => {
      island.reset()
      disk.fail = true
      addTextBox()
      click(doneButton())
      await written()
      expect(island.get().errors.map((e) => e.title)).toEqual([
        "Could not save the presentation themes",
      ])
    })

    it("a failed save puts back only its own theme, not a delete made while it was out", async () => {
      let release!: () => void
      disk.hold = new Promise<void>((r) => (release = r))
      const mine: PresentationTheme = { ...BUILTIN, id: "mine", name: "Mine", builtin: false }
      act(() => usePresentationStore.setState((s) => ({ themes: [...s.themes, mine] })))
      addTextBox()
      click(doneButton())
      await written()
      act(() => ps().deleteTheme("mine"))
      disk.fail = true
      release()
      await written()
      expect(presThemeUi.get().saving).toBe("failed")
      expect(ps().themes.map((t) => t.id)).toEqual(BUILTIN_PRESENTATION_THEMES.map((t) => t.id))
    })

    it("Ctrl+S saves the theme", async () => {
      addTextBox()
      const canvas = document.querySelector<HTMLElement>('[aria-label^="Slide canvas"]')!
      act(() => canvas.focus())
      key(canvas, "s", { ctrlKey: true })
      await written()
      expect(disk.themeWrites).toBe(1)
      expect(bar().textContent).toContain("All changes saved")
      expect(userThemes()).toHaveLength(1)
    })

    it("names the theme from the top bar", async () => {
      click(get("button", /^Name: .*Rename$/))
      const field = get("textbox", "Name") as HTMLInputElement
      act(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        set.call(field, "Easter")
        field.dispatchEvent(new Event("input", { bubbles: true }))
      })
      key(field, "Enter")
      expect(ps().themeDraftName).toBe("Easter")
      click(doneButton())
      await written()
      expect(userThemes()[0].name).toBe("Easter")
    })
  })

  describe("leaving", () => {
    it("closes at once when nothing changed", () => {
      click(get("button", "Back"))
      expect(bs().isDesignerOpen).toBe(false)
      expect(ps().draft).toBeNull()
    })

    it("Keep editing stays", () => {
      addTextBox()
      click(get("button", "Back"))
      click(get("button", "Keep editing"))
      expect(bs().isDesignerOpen).toBe(true)
      expect(texts()).toHaveLength(1)
    })

    it("Don't save leaves and drops the draft", () => {
      addTextBox()
      click(get("button", "Back"))
      click(get("button", "Don't save"))
      expect(bs().isDesignerOpen).toBe(false)
      expect(ps().draft).toBeNull()
      expect(userThemes()).toHaveLength(0)
    })

    it("Don't save after a failed save puts the themes back", async () => {
      disk.fail = true
      addTextBox()
      click(doneButton())
      await written()
      expect(presThemeUi.get().saving).toBe("failed")
      expect(userThemes()).toHaveLength(0)
      click(get("button", "Back"))
      click(get("button", "Don't save"))
      expect(bs().isDesignerOpen).toBe(false)
      expect(userThemes()).toHaveLength(0)
      disk.fail = false
    })

    it("Save and leave goes only once the file is on disk", async () => {
      let release!: () => void
      disk.hold = new Promise<void>((r) => (release = r))
      addTextBox()
      click(get("button", "Back"))
      click(get("button", "Save and leave"))
      await written()
      expect(bs().isDesignerOpen).toBe(true)
      release()
      await written()
      expect(bs().isDesignerOpen).toBe(false)
      expect((disk.saved as PresentationTheme[]).length).toBe(1)
    })

    it("Save and leave saves an edit made while an earlier save was out", async () => {
      let release!: () => void
      disk.hold = new Promise<void>((r) => (release = r))
      addTextBox()
      click(doneButton())
      await written()
      click(get("button", "Add a heading"))
      click(get("button", "Back"))
      click(get("button", "Save and leave"))
      await written()
      expect(bs().isDesignerOpen).toBe(true)
      release()
      await written()
      expect(bs().isDesignerOpen).toBe(false)
      expect(disk.themeWrites).toBe(2)
      expect((disk.saved as PresentationTheme[])[0].master.elements).toHaveLength(2)
    })

    it("Save and leave stays open when the write fails", async () => {
      disk.fail = true
      addTextBox()
      click(get("button", "Back"))
      click(get("button", "Save and leave"))
      await written()
      expect(bs().isDesignerOpen).toBe(true)
      expect(bar().textContent).toContain("Not saved")
    })

    it("Esc never closes the Studio", () => {
      addTextBox()
      key(studio(), "Escape")
      expect(bs().isDesignerOpen).toBe(true)
      key(studio(), "Escape")
      expect(bs().isDesignerOpen).toBe(true)
    })

    it("Esc clears the selection first, then the side panel", () => {
      addTextBox()
      const id = texts()[0].id
      act(() => ps().setSelection([id]))
      act(() => studioUi.set({ panel: "transition" }))
      key(studio(), "Escape")
      expect(studioUi.get().panel).toBeNull()
      expect(ps().selectedIds).toEqual([id])
      key(studio(), "Escape")
      expect(ps().selectedIds).toEqual([])
    })

    it("undoing back to the opened state is not unsaved", () => {
      addTextBox()
      const canvas = document.querySelector<HTMLElement>('[aria-label^="Slide canvas"]')!
      act(() => canvas.focus())
      expect(isDirty()).toBe(true)
      key(canvas, "z", { ctrlKey: true })
      expect(texts()).toHaveLength(0)
      expect(isDirty()).toBe(false)
      click(get("button", "Back"))
      expect(bs().isDesignerOpen).toBe(false)
    })

    it("a theme opened while a save is out is not unsaved when the save lands", async () => {
      let release!: () => void
      disk.hold = new Promise<void>((r) => (release = r))
      addTextBox()
      click(doneButton())
      await written()
      const other = ps().themes.find((t) => t.builtin && t.id !== open())!
      act(() => openTheme(other.id))
      expect(isDirty()).toBe(false)
      release()
      await written()
      expect(ps().themeEditingId).toBe(other.id)
      expect(isDirty()).toBe(false)
    })

    it("a save that fails doesn't mark a theme opened meanwhile Not saved", async () => {
      let release!: () => void
      disk.hold = new Promise<void>((r) => (release = r))
      disk.fail = true
      addTextBox()
      click(doneButton())
      await written()
      act(() => openTheme(ps().themes.find((t) => t.builtin && t.id !== open())!.id))
      release()
      await written()
      expect(isDirty()).toBe(false)
      addTextBox()
      expect(bar().textContent).toContain("Unsaved changes")
    })

    it("zooms out from the size on the stage after another theme is opened", () => {
      act(() => openTheme(ps().themes.find((t) => t.builtin && t.id !== open())!.id))
      const page = document.querySelector<HTMLElement>("[data-studio-canvas]")!
      // The stage fits the slide at 59%, so the next step out is 50%.
      expect(Math.round(parseFloat(page.style.width) / 19.2)).toBe(59)
      key(studio(), "-", { ctrlKey: true })
      expect(Math.round(parseFloat(page.style.width) / 19.2)).toBe(50)
    })

    it("Delete removes the selected element and undo brings it back", () => {
      addTextBox()
      act(() => ps().setSelection([texts()[0].id]))
      const canvas = document.querySelector<HTMLElement>('[aria-label^="Slide canvas"]')!
      act(() => canvas.focus())
      key(canvas, "Delete")
      expect(texts()).toHaveLength(0)
      key(canvas, "z", { ctrlKey: true })
      expect(texts()).toHaveLength(1)
      key(canvas, "z", { ctrlKey: true, shiftKey: true })
      expect(texts()).toHaveLength(0)
    })
  })

  describe("the kind switch", () => {
    it("goes to Scripture and back to Presentation", () => {
      switchTo("Scripture")
      expect(bs().designerTab).toBe("scripture")
      expect(ps().draft).toBeNull()
      expect(get("dialog", "Scripture theme studio")).toBeTruthy()
      key(get("button", /^Scripture$/), "Enter")
      click(get("menuitem", "Presentation"))
      expect(bs().designerTab).toBe("presentation")
      expect(studio()).toBeTruthy()
      expect(open()).toBe(BUILTIN.id)
    })

    it("asks first with unsaved changes, and Keep editing stays", () => {
      addTextBox()
      switchTo("Song")
      expect(get("button", "Keep editing")).toBeTruthy()
      click(get("button", "Keep editing"))
      expect(bs().designerTab).toBe("presentation")
      expect(texts()).toHaveLength(1)
    })

    it("asks first with unsaved changes, and Don't save moves on", () => {
      addTextBox()
      switchTo("Song")
      click(get("button", "Don't save"))
      expect(bs().designerTab).toBe("song")
      expect(ps().draft).toBeNull()
    })

    it("Save and leave saves the theme, then moves on", async () => {
      addTextBox()
      switchTo("Scripture")
      click(get("button", "Save and leave"))
      await written()
      expect(bs().designerTab).toBe("scripture")
      expect(userThemes()).toHaveLength(1)
    })
  })

  describe("themes", () => {
    it("makes a new theme and sets it as the default", async () => {
      click(get("button", "New theme"))
      expect(open()).toBe("new")
      expect(ps().themeDraftName).toBe("New theme")
      addTextBox()
      click(doneButton())
      await written()
      const mine = userThemes()[0]
      click(get("button", "Themes"))
      click(get(`button`, `Use ${mine.name} for new presentations`))
      expect(ps().defaultPresentationThemeId).toBe(mine.id)
      expect(document.body.textContent).toContain("Presentation theme · Used for new presentations")
    })

    it("says a new theme isn't saved until it is, even with nothing changed on it", async () => {
      click(get("button", "New theme"))
      expect(get("status", /Unsaved changes/)).toBeTruthy()
      // Leaving would lose it, so it asks.
      switchTo("Scripture")
      click(get("button", "Keep editing"))
      expect(open()).toBe("new")

      click(doneButton())
      await written()
      expect(userThemes().map((t) => t.name)).toEqual(["New theme"])
      expect(get("status", /All changes saved/)).toBeTruthy()
    })

    it("deletes one of your themes after a question, and not a built-in", async () => {
      addTextBox()
      click(doneButton())
      await written()
      const mine = userThemes()[0]
      click(get("button", "Themes"))
      // Only your own theme has Delete.
      expect(all("button", /^Delete /)).toHaveLength(1)
      click(get("button", `Delete ${mine.name}`))
      click(get("button", "Keep it"))
      expect(userThemes()).toHaveLength(1)
      click(get("button", `Delete ${mine.name}`))
      click(get("button", "Delete theme"))
      expect(userThemes()).toHaveLength(0)
      // The open theme went, so the default is open instead.
      expect(open()).toBe(BUILTIN.id)
    })

    it("gives the keys to the slide when the theme whose bin was pressed is gone", async () => {
      addTextBox()
      click(doneButton())
      await written()
      const mine = userThemes()[0]
      click(get("button", "Themes"))
      const bin = get("button", `Delete ${mine.name}`)
      act(() => bin.focus())
      click(bin)
      const yes = get("button", "Delete theme")
      act(() => yes.focus())
      click(yes)
      await written(32)
      expect(document.activeElement).toBe(document.querySelector("[data-studio-canvas]"))
    })

    it("sends the default back to the first built-in when its theme is deleted", async () => {
      addTextBox()
      click(doneButton())
      await written()
      const mine = userThemes()[0]
      act(() => ps().setDefaultPresentationTheme(mine.id))
      click(get("button", "Themes"))
      click(get("button", `Delete ${mine.name}`))
      expect(get("alertdialog", /^Delete /).textContent).toContain(
        `${BUILTIN.name} takes its place`,
      )
      click(get("button", "Delete theme"))
      expect(ps().defaultPresentationThemeId).toBe(BUILTIN.id)
    })
  })

  describe("default styles", () => {
    function typeInto(field: HTMLInputElement, value: string) {
      act(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        set.call(field, value)
        field.dispatchEvent(new Event("input", { bubbles: true }))
      })
      key(field, "Enter")
    }
    const last = <T extends SlideElement>(type: T["type"]) =>
      master()
        .elements.filter((e) => e.type === type)
        .at(-1) as T

    it("reach a new body text box from the Text drawer, and leave a heading's size alone", () => {
      act(() => studioUi.set({ panel: "defaults" }))
      typeInto(get("textbox", "Size") as HTMLInputElement, "133")
      click(get("button", "700"))
      click(get("button", "Align right"))
      expect(master().textDefaults).toMatchObject({
        fontSize: 133,
        fontWeight: 700,
        align: "right",
      })
      click(get("button", "Text"))
      click(get("button", "Add body text"))
      expect(last<TextElement>("text")).toMatchObject({
        fontSize: 133,
        fontWeight: 700,
        align: "right",
      })
      click(get("button", "Add a heading"))
      expect(last<TextElement>("text")).toMatchObject({
        fontSize: 120,
        fontWeight: 700,
        align: "right",
      })
      click(get("button", "Add a subheading"))
      expect(last<TextElement>("text")).toMatchObject({ fontSize: 72, fontWeight: 600 })
    })

    it("set the shape fill and radius for a new shape from the Elements drawer", () => {
      act(() => studioUi.set({ panel: "defaults" }))
      typeInto(get("textbox", "Corner radius") as HTMLInputElement, "40")
      act(() => ps().updateMasterShapeDefaults({ fill: "#ff7a00" }))
      expect(master().shapeDefaults).toMatchObject({ radius: 40, fill: "#ff7a00" })
      click(get("button", "Elements"))
      click(get("button", "Add square"))
      expect(last<ShapeElement>("shape")).toMatchObject({ radius: 40, fill: "#ff7a00" })
      click(get("button", "Add circle"))
      expect(last<ShapeElement>("shape").fill).toBe("#ff7a00")
      // The rounded square keeps its own corners, and the card keeps its own look.
      click(get("button", "Add rounded square"))
      expect(last<ShapeElement>("shape")).toMatchObject({ radius: 60, fill: "#ff7a00" })
      click(get("button", "Add card"))
      expect(last<ShapeElement>("shape")).toMatchObject({ radius: 40, fill: "#000000" })
    })

    it("show what a new box gets when nothing is set", () => {
      act(() => studioUi.set({ panel: "defaults" }))
      expect((get("textbox", "Size") as HTMLInputElement).value).toBe("48")
      expect(get("button", "400").getAttribute("aria-pressed")).toBe("true")
      expect(get("button", "Fill: #ffffff")).toBeTruthy()
      expect((get("textbox", "Corner radius") as HTMLInputElement).value).toBe("0")
    })

    it("make a whole colour drag one undo step", () => {
      act(() => studioUi.set({ panel: "defaults" }))
      click(get("button", /^Text colour: /))
      const square = get("slider", "Saturation and brightness")
      square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
      square.hasPointerCapture = () => true
      const before = ps().past.length
      pointer(square, "pointerdown", { clientX: 20, clientY: 20 })
      pointer(square, "pointermove", { clientX: 40, clientY: 30 })
      pointer(square, "pointermove", { clientX: 60, clientY: 40 })
      pointer(square, "pointerup", { clientX: 70, clientY: 50 })
      expect(ps().past).toHaveLength(before + 1)
      expect(master().textDefaults.color).not.toBe("#ffffff")
    })

    it("open from the toolbar when nothing is selected", () => {
      click(get("button", "Default styles"))
      expect(studioUi.get().panel).toBe("defaults")
      expect(
        get("button", "Text colour: " + (master().textDefaults.color ?? "#ffffff")),
      ).toBeTruthy()
    })
  })

  describe("the master transition", () => {
    it("is saved in the theme", async () => {
      click(get("button", "Transition"))
      const panel = get("complementary", "Transition")
      expect(panel.textContent).toContain("Pick one to give this theme its own.")
      click(get("button", "Fade"))
      expect(master().transition?.type).toBe("fade")
      expect(panel.textContent).not.toContain("the default in Screens")
      click(doneButton())
      await written()
      expect(userThemes()[0].master.transition?.type).toBe("fade")
    })
  })

  describe("what comes after", () => {
    it("opens the deck Studio normally once the theme Studio closes", async () => {
      addTextBox()
      act(() => ps().setSelection([texts()[0].id]))
      click(doneButton())
      await written()
      act(() => ps().setDefaultPresentationTheme(userThemes()[0].id))
      click(get("button", "Back"))
      expect(ps().draft).toBeNull()
      act(() => ps().openNew())
      await written()
      expect(ps().masterMode).toBe(false)
      expect(ps().past).toHaveLength(0)
      expect(ps().future).toHaveLength(0)
      expect(ps().selectedIds).toEqual([])
      expect(ps().themeEditingId).toBeNull()
      expect(ps().draft!.master.elements).toHaveLength(1)
    })

    it("gives a deck made from a theme with defaults its shape and body text styles", async () => {
      act(() => studioUi.set({ panel: "defaults" }))
      act(() => {
        ps().updateMasterShapeDefaults({ fill: "#ff7a00" })
        ps().updateMasterTextDefaults({ fontSize: 133, color: "#112233" })
      })
      click(doneButton())
      await written()
      act(() => ps().setDefaultPresentationTheme(userThemes()[0].id))
      click(get("button", "Back"))
      act(() => ps().openNew())
      click(get("button", "Elements"))
      click(get("button", "Add square"))
      click(get("button", "Text"))
      click(get("button", "Add body text"))
      const [square, body] = ps().draft!.slides[0].elements as [ShapeElement, TextElement]
      expect(square.fill).toBe("#ff7a00")
      expect(body).toMatchObject({ fontSize: 133, color: "#112233" })
    })

    it("draws a saved default theme's elements on a new deck", async () => {
      addTextBox()
      click(doneButton())
      await written()
      act(() => ps().setDefaultPresentationTheme(userThemes()[0].id))
      click(get("button", "Back"))
      act(() => ps().openNew())
      expect(ps().draft!.master.elements).toHaveLength(1)
    })
  })
})

describe("Sermon summary theme Studio", () => {
  beforeEach(() => {
    act(() => usePresentationStore.setState({ themes: [...ALL_BUILTIN_THEMES] }))
    switchTo("Sermon summary")
  })

  const radio = (group: string, name: string) =>
    [
      ...document.body.querySelectorAll<HTMLElement>(
        `[role="radiogroup"][aria-label="${group}"] [role="radio"]`,
      ),
    ].find((el) => el.textContent === name)!

  it("opens a built-in summary theme as a copy named Notes copy", () => {
    expect(bs().designerTab).toBe("summary")
    expect(ps().themeDraftKind).toBe("summary")
    expect(ps().themeDraftName).toBe("Notes copy")
    expect(document.body.textContent).toContain("Sermon summary theme")
  })

  it("greys out With title, with the tip, while the sermon title is Off", () => {
    click(get("button", "Text"))
    click(radio("Sermon title", "Off"))
    const withTitle = radio("Point number", "With title") as HTMLButtonElement
    expect(withTitle.disabled).toBe(true)
    expect(withTitle.parentElement!.getAttribute("title")).toBe("Turn the sermon title on first")
    click(radio("Sermon title", "Top"))
    expect((radio("Point number", "With title") as HTMLButtonElement).disabled).toBe(false)
  })

  it("moves between a role's places with the arrow keys", () => {
    click(get("button", "Text"))
    click(radio("Sermon title", "Off"))
    click(radio("Point number", "Off"))
    const at = radio("Point number", "Off")
    act(() => at.focus())
    act(() => {
      at.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))
      vi.advanceTimersByTime(0)
    })
    expect(document.activeElement).toBe(radio("Point number", "Big"))
    expect(master().summary!.number).toBe("big")
  })

  it("leaves an Off role out of the master's sample", () => {
    click(get("button", "Text"))
    click(radio("Sermon title", "Off"))
    click(radio("Point number", "Off"))
    expect(master().summary).toMatchObject({ title: "off", number: "off" })
  })

  it("marks Today's summary hard to read on its chip, the same as the line below", () => {
    act(() =>
      useSermonSummaryStore.setState({ paragraphs: ["Grace comes first."], title: "Grace" }),
    )
    act(() =>
      usePresentationStore.setState((s) => ({
        draft: {
          ...s.draft!,
          master: {
            ...s.draft!.master,
            background: { type: "solid", color: "#2a2620", gradient: null, image: null },
          },
        },
      })),
    )
    click(get("button", /^Today's summary/))
    expect(document.body.textContent).toContain("Hard to read · Today's summary")
    expect(get("button", /^Today's summary/).getAttribute("aria-label")).toBe(
      "Today's summary, hard to read",
    )
    act(() => useSermonSummaryStore.setState({ paragraphs: [], title: "" }))
  })

  it("says Part 1 of N under the long sample, for the operator only", () => {
    click(get("button", /^Long point/))
    expect(document.querySelector('[data-testid="part-note"]')?.textContent).toMatch(/Part 1 of \d/)
  })
})
