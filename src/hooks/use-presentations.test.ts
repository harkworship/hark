// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, notify, openMock } = vi.hoisted(() => {
  const done = vi.fn()
  return {
    invokeMock: vi.fn(),
    openMock: vi.fn(),
    notify: {
      busy: vi.fn((title: string) => ({ title, done })),
      done,
      success: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
    },
  }
})
vi.mock("@/engine/notify", () => ({ notify }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://${p}`,
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openMock, save: vi.fn() }))

import { usePresentations } from "./use-presentations"
import { useSummaryDeck } from "@/engine/summary-deck"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import { PRESENTATION_VERSION, type Presentation } from "@/types/presentation"

const NOT_POWERPOINT = "This file isn't a PowerPoint deck."
const NOT_EXPORTED =
  "PowerPoint couldn't export this deck. Check that it opens in PowerPoint, close it there, then try again."
const STOPPED =
  "PowerPoint did not finish within 300 seconds. Hark stopped the export and closed PowerPoint."
const NEWER = "This deck was made with a newer Hark. Update Hark to open it."

/** The words after the last slash. */
const nameIn = (path: string) => path.split("/").at(-1)!

/** A deck the way a `.harkpres` file or the converter gives it. */
const deckNamed = (title: string) => ({
  version: PRESENTATION_VERSION,
  id: "from-the-file",
  title,
  size: { w: 1920, h: 1080 },
  master: defaultMaster(),
  slides: [],
  createdAt: 1,
  updatedAt: 1,
})

/** What the backend says about a `.harkpres` file. "huge 2" has two pictures too big to show. */
const shared = (title: string) => ({
  deck: JSON.stringify(deckNamed(title)),
  fonts: [],
  newFonts: 0,
  leftOut: Number(/huge (\d)/.exec(title)?.[1] ?? 0),
})

interface Asked {
  path?: string
}

/** What a dropped file is sent with. */
interface Sent {
  headers: { name: string }
}

/**
 * The backend, with or without PowerPoint. It can't open a file with "bad" in its name.
 * PowerPoint can't export "stubborn" ones, and never finishes "stuck" ones.
 */
function backend({ powerPoint = () => false }: { powerPoint?: (name: string) => boolean } = {}) {
  invokeMock.mockImplementation(async (cmd: string, args?: Asked | Uint8Array, sent?: Sent) => {
    if (cmd === "harkpres_import_bytes") {
      const words = new TextDecoder().decode(args as Uint8Array)
      if (words.includes("bad")) throw NEWER
      return shared(words)
    }
    const asked = (args ?? {}) as Asked
    const name = sent ? decodeURIComponent(sent.headers.name) : nameIn(asked.path ?? "")
    if (cmd === "harkpres_import") {
      if (name.includes("bad")) throw NEWER
      return shared(name)
    }
    if (cmd === "render_pptx" || cmd === "render_pptx_bytes") {
      if (!powerPoint(name)) throw "POWERPOINT_UNAVAILABLE"
      if (name.includes("bad")) throw "PowerPoint couldn't open it."
      if (name.includes("stubborn")) throw NOT_EXPORTED
      if (name.includes("stuck")) throw STOPPED
      return {
        id: `r-${name}`,
        sourcePath: "/s.pptx",
        slidePaths: ["/1.png"],
        slideIds: [],
        width: 1,
        height: 1,
      }
    }
    if (cmd === "import_pptx" || cmd === "import_pptx_bytes") {
      if (name.includes("bad")) throw NOT_POWERPOINT
      const importNote = name.includes("chart")
        ? "1 chart may look different. Check the deck before the service."
        : undefined
      return JSON.stringify({ ...deckNamed("from the converter"), importNote })
    }
    return undefined
  })
}

/** A dropped file. jsdom's File can't read its bytes, so this one brings its own. */
function dropped(name: string, read?: () => Promise<ArrayBuffer>): File {
  const words = async () => new TextEncoder().encode(name.replace(/\.\w+$/, "")).buffer
  return Object.assign(new File([], name), { arrayBuffer: read ?? words })
}

async function withApi(run: (api: ReturnType<typeof usePresentations>) => Promise<unknown>) {
  let api: ReturnType<typeof usePresentations>
  function Probe() {
    // eslint-disable-next-line react-hooks/globals -- the test reads the hook's result
    api = usePresentations()
    return null
  }
  const root = createRoot(document.createElement("div"))
  act(() => root.render(createElement(Probe)))
  await act(async () => run(api))
  act(() => root.unmount())
}

/** Import these files, picked in the file picker or dropped on the window. */
const ways: [string, (names: string[]) => Promise<void>][] = [
  [
    "picked",
    (names) => {
      openMock.mockResolvedValueOnce(names.map((n) => `/in/${n}`))
      return withApi((api) => api.importPptx())
    },
  ],
  ["dropped", (names) => withApi((api) => api.importDroppedPptx(names.map((n) => dropped(n))))],
]

const titles = () => usePresentationStore.getState().items.map((p) => p.title)

