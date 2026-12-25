// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { answer } from "@/search/fixtures"
import { search } from "@/search/store"
import { press } from "@/test/keys"
import { useBibleStore } from "@/stores/bible-store"
import { BiblePicker } from "./bible-picker"
import { Finder } from "./finder"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(async () => {
  search.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
  useBibleStore.setState({
    activeTranslationId: 1,
    translations: [
      {
        id: 1,
        abbreviation: "KJV",
        title: "King James",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
        built_in: true,
      },
    ],
  })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() =>
    root.render(
      <>
        <Finder />
        <BiblePicker />
      </>,
    ),
  )
})

afterEach(() => {
  act(() => search.close())
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => {})
}

const field = () => document.querySelector<HTMLInputElement>('[aria-label="Reference"]')!
const chosen = () =>
  [...document.querySelectorAll('#picker-grid [role="option"][aria-selected="true"]')].map(
    (t) => t.querySelector("span")?.textContent ?? t.textContent,
  )

/** Type into the focused field a key at a time, over whatever is selected, as the webview does. */
async function keys(text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  for (const key of text) {
    const input = document.activeElement as HTMLInputElement
    const { value, selectionStart: from, selectionEnd: to } = input
    await act(async () => {
      set.call(input, value.slice(0, from!) + key + value.slice(to!))
      input.setSelectionRange(from! + 1, from! + 1)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await settle()
  }
}

async function enter() {
  await act(async () => void press(document.activeElement!, "Enter"))
  await settle()
}

/** The ways an operator lands on John 3 before saying which verse. */
const WAYS: Record<string, () => Promise<void>> = {
  "Enter in the finder": async () => {
    await act(async () => search.openFinder())
    await settle()
    await keys("john 3")
    await enter()
  },
  "Enter in the picker": async () => {
    await act(async () => search.openPicker())
    await settle()
    await keys("john 3")
    await enter()
  },
  "a chapter tile": async () => {
    await act(async () => search.openPicker("John "))
    await settle()
    const tile = document.querySelectorAll<HTMLElement>('#picker-grid [role="option"]')[2]!
    await act(async () => tile.click())
    await settle()
  },
}

describe("the tiles follow the field", () => {
  /** The tiles brought into view, in order, by the number on them. */
  let shown: (string | null)[]
  beforeEach(() => {
    shown = []
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      shown.push(this.textContent)
    })
  })

  it("brings a typed verse into view", async () => {
    await act(async () => search.openPicker())
    await settle()
    await keys("john 3:16")
    expect(chosen()).toEqual(["16"])
    expect(shown.at(-1)).toBe("16")
  })

  it("brings the verse into view when the picker opens on it", async () => {
    await act(async () => search.openPicker("John 3:16"))
    await settle()
    expect(shown.at(-1)).toBe("16")
  })

  it("brings the chapter back into view on the way back from its verses", async () => {
    await act(async () => search.openPicker("John 3:16"))
    await settle()
    const back = [...document.querySelectorAll("button")].find((b) => b.textContent === "Chapters")!
    await act(async () => back.click())
    await settle()
    expect(chosen()).toEqual(["3"])
    expect(shown.at(-1)).toBe("3")
  })
})

describe.each(Object.keys(WAYS))("typing after %s picks the chapter", (way) => {
  beforeEach(async () => {
    await WAYS[way]!()
    expect(search.get().open).toBe("picker")
    expect(document.activeElement).toBe(field())
  })

  it.each([
    [":1-2", ["1", "2"]],
    ["1-2", ["1", "2"]],
    ["1 to 3", ["1", "2", "3"]],
    ["1 through 2", ["1", "2"]],
    ["v 3", ["3"]],
    ["verse 3", ["3"]],
    [" 5", ["5"]],
    [".5", ["5"]],
    ["16", ["16"]],
  ])("takes %j as its verses", async (typed, verses) => {
    await keys(typed)
    expect(field().value).toMatch(/^John 3\b/)
    expect(chosen()).toEqual(verses)
  })

  it.each([
    ["exodus 2:4", "exodus 2:4", ["4"]],
    ["1 cor 13:4", "1 cor 13:4", ["4"]],
    ["2cor 1:2", "2cor 1:2", ["2"]],
  ])("takes %j as another place", async (typed, value, verses) => {
    await keys(typed)
    expect(field().value).toBe(value)
    expect(chosen()).toEqual(verses)
  })
})

it("leaves a change further back in the field as an edit", async () => {
  await WAYS["Enter in the picker"]!()
  const input = field()
  // Backspace on the book's name, to write another in its place.
  input.setSelectionRange(0, 4)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await act(async () => {
    set.call(input, " 3:")
    input.setSelectionRange(0, 0)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  expect(field().value).toBe(" 3:")
})
