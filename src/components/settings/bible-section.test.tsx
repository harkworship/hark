// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** The picker's reply waits until the test releases it. */
const reply = { release: () => {} }
const LISTED = {
  bibles: [
    {
      abbreviation: "BSB",
      title: "Berean Standard Bible",
      language: "en",
      license: "Public domain",
      bytes: 1_300_000,
    },
    { abbreviation: "ESV", title: "English Standard", language: "en", license: "", bytes: 1 },
  ],
  hymnals: [],
}
/** What the list of Bibles to add answers, and what Hark was asked. */
const packs = {
  list: (): Promise<unknown> => Promise.resolve(LISTED),
  calls: [] as [string, unknown][],
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { translationId: number }) => {
    packs.calls.push([cmd, args])
    if (cmd === "pack_catalogue") return packs.list()
    if (cmd === "add_bible") return new Promise(() => {})
    if (cmd === "list_translations") {
      return Promise.resolve([
        { id: 1, abbreviation: "KJV", title: "King James", language: "en" },
        { id: 2, abbreviation: "NIV", title: "New International", language: "en" },
        { id: 3, abbreviation: "ESV", title: "English Standard", language: "en" },
      ])
    }
    if (cmd === "get_active_translation") return Promise.resolve(1)
    if (cmd === "set_active_translation") {
      return new Promise((resolve) => {
        reply.release = () => resolve({ translation_id: args!.translationId, revision: 1 })
      })
    }
    return Promise.resolve(null)
  },
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { packs as packStore, usePacks } from "@/engine/packs"
import { useBibleStore } from "@/stores/bible-store"
import { BibleSection } from "./bible-section"

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

describe("Settings Bible version", () => {
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    Element.prototype.hasPointerCapture = () => false
    useBibleStore.setState({
      translations: ["KJV", "NIV", "ESV"].map((abbreviation, i) => ({
        id: i + 1,
        abbreviation,
        title: abbreviation,
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
        built_in: abbreviation !== "ESV",
      })),
      activeTranslationId: 1,
      translationRevision: 0,
    })
    packStore.reset()
    packs.list = () => Promise.resolve(LISTED)
    packs.calls = []
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<BibleSection />))
    await settle()
  })

  afterEach(() => act(() => root.unmount()))

  const inUse = () =>
    [...document.querySelectorAll("li")].find((li) => li.textContent?.includes("In use"))

  it("shows the voice switch that came after a slower pick", async () => {
    expect(inUse()?.textContent).toContain("KJV")
    const use = document.querySelector<HTMLElement>('[aria-label="Use NIV"]')!
    act(() => use.click())
    await settle()

    // A voice command switches to ESV while the pick's reply is still out.
    act(() => useBibleStore.getState().followTranslation({ translation_id: 3, revision: 2 }))
    await settle()
    reply.release()
    await settle()

    expect(useBibleStore.getState().activeTranslationId).toBe(3)
    expect(inUse()?.textContent).toContain("ESV")
  })

  const button = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)

  it("offers Remove only on an added Bible that isn't in use", () => {
    expect(button("Remove ESV")).not.toBeNull()
    expect(button("Remove NIV")).toBeNull()
    expect(button("Remove KJV")).toBeNull()
  })

  const answer = (name: string) =>
    [...document.querySelectorAll('[role="alertdialog"] button')].find(
      (b): b is HTMLElement => b.textContent === name,
    )!

  it("asks before a downloaded Bible goes, since getting it back needs the internet", async () => {
    const removed = () => packs.calls.filter(([cmd]) => cmd === "remove_bible")
    await act(async () => button("Remove ESV")!.click())
    const ask = document.querySelector('[role="alertdialog"]')!
    expect(ask.textContent).toContain("Remove ESV from this computer?")
    expect(ask.textContent).toContain("needs the internet")
    expect(document.activeElement).toBe(answer("Keep it"))

    await act(async () => answer("Keep it").click())
    await settle()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.activeElement).toBe(button("Remove ESV"))
    expect(removed()).toEqual([])

    await act(async () => button("Remove ESV")!.click())
    // A double click on the bin can land its second press on the question.
    const second = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 })
    await act(async () => void answer("Remove").dispatchEvent(second))
    expect(removed()).toEqual([])
    await act(async () => answer("Remove").click())
    await settle()
    expect(removed()).toEqual([["remove_bible", { translationId: 3 }]])
  })

  it("lists the Bibles not here yet, and adds one with a press", async () => {
    const rows = document.querySelector('[aria-label="Bibles you can add"]')!
    expect(rows.textContent).toContain("Berean Standard Bible")
    expect(rows.textContent).toContain("BSB · English · Public domain")
    // ESV is already here.
    expect(rows.textContent).not.toContain("English Standard")

    act(() => button("Add Berean Standard Bible, 1.3 MB")!.click())
    await settle()
    expect(packs.calls).toContainEqual(["add_bible", { abbreviation: "BSB" }])
    expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-label")).toBe(
      "Berean Standard Bible download",
    )
  })

  it("says the computer is offline instead of an empty list", async () => {
    act(() => root.unmount())
    packStore.reset()
    packs.list = () =>
      Promise.reject("Hark couldn't reach the internet. Check the connection and try again.")
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<BibleSection />))
    await settle()
    expect(usePacks.getState().listState).toBe("offline")
    expect(document.querySelector('[data-slot="packs-problem"]')?.textContent).toContain(
      "This computer is offline",
    )
    expect(document.querySelector('[aria-label="Bibles you can add"]')).toBeNull()
  })
})
