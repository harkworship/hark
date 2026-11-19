import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import type { Presentation, Slide } from "@/types"
import { initStageSync, type StageData } from "./stage-sync"

const slide = (id: string): Slide => ({
  id,
  background: { type: "solid", color: "#000000", gradient: null, image: null },
  elements: [],
})

const deck = (id: string, slides: string[]): Presentation => ({
  id,
  title: id,
  size: { w: 1920, h: 1080 },
  master: {
    background: { type: "solid", color: "#000", gradient: null, image: null },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  },
  slides: slides.map(slide),
  createdAt: 0,
  updatedAt: 0,
})

/** The stage data Hark last sent to the stage display. */
function stage(): StageData {
  const calls = invokeMock.mock.calls as unknown as [string, { payload: StageData }][]
  const sent = calls.filter(([cmd]) => cmd === "set_stage_data")
  return sent[sent.length - 1][1].payload
}

beforeEach(() => {
  useBroadcastStore.getState().clearProgram()
  usePresentationStore.setState({ items: [] })
  useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null })
})

describe("stage Next", () => {
  it("drops a next deck whose slides were all hidden in the Studio", () => {
    const a = deck("a", ["a1"])
    const b = deck("b", ["b1", "b2"])
    usePresentationStore.getState().upsert(a)
    usePresentationStore.getState().upsert(b)
    useScheduleStore.getState().addPresentation(a)
    useScheduleStore.getState().addPresentation(b)
    scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
    initStageSync()
    expect(stage().next).toEqual({ label: "Slide 1", text: "" })
    const sends = invokeMock.mock.calls.length

    usePresentationStore
      .getState()
      .upsert({ ...b, slides: b.slides.map((s) => ({ ...s, hidden: true })) })
    expect(stage().next).toBeNull()
    // Next passes over the hidden deck too, so A stays on air.
    scheduleActions.nextSlide()
    expect(useBroadcastStore.getState().programSlide?.id).toBe("a1")

    // An unrelated save that leaves Next as it is sends nothing new.
    usePresentationStore.getState().upsert(deck("c", ["c1"]))
    expect(invokeMock.mock.calls.length).toBe(sends + 1)
  })
})
