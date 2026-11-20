// @vitest-environment jsdom
import { Activity, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Book, Song, Translation, Verse } from "@/types"

const john: Book = {
  id: 43,
  translation_id: 1,
  book_number: 43,
  name: "John",
  abbreviation: "Jn",
  testament: "NT",
}

function chapter(n: number, translationId = 1): Verse[] {
  return Array.from({ length: 20 }, (_, i) => ({
    id: translationId * 10_000 + n * 100 + i + 1,
    translation_id: translationId,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: n,
    verse: i + 1,
    text: `${translationId === 1 ? "KJV" : "NIV"} ${n}:${i + 1}`,
  }))
}

const translations: Translation[] = [1, 2].map((id) => ({
  id,
  abbreviation: `T${id}`,
  title: `Translation ${id}`,
  language: "en",
  is_copyrighted: false,
  is_downloaded: true,
}))

// Chapter requests, and a gate that holds them back while a test needs them
// in flight. With `queue` set, each request waits until the test answers it.
const { asked, gate } = vi.hoisted(() => ({
  asked: [] as number[],
  gate: {
    held: null as null | Promise<void>,
    queue: null as null | { name: string; answer: () => void }[],
  },
}))

/** A chapter number whose loads wait until the test releases them. */
const late = {
  chapter: 0,
  waiting: [] as (() => void)[],
  release() {
    for (const resolve of late.waiting.splice(0)) resolve()
  },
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
// The backend's translation revision, which every pick bumps.
let revision = 0
const releaseTranslation = () => {
  holdTranslation = null
  held.forEach((reply) => reply())
  held = []
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { chapter: number; verse: number; translationId?: number }) => {
    if (cmd === "list_books") return Promise.resolve([john])
    if (cmd === "get_chapter") {
      const verses = chapter(args!.chapter, args!.translationId)
      asked.push(args!.chapter)
      if (gate.held || gate.queue) {
        const queue = gate.queue
        const wait = gate.held
        return (async () => {
          await wait
          if (queue) {
            await new Promise<void>((answer) =>
              queue.push({ name: `t${args!.translationId} ${args!.chapter}`, answer }),
            )
          }
          return verses
        })()
      }
      if (args!.chapter === late.chapter)
        return new Promise<Verse[]>((resolve) => late.waiting.push(() => resolve(verses)))
      if (args!.translationId === holdTranslation)
        return new Promise<Verse[]>((resolve) => held.push(() => resolve(verses)))
      if (!holdNextChapter) return Promise.resolve(verses)
      holdNextChapter = false
      return new Promise<Verse[]>((resolve) => {
        release = () => resolve(verses)
      })
    }
    if (cmd === "get_verse") {
      return Promise.resolve(chapter(args!.chapter, args!.translationId)[args!.verse - 1])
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
    if (cmd === "set_active_translation") {
      return Promise.resolve({ translation_id: args!.translationId, revision: ++revision })
    }
    if (cmd === "list_translations") return Promise.resolve(translations)
    // The song, media and slide tabs list into arrays.
    if (cmd.startsWith("list_") || cmd.startsWith("search_")) return Promise.resolve([])
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { handleDetections } from "@/engine/detection"
import { startBible } from "@/engine/bible"
import { island } from "@/engine/island"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { DetectionResult, SongScheduleItem } from "@/types"
import { startKeymap } from "@/engine/keymap"
import { PreviewPanel } from "./preview-panel"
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

// Let chapter loads finish, then wait out the frame the panel scrolls and
// takes focus in. A frame asked for earlier runs before this one, so the
// wait does not depend on how fast the machine is.
const settle = async () => {
  await act(() => new Promise<void>((r) => setTimeout(r, 0)))
  await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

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
  let stop: () => void

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    late.chapter = 0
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
      landed: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    useBroadcastStore.setState({ preview: null })
    document.body.innerHTML = ""
    field = document.body.appendChild(document.createElement("input"))
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    stop = startBible()
    await settle()
    field.focus()
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
  })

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

  // jsdom has no layout, so this checks what lets the row wrap at 1024x600.
  it("lets the tabs and the reference field wrap in a narrow piece rather than clip", () => {
    const book = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Book search",
    )!
    const tabs = book.parentElement!
    const row = tabs.parentElement!
    const fields = tabs.nextElementSibling!
    expect(row.classList).toContain("flex-wrap")
    expect(tabs.classList).toContain("flex-wrap")
    // The field asks for a usable width and goes to its own line when it can
    // not have it. It can still shrink, so it never pushes the picker out.
    expect(fields.querySelector('[role="combobox"]')).not.toBeNull()
    expect(fields.classList).toContain("basis-56")
    expect(fields.classList).toContain("min-w-0")
    expect(fields.classList).not.toContain("min-w-56")
    // In a piece under 16 rem, such as a two-column Search at 1024x600, the
    // picker goes under the field. The row is what the query measures.
    expect(row.classList).toContain("@container")
    expect(fields.classList).toContain("@max-3xs:flex-col")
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

  const preview = () => useBroadcastStore.getState().preview?.segments[0]?.text

  /** Open KJV John 1, hear a verse in KJV, then pick NIV. */
  async function hearThenPickNiv(chapterNumber: number, verse: number) {
    island.reset()
    useSettingsStore.setState({ autoTake: false })
    field.blur()
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 1, verse: 1 }),
    )
    await settle()
    const hit: DetectionResult = {
      verse_ref: `John ${chapterNumber}:${verse}`,
      verse_text: "",
      book_name: "John",
      book_number: 43,
      chapter: chapterNumber,
      verse,
      confidence: 0.95,
      source: "direct",
      auto_queued: false,
      transcript_snippet: "",
      is_chapter_only: false,
      translation_id: 1,
    }
    await act(() => handleDetections([hit]))
    expect(island.get().heard[0]?.text).toBe(`KJV ${chapterNumber}:${verse}`)
    // John 1 follows the picker.
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    expect(preview()).toBe("NIV 1:1")
  }

  it("previews the heard verse itself while its chapter loads in another translation", async () => {
    await hearThenPickNiv(3, 16)
    late.chapter = 3
    act(() => island.previewHeard())
    await settle()
    expect(preview()).toBe("KJV 3:16")

    late.release()
    await settle()
    expect(useBibleStore.getState().currentChapter[0]?.chapter).toBe(3)
    expect(preview()).toBe("KJV 3:16")
    act(() => scheduleActions.commitLive())
    expect(useBroadcastStore.getState().program?.segments[0]?.text).toBe("KJV 3:16")
  })

  it("keeps the heard verse in Preview when its chapter loads in a newly picked translation", async () => {
    await hearThenPickNiv(3, 17)
    late.chapter = 3
    act(() => island.previewHeard())
    await settle()
    expect(preview()).toBe("KJV 3:17")

    // Another translation while John 3 still loads. The verse on Preview was
    // not picked in the chapter that reloads, so it stays.
    act(() => useBibleStore.getState().setActiveTranslation(3))
    await settle()
    expect(preview()).toBe("KJV 3:17")
    late.release()
    await settle()
    expect(preview()).toBe("KJV 3:17")
  })

  it("previews the heard verse itself when it is in the chapter on screen", async () => {
    await hearThenPickNiv(1, 5)
    act(() => island.previewHeard())
    await settle()
    expect(preview()).toBe("KJV 1:5")
    const cued = useScheduleStore.getState().cuedItem
    expect(cued?.kind === "scripture" && cued.verses[0]?.translation_id).toBe(1)
  })

  it("leaves a heard verse previewed before the new translation's chapter lands", async () => {
    await hearThenPickNiv(1, 5)
    // Back to KJV John 1 with the panel's own 1:1 in Preview.
    act(() => useBibleStore.getState().setActiveTranslation(1))
    await settle()
    expect(preview()).toBe("KJV 1:1")

    late.chapter = 1
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    act(() => island.previewHeard())
    await settle()
    expect(preview()).toBe("KJV 1:5")

    late.release()
    await settle()
    expect(useBibleStore.getState().currentChapter[0]?.translation_id).toBe(2)
    expect(preview()).toBe("KJV 1:5")
    act(() => scheduleActions.commitLive())
    expect(useBroadcastStore.getState().program?.segments[0]?.text).toBe("KJV 1:5")
  })

  const song: Song = {
    id: 7,
    number: 7,
    title: "Test Hymn",
    collection: "SDA Hymnal",
    hymnalSlug: "sda",
    sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "line a" }],
  }

  it("shows a late chapter but leaves a song cued while it loaded in Preview", async () => {
    field.blur()
    late.chapter = 3
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    // The operator previews a heard song before John 3 comes back.
    act(() => scheduleActions.cueSong(song, 0))
    expect(preview()).toBe("line a")

    late.release()
    await settle()
    expect(useBibleStore.getState().currentChapter[0]?.chapter).toBe(3)
    expect(useBibleStore.getState().selectedVerse?.text).toBe("KJV 3:16")
    expect(preview()).toBe("line a")
    expect(document.activeElement).not.toBe(document.querySelector('[data-slot="search-panel"]'))
  })

  it("leaves Preview empty when a song is cued and cleared while a late chapter loads", async () => {
    field.blur()
    late.chapter = 3
    expect(preview()).toBeUndefined()
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    // The operator cues a song, then clears Preview, before John 3 comes back.
    act(() => scheduleActions.cueSong(song, 0))
    act(() => scheduleActions.clearCue())
    expect(preview()).toBeUndefined()

    late.release()
    await settle()
    expect(useBibleStore.getState().selectedVerse?.text).toBe("KJV 3:16")
    expect(preview()).toBeUndefined()
    expect(useScheduleStore.getState().cuedItem).toBeNull()
  })

  it.each([
    ["a song", () => scheduleActions.cueSong(song, 0), "line a"],
    ["nothing", () => {}, undefined],
  ])(
    "keeps %s in Preview when the panel's uncued verse changes translation",
    async (_, cue, shown) => {
      act(() =>
        useBibleStore
          .getState()
          .setPendingNavigation({ bookNumber: 43, chapter: 1, verse: 1, cue: false }),
      )
      await settle()
      expect(useBibleStore.getState().selectedVerse?.text).toBe("KJV 1:1")
      act(cue)
      expect(preview()).toBe(shown)

      act(() => useBibleStore.getState().setActiveTranslation(2))
      await settle()
      expect(useBibleStore.getState().selectedVerse?.text).toBe("NIV 1:1")
      expect(preview()).toBe(shown)
    },
  )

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
        new RegExp(`^${verse}\\D`).test(b.textContent ?? ""),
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
      [...document.querySelectorAll("button")].find((b) => /^16\D/.test(b.textContent ?? ""))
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

    expect(useBibleStore.getState().selectedVerse).toMatchObject({ id: other[15].id, verse: 16 })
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

