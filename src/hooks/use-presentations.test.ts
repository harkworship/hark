// @vitest-environment jsdom
import { createElement, act } from "react"
import { createRoot } from "react-dom/client"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, warnMock, successMock, infoMock, files } = vi.hoisted(() => {
  /** A saved data file. `save` copies what was `set` into `disk`. */
  const file = () => {
    const f = {
      pending: {} as Record<string, unknown>,
      disk: {} as Record<string, unknown>,
      get: async (key: string) => f.disk[key],
      set: async (key: string, value: unknown) => {
        f.pending[key] = value
      },
      save: vi.fn(async () => {
        f.disk = { ...f.disk, ...f.pending }
      }),
    }
    return f
  }
  return {
    invokeMock: vi.fn(),
    warnMock: vi.fn(),
    successMock: vi.fn(),
    infoMock: vi.fn(),
    files: { "presentations-library.json": file(), "schedule.json": file() },
  }
})
vi.mock("@/engine/notify", () => ({
  notify: {
    warn: warnMock,
    success: successMock,
    error: vi.fn(),
    info: infoMock,
    busy: () => ({ done: () => {} }),
  },
}))
vi.mock("@tauri-apps/api/core", () => ({
  // The deck commands run over the library file, so its save spy still decides
  // whether a write fails or is held. Everything else goes to `invokeMock`.
  invoke: async (cmd: string, args?: unknown) => {
    if (!cmd.startsWith("decks_")) return invokeMock(cmd, args)
    const { opened, written } = await import("@/test/deck-commands")
    const file = files["presentations-library.json"]
    if (cmd === "decks_open") return opened(file.disk.items)
    file.pending.items = written(file.pending.items ?? file.disk.items, args)
    await file.save()
    return { failed: [], indexError: null }
  },
  convertFileSrc: (p: string) => `asset://${p}`,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async (name: keyof typeof files) => files[name]),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }))

import { open } from "@tauri-apps/plugin-dialog"
import { cleanupRenderedDecks } from "@/engine/deck-folders"
import { refreshRenderedDeck, renderedSlides } from "@/engine/deck-render"
import { usePresentations } from "./use-presentations"
import {
  usePresentationStore,
  defaultMaster,
  hydratePresentations,
  saveLibraryNow,
} from "@/stores/presentation-store"
import {
  useScheduleStore,
  scheduleActions,
  programShows,
  programHasSlide,
  hydrateSchedule,
  saveScheduleNow,
} from "@/stores/schedule-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSummaryDeck } from "@/engine/summary-deck"
import type { Presentation, Slide } from "@/types"

const paths = ["/r/1.png", "/r/2.png", "/r/3.png"]

const libraryFile = files["presentations-library.json"]
const scheduleFile = files["schedule.json"]

beforeAll(async () => {
  await hydratePresentations()
  await hydrateSchedule()
  // A re-render prunes only once a save in this window wrote both files.
  await saveLibraryNow()
  await saveScheduleNow()
})

beforeEach(() => {
  libraryFile.save.mockClear()
  scheduleFile.save.mockClear()
  libraryFile.save.mockImplementation(async () => {
    libraryFile.disk = { ...libraryFile.disk, ...libraryFile.pending }
  })
  scheduleFile.save.mockImplementation(async () => {
    scheduleFile.disk = { ...scheduleFile.disk, ...scheduleFile.pending }
  })
})

function seedDeck(slidePaths = paths): Presentation {
  const deck: Presentation = {
    id: "deck",
    title: "Deck",
    size: { w: 1920, h: 1080 },
    master: defaultMaster(),
    slides: renderedSlides(slidePaths, "deck", 1),
    source: { kind: "pptx", path: "/deck.pptx", slidePaths, renderedAt: 1 },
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
    // The Studio airs a deck item as the library holds it, a copy with the
    // shown slides, so this compares by value.
    expect(after.liveItem).toEqual(cuedItem)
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
    // The row's slides are the deck's shown slides, a new array, so compare by value.
    expect(item.kind === "presentation" && item.slides).toEqual(deck.slides)
  })
})

