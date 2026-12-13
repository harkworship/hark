import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, handlers } = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Set<(e: { payload: unknown }) => void>(),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.add(handler)
    return Promise.resolve(() => handlers.delete(handler))
  }),
}))

import { island } from "@/engine/island"
import { useBibleStore } from "@/stores/bible-store"
import { useSongStore } from "@/stores/song-store"
import { fromPack, languageName, packs, packSize, usePacks } from "./packs"

const BSB = {
  abbreviation: "BSB",
  title: "Berean Standard Bible",
  language: "en",
  license: "Public domain",
  bytes: 1_300_000,
}
const PCG = {
  id: "pcg",
  name: "Presbyterian Hymnal",
  languages: ["en", "tw"],
  license: "Presbyterian Church of Ghana",
  songs: 850,
  bytes: 900_000,
}
const KJV = {
  id: 1,
  abbreviation: "KJV",
  title: "King James Version",
  language: "en",
  is_copyrighted: false,
  is_downloaded: true,
  built_in: true,
}
const ADDED = { ...KJV, id: 1000, abbreviation: "BSB", title: BSB.title, built_in: false }
const hymnal = (slug: string, language: string) => ({
  slug,
  name: slug,
  language,
  family: "pcg",
  builtin: false,
  sortOrder: 2,
  songCount: 850,
})

const state = () => usePacks.getState()
const progress = (pack: string, received: number, stage = "download") =>
  handlers.forEach((h) => h({ payload: { pack, received, total: BSB.bytes, stage } }))

beforeEach(() => {
  invoke.mockReset()
  handlers.clear()
  packs.reset()
  island.reset()
  useBibleStore.setState({ translations: [KJV], activeTranslationId: 1 })
  useSongStore.setState({ hymnals: [] })
})

describe("the list", () => {
  it("loads once for callers that ask together", async () => {
    invoke.mockResolvedValue({ bibles: [BSB], hymnals: [PCG] })
    await Promise.all([packs.loadList(), packs.loadList()])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(state()).toMatchObject({
      bibles: [BSB],
      hymnals: [PCG],
      listState: "done",
      listError: null,
    })
  })

  it("reads a list with no hymnals", async () => {
    invoke.mockResolvedValue({ bibles: [BSB] })
    await packs.loadList()
    expect(state()).toMatchObject({ bibles: [BSB], hymnals: [], listState: "done" })
  })

  it("says offline when the internet is out, and other failures with their reason", async () => {
    invoke.mockRejectedValueOnce(
      "Hark couldn't reach the internet. Check the connection and try again.",
    )
    await packs.loadList()
    expect(state()).toMatchObject({ listState: "offline", listError: null })

    invoke.mockRejectedValueOnce("Update Hark to see the Bibles and hymnals you can add.")
    await packs.loadList()
    expect(state()).toMatchObject({
      listState: "failed",
      listError: "Update Hark to see the Bibles and hymnals you can add.",
    })

    invoke.mockResolvedValueOnce({ bibles: [BSB], hymnals: [] })
    await packs.loadList()
    expect(state()).toMatchObject({ listState: "done", listError: null })
  })
})

describe("add a Bible", () => {
  it("shows progress, then the new Bible among the installed ones", async () => {
    let finish!: (t: unknown) => void
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "add_bible") return new Promise((r) => (finish = r))
      if (cmd === "list_translations") return Promise.resolve([KJV, ADDED])
      return Promise.resolve(null)
    })
    const done = packs.addBible("BSB")
    expect(state().adding["bible:BSB"]).toEqual({ received: 0, total: 0, stage: "download" })
    await Promise.resolve()
    progress("bible:BSB", 650_000)
    progress("bible:ASV", 10)
    progress("hymnal:BSB", 20)
    expect(state().adding["bible:BSB"]).toMatchObject({ received: 650_000, total: BSB.bytes })
    expect(Object.keys(state().adding)).toEqual(["bible:BSB"])
    progress("bible:BSB", BSB.bytes, "install")
    expect(state().adding["bible:BSB"]?.stage).toBe("install")

    finish(ADDED)
    await done
    expect(state().adding).toEqual({})
    expect(useBibleStore.getState().translations.map((t) => t.abbreviation)).toEqual(["KJV", "BSB"])
    expect(handlers.size).toBe(0)
    expect(island.get().notice?.title).toBe("BSB is ready")
  })

  it("keeps both when two adds finish together and the older list lands last", async () => {
    const ASV = { ...ADDED, id: 1001, abbreviation: "ASV" }
    const lists: ((t: unknown) => void)[] = []
    invoke.mockImplementation((cmd: string, args?: { abbreviation: string }) => {
      if (cmd === "add_bible") return Promise.resolve(args?.abbreviation === "ASV" ? ASV : ADDED)
      if (cmd === "list_translations") return new Promise((r) => lists.push(r))
      return Promise.resolve(null)
    })
    const bsb = packs.addBible("BSB")
    const asv = packs.addBible("ASV")
    await vi.waitFor(() => expect(lists).toHaveLength(2))
    lists[1]([KJV, ADDED, ASV])
    lists[0]([KJV, ADDED])
    await Promise.all([bsb, asv])
    expect(useBibleStore.getState().translations.map((t) => t.abbreviation)).toEqual([
      "KJV",
      "BSB",
      "ASV",
    ])
  })

  it("shows the new Bible when the list of Bibles won't reload", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "add_bible"
        ? Promise.resolve(ADDED)
        : cmd === "list_translations"
          ? Promise.reject("db locked")
          : Promise.resolve(null),
    )
    vi.spyOn(console, "error").mockImplementation(() => {})
    await packs.addBible("BSB")
    expect(useBibleStore.getState().translations.map((t) => t.abbreviation)).toEqual(["KJV", "BSB"])
    expect(island.get().notice?.title).toBe("BSB is ready")
  })

  it("starts once while one is running", async () => {
    invoke.mockReturnValue(new Promise(() => {}))
    void packs.addBible("BSB")
    void packs.addBible("BSB")
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "add_bible")).toHaveLength(1)
  })

  it("keeps why it stopped, says so, and clears it on Try again", async () => {
    invoke.mockRejectedValueOnce("The connection dropped. Try again.")
    await packs.addBible("BSB")
    expect(state().adding).toEqual({})
    expect(state().stopped["bible:BSB"]).toContain("connection dropped")
    expect(island.get().errors[0]).toMatchObject({ tone: "error", title: "BSB didn't download" })

    invoke.mockReturnValue(new Promise(() => {}))
    void packs.addBible("BSB")
    expect(state().stopped["bible:BSB"]).toBeUndefined()
    expect(state().adding["bible:BSB"]).toBeDefined()
  })
})

