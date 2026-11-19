// @vitest-environment jsdom
import { createElement, act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"

const { invokeMock, warnMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), warnMock: vi.fn() }))
vi.mock("@/engine/notify", () => ({
  notify: { warn: warnMock, success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://${p}`,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))

import { refreshRenderedDeck, renderedSlides, usePresentations } from "./use-presentations"
import { usePresentationStore, defaultMaster } from "@/stores/presentation-store"
import {
  useScheduleStore,
  scheduleActions,
  programShows,
  programHasSlide,
} from "@/stores/schedule-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { Presentation, Slide } from "@/types"

const paths = ["/r/1.png", "/r/2.png", "/r/3.png"]

function seedDeck(): Presentation {
  const deck: Presentation = {
    id: "deck",
    title: "Deck",
    size: { w: 1920, h: 1080 },
    master: defaultMaster(),
    slides: renderedSlides(paths, "deck", 1),
    source: { kind: "pptx", path: "/deck.pptx", slidePaths: paths, renderedAt: 1 },
    createdAt: 1,
    updatedAt: 1,
  }
  usePresentationStore.setState({ items: [deck] })
  invokeMock.mockImplementation(async (cmd: string) =>
    cmd === "rerender_pptx"
      ? { id: "deck", sourcePath: "/deck.pptx", slidePaths: paths, width: 1, height: 1 }
      : undefined,
  )
  return deck
}

const srcOf = (slide: Slide | null | undefined) => slide?.background.image?.src ?? ""

describe("refreshRenderedDeck", () => {
  it("keeps the live slide on air after a PowerPoint re-render", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()

    await refreshRenderedDeck("deck")

    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const bs = useBroadcastStore.getState()
    expect(bs.programSlide?.background.image?.src).not.toMatch(/\?v=1$/)
    expect(programShows(bs, liveItem, liveSlideIndex)).toBe(true)
  })

  it("moves the live deck's strip and next slide to the new render with Program", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()

    await refreshRenderedDeck("deck")

    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const strip = slidesForItem(liveItem!)
    const bs = useBroadcastStore.getState()
    expect(srcOf(strip[liveSlideIndex].slide)).not.toMatch(/\?v=1$/)
    expect(srcOf(bs.programSlide)).toBe(srcOf(strip[liveSlideIndex].slide))
    expect(programHasSlide(bs, strip[liveSlideIndex])).toBe(true)

    scheduleActions.nextSlide()
    expect(srcOf(useBroadcastStore.getState().programSlide)).not.toMatch(/\?v=1$/)
  })

  it("restores the new render after Black and stages it in Preview", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    scheduleActions.cuePresentation(deck, 2)
    useBroadcastStore.getState().toggleBlack()

    await refreshRenderedDeck("deck")

    const bs = useBroadcastStore.getState()
    expect(srcOf(bs.previewSlide)).toMatch(/3\.png\?v=(?!1$)/)
    bs.toggleBlack()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/2\.png\?v=(?!1$)/)
  })
})

describe("refreshRenderedDeck on a shorter deck", () => {
  const shrinkTo = (n: number) =>
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "rerender_pptx"
        ? {
            id: "deck",
            sourcePath: "/deck.pptx",
            slidePaths: paths.slice(0, n),
            width: 1,
            height: 1,
          }
        : undefined,
    )

  it("clamps the cue and keeps the held slide's on-air mark after Black", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    scheduleActions.cuePresentation(deck, 2)
    useBroadcastStore.getState().toggleBlack()
    shrinkTo(2)

    await refreshRenderedDeck("deck")

    const { cuedItem, cuedIndex } = useScheduleStore.getState()
    expect(cuedIndex).toBe(1)
    expect(srcOf(useBroadcastStore.getState().previewSlide)).toMatch(/2\.png\?v=(?!1$)/)

    useBroadcastStore.getState().toggleBlack()
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const bs = useBroadcastStore.getState()
    expect(srcOf(bs.programSlide)).toMatch(/2\.png\?v=(?!1$)/)
    expect(programShows(bs, liveItem, liveSlideIndex)).toBe(true)

    scheduleActions.commitLive()
    const after = useScheduleStore.getState()
    expect(after.liveItem).toBe(cuedItem)
    expect(programShows(useBroadcastStore.getState(), after.liveItem, 1)).toBe(true)
  })

  it("moves a held slide that was deleted to the new last slide", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 2)
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()
    shrinkTo(2)

    await refreshRenderedDeck("deck")
    useBroadcastStore.getState().toggleBlack()

    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const bs = useBroadcastStore.getState()
    expect(liveSlideIndex).toBe(1)
    expect(srcOf(bs.programSlide)).toMatch(/2\.png\?v=(?!1$)/)
    expect(programShows(bs, liveItem, liveSlideIndex)).toBe(true)
  })
})

