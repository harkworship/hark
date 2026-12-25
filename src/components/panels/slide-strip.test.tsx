// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
const { thumbRendered } = vi.hoisted(() => ({ thumbRendered: vi.fn() }))
vi.mock("@/components/presentation/slide-view", async () => {
  const actual = await vi.importActual<typeof import("@/components/presentation/slide-view")>(
    "@/components/presentation/slide-view",
  )
  return {
    ...actual,
    ScaledSlideView: (props: React.ComponentProps<typeof actual.ScaledSlideView>) => {
      thumbRendered(props.slide.id)
      return <actual.ScaledSlideView {...props} />
    },
  }
})

import { invoke } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { blankPresentation, usePresentationStore } from "@/stores/presentation-store"
import {
  scheduleActions,
  startDeckFollow,
  startSongFollow,
  useLiveOnAir,
  useScheduleStore,
} from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { fetchChapter, forgetChapters } from "@/lib/chapters"
import { slidesForItem } from "@/lib/schedule-slides"
import { songDesignOf } from "@/lib/song-style"
import { SAMPLE_PRESENTATION } from "@/lib/sample-presentation"
import { cutText } from "@/test/cut-text"
import { doubleClick } from "@/test/keys"
import type { Presentation, ScheduleItem, Slide, TextElement, Verse } from "@/types"
import { startKeymap } from "@/engine/keymap"
import { setProgress } from "@/engine/program-progress"
import { oneLineScriptureTheme } from "@/test/scripture-theme"
import { ProgramPanel } from "./program-panel"
import { SchedulePanel } from "./schedule-panel"
import { SlideStrip } from "./slide-strip"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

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

const half = (side: "preview" | "screen") =>
  document.querySelector<HTMLElement>(`[data-slot="slide-half"][data-side="${side}"]`)
const rows = (side: "preview" | "screen") => [
  ...document.querySelectorAll<HTMLElement>(`[data-slot="slide-list"][data-side="${side}"] button`),
]
const states = (side: "preview" | "screen") => rows(side).map((t) => t.dataset.state)
const headerText = (side: "preview" | "screen", slot: string) =>
  half(side)?.querySelector(`[data-slot="${slot}"]`)?.textContent
const titleOfHalf = (side: "preview" | "screen") => half(side)?.querySelector("h3")?.textContent
const ending = () => document.querySelector('[data-slot="slide-ending"]')?.textContent
const onAirWords = () => useBroadcastStore.getState().program?.segments[0].text
const previewWords = () => useBroadcastStore.getState().preview?.segments[0].text
const press = (k: string, target: EventTarget = document.body) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: k, code: k, bubbles: true, cancelable: true }),
    )
  })

// Pages split by the no-canvas estimate, not by whichever fonts this machine has.
vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)

// The marks for what the room sees need a screen that is on.
beforeEach(() => useOutputStore.setState({ outputOpen: true }))

