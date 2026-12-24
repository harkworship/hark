// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))

import { Finder } from "@/components/search/finder"
import { BiblePicker } from "@/components/search/bible-picker"
import { answer } from "@/search/fixtures"
import { search } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { startBookNames } from "./book-names"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(() => {
  search.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  stop()
  act(() => root.unmount())
  host.remove()
  useBibleStore.setState({ activeTranslationId: 1, selectedVerse: null })
})

/** Hark starts, or moves to another Bible, and a moment passes. */
const aMoment = () => act(async () => {})
const field = () => document.querySelector("input")

describe("the active Bible's book names, read ahead", () => {
  it("open Search with its field there for the first letter typed", async () => {
    useBibleStore.setState({ activeTranslationId: 31 })
    act(() => root.render(<Finder />))
    stop = startBookNames()
    await aMoment()
    act(() => search.openFinder())
    expect(document.activeElement).toBe(field())
    expect(field()).not.toBeNull()
  })

  it("open the Bible picker with its field there", async () => {
    useBibleStore.setState({ activeTranslationId: 32 })
    act(() => root.render(<BiblePicker />))
    stop = startBookNames()
    await aMoment()
    act(() => search.openPicker(""))
    expect(document.activeElement).toBe(field())
    expect(field()).not.toBeNull()
  })

  it("follow a Bible switch, and only a switch", async () => {
    useBibleStore.setState({ activeTranslationId: 33 })
    stop = startBookNames()
    useBibleStore.setState({ selectedVerse: null })
    useBibleStore.setState({ activeTranslationId: 34 })
    await aMoment()
    const asked = invoke.mock.calls.filter(([cmd]) => cmd === "list_books").map(([, args]) => args)
    expect(asked).toEqual([{ translationId: 33 }, { translationId: 34 }])
  })
})
