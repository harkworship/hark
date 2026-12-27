import { beforeEach, describe, expect, it, vi } from "vitest"
import type {
  MediaItem,
  Presentation,
  PresentationScheduleItem,
  Slide,
  Song,
  SongScheduleItem,
  Verse,
} from "@/types"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

import { island } from "@/engine/island"
import { notify } from "@/engine/notify"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { fetchChapter, forgetChapters } from "@/lib/chapters"
import { slidesForItem } from "@/lib/schedule-slides"
import { songDesignOf } from "@/lib/song-style"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { followLivePassage, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { oneLineScriptureTheme } from "@/test/scripture-theme"
import { verseItem } from "./items"

const verse = (n: number): Verse => ({
  id: n,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: n,
  text: `John three verse ${n}.`,
})
const CHAPTER = [1, 2, 3, 4, 5].map(verse)

const hymn = (id: number): Song => ({
  id,
  number: id,
  title: `Hymn ${id}`,
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [1, 2, 3].map((n) => ({
    position: n,
    label: `Verse ${n}`,
    kind: "verse",
    text: `hymn ${id} verse ${n}`,
  })),
})

const schedule = () => useScheduleStore.getState()
const words = (side: "preview" | "program") => {
  const frame = useBroadcastStore.getState()[side]
  return frame?.segments.map((s) => s.text).join(" ")
}

/** Verse `n` on screen, with its chapter loaded or not. */
async function showVerse(n: number, chapter: "loaded" | "missing" = "loaded") {
  if (chapter === "loaded") await fetchChapter(1, 43, 3)
  scheduleActions.showVerse(verse(n), `John 3:${n}`)
}

beforeEach(() => {
  island.reset()
  forgetChapters()
  invokeMock.mockReset()
  invokeMock.mockImplementation((cmd) =>
    Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined),
  )
  useScheduleStore.setState({ items: [], activeItemId: null, cuedItem: null, liveItem: null })
  useBroadcastStore.getState().clearProgram()
  useBroadcastStore.getState().setPreview(null)
})

describe("Page Down and Page Up in the schedule", () => {
  beforeEach(() => {
    for (const id of [1, 2, 3]) schedule().addSong(hymn(id))
    useScheduleStore.setState({ activeItemId: null, cuedItem: null })
  })
  const picked = () => {
    const { items, activeItemId, cuedItem } = schedule()
    expect(cuedItem?.id).toBe(activeItemId)
    return items.findIndex((i) => i.id === activeItemId)
  }

  it("go one row at a time from the row picked, and stop at the ends", () => {
    const rows = [
      scheduleActions.nextItem,
      scheduleActions.nextItem,
      scheduleActions.nextItem,
      scheduleActions.nextItem,
      scheduleActions.prevItem,
      scheduleActions.prevItem,
      scheduleActions.prevItem,
    ].map((move) => {
      move()
      return picked()
    })
    expect(rows).toEqual([0, 1, 2, 2, 1, 0, 0])
  })

  it("puts the only row in Preview when there is just one", () => {
    useScheduleStore.setState({ items: schedule().items.slice(0, 1) })
    scheduleActions.nextItem()
    expect(words("preview")).toBe("hymn 1 verse 1")
    scheduleActions.clearCue()
    scheduleActions.prevItem()
    expect(words("preview")).toBe("hymn 1 verse 1")
  })

  it("only change Preview", () => {
    scheduleActions.nextItem()
    scheduleActions.nextItem()
    expect(words("preview")).toBe("hymn 2 verse 1")
    expect(words("program")).toBeUndefined()
  })

  describe("with the second hymn waiting in Preview when a heard verse comes along", () => {
    beforeEach(() => {
      scheduleActions.nextItem()
      scheduleActions.commitLive()
      expect([words("program"), words("preview")]).toEqual(["hymn 1 verse 1", "hymn 2 verse 1"])
      scheduleActions.cueVerse(verse(2), "John 3:2")
    })

    it("bring the hymn back, first in place of the verse and then after it was shown", () => {
      scheduleActions.nextItem()
      expect(picked()).toBe(1)
      scheduleActions.cueVerse(verse(2), "John 3:2")
      scheduleActions.commitLive()
      expect(words("program")).toBe("John three verse 2.")
      scheduleActions.nextItem()
      expect(picked()).toBe(1)
      scheduleActions.nextItem()
      expect(picked()).toBe(2)
    })

    it("go back past it on Page Up", () => {
      scheduleActions.prevItem()
      expect(picked()).toBe(0)
    })
  })

  it("go on past a hymn the operator cleared from Preview", () => {
    scheduleActions.nextItem()
    scheduleActions.commitLive()
    scheduleActions.clearCue()
    scheduleActions.nextItem()
    expect(picked()).toBe(2)
  })

  it("don't go back to a hymn the room has seen", () => {
    scheduleActions.nextItem()
    scheduleActions.commitLive()
    scheduleActions.prevItem()
    scheduleActions.cueVerse(verse(2), "John 3:2")
    scheduleActions.nextItem()
    expect(picked()).toBe(1)
  })
})

