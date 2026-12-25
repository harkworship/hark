import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Presentation, PresentationScheduleItem, Slide } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  programShows,
  scheduleActions,
  startDeckFollow,
  useScheduleStore,
} from "@/stores/schedule-store"

const slide = (id: string) =>
  ({
    id,
    background: { type: "solid", color: "#000000", gradient: null, image: null },
    elements: [],
  }) as unknown as Slide

const [ONE, TWO, THREE] = ["s1", "s2", "s3"].map(slide)

const deck = (title: string, slides: Slide[]): Presentation => ({
  id: "d1",
  title,
  size: { w: 1920, h: 1080 },
  master: {
    background: ONE.background,
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  },
  slides,
  createdAt: 0,
  updatedAt: 0,
})

const schedule = () => useScheduleStore.getState()
const library = () => usePresentationStore.getState()
const onScreen = () => useBroadcastStore.getState().programSlide?.id

/** The deck in the library and the schedule. Returns its row. */
function scheduled(): PresentationScheduleItem {
  const d = deck("Notices", [ONE, TWO, THREE])
  library().upsert(d)
  schedule().addPresentation(d)
  return schedule().items[0] as PresentationScheduleItem
}

let stop: () => void

beforeEach(() => {
  useScheduleStore.setState({
    items: [],
    activeItemId: null,
    cuedItem: null,
    cuedIndex: 0,
    liveItem: null,
    liveSlideIndex: 0,
    liveGap: null,
  })
  usePresentationStore.setState({ items: [] })
  useBroadcastStore.getState().clearProgram()
  useBroadcastStore.getState().setPreview(null)
  stop = startDeckFollow()
})
afterEach(() => stop())

describe("a deck saved in the Studio with no row left in the schedule", () => {
  const save = () => library().upsert(deck("Renamed", [THREE, TWO, ONE]))

  it("still follows the slide on screen", () => {
    scheduleActions.takeItem(scheduled().id)
    scheduleActions.selectSlide(2)
    useScheduleStore.setState({ items: [], cuedItem: null })
    save()
    expect(schedule().liveItem).toMatchObject({ title: "Renamed" })
    expect(schedule().liveSlideIndex).toBe(0)
    scheduleActions.liveAdvance(1)
    expect(onScreen()).toBe("s2")
  })

  it("still follows the slide in Preview", () => {
    scheduleActions.selectItem(scheduled().id)
    useScheduleStore.setState({ items: [] })
    save()
    expect(schedule().cuedItem).toMatchObject({ title: "Renamed" })
    expect(schedule().cuedIndex).toBe(2)
  })
})

describe("a deck whose slide on screen was deleted", () => {
  it("still goes on to the slide after it when the deck leaves the library and comes back", () => {
    scheduleActions.takeItem(scheduled().id)
    scheduleActions.selectSlide(1)
    const without = deck("Notices", [ONE, THREE])
    library().upsert(without)
    library().removeItem("d1")
    library().upsert(without)
    expect(onScreen()).toBe("s2")
    scheduleActions.liveAdvance(1)
    expect(onScreen()).toBe("s3")
  })

  it("still goes on to the slide after it when it went while the deck was out of the library", () => {
    scheduleActions.takeItem(scheduled().id)
    scheduleActions.selectSlide(1)
    library().removeItem("d1")
    library().upsert(deck("Notices", [ONE, THREE]))
    expect(onScreen()).toBe("s2")
    scheduleActions.liveAdvance(1)
    expect(onScreen()).toBe("s3")
  })

  it("stays put on Next and goes back to the slide before it when it was the last one", () => {
    scheduleActions.takeItem(scheduled().id)
    scheduleActions.selectSlide(2)
    library().upsert(deck("Notices", [ONE, TWO]))
    expect(schedule().liveSlideIndex).toBe(1)
    scheduleActions.liveAdvance(1)
    expect(onScreen()).toBe("s3")
    scheduleActions.liveAdvance(-1)
    expect(onScreen()).toBe("s2")
  })
})

describe("a deck whose slide on screen was hidden and moved in one save", () => {
  it("goes on from where the slide is now, not from where it was", () => {
    scheduleActions.takeItem(scheduled().id)
    // The first slide goes to the end, hidden. Nothing comes after it there.
    library().upsert(deck("Notices", [TWO, THREE, { ...ONE, hidden: true }]))
    expect(onScreen()).toBe("s1")
    scheduleActions.liveAdvance(1)
    expect(onScreen()).toBe("s1")
    scheduleActions.liveAdvance(-1)
    expect(onScreen()).toBe("s3")
  })
})

describe("two decks in the schedule when one is saved", () => {
  it("copies the saved one into its row and leaves the other row as it was", () => {
    const other = { ...deck("Welcome", [ONE]), id: "d2" }
    library().upsert(other)
    scheduled()
    schedule().addPresentation(other)
    const [, untouched] = schedule().items
    library().upsert(deck("Renamed", [ONE, TWO]))
    const [saved, kept] = schedule().items
    expect(saved).toMatchObject({ title: "Renamed", slides: [{ id: "s1" }, { id: "s2" }] })
    expect(kept).toBe(untouched)
  })
})

describe("a deck saved twice while Blank holds its slide", () => {
  const onAir = () =>
    programShows(useBroadcastStore.getState(), schedule().liveItem, schedule().liveSlideIndex)

  it("marks the slide on air again once it is shown and Blank brings it back", () => {
    scheduleActions.takeItem(scheduled().id)
    scheduleActions.selectSlide(1)
    expect(onAir()).toBe(true)

    useBroadcastStore.getState().toggleBlack()
    library().upsert(deck("Notices", [ONE, { ...TWO, hidden: true }, THREE]))
    library().upsert(deck("Renamed", [ONE, TWO, THREE]))
    useBroadcastStore.getState().toggleBlack()

    expect(onScreen()).toBe("s2")
    expect(onAir()).toBe(true)
  })

  it("marks the deck's first slide on air again too", () => {
    scheduleActions.takeItem(scheduled().id)
    useBroadcastStore.getState().toggleBlack()
    library().upsert(deck("Notices", [{ ...ONE, hidden: true }, TWO, THREE]))
    library().upsert(deck("Renamed", [ONE, TWO, THREE]))
    useBroadcastStore.getState().toggleBlack()

    expect(onScreen()).toBe("s1")
    expect(onAir()).toBe(true)
  })

  it("marks it on air when the save that shows it again hides one before it", () => {
    scheduleActions.takeItem(scheduled().id)
    scheduleActions.selectSlide(2)
    useBroadcastStore.getState().toggleBlack()
    library().upsert(deck("Notices", [ONE, TWO, { ...THREE, hidden: true }]))
    library().upsert(deck("Notices", [{ ...ONE, hidden: true }, TWO, THREE]))
    useBroadcastStore.getState().toggleBlack()

    expect(onScreen()).toBe("s3")
    expect(onAir()).toBe(true)
  })
})