describe("Bible panel with Preview", () => {
  let root: Root
  let stopBible: () => void

  const preview = () => useBroadcastStore.getState().preview?.segments[0]?.text
  const program = () => useBroadcastStore.getState().program?.segments[0]?.text
  const verseRow = (verse: number, translationId = 1) =>
    document.getElementById(`verse-${translationId * 10_000 + 100 + verse}`)!
  const click = (el: Element) =>
    act(() => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  const clear = () => click(document.querySelector('[title="Clear preview"]')!)
  const takeButton = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Take"))!

  const song: Song = {
    id: 8,
    number: 8,
    title: "Live Hymn",
    collection: "SDA Hymnal",
    hymnalSlug: "sda",
    sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "on air" }],
  }

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    // The stage preview measures its box. jsdom has no ResizeObserver.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    late.chapter = 0
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0, liveItem: null })
    useBroadcastStore.setState({ preview: null, program: null })
    // A song is on air, so a Take that airs anything shows up.
    scheduleActions.cueSong(song, 0)
    scheduleActions.commitLive()
    useBroadcastStore.getState().setPreview(null)
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () =>
      root.render(
        <>
          <SearchPanel />
          <PreviewPanel />
        </>,
      ),
    )
    stopBible = startBible()
    await settle()
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 1, verse: 1, cue: false }),
    )
    await settle()
    click(verseRow(3))
    expect(preview()).toBe("KJV 1:3")
  })

  afterEach(() => {
    stopBible()
    act(() => root.unmount())
  })

  it("airs nothing on Take or Space after Preview is cleared", () => {
    clear()
    expect(preview()).toBeUndefined()
    expect(takeButton().disabled).toBe(true)

    act(() => scheduleActions.commitLive())
    const stop = startKeymap()
    try {
      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            code: "Space",
            key: " ",
            bubbles: true,
            cancelable: true,
          }),
        )
      })
    } finally {
      stop()
    }
    expect(program()).toBe("on air")
    expect(useScheduleStore.getState().liveItem?.kind).toBe("song")
  })

  it("keeps Preview empty when the translation changes after a clear", async () => {
    clear()
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    expect(useBibleStore.getState().selectedVerse?.text).toBe("NIV 1:3")
    expect(preview()).toBeUndefined()
  })

  it("keeps Preview empty when it is cleared while the new translation loads", async () => {
    late.chapter = 1
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    clear()
    act(() => scheduleActions.commitLive())
    expect(program()).toBe("on air")

    late.release()
    await settle()
    expect(useBibleStore.getState().selectedVerse?.text).toBe("NIV 1:3")
    expect(preview()).toBeUndefined()
  })

  it("previews a verse clicked while the new translation loads in that translation", async () => {
    late.chapter = 1
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    // The shell greys out the old rows while the chapter loads, so this click
    // does nothing. It cannot preview the old translation's verse.
    click(verseRow(4))
    expect(preview()).toBe("KJV 1:3")

    late.release()
    await settle()
    click(verseRow(4, 2))
    expect(useBibleStore.getState().selectedVerse?.text).toBe("NIV 1:4")
    expect(preview()).toBe("NIV 1:4")
  })

  it("leaves the panel's cue alone when a verse it did not cue changes translation", async () => {
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, cue: false }),
    )
    await settle()
    expect(useBibleStore.getState().selectedVerse?.text).toBe("KJV 3:16")

    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    expect(useBibleStore.getState().selectedVerse?.text).toBe("NIV 3:16")
    expect(preview()).toBe("KJV 1:3")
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

