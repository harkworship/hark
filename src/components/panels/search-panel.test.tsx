// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Book, Verse } from "@/types"

const john: Book = {
  id: 43,
  translation_id: 1,
  book_number: 43,
  name: "John",
  abbreviation: "Jn",
  testament: "NT",
}

function chapter(n: number, translation = 1): Verse[] {
  return Array.from({ length: 20 }, (_, i) => ({
    id: (translation - 1) * 10000 + n * 100 + i + 1,
    translation_id: translation,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: n,
    verse: i + 1,
    text: `verse ${i + 1}`,
  }))
}

// With holdNextChapter set, the next get_chapter reply waits for release().
// The Bible panel asks first when a reference is typed, before the quick box
// list, so this holds the panel's lookup and lets the list's go through.
let holdNextChapter = false
let release: () => void = () => {}
// Every get_chapter for this translation waits for releaseTranslation().
let holdTranslation: number | null = null
let held: Array<() => void> = []
// The Context tab's search hits, each with text from the translation searched.
// Like Rust, that is the id the panel sent, or the active one without it.
let semanticHits = false
// With holdSemantic set, the next semantic_search reply waits for releaseSemantic().
let holdSemantic = false
let releaseSemantic: () => void = () => {}
const releaseTranslation = () => {
  holdTranslation = null
  held.forEach((reply) => reply())
  held = []
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { chapter: number; translationId?: number }) => {
    if (cmd === "list_books") return Promise.resolve([john])
    if (cmd === "get_chapter") {
      const verses = chapter(args!.chapter, args!.translationId)
      if (args!.translationId === holdTranslation)
        return new Promise<Verse[]>((resolve) => held.push(() => resolve(verses)))
      if (!holdNextChapter) return Promise.resolve(verses)
      holdNextChapter = false
      return new Promise<Verse[]>((resolve) => {
        release = () => resolve(verses)
      })
    }
    if (cmd === "semantic_search") {
      const reply = () =>
        semanticHits
          ? [
              {
                verse_ref: "John 3:16",
                verse_text: `God so loved, in ${args?.translationId ?? useBibleStore.getState().activeTranslationId}`,
                book_name: "John",
                book_number: 43,
                chapter: 3,
                verse: 16,
                similarity: 0.9,
              },
            ]
          : null
      if (!holdSemantic) return Promise.resolve(reply())
      holdSemantic = false
      return new Promise((resolve) => {
        releaseSemantic = () => resolve(reply())
      })
    }
    if (cmd === "list_translations") return Promise.resolve([])
    // The song, media and slide tabs list into arrays.
    if (cmd.startsWith("list_") || cmd.startsWith("search_")) return Promise.resolve([])
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import type { SongScheduleItem } from "@/types"
import { SearchPanel } from "./search-panel"

const hymn: SongScheduleItem = {
  kind: "song",
  id: "s-sda-1",
  songId: 1,
  hymnalSlug: "sda",
  number: 1,
  title: "Praise to the Lord",
  sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "Praise to the Lord" }],
  source: "manual",
  confidence: 1,
  addedAt: 0,
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

function quickBox(): HTMLInputElement {
  return document.querySelector<HTMLInputElement>('input[placeholder^="Type"]')!
}