describe("slide strip", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // Slide thumbnails size themselves with a ResizeObserver, which jsdom lacks.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    document.body.innerHTML = ""
    scheduleActions.clearCue()
    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.setState({
      themes: [...BUILTIN_THEMES, SMALL, BIG],
      scriptureThemeId: SMALL.id,
    })
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    // The pages below were measured with words shrinking before they split.
    useSettingsStore.setState({ hotkeys: {}, keepWordsLarge: false })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("drops the red row when a theme change repaginates the passage on air", async () => {
    scheduleActions.cuePassage(PASSAGE, "John 3:1-3")
    scheduleActions.commitLive()
    const live = useScheduleStore.getState().liveItem!
    expect(slidesForItem(live, SMALL)).toHaveLength(1)
    expect(slidesForItem(live, BIG).length).toBeGreaterThan(1)

    await act(async () => root.render(<SlideStrip />))
    expect(states("screen")).toEqual(["on-screen"])
    expect(rows("screen")[0].getAttribute("aria-label")).toMatch(/^1–3, /)

    const onAir = useBroadcastStore.getState().program
    await act(async () => useBroadcastStore.getState().setDefaultTheme("scripture", BIG.id))

    // Program still holds verses 1 to 3. The first new page starts verse 1 alone.
    expect(useBroadcastStore.getState().program).toBe(onAir)
    expect(rows("screen").length).toBeGreaterThan(1)
    expect(rows("screen")[0].getAttribute("aria-label")).toMatch(/^1, There was a/)
    expect(states("screen")).not.toContain("on-screen")
    // The first row stays the Tab stop.
    expect(rows("screen")[0].tabIndex).toBe(0)

    // Showing the page again puts it on air and the row turns red.
    await act(async () => scheduleActions.selectSlide(0))
    expect(states("screen")[0]).toBe("on-screen")
  })

  it("marks only the deck slide on screen, though the slides share their words", async () => {
    const deck = blankPresentation()
    deck.slides = [
      { ...deck.slides[0], id: "s1" },
      { ...deck.slides[0], id: "s2" },
    ]
    scheduleActions.cuePresentation(deck, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<SlideStrip />))
    expect(states("screen")).toEqual(["on-screen", "default"])

    await act(async () => scheduleActions.selectSlide(1))
    expect(states("screen")).toEqual(["default", "on-screen"])
  })

  it("keeps the chapter in a half's title when the book's name is cut", async () => {
    scheduleActions.showPassage(PASSAGE, "John 3:16–18")
    await act(async () => root.render(<SlideStrip />))
    expect(titleOfHalf("screen")).toMatch(/^John 3/)
    expect(cutText(half("screen")!)[0]).toBe("John")
  })

  it("lists Preview on the left and the screen on the right, each with its place", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.takeItem(hymn.id)
    // Cue the next verse of the same song while the first is on air.
    scheduleActions.selectItem(hymn.id, 1)
    await act(async () => root.render(<SlideStrip />))

    const halves = [...document.querySelectorAll<HTMLElement>('[data-slot="slide-half"]')]
    expect(halves.map((h) => h.getAttribute("aria-label"))).toEqual(["In Preview", "On screen"])
    expect(titleOfHalf("preview")).toBe("Holy")
    expect(titleOfHalf("screen")).toBe("Holy")
    expect(headerText("preview", "slide-place")).toBe("Verse 2 of 3")
    expect(headerText("screen", "slide-place")).toBe("Verse 1 of 3")
    expect(half("preview")!.querySelector("[data-dot]")!.getAttribute("data-dot")).toBe("preview")
    expect(half("screen")!.querySelector("[data-dot]")!.getAttribute("data-dot")).toBe("screen")
    // The smallest piece has room for one side, and keeps what the room sees.
    expect(half("preview")!.className).toContain("piece-mini:hidden")
    expect(half("screen")!.className).not.toContain("piece-mini:hidden")

    expect(states("preview")).toEqual(["default", "in-preview", "default"])
    expect(states("screen")).toEqual(["on-screen", "default", "default"])
    expect(rows("preview").map((r) => r.getAttribute("aria-current"))).toEqual([null, "true", null])
    expect(rows("preview")[1].textContent).toBe("Verse 2Holy 2")
    expect(rows("preview")[1].getAttribute("aria-label")).toBe("Verse 2, Holy 2, in Preview")
    expect(rows("screen")[0].getAttribute("aria-label")).toBe("Verse 1, Holy 1, on screen")
    expect(rows("screen")[1].getAttribute("aria-label")).toBe("Verse 2, Holy 2")
  })

  it("keeps the live song's lane and stanza when a title slide is added", async () => {
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "plain-test", song: { ...songDesignOf(base), titleSlide: false } }
    const titled = { ...plain, id: "title-test", song: { ...plain.song, titleSlide: true } }
    const hymn = song("title-song", "Holy")
    useBroadcastStore.setState({ themes: [plain, titled], songThemeId: plain.id })
    useScheduleStore.setState({ items: [hymn] })
    const stop = startSongFollow()
    try {
      scheduleActions.selectItem(hymn.id, 1)
      scheduleActions.commitLive()
      await act(async () => root.render(<SlideStrip />))
      expect(states("screen")).toEqual(["default", "on-screen", "default"])
      await act(async () => useBroadcastStore.getState().setDefaultTheme("song", titled.id))
      expect(states("screen")).toEqual(["default", "default", "on-screen", "default"])
      expect(rows("screen")[2].getAttribute("aria-label")).toBe("Verse 2, Holy 2, on screen")
      expect(onAirWords()).toBe("Holy 2")
      await act(async () => scheduleActions.liveAdvance(1))
      expect(onAirWords()).toBe("Holy 3")
      await act(async () => useBroadcastStore.getState().toggleBlack())
      expect(states("screen")).toEqual([])
      await act(async () => useBroadcastStore.getState().toggleBlack())
      expect(states("screen")).toEqual(["default", "default", "default", "on-screen"])
    } finally {
      stop()
    }
  })

  it("steps from an on-air title removed from the list to the first stanza", async () => {
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "plain-test", song: { ...songDesignOf(base), titleSlide: false } }
    const titled = { ...plain, id: "title-test", song: { ...plain.song, titleSlide: true } }
    const hymn = song("title-song", "Holy")
    useBroadcastStore.setState({ themes: [plain, titled], songThemeId: titled.id })
    useScheduleStore.setState({ items: [hymn] })
    const stop = startSongFollow()
    try {
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      expect(states("screen")).toEqual(["on-screen", "default", "default", "default"])
      await act(async () => useBroadcastStore.getState().setDefaultTheme("song", plain.id))
      expect(useBroadcastStore.getState().program?.song?.kind).toBe("title")
      expect(states("screen")).toEqual(["default", "default", "default"])
      await act(async () => scheduleActions.liveAdvance(-1))
      expect(useBroadcastStore.getState().program?.song?.kind).toBe("title")
      await act(async () => scheduleActions.liveAdvance(1))
      expect(states("screen")).toEqual(["on-screen", "default", "default"])
      expect(onAirWords()).toBe("Holy 1")
    } finally {
      stop()
    }
  })

  it("cues a part on a left click and puts it on screen on a right click", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.takeItem(hymn.id)
    scheduleActions.selectItem(hymn.id, 1)
    await act(async () => root.render(<SlideStrip />))

    await act(async () => rows("preview")[2].click())
    expect(previewWords()).toBe("Holy 3")
    expect(onAirWords()).toBe("Holy 1")
    expect(states("preview")).toEqual(["default", "default", "in-preview"])

    await act(async () => rows("screen")[1].click())
    expect(onAirWords()).toBe("Holy 2")
    expect(previewWords()).toBe("Holy 3")
    expect(states("screen")).toEqual(["default", "on-screen", "default"])
  })

  it("shows a left row on a double-click, then cues the next item", async () => {
    const hymn = song("h1", "Holy")
    const next = song("h2", "Amazing Grace")
    useScheduleStore.setState({ items: [hymn, next] })
    scheduleActions.selectItem(hymn.id)
    await act(async () => root.render(<SlideStrip />))
    expect(onAirWords()).toBeUndefined()

    await act(async () => {
      doubleClick(rows("preview")[1])
    })
    expect(onAirWords()).toBe("Holy 2")
    expect(states("screen")).toEqual(["default", "on-screen", "default"])
    expect(previewWords()).toBe("Amazing Grace 1")
    expect(titleOfHalf("preview")).toBe("Amazing Grace")
  })

  it("shows the focused left row on Enter, and Takes only once", async () => {
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive")
    try {
      const hymn = song("h1", "Holy")
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.selectItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      rows("preview")[2].focus()
      await press("Enter", rows("preview")[2])
      expect(onAirWords()).toBe("Holy 3")
      expect(take).toHaveBeenCalledTimes(1)
      expect(states("screen")).toEqual(["default", "default", "on-screen"])
    } finally {
      take.mockRestore()
      stop()
    }
  })

  it("moves focus with the outline when → steps from a focused row", async () => {
    const stop = startKeymap()
    try {
      const hymn = song("h1", "Holy")
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.selectItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      rows("preview")[0].focus()
      await press("ArrowRight", document.activeElement!)
      expect(document.activeElement).toBe(rows("preview")[1])
      await press("Enter", document.activeElement!)
      expect(onAirWords()).toBe("Holy 2")
    } finally {
      stop()
    }
  })

  it("keeps Enter on a tabbed screen row after ↓ moves it, so Preview is not taken", async () => {
    const stop = startKeymap()
    try {
      const hymn = song("h1", "Holy")
      const other = song("h2", "Other")
      useScheduleStore.setState({ items: [hymn, other] })
      scheduleActions.takeItem(hymn.id)
      scheduleActions.selectItem(other.id)
      await act(async () => root.render(<SlideStrip />))
      // What the webview does for Tab: keydown, focus moves, keyup.
      await press("Tab")
      rows("screen")[0].focus()
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Tab", code: "Tab", bubbles: true }),
      )
      await press("ArrowDown", document.activeElement!)
      expect(onAirWords()).toBe("Holy 2")
      expect(document.activeElement).toBe(rows("screen")[1])
      await press("Enter", document.activeElement!)
      expect(onAirWords()).toBe("Holy 2")
      expect(previewWords()).toBe("Other 1")
    } finally {
      stop()
    }
  })

  it("leaves focus alone when the outline moves and no row has it", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.selectItem(hymn.id)
    await act(async () => root.render(<SlideStrip />))
    await act(async () => scheduleActions.previewAdvance(1))
    expect(document.activeElement).toBe(document.body)
  })

  it("is one Tab stop per list, on the outlined row", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.takeItem(hymn.id)
    scheduleActions.selectItem(hymn.id, 2)
    await act(async () => root.render(<SlideStrip />))
    expect(rows("preview").map((t) => t.tabIndex)).toEqual([-1, -1, 0])
    expect(rows("screen").map((t) => t.tabIndex)).toEqual([0, -1, -1])
    await act(async () => scheduleActions.previewAdvance(-1))
    expect(rows("preview").map((t) => t.tabIndex)).toEqual([-1, 0, -1])
  })

  it("steps Preview on ← →, the screen on ↑ ↓, and stops at the ends", async () => {
    const stop = startKeymap()
    try {
      const hymn = song("h1", "Holy")
      const next = song("h2", "Amazing Grace")
      useScheduleStore.setState({ items: [hymn, next] })
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      // After the Take, Preview moved on to the next item.
      expect(previewWords()).toBe("Amazing Grace 1")

      for (let i = 0; i < 4; i++) await press("ArrowRight")
      expect(previewWords()).toBe("Amazing Grace 3")
      expect(useScheduleStore.getState().cuedItem?.id).toBe(next.id)
      await press("ArrowLeft")
      expect(previewWords()).toBe("Amazing Grace 2")
      for (let i = 0; i < 4; i++) await press("ArrowLeft")
      expect(previewWords()).toBe("Amazing Grace 1")
      expect(onAirWords()).toBe("Holy 1")

      expect(ending()).toBeUndefined()
      for (let i = 0; i < 4; i++) await press("ArrowDown")
      expect(onAirWords()).toBe("Holy 3")
      expect(useScheduleStore.getState().liveItem?.id).toBe(hymn.id)
      expect(ending()).toBe("End of the song. Enter shows Amazing Grace.")
      await press("ArrowUp")
      expect(onAirWords()).toBe("Holy 2")
      expect(ending()).toBeUndefined()
      for (let i = 0; i < 4; i++) await press("ArrowUp")
      expect(onAirWords()).toBe("Holy 1")
      expect(previewWords()).toBe("Amazing Grace 1")
    } finally {
      stop()
    }
  })

  it("empties Preview after the last item's Take, and ends without naming anything", async () => {
    const stop = startKeymap()
    try {
      const hymn = song("h1", "Holy")
      const next = song("h2", "Amazing Grace")
      useScheduleStore.setState({ items: [hymn, next] })
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      // The operator has had time to look at Preview.
      vi.setSystemTime(Date.now() + 1000)
      await press("Enter")
      vi.useRealTimers()
      expect(onAirWords()).toBe("Amazing Grace 1")
      expect(useScheduleStore.getState().cuedItem).toBeNull()
      expect(half("preview")).toBeNull()
      expect(headerText("screen", "slide-place")).toBe("On screen · Verse 1 of 3")
      expect(headerText("screen", "slide-status")).toBe("Nothing in Preview")

      await press("ArrowDown")
      await press("ArrowDown")
      expect(ending()).toBe("End of the song.")
    } finally {
      stop()
    }
  })

  it("draws its step keys from the saved keys", async () => {
    useSettingsStore.setState({ hotkeys: { nextSlide: "KeyN" } })
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.selectItem(hymn.id)
    await act(async () => root.render(<SlideStrip />))
    const chips = [...half("preview")!.querySelectorAll("kbd")]
    expect(chips.map((c) => c.textContent)).toEqual(["←", "N"])
    expect(chips[1].getAttribute("title")).toBe("Next part in Preview (N)")
  })

  it("slides Preview in from the left when it comes in beside the screen", async () => {
    const hymn = song("h1", "Holy")
    const next = song("h2", "Amazing Grace")
    useScheduleStore.setState({ items: [hymn, next] })
    scheduleActions.takeItem(hymn.id)
    scheduleActions.clearCue()
    await act(async () => root.render(<SlideStrip />))
    expect(half("screen")!.className).not.toContain("slide-in")

    await act(async () => scheduleActions.selectItem(next.id))
    expect(half("preview")!.className).toContain("split-animate-in")
    expect(half("preview")!.className).toContain("motion-reduce:animate-none")
    expect(half("screen")!.className).not.toContain("split-animate-in")
  })

  it("slides neither side in when both come in at once", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn, song("h2", "Amazing Grace")] })
    await act(async () => root.render(<SlideStrip />))
    expect(half("screen")).toBeNull()

    // Shown straight from its row, and Preview moves on to the next one.
    await act(async () => scheduleActions.takeItem(hymn.id))
    expect(half("preview")!.className).not.toContain("split-animate-in")
    expect(half("screen")!.className).not.toContain("split-animate-in")
  })

  it("lets the screen's side shrink away when B blanks it, so Preview widens instead of jumping", async () => {
    vi.useFakeTimers()
    try {
      const hymn = song("h1", "Holy")
      const next = song("h2", "Amazing Grace")
      useScheduleStore.setState({ items: [hymn, next] })
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      expect(half("screen")).not.toBeNull()

      await act(async () => useBroadcastStore.getState().toggleBlack())
      expect(half("screen")).toBeNull()
      const leaving = document.querySelector('[data-slot="slide-half-leaving"]')!
      expect(leaving.className).toContain("split-animate-out")
      expect(leaving.getAttribute("aria-hidden")).toBe("true")
      // It sits where the screen's side was, after the divider.
      expect(half("preview")!.compareDocumentPosition(leaving)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )

      await act(async () => vi.advanceTimersByTime(200))
      expect(document.querySelector('[data-slot="slide-half-leaving"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  describe("with one side or none", () => {
    const text = () => {
      const alone = document.querySelector('[data-slot="slides-alone"]')
      return (
        alone && [alone.querySelector("h3")!.textContent, alone.querySelector("p")!.textContent]
      )
    }

    it("says nothing is cued or on screen", async () => {
      await act(async () => root.render(<SlideStrip />))
      expect(text()).toEqual([
        "Nothing cued, nothing on screen",
        "Pick something from the Schedule, Search or a Heard card. Enter puts it on screen.",
      ])
      expect(half("preview")).toBeNull()
      expect(half("screen")).toBeNull()
    })

    it("fills the bar with Preview when nothing is on screen", async () => {
      const hymn = song("h1", "Holy")
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.selectItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      expect(text()).toBeNull()
      expect(half("screen")).toBeNull()
      expect(headerText("preview", "slide-place")).toBe("In Preview · Verse 1 of 3")
      expect(headerText("preview", "slide-status")).toBe("Nothing on screen. Enter shows this.")
    })

    it("fills the bar with the screen when nothing is cued", async () => {
      const hymn = song("h1", "Holy")
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      expect(half("preview")).toBeNull()
      expect(headerText("screen", "slide-place")).toBe("On screen · Verse 1 of 3")
      expect(headerText("screen", "slide-status")).toBe("Nothing in Preview")
    })

    it("names what B brings back while the screen is blank", async () => {
      const hymn = song("h1", "Holy")
      const next = song("h2", "Amazing Grace")
      useScheduleStore.setState({ items: [hymn, next] })
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      await act(async () => useBroadcastStore.getState().toggleBlack())
      expect(half("screen")).toBeNull()
      expect(headerText("preview", "slide-status")).toBe("Screen is blank. B brings Holy back.")

      await act(async () => useBroadcastStore.getState().toggleBlack())
      expect(states("screen")).toEqual(["on-screen", "default", "default"])
    })

    it("names a held countdown instead of the previous live item", async () => {
      const hymn = song("h1", "Holy")
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.takeItem(hymn.id)
      scheduleActions.cueVerse(PASSAGE[0], "John 3:1")
      const bs = useBroadcastStore.getState()
      bs.startCountdown({ endsAtEpochMs: Date.now() + 60_000, onZero: "hold", message: "Soon" })
      bs.toggleBlack()
      await act(async () => root.render(<SlideStrip />))
      expect(headerText("preview", "slide-status")).toBe(
        "Screen is blank. B brings the countdown back.",
      )
      await act(async () => bs.toggleBlack())
      expect(useBroadcastStore.getState().programCountdown?.message).toBe("Soon")
    })

    it("says the screen is blank in one line when nothing is cued", async () => {
      const hymn = song("h1", "Holy")
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      await act(async () => useBroadcastStore.getState().toggleBlack())
      expect(text()).toEqual([
        "Screen is blank",
        "B brings Holy back. Or pick something from the Schedule, Search or a Heard card.",
      ])
    })
  })

  describe("reading on through a chapter", () => {
    const CHAPTER = [1, 2, 3, 4, 5].map((n) => verse(n, `John three verse ${n}.`))
    const flush = () =>
      act(async () => {
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })

    beforeEach(() => {
      forgetChapters()
      vi.mocked(invoke).mockImplementation(((cmd: string) =>
        Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined)) as typeof invoke)
    })

    afterEach(() => {
      vi.mocked(invoke).mockImplementation((() => Promise.resolve()) as typeof invoke)
      forgetChapters()
    })

    it("gives every verse number the width of the longest, so the words line up", async () => {
      const long = Array.from({ length: 12 }, (_, i) => verse(i + 1, `John three verse ${i + 1}.`))
      vi.mocked(invoke).mockImplementation(((cmd: string) =>
        Promise.resolve(cmd === "get_chapter" ? long : undefined)) as typeof invoke)
      scheduleActions.cueVerse(long[8], "John 3:9")
      await act(async () => root.render(<SlideStrip />))
      await flush()
      const widths = rows("preview").map(
        (row) => row.querySelector<HTMLElement>('[data-slot="slide-label"]')?.style.minWidth,
      )
      expect(widths).toHaveLength(12)
      expect(new Set(widths)).toEqual(new Set(["2ch"]))
    })

    it("says so when the rest of the chapter can't be read, until it can", async () => {
      vi.mocked(invoke).mockImplementation(((cmd: string) =>
        cmd === "get_chapter" ? Promise.reject("locked") : Promise.resolve()) as typeof invoke)
      scheduleActions.cueVerse(CHAPTER[2], "John 3:3")
      await act(async () => root.render(<SlideStrip />))
      await flush()
      expect(rows("preview")).toHaveLength(1)
      expect(ending()).toBe("Couldn't load the rest of John 3. Step on to try again.")

      vi.mocked(invoke).mockImplementation(((cmd: string) =>
        Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined)) as typeof invoke)
      await act(async () => scheduleActions.previewAdvance(1))
      await flush()
      expect(rows("preview")).toHaveLength(5)
      expect(states("preview")[3]).toBe("in-preview")
      expect(ending()).toBeUndefined()
    })

    it("opens a cued verse into its chapter and steps through it, on both sides", async () => {
      const stop = startKeymap()
      try {
        scheduleActions.cueVerse(CHAPTER[2], "John 3:3")
        await act(async () => root.render(<SlideStrip />))
        await flush()
        expect(titleOfHalf("preview")).toBe("John 3")
        expect(headerText("preview", "slide-place")).toBe("In Preview · Verse 3 of 5")
        expect(rows("preview")).toHaveLength(5)
        expect(states("preview")[2]).toBe("in-preview")

        await press("ArrowRight")
        expect(headerText("preview", "slide-place")).toBe("In Preview · Verse 4 of 5")
        await act(async () => rows("preview")[4].click())
        await press("ArrowRight")
        expect(headerText("preview", "slide-place")).toBe("In Preview · Verse 5 of 5")
        expect(onAirWords()).toBeUndefined()

        // Enter shows verse 5. A heard verse is not in the schedule, so Preview empties.
        await press("Enter")
        expect(onAirWords()).toContain("John three verse 5.")
        expect(half("preview")).toBeNull()
        expect(titleOfHalf("screen")).toBe("John 3")
        expect(headerText("screen", "slide-place")).toBe("On screen · Verse 5 of 5")
        expect(ending()).toBe("End of the chapter.")

        await press("ArrowDown")
        expect(onAirWords()).toContain("John three verse 5.")
        await press("ArrowUp")
        expect(onAirWords()).toContain("John three verse 4.")
        expect(headerText("screen", "slide-place")).toBe("On screen · Verse 4 of 5")
        await act(async () => rows("screen")[0].click())
        expect(onAirWords()).toContain("John three verse 1.")
        expect(states("screen")[0]).toBe("on-screen")
      } finally {
        stop()
      }
    })

    it("marks no row red when the verse on screen has other words than the chapter's", async () => {
      scheduleActions.showVerse(verse(3, "Other words for verse three."), "John 3:3")
      await act(async () => root.render(<SlideStrip />))
      await flush()
      expect(rows("screen")).toHaveLength(5)
      expect(states("screen")).not.toContain("on-screen")
    })

    it("outlines only the page held, and ends the chapter only on the final page", async () => {
      const theme = oneLineScriptureTheme("two-parts", 18)
      const long = verse(5, "alpha beta gamma delta epsilon zeta eta theta")
      vi.mocked(invoke).mockImplementation(((cmd: string) =>
        Promise.resolve(
          cmd === "get_chapter" ? [...CHAPTER.slice(0, 4), long] : undefined,
        )) as typeof invoke)
      useBroadcastStore.setState({ themes: [theme], scriptureThemeId: theme.id })
      await fetchChapter(1, 43, 3)
      scheduleActions.cueVerse(long, "John 3:5")
      await act(async () => root.render(<SlideStrip />))
      expect(headerText("preview", "slide-place")).toBe("In Preview · Verse 5 of 5 · part 1 of 2")
      expect(rows("preview")[4].getAttribute("aria-label")).toBe(
        "5, alpha beta gamma delta, part 1 of 2, in Preview",
      )
      await act(async () => scheduleActions.previewAdvance(1))
      expect(previewWords()).toBe("epsilon zeta eta theta")
      expect(rows("preview")[4].getAttribute("aria-label")).toBe(
        "5, epsilon zeta eta theta, part 2 of 2, in Preview",
      )
      expect(onAirWords()).toBeUndefined()
      await act(async () => scheduleActions.previewAdvance(-1))
      await act(async () => scheduleActions.commitLive())
      expect(states("screen")).toEqual(["default", "default", "default", "default", "on-screen"])
      expect(ending()).toBeUndefined()
      await act(async () => scheduleActions.liveAdvance(1))
      expect(onAirWords()).toBe("epsilon zeta eta theta")
      expect(headerText("screen", "slide-place")).toBe("On screen · Verse 5 of 5 · part 2 of 2")
      expect(rows("screen")[4].getAttribute("aria-label")).toBe(
        "5, epsilon zeta eta theta, part 2 of 2, on screen",
      )
      expect(ending()).toBe("End of the chapter.")
      await act(async () => scheduleActions.liveAdvance(-1))
      expect(onAirWords()).toBe("alpha beta gamma delta")
      expect(ending()).toBeUndefined()
    })
  })
})
function song(id: string, title: string): ScheduleItem {
  return {
    id,
    kind: "song",
    source: "manual",
    songId: 1,
    hymnalSlug: "sda",
    number: 1,
    title,
    sections: [1, 2, 3].map((n) => ({
      position: n,
      label: `Verse ${n}`,
      kind: "verse",
      text: `${title} ${n}`,
    })),
  } as unknown as ScheduleItem
}

