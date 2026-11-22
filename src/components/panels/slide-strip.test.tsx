// @vitest-environment jsdom
import { Activity, act } from "react"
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

import { useBroadcastStore } from "@/stores/broadcast-store"
import { blankPresentation, usePresentationStore } from "@/stores/presentation-store"
import {
  scheduleActions,
  startDeckFollow,
  useLiveOnAir,
  useScheduleStore,
} from "@/stores/schedule-store"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { slidesForItem } from "@/lib/schedule-slides"
import { SAMPLE_PRESENTATION } from "@/lib/sample-presentation"
import type { Presentation, ScheduleItem, Slide, TextElement, Verse } from "@/types"
import { startKeymap } from "@/engine/keymap"
import { setProgress } from "@/engine/program-progress"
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
    const tiles = () => [
      ...document.querySelectorAll<HTMLElement>('[data-slot="slide-strip"] button'),
    ]
    expect(tiles()).toHaveLength(1)
    expect(tiles()[0].dataset.state).toBe("on-screen")

    const onAir = useBroadcastStore.getState().program
    await act(async () => useBroadcastStore.getState().setDefaultTheme("scripture", BIG.id))

    // Program still holds verses 1 to 3. The first new page is verse 1 alone.
    expect(useBroadcastStore.getState().program).toBe(onAir)
    expect(tiles().length).toBeGreaterThan(1)
    expect(tiles()[0].textContent).toContain("John 3:1")
    expect(tiles()[0].textContent).not.toContain("John 3:1-3")
    for (const tile of tiles()) expect(tile.dataset.state).not.toBe("on-screen")
    // The cursor stays put so the arrows still work from there.
    expect(tiles()[0].hasAttribute("data-cursor")).toBe(true)

    // Taking the page again puts it on air and the tile turns red.
    await act(async () => scheduleActions.selectSlide(0))
    expect(tiles()[0].dataset.state).toBe("on-screen")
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
    const tiles = () => [
      ...document.querySelectorAll<HTMLElement>('[data-slot="slide-strip"] button'),
    ]
    expect(tiles().map((t) => t.dataset.state === "on-screen")).toEqual([true, false])

    await act(async () => scheduleActions.selectSlide(1))
    expect(tiles().map((t) => t.dataset.state === "on-screen")).toEqual([false, true])
  })

  it("names the live item and marks the tiles on screen and in preview", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.takeItem(hymn.id)
    // Cue the next verse of the same song while the first is on air.
    scheduleActions.selectItem(hymn.id, 1)
    await act(async () => root.render(<SlideStrip />))
    const piece = document.querySelector('[data-slot="slides-piece"]')!
    expect(piece.textContent).toContain("Holy · 3 slides")
    const tiles = () => [
      ...document.querySelectorAll<HTMLElement>('[data-slot="slide-strip"] button'),
    ]
    expect(tiles().map((t) => t.dataset.state)).toEqual(["on-screen", "in-preview", "default"])
    expect(tiles()[0].textContent).toBe("Holy 1Verse 1On screen")
    expect(tiles()[1].textContent).toBe("Holy 2Verse 2In preview")
    expect(tiles()[2].textContent).toBe("Holy 3Verse 3")

    // A click puts the slide in Preview and leaves the screen alone.
    await act(async () => tiles()[2].click())
    expect(useScheduleStore.getState().liveSlideIndex).toBe(0)
    expect(useBroadcastStore.getState().preview?.segments[0].text).toBe("Holy 3")
    expect(tiles().map((t) => t.dataset.state)).toEqual(["on-screen", "default", "in-preview"])
  })

  const tiles = () => [
    ...document.querySelectorAll<HTMLElement>('[data-slot="slide-strip"] button'),
  ]
  const states = () => tiles().map((t) => t.dataset.state)
  const onAirWords = () => useBroadcastStore.getState().program?.segments[0].text
  const previewWords = () => useBroadcastStore.getState().preview?.segments[0].text

  it("shows the item in Preview, not the one on air", async () => {
    const live = song("h1", "Holy")
    const next = song("h2", "Amazing Grace")
    useScheduleStore.setState({ items: [live, next] })
    scheduleActions.takeItem(live.id)
    scheduleActions.selectItem(next.id)
    await act(async () => root.render(<SlideStrip />))
    const piece = document.querySelector('[data-slot="slides-piece"]')!
    expect(piece.textContent).toContain("Amazing Grace · 3 slides")
    expect(states()).toEqual(["in-preview", "default", "default"])
    expect(tiles()[0].textContent).toBe("Amazing Grace 1Verse 1In preview")
  })

  it("puts the slide on screen on a double-click, the way Take does", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.selectItem(hymn.id)
    await act(async () => root.render(<SlideStrip />))
    expect(onAirWords()).toBeUndefined()

    await act(async () => {
      tiles()[1].click()
      tiles()[1].click()
      tiles()[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    })
    expect(onAirWords()).toBe("Holy 2")
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
    expect(states()).toEqual(["default", "on-screen", "default"])
  })

  it("puts the focused tile on screen on Enter, and Takes only once", async () => {
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive")
    try {
      const hymn = song("h1", "Holy")
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.selectItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      tiles()[2].focus()
      await act(async () => {
        tiles()[2].dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      expect(onAirWords()).toBe("Holy 3")
      expect(take).toHaveBeenCalledTimes(1)
      expect(states()).toEqual(["default", "default", "on-screen"])
    } finally {
      take.mockRestore()
      stop()
    }
  })

  it("follows the item on air while Preview is empty, and a click previews", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.takeItem(hymn.id)
    scheduleActions.clearCue()
    await act(async () => root.render(<SlideStrip />))
    const piece = document.querySelector('[data-slot="slides-piece"]')!
    expect(piece.textContent).toContain("Holy · 3 slides")
    expect(states()).toEqual(["on-screen", "default", "default"])

    await act(async () => tiles()[1].click())
    expect(previewWords()).toBe("Holy 2")
    expect(onAirWords()).toBe("Holy 1")
    expect(states()).toEqual(["on-screen", "in-preview", "default"])
  })

  it("marks a tile on screen, not in preview, when Preview holds the slide on air", async () => {
    const hymn = song("h1", "Holy")
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.takeItem(hymn.id)
    // Take leaves the slide in Preview as well.
    expect(previewWords()).toBe("Holy 1")
    await act(async () => root.render(<SlideStrip />))
    expect(states()).toEqual(["on-screen", "default", "default"])
    expect(tiles()[0].textContent).toBe("Holy 1Verse 1On screen")
  })

  it("steps Preview on ↓ and ↑, and the screen on PageDown, past the item's end too", async () => {
    const stop = startKeymap()
    const key = (k: string) =>
      act(async () => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: k, code: k, bubbles: true, cancelable: true }),
        )
      })
    try {
      const hymn = song("h1", "Holy")
      const next = song("h2", "Amazing Grace")
      useScheduleStore.setState({ items: [hymn, next] })
      scheduleActions.takeItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))

      await key("ArrowDown")
      expect(previewWords()).toBe("Holy 2")
      expect(onAirWords()).toBe("Holy 1")
      expect(tiles()[1].hasAttribute("data-cursor")).toBe(true)
      await key("ArrowDown")
      await key("ArrowUp")
      expect(previewWords()).toBe("Holy 2")
      await key("ArrowDown")
      await key("ArrowDown")
      // Past the last slide Preview moves to the next item.
      expect(previewWords()).toBe("Amazing Grace 1")
      expect(useScheduleStore.getState().activeItemId).toBe(next.id)

      await key("PageDown")
      expect(onAirWords()).toBe("Holy 2")
      expect(previewWords()).toBe("Amazing Grace 1")
    } finally {
      stop()
    }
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
  const hymn = song("s1", "Holy")
  const centred: string[] = []

  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SlideStrip />
        </Activity>,
      ),
    )

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    centred.length = 0
    Element.prototype.scrollIntoView = function (this: Element) {
      centred.push(this.textContent ?? "")
    }
    document.body.innerHTML = ""
    // Nothing in Preview, so the strip follows the live item.
    scheduleActions.clearCue()
    useScheduleStore.setState({ items: [hymn], liveItem: hymn, liveSlideIndex: 0 })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    show(true)
    await frame()
  })

  afterEach(() => act(() => root.unmount()))

  it("centres the live slide when it moves", async () => {
    expect(centred).toEqual([expect.stringContaining("Holy 1")])
    act(() => useScheduleStore.setState({ liveSlideIndex: 2 }))
    await frame()
    expect(centred.at(-1)).toContain("Holy 3")
  })

  it("leaves a scrolled strip alone on renders that change neither", async () => {
    centred.length = 0
    // The same item again, as a refreshed deck sends it.
    act(() => useScheduleStore.setState({ liveItem: { ...hymn } }))
    await frame()
    show(false)
    show(true)
    await frame()
    expect(centred).toEqual([])
  })

  it("does not centre when the live slide moves and comes back before the frame", async () => {
    centred.length = 0
    act(() => {
      useScheduleStore.setState({ liveSlideIndex: 2 })
      useScheduleStore.setState({ liveSlideIndex: 0 })
    })
    await frame()
    expect(centred).toEqual([])
  })

  it("centres a slide that went live while the strip was away", async () => {
    centred.length = 0
    show(false)
    act(() => useScheduleStore.setState({ liveSlideIndex: 1 }))
    await frame()
    show(true)
    await frame()
    expect(centred).toEqual([expect.stringContaining("Holy 2")])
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
  })

  const tiles = () => [
    ...host.querySelectorAll<HTMLButtonElement>('[data-slot="slide-strip"] button'),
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
    it("the strip shows the saved order and a tile double-click airs that tile's slide", async () => {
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

      // A click puts s4 in Preview and leaves s2 on air.
      await act(async () => tiles()[1].click())
      expect(onAir()).toBe("s2")
      expect(useBroadcastStore.getState().previewSlide?.id).toBe("s4")
      expect(tiles()[1].dataset.state).toBe("in-preview")
      expect(redTile()).toBe(2)

      await act(async () => {
        tiles()[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
      })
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

      it("hiding the live s3 when it was last of the shown slides: Next goes on to the next item", async () => {
        await s3OnAir()
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () =>
          saveInStudio([s1, s2, { ...s3, hidden: true }, { ...s4, hidden: true }]),
        )
        await act(async () => scheduleActions.nextSlide())
        expect(onAir()).toBe("n1")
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

      it("Back after hiding the live first slide airs the item before the deck", async () => {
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
        expect(onAir()).toBe("p1")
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

      it("Back on the Program panel is open when the gap follows the first slide", async () => {
        usePresentationStore.getState().upsert(DECK)
        useScheduleStore.getState().addPresentation(DECK)
        scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
        scheduleActions.selectSlide(1)
        await act(async () => root.render(<ProgramPanel />))
        const [s1, s2, s3, s4] = DECK.slides
        await act(async () => saveInStudio([s1, { ...s2, hidden: true }, s3, s4]))
        const back = host.querySelector<HTMLButtonElement>('button[title^="Previous slide"]')!
        expect(back.disabled).toBe(false)
        await act(async () => back.click())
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
        const button = (title: string) =>
          host.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)!

        it("keeps both Program buttons open", async () => {
          await hideThenDelete()
          expect(button("Previous slide").disabled).toBe(false)
          expect(button("Next slide").disabled).toBe(false)
        })

        it("Next airs C", async () => {
          await hideThenDelete()
          await act(async () => button("Next slide").click())
          expect(onAir()).toBe("c")
        })

        it("Back airs A", async () => {
          await hideThenDelete()
          await act(async () => button("Previous slide").click())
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
        const button = (title: string) =>
          host.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)!

        it("keeps the live cursor on A, the gap's edge, so Stage Next shows C", async () => {
          await hideThenDelete()
          expect(useScheduleStore.getState().liveSlideIndex).toBe(0)
        })

        it("Next airs C", async () => {
          await hideThenDelete()
          await act(async () => button("Next slide").click())
          expect(onAir()).toBe("c")
        })

        it("Back is open and airs A", async () => {
          await hideThenDelete()
          expect(button("Previous slide").disabled).toBe(false)
          await act(async () => button("Previous slide").click())
          expect(onAir()).toBe("a")
        })

        it("PageUp airs A and stays in the deck", async () => {
          await hideThenDelete()
          const stopKeys = startKeymap()
          try {
            await act(async () => {
              document.body.dispatchEvent(
                new KeyboardEvent("keydown", { key: "PageUp", bubbles: true, cancelable: true }),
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
        const button = (title: string) =>
          host.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)

        it("keeps the Program counter and Next, and Next airs B", async () => {
          await hideLiveA()
          expect(host.textContent).toContain("Slide – of 1")
          const next = button("Next slide")!
          expect(next.disabled).toBe(false)
          expect(button("Previous slide")!.disabled).toBe(true)
          await act(async () => next.click())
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

      it("the Program counter shows no place while the gap is open, and Next is open to the slide after it", async () => {
        await s3OnAir()
        await act(async () => scheduleActions.nextSlide())
        await act(async () => root.render(<ProgramPanel />))
        const [s1, s2, s3] = DECK.slides
        await act(async () => saveInStudio([s1, s2, s3, slide("s5")]))
        expect(onAir()).toBe("s4")
        expect(host.textContent).toContain("Slide – of 4")
        const next = host.querySelector<HTMLButtonElement>('button[title^="Next slide"]')!
        expect(next.disabled).toBe(false)
        await act(async () => next.click())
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
    useScheduleStore.setState({ items: [item], liveItem: item, liveSlideIndex: 0 })
    useBroadcastStore.setState({ programMedia: clip("a") })
    setProgress({ currentTime: 0, duration: 10 })
    document.body.innerHTML = ""
    const root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SlideStrip />))

    // Trim lives behind the bar's button, for a clip that fills the strip too.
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

describe("slide strip with a video on air", () => {
  it("keeps the video's controls above the tiles while Preview holds something else", async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    const clip = {
      id: "v",
      kind: "video" as const,
      src: "asset://v.mp4",
      path: "/v.mp4",
      name: "Offering video",
      fit: "cover" as const,
      loop: false,
      mute: false,
    }
    const item = { id: "iv", kind: "media", source: "manual", media: clip } as ScheduleItem
    scheduleActions.clearCue()
    useScheduleStore.setState({ items: [item], liveItem: item, liveSlideIndex: 0 })
    useBroadcastStore.setState({ programMedia: clip })
    setProgress({ currentTime: 0, duration: 10 })
    const deck = blankPresentation()
    scheduleActions.cuePresentation(deck, 0)
    document.body.innerHTML = ""
    const root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SlideStrip />))

    const bar = document.querySelector('[data-slot="live-media-bar"]')!
    expect(bar.textContent).toContain("Offering video")
    expect(bar.querySelector('[title="Pause"]')).not.toBeNull()
    expect(bar.querySelector('[title="Click to seek"]')).not.toBeNull()
    // Trim, fit and end behavior open from the bar.
    await act(async () => bar.querySelector<HTMLElement>('[title="All controls"]')!.click())
    expect(document.querySelector('[title="Drag to set the start"]')).not.toBeNull()
    expect(document.querySelectorAll('[data-slot="slide-strip"] button').length).toBe(
      deck.slides.length,
    )
    act(() => root.unmount())
    setProgress({ currentTime: 0, duration: 0 })
    scheduleActions.clearCue()
  })
})

describe("slide strip layout", () => {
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
  const lyric = (id: string, count: number) =>
    ({
      id,
      kind: "song",
      source: "manual",
      songId: 1,
      number: 1,
      title: "Holy",
      sections: Array.from({ length: count }, (_, i) => ({
        position: i,
        label: `Verse ${i + 1}`,
        kind: "verse",
        text: `Holy ${i + 1}`,
      })),
    }) as ScheduleItem
  const strip = () => document.querySelector<HTMLElement>('[data-slot="slide-strip"]')!
  const tiles = () => [...strip().querySelectorAll<HTMLElement>("button")]
  const more = () =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="strip-more"]')].map((b) =>
      b.getAttribute("aria-label"),
    )

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    document.body.innerHTML = ""
    scheduleActions.clearCue()
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    // The deck tests above leave the Studio open, and it takes the arrow keys.
    usePresentationStore.setState({ isEditorOpen: false })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => {
    act(() => root.unmount())
    scheduleActions.clearCue()
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
  })

  it("shows an image on air as one red tile under the same bar as any other state", async () => {
    useScheduleStore.setState({ items: [photoItem] })
    scheduleActions.takeItem(photoItem.id)
    await act(async () => root.render(<SlideStrip />))

    const bar = document.querySelector('[data-slot="live-media-bar"]')!
    expect(bar.textContent).toContain("On screen")
    expect(bar.textContent).toContain("Harvest banner")
    expect(tiles().map((t) => t.dataset.state)).toEqual(["on-screen"])
    expect(tiles()[0].querySelector("img")?.getAttribute("src")).toBe(photo.src)
    expect(tiles()[0].textContent).toBe("ImageOn screen")
    // Fit and framing open from the bar. Nothing is stacked beside the tile.
    expect(document.querySelector('[data-slot="frame-controls"]')).toBeNull()
    await act(async () => bar.querySelector<HTMLElement>('[title="All controls"]')!.click())
    expect(document.querySelector('[data-slot="frame-controls"]')).not.toBeNull()
  })

  it("keeps the bar in place when Preview takes another item", async () => {
    const hymn = lyric("h", 3)
    useScheduleStore.setState({ items: [photoItem, hymn] })
    scheduleActions.takeItem(photoItem.id)
    await act(async () => root.render(<SlideStrip />))
    const bar = document.querySelector('[data-slot="live-media-bar"]')
    expect(bar).not.toBeNull()

    await act(async () => scheduleActions.selectItem(hymn.id))
    expect(document.querySelector('[data-slot="live-media-bar"]')).toBe(bar)
    expect(tiles().map((t) => t.dataset.state)).toEqual(["in-preview", "default", "default"])
  })

  it("the tile on air follows the zoom set from the bar", async () => {
    useScheduleStore.setState({ items: [photoItem] })
    scheduleActions.takeItem(photoItem.id)
    await act(async () => root.render(<SlideStrip />))
    expect(tiles()[0].querySelector("img")!.style.transform).toBe("none")
    await act(async () => document.querySelector<HTMLElement>('[title="Zoom in"]')!.click())
    expect(tiles()[0].querySelector("img")!.style.transform).toBe("scale(1.25)")
  })

  it("shows an image in Preview as its picture, under a bar that sets it up", async () => {
    useScheduleStore.setState({ items: [photoItem] })
    scheduleActions.selectItem(photoItem.id)
    await act(async () => root.render(<SlideStrip />))
    const bar = document.querySelector<HTMLElement>('[data-slot="live-media-bar"]')!
    expect(bar.dataset.stage).toBe("preview")
    expect(bar.textContent).toContain("In preview")
    expect(bar.textContent).toContain("Harvest banner")
    expect(bar.querySelector('[data-slot="live-dot"]')).toBeNull()
    expect(tiles()[0].querySelector("img")).not.toBeNull()
    expect(tiles()[0].textContent).toBe("ImageIn preview")

    // Its zoom goes to Preview's copy, and nothing reaches the screen.
    await act(async () => bar.querySelector<HTMLElement>('[title="Zoom in"]')!.click())
    expect(useBroadcastStore.getState().previewMedia?.frame?.zoom).toBe(1.25)
    expect(useBroadcastStore.getState().programMedia).toBeNull()
    expect(tiles()[0].querySelector("img")!.style.transform).toBe("scale(1.25)")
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
    const bar = document.querySelector<HTMLElement>('[data-slot="live-media-bar"]')!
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

  it("keeps the bar for the media on air when Preview holds another image", async () => {
    const other = { ...photo, id: "p2", name: "Second banner" }
    const otherItem = { id: "ip2", kind: "media", source: "manual", media: other } as ScheduleItem
    useScheduleStore.setState({ items: [photoItem, otherItem] })
    scheduleActions.takeItem(photoItem.id)
    await act(async () => scheduleActions.selectItem(otherItem.id))
    await act(async () => root.render(<SlideStrip />))
    const bars = document.querySelectorAll<HTMLElement>('[data-slot="live-media-bar"]')
    expect(bars).toHaveLength(1)
    expect(bars[0].dataset.stage).toBe("program")
  })

  it("shows every media setting under the bar when the card has room", async () => {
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

      // A short card folds them back behind the bar's button.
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

  it("names a deck tile by its number and title", async () => {
    useScheduleStore.getState().addPresentation(SAMPLE_PRESENTATION)
    const deck = useScheduleStore.getState().items[0]
    scheduleActions.selectItem(deck.id)
    await act(async () => root.render(<SlideStrip />))
    expect(tiles()[0].textContent).toContain("1 · Welcome")
    expect(tiles()[0].textContent).not.toContain("Slide 1")
  })

  it("is one Tab stop, on the cursor's tile", async () => {
    const hymn = lyric("h", 4)
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.selectItem(hymn.id, 2)
    await act(async () => root.render(<SlideStrip />))
    expect(tiles().map((t) => t.tabIndex)).toEqual([-1, -1, 0, -1])
    await act(async () => scheduleActions.previewAdvance(-1))
    expect(tiles().map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1])
  })

  it("moves focus with the cursor when ↓ steps from a focused tile, and Enter shows that slide", async () => {
    const stop = startKeymap()
    try {
      const hymn = lyric("h", 3)
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.selectItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
      const press = (key: string) =>
        act(async () => {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }),
          )
        })
      tiles()[0].focus()
      await press("ArrowDown")
      expect(document.activeElement).toBe(tiles()[1])
      await press("Enter")
      expect(useBroadcastStore.getState().program?.segments[0].text).toBe("Holy 2")
    } finally {
      stop()
    }
  })

  it("leaves focus alone when the cursor moves and no tile has it", async () => {
    const hymn = lyric("h", 3)
    useScheduleStore.setState({ items: [hymn] })
    scheduleActions.selectItem(hymn.id)
    await act(async () => root.render(<SlideStrip />))
    await act(async () => scheduleActions.previewAdvance(1))
    expect(document.activeElement).toBe(document.body)
  })

  describe("with more tiles than fit", () => {
    // Tiles 100 wide in a strip 250 wide, scrolled by `left`.
    const lay = (left: number) => {
      const el = strip()
      Object.defineProperty(el, "clientWidth", { configurable: true, value: 250 })
      Object.defineProperty(el, "scrollWidth", { configurable: true, value: 800 })
      el.getBoundingClientRect = () => ({ left: 0, right: 250, top: 0, bottom: 80 }) as DOMRect
      tiles().forEach((t, i) => {
        t.getBoundingClientRect = () =>
          ({ left: i * 100 - left, right: i * 100 + 100 - left, top: 0, bottom: 80 }) as DOMRect
      })
      act(() => {
        el.dispatchEvent(new Event("scroll"))
      })
    }

    beforeEach(async () => {
      const hymn = lyric("h", 8)
      useScheduleStore.setState({ items: [hymn] })
      scheduleActions.selectItem(hymn.id)
      await act(async () => root.render(<SlideStrip />))
    })

    it("shows nothing while every tile fits", () => {
      expect(more()).toEqual([])
      expect(strip().dataset.moreAfter).toBeUndefined()
    })

    it("counts the tiles off each side and fades that side", () => {
      lay(0)
      expect(more()).toEqual(["6 more slides after"])
      expect(strip().dataset.moreBefore).toBeUndefined()
      expect(strip().dataset.moreAfter).toBe("true")

      lay(300)
      expect(more()).toEqual(["3 more slides before", "3 more slides after"])
      expect(strip().dataset.moreBefore).toBe("true")

      lay(550)
      expect(more()).toEqual(["6 more slides before"])
      expect(strip().dataset.moreAfter).toBeUndefined()
    })

    it("scrolls a page on a press of the count, and the counts take no Tab stop", async () => {
      lay(0)
      const scrollBy = vi.fn()
      strip().scrollBy = scrollBy
      const after = document.querySelector<HTMLElement>('[data-slot="strip-more"]')!
      expect(after.tabIndex).toBe(-1)
      await act(async () => after.click())
      expect(scrollBy).toHaveBeenCalledWith({ left: 200, behavior: "smooth" })
      // The counts are not tiles.
      expect(tiles()).toHaveLength(8)
    })
  })
})