describe("refreshRenderedDeck when PowerPoint fails to render", () => {
  // `export_slides` rejects with this when the saved deck has no slides, after
  // `render_dir` has already deleted the old slide images.
  const reject = () =>
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "rerender_pptx") throw "PowerPoint exported no slides"
    })

  it("takes the live slide off Program, clears the cue and warns once", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    scheduleActions.cuePresentation(deck, 2)
    reject()
    warnMock.mockClear()

    await refreshRenderedDeck("deck")

    const s = useScheduleStore.getState()
    const bs = useBroadcastStore.getState()
    expect(s.liveItem).toBeNull()
    expect(s.cuedItem).toBeNull()
    expect(bs.programSlide).toBeNull()
    expect(bs.previewSlide).toBeNull()
    expect(warnMock).toHaveBeenCalledTimes(1)
    // The library no longer lists the deleted images.
    const lib = usePresentationStore.getState().items[0]
    expect(lib.slides).toEqual([])
    expect(lib.source?.kind === "pptx" && lib.source.slidePaths).toEqual([])
    // Take and B have nothing of the deck left to air.
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()
    expect(useBroadcastStore.getState().programSlide).toBeNull()
  })

  it("drops the Black snapshot of the deck", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 2)
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()
    reject()

    await refreshRenderedDeck("deck")
    useBroadcastStore.getState().toggleBlack()

    expect(useBroadcastStore.getState().programSlide).toBeNull()
    expect(useBroadcastStore.getState().preBlackSlide).toBeNull()
    expect(useScheduleStore.getState().liveItem).toBeNull()
  })

  it("empties the deck's schedule copy", async () => {
    const deck = seedDeck()
    useScheduleStore.setState({ items: [] })
    useScheduleStore.getState().addPresentation(deck)
    reject()

    await refreshRenderedDeck("deck")

    const item = useScheduleStore.getState().items[0]
    expect(item.kind === "presentation" && item.slides).toEqual([])
  })

  it("leaves a different item on Program alone", async () => {
    const deck = seedDeck()
    const other: Presentation = { ...deck, id: "other", slides: renderedSlides(paths, "other", 1) }
    scheduleActions.cuePresentation(other, 0)
    scheduleActions.commitLive()
    scheduleActions.cuePresentation(deck, 1)
    reject()

    await refreshRenderedDeck("deck")

    const bs = useBroadcastStore.getState()
    expect(bs.programSlide?.id).toBe("other-0")
    expect(useScheduleStore.getState().liveItem?.id).toBe("p-other")
    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(bs.previewSlide).toBeNull()
  })
})

describe("removing a live PowerPoint deck", () => {
  it("takes it off Program before its folder is deleted", async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    let api: ReturnType<typeof usePresentations> | null = null
    const Probe = ({ onApi }: { onApi: (a: ReturnType<typeof usePresentations>) => void }) => {
      onApi(usePresentations())
      return null
    }
    const root = createRoot(document.createElement("div"))
    await act(async () => root.render(createElement(Probe, { onApi: (a) => (api = a) })))

    await act(async () => api!.remove("deck"))

    expect(invokeMock).toHaveBeenCalledWith("delete_pptx", { id: "deck" })
    expect(useBroadcastStore.getState().programSlide).toBeNull()
    expect(useScheduleStore.getState().liveItem).toBeNull()
    act(() => root.unmount())
  })
})

describe("programHasSlide", () => {
  it("does not match an older render of the same slide", () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 0)
    scheduleActions.commitLive()
    const { liveItem } = useScheduleStore.getState()
    const newer = { ...liveItem!, slides: renderedSlides(paths, "deck", 2) }

    expect(programHasSlide(useBroadcastStore.getState(), slidesForItem(liveItem!)[0])).toBe(true)
    expect(programHasSlide(useBroadcastStore.getState(), slidesForItem(newer)[0])).toBe(false)
  })
})