describe("slide strip scroll", () => {
  let root: Root
  const sizes = Object.getOwnPropertyDescriptors(HTMLElement.prototype)
  const scrolled = new WeakMap<Element, number>()

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // Rows 30 tall in a list that shows three and starts 40 down the page.
    Object.defineProperties(HTMLElement.prototype, {
      offsetTop: {
        configurable: true,
        get(this: HTMLElement) {
          const row = this.tagName === "LI" ? [...this.parentElement!.children].indexOf(this) : 0
          return 40 + row * 30
        },
      },
      offsetHeight: { configurable: true, get: () => 30 },
      clientHeight: { configurable: true, get: () => 90 },
      scrollTop: {
        configurable: true,
        get(this: HTMLElement) {
          return scrolled.get(this) ?? 0
        },
        set(this: HTMLElement, v: number) {
          scrolled.set(this, v)
        },
      },
    })
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    const hymn = {
      ...song("s1", "Holy"),
      sections: Array.from({ length: 8 }, (_, i) => ({
        position: i + 1,
        label: `Verse ${i + 1}`,
        kind: "verse",
        text: `Holy ${i + 1}`,
      })),
    } as ScheduleItem
    useScheduleStore.setState({ items: [hymn], liveItem: null, liveSlideIndex: 0 })
    scheduleActions.selectItem(hymn.id)
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => {
    act(() => root.unmount())
    for (const key of ["offsetTop", "offsetHeight", "clientHeight", "scrollTop"] as const) {
      if (sizes[key]) Object.defineProperty(HTMLElement.prototype, key, sizes[key])
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
    }
    scheduleActions.clearCue()
  })

  const list = () => document.querySelector<HTMLElement>('[data-slot="slide-list"]')!

  it("leaves room round the rows for the focus ring, which the list would cut", async () => {
    // jsdom draws nothing, so this checks the classes. The ring is 4px outside the row.
    await act(async () => root.render(<SlideStrip />))
    expect(list().querySelector("button")!.classList).toContain("focus-visible:shadow-focus")
    expect([...list().classList]).toEqual(expect.arrayContaining(["-m-1", "p-1"]))
  })

  it("keeps the outlined row in view, with one row above it", async () => {
    await act(async () => root.render(<SlideStrip />))
    expect(list().scrollTop).toBe(0)
    // Row 6 starts at 150. One row above it is 120.
    await act(async () => scheduleActions.previewSlide(5))
    expect(list().scrollTop).toBe(120)
    // Row 5 sits under the top, so the list moves back a row.
    await act(async () => scheduleActions.previewSlide(4))
    expect(list().scrollTop).toBe(90)
    // Row 6 is still in view, so nothing moves.
    await act(async () => scheduleActions.previewSlide(5))
    expect(list().scrollTop).toBe(90)
    // Once the last row in view is faded, the outline stops short of it.
    list().toggleAttribute("data-more-below", true)
    await act(async () => scheduleActions.previewSlide(4))
    expect(list().scrollTop).toBe(90)
    await act(async () => scheduleActions.previewSlide(5))
    expect(list().scrollTop).toBe(120)
  })

  it.each(["preview", "screen"] as const)(
    "keeps the rows still between the two presses of a double click (%s)",
    async (side) => {
      if (side === "screen") scheduleActions.commitLive()
      await act(async () => root.render(<SlideStrip />))
      vi.useFakeTimers()
      try {
        const list = document.querySelector<HTMLElement>(`ul[data-side="${side}"]`)!
        const row = list.querySelectorAll("button")[3]!
        act(() => void row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })))
        expect(row.dataset.state).not.toBe("default")
        act(() => vi.advanceTimersByTime(490))
        expect(list.scrollTop).toBe(0)
        act(() => vi.advanceTimersByTime(20))
        expect(list.scrollTop).toBe(60)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it("shows nothing when the second press of a double click lands on another row", async () => {
    await act(async () => root.render(<SlideStrip />))
    const [first, second] = [...list().querySelectorAll("button")]
    await act(async () => doubleClick(second!, first))
    expect(useScheduleStore.getState().liveItem).toBeNull()

    await act(async () => doubleClick(second!))
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
  })
})

