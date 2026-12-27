// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, warnMock, successMock, files } = vi.hoisted(() => {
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
    files: { "presentations-library.json": file(), "schedule.json": file() },
  }
})
vi.mock("@/engine/notify", () => ({
  notify: {
    warn: warnMock,
    success: successMock,
    error: vi.fn(),
    info: vi.fn(),
    clear: vi.fn(),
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

import { cleanupRenderedDecks } from "@/engine/deck-folders"
import { importDecks } from "@/engine/deck-import"
import { refreshRenderedDeck, removeDeck, renderedSlides } from "@/engine/deck-render"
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
  startDeckFollow,
} from "@/stores/schedule-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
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

// The engine keeps the schedule in step with the library, as in the app.
let stopFollow: () => void
beforeEach(() => {
  stopFollow = startDeckFollow()
})
afterEach(() => stopFollow())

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
      ? {
          id: "deck",
          sourcePath: "/deck.pptx",
          slidePaths: paths,
          slideIds: [],
          width: 1,
          height: 1,
        }
      : undefined,
  )
  return deck
}

const srcOf = (slide: Slide | null | undefined) => slide?.background.image?.src ?? ""

describe("a deck PowerPoint saved again while the room shows it", () => {
  // Each render writes to a new folder, and the one after it deletes this one.
  const next = ["/r2/1.png", "/r2/2.png", "/r2/3.png"]
  const renderNext = (n = 3) =>
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "rerender_pptx"
        ? {
            id: "deck",
            sourcePath: "/deck.pptx",
            slidePaths: next.slice(0, n),
            slideIds: [],
            width: 1,
            height: 1,
          }
        : undefined,
    )
  const pushes = () => invokeMock.mock.calls.filter((c) => c[0] === "set_live_output").length
  /** The deck on screen at slide `live`, with slide `cued` in Preview. */
  function onAir(live: number, cued?: number) {
    clearStage()
    const deck = seedDeck()
    useScheduleStore.getState().addPresentation(deck)
    const row = useScheduleStore.getState().items[0]
    scheduleActions.takeItem(row.id)
    if (live > 0) scheduleActions.selectSlide(live)
    if (cued !== undefined) {
      scheduleActions.selectItem(row.id)
      scheduleActions.previewSlide(cued)
    }
    invokeMock.mockClear()
    return row
  }

  it("puts the new picture of the slide in the room up straight away", async () => {
    onAir(1)
    renderNext()

    await refreshRenderedDeck("deck")

    const bs = useBroadcastStore.getState()
    expect(srcOf(bs.programSlide)).toMatch(/r2\/2\.png/)
    expect(pushes()).toBe(1)
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    expect(liveSlideIndex).toBe(1)
    expect(programShows(bs, liveItem, liveSlideIndex)).toBe(true)
    expect(programHasSlide(bs, slidesForItem(liveItem!)[1])).toBe(true)
    scheduleActions.nextSlide()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/r2\/3\.png/)
  })

  it("does it for a slide whose schedule row was taken out", async () => {
    const row = onAir(1)
    useScheduleStore.getState().removeItem(row.id)
    renderNext()

    await refreshRenderedDeck("deck")

    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/r2\/2\.png/)
  })

  it("puts nothing up when the room shows something else", async () => {
    onAir(1, 2)
    useBroadcastStore
      .getState()
      .startCountdown({ endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "hold" })
    const before = useBroadcastStore.getState()
    invokeMock.mockClear()
    renderNext()

    await refreshRenderedDeck("deck")

    const bs = useBroadcastStore.getState()
    expect(bs.programCountdown).toBe(before.programCountdown)
    expect(bs.programSlide).toBeNull()
    expect(bs.programRev).toBe(before.programRev)
    expect(pushes()).toBe(0)
  })

  it("moves Preview, the strip, the schedule copy and the library to the new slides", async () => {
    onAir(1, 2)
    renderNext()

    await refreshRenderedDeck("deck")

    expect(srcOf(useBroadcastStore.getState().previewSlide)).toMatch(/^asset:\/\/\/r2\/3\.png\?v=/)
    const { items, liveItem } = useScheduleStore.getState()
    const all = next.map((p) => expect.stringMatching(new RegExp(`^asset://${p}\\?v=`)))
    expect(slidesForItem(items[0]).map((x) => srcOf(x.slide))).toEqual(all)
    expect(slidesForItem(liveItem!).map((x) => srcOf(x.slide))).toEqual(all)
    const lib = usePresentationStore.getState().items[0]
    expect(lib.source?.kind === "pptx" && lib.source.slidePaths).toEqual(next)
  })

  it("stays blank, and brings back the new picture when Blank is lifted", async () => {
    onAir(1)
    useBroadcastStore.getState().toggleBlack()
    invokeMock.mockClear()
    renderNext()

    await refreshRenderedDeck("deck")
    expect(useBroadcastStore.getState().programSlide).toBeNull()
    expect(pushes()).toBe(0)
    useBroadcastStore.getState().toggleBlack()

    const bs = useBroadcastStore.getState()
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    expect(srcOf(bs.programSlide)).toMatch(/r2\/2\.png/)
    expect(programShows(bs, liveItem, liveSlideIndex)).toBe(true)
  })

  it("keeps words cleared when a slide drawn again would put them back as one picture", async () => {
    onAir(1)
    useBroadcastStore.setState({ cover: "clear" })
    invokeMock.mockClear()
    renderNext()

    await refreshRenderedDeck("deck")
    expect(pushes()).toBe(0)
    expect(useBroadcastStore.getState().cover).toBe("clear")
    expect(srcOf(useBroadcastStore.getState().programSlide)).not.toMatch(/r2/)
  })

  it("keeps a slide PowerPoint deleted up, and goes on from its place", async () => {
    onAir(2)
    renderNext(2)

    await refreshRenderedDeck("deck")

    expect(srcOf(useBroadcastStore.getState().programSlide)).toBe("asset:///r/3.png?v=1")
    expect(pushes()).toBe(0)
    scheduleActions.prevSlide()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/r2\/2\.png/)
  })

  it("empties Preview when PowerPoint deleted the slide in it", async () => {
    onAir(0, 2)
    renderNext(2)

    await refreshRenderedDeck("deck")

    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(useBroadcastStore.getState().previewSlide).toBeNull()
    scheduleActions.commitLive()
    expect(srcOf(useBroadcastStore.getState().programSlide)).toMatch(/r2\/1\.png/)
  })

  it("says what happened to the slide in the room, and nothing when it shows none", async () => {
    const said = (detail: unknown) =>
      expect(successMock).toHaveBeenLastCalledWith("Slides updated from PowerPoint", { detail })
    onAir(2)
    renderNext()
    await refreshRenderedDeck("deck")
    said("The room sees the new version.")

    renderNext(2)
    await refreshRenderedDeck("deck")
    said(expect.stringContaining("isn't in the file any more"))

    useBroadcastStore.getState().clearProgram()
    await refreshRenderedDeck("deck")
    said(undefined)
  })
})