describe("Show with three hymns in the schedule", () => {
  it("picks the next row along with Preview, so Page Down goes on from there", () => {
    for (const id of [1, 2, 3]) schedule().addSong(hymn(id))
    const picked = () => schedule().items.findIndex((i) => i.id === schedule().activeItemId)
    scheduleActions.selectItem(schedule().items[0].id)
    scheduleActions.commitLive()
    expect([words("program"), words("preview")]).toEqual(["hymn 1 verse 1", "hymn 2 verse 1"])
    expect(picked()).toBe(1)
    scheduleActions.nextItem()
    expect(words("preview")).toBe("hymn 3 verse 1")
  })
})

describe("a row dragged in the schedule", () => {
  it.each([
    ["down", 0, 2, [2, 3, 1]],
    ["one down", 0, 1, [2, 1, 3]],
    ["up", 2, 0, [3, 1, 2]],
  ])("lands on the row it was dropped on, %s", (_, from, to, order) => {
    for (const id of [1, 2, 3]) schedule().addSong(hymn(id))
    schedule().moveItem(schedule().items[from].id, to)
    expect(schedule().items.map((i) => (i as SongScheduleItem).songId)).toEqual(order)
  })

  it("changes nothing when the row went while it was held", () => {
    for (const id of [1, 2]) schedule().addSong(hymn(id))
    const before = schedule().items
    schedule().moveItem("gone", 0)
    expect(schedule().items).toEqual(before)
  })
})

describe("a clip on screen", () => {
  it("plays on through Home and End, as it has only one part", () => {
    const clip = { id: "m1", name: "Welcome", kind: "video", src: "/w.mp4" } as unknown as MediaItem
    scheduleActions.cueMedia(clip)
    scheduleActions.commitLive()
    const up = useBroadcastStore.getState()
    expect(up.programMedia?.id).toBe("m1")
    scheduleActions.lastSlide()
    scheduleActions.firstSlide()
    expect(useBroadcastStore.getState()).toBe(up)
  })
})