describe("add a hymnal", () => {
  it("adds every language in the pack, then shows them in Library > Songs", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "pack_catalogue") return Promise.resolve({ bibles: [], hymnals: [PCG] })
      if (cmd === "add_hymnal")
        return Promise.resolve([hymnal("pcg", "en"), hymnal("pcg-twi", "tw")])
      if (cmd === "list_hymnals")
        return Promise.resolve([hymnal("pcg", "en"), hymnal("pcg-twi", "tw")])
      return Promise.resolve(null)
    })
    await packs.loadList()
    await packs.addHymnal("pcg")
    expect(invoke).toHaveBeenCalledWith("add_hymnal", { id: "pcg" })
    expect(useSongStore.getState().hymnals.map((h) => h.slug)).toEqual(["pcg", "pcg-twi"])
    expect(state().adding).toEqual({})
    expect(handlers.size).toBe(0)
    expect(island.get().notice).toMatchObject({
      title: "Presbyterian Hymnal is ready",
      detail: "Find it in Library > Songs.",
    })
  })

  it("doesn't say ready over the notice that the hymnals didn't load", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "pack_catalogue") return Promise.resolve({ bibles: [], hymnals: [PCG] })
      if (cmd === "add_hymnal") return Promise.resolve([hymnal("pcg", "en")])
      if (cmd === "list_hymnals") return Promise.reject("db locked")
      return Promise.resolve(null)
    })
    await packs.loadList()
    await packs.addHymnal("pcg")
    expect(state().adding).toEqual({})
    expect(island.get().notice?.title).not.toBe("Presbyterian Hymnal is ready")
    expect(island.get().errors[0]).toMatchObject({ title: "The hymnals did not load" })
  })

  it("names the hymnal when it stops", async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "pack_catalogue") return Promise.resolve({ bibles: [], hymnals: [PCG] })
      if (cmd === "add_hymnal") return Promise.reject("Presbyterian Hymnal is already in Hark.")
      return Promise.resolve(null)
    })
    await packs.loadList()
    await packs.addHymnal("pcg")
    expect(state().stopped["hymnal:pcg"]).toBe("Presbyterian Hymnal is already in Hark.")
    expect(island.get().errors[0]).toMatchObject({ title: "Presbyterian Hymnal didn't download" })
  })
})

describe("remove", () => {
  it("reloads the Bibles once it is gone", async () => {
    useBibleStore.setState({ translations: [KJV, ADDED] })
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "list_translations" ? [KJV] : null),
    )
    await packs.remove(ADDED)
    expect(invoke).toHaveBeenCalledWith("remove_bible", { translationId: 1000 })
    expect(useBibleStore.getState().translations).toEqual([KJV])
    expect(state().removing).toBeNull()
  })

  it("takes it off the list when the list of Bibles won't reload", async () => {
    useBibleStore.setState({ translations: [KJV, ADDED] })
    invoke.mockImplementation((cmd: string) =>
      cmd === "list_translations" ? Promise.reject("db locked") : Promise.resolve(null),
    )
    vi.spyOn(console, "error").mockImplementation(() => {})
    await packs.remove(ADDED)
    expect(useBibleStore.getState().translations).toEqual([KJV])
  })

  it("says why when Hark won't remove it", async () => {
    invoke.mockRejectedValueOnce("This Bible is in use. Choose another one first, then remove it.")
    await packs.remove(ADDED)
    expect(island.get().errors[0]).toMatchObject({
      tone: "error",
      title: "BSB wasn't removed",
      detail: "This Bible is in use. Choose another one first, then remove it.",
    })
    expect(state().removing).toBeNull()
  })
})

it("writes sizes and languages for people", () => {
  expect(packSize(1_334_000)).toBe("1.3 MB")
  expect(languageName("de")).toBe("German")
  expect(languageName("tw")).toBe("Twi")
  expect(languageName("not a code")).toBe("not a code")
})

it("knows which hymnals came from a pack", () => {
  expect(fromPack("pcg", "pcg")).toBe(true)
  expect(fromPack("pcg-twi", "pcg")).toBe(true)
  expect(fromPack("pcgx", "pcg")).toBe(false)
  expect(fromPack("sda", "pcg")).toBe(false)
})