describe("a deck whose slides moved in PowerPoint while the room shows one", () => {
  /** PowerPoint's own ids for the slides A to D. A slide keeps its id for life. */
  const [A, B, C, D, NEW] = [256, 257, 258, 259, 300]
  const pictures = (folder: string, slideIds: number[]) =>
    slideIds.map((id) => `/${folder}/${id}.png`)
  const render = (folder: string, slideIds: number[]) =>
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "rerender_pptx"
        ? {
            id: "deck",
            sourcePath: "/deck.pptx",
            slidePaths: pictures(folder, slideIds),
            slideIds,
            width: 1,
            height: 1,
          }
        : undefined,
    )
  /** PowerPoint saves the deck with these slides, and Hark draws it again. */
  const save = async (folder: string, slideIds: number[]) => {
    render(folder, slideIds)
    await refreshRenderedDeck("deck")
  }
  /** Which slide of which render a picture is, such as `r2/257`. */
  const shown = (slide: Slide | null) => /(r\d*)\/(\d+)\.png/.exec(srcOf(slide))?.[0]
  const inRoom = () => shown(useBroadcastStore.getState().programSlide)
  /** The picture on the tile marked as on screen, or null when none is. */
  const redTile = () => {
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    if (!programShows(useBroadcastStore.getState(), liveItem, liveSlideIndex)) return null
    return shown(slidesForItem(liveItem!)[liveSlideIndex]?.slide ?? null)
  }

  /** A to D imported and on screen at `live`, with `cued` in Preview. */
  async function onAir(live: number, cued?: number) {
    clearStage()
    useScheduleStore.setState({ items: [] })
    usePresentationStore.setState({ items: [] })
    render("r1", [A, B, C, D])
    const drawn = await invokeMock("rerender_pptx")
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "render_pptx" ? drawn : undefined,
    )
    await importDecks(["/talks/Deck.pptx"])
    useScheduleStore.getState().addPresentation(usePresentationStore.getState().items[0])
    const row = useScheduleStore.getState().items[0]
    scheduleActions.takeItem(row.id)
    if (live > 0) scheduleActions.selectSlide(live)
    if (cued !== undefined) {
      scheduleActions.selectItem(row.id)
      scheduleActions.previewSlide(cued)
    }
  }

  it("goes on to the slide after the one in the room when an earlier one is taken out", async () => {
    await onAir(1)
    await save("r2", [B, C, D])

    expect(inRoom()).toBe("r2/257.png")
    expect(redTile()).toBe("r2/257.png")
    scheduleActions.nextSlide()
    expect(inRoom()).toBe("r2/258.png")
  })

  it("doesn't show the slide in the room again when one is added before it", async () => {
    await onAir(1)
    await save("r2", [A, NEW, B, C, D])

    expect(inRoom()).toBe("r2/257.png")
    expect(redTile()).toBe("r2/257.png")
    scheduleActions.nextSlide()
    expect(inRoom()).toBe("r2/258.png")
  })

  it("follows the slide in the room when it is dragged to another place", async () => {
    await onAir(1)
    await save("r2", [A, C, D, B])

    expect(inRoom()).toBe("r2/257.png")
    expect(redTile()).toBe("r2/257.png")
    scheduleActions.prevSlide()
    expect(inRoom()).toBe("r2/259.png")
  })

  it("goes on from its place when the slide in the room is the one taken out", async () => {
    await onAir(1)
    await save("r2", [A, C, D])

    expect(inRoom()).toBe("r1/257.png")
    expect(redTile()).toBeNull()
    scheduleActions.nextSlide()
    expect(inRoom()).toBe("r2/258.png")
  })

  it("keeps the slide the operator put in Preview, wherever it moved to", async () => {
    await onAir(0, 2)
    await save("r2", [A, C, D])

    expect(shown(useBroadcastStore.getState().previewSlide)).toBe("r2/258.png")
    scheduleActions.commitLive()
    expect(inRoom()).toBe("r2/258.png")
  })

  it("keeps each slide's name over several saves, and never gives one to another slide", async () => {
    await onAir(3)
    await save("r2", [A, NEW, C, D])
    await save("r3", [NEW, B, D, C])

    const deck = usePresentationStore.getState().items[0]
    expect(new Set(deck.slides.map((x) => x.id)).size).toBe(4)
    expect(redTile()).toBe("r3/259.png")
    scheduleActions.nextSlide()
    expect(inRoom()).toBe("r3/258.png")
  })

  it("goes by place when the ids can't be read, and by id again after that", async () => {
    await onAir(1)
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "rerender_pptx"
        ? {
            id: "deck",
            sourcePath: "/deck.pptx",
            slidePaths: pictures("r2", [A, B, C, D]),
            slideIds: [],
            width: 1,
            height: 1,
          }
        : undefined,
    )
    await refreshRenderedDeck("deck")
    expect(redTile()).toBe("r2/257.png")

    await save("r3", [A, B, C, D])
    await save("r4", [B, C, D])
    expect(redTile()).toBe("r4/257.png")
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

describe("removing a live PowerPoint deck", () => {
  it("takes it off Program before its folder is deleted", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    await removeDeck("deck")

    expect(invokeMock).toHaveBeenCalledWith("delete_pptx", { id: "deck" })
    expect(useBroadcastStore.getState().programSlide).toBeNull()
    expect(useScheduleStore.getState().liveItem).toBeNull()
  })

  const asLogo = (slides: Slide[], id: string) =>
    useBroadcastStore.getState().showLogo({
      id,
      name: "Deck",
      slideSeconds: 10,
      sound: false,
      slides,
      index: 0,
      media: null,
    })

  it("takes it down as the logo, and doesn't put up the item it covered", async () => {
    const deck = seedDeck()
    useBroadcastStore.getState().setProgram({ reference: "John 3:16", segments: [{ text: "For" }] })
    asLogo(deck.slides, "deck")
    await removeDeck("deck")

    expect(useBroadcastStore.getState()).toMatchObject({
      cover: "black",
      logoUp: null,
      program: null,
      preBlackProgram: { reference: "John 3:16" },
    })
    useBroadcastStore.getState().clearProgram()
  })

  it("leaves another logo up over it, with nothing to bring back", async () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    asLogo([], "other")
    await removeDeck("deck")

    expect(useBroadcastStore.getState()).toMatchObject({ cover: "logo", preBlackSlide: null })
    useBroadcastStore.getState().hideLogo()
    expect(useBroadcastStore.getState()).toMatchObject({ cover: "none", programSlide: null })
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

  it("says no with nothing on screen, and to a slide that isn't there", () => {
    const deck = seedDeck()
    scheduleActions.cuePresentation(deck, 0)
    scheduleActions.commitLive()
    const [first] = slidesForItem(useScheduleStore.getState().liveItem!)
    const onScreen = useBroadcastStore.getState()
    expect(programHasSlide({ ...onScreen, program: null }, first)).toBe(false)
    expect(programHasSlide(onScreen, first)).toBe(true)
    expect(programHasSlide(onScreen, undefined)).toBe(false)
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
  slideIds: [],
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

describe("refreshRenderedDeck when the deck changes while it renders", () => {
  it("drops the reply for a deck deleted while it rendered", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    const render = renderLater()
    const refresh = refreshRenderedDeck("deck")
    await render.started()

    await removeDeck("deck")
    render.finish(frames("r2"))
    await refresh
    await settle()

    expect(usePresentationStore.getState().items.some((p) => p.id === "deck")).toBe(false)
    expect(useScheduleStore.getState().items).toEqual([])
    expect(savedLibraryDeck()).toBeUndefined()
    expect(successMock).not.toHaveBeenCalled()
  })

  it("does not warn when a deck deleted while it rendered fails to render", async () => {
    clearStage()
    seedDeck(frames("r1"))
    const render = renderLater()
    const refresh = refreshRenderedDeck("deck")
    await render.started()

    await removeDeck("deck")
    render.fail()
    await refresh

    expect(warnMock).not.toHaveBeenCalled()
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
      if (cmd === "render_pptx_bytes") return reply(frames("r1"))
      return undefined
    })
    return { calls, release: () => done() }
  }

  const imports: [string, File | string][] = [
    [
      "a dropped deck",
      // jsdom's File cannot read its bytes, so this one brings its own.
      Object.assign(new File([], "Dropped.pptx"), {
        arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
      }),
    ],
    ["a picked deck", "/decks/Picked.pptx"],
  ]

  it.each(imports)("renders %s only after the cleanup finished", async (_, file) => {
    clearStage()
    usePresentationStore.setState({ items: [] })
    const cleanup = holdCleanup()
    const booted = cleanupRenderedDecks([])

    const importing = importDecks([file])
    await vi.waitFor(() => expect(cleanup.calls).toContain("cleanup_pptx"))
    await settle()
    expect(cleanup.calls.filter((c) => c.startsWith("render_pptx"))).toEqual([])

    // The drop waits for the cleanup. It is not lost.
    cleanup.release()
    await booted
    await importing
    expect(cleanup.calls.indexOf("cleanup_pptx")).toBeLessThan(
      cleanup.calls.findIndex((c) => c.startsWith("render_pptx")),
    )
    expect(usePresentationStore.getState().items.map((p) => p.id)).toEqual(["deck"])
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

    await removeDeck("deck")

    expect(invokeMock).toHaveBeenCalledWith("delete_pptx", { id: "deck" })
    expect(onDisk).toEqual({ deck: undefined, schedule: [] })
  })

  it("keeps the folder when the library save fails", async () => {
    clearStage()
    seedDeck(frames("r1"))
    // The deck is on disk, so removing it is a delete that has to land.
    expect(await saveLibraryNow()).toBe(true)
    libraryFile.save.mockRejectedValue(new Error("disk full"))

    await removeDeck("deck")

    expect(invokeMock).not.toHaveBeenCalledWith("delete_pptx", expect.anything())
  })

  it("leaves nothing for Blank to bring back when its slide was blanked", async () => {
    clearStage()
    scheduleActions.cuePresentation(seedDeck(frames("r1")), 1)
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()

    await removeDeck("deck")
    useBroadcastStore.getState().toggleBlack()

    expect(useBroadcastStore.getState().programSlide).toBeNull()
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

    await removeDeck("deck")
    scheduleActions.liveNextItem()
    expect(useScheduleStore.getState().liveItem?.id).toBe(before.id)

    scheduleActions.selectItem(before.id)
    scheduleActions.nextItem()
    expect(useScheduleStore.getState().cuedItem?.id).toBe(after.id)
    expect(useScheduleStore.getState().liveItem?.id).toBe(before.id)
    expect(useScheduleStore.getState().items.map((i) => i.id)).toEqual([before.id, after.id])
  })

  it("saves the schedule without its row, so the boot cleanup can remove the folder", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    useScheduleStore.getState().addPresentation(deck)
    expect(await saveScheduleNow()).toBe(true)

    await removeDeck("deck")

    const savedRows = (scheduleFile.disk.items ?? []) as { presentationId?: string }[]
    expect(savedRows.map((i) => i.presentationId)).not.toContain("deck")
  })

  it("leaves a countdown on Program when only Black holds the deck", async () => {
    clearStage()
    const deck = seedDeck(frames("r1"))
    scheduleActions.cuePresentation(deck, 1)
    scheduleActions.commitLive()
    useBroadcastStore.getState().toggleBlack()
    const countdown = { endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" as const }
    useBroadcastStore.getState().startCountdown(countdown)

    await removeDeck("deck")

    const bs = useBroadcastStore.getState()
    expect(bs.programCountdown).toEqual(countdown)
    expect(bs.preBlackSlide).toBeNull()
    expect(bs.preBlackSource).toBeNull()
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

    await removeDeck("deck")

    const order = (cmd: string) =>
      invokeMock.mock.invocationCallOrder[invokeMock.mock.calls.findIndex((c) => c[0] === cmd)]
    expect(invokeMock).toHaveBeenCalledWith("delete_pptx", { id: "deck" })
    expect(order("set_live_output")).toBeLessThan(order("delete_pptx"))
    expect(held()).toBeNull()
  })

  it("keeps its deck's folder when it cannot be replaced", async () => {
    clearStage()
    const onAir = renderedSlides(frames("r1"), "deck", 1)[1]
    seedDeck(frames("r1"))
    rustHolds(onAir, { replaces: false })

    await removeDeck("deck")

    expect(invokeMock).not.toHaveBeenCalledWith("delete_pptx", expect.anything())
  })
})

describe("a parsed import that left something out", () => {
  it("warns with the converter's note and keeps it out of the saved deck", async () => {
    clearStage()
    const note = "1 slide couldn't be read and became blank. Check the deck before the service."
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "render_pptx") throw new Error("POWERPOINT_UNAVAILABLE")
      if (cmd === "import_pptx") return JSON.stringify({ version: 2, slides: [], importNote: note })
      return undefined
    })
    await importDecks(["/in/sunday.pptx"])

    expect(warnMock).toHaveBeenCalledWith("Imported 1 presentation", { detail: note })
    expect(successMock).not.toHaveBeenCalled()
    const deck = usePresentationStore.getState().items.find((p) => p.title === "sunday")
    expect(deck).toBeDefined()
    expect(deck).not.toHaveProperty("importNote")
  })
})