describe("a translation that loads while Search is off the desk", () => {
  let root: Root
  let stop: () => void
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SearchPanel />
        </Activity>,
      ),
    )
  const cuedReference = () => {
    const cued = useScheduleStore.getState().cuedItem
    return cued?.kind === "scripture"
      ? `${cued.reference} t${cued.verses[0]!.translation_id}`
      : null
  }

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    useBroadcastStore.setState({ preview: null })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await show(true)
    stop = startBible()
    await settle()
    // The operator picks John 3:16, which cues it.
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    expect(cuedReference()).toBe("John 3:16 t1")
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
  })

  it("leaves a newer Preview cue alone when Search comes back", async () => {
    await show(false)
    act(() => scheduleActions.cueVerse(chapter(4)[0]!, "John 4:1"))
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    await show(true)
    await settle()

    expect(cuedReference()).toBe("John 4:1 t1")
    // The selection still follows the new translation.
    expect(useBibleStore.getState().selectedVerse?.id).toBe(20316)
  })

  it("cues the new wording when Preview still holds the verse", async () => {
    await show(false)
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    await show(true)
    await settle()

    expect(cuedReference()).toBe("John 3:16 t2")
    // The translation picker coming back does not reset the translation.
    expect(useBibleStore.getState().activeTranslationId).toBe(2)
  })
})

