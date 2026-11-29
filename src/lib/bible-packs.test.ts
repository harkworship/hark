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
import { biblePacks, languageName, packSize, useBiblePacks } from "./bible-packs"

const BSB = {
  abbreviation: "BSB",
  title: "Berean Standard Bible",
  language: "en",
  license: "Public domain",
  bytes: 1_300_000,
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

const state = () => useBiblePacks.getState()
const progress = (abbreviation: string, received: number, stage = "download") =>
  handlers.forEach((h) => h({ payload: { abbreviation, received, total: BSB.bytes, stage } }))

beforeEach(() => {
  invoke.mockReset()
  handlers.clear()
  biblePacks.reset()
  island.reset()
  useBibleStore.setState({ translations: [KJV], activeTranslationId: 1 })
})

describe("the list", () => {
  it("loads once for callers that ask together", async () => {
    invoke.mockResolvedValue([BSB])
    await Promise.all([biblePacks.loadList(), biblePacks.loadList()])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(state()).toMatchObject({ list: [BSB], listState: "done", listError: null })
  })

  it("says offline when the internet is out, and other failures with their reason", async () => {
    invoke.mockRejectedValueOnce(
      "Hark couldn't reach the internet. Check the connection and try again.",
    )
    await biblePacks.loadList()
    expect(state()).toMatchObject({ listState: "offline", listError: null })

    invoke.mockRejectedValueOnce("Update Hark to see the Bibles you can add.")
    await biblePacks.loadList()
    expect(state()).toMatchObject({
      listState: "failed",
      listError: "Update Hark to see the Bibles you can add.",
    })

    invoke.mockResolvedValueOnce([BSB])
    await biblePacks.loadList()
    expect(state()).toMatchObject({ listState: "done", listError: null })
  })
})

describe("add", () => {
  it("shows progress, then the new Bible among the installed ones", async () => {
    let finish!: (t: unknown) => void
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "add_bible") return new Promise((r) => (finish = r))
      if (cmd === "list_translations") return Promise.resolve([KJV, ADDED])
      return Promise.resolve(null)
    })
    const done = biblePacks.add("BSB")
    expect(state().adding.BSB).toEqual({ received: 0, total: 0, stage: "download" })
    await Promise.resolve()
    progress("BSB", 650_000)
    progress("ASV", 10)
    expect(state().adding.BSB).toMatchObject({ received: 650_000, total: BSB.bytes })
    expect(state().adding.ASV).toBeUndefined()
    progress("BSB", BSB.bytes, "install")
    expect(state().adding.BSB?.stage).toBe("install")

    finish(ADDED)
    await done
    expect(state().adding).toEqual({})
    expect(useBibleStore.getState().translations.map((t) => t.abbreviation)).toEqual(["KJV", "BSB"])
    expect(handlers.size).toBe(0)
    expect(island.get().notice?.title).toBe("BSB is ready")
  })

  it("starts once while one is running", async () => {
    invoke.mockReturnValue(new Promise(() => {}))
    void biblePacks.add("BSB")
    void biblePacks.add("BSB")
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "add_bible")).toHaveLength(1)
  })

  it("keeps why it stopped, says so, and clears it on Try again", async () => {
    invoke.mockRejectedValueOnce("The connection dropped. Try again.")
    await biblePacks.add("BSB")
    expect(state().adding).toEqual({})
    expect(state().stopped.BSB).toContain("connection dropped")
    expect(island.get().errors[0]).toMatchObject({ tone: "error", title: "BSB didn't download" })

    invoke.mockReturnValue(new Promise(() => {}))
    void biblePacks.add("BSB")
    expect(state().stopped.BSB).toBeUndefined()
    expect(state().adding.BSB).toBeDefined()
  })
})

describe("remove", () => {
  it("reloads the Bibles once it is gone", async () => {
    useBibleStore.setState({ translations: [KJV, ADDED] })
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "list_translations" ? [KJV] : null),
    )
    await biblePacks.remove(ADDED)
    expect(invoke).toHaveBeenCalledWith("remove_bible", { translationId: 1000 })
    expect(useBibleStore.getState().translations).toEqual([KJV])
    expect(state().removing).toBeNull()
  })

  it("says why when Hark won't remove it", async () => {
    invoke.mockRejectedValueOnce("This Bible is in use. Choose another one first, then remove it.")
    await biblePacks.remove(ADDED)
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
  expect(languageName("not a code")).toBe("not a code")
})
