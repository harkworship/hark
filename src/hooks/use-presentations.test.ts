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

describe("refreshRenderedDeck into a new render folder", () => {
  // Each render writes to a new folder, and the one after it deletes this one.
  const next = ["/r2/1.png", "/r2/2.png", "/r2/3.png"]
  const renderNext = () =>
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "rerender_pptx"
        ? { id: "deck", sourcePath: "/deck.pptx", slidePaths: next, width: 1, height: 1 }
        : undefined,
    )

  it("moves Program, Preview, the schedule copy and the library to the new folder", async () => {
    const deck = seedDeck()
    useScheduleStore.setState({ items: [] })
    useScheduleStore.getState().addPresentation(deck)
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    scheduleActions.cuePresentation(deck, 2)
    renderNext()

    await refreshRenderedDeck("deck")

    const bs = useBroadcastStore.getState()
    expect(srcOf(bs.programSlide)).toMatch(/^asset:\/\/\/r2\/2\.png\?v=/)
    expect(srcOf(bs.previewSlide)).toMatch(/^asset:\/\/\/r2\/3\.png\?v=/)
    const item = useScheduleStore.getState().items[0]
    expect(item.kind === "presentation" && item.slides.map(srcOf)).toEqual(
      next.map((p) => expect.stringMatching(new RegExp(`^asset://${p}\\?v=`))),
    )
    const lib = usePresentationStore.getState().items[0]
    expect(lib.source?.kind === "pptx" && lib.source.slidePaths).toEqual(next)
  })

  it("moves the Black snapshot to the new folder", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()
    renderNext()

    await refreshRenderedDeck("deck")

    expect(srcOf(useBroadcastStore.getState().preBlackSlide)).toMatch(/^asset:\/\/\/r2\/2\.png/)
    useBroadcastStore.getState().toggleBlack()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/^asset:\/\/\/r2\/2\.png/)
  })
})

describe("refreshRenderedDeck when PowerPoint fails to render", () => {
  // `rerender_pptx` rejects when the export fails or writes no slides. The
  // last good render stays on disk.
  const reject = () =>
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "rerender_pptx") throw "PowerPoint exported no slides"
    })

  it("keeps the live slide on Program and the cue in Preview, and warns once", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    scheduleActions.cuePresentation(deck, 2)
    const before = useBroadcastStore.getState()
    reject()
    warnMock.mockClear()

    await refreshRenderedDeck("deck")

    const s = useScheduleStore.getState()
    const bs = useBroadcastStore.getState()
    expect(s.liveItem?.kind === "presentation" && s.liveItem.presentationId).toBe("deck")
    expect(s.liveSlideIndex).toBe(1)
    expect(programShows(bs, s.liveItem, s.liveSlideIndex)).toBe(true)
    expect(srcOf(bs.programSlide)).toBe(srcOf(before.programSlide))
    expect(srcOf(bs.programSlide)).toMatch(/^asset:\/\/\/r\/2\.png/)
    expect(s.cuedIndex).toBe(2)
    expect(srcOf(bs.previewSlide)).toBe(srcOf(before.previewSlide))
    expect(warnMock).toHaveBeenCalledTimes(1)
    expect(warnMock.mock.calls[0][0]).toBe("Couldn't re-render Deck from PowerPoint")
    expect(warnMock.mock.calls[0][1].detail).toMatch(/^Showing the last good render\./)
    expect(usePresentationStore.getState().items[0]).toBe(deck)
    // Take still airs the cued slide of the last good render.
    scheduleActions.commitLive()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/^asset:\/\/\/r\/3\.png/)
  })

  it("keeps the Black snapshot", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 2)
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()
    reject()

    await refreshRenderedDeck("deck")
    useBroadcastStore.getState().toggleBlack()

    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const bs = useBroadcastStore.getState()
    expect(srcOf(bs.programSlide)).toMatch(/^asset:\/\/\/r\/3\.png/)
    expect(programShows(bs, liveItem, liveSlideIndex)).toBe(true)
  })

  it("keeps the deck's schedule copy", async () => {
    const deck = seedDeck()
    useScheduleStore.setState({ items: [] })
    useScheduleStore.getState().addPresentation(deck)
    reject()

    await refreshRenderedDeck("deck")

    const item = useScheduleStore.getState().items[0]
    expect(item.kind === "presentation" && item.slides).toBe(deck.slides)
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
