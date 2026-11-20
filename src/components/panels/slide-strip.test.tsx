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

import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, startDeckFollow, useScheduleStore } from "@/stores/schedule-store"
import type { Presentation, Slide, TextElement } from "@/types"
import { startKeymap } from "@/engine/keymap"
import { ProgramPanel } from "./program-panel"
import { SchedulePanel } from "./schedule-panel"
import { SlideStrip } from "./slide-strip"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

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
const redTile = () => tiles().findIndex((t) => t.className.includes("border-live"))

/** Save the deck from the Studio with these slides, as autosave does. */
function saveInStudio(slides: Slide[]) {
  const ps = usePresentationStore.getState()
  ps.openEditor("d1")
  usePresentationStore.setState({ draft: { ...usePresentationStore.getState().draft!, slides } })
  usePresentationStore.getState().saveEditor()
}

describe("live deck edited in the Studio", () => {
  it("the strip shows the saved order and a tile click airs that tile's slide", async () => {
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
    expect(host.textContent).toContain("3/3")
    // The red mark follows s2, which is still on air.
    expect(redTile()).toBe(2)

    await act(async () => tiles()[1].click())
    expect(onAir()).toBe("s4")
    expect(redTile()).toBe(1)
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
        expect(host.textContent).toContain("–/1")
        const next = button("Next slide")!
        expect(next.disabled).toBe(false)
        expect(button("Previous slide")!.disabled).toBe(true)
        await act(async () => next.click())
        expect(onAir()).toBe("b")
      })

      it("keeps the schedule row marked live while A is still on air", async () => {
        await hideLiveA()
        const row = host.querySelector('[data-schedule-idx="0"]')!
        expect(row.className).toContain("border-live")
        // Black takes it off air, and the mark goes with it.
        await act(async () => useBroadcastStore.getState().clearProgram())
        expect(row.className).not.toContain("border-live")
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
      expect(host.textContent).toContain("–/4")
      const next = host.querySelector<HTMLButtonElement>('button[title^="Next slide"]')!
      expect(next.disabled).toBe(false)
      await act(async () => next.click())
      expect(onAir()).toBe("s5")
      expect(host.textContent).toContain("4/4")
    })

    it("the Program counter shows no place when the live first slide is hidden", async () => {
      usePresentationStore.getState().upsert(DECK)
      useScheduleStore.getState().addPresentation(DECK)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      await act(async () => root.render(<ProgramPanel />))
      const [s1, s2, s3, s4] = DECK.slides
      await act(async () => saveInStudio([{ ...s1, hidden: true }, s2, s3, s4]))
      expect(onAir()).toBe("s1")
      expect(host.textContent).toContain("–/3")
      expect(host.textContent).not.toContain("0/3")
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
    expect(preview?.elements.some((e) => e.type === "text" && e.text === "text s2 new")).toBe(true)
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