describe("editing today's summary deck", () => {
  it("stays out of the Studio and says where to change it", async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const deck = seedDeck()
    useSummaryDeck.setState({
      decks: { deck: { startedAt: 1, points: 3, title: "", themeId: null } },
    })
    let api: ReturnType<typeof usePresentations> | null = null
    const Probe = ({ onApi }: { onApi: (a: ReturnType<typeof usePresentations>) => void }) => {
      onApi(usePresentations())
      return null
    }
    const root = createRoot(document.createElement("div"))
    await act(async () => root.render(createElement(Probe, { onApi: (a) => (api = a) })))

    act(() => api!.edit(deck.id))
    expect(usePresentationStore.getState().isEditorOpen).toBe(false)
    expect(infoMock).toHaveBeenCalledWith(
      "The summary changes with each rewrite",
      expect.anything(),
    )

    useSummaryDeck.setState({ decks: {} })
    act(() => api!.edit(deck.id))
    expect(usePresentationStore.getState().isEditorOpen).toBe(true)
    usePresentationStore.setState({ isEditorOpen: false })
    act(() => root.unmount())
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

// The real deck folder layout: `<root>/<id>/r<millis>/slideNNN.png`, or the
// frames at the top of `<root>/<id>/` for decks rendered before folders.
const frames = (folder: string, n = 3) =>
  Array.from(
    { length: n },
    (_, i) => `/data/pptx/deck/${folder ? `${folder}/` : ""}slide00${i + 1}.png`,
  )

const reply = (slidePaths: string[]) => ({
  id: "deck",
  sourcePath: "/data/pptx/deck/source.pptx",
  slidePaths,
  width: 1,
  height: 1,
})

function renderTo(slidePaths: string[]) {
  invokeMock.mockImplementation(async (cmd: string) =>
    cmd === "rerender_pptx" ? reply(slidePaths) : undefined,
  )
}

/** Hold `rerender_pptx` until `finish` or `fail` is called. */
function renderLater() {
  let settle: { ok: (v: unknown) => void; err: (e: unknown) => void } | null = null
  invokeMock.mockImplementation((cmd: string) =>
    cmd === "rerender_pptx"
      ? new Promise((ok, err) => (settle = { ok, err }))
      : Promise.resolve(undefined),
  )
  return {
    /** Wait until `rerender_pptx` is called. */
    started: () => vi.waitFor(() => expect(settle).not.toBeNull()),
    finish: (slidePaths: string[]) => settle!.ok(reply(slidePaths)),
    fail: () => settle!.err("PowerPoint export failed"),
  }
}

const renderCalls = () => invokeMock.mock.calls.filter((c) => c[0] === "rerender_pptx")
const lastKeep = () => (renderCalls().at(-1)![1] as { keep: string[] }).keep
/** Let the saves that run without a delay finish. The delayed ones take 500 ms. */
const settle = () => new Promise((r) => setTimeout(r, 0))

function clearStage() {
  useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null })
  useBroadcastStore.getState().clearProgram()
  useBroadcastStore.getState().setPreview(null)
  invokeMock.mockClear()
  successMock.mockClear()
  warnMock.mockClear()
}

async function mountApi() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  let api: ReturnType<typeof usePresentations> | null = null
  const Probe = ({ onApi }: { onApi: (a: ReturnType<typeof usePresentations>) => void }) => {
    onApi(usePresentations())
    return null
  }
  const root = createRoot(document.createElement("div"))
  await act(async () => root.render(createElement(Probe, { onApi: (a) => (api = a) })))
  return { api: api!, unmount: () => act(() => root.unmount()) }
}

const savedLibraryDeck = () =>
  (libraryFile.disk.items as Presentation[] | undefined)?.find((p) => p.id === "deck")