beforeEach(() => {
  vi.clearAllMocks()
  usePresentationStore.setState({ items: [] })
  backend()
})

describe.each(ways)("importing decks that were %s", (_, bring) => {
  it("keeps the good PowerPoint files and names the one that isn't a deck", async () => {
    await bring(["first.pptx", "bad.pptx", "last.pptx"])

    expect(titles().sort()).toEqual(["first", "last"])
    expect(notify.success).not.toHaveBeenCalled()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Imported 2 of 3 presentations", {
      detail: `bad.pptx: ${NOT_POWERPOINT}`,
    })
  })

  it("keeps the good files when PowerPoint can't open one of them", async () => {
    backend({ powerPoint: () => true })
    await bring(["first.pptx", "bad.pptx", "last.pptx"])

    expect(titles().sort()).toEqual(["first", "last"])
    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Imported 2 of 3 presentations", {
      detail: "bad.pptx: PowerPoint couldn't open it.",
    })
  })

  it.each([
    [
      "stubborn.pptx",
      "PowerPoint couldn't export this deck, so it came in as editable slides. Check the deck before the service.",
    ],
    [
      "stubborn chart.pptx",
      "PowerPoint couldn't export this deck, so it came in as editable slides. 1 chart may look different. Check the deck before the service.",
    ],
    [
      "stuck.pptx",
      `${STOPPED} The deck came in as editable slides. Check the deck before the service.`,
    ],
  ])("makes %s editable when PowerPoint can't export it, and says so", async (name, detail) => {
    backend({ powerPoint: () => true })
    await bring([name])

    expect(titles()).toEqual([name.replace(".pptx", "")])
    expect(notify.success).not.toHaveBeenCalled()
    expect(notify.warn).toHaveBeenCalledExactlyOnceWith("Imported 1 presentation", { detail })
  })

  it("still asks PowerPoint for the file after one it can't export", async () => {
    backend({ powerPoint: () => true })
    await bring(["stubborn.pptx", "last.pptx"])

    const items = usePresentationStore.getState().items
    expect(items.find((p) => p.title === "last")!.id).toBe("r-last.pptx")
    expect(notify.warn).toHaveBeenCalledExactlyOnceWith("Imported 2 presentations", {
      detail:
        "stubborn: PowerPoint couldn't export this deck, so it came in as editable slides. Check the deck before the service.",
    })
  })

  it("keeps the good Hark decks and names the one it can't open", async () => {
    await bring(["first.harkpres", "bad.harkpres", "last.harkpres"])

    expect(titles()).toHaveLength(2)
    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Imported 2 of 3 presentations", {
      detail: `bad.harkpres: ${NEWER}`,
    })
  })

  it("says when pictures in a Hark deck were too big to show", async () => {
    await bring(["huge 1.harkpres"])
    expect(titles()).toHaveLength(1)
    expect(notify.success).not.toHaveBeenCalled()
    expect(notify.warn).toHaveBeenCalledExactlyOnceWith("Imported 1 presentation", {
      detail:
        "1 picture was too big to show, so it was left out. Check the deck before the service.",
    })

    await bring(["huge 2.harkpres"])
    expect(notify.warn).toHaveBeenLastCalledWith("Imported 1 presentation", {
      detail:
        "2 pictures were too big to show, so they were left out. Check the deck before the service.",
    })
  })

  it("says once how a mix of both kinds went, so nothing covers the bad file", async () => {
    await bring(["bad.harkpres", "fine.pptx"])

    expect(titles()).toEqual(["fine"])
    expect(notify.success).not.toHaveBeenCalled()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Imported 1 of 2 presentations", {
      detail: `bad.harkpres: ${NEWER}`,
    })
  })

  it("names the file when it was the only one", async () => {
    await bring(["bad.pptx"])

    expect(titles()).toEqual([])
    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Couldn't import bad.pptx", {
      detail: NOT_POWERPOINT,
    })
  })

  it("shows that it is working until the last file is in", async () => {
    await bring(["first.pptx", "bad.pptx"])

    expect(notify.busy).toHaveBeenCalledExactlyOnceWith("Opening 2 decks…")
    expect(notify.done).toHaveBeenCalledTimes(1)
  })

  it("keeps what PowerPoint drew when it goes away part way through", async () => {
    backend({ powerPoint: (name) => name === "first.pptx" })
    await bring(["first.pptx", "second.pptx"])

    const items = usePresentationStore.getState().items
    expect(items.map((p) => p.title).sort()).toEqual(["first", "second"])
    expect(items.find((p) => p.title === "first")!.id).toBe("r-first.pptx")
    expect(invokeMock).not.toHaveBeenCalledWith("delete_pptx", expect.anything())
    expect(notify.success).toHaveBeenCalledTimes(1)
  })
})