describe("slide strip with a deck edited in the Studio", () => {
  const slide = (id: string): Slide => ({
    id,
    background: { type: "solid", color: "#000000", gradient: null, image: null },
    elements: [
      {
        id: `${id}-t`,
        type: "text",
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        rotation: 0,
        opacity: 1,
        zIndex: 1,
        text: `text ${id}`,
        fontFamily: "Inter",
        fontSize: 52,
        fontWeight: 400,
        color: "#fff",
        italic: false,
        underline: false,
        align: "left",
        vAlign: "middle",
        lineHeight: 1.3,
        letterSpacing: 0,
        list: "none",
        shadow: null,
        outline: null,
      },
    ],
  })

  const DECK: Presentation = {
    id: "d1",
    title: "Notices",
    size: { w: 1920, h: 1080 },
    master: {
      background: { type: "solid", color: "#000", gradient: null, image: null },
      elements: [],
      textDefaults: {},
      shapeDefaults: {},
    },
    slides: ["s1", "s2", "s3", "s4"].map(slide),
    createdAt: 0,
    updatedAt: 0,
  }

  let root: Root
  let host: HTMLElement
  let stopFollow: () => void

  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    // Give each thumbnail a size so it renders its slide.
    globalThis.ResizeObserver = class {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe() {
        const entry = { contentRect: { width: 160, height: 90 } } as ResizeObserverEntry
        this.cb([entry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  beforeEach(() => {
    useBroadcastStore.getState().clearProgram()
    usePresentationStore.setState({ items: [] })
    useScheduleStore.setState({ items: [], liveItem: null, liveSlideIndex: 0, cuedItem: null })
    stopFollow = startDeckFollow()
    host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
  })

  afterEach(() => {
    stopFollow()
    act(() => root.unmount())
    host.remove()
    // An open Studio takes the arrow keys.
    usePresentationStore.setState({ isEditorOpen: false })
  })

  const tiles = () => [
    ...host.querySelectorAll<HTMLButtonElement>(
      '[data-slot="slide-list"][data-side="screen"] button',
    ),
  ]
  const tileText = () => tiles().map((t) => t.textContent?.match(/text (s\d)/)?.[1])
  const onAir = () => useBroadcastStore.getState().programSlide?.id
  const redTile = () => tiles().findIndex((t) => t.dataset.state === "on-screen")

  /** Save the deck from the Studio with these slides, as autosave does. */
  function saveInStudio(slides: Slide[]) {
    const ps = usePresentationStore.getState()
    ps.openEditor("d1")
    usePresentationStore.setState({ draft: { ...usePresentationStore.getState().draft!, slides } })
    usePresentationStore.getState().saveEditor()
  }

  describe("live deck edited in the Studio", () => {
    it("renders only the live row when an 80-slide deck advances a build", async () => {
      const slides = Array.from({ length: 80 }, (_, index) => slide(`slide-${index + 1}`))
      slides[0].elements[0].animation = {
        type: "fade",
        durationMs: 300,
        delayMs: 0,
        trigger: "click",
      }
      scheduleActions.cuePresentation({ ...DECK, slides }, 0)
      scheduleActions.commitLive()
      await act(async () => root.render(<SlideStrip />))
      expect(tiles()).toHaveLength(80)
      thumbRendered.mockClear()

      await act(async () => scheduleActions.liveAdvance(1))
      expect(tiles()[0].textContent).toContain("Build 1 of 1")
      expect(thumbRendered.mock.calls).toEqual([["slide-1"]])
    })

    it("the strip shows the saved order and a click on screen airs that row's slide", async () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      const id = useScheduleStore.getState().items[0].id
      scheduleActions.takeItem(id)
      scheduleActions.selectSlide(1)
      expect(onAir()).toBe("s2")

      await act(async () =>
        root.render(
          <>
            <SlideStrip />
            <ProgramPanel />
          </>,
        ),
      )
      expect(tileText()).toEqual(["s1", "s2", "s3", "s4"])

      // Move s2 to the end and hide s3.
      const [s1, s2, s3, s4] = DECK.slides
      await act(async () => saveInStudio([s1, { ...s3, hidden: true }, s4, s2]))

      expect(tileText()).toEqual(["s1", "s4", "s2"])
      expect(host.textContent).toContain("Slide 3 of 3")
      // The red mark follows s2, which is still on air.
      expect(redTile()).toBe(2)

      // A click on the screen side airs s4 at once.
      await act(async () => tiles()[1].click())
      expect(onAir()).toBe("s4")
      expect(redTile()).toBe(1)
    })

    it("keeps the live tile red when a save changes the live slide's picture", async () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      scheduleActions.selectSlide(1)
      await act(async () => root.render(<SlideStrip />))
      expect(redTile()).toBe(1)

      // The saved s2 has another background picture than the frame on air.
      // Program still shows s2 by its id, so its tile stays red.
      const [s1, s2, s3, s4] = DECK.slides
      const picture = {
        type: "image" as const,
        color: "#000000",
        gradient: null,
        image: { src: "new.png", fit: "cover" as const },
      }
      await act(async () => saveInStudio([s1, { ...s2, background: picture }, s3, s4]))
      expect(onAir()).toBe("s2")
      expect(redTile()).toBe(1)
    })

    it("reads a deck as on air while its on-air slide is hidden", async () => {
      function Probe() {
        return <i data-probe={String(useLiveOnAir())} />
      }
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      scheduleActions.selectSlide(1)
      await act(async () => root.render(<Probe />))
      const probe = () => host.querySelector("i")!.getAttribute("data-probe")
      expect(probe()).toBe("true")

      const [s1, s2, s3, s4] = DECK.slides
      await act(async () => saveInStudio([s1, { ...s2, hidden: true }, s3, s4]))
      expect(useScheduleStore.getState().liveGap).not.toBeNull()
      expect(onAir()).toBe("s2")
      expect(probe()).toBe("true")

      // Black takes it off air whether or not a gap is open.
      await act(async () => useBroadcastStore.getState().clearProgram())
      expect(probe()).toBe("false")
    })

    it("a hidden live slide leaves no tile red", async () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      scheduleActions.selectSlide(1)
      await act(async () => root.render(<SlideStrip />))

      const [s1, s2, s3, s4] = DECK.slides
      await act(async () => saveInStudio([s1, { ...s2, hidden: true }, s3, s4]))

      expect(tileText()).toEqual(["s1", "s3", "s4"])
      expect(redTile()).toBe(-1)
      // Next airs the slide that came after the hidden one.
      await act(async () => scheduleActions.nextSlide())
      expect(onAir()).toBe("s3")
      expect(redTile()).toBe(1)
    })

    describe("the gap a live slide leaves is found by its place in the saved deck", () => {
      const NEXT: Presentation = { ...DECK, id: "d2", title: "After", slides: [slide("n1")] }
      /** s3 on air in s1 s2 s3 s4, with another deck after it in the schedule. */
      async function s3OnAir() {
        usePresentationStore.getState().upsert(DECK)
        usePresentationStore.getState().upsert(NEXT)
        useScheduleStore.getState().addPresentation(DECK)
        useScheduleStore.getState().addPresentation(NEXT)
        scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
        scheduleActions.selectSlide(2)
        expect(onAir()).toBe("s3")
        await act(async () => root.render(<SlideStrip />))
      }

      it("hiding s1 and the live s3 together: Next airs s4", async () => {
        await s3OnAir()
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () =>
          saveInStudio([{ ...s1, hidden: true }, s2, { ...s3, hidden: true }, s4]),
        )
        expect(tileText()).toEqual(["s2", "s4"])
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s4")
      })

      it("deleting s1 and the live s3 together: Next airs s4", async () => {
        await s3OnAir()
        const [, s2, , s4] = DECK.slides
        await act(async () => saveInStudio([s2, s4]))
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s4")
      })

      it("hiding the live s3 when it was last of the shown slides: Next stops, with the next item in Preview", async () => {
        await s3OnAir()
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () =>
          saveInStudio([s1, s2, { ...s3, hidden: true }, { ...s4, hidden: true }]),
        )
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s3")
        expect(useScheduleStore.getState().cuedItem).toMatchObject({ title: "After" })
      })

      it("the gap outlives later saves: delete the live s3, then s1 and s2, and Next airs s4", async () => {
        await s3OnAir()
        const [s1, s2, s3, s4] = DECK.slides
        const s5 = slide("s5")
        await act(async () => saveInStudio([s1, s2, s3, s4, s5]))
        expect(onAir()).toBe("s3")
        await act(async () => saveInStudio([s1, s2, s4, s5]))
        await act(async () => saveInStudio([s4, s5]))
        expect(tileText()).toEqual(["s4", "s5"])
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s4")
      })

      it("the gap outlives later saves: delete the live s3, then s4, and Back airs s2", async () => {
        await s3OnAir()
        const [s1, s2, , s4] = DECK.slides
        await act(async () => saveInStudio([s1, s2, s4]))
        await act(async () => saveInStudio([s1, s2]))
        await act(async () => scheduleActions.prevSlide())
        expect(onAir()).toBe("s2")
      })

      it("deleting s2 and the live s3 together: Next airs s4 and Back airs s1", async () => {
        await s3OnAir()
        const [s1, , , s4] = DECK.slides
        await act(async () => saveInStudio([s1, s4]))
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s4")
        await act(async () => scheduleActions.prevSlide())
        expect(onAir()).toBe("s1")
      })

      it("the gap outlives later saves: delete the live s3, then s2, and Next airs s4", async () => {
        await s3OnAir()
        const [s1, s2, , s4] = DECK.slides
        await act(async () => saveInStudio([s1, s2, s4]))
        await act(async () => saveInStudio([s1, s4]))
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s4")
      })

      it("Back after hiding the live first slide stays in the deck", async () => {
        const PREV: Presentation = { ...DECK, id: "d0", title: "Before", slides: [slide("p1")] }
        usePresentationStore.getState().upsert(PREV)
        usePresentationStore.getState().upsert(DECK)
        useScheduleStore.getState().addPresentation(PREV)
        useScheduleStore.getState().addPresentation(DECK)
        scheduleActions.takeItem(useScheduleStore.getState().items[1].id)
        expect(onAir()).toBe("s1")
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () => saveInStudio([{ ...s1, hidden: true }, s2, s3, s4]))
        await act(async () => scheduleActions.prevSlide())
        expect(onAir()).toBe("s1")
        expect(useScheduleStore.getState().liveItem).toMatchObject({ title: "Notices" })
      })

      it("taking s1 after hiding the live s3 forgets the gap: Next airs s2", async () => {
        await s3OnAir()
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () => saveInStudio([s1, s2, { ...s3, hidden: true }, s4]))
        await act(async () => scheduleActions.selectSlide(0))
        expect(onAir()).toBe("s1")
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s2")
      })

      it("Back after hiding the live s3 airs s2, the slide before it", async () => {
        await s3OnAir()
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () => saveInStudio([s1, s2, { ...s3, hidden: true }, s4]))
        await act(async () => scheduleActions.prevSlide())
        expect(onAir()).toBe("s2")
      })

      it("Back airs the first slide when the gap follows it", async () => {
        usePresentationStore.getState().upsert(DECK)
        useScheduleStore.getState().addPresentation(DECK)
        scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
        scheduleActions.selectSlide(1)
        await act(async () => root.render(<ProgramPanel />))
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () => saveInStudio([s1, { ...s2, hidden: true }, s3, s4]))
        await act(async () => scheduleActions.prevSlide())
        expect(onAir()).toBe("s1")
      })

      describe("hiding the live B in A, B and C, then deleting the deck", () => {
        const ABC: Presentation = { ...DECK, slides: [slide("a"), slide("b"), slide("c")] }
        async function hideThenDelete() {
          const PREV: Presentation = { ...DECK, id: "d0", title: "Before", slides: [slide("p1")] }
          usePresentationStore.getState().upsert(PREV)
          usePresentationStore.getState().upsert(ABC)
          useScheduleStore.getState().addPresentation(PREV)
          useScheduleStore.getState().addPresentation(ABC)
          scheduleActions.takeItem(useScheduleStore.getState().items[1].id)
          scheduleActions.selectSlide(1)
          expect(onAir()).toBe("b")
          await act(async () => root.render(<ProgramPanel />))
          const [a, b, c] = ABC.slides
          await act(async () => saveInStudio([a, { ...b, hidden: true }, c]))
          await act(async () => {
            usePresentationStore.getState().closeEditor()
            usePresentationStore.getState().removeItem("d1")
          })
          expect(onAir()).toBe("b")
          // The panel draws again, as any later change would make it.
          await act(async () => root.render(<ProgramPanel />))
        }
        it("Next airs C", async () => {
          await hideThenDelete()
          await act(async () => scheduleActions.liveAdvance(1))
          expect(onAir()).toBe("c")
        })

        it("Back airs A", async () => {
          await hideThenDelete()
          await act(async () => scheduleActions.liveAdvance(-1))
          expect(onAir()).toBe("a")
        })
      })

      describe("hiding the live B in A, H (hidden), B and C, then deleting the deck", () => {
        const AHBC: Presentation = {
          ...DECK,
          slides: [slide("a"), { ...slide("h"), hidden: true }, slide("b"), slide("c")],
        }
        async function hideThenDelete() {
          const PREV: Presentation = { ...DECK, id: "d0", title: "Before", slides: [slide("p1")] }
          usePresentationStore.getState().upsert(PREV)
          usePresentationStore.getState().upsert(AHBC)
          useScheduleStore.getState().addPresentation(PREV)
          useScheduleStore.getState().addPresentation(AHBC)
          scheduleActions.takeItem(useScheduleStore.getState().items[1].id)
          scheduleActions.selectSlide(1)
          expect(onAir()).toBe("b")
          await act(async () => root.render(<ProgramPanel />))
          const [a, h, b, c] = AHBC.slides
          await act(async () => saveInStudio([a, h, { ...b, hidden: true }, c]))
          await act(async () => {
            usePresentationStore.getState().closeEditor()
            usePresentationStore.getState().removeItem("d1")
          })
          expect(onAir()).toBe("b")
          await act(async () => root.render(<ProgramPanel />))
        }
        it("keeps the live cursor on A, the gap's edge, so Stage Next shows C", async () => {
          await hideThenDelete()
          expect(useScheduleStore.getState().liveSlideIndex).toBe(0)
        })

        it("Next airs C", async () => {
          await hideThenDelete()
          await act(async () => scheduleActions.liveAdvance(1))
          expect(onAir()).toBe("c")
        })

        it("Back airs A", async () => {
          await hideThenDelete()
          await act(async () => scheduleActions.liveAdvance(-1))
          expect(onAir()).toBe("a")
        })

        it("↑ airs A and stays in the deck", async () => {
          await hideThenDelete()
          const stopKeys = startKeymap()
          try {
            await act(async () => {
              document.body.dispatchEvent(
                new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
              )
            })
            expect(onAir()).toBe("a")
            expect(useScheduleStore.getState().liveItem?.id).toBe(
              useScheduleStore.getState().items[1].id,
            )
          } finally {
            stopKeys()
          }
        })
      })

      describe("hiding the live A in a deck of A and B", () => {
        const TWO: Presentation = { ...DECK, slides: [slide("a"), slide("b")] }
        async function hideLiveA() {
          usePresentationStore.getState().upsert(TWO)
          useScheduleStore.getState().addPresentation(TWO)
          scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
          expect(onAir()).toBe("a")
          await act(async () =>
            root.render(
              <>
                <SchedulePanel />
                <ProgramPanel />
              </>,
            ),
          )
          const [a, b] = TWO.slides
          await act(async () => saveInStudio([{ ...a, hidden: true }, b]))
          expect(onAir()).toBe("a")
        }
        it("keeps the Program counter, and Next airs B", async () => {
          await hideLiveA()
          expect(host.textContent).toContain("Slide – of 1")
          await act(async () => scheduleActions.liveAdvance(-1))
          expect(onAir()).toBe("a")
          await act(async () => scheduleActions.liveAdvance(1))
          expect(onAir()).toBe("b")
        })

        it("keeps the schedule row marked live while A is still on air", async () => {
          await hideLiveA()
          const row = host.querySelector('[data-schedule-idx="0"]')!
          expect(row.querySelector('[data-slot="on-air-tag"]')).not.toBeNull()
          // Black takes it off air, and the mark goes with it.
          await act(async () => useBroadcastStore.getState().clearProgram())
          expect(row.querySelector('[data-slot="on-air-tag"]')).toBeNull()
        })
      })

      it("deleting the live s4 and adding s5 in one save: Next airs s5", async () => {
        await s3OnAir()
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s4")
        const [s1, s2, s3] = DECK.slides
        await act(async () => saveInStudio([s1, s2, s3, slide("s5")]))
        expect(onAir()).toBe("s4")
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s5")
      })

      it("deleting the live s4, then adding s5 in a later save: Next airs s5", async () => {
        await s3OnAir()
        await act(async () => scheduleActions.nextSlide())
        const [s1, s2, s3] = DECK.slides
        await act(async () => saveInStudio([s1, s2, s3]))
        await act(async () => saveInStudio([s1, s2, s3, slide("s5")]))
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s5")
      })

      it("deleting the live s3 and adding x in its place: Next airs x, not s4", async () => {
        await s3OnAir()
        const [s1, s2, , s4] = DECK.slides
        await act(async () => saveInStudio([s1, s2, slide("x"), s4]))
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("x")
      })

      it("the Program counter shows no place while the gap is open, and Next airs the slide after it", async () => {
        await s3OnAir()
        await act(async () => scheduleActions.nextSlide())
        await act(async () => root.render(<ProgramPanel />))
        const [s1, s2, s3] = DECK.slides
        await act(async () => saveInStudio([s1, s2, s3, slide("s5")]))
        expect(onAir()).toBe("s4")
        expect(host.textContent).toContain("Slide – of 4")
        await act(async () => scheduleActions.liveAdvance(1))
        expect(onAir()).toBe("s5")
        expect(host.textContent).toContain("Slide 4 of 4")
      })

      it("the Program counter shows no place when the live first slide is hidden", async () => {
        usePresentationStore.getState().upsert(DECK)
        useScheduleStore.getState().addPresentation(DECK)
        scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
        await act(async () => root.render(<ProgramPanel />))
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () => saveInStudio([{ ...s1, hidden: true }, s2, s3, s4]))
        expect(onAir()).toBe("s1")
        expect(host.textContent).toContain("Slide – of 3")
        expect(host.textContent).not.toContain("Slide 0 of 3")
      })

      it("hiding one slide before the live s3 keeps s3 live and red", async () => {
        await s3OnAir()
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () => saveInStudio([s1, { ...s2, hidden: true }, s3, s4]))
        expect(onAir()).toBe("s3")
        expect(redTile()).toBe(1)
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("s4")
      })
    })

    it("a live slide hidden and shown again is red again, and the cursor returns to it", async () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      scheduleActions.selectSlide(1)
      await act(async () => root.render(<SlideStrip />))

      const [s1, s2, s3, s4] = DECK.slides
      await act(async () => saveInStudio([s1, { ...s2, hidden: true }, s3, s4]))
      expect(redTile()).toBe(-1)
      await act(async () => saveInStudio([s1, s2, s3, s4]))

      expect(onAir()).toBe("s2")
      expect(tileText()).toEqual(["s1", "s2", "s3", "s4"])
      expect(redTile()).toBe(1)
      // Next steps on from the slide on air.
      await act(async () => scheduleActions.nextSlide())
      expect(onAir()).toBe("s3")
      expect(redTile()).toBe(2)
    })

    it("hiding the cued slide clears the cue and Preview, so Take airs nothing new", () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      scheduleActions.selectSlide(3)
      scheduleActions.cuePresentation(DECK, 1)
      expect(useBroadcastStore.getState().previewSlide?.id).toBe("s2")

      const [s1, s2, s3, s4] = DECK.slides
      saveInStudio([s1, { ...s2, hidden: true }, s3, s4])
      expect(useBroadcastStore.getState().previewSlide).toBeNull()
      expect(useScheduleStore.getState().cuedItem).toBeNull()

      scheduleActions.commitLive()
      expect(onAir()).toBe("s4")
    })

    it("moving the cued slide keeps Preview on it, and Take airs what Preview shows", () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.cuePresentation(DECK, 1)
      const [s1, s2, s3, s4] = DECK.slides
      saveInStudio([
        s1,
        s3,
        s4,
        { ...s2, elements: [{ ...(s2.elements[0] as TextElement), text: "text s2 new" }] },
      ])

      const preview = useBroadcastStore.getState().previewSlide
      expect(preview?.id).toBe("s2")
      expect(preview?.elements.some((e) => e.type === "text" && e.text === "text s2 new")).toBe(
        true,
      )
      scheduleActions.commitLive()
      expect(onAir()).toBe(preview?.id)
      expect(useBroadcastStore.getState().programSlide).toEqual(preview)
    })

    it("Take after a save airs the cued slide, not the slide now at its old place", () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.cuePresentation(DECK, 2)
      const [s1, s2, s3, s4] = DECK.slides
      saveInStudio([s3, s1, s2, s4])
      scheduleActions.commitLive()
      expect(onAir()).toBe("s3")
    })
  })
})