const savedScheduleSrcs = () =>
  ((scheduleFile.disk.items ?? []) as { slides?: Slide[] }[]).flatMap((i) =>
    (i.slides ?? []).map(srcOf),
  )

describe("a re-render keeps the render folders the deck still uses", () => {
  it("keeps the folder the saved library names while its save keeps failing", async () => {
    clearStage()
    seedDeck(frames("r1"))
    expect(await saveLibraryNow()).toBe(true)
    libraryFile.save.mockRejectedValue(new Error("disk full"))

    renderTo(frames("r2"))
    await refreshRenderedDeck("deck")
    renderTo(frames("r3"))
    await refreshRenderedDeck("deck")

    expect(savedLibraryDeck()?.source).toMatchObject({ slidePaths: frames("r1") })
    expect(lastKeep()).toEqual(expect.arrayContaining(["r1", "r2"]))
  })

  it("keeps the folder the saved schedule names while its save keeps failing", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    expect(await saveLibraryNow()).toBe(true)
    expect(await saveScheduleNow()).toBe(true)
    scheduleFile.save.mockRejectedValue(new Error("disk full"))

    renderTo(frames("r2"))
    await refreshRenderedDeck("deck")
    renderTo(frames("r3"))
    await refreshRenderedDeck("deck")
    await settle()

    expect(savedLibraryDeck()?.source).toMatchObject({ slidePaths: frames("r3") })
    expect(savedScheduleSrcs()[0]).toMatch(/r1\/slide001\.png/)
    expect(lastKeep()).toEqual(expect.arrayContaining(["r1", "r2"]))
  })

  it("keeps the folder only Program still shows, and the legacy top level", async () => {
    clearStage()
    const deck = seedDeck(frames(""))
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    // The library has moved on to another folder. Program has not.
    seedDeck(frames("r2"))
    useScheduleStore.setState({ liveItem: null, cuedItem: null })
    renderTo(frames("r3"))

    await refreshRenderedDeck("deck")

    expect(lastKeep()).toEqual(expect.arrayContaining(["", "r2"]))
  })

  it("saves the library and the schedule straight after a re-render", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    renderTo(frames("r2"))

    await refreshRenderedDeck("deck")
    await settle()

    expect(savedLibraryDeck()?.source).toMatchObject({ slidePaths: frames("r2") })
    expect(savedScheduleSrcs()).toEqual(
      frames("r2").map((p) => expect.stringMatching(new RegExp(`^asset://${p}\\?v=`))),
    )
  })
})

describe("refreshRenderedDeck with no schedule row behind the screens", () => {
  /** Put the deck's last slide live from its schedule row, then remove the row. */
  function lastSlideLiveThenRowRemoved() {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    const row = useScheduleStore.getState().items[0]
    scheduleActions.selectItem(row.id)
    scheduleActions.commitLive()
    scheduleActions.selectSlide(2)
    return row
  }

  it("moves Program to the new last slide of a shorter deck", async () => {
    const row = lastSlideLiveThenRowRemoved()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/r1\/slide003\.png/)
    useScheduleStore.getState().removeItem(row.id)
    renderTo(frames("r2", 2))

    await refreshRenderedDeck("deck")

    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(
      /^asset:\/\/\/data\/pptx\/deck\/r2\/slide002\.png\?v=/,
    )
  })

  it("moves the Black snapshot to the new last slide of a shorter deck", async () => {
    const row = lastSlideLiveThenRowRemoved()
    useBroadcastStore.getState().toggleBlack()
    useScheduleStore.getState().removeItem(row.id)
    renderTo(frames("r2", 2))

    await refreshRenderedDeck("deck")

    expect(srcOf(useBroadcastStore.getState().preBlackSlide)).toMatch(/r2\/slide002\.png\?v=/)
    useBroadcastStore.getState().toggleBlack()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/r2\/slide002\.png\?v=/)
  })
})

