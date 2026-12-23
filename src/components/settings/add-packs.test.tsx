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
import { useSongStore } from "@/stores/song-store"
import { AddHymnalRows } from "./add-packs"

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
})
