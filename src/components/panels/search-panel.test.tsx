// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Book, Song, Verse } from "@/types"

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

/** A chapter number whose loads wait until the test releases them. */
const held = {
  chapter: 0,
  waiting: [] as (() => void)[],
  release() {
    for (const resolve of held.waiting.splice(0)) resolve()
  },
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { chapter: number; verse: number; translationId: number }) => {
    if (cmd === "list_books") return Promise.resolve([john])
    if (cmd === "get_chapter") {
      const verses = chapter(args!.chapter, args!.translationId)
      if (args!.chapter !== held.chapter) return Promise.resolve(verses)
      return new Promise((resolve) => held.waiting.push(() => resolve(verses)))
    }
    if (cmd === "get_verse") {
      return Promise.resolve(chapter(args!.chapter, args!.translationId)[args!.verse - 1])
    }
    if (cmd === "list_translations") return Promise.resolve([])
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { handleDetections } from "@/engine/detection"
import { island } from "@/engine/island"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { DetectionResult } from "@/types"
import { startKeymap } from "@/engine/keymap"
import { PreviewPanel } from "./preview-panel"
import { SearchPanel } from "./search-panel"

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

describe("Bible panel navigation", () => {
  let root: Root
  let field: HTMLInputElement

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    held.chapter = 0
    useBibleStore.setState({
      activeTranslationId: 1,
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
    })
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
    useBroadcastStore.setState({ preview: null })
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
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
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
    held.chapter = 3
    act(() => island.previewHeard())
    await settle()
    expect(preview()).toBe("KJV 3:16")

    held.release()
    await settle()
    expect(useBibleStore.getState().currentChapter[0]?.chapter).toBe(3)
    expect(preview()).toBe("KJV 3:16")
    act(() => scheduleActions.commitLive())
    expect(useBroadcastStore.getState().program?.segments[0]?.text).toBe("KJV 3:16")
  })

  it("keeps the heard verse in Preview when its chapter loads in a newly picked translation", async () => {
    await hearThenPickNiv(3, 17)
    held.chapter = 3
    act(() => island.previewHeard())
    await settle()
    expect(preview()).toBe("KJV 3:17")

    // Another translation while John 3 still loads. The verse on Preview was
    // not picked in the chapter that reloads, so it stays.
    act(() => useBibleStore.getState().setActiveTranslation(3))
    await settle()
    expect(preview()).toBe("KJV 3:17")
    held.release()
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

    held.chapter = 1
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    act(() => island.previewHeard())
    await settle()
    expect(preview()).toBe("KJV 1:5")

    held.release()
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
    held.chapter = 3
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    // The operator previews a heard song before John 3 comes back.
    act(() => scheduleActions.cueSong(song, 0))
    expect(preview()).toBe("line a")

    held.release()
    await settle()
    expect(useBibleStore.getState().currentChapter[0]?.chapter).toBe(3)
    expect(useBibleStore.getState().selectedVerse?.text).toBe("KJV 3:16")
    expect(preview()).toBe("line a")
    expect(document.activeElement).not.toBe(document.querySelector('[data-slot="search-panel"]'))
  })

  it("leaves Preview empty when a song is cued and cleared while a late chapter loads", async () => {
    field.blur()
    held.chapter = 3
    expect(preview()).toBeUndefined()
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()
    // The operator cues a song, then clears Preview, before John 3 comes back.
    act(() => scheduleActions.cueSong(song, 0))
    act(() => scheduleActions.clearCue())
    expect(preview()).toBeUndefined()

    held.release()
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
})

describe("Bible panel with Preview", () => {
  let root: Root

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
    held.chapter = 0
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

  afterEach(() => act(() => root.unmount()))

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
    held.chapter = 1
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    clear()
    act(() => scheduleActions.commitLive())
    expect(program()).toBe("on air")

    held.release()
    await settle()
    expect(useBibleStore.getState().selectedVerse?.text).toBe("NIV 1:3")
    expect(preview()).toBeUndefined()
  })

  it("previews a verse clicked while the new translation loads in that translation", async () => {
    held.chapter = 1
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    click(verseRow(4))
    expect(preview()).toBe("KJV 1:4")

    held.release()
    await settle()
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