describe("refreshRenderedDeck when the deck changes while it renders", () => {
  it("drops the reply for a deck deleted while it rendered", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    const render = renderLater()
    const refresh = refreshRenderedDeck("deck")
    await render.started()
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))
    render.finish(frames("r2"))
    await refresh
    await settle()

    expect(usePresentationStore.getState().items.some((p) => p.id === "deck")).toBe(false)
    expect(useScheduleStore.getState().items).toEqual([])
    expect(savedLibraryDeck()).toBeUndefined()
    expect(successMock).not.toHaveBeenCalled()
    unmount()
  })

  it("does not warn when a deck deleted while it rendered fails to render", async () => {
    clearStage()
    seedDeck(frames("r1"))
    const render = renderLater()
    const refresh = refreshRenderedDeck("deck")
    await render.started()
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))
    render.fail()
    await refresh

    expect(warnMock).not.toHaveBeenCalled()
    unmount()
  })

  it("keeps a title the operator gave the deck while it rendered", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    const render = renderLater()
    const refresh = refreshRenderedDeck("deck")
    await render.started()

    usePresentationStore.getState().renameDeck("deck", "Renamed")
    render.finish(frames("r2"))
    await refresh

    const lib = usePresentationStore.getState().items.find((p) => p.id === "deck")!
    expect(lib.title).toBe("Renamed")
    expect(lib.source).toMatchObject({ slidePaths: frames("r2") })
    expect(useScheduleStore.getState().items[0].kind === "presentation").toBe(true)
    expect((useScheduleStore.getState().items[0] as { title: string }).title).toBe("Renamed")
  })

  it("renders once more for refreshes that arrive while one is running", async () => {
    clearStage()
    seedDeck(frames("r1"))
    const render = renderLater()

    const first = refreshRenderedDeck("deck")
    await render.started()
    // PowerPoint saves again while the first render runs, and the watcher
    // and a click both ask.
    const second = refreshRenderedDeck("deck")
    const third = refreshRenderedDeck("deck")
    expect(renderCalls()).toHaveLength(1)
    const again = renderLater()
    render.finish(frames("r2"))
    await vi.waitFor(() => expect(renderCalls()).toHaveLength(2))
    again.finish(frames("r3"))
    await Promise.all([first, second, third])

    expect(renderCalls()).toHaveLength(2)
    expect(successMock).toHaveBeenCalledTimes(2)
    const lib = usePresentationStore.getState().items.find((p) => p.id === "deck")!
    expect(lib.source).toMatchObject({ slidePaths: frames("r3") })

    // A refresh after it finished renders again.
    renderTo(frames("r4"))
    await refreshRenderedDeck("deck")
    expect(renderCalls()).toHaveLength(3)
  })
})

describe("importing a PowerPoint deck while the boot cleanup runs", () => {
  /** Hold `cleanup_pptx` until the returned function is called. */
  function holdCleanup() {
    let done = () => {}
    const calls: string[] = []
    invokeMock.mockImplementation(async (cmd: string) => {
      calls.push(cmd)
      if (cmd === "cleanup_pptx") await new Promise<void>((ok) => (done = ok))
      if (cmd === "render_pptx") return reply(frames("r1"))
      if (cmd === "render_pptx_bytes") return [reply(frames("r1"))]
      return undefined
    })
    return { calls, release: () => done() }
  }

  const imports: [string, (api: ReturnType<typeof usePresentations>) => Promise<void>][] = [
    [
      "a dropped deck",
      // jsdom's File cannot read its bytes, so this one brings its own.
      (api) =>
        api.importDroppedPptx([
          Object.assign(new File([], "Dropped.pptx"), {
            arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
          }),
        ]),
    ],
    [
      "a picked deck",
      async (api) => {
        vi.mocked(open).mockResolvedValueOnce(["/decks/Picked.pptx"])
        await api.importPptx()
      },
    ],
  ]

  it.each(imports)("renders %s only after the cleanup finished", async (_, start) => {
    clearStage()
    usePresentationStore.setState({ items: [] })
    const cleanup = holdCleanup()
    const booted = cleanupRenderedDecks([])
    const { api, unmount } = await mountApi()

    const importing = start(api)
    await vi.waitFor(() => expect(cleanup.calls).toContain("cleanup_pptx"))
    await settle()
    expect(cleanup.calls.filter((c) => c.startsWith("render_pptx"))).toEqual([])

    // The drop waits for the cleanup. It is not lost.
    cleanup.release()
    await act(async () => {
      await booted
      await importing
    })
    expect(cleanup.calls.indexOf("cleanup_pptx")).toBeLessThan(
      cleanup.calls.findIndex((c) => c.startsWith("render_pptx")),
    )
    expect(usePresentationStore.getState().items.map((p) => p.id)).toEqual(["deck"])
    unmount()
  })
})