describe("a verse on screen and its chapter", () => {
  it("goes to the chapter's first verse on Home and its last on End", async () => {
    await showVerse(3)
    scheduleActions.lastSlide()
    expect(words("program")).toBe("John three verse 5.")
    scheduleActions.firstSlide()
    expect(words("program")).toBe("John three verse 1.")
  })

  it("puts a clicked verse on screen, but never while the screen is blank", async () => {
    await showVerse(3)
    scheduleActions.liveChapterVerse(CHAPTER[1])
    expect(words("program")).toBe("John three verse 2.")

    useBroadcastStore.getState().toggleBlack()
    scheduleActions.liveChapterVerse(CHAPTER[3])
    expect(words("program")).toBeUndefined()
    useBroadcastStore.getState().toggleBlack()
    expect(words("program")).toBe("John three verse 2.")
  })

  it("stays on its verse while the words are cleared, and offers to bring them back", async () => {
    await showVerse(3)
    useBroadcastStore.getState().toggleClear()
    for (const step of [
      () => scheduleActions.liveAdvance(1),
      () => scheduleActions.liveAdvance(-1),
      () => scheduleActions.liveChapterVerse(CHAPTER[1]),
    ]) {
      island.reset()
      step()
      expect(words("program")).toBe("John three verse 3.")
      expect(useBroadcastStore.getState().cover).toBe("clear")
      expect(island.get().notice).toMatchObject({
        title: "The words are still cleared",
        detail: "The arrows wait until you bring them back with C.",
        action: { label: "Bring back" },
      })
    }

    island.get().notice!.action!.run()
    expect(useBroadcastStore.getState().cover).toBe("none")
    expect(island.get().notice).toBeNull()
    scheduleActions.liveAdvance(1)
    expect(words("program")).toBe("John three verse 4.")
  })

  it("stays on its verse under the logo, and offers to bring it back", async () => {
    await showVerse(3)
    const logo = { id: "x", name: "Church", slideSeconds: 10, sound: false, index: 0 }
    useBroadcastStore.getState().showLogo({ ...logo, slides: [], media: null })
    scheduleActions.liveAdvance(1)
    expect(useBroadcastStore.getState().cover).toBe("logo")
    expect(island.get().notice).toMatchObject({
      title: "Your logo is still up",
      detail: "The arrows wait until you take it down with L.",
    })

    island.get().notice!.action!.run()
    expect(words("program")).toBe("John three verse 3.")
  })

  it("keeps calling the book what the first verse called it", async () => {
    await fetchChapter(1, 43, 3)
    scheduleActions.showVerse(verse(3), "Gospel of John 3:3")
    scheduleActions.liveAdvance(1)
    expect(schedule().liveItem).toMatchObject({ reference: "Gospel of John 3:4" })
  })

  it.each([
    ["the screen", "The screen didn't change. Try the step again."],
    ["Preview", "Preview didn't change. Try the step again."],
  ])("says %s stayed as it was when the chapter can't load", async (side, detail) => {
    invokeMock.mockImplementation((cmd) =>
      cmd === "get_chapter" ? Promise.reject(new Error("locked")) : Promise.resolve(),
    )
    if (side === "Preview") {
      scheduleActions.cueVerse(verse(3), "John 3:3")
      scheduleActions.previewAdvance(1)
    } else {
      await showVerse(3, "missing")
      scheduleActions.liveAdvance(1)
    }
    await vi.waitFor(() => expect(island.get().notice?.id).toBe("chapter-load"))
    expect(island.get().notice?.detail).toBe(detail)
  })
})

describe("a verse heard from the passage on screen", () => {
  const heard = (n: number, mayMove: boolean) => followLivePassage(verse(n), mayMove)

  beforeEach(() => {
    // One verse to a page.
    const theme = oneLineScriptureTheme("one-a-page", 24)
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [theme], scriptureThemeId: theme.id })
    scheduleActions.showPassage(CHAPTER.slice(0, 3), "John 3:1-3")
    return () =>
      useBroadcastStore.setState({
        themes: before.themes,
        scriptureThemeId: before.scriptureThemeId,
      })
  })

  it("turns to its page only when Hark may show things by itself", () => {
    expect(words("program")).toBe("John three verse 1.")
    expect(heard(3, false)).toBe(true)
    expect(words("program")).toBe("John three verse 1.")
    expect(heard(3, true)).toBe(true)
    expect(words("program")).toBe("John three verse 3.")
  })

  it("turns the page of a passage of only two verses too", () => {
    scheduleActions.showPassage(CHAPTER.slice(0, 2), "John 3:1-2")
    expect(heard(2, true)).toBe(true)
    expect(words("program")).toBe("John three verse 2.")
  })

  it("stays on its page while the words are cleared", () => {
    useBroadcastStore.getState().toggleClear()
    expect(heard(3, true)).toBe(true)
    expect(words("program")).toBe("John three verse 1.")
    expect(useBroadcastStore.getState().cover).toBe("clear")
  })

  it("leaves a blank screen blank, and a verse outside the passage to the heard card", () => {
    expect(heard(4, true)).toBe(false)
    useBroadcastStore.getState().toggleBlack()
    expect(heard(3, true)).toBe(true)
    expect(words("program")).toBeUndefined()
    useBroadcastStore.getState().toggleBlack()
    expect(words("program")).toBe("John three verse 1.")
  })
})

