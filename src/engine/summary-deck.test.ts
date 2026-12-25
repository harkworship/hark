import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Slide } from "@/types"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import { ALL_BUILTIN_THEMES } from "@/lib/builtin-presentation-themes"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, startDeckFollow, useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { staleNote } from "@/lib/summary-points"
import { island } from "./island"
import {
  isSummaryDeck,
  summaryDeck,
  summaryLabel,
  summaryPillFor,
  syncSummaryDeck,
  startSummaryDeck,
  useSummaryDeck,
} from "./summary-deck"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

const G = "Grace comes first in every story we tell."
const P = "Prayer keeps us close to God each day."
const L = "Love shows how real our faith has become."
const ids = () => useSermonSummaryStore.getState().ids
const deckId = () => useSermonSummaryStore.getState().presentationId
const sum = () => useSermonSummaryStore.getState()
const sched = () => useScheduleStore.getState()
const bs = () => useBroadcastStore.getState()
const rewrite = (points: string[]) =>
  sum().applyResult(points.join("\n\n"), points, 200, Date.now(), "Sermon")
const text = (slide: Slide | null | undefined) => {
  const el = slide?.elements.find((e) => e.type === "text")
  return el?.type === "text" ? el.text : undefined
}
const row = () => {
  const r = sched().items.find((i) => i.kind === "presentation" && i.presentationId === deckId())
  return r?.kind === "presentation" ? r : undefined
}
const rowTexts = () => row()!.slides.map(text)
const air = () => text(bs().programSlide)
const preview = () => text(bs().previewSlide)

let stopFollow: () => void
let stopDeck: () => void

beforeEach(() => {
  island.reset()
  useScheduleStore.setState({
    items: [],
    cuedItem: null,
    liveItem: null,
    activeItemId: null,
    liveGap: null,
  })
  usePresentationStore.setState({ items: [] })
  bs().clearProgram()
  scheduleActions.clearCue()
  sum().reset()
  stopFollow = startDeckFollow()
  stopDeck = startSummaryDeck()
})

afterEach(() => {
  stopDeck()
  stopFollow()
})

describe("adding to the schedule", () => {
  it("puts the deck at the top and leaves Preview and the selection alone", () => {
    useScheduleStore.getState().addPresentation({
      id: "other",
      title: "Other",
      slides: [],
      master: defaultMaster(),
      size: { w: 1920, h: 1080 },
    } as never)
    const active = sched().activeItemId
    rewrite([G, P])
    summaryDeck.add()
    expect(sched().items).toHaveLength(2)
    expect(row()).toBe(sched().items[0])
    expect(sched().activeItemId).toBe(active)
    expect(sched().cuedItem).toBeNull()
    expect(bs().previewSlide).toBeNull()
    expect(rowTexts()).toEqual([G, P])
    expect(isSummaryDeck(deckId())).toBe(true)
  })

  it("does nothing, and says so, before the first points", () => {
    summaryDeck.add()
    expect(sched().items).toHaveLength(0)
    expect(island.get().notice?.title).toBe("No summary yet")
  })

  it("adds once", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.add()
    expect(sched().items).toHaveLength(1)
  })

  it("leaves a dropped point out when added again after the row was removed", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    sum().dropPoint(0, G)
    sched().removeItem(row()!.id)
    rewrite([G, P, L])
    summaryDeck.add()
    expect(rowTexts()).toEqual([P, L])
  })
})

describe("cue in Preview", () => {
  it("cues point 1 when nothing of the deck is on air", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    summaryDeck.cue()
    expect(preview()).toBe(G)
    expect(air()).toBeUndefined()
  })

  it("cues the slide Next would show when the deck is on air", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    summaryDeck.cue()
    scheduleActions.commitLive()
    expect(air()).toBe(G)
    summaryDeck.cue()
    expect(preview()).toBe(P)
    expect(air()).toBe(G)
  })

  it("does nothing when Preview already holds that slide", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    summaryDeck.cue()
    const held = bs().previewSlide
    const cued = sched().cuedItem
    summaryDeck.cue()
    expect(bs().previewSlide).toBe(held)
    expect(sched().cuedItem).toBe(cued)
  })

  it("cues point 1 when the screen was cleared, and the last point at the end", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.cue()
    scheduleActions.commitLive()
    scheduleActions.selectItem(row()!.id, 1)
    scheduleActions.commitLive()
    summaryDeck.cue()
    expect(preview()).toBe(P)
    bs().clearProgram()
    summaryDeck.cue()
    expect(preview()).toBe(G)
  })

  it("airs nothing by itself", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.cue()
    expect(bs().programSlide).toBeNull()
  })
})