describe("refreshing a PowerPoint deck while the boot cleanup runs", () => {
  // The cleanup names the renders the saved files show. A render that
  // finished before it would not be on that list, so the cleanup would
  // remove the folder the deck now shows.
  it("renders only after the cleanup finished", async () => {
    clearStage()
    seedDeck(frames("r1"))
    let release = () => {}
    const calls: string[] = []
    invokeMock.mockImplementation(async (cmd: string) => {
      calls.push(cmd)
      if (cmd === "cleanup_pptx") await new Promise<void>((ok) => (release = ok))
      return cmd === "rerender_pptx" ? reply(frames("r2")) : undefined
    })
    const booted = cleanupRenderedDecks([])

    const refreshing = refreshRenderedDeck("deck")
    await vi.waitFor(() => expect(calls).toContain("cleanup_pptx"))
    await settle()
    expect(calls).not.toContain("rerender_pptx")

    release()
    await booted
    await refreshing
    expect(calls.indexOf("cleanup_pptx")).toBeLessThan(calls.indexOf("rerender_pptx"))
    const lib = usePresentationStore.getState().items.find((p) => p.id === "deck")!
    expect(lib.source).toMatchObject({ slidePaths: frames("r2") })
  })
})

describe("removing a PowerPoint deck", () => {
  it("saves the library and the schedule without it before its folder is deleted", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    expect(await saveLibraryNow()).toBe(true)
    expect(await saveScheduleNow()).toBe(true)
    let onDisk: { deck: unknown; schedule: string[] } | null = null
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "delete_pptx")
        onDisk = { deck: savedLibraryDeck(), schedule: savedScheduleSrcs() }
    })
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))

    expect(invokeMock).toHaveBeenCalledWith("delete_pptx", { id: "deck" })
    expect(onDisk).toEqual({ deck: undefined, schedule: [] })
    unmount()
  })

  it("keeps the folder when the library save fails", async () => {
    clearStage()
    seedDeck(frames("r1"))
    // The deck is on disk, so removing it is a delete that has to land.
    expect(await saveLibraryNow()).toBe(true)
    libraryFile.save.mockRejectedValue(new Error("disk full"))
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))

    expect(invokeMock).not.toHaveBeenCalledWith("delete_pptx", expect.anything())
    unmount()
  })

  it("drops its row so Page Down cues the next remaining deck without airing it", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    const plain = (id: string): Presentation => ({
      ...deck,
      id,
      title: id,
      source: undefined,
      slides: renderedSlides([`/${id}.png`], id, 1),
    })
    const sched = useScheduleStore.getState()
    sched.addPresentation(plain("before"))
    sched.addPresentation(deck)
    sched.addPresentation(plain("after"))
    const [before, , after] = useScheduleStore.getState().items
    scheduleActions.takeItem(before.id)
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))
    scheduleActions.liveNextItem()
    expect(useScheduleStore.getState().liveItem?.id).toBe(before.id)

    scheduleActions.selectItem(before.id)
    scheduleActions.nextItem()
    expect(useScheduleStore.getState().cuedItem?.id).toBe(after.id)
    expect(useScheduleStore.getState().liveItem?.id).toBe(before.id)
    expect(useScheduleStore.getState().items.map((i) => i.id)).toEqual([before.id, after.id])
    unmount()
  })

  it("saves the schedule without its row, so the boot cleanup can remove the folder", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    expect(await saveScheduleNow()).toBe(true)
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))

    const savedRows = (scheduleFile.disk.items ?? []) as { presentationId?: string }[]
    expect(savedRows.map((i) => i.presentationId)).not.toContain("deck")
    unmount()
  })

  it("leaves a countdown on Program when only Black holds the deck", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()
    const countdown = { endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" as const }
    useBroadcastStore.getState().startCountdown(countdown)
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))

    const bs = useBroadcastStore.getState()
    expect(bs.programCountdown).toEqual(countdown)
    expect(bs.preBlackSlide).toBeNull()
    expect(bs.preBlackSource).toBeNull()
    unmount()
  })
})

