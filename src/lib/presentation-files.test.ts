import { describe, it, expect, vi, beforeEach } from "vitest"
import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { notify } from "@/engine/notify"
import { PRESENTATION_VERSION } from "@/types/presentation"
import {
  exportNotes,
  exportPresentation,
  importHarkpresPaths,
  parseHarkpresBytes,
  reportExport,
  type ExportResult,
} from "@/lib/presentation-files"
import type { Presentation } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }))
vi.mock("@/engine/notify", () => {
  const done = vi.fn()
  return {
    notify: {
      busy: vi.fn(() => ({ done })),
      success: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
    },
  }
})

function sampleDeck(): Presentation {
  return {
    id: "original-id",
    title: "Shared Deck",
    size: { w: 1920, h: 1080 },
    master: {
      background: { type: "solid", color: "#000", gradient: null, image: null },
      elements: [],
      textDefaults: {},
      shapeDefaults: {},
    },
    slides: [
      {
        id: "s1",
        background: { type: "solid", color: "#111", gradient: null, image: null },
        elements: [],
      },
    ],
    source: { kind: "pptx", path: "C:/local/source.pptx", slidePaths: [], renderedAt: 123 },
    createdAt: 1,
    updatedAt: 2,
  }
}

/** The backend's answer for a file whose deck is `deck`. */
function opened(deck: unknown) {
  return { deck: JSON.stringify(deck), fonts: [], newFonts: 0 }
}

const NO_BYTES = new Uint8Array()

describe("importing a deck", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset()
    vi.mocked(notify.busy).mockClear()
  })

  it("adopts a deck with a fresh id and strips the non-portable source", async () => {
    const deck = sampleDeck()
    vi.mocked(invoke).mockResolvedValue(opened(deck))
    const parsed = await parseHarkpresBytes(NO_BYTES)

    expect(invoke).toHaveBeenCalledWith("harkpres_import_bytes", NO_BYTES)
    expect(parsed.id).not.toBe(deck.id)
    expect(parsed.source).toBeUndefined()
    expect(parsed.title).toBe("Shared Deck")
    expect(parsed.slides[0].id).toBe("s1")
    expect(parsed.createdAt).toBe(parsed.updatedAt)
  })

  it("brings an older deck up to date the way loading one does", async () => {
    const old = { ...sampleDeck(), master: undefined, version: undefined }
    vi.mocked(invoke).mockResolvedValue(opened(old))
    const parsed = await parseHarkpresBytes(NO_BYTES)
    expect(parsed.version).toBe(PRESENTATION_VERSION)
    expect(parsed.master.textDefaults).toBeDefined()
    expect(parsed.master.shapeDefaults).toBeDefined()
  })

  it("refuses a deck from a newer Hark in plain words", async () => {
    const deck = { ...sampleDeck(), version: PRESENTATION_VERSION + 1 }
    vi.mocked(invoke).mockResolvedValue(opened(deck))
    await expect(parseHarkpresBytes(NO_BYTES)).rejects.toThrow(
      "This deck was made with a newer Hark. Update Hark to open it.",
    )
  })

  it("refuses text that isn't a deck, using the same check as loading", async () => {
    for (const bad of [
      { title: "no slides" },
      { id: "x", title: "t", slides: [{ id: "s", background: 5, elements: [] }] },
    ]) {
      vi.mocked(invoke).mockResolvedValue(opened(bad))
      await expect(parseHarkpresBytes(NO_BYTES)).rejects.toThrow(/isn't a Hark deck/)
    }
    vi.mocked(invoke).mockResolvedValue({ deck: "{nope", fonts: [], newFonts: 0 })
    await expect(parseHarkpresBytes(NO_BYTES)).rejects.toThrow(/isn't a Hark deck/)
  })

  it("moves pictures an older file still embeds into the picture store", async () => {
    const deck = sampleDeck()
    const url = "data:image/png;base64,AAAA"
    deck.slides[0].background = {
      type: "image",
      color: "#000",
      gradient: null,
      image: { src: url, fit: "cover" },
    }
    vi.mocked(invoke).mockImplementation((async (cmd: string) =>
      cmd === "media_from_data_urls" ? ["deck-media/0123456789abcdef.png"] : opened(deck)) as never)
    const parsed = await parseHarkpresBytes(NO_BYTES)
    expect(invoke).toHaveBeenCalledWith("media_from_data_urls", { urls: [url] })
    expect(parsed.slides[0].background.image?.src).toBe("deck-media/0123456789abcdef.png")
  })

  it("keeps a data URL the backend could not store", async () => {
    const deck = sampleDeck()
    const url = "data:image/png;base64,AAAA"
    deck.slides[0].background.image = { src: url, fit: "cover" }
    vi.mocked(invoke).mockImplementation((async (cmd: string) =>
      cmd === "media_from_data_urls" ? [null] : opened(deck)) as never)
    const parsed = await parseHarkpresBytes(NO_BYTES)
    expect(parsed.slides[0].background.image?.src).toBe(url)
  })

  it("opens paths through the backend and shows a working message while it does", async () => {
    vi.mocked(invoke).mockResolvedValue(opened(sampleDeck()))
    const decks = await importHarkpresPaths(["/a/one.harkpres", "/a/two.harkpres"])
    expect(decks).toHaveLength(2)
    expect(invoke).toHaveBeenCalledWith("harkpres_import", { path: "/a/one.harkpres" })
    expect(invoke).toHaveBeenCalledWith("harkpres_import", { path: "/a/two.harkpres" })
    expect(notify.busy).toHaveBeenCalledTimes(1)
    const busy = vi.mocked(notify.busy).mock.results[0].value as { done: () => void }
    expect(busy.done).toHaveBeenCalled()
  })

  it("clears the working message when the backend fails, and passes its words on", async () => {
    vi.mocked(invoke).mockRejectedValue(
      "This deck was made with a newer Hark. Update Hark to open it.",
    )
    await expect(importHarkpresPaths(["/a/one.harkpres"])).rejects.toBe(
      "This deck was made with a newer Hark. Update Hark to open it.",
    )
    const busy = vi.mocked(notify.busy).mock.results[0].value as { done: () => void }
    expect(busy.done).toHaveBeenCalled()
  })
})

