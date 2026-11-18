import { describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://${p}`,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))

import { refreshRenderedDeck, renderedSlides } from "./use-presentations"
import { usePresentationStore, defaultMaster } from "@/stores/presentation-store"
import { useScheduleStore, scheduleActions, programShows } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { Presentation } from "@/types"

describe("refreshRenderedDeck", () => {
  it("keeps the live slide on air after a PowerPoint re-render", async () => {
    const paths = ["/r/1.png", "/r/2.png"]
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
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()

    await refreshRenderedDeck("deck")

    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const bs = useBroadcastStore.getState()
    expect(bs.programSlide?.background.image?.src).not.toMatch(/\?v=1$/)
    expect(programShows(bs, liveItem, liveSlideIndex)).toBe(true)
  })
})
