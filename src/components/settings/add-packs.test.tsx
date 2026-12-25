// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { packs, usePacks } from "@/engine/packs"
import { useBibleStore, type BibleState } from "@/stores/bible-store"
import { useSongStore } from "@/stores/song-store"
import { AddHymnalRows, AddPackTiles } from "./add-packs"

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
const hymnal = (slug: string, language: string) => ({
  slug,
  name: slug,
  language,
  family: "pcg",
  builtin: false,
  sortOrder: 2,
  songCount: 850,
})
const OFFLINE = "Hark couldn't reach the internet. Check the connection and try again."

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))
const rows = () =>
  [...document.querySelectorAll('[aria-label="Hymnals you can add"] li')].map(
    (li) => li.textContent,
  )

describe("Hymnals you can add", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    invoke.mockReset()
    packs.reset()
    useSongStore.setState({ hymnals: [] })
    useBibleStore.setState({ translations: [] })
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const open = async () => {
    act(() => root.render(<AddHymnalRows />))
    await settle()
  }
  const close = () => act(() => root.render(<></>))

  it("shows a pack again when one of its languages was deleted", async () => {
    invoke.mockResolvedValue({ bibles: [], hymnals: [PCG] })
    useSongStore.setState({ hymnals: [hymnal("pcg", "en"), hymnal("pcg-twi", "tw")] })
    await open()
    expect(rows()).toEqual([])

    act(() => useSongStore.setState({ hymnals: [hymnal("pcg", "en")] }))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toContain("Presbyterian Hymnal")
  })

  it("names each language once when a pack has two hymnals in one language", async () => {
    const twi = {
      ...PCG,
      id: "sda-twi",
      name: "SDA Hymnal (Twi)",
      languages: ["tw", "tw"],
      songs: 690,
    }
    invoke.mockResolvedValue({ bibles: [], hymnals: [twi] })
    await open()
    expect(rows()[0]).toContain("690 hymns · Twi")
    expect(rows()[0]).not.toContain("Twi, Twi")
  })

  it("asks for the list each time it opens, and keeps the one it has when offline", async () => {
    invoke.mockResolvedValueOnce({ bibles: [BSB], hymnals: [] })
    await open()
    close()
    invoke.mockResolvedValueOnce({ bibles: [BSB], hymnals: [PCG] })
    await open()
    expect(rows()).toHaveLength(1)
    close()

    invoke.mockRejectedValueOnce(OFFLINE)
    await open()
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(usePacks.getState().listState).toBe("done")
    expect(rows()).toHaveLength(1)
  })

  const button = (name: string) =>
    [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
    )
  const asked = () => invoke.mock.calls.filter(([cmd]) => cmd === "add_hymnal")

  it("says when every hymnal is on this computer, with no empty list under it", async () => {
    invoke.mockResolvedValue({ bibles: [], hymnals: [PCG] })
    useSongStore.setState({ hymnals: [hymnal("pcg", "en"), hymnal("pcg-twi", "tw")] })
    await open()
    expect(host.textContent).toBe("Every hymnal Hark offers is on this computer.")
    expect(document.querySelector('[aria-label="Hymnals you can add"]')).toBeNull()
  })

  it("says why the list didn't load, and Try again asks for it once more", async () => {
    invoke.mockRejectedValueOnce("The list could not be read.")
    await open()
    expect(host.textContent).toContain("The list of hymnals didn't load")
    expect(host.textContent).toContain("The list could not be read.")
    invoke.mockResolvedValue({ bibles: [], hymnals: [PCG] })
    await act(async () => button("Try again")!.click())
    expect(host.textContent).not.toContain("didn't load")
    expect(rows()).toHaveLength(1)
  })

  it("says why a download stopped, and Try again starts it over", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "add_hymnal"
        ? Promise.reject("The disk is full. Try again.")
        : Promise.resolve({ bibles: [], hymnals: [PCG] }),
    )
    await open()
    await act(async () => button("Add Presbyterian Hymnal, 0.9 MB")!.click())
    expect(rows()[0]).toContain("The disk is full.")
    expect(button("Add Presbyterian Hymnal, 0.9 MB")).toBeUndefined()

    invoke.mockImplementation(() => new Promise(() => {}))
    await act(async () => button("Try again")!.click())
    expect(asked()).toHaveLength(2)
    expect(rows()[0]).toContain("Adding")
    expect(rows()[0]).not.toContain("The disk is full.")
  })

  it("shows how much of a hymnal has arrived, then that it is going in", async () => {
    invoke.mockResolvedValue({ bibles: [], hymnals: [PCG] })
    await open()
    const arrived = (received: number, total: number, stage: "download" | "install") =>
      act(() => usePacks.setState({ adding: { "hymnal:pcg": { received, total, stage } } }))
    const bar = () => document.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow")

    // Until the server has said how big it is, the size in the list stands in.
    arrived(90_000, 0, "download")
    expect(rows()[0]).toContain("Adding · 0.1 of 0.9 MB")
    expect(bar()).toBe("10")
    arrived(500_000, 1_000_000, "download")
    expect(rows()[0]).toContain("Adding · 0.5 of 1.0 MB")
    expect(bar()).toBe("50")
    arrived(1_000_000, 1_000_000, "install")
    expect(rows()[0]).toContain("Adding to Hark…")
    expect(bar()).toBe("100")
  })

  it("names the one kind setup has nothing left of", async () => {
    const said = () =>
      [...host.querySelectorAll("p")]
        .map((p) => p.textContent)
        .filter((t) => t?.startsWith("Every"))
    const here = [hymnal("pcg", "en"), hymnal("pcg-twi", "tw")]
    invoke.mockResolvedValue({ bibles: [BSB], hymnals: [PCG] })
    act(() => root.render(<AddPackTiles />))
    await settle()
    expect(said()).toEqual([])
    act(() => useSongStore.setState({ hymnals: here }))
    expect(said()).toEqual(["Every hymnal Hark offers is on this computer."])
    const bible = { id: 9, abbreviation: "BSB" }
    act(() => useBibleStore.setState({ translations: [bible] as BibleState["translations"] }))
    expect(said()).toEqual(["Every Bible and hymnal Hark offers is on this computer."])
    act(() => useSongStore.setState({ hymnals: [] }))
    expect(said()).toEqual(["Every Bible Hark offers is on this computer."])
  })
})