/** Type into the quick box the way React sees a keystroke. */
function type(value: string) {
  const input = quickBox()
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function press(key: string) {
  act(() => {
    quickBox().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
  })
}

function bookSearchButton(): HTMLButtonElement {
  return [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Book search"),
  )!
}

describe("Bible panel navigation", () => {
  let root: Root
  let field: HTMLInputElement

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    holdNextChapter = false
    holdTranslation = null
    held = []
    semanticHits = false
    holdSemantic = false
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
    })
    useScheduleStore.setState({ cuedItem: null })
    document.body.innerHTML = ""
    field = document.body.appendChild(document.createElement("input"))
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    await settle()
    field.focus()
  })

  afterEach(() => act(() => root.unmount()))

  it("leaves focus in the field the operator is typing in when a detection lands", async () => {
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, cue: false }),
    )
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(document.activeElement).toBe(field)
  })

  it("keeps focus in the field when the operator's own navigation lands late", async () => {
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 1 }),
    )
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(1)
    expect(document.activeElement).toBe(field)
  })

  it("takes focus when the operator navigates from outside a field", async () => {
    field.blur()
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, focus: true }),
    )
    await settle()

    expect(document.activeElement?.getAttribute("data-slot")).toBe("search-panel")
  })

  it("leaves focus on the button the operator tabbed to while a typed reference loads", async () => {
    quickBox().focus()
    holdNextChapter = true
    type("John 3:16")
    await settle()

    const button = bookSearchButton()
    button.focus()
    release()
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(document.activeElement).toBe(button)
  })

  it("does not take focus when the operator moved it during an explicit navigation", async () => {
    field.blur()
    holdNextChapter = true
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, focus: true }),
    )
    const button = bookSearchButton()
    button.focus()
    release()
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(document.activeElement).toBe(button)
  })

  it("takes focus after a picked suggestion closes the list", async () => {
    quickBox().focus()
    type("John 3")
    await settle()
    const pick = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("16"),
    )!
    holdNextChapter = true
    pick.focus()
    act(() => pick.click())
    await settle()
    expect(pick.isConnected).toBe(false)
    release()
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(document.activeElement?.getAttribute("data-slot")).toBe("search-panel")
  })

  it("keeps a submitted passage in Preview when the typed verse's chapter lands late", async () => {
    quickBox().focus()
    holdNextChapter = true
    type("John 3:16")
    await settle()
    type("John 3:16-19")
    await settle()
    press("Enter")
    await settle()
    expect(useScheduleStore.getState().cuedItem).toMatchObject({ reference: "John 3:16–19" })

    release()
    await settle()

    expect(useScheduleStore.getState().cuedItem).toMatchObject({ reference: "John 3:16–19" })
  })

  it("keeps a song cued from the schedule when a navigation's chapter lands late", async () => {
    useScheduleStore.setState({ items: [hymn] })
    holdNextChapter = true
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 5, verse: 2 }),
    )
    await settle()

    // The operator clicks the hymn in the schedule while John 5 loads.
    act(() => scheduleActions.selectItem("s-sda-1"))
    release()
    await settle()

    expect(useScheduleStore.getState().cuedItem).toMatchObject({ id: "s-sda-1" })
    // The panel still follows the navigation, it just does not cue it.
    expect(useBibleStore.getState().selectedVerse).toMatchObject({ chapter: 5, verse: 2 })
  })

  it("keeps a song cued meanwhile when a submitted passage's chapter lands late", async () => {
    useScheduleStore.setState({ items: [hymn] })
    quickBox().focus()
    type("John 7:1-3")
    // Enter before the quick box has the chapter, so the passage asks for it.
    holdNextChapter = true
    press("Enter")
    act(() => scheduleActions.selectItem("s-sda-1"))
    release()
    await settle()

    expect(useScheduleStore.getState().cuedItem).toMatchObject({ id: "s-sda-1" })
  })

  it("cues a passage from the new translation while its chapter is still loading", async () => {
    quickBox().focus()
    // "John 3:" fills the quick box list with John 3 in translation 1.
    type("John 3:")
    await settle()
    type("John 3:16-18")
    await settle()

    // The operator switches translation, then presses Enter before the
    // quick box has John 3 in the new one.
    holdTranslation = 2
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    press("Enter")
    await settle()
    releaseTranslation()
    await settle()

    const cued = useScheduleStore.getState().cuedItem
    expect(cued).toMatchObject({ reference: "John 3:16–18" })
    expect(cued?.kind === "scripture" && cued.verses.map((v) => v.translation_id)).toEqual([
      2, 2, 2,
    ])
  })

  it("hides the quick box's old chapter while the next one loads", async () => {
    const quickRow = (verse: number) =>
      [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.startsWith(`${verse}verse`),
      )
    quickBox().focus()
    type("John 3:")
    await settle()
    const old = quickRow(16)!
    expect(old).toBeDefined()

    holdNextChapter = true
    type("John 4:")
    await settle()

    // John 3 is not offered while John 4 loads, and its row picks nothing.
    expect(quickRow(16)).toBeUndefined()
    const navigation = useBibleStore.getState().pendingNavigation
    act(() => old.click())
    await settle()
    expect(useBibleStore.getState().pendingNavigation).toBe(navigation)
    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(useBibleStore.getState().selectedVerse).toBeNull()

    release()
    await settle()
    act(() => quickRow(16)!.click())
    await settle()
    expect(useBibleStore.getState().selectedVerse).toMatchObject({ chapter: 4, verse: 16 })
  })

  it("hides the quick box's chapter while another translation of it loads", async () => {
    const quickRow = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("16verse"))
    quickBox().focus()
    type("John 3:")
    await settle()
    expect(quickRow()).toBeDefined()

    holdTranslation = 2
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    expect(quickRow()).toBeUndefined()

    releaseTranslation()
    await settle()
    act(() => quickRow()!.click())
    await settle()
    expect(useBibleStore.getState().selectedVerse).toMatchObject({ translation_id: 2, verse: 16 })
  })

  it("does not cue the old verse number in a chapter that lacks the typed verse", async () => {
    useScheduleStore.setState({ items: [hymn] })
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    expect(useScheduleStore.getState().cuedItem).toMatchObject({ reference: "John 3:16" })

    // John 4 has no verse 99. The operator cues a hymn while John 4 loads.
    quickBox().focus()
    holdNextChapter = true
    type("John 4:99")
    await settle()
    act(() => scheduleActions.selectItem("s-sda-1"))
    release()
    await settle()

    expect(useScheduleStore.getState().cuedItem).toMatchObject({ id: "s-sda-1" })
    // John 3:16 stays the selection. John 4:16 is not selected in its place.
    expect(useBibleStore.getState().selectedVerse).toMatchObject({ chapter: 3, verse: 16 })
  })

  it("follows the selected verse into another translation without cueing it", async () => {
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    useScheduleStore.setState({ items: [hymn] })
    act(() => scheduleActions.selectItem("s-sda-1"))

    // The same chapter arrives in another translation, with other ids.
    const other = chapter(3).map((v) => ({ ...v, id: v.id + 5000, translation_id: 2 }))
    act(() => useBibleStore.getState().setCurrentChapter(other))
    await settle()

    expect(useBibleStore.getState().selectedVerse).toMatchObject({ id: 5316, verse: 16 })
    expect(useScheduleStore.getState().cuedItem).toMatchObject({ id: "s-sda-1" })
  })

  /** The row for a verse number in the list on screen. */
  function row(verse: number): HTMLElement {
    return [...document.querySelectorAll<HTMLElement>('[id^="verse-"]')].find(
      (el) => el.querySelector("span")?.textContent === String(verse),
    )!
  }

  function doubleClick(el: HTMLElement) {
    act(() => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }))
      el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }))
    })
  }

  async function openJohn3() {
    useBroadcastStore.setState({ program: null, programMedia: null, programSlide: null })
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 1, cue: false }),
    )
    await settle()
    expect(row(16)).toBeDefined()
  }

  it("takes a verse to Program on double-click once its chapter has loaded", async () => {
    await openJohn3()
    doubleClick(row(16))
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:16 /)
  })

  it("does not take an old row to Program while the next chapter loads", async () => {
    await openJohn3()
    holdNextChapter = true
    const next = document
      .querySelector<HTMLElement>("h3")!
      .parentElement!.querySelectorAll("button")[1]
    act(() => next.click())
    await settle()

    // John 3 is still on screen while John 4 loads.
    doubleClick(row(16))
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(useScheduleStore.getState().cuedItem).toBeNull()

    release()
    await settle()
    doubleClick(row(16))
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 4:16 /)
  })

  it("does not take an old row to Program while another translation loads", async () => {
    await openJohn3()
    holdTranslation = 2
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()

    doubleClick(row(16))
    expect(useBroadcastStore.getState().program).toBeNull()

    releaseTranslation()
    await settle()
    doubleClick(row(16))
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:16 /)
    const cued = useScheduleStore.getState().cuedItem
    expect(cued?.kind === "scripture" && cued.verses[0].translation_id).toBe(2)
  })

  it("keeps Context rows inert until the search reruns in a new translation", async () => {
    semanticHits = true
    useBroadcastStore.setState({ program: null, programMedia: null, programSlide: null })
    const contextTab = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Context search"),
    )!
    act(() => contextTab.click())
    const search = document.querySelector<HTMLInputElement>(
      'input[placeholder="Search verse text..."]',
    )!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    act(() => {
      setValue.call(search, "so loved")
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const debounce = () => act(() => new Promise<void>((r) => setTimeout(r, 300)))
    await debounce()
    const result = () =>
      [...document.querySelectorAll<HTMLElement>("p")].find((p) =>
        p.textContent?.startsWith("God so loved"),
      )!.parentElement!
    expect(result().textContent).toContain("in 1")

    // A new translation, and a click inside the debounce.
    act(() => useBibleStore.getState().setActiveTranslation(2))
    act(() => result().click())
    doubleClick(result())
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    expect(useBroadcastStore.getState().program).toBeNull()

    await debounce()
    expect(result().textContent).toContain("in 2")
    act(() => result().click())
    expect(useBibleStore.getState().selectedVerse).toMatchObject({
      translation_id: 2,
      text: "God so loved, in 2",
    })
  })

  it("files Context hits under the translation their text is in", async () => {
    semanticHits = true
    holdSemantic = true
    const contextTab = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Context search"),
    )!
    act(() => contextTab.click())
    const search = document.querySelector<HTMLInputElement>(
      'input[placeholder="Search verse text..."]',
    )!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    act(() => {
      setValue.call(search, "so loved")
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(() => new Promise<void>((r) => setTimeout(r, 300)))

    // The search in translation 1 is running when a spoken switch makes 2
    // active. The reply lands, then the operator switches back to 1 before
    // the next search runs.
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await act(async () => releaseSemantic())
    act(() => useBibleStore.getState().setActiveTranslation(1))

    const result = [...document.querySelectorAll<HTMLElement>("p")].find((p) =>
      p.textContent?.startsWith("God so loved"),
    )!.parentElement!
    act(() => result.click())
    expect(useBibleStore.getState().selectedVerse).toMatchObject({
      translation_id: 1,
      text: "God so loved, in 1",
    })
  })

  it("does not cue a typed verse dismissed with Escape while its chapter loads", async () => {
    act(() => useBroadcastStore.getState().setPreview(null))
    quickBox().focus()
    holdNextChapter = true
    type("John 3:16")
    await settle()
    press("Escape")
    expect(quickBox().value).toBe("")
    release()
    await settle()

    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(useBroadcastStore.getState().preview).toBeNull()
  })

  it("keeps a detection's navigation going when Escape clears the quick box", async () => {
    quickBox().focus()
    type("John")
    holdNextChapter = true
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 6, verse: 3 }),
    )
    await settle()
    press("Escape")
    release()
    await settle()

    expect(useScheduleStore.getState().cuedItem).toMatchObject({ reference: "John 6:3" })
  })

  it("cues the verse when nothing else was cued while its chapter loaded", async () => {
    holdNextChapter = true
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 6, verse: 3 }),
    )
    await settle()
    release()
    await settle()

    expect(useScheduleStore.getState().cuedItem).toMatchObject({ reference: "John 6:3" })
  })
})

describe("search segments", () => {
  let root: Root

  beforeEach(async () => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    await settle()
  })

  afterEach(() => act(() => root.unmount()))

  // The segment bar heads the panel. Tabs below it have pressed toggles of their own.
  const segments = () => [
    ...(document
      .querySelector('[data-slot="search-panel"]')
      ?.firstElementChild?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]") ?? []),
  ]

  it("edges every unselected segment with control-line, whichever one is selected", async () => {
    const labels = segments().map((b) => b.textContent)
    expect(labels).toEqual(["Book search", "Context search", "Hymns", "Media", "Slides"])

    for (const label of labels) {
      const pick = segments().find((b) => b.textContent === label)!
      await act(async () => pick.click())
      for (const b of segments()) {
        const on = b.textContent === label
        expect(b.getAttribute("aria-pressed"), b.textContent!).toBe(String(on))
        // The hairline is 1.2:1 on the card, so it must never be a segment's only edge.
        expect(b.className, b.textContent!).toContain(
          on ? "border-sel-edge" : "border-control-line",
        )
        expect(b.className, b.textContent!).not.toMatch(/\bborder-(border|hairline|input)\b/)
        expect(b.className, b.textContent!).toContain("focus-visible:shadow-focus")
      }
    }
  })
})