describe("a rewrite while the deck is in the schedule", () => {
  it("updates the row and library deck, with slide ids from the point ids", () => {
    rewrite([G, P])
    summaryDeck.add()
    rewrite([G, P, L])
    expect(rowTexts()).toEqual([G, P, L])
    const slides = row()!.slides
    expect(slides.map((s) => s.id)).toEqual(ids().map((id) => `${deckId()}-${id}`))
    expect(
      usePresentationStore.getState().items.find((p) => p.id === deckId())!.slides,
    ).toHaveLength(3)
  })

  it("keeps what is on air, and leaves the program frame untouched", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.cue()
    scheduleActions.commitLive()
    const frame = bs().programSlide
    let programWrites = 0
    const off = useBroadcastStore.subscribe((s, prev) => {
      if (s.programSlide !== prev.programSlide || s.program !== prev.program) programWrites++
    })
    rewrite([G, P, L])
    rewrite([`${G} Always.`, P, L])
    off()
    expect(bs().programSlide).toBe(frame)
    expect(programWrites).toBe(0)
    expect(air()).toBe(G)
  })

  it("is one Preview redraw and one schedule update per rewrite", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.cue()
    let previews = 0
    let schedules = 0
    const offB = useBroadcastStore.subscribe((s, prev) => {
      if (s.previewSlide !== prev.previewSlide) previews++
    })
    const offS = useScheduleStore.subscribe((s, prev) => {
      if (s.items !== prev.items) schedules++
    })
    rewrite([`${G} Always.`, P, L])
    offB()
    offS()
    expect(previews).toBe(1)
    expect(schedules).toBe(1)
  })

  it("does not touch a deck that did not change", () => {
    rewrite([G, P])
    summaryDeck.add()
    const items = sched().items
    sum().setStatus("idle")
    rewrite([G, P])
    expect(sched().items).toBe(items)
  })

  it("keeps the operator's edit through a rewrite", () => {
    rewrite([G, P])
    summaryDeck.add()
    sum().editPoint(1, P, "Prayer, in the operator's words.")
    expect(rowTexts()).toEqual([G, "Prayer, in the operator's words."])
    rewrite([G, P])
    expect(rowTexts()).toEqual([G, "Prayer, in the operator's words."])
  })

  it("keeps dropped points dropped through rewrites", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    sum().dropPoint(0, G)
    expect(rowTexts()).toEqual([P, L])
    rewrite([G, P, L])
    expect(rowTexts()).toEqual([P, L])
  })

  it("brings dropped points back at the end", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    sum().dropPoint(0, G)
    summaryDeck.bringBack()
    expect(rowTexts()).toEqual([P, L, G])
    expect(island.get().notice?.title).toBe("1 point brought back")
  })

  it("the last rewrite after End updates the deck by the same rules", () => {
    rewrite([G, P])
    summaryDeck.add()
    const id = deckId()
    const points = {
      paragraphs: [G, P, L],
      mine: [null, null, null],
      dropped: [],
      ids: [...ids(), "late"],
    }
    sum().reset()
    expect(deckId()).not.toBe(id)
    syncSummaryDeck(id, points as never, "Sermon", 1)
    const old = sched().items.find((i) => i.kind === "presentation" && i.presentationId === id)
    expect(old?.kind === "presentation" && old.slides.map(text)).toEqual([G, P, L])
  })
})

describe("Preview follows its point", () => {
  it("follows by point, renumbered, with the new wording and a chip", () => {
    rewrite([G, P])
    summaryDeck.add()
    scheduleActions.selectItem(row()!.id, 1)
    expect(preview()).toBe(P)
    const slide = bs().previewSlide!.id
    rewrite([L, "Prayer keeps us very close to God each day.", G])
    expect(preview()).toBe("Prayer keeps us very close to God each day.")
    expect(useSummaryDeck.getState().newWording).toBe(slide)
    expect(summaryLabel(bs().previewSlide!.id)).toBe("Point 2")
  })

  it("clears the chip when Preview moves", () => {
    rewrite([G, P])
    summaryDeck.add()
    scheduleActions.selectItem(row()!.id, 1)
    rewrite([G, "Prayer keeps us very close to God each day."])
    expect(useSummaryDeck.getState().newWording).not.toBeNull()
    scheduleActions.selectItem(row()!.id, 0)
    expect(useSummaryDeck.getState().newWording).toBeNull()
  })

  it("moves to the next point left when its point is gone", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    scheduleActions.selectItem(row()!.id, 1)
    sum().dropPoint(1, P)
    expect(preview()).toBe(L)
  })

  it("leaves Preview alone when it holds something else", () => {
    rewrite([G, P])
    summaryDeck.add()
    useScheduleStore.getState().addPresentation({
      id: "other",
      title: "Other",
      slides: [],
      master: defaultMaster(),
      size: { w: 1920, h: 1080 },
    } as never)
    scheduleActions.clearCue()
    const held = bs().previewSlide
    rewrite([G, P, L])
    expect(bs().previewSlide).toBe(held)
    expect(useSummaryDeck.getState().newWording).toBeNull()
  })
})