describe("a dropped PowerPoint deck", () => {
  it.each([
    ["PowerPoint", true, ["render_pptx_bytes"]],
    ["the converter", false, ["render_pptx_bytes", "import_pptx_bytes"]],
  ])("goes to %s as it is, under its own name", async (_, powerPoint, commands) => {
    backend({ powerPoint: () => powerPoint })
    const read = vi.fn(async () => new Uint8Array([1, 2, 255]).buffer)
    await withApi((api) => api.importDroppedPptx([dropped("Noël 🎄 100%.pptx", read)]))

    expect(titles()).toEqual(["Noël 🎄 100%"])
    expect(read).toHaveBeenCalledTimes(1)
    const sent = invokeMock.mock.calls.filter(([cmd]) => String(cmd).endsWith("_pptx_bytes"))
    expect(sent.map(([cmd]) => cmd)).toEqual(commands)
    for (const [, body, { headers }] of sent) {
      expect(body).toEqual(new Uint8Array([1, 2, 255]))
      // A header holds nothing else.
      expect(headers.name).toMatch(/^[!-~]+$/)
      expect(decodeURIComponent(headers.name)).toBe("Noël 🎄 100%.pptx")
    }
  })
})

describe("a dropped deck too large for the window", () => {
  it.each([
    ["Easter.pptx", "This deck is too large to open."],
    ["Easter.harkpres", "This deck is too large to drop. Use Import to add it."],
  ])("is refused before %s is read", async (name, why) => {
    const read = vi.fn()
    const file = Object.defineProperty(dropped(name, read), "size", { value: 2 * 1024 ** 3 + 1 })
    await withApi((api) => api.importDroppedPptx([file]))

    expect(read).not.toHaveBeenCalled()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith(`Couldn't import ${name}`, { detail: why })
  })
})

describe("a dropped deck that can't be read", () => {
  it("says so and still brings in the others", async () => {
    // What a browser gives for a file on a USB stick that was pulled out.
    const gone = () =>
      Promise.reject(new DOMException("The requested file could not be read", "NotReadableError"))
    await withApi((api) =>
      api.importDroppedPptx([dropped("gone.pptx", gone), dropped("fine.pptx")]),
    )

    expect(titles()).toEqual(["fine"])
    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Imported 1 of 2 presentations", {
      detail: "gone.pptx: Hark couldn't read this file. Check it's still there and try again.",
    })
    expect(notify.done).toHaveBeenCalledTimes(1)
  })
})

describe("editing today's summary deck", () => {
  it("stays out of the Studio and says where to change it", async () => {
    usePresentationStore.setState({ items: [deckNamed("Summary")] })
    useSummaryDeck.setState({
      decks: { "from-the-file": { startedAt: 1, points: 3, title: "", themeId: null } },
    })
    await withApi(async (api) => {
      act(() => api.edit("from-the-file"))
      expect(usePresentationStore.getState().isEditorOpen).toBe(false)
      expect(notify.info).toHaveBeenCalledWith(
        "The summary changes with each rewrite",
        expect.anything(),
      )

      useSummaryDeck.setState({ decks: {} })
      act(() => api.edit("from-the-file"))
      expect(usePresentationStore.getState().isEditorOpen).toBe(true)
    })
    usePresentationStore.setState({ isEditorOpen: false })
  })
})

describe("Edit in PowerPoint", () => {
  const deck = { id: "d1", title: "Sunday" } as Presentation

  it("says it is opening only while it is, then what to do after", async () => {
    let opened = () => {}
    invokeMock.mockReturnValueOnce(new Promise<void>((resolve) => (opened = resolve)))
    await withApi(async (api) => {
      await act(async () => api.editInPowerPoint(deck))
      expect(notify.busy).toHaveBeenCalledExactlyOnceWith("Opening in PowerPoint…")
      expect(notify.info).not.toHaveBeenCalled()

      await act(async () => opened())
      expect(notify.done).toHaveBeenCalledTimes(1)
      expect(notify.info).toHaveBeenCalledExactlyOnceWith("Opened in PowerPoint", {
        detail: "When you save and close, click the deck's refresh button to update the slides.",
      })
    })
  })

  it("says why when it didn't open", async () => {
    invokeMock.mockRejectedValueOnce("Hark couldn't reach PowerPoint.")
    await withApi(async (api) => {
      await act(async () => api.editInPowerPoint(deck))
    })

    expect(notify.done).toHaveBeenCalledTimes(1)
    expect(notify.info).not.toHaveBeenCalled()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Couldn't open the deck in PowerPoint", {
      detail: "Hark couldn't reach PowerPoint.",
    })
  })
})

describe("the file picker", () => {
  it("says so when it can't open", async () => {
    openMock.mockRejectedValueOnce(new Error("no portal"))
    await withApi((api) => api.importPptx())

    expect(notify.error).toHaveBeenCalledExactlyOnceWith("Hark couldn't open the file picker", {
      id: "picker",
      detail: "no portal",
    })
  })

  it("does nothing when it is closed", async () => {
    openMock.mockResolvedValueOnce(null)
    await withApi((api) => api.importPptx())

    expect(notify.busy).not.toHaveBeenCalled()
    expect(notify.error).not.toHaveBeenCalled()
  })
})