describe("a re-render keeps the folder of a save still writing", () => {
  /** Hold the next save of `file` until `land` is called. */
  function holdSave(file: typeof libraryFile) {
    let land = () => {}
    file.save.mockImplementationOnce(
      () =>
        new Promise<void>((ok) => {
          land = () => {
            file.disk = { ...file.disk, ...file.pending }
            ok()
          }
        }),
    )
    return () => land()
  }

  it("keeps the folder a library save is still writing", async () => {
    clearStage()
    seedDeck(frames("r1"))
    expect(await saveLibraryNow()).toBe(true)
    const land = holdSave(libraryFile)
    try {
      // The save of r2 is still writing when r3 arrives and r4 starts.
      renderTo(frames("r2"))
      await refreshRenderedDeck("deck")
      renderTo(frames("r3"))
      await refreshRenderedDeck("deck")
      renderTo(frames("r4"))
      await refreshRenderedDeck("deck")

      expect(lastKeep()).toEqual(expect.arrayContaining(["r1", "r2", "r3"]))
    } finally {
      land()
    }
    await saveLibraryNow()
    expect(savedLibraryDeck()?.source).toMatchObject({ slidePaths: frames("r4") })
  })

  it("keeps the folder a schedule save is still writing", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    expect(await saveLibraryNow()).toBe(true)
    expect(await saveScheduleNow()).toBe(true)
    const land = holdSave(scheduleFile)
    try {
      renderTo(frames("r2"))
      await refreshRenderedDeck("deck")
      await settle()
      renderTo(frames("r3"))
      await refreshRenderedDeck("deck")
      await settle()
      // The library saved r3. Only the schedule's write still names r2.
      expect(savedLibraryDeck()?.source).toMatchObject({ slidePaths: frames("r3") })
      renderTo(frames("r4"))
      await refreshRenderedDeck("deck")

      expect(lastKeep()).toEqual(expect.arrayContaining(["r2"]))
    } finally {
      land()
    }
    await saveScheduleNow()
    expect(savedScheduleSrcs()[0]).toMatch(/r4\/slide001\.png/)
  })
})