describe("what is on air when the deck no longer matches it", () => {
  function onAir(index: number) {
    scheduleActions.selectItem(row()!.id, index)
    scheduleActions.commitLive()
  }
  const stale = () => useSummaryDeck.getState().stale

  it("says nothing while the deck matches", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    expect(stale()).toBeNull()
    expect(summaryPillFor(bs().programSlide!.id, stale())).toBe("Summary · point 2")
  })

  it("an edited point: older wording, and the slide stays up", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    sum().editPoint(1, P, "Prayer, said another way.")
    expect(air()).toBe(P)
    expect(staleNote(stale()!)).toBe("Older wording. Next shows point 3.")
    expect(summaryPillFor(bs().programSlide!.id, stale())).toBe("Summary · older wording")
    scheduleActions.commitLive()
  })

  it("an edited point shown again: the new words go up and the older wording note goes", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    sum().editPoint(1, P, "Prayer, said another way.")
    onAir(1)
    expect(air()).toBe("Prayer, said another way.")
    expect(stale()).toBeNull()
    expect(summaryPillFor(bs().programSlide!.id, stale())).toBe("Summary · point 2")
  })

  it("a dropped point: Next goes to the one after, Previous to the one before", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    sum().dropPoint(1, P)
    expect(air()).toBe(P)
    expect(staleNote(stale()!)).toBe("Point dropped. Next shows point 2.")
    expect(summaryPillFor(bs().programSlide!.id, stale())).toBe("Summary · dropped")
    scheduleActions.nextSlide()
    expect(air()).toBe(L)
    expect(stale()).toBeNull()
  })

  it("a dropped point: Previous goes to the point before", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    sum().dropPoint(1, P)
    scheduleActions.prevSlide()
    expect(air()).toBe(G)
  })

  it("a merged point names the point that took it", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(2)
    rewrite([G, `${P} Love shows how real our faith.`])
    expect(air()).toBe(L)
    expect(stale()?.reason).toBe("merged")
    expect(staleNote(stale()!)).toMatch(/^Merged into point 2\./)
    expect(summaryPillFor(bs().programSlide!.id, stale())).toBe("Summary · merged")
  })

  it("never changes the picture by itself", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    const frame = bs().programSlide
    sum().dropPoint(1, P)
    expect(bs().programSlide).toBe(frame)
  })

  it("clears when the screen is cleared", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    sum().dropPoint(1, P)
    expect(stale()).not.toBeNull()
    bs().clearProgram()
    expect(stale()).toBeNull()
  })

  it("holds under Black, and Take airs the new words", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(1)
    bs().toggleBlack()
    sum().editPoint(1, P, "Prayer, said another way.")
    expect(bs().programSlide).toBeNull()
    expect(bs().preBlackSlide).not.toBeNull()
    expect(text(bs().preBlackSlide)).toBe(P)
    scheduleActions.selectItem(row()!.id, 1)
    scheduleActions.commitLive()
    expect(air()).toBe("Prayer, said another way.")
  })
})

describe("parts of a long point", () => {
  const sentence = (n: number) =>
    `Sentence ${n} says that the people who gather here are asked to listen, to pray and to serve their neighbours well.`
  const make = (n: number) => Array.from({ length: n }, (_, i) => sentence(i + 1)).join(" ")
  const long = make(14)
  const labels = () => row()!.slides.map((s) => summaryLabel(s.id))

  it("labels each part and counts points", () => {
    rewrite([G, long])
    summaryDeck.add()
    const l = labels()
    expect(l[0]).toBe("Point 1")
    expect(l[1]).toMatch(/^Point 2 · part 1 of \d+$/)
    expect(l.at(-1)).toMatch(/^Point 2 · part \d+ of \d+$/)
  })

  it("goes back to part 1 when new wording changes the number of parts", () => {
    rewrite([G, long])
    summaryDeck.add()
    const parts = row()!.slides.length
    expect(parts).toBeGreaterThan(3)
    scheduleActions.selectItem(row()!.id, parts - 1)
    const shorter = make(8)
    rewrite([G, shorter])
    expect(row()!.slides.length).toBeLessThan(parts)
    expect(summaryLabel(bs().previewSlide!.id)).toMatch(/^Point 2 · part 1 of \d+$/)
    expect(bs().previewSlide!.id).toBe(row()!.slides[1]!.id)
  })
})