describe("slide strip media controls", () => {
  it("drops a trim drag in progress when the clip changes", async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    const clip = (id: string) => ({
      id,
      kind: "video" as const,
      src: `asset://${id}.mp4`,
      path: `/${id}.mp4`,
      name: id,
      fit: "cover" as const,
      loop: false,
      mute: false,
    })
    const item = { id: "i1", kind: "media", source: "manual", media: clip("a") } as ScheduleItem
    scheduleActions.clearCue()
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [item] })
    scheduleActions.takeItem(item.id)
    setProgress({ currentTime: 0, duration: 10 })
    document.body.innerHTML = ""
    const root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SlideStrip />))

    // Trim lives behind the bar's button while the half is small.
    const handle = () => document.querySelector<HTMLDivElement>('[title="Drag to set the start"]')!
    const open = () =>
      act(async () => document.querySelector<HTMLElement>('[title="All controls"]')!.click())
    expect(handle()).toBeNull()
    await open()
    const el = handle()
    el.setPointerCapture = vi.fn()
    el.releasePointerCapture = vi.fn()
    el.hasPointerCapture = () => true
    el.parentElement!.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect
    const fire = (target: Element, type: string, x: number) =>
      act(() => {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x }))
      })
    fire(el, "pointerdown", 0)
    fire(el, "pointermove", 50)

    await act(async () => useBroadcastStore.setState({ programMedia: clip("b") }))
    // The new clip's bar starts closed.
    expect(handle()).toBeNull()
    await open()
    const next = handle()
    expect(next).not.toBe(el)
    fire(next, "pointerup", 50)
    expect(useBroadcastStore.getState().programMedia?.inPoint).toBeUndefined()
    act(() => root.unmount())
    setProgress({ currentTime: 0, duration: 0 })
  })
})