describe("a long verse in Preview while a later page of it is on screen", () => {
  it("turns to Preview's own next page, not the one after the room's", () => {
    const before = useBroadcastStore.getState()
    const theme = oneLineScriptureTheme("one-line", 12)
    useBroadcastStore.setState({ themes: [theme], scriptureThemeId: theme.id })
    try {
      const long = { ...verse(2), text: "In the start was the Word of life." }
      const pages = slidesForItem(verseItem(long, "John 3:2"), theme).map(
        ({ render }) => render.segments[0].text,
      )
      expect(pages.length).toBeGreaterThan(2)
      scheduleActions.showVerse(long, "John 3:2")
      scheduleActions.liveAdvance(1)
      expect(words("program")).toBe(pages[1])

      scheduleActions.cueVerse(long, "John 3:2")
      scheduleActions.previewAdvance(1)
      expect(words("preview")).toBe(pages[1])
      expect(words("program")).toBe(pages[1])
    } finally {
      useBroadcastStore.setState({
        themes: before.themes,
        scriptureThemeId: before.scriptureThemeId,
      })
    }
  })
})

describe("a hymn with a title slide, split again while its first words are up", () => {
  it("goes Back to the title", () => {
    const { themes, songThemeId } = useBroadcastStore.getState()
    const split = (linesPerSlide: number) => {
      const design = { ...songDesignOf(BUILTIN_THEMES[1]), titleSlide: true, linesPerSlide }
      const theme = { ...BUILTIN_THEMES[1], id: "split", song: design }
      useBroadcastStore.setState({ themes: [theme], songThemeId: theme.id })
    }
    try {
      split(2)
      const song = hymn(7)
      song.sections[0].text = "line a\nline b"
      scheduleActions.cueSong(song, 1)
      scheduleActions.commitLive()
      expect(words("program")).toBe("line a\nline b")
      split(1)
      scheduleActions.liveAdvance(-1)
      expect(useBroadcastStore.getState().program?.song?.kind).toBe("title")
    } finally {
      useBroadcastStore.setState({ themes, songThemeId })
    }
  })
})

describe("which theme draws an item", () => {
  it("is the song theme for a hymn and the scripture theme for a verse", () => {
    const [scripture, song] = BUILTIN_THEMES
    useBroadcastStore.setState({ scriptureThemeId: scripture.id, songThemeId: song.id })
    const drawn = () => {
      const sent = invokeMock.mock.calls.filter(([cmd]) => cmd === "set_live_output").at(-1)!
      return (sent[1] as { payload: { theme: { id: string } } }).payload.theme.id
    }
    // From Preview with Show, and straight to the screen as a click does.
    scheduleActions.cueSong(hymn(1), 0)
    scheduleActions.commitLive()
    expect(drawn()).toBe(song.id)
    scheduleActions.showVerse(verse(3), "John 3:3")
    expect(drawn()).toBe(scripture.id)
    scheduleActions.cueVerse(verse(4), "John 3:4")
    scheduleActions.commitLive()
    expect(drawn()).toBe(scripture.id)
  })
})