describe("parts of a long point on air", () => {
  const sentence = (n: number) =>
    `Sentence ${n} says that the people who gather here are asked to listen, to pray and to serve their neighbours well.`
  const long = Array.from({ length: 14 }, (_, i) => sentence(i + 1)).join(" ")
  const stale = () => useSummaryDeck.getState().stale
  function airLast() {
    rewrite([G, long])
    summaryDeck.add()
    const last = row()!.slides.length - 1
    scheduleActions.selectItem(row()!.id, last)
    scheduleActions.commitLive()
    expect(summaryLabel(bs().programSlide!.id)).toMatch(/^Point 2 · part (\d+) of \1$/)
  }

  it("a point that lost the part on air is older wording, not dropped", () => {
    airLast()
    sum().editPoint(1, long, sentence(1))
    expect(stale()?.reason).toBe("older")
    expect(summaryPillFor(bs().programSlide!.id, stale())).toBe("Summary · older wording")
  })

  it("says nothing when the words on air are still in the point, on fewer slides", () => {
    airLast()
    sum().editPoint(1, long, air()!)
    expect(row()!.slides).toHaveLength(2)
    expect(stale()).toBeNull()
  })
})

describe("detaching and new sermons", () => {
  it("stops updating when the row is removed, and Add rebuilds from every point", () => {
    rewrite([G, P])
    summaryDeck.add()
    sched().removeItem(row()!.id)
    const lib = usePresentationStore.getState().items.find((p) => p.id === deckId())
    rewrite([G, P, L])
    expect(row()).toBeUndefined()
    expect(usePresentationStore.getState().items.find((p) => p.id === deckId())).toBe(lib)
    summaryDeck.add()
    expect(rowTexts()).toEqual([G, P, L])
  })

  it("a new sermon makes a new deck at the top, and the earlier one stays", () => {
    rewrite([G, P])
    summaryDeck.add()
    const first = deckId()
    sum().reset()
    expect(deckId()).not.toBe(first)
    sum().applyResult(`${L}`, [L], 200, Date.now(), "Next sermon")
    summaryDeck.add()
    expect(sched().items).toHaveLength(2)
    const top = sched().items[0]!
    expect(top.kind === "presentation" && top.presentationId).toBe(deckId())
    const older = sched().items[1]!
    expect(older.kind === "presentation" && older.presentationId).toBe(first)
    expect(older.kind === "presentation" && older.slides.map(text)).toEqual([G, P])
  })
})