describe("the frame Rust holds for the output windows", () => {
  /** Rust holds `slide` for the outputs, and `set_live_output` replaces it. */
  function rustHolds(slide: Slide | null, opts: { replaces?: boolean } = {}) {
    let held: { slide: Slide | null } | null = { slide }
    const base = invokeMock.getMockImplementation()
    invokeMock.mockImplementation(async (cmd: string, args?: { payload?: { slide: Slide } }) => {
      if (cmd === "get_live_output") return held
      if (cmd === "set_live_output") {
        if (opts.replaces !== false) held = { slide: args!.payload!.slide }
        return undefined
      }
      return base?.(cmd, args)
    })
    return () => held?.slide ?? null
  }

  it("is kept by a re-render after the operator window reloaded", async () => {
    clearStage()
    const onAir = renderedSlides(frames("r1"), "deck", 1)[1]
    // The operator window reloaded: its Program is empty, the library is on r2.
    seedDeck(frames("r2"))
    renderTo(frames("r3"))
    rustHolds(onAir)

    await refreshRenderedDeck("deck")

    expect(lastKeep()).toEqual(expect.arrayContaining(["r1", "r2"]))
  })

  it("is replaced before its deck's folder is deleted", async () => {
    clearStage()
    const onAir = renderedSlides(frames("r1"), "deck", 1)[1]
    seedDeck(frames("r1"))
    const held = rustHolds(onAir)
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))

    const order = (cmd: string) =>
      invokeMock.mock.invocationCallOrder[invokeMock.mock.calls.findIndex((c) => c[0] === cmd)]
    expect(invokeMock).toHaveBeenCalledWith("delete_pptx", { id: "deck" })
    expect(order("set_live_output")).toBeLessThan(order("delete_pptx"))
    expect(held()).toBeNull()
    unmount()
  })

  it("keeps its deck's folder when it cannot be replaced", async () => {
    clearStage()
    const onAir = renderedSlides(frames("r1"), "deck", 1)[1]
    seedDeck(frames("r1"))
    rustHolds(onAir, { replaces: false })
    const { api, unmount } = await mountApi()

    await act(async () => api.remove("deck"))

    expect(invokeMock).not.toHaveBeenCalledWith("delete_pptx", expect.anything())
    unmount()
  })
})

describe("PowerPoint going away part way through a batch", () => {
  it("deletes the decks it already rendered before the parser imports the batch", async () => {
    invokeMock.mockImplementation(async () => undefined)
    clearStage()
    vi.mocked(open).mockResolvedValueOnce(["/in/one.pptx", "/in/two.pptx"])
    const order: string[] = []
    invokeMock.mockImplementation(async (cmd: string, args?: { path?: string; id?: string }) => {
      order.push(cmd)
      if (cmd === "render_pptx") {
        if (args!.path === "/in/one.pptx")
          return {
            id: "one",
            sourcePath: "/data/pptx/one/source.pptx",
            slidePaths: [],
            width: 1,
            height: 1,
          }
        throw new Error("POWERPOINT_UNAVAILABLE")
      }
      if (cmd === "import_pptx") throw new Error("parser failed")
      return undefined
    })
    const { api, unmount } = await mountApi()
    await act(async () => api.importPptx())

    expect(invokeMock).toHaveBeenCalledWith("delete_pptx", { id: "one" })
    expect(order.indexOf("delete_pptx")).toBeLessThan(order.indexOf("import_pptx"))
    expect(usePresentationStore.getState().items.some((p) => p.id === "one")).toBe(false)
    unmount()
  })
})

describe("a parsed import that left something out", () => {
  it("warns with the converter's note and keeps it out of the saved deck", async () => {
    clearStage()
    vi.mocked(open).mockResolvedValueOnce(["/in/sunday.pptx"])
    const note = "1 slide couldn't be read and became blank. Check the deck before the service."
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "render_pptx") throw new Error("POWERPOINT_UNAVAILABLE")
      if (cmd === "import_pptx")
        return [JSON.stringify({ version: 2, slides: [], importNote: note })]
      return undefined
    })
    const { api, unmount } = await mountApi()
    await act(async () => api.importPptx())

    expect(warnMock).toHaveBeenCalledWith("Imported 1 presentation", { detail: note })
    expect(successMock).not.toHaveBeenCalled()
    const deck = usePresentationStore.getState().items.find((p) => p.title === "sunday")
    expect(deck).toBeDefined()
    expect(deck).not.toHaveProperty("importNote")
    unmount()
  })
})