describe("a translation picked while a turned chapter loads", () => {
  let root: Root
  let stop: () => void

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    stop = startBible()
    await settle()
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 1, verse: 1, cue: false }),
    )
    await settle()
  })

  afterEach(() => {
    // Answer anything a failed test left waiting, so it can not hold up the next.
    for (const q of gate.queue ?? []) q.answer()
    gate.queue = null
    stop()
    act(() => root.unmount())
  })

  const heading = () => document.querySelector("h3")!.textContent
  const shownChapter = () => {
    const head = useBibleStore.getState().currentChapter[0]!
    return `t${head.translation_id} ${head.chapter}`
  }

  async function turnThenTranslate() {
    const queue: { name: string; answer: () => void }[] = []
    gate.queue = queue
    const next = document.querySelector("h3")!.nextElementSibling!.querySelectorAll("button")[1]!
    act(() => next.click())
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    return queue
  }

  it("loads the turned chapter in the new translation when the replies come in order", async () => {
    expect(shownChapter()).toBe("t1 1")
    const queue = await turnThenTranslate()
    expect(queue.map((q) => q.name)).toEqual(["t1 2", "t2 2"])
    for (const q of queue) q.answer()
    await settle()

    expect(heading()).toBe("John 2")
    expect(shownChapter()).toBe("t2 2")
  })

  it("loads the turned chapter in the new translation when the replies come reversed", async () => {
    const queue = await turnThenTranslate()
    for (const q of [...queue].reverse()) {
      q.answer()
      await settle()
    }

    expect(heading()).toBe("John 2")
    expect(shownChapter()).toBe("t2 2")
  })
})