describe("summary themes", () => {
  const notes = ALL_BUILTIN_THEMES.find((t) => t.id === "builtin-sum-notes")!
  const mine = {
    ...notes,
    id: "mine",
    name: "Mine",
    builtin: false,
    kind: "summary" as const,
    master: {
      ...notes.master,
      background: { type: "solid" as const, color: "#123456", gradient: null, image: null },
    },
  }
  const bg = (slide: Slide | null | undefined) =>
    slide?.background.type === "solid" ? slide.background.color : undefined
  const onAir = (index: number) => {
    scheduleActions.selectItem(row()!.id, index)
    scheduleActions.commitLive()
  }

  beforeEach(() => {
    usePresentationStore.setState({ themes: [...ALL_BUILTIN_THEMES, mine] })
    useSettingsStore.setState({ summaryThemeId: "" })
  })
  afterEach(() => {
    usePresentationStore.setState({ themes: [...ALL_BUILTIN_THEMES] })
    useSettingsStore.setState({ summaryThemeId: "" })
  })

  it("a new number or title alone doesn't call the words on air older", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    onAir(2)
    const stale = () => useSummaryDeck.getState().stale
    rewrite([P, L])
    expect(stale()).toBeNull()
    sum().applyResult([P, L].join("\n\n"), [P, L], 200, Date.now(), "Another title")
    expect(stale()).toBeNull()
    expect(summaryPillFor(bs().programSlide!.id, stale())).toBe("Summary · point 2")
  })

  it("falls back to Notes when no theme is picked or the picked one is gone", () => {
    const notesBg =
      notes.master.background.type === "solid" ? notes.master.background.color : undefined
    rewrite([G, P])
    summaryDeck.add()
    expect(bg(row()!.slides[0])).toBe(notesBg)
    useSettingsStore.setState({ summaryThemeId: "gone" })
    expect(bg(row()!.slides[0])).toBe(notesBg)
  })

  it("gives an earlier sermon's points the new theme, and keeps them that sermon's", () => {
    rewrite([G, P])
    summaryDeck.add()
    const earlier = deckId()
    sum().reset()
    sum().applyResult([L, G].join("\n\n"), [L, G], 200, Date.now(), "Next sermon")
    useSettingsStore.setState({ summaryThemeId: "mine" })
    const item = sched().items.find(
      (i) => i.kind === "presentation" && i.presentationId === earlier,
    )
    const slides = item?.kind === "presentation" ? item.slides : []
    expect(slides.map(bg)).toEqual(["#123456", "#123456"])
    expect(slides.map(text)).toEqual([G, P])
  })

  it("a pick for one deck redraws Preview and waiting points, and the on-air point waits for Show", () => {
    rewrite([G, P, L])
    summaryDeck.add()
    summaryDeck.cue()
    onAir(0)
    scheduleActions.selectItem(row()!.id, 1)
    const frame = bs().programSlide
    summaryDeck.setTheme(deckId()!, "mine")
    expect(bs().programSlide).toBe(frame)
    expect(bg(bs().programSlide)).not.toBe("#123456")
    expect(bg(bs().previewSlide)).toBe("#123456")
    expect(bg(row()!.slides[1])).toBe("#123456")
    expect(bg(row()!.slides[2])).toBe("#123456")
    expect(island.get().notice?.title).toContain("Now using Mine")
    onAir(1)
    expect(bg(bs().programSlide)).toBe("#123456")
  })

  it("the on-air point keeps its look under Blank, and Show after Clear slide uses the new theme", () => {
    rewrite([G, P])
    summaryDeck.add()
    onAir(0)
    bs().toggleBlack()
    summaryDeck.setTheme(deckId()!, "mine")
    expect(bs().programSlide).toBeNull()
    expect(bg(bs().preBlackSlide)).not.toBe("#123456")
    bs().clearProgram()
    onAir(0)
    expect(bg(bs().programSlide)).toBe("#123456")
  })

  it("follows the Settings pick for a deck with no pick of its own", () => {
    rewrite([G, P])
    summaryDeck.add()
    useSettingsStore.setState({ summaryThemeId: "mine" })
    expect(bg(row()!.slides[0])).toBe("#123456")
  })

  it("keeps a theme in use from being deleted", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.setTheme(deckId()!, "mine")
    usePresentationStore.getState().deleteTheme("mine")
    expect(usePresentationStore.getState().themes.some((t) => t.id === "mine")).toBe(true)
    summaryDeck.setTheme(deckId()!, null)
    usePresentationStore.getState().deleteTheme("mine")
    expect(usePresentationStore.getState().themes.some((t) => t.id === "mine")).toBe(false)
  })

  it("lets the theme go once its summary row leaves the schedule", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.setTheme(deckId()!, "mine")
    useScheduleStore.getState().removeItem(row()!.id)
    usePresentationStore.getState().deleteTheme("mine")
    expect(usePresentationStore.getState().themes.some((t) => t.id === "mine")).toBe(false)
  })

  it("moves a deck that used the built-in to its copy", () => {
    rewrite([G, P])
    summaryDeck.add()
    summaryDeck.themeCopied("builtin-sum-notes", "mine")
    expect(bg(row()!.slides[0])).toBe("#123456")
    expect(island.get().notice?.title).toContain("Now using Mine")
  })

  it("re-masters a 10-point deck in one store update and one Preview redraw", () => {
    const points = Array.from({ length: 10 }, (_, i) => `Point number ${i} stands on its own.`)
    rewrite(points)
    summaryDeck.add()
    summaryDeck.cue()
    let previews = 0
    let schedules = 0
    const offB = useBroadcastStore.subscribe((st, prev) => {
      if (st.previewSlide !== prev.previewSlide) previews++
    })
    const offS = useScheduleStore.subscribe((st, prev) => {
      if (st.items !== prev.items) schedules++
    })
    summaryDeck.setTheme(deckId()!, "mine")
    offB()
    offS()
    expect(previews).toBe(1)
    expect(schedules).toBe(1)
  })
})
