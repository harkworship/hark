// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { slidesForItem } from "@/lib/schedule-slides"
import { blankPresentation } from "@/stores/presentation-store"
import type { Verse } from "@/types"
import { SlideStrip } from "./slide-strip"

const verse = (n: number, text: string): Verse => ({
  id: n,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: n,
  text,
})

const PASSAGE = [
  verse(1, "There was a man of the Pharisees, named Nicodemus, a ruler of the Jews."),
  verse(2, "The same came to Jesus by night, and said unto him, Rabbi, we know."),
  verse(3, "Jesus answered and said unto him, Verily, verily, I say unto thee."),
]

const sized = (id: string, scale: number) => ({
  ...BUILTIN_THEMES[0],
  id,
  builtin: false,
  verseText: {
    ...BUILTIN_THEMES[0].verseText,
    fontSize: BUILTIN_THEMES[0].verseText.fontSize * scale,
  },
})
// Small type fits the passage on one page. Big type needs a page per verse.
const SMALL = sized("small-type", 0.5)
const BIG = sized("big-type", 3)

describe("slide strip", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    // Slide thumbnails size themselves with a ResizeObserver, which jsdom lacks.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.setState({
      themes: [...BUILTIN_THEMES, SMALL, BIG],
      scriptureThemeId: SMALL.id,
    })
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("drops the red tile when a theme change repaginates the passage on air", async () => {
    scheduleActions.cuePassage(PASSAGE, "John 3:1-3")
    scheduleActions.commitLive()
    const live = useScheduleStore.getState().liveItem!
    expect(slidesForItem(live, SMALL)).toHaveLength(1)
    expect(slidesForItem(live, BIG).length).toBeGreaterThan(1)

    await act(async () => root.render(<SlideStrip />))
    const tiles = () => [...document.querySelectorAll('[data-slot="slide-strip"] button')]
    expect(tiles()).toHaveLength(1)
    expect(tiles()[0].className).toContain("border-live")

    const onAir = useBroadcastStore.getState().program
    await act(async () => useBroadcastStore.getState().setDefaultTheme("scripture", BIG.id))

    // Program still holds verses 1 to 3. The first new page is verse 1 alone.
    expect(useBroadcastStore.getState().program).toBe(onAir)
    expect(tiles().length).toBeGreaterThan(1)
    expect(tiles()[0].textContent).toContain("John 3:1")
    expect(tiles()[0].textContent).not.toContain("John 3:1-3")
    for (const tile of tiles()) expect(tile.className).not.toContain("border-live")
    // The cursor stays put so the arrows still work from there.
    expect(tiles()[0].className).toContain("border-sel-edge/50")

    // Taking the page again puts it on air and the tile turns red.
    await act(async () => scheduleActions.selectSlide(0))
    expect(tiles()[0].className).toContain("border-live")
  })

  it("marks only the presentation slide on Program, whose tiles share their words", async () => {
    const deck = blankPresentation()
    deck.slides = [
      { ...deck.slides[0], id: "s1" },
      { ...deck.slides[0], id: "s2" },
    ]
    scheduleActions.cuePresentation(deck, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<SlideStrip />))
    const tiles = () => [...document.querySelectorAll('[data-slot="slide-strip"] button')]
    expect(tiles().map((t) => t.className.includes("border-live"))).toEqual([true, false])

    await act(async () => scheduleActions.selectSlide(1))
    expect(tiles().map((t) => t.className.includes("border-live"))).toEqual([false, true])
  })
})