describe("clearing the schedule", () => {
  it("leaves nothing for Next to put in Preview when a row was cued", () => {
    schedule().addSong(hymn(1))
    scheduleActions.selectItem(schedule().items[0].id)
    expect(words("preview")).toBe("hymn 1 verse 1")
    schedule().clearSchedule()
    scheduleActions.previewAdvance(1)
    expect(words("preview")).toBeUndefined()
  })
})

describe("removing the row that is on screen", () => {
  it("leaves its words up, and Next still goes on through it", () => {
    schedule().addSong(hymn(1))
    const [row] = schedule().items
    scheduleActions.takeItem(row.id)
    expect(words("program")).toBe("hymn 1 verse 1")
    schedule().removeItem(row.id)
    expect(schedule().items).toEqual([])
    expect(words("program")).toBe("hymn 1 verse 1")
    scheduleActions.nextSlide()
    expect(words("program")).toBe("hymn 1 verse 2")
    scheduleActions.prevSlide()
    expect(words("program")).toBe("hymn 1 verse 1")
  })

  it("keeps the row that is picked when another one goes", () => {
    for (const id of [1, 2, 3]) schedule().addSong(hymn(id))
    const [first, second, third] = schedule().items
    scheduleActions.selectItem(second.id)
    schedule().removeItem(first.id)
    expect(schedule().activeItemId).toBe(second.id)
    scheduleActions.nextItem()
    expect(schedule().activeItemId).toBe(third.id)
    schedule().removeItem(third.id)
    expect(schedule().activeItemId).toBeNull()
  })

  it("holds a video's last frame, and says its row is gone, not that the rest are", () => {
    const clip = { id: "m1", name: "Welcome", kind: "video", src: "/w.mp4" } as unknown as MediaItem
    schedule().addMedia(clip)
    schedule().addSong(hymn(1))
    const [row] = schedule().items
    scheduleActions.takeItem(row.id)
    schedule().removeItem(row.id)
    const said = vi.spyOn(notify, "info")
    scheduleActions.liveNextItem()
    expect(useBroadcastStore.getState().programMedia?.id).toBe("m1")
    expect(said).toHaveBeenCalledWith(
      "The video ended",
      expect.objectContaining({
        detail: expect.stringContaining("It isn't in the schedule"),
      }),
    )
    said.mockRestore()
  })
})

describe("a picture or deck added by hand", () => {
  it("isn't marked as added by Hark", () => {
    schedule().addMedia({ id: "p1", kind: "image", name: "p1" } as MediaItem)
    schedule().addPresentation({
      id: "d1",
      title: "Notices",
      slides: [] as Slide[],
    } as Presentation)
    expect(schedule().items.map((i) => i.source)).toEqual(["manual", "manual"])
  })
})

describe("adding a picture that is in the schedule already", () => {
  it("keeps the one row", () => {
    const picture = { id: "m1", name: "Welcome", kind: "image" } as unknown as MediaItem
    schedule().addMedia(picture)
    schedule().addMedia(picture)
    expect(schedule().items).toHaveLength(1)
    schedule().addMedia({ ...picture, id: "m2" })
    expect(schedule().items).toHaveLength(2)
  })
})

describe("a deck with one slide", () => {
  it("is cued without a word, since there is something to show", () => {
    const slide = {
      id: "s1",
      background: { type: "solid", color: "#000000" },
      elements: [],
    } as unknown as Slide
    const deck = {
      id: "deck",
      kind: "presentation",
      source: "manual",
      presentationId: "p1",
      title: "Welcome",
      slides: [slide],
      master: { background: slide.background, elements: [], textDefaults: {}, shapeDefaults: {} },
    } as unknown as PresentationScheduleItem
    useScheduleStore.setState({ items: [deck] })
    const said = vi.fn()
    const stop = island.subscribe(said)
    expect(scheduleActions.selectItem("deck")).toBe(true)
    stop()
    expect(said).not.toHaveBeenCalled()
  })
})