describe("exporting a deck", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset()
    vi.mocked(notify.success).mockClear()
    vi.mocked(notify.warn).mockClear()
  })

  const clean: ExportResult = { fontsPacked: [], fontsLeftOut: [], missing: 0 }

  it("sends the deck without its PowerPoint source and returns the report", async () => {
    vi.mocked(save).mockResolvedValue("/tmp/out.harkpres")
    vi.mocked(invoke).mockResolvedValue(clean)
    expect(await exportPresentation(sampleDeck())).toBe(clean)
    const [cmd, args] = vi.mocked(invoke).mock.calls[0] as [string, { path: string; deck: string }]
    expect(cmd).toBe("harkpres_export")
    expect(args.path).toBe("/tmp/out.harkpres")
    expect(args.deck).not.toContain("source.pptx")
    expect(args.deck).not.toContain("\n")
  })

  it("does nothing when the operator cancels the save dialog", async () => {
    vi.mocked(save).mockResolvedValue(null)
    expect(await exportPresentation(sampleDeck())).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })

  it("says so in the island when a font stays behind", () => {
    reportExport("Easter", {
      fontsPacked: [],
      fontsLeftOut: [{ family: "Gotham", reason: "licence" }],
      missing: 1,
    })
    expect(notify.success).not.toHaveBeenCalled()
    expect(notify.warn).toHaveBeenCalledWith("Exported “Easter”", {
      detail:
        "The font Gotham stays on this computer because the licence doesn't allow sharing. 1 picture or video was missing and isn't in the file.",
    })
  })

  it("reports a clean export as a success", () => {
    reportExport("Easter", clean)
    expect(notify.success).toHaveBeenCalledWith("Exported “Easter”")
    expect(notify.warn).not.toHaveBeenCalled()
  })

  it("groups fonts by reason", () => {
    expect(
      exportNotes({
        fontsPacked: [],
        fontsLeftOut: [
          { family: "A", reason: "too big" },
          { family: "B", reason: "too big" },
          { family: "C", reason: "not found" },
        ],
        missing: 3,
      }),
    ).toEqual([
      "The fonts A and B stay on this computer because the font files are too big to put in the file.",
      "The font C stays on this computer because Hark couldn't find the font files here.",
      "3 pictures or videos were missing and aren't in the file.",
    ])
  })
})