describe("slide strip media", () => {
  let root: Root
  const photo = {
    id: "p1",
    kind: "image" as const,
    src: "asset://p1.png",
    path: "/p1.png",
    name: "Harvest banner",
    fit: "cover" as const,
    loop: false,
    mute: false,
  }
  const photoItem = { id: "ip", kind: "media", source: "manual", media: photo } as ScheduleItem
  const bars = () => [...document.querySelectorAll<HTMLElement>('[data-slot="live-media-bar"]')]

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    document.body.innerHTML = ""
    scheduleActions.clearCue()
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => {
    act(() => root.unmount())
    scheduleActions.clearCue()
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    setProgress({ currentTime: 0, duration: 0 })
  })

  it("holds an image on screen in its bar, with no rows", async () => {
    useScheduleStore.setState({ items: [photoItem] })
    scheduleActions.takeItem(photoItem.id)
    await act(async () => root.render(<SlideStrip />))

    expect(bars().map((b) => b.dataset.stage)).toEqual(["program"])
    expect(bars()[0].textContent).toContain("Harvest banner")
    expect(titleOfHalf("screen")).toBe("Harvest banner")
    expect(headerText("screen", "slide-place")).toBe("On screen · Image")
    expect(document.querySelector('[data-slot="slide-list"]')).toBeNull()
    expect(half("screen")!.querySelector("kbd")).toBeNull()
    // Fit and framing open from the bar.
    expect(document.querySelector('[data-slot="frame-controls"]')).toBeNull()
    await act(async () => bars()[0].querySelector<HTMLElement>('[title="All controls"]')!.click())
    expect(document.querySelector('[data-slot="frame-controls"]')).not.toBeNull()
  })

  it("names the picture Enter shows next, and the one B brings back", async () => {
    const hymn = song("h", "Holy")
    useScheduleStore.setState({ items: [hymn, photoItem] })
    scheduleActions.takeItem(hymn.id)
    scheduleActions.selectSlide(2)
    await act(async () => root.render(<SlideStrip />))
    expect(ending()).toBe("End of the song. Enter shows Harvest banner.")

    await act(async () => scheduleActions.takeItem(photoItem.id))
    await act(async () => useBroadcastStore.getState().toggleBlack())
    expect(document.body.textContent).toContain("B brings Harvest banner back.")
  })

  it("keeps the bar in place when Preview takes another item", async () => {
    const hymn = song("h", "Holy")
    useScheduleStore.setState({ items: [photoItem, hymn] })
    scheduleActions.takeItem(photoItem.id)
    scheduleActions.clearCue()
    await act(async () => root.render(<SlideStrip />))
    const bar = bars()[0]
    expect(bar).toBeDefined()

    await act(async () => scheduleActions.selectItem(hymn.id))
    expect(bars()).toEqual([bar])
    expect(states("preview")).toEqual(["in-preview", "default", "default"])
  })

  it("sets up an image in Preview from its bar, and nothing reaches the screen", async () => {
    useScheduleStore.setState({ items: [photoItem] })
    scheduleActions.selectItem(photoItem.id)
    await act(async () => root.render(<SlideStrip />))
    const bar = bars()[0]
    expect(bar.dataset.stage).toBe("preview")
    expect(bar.textContent).toContain("Harvest banner")
    expect(bar.querySelector('[data-slot="live-dot"]')).toBeNull()
    expect(headerText("preview", "slide-place")).toBe("In Preview · Image")

    await act(async () => bar.querySelector<HTMLElement>('[title="Zoom in"]')!.click())
    expect(useBroadcastStore.getState().previewMedia?.frame?.zoom).toBe(1.25)
    expect(useBroadcastStore.getState().programMedia).toBeNull()
  })

  it("gives a video in Preview no transport, and trims it without the playhead", async () => {
    const clip = {
      ...photo,
      id: "v1",
      kind: "video" as const,
      src: "asset://v1.mp4",
      name: "Offering",
    }
    const clipItem = { id: "iv", kind: "media", source: "manual", media: clip } as ScheduleItem
    useScheduleStore.setState({ items: [clipItem] })
    scheduleActions.selectItem(clipItem.id)
    await act(async () => root.render(<SlideStrip />))
    const bar = bars()[0]
    expect(bar.querySelector('[title="Play"], [title="Pause"]')).toBeNull()
    expect(bar.querySelector('[title="Click to seek"]')).toBeNull()
    await act(async () => bar.querySelector<HTMLElement>('[title="All controls"]')!.click())
    // The trim reads the length from the file, since Program's is another clip's.
    const file = document.querySelector<HTMLVideoElement>("video.hidden")!
    Object.defineProperty(file, "duration", { value: 30 })
    await act(async () => file.dispatchEvent(new Event("loadedmetadata")))
    expect(document.querySelector('[title="Drag to set the start"]')).not.toBeNull()
    expect(document.querySelector('[title="Set the start to the current playhead"]')).toBeNull()
    expect(document.querySelector('[title="Click to seek"]')).toBeNull()
  })

  it("gives each side its own bar when both hold media", async () => {
    const other = { ...photo, id: "p2", name: "Second banner" }
    const otherItem = { id: "ip2", kind: "media", source: "manual", media: other } as ScheduleItem
    useScheduleStore.setState({ items: [photoItem, otherItem] })
    scheduleActions.takeItem(photoItem.id)
    await act(async () => root.render(<SlideStrip />))
    expect(bars().map((b) => b.dataset.stage)).toEqual(["preview", "program"])
    expect(bars()[0].textContent).toContain("Second banner")
    expect(bars()[1].textContent).toContain("Harvest banner")
  })

  it("keeps a video's transport on screen while Preview lists a deck", async () => {
    const clip = {
      ...photo,
      id: "v",
      kind: "video" as const,
      src: "asset://v.mp4",
      path: "/v.mp4",
      name: "Offering video",
    }
    const item = { id: "iv", kind: "media", source: "manual", media: clip } as ScheduleItem
    useScheduleStore.setState({ items: [item] })
    scheduleActions.takeItem(item.id)
    setProgress({ currentTime: 0, duration: 10 })
    const deck = blankPresentation()
    scheduleActions.cuePresentation(deck, 0)
    await act(async () => root.render(<SlideStrip />))

    const bar = half("screen")!.querySelector('[data-slot="live-media-bar"]')!
    expect(bar.textContent).toContain("Offering video")
    expect(bar.querySelector('[title="Pause"]')).not.toBeNull()
    expect(bar.querySelector('[title="Click to seek"]')).not.toBeNull()
    await act(async () => bar.querySelector<HTMLElement>('[title="All controls"]')!.click())
    expect(document.querySelector('[title="Drag to set the start"]')).not.toBeNull()
    expect(rows("preview")).toHaveLength(deck.slides.length)
  })

  it("shows every media setting under the bar when the half has room", async () => {
    const was = globalThis.ResizeObserver
    const sizes = Object.getOwnPropertyDescriptors(Element.prototype)
    let room = { w: 800, h: 500 }
    let fire = () => {}
    globalThis.ResizeObserver = class {
      cb: () => void
      constructor(cb: () => void) {
        this.cb = cb
      }
      observe() {
        fire = () => this.cb()
        this.cb()
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    Object.defineProperty(Element.prototype, "clientWidth", {
      configurable: true,
      get: () => room.w,
    })
    Object.defineProperty(Element.prototype, "clientHeight", {
      configurable: true,
      get: () => room.h,
    })
    try {
      useScheduleStore.setState({ items: [photoItem] })
      scheduleActions.takeItem(photoItem.id)
      await act(async () => root.render(<SlideStrip />))
      const inline = () => document.querySelector('[data-slot="inline-media-controls"]')
      expect(inline()?.querySelector('[data-slot="frame-controls"]')).not.toBeNull()
      expect(document.querySelector('[title="All controls"]')).toBeNull()

      // A short half folds them back behind the bar's button.
      room = { w: 800, h: 200 }
      await act(async () => fire())
      expect(inline()).toBeNull()
      expect(document.querySelector('[title="All controls"]')).not.toBeNull()
    } finally {
      globalThis.ResizeObserver = was
      Object.defineProperty(Element.prototype, "clientWidth", sizes.clientWidth)
      Object.defineProperty(Element.prototype, "clientHeight", sizes.clientHeight)
    }
  })

  it("names a deck row by its number and title", async () => {
    useScheduleStore.getState().addPresentation(SAMPLE_PRESENTATION)
    const deck = useScheduleStore.getState().items[0]
    scheduleActions.selectItem(deck.id)
    await act(async () => root.render(<SlideStrip />))
    expect(rows("preview")[0].getAttribute("aria-label")).toBe("1, Welcome, in Preview")
    expect(headerText("preview", "slide-place")).toMatch(/^In Preview · Slide 1 of \d+$/)
  })
})