describe("a hand turn while a navigation to the same chapter loads", () => {
  let root: Root
  let stop: () => void

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    stop = startBible()
    await settle()
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 1, verse: 1, cue: false }),
    )
    await settle()
  })

  afterEach(() => {
    for (const q of gate.queue ?? []) q.answer()
    gate.queue = null
    stop()
    act(() => root.unmount())
  })

  it("does not cue the navigation's verse once the operator turned to its chapter", async () => {
    const queue: { name: string; answer: () => void }[] = []
    gate.queue = queue
    // A detection asks for John 2:16. While it loads, the operator turns
    // from John 1 to John 2 by hand.
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 2, verse: 16 }),
    )
    const next = document.querySelector("h3")!.nextElementSibling!.querySelectorAll("button")[1]!
    act(() => next.click())
    await settle()
    // Both share the one request.
    expect(queue.map((q) => q.name)).toEqual(["t1 2"])
    queue[0]!.answer()
    await settle()

    expect(document.querySelector("h3")!.textContent).toBe("John 2")
    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(useBibleStore.getState().selectedVerse?.verse).not.toBe(16)
    expect(useBibleStore.getState().pendingNavigation).toBeNull()
  })
})

describe("the quick box's chapter list", () => {
  let root: Root
  let stop: () => void
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SearchPanel />
        </Activity>,
      ),
    )

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await show(true)
    stop = startBible()
    await settle()
  })

  afterEach(() => {
    gate.held = null
    stop()
    act(() => root.unmount())
  })

  it("asks for a chapter once when Search is hidden and back while it loads", async () => {
    let release = () => {}
    gate.held = new Promise<void>((r) => (release = r))
    asked.length = 0
    const box = document.querySelector<HTMLInputElement>('input[placeholder^="Type:"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        box,
        "John 5:",
      )
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await settle()
    expect(asked).toEqual([5])

    await show(false)
    await show(true)
    await settle()
    release()
    await settle()

    expect(asked).toEqual([5])
    expect(document.body.textContent).toContain("KJV 5:20")
  })
})
