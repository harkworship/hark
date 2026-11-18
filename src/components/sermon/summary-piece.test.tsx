// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

const { sermon } = vi.hoisted(() => ({
  sermon: { toggle: vi.fn(), refresh: vi.fn(), present: vi.fn(), exportSummary: vi.fn() },
}))
vi.mock("@/engine/sermon", () => ({ sermon, wordCount: (t: string) => t.split(" ").length }))

import { island } from "@/engine/island"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { SummaryPiece } from "./summary-piece"

let root: Root
let host: HTMLElement
const store = () => useSermonSummaryStore.getState()

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.clearAllMocks()
  island.reset()
  store().reset()
  useSermonSummaryStore.setState({ enabled: true })
  useTranscriptStore.setState({ isTranscribing: true, segments: [] })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<SummaryPiece />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  )
const points = () => [...host.querySelectorAll("ol li p")].map((p) => p.textContent)

function type(el: HTMLTextAreaElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
  act(() => {
    set.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function land(paragraphs: string[]) {
  act(() => store().applyResult(paragraphs.join("\n\n"), paragraphs, 200, Date.now()))
}

describe("SummaryPiece", () => {
  it("offers to turn Sermon on when it is off", () => {
    act(() => useSermonSummaryStore.setState({ enabled: false }))
    expect(host.textContent).toContain("Sermon is off")
    act(() => button("Turn on Sermon")!.click())
    expect(sermon.toggle).toHaveBeenCalled()
  })

  it("tells the operator when the first points come", () => {
    expect(host.textContent).toContain("Listening · 0 words heard")
    expect(host.textContent).toContain("The first points come after about 150 words.")
    expect(button("Send to Preview")!.hasAttribute("disabled")).toBe(true)
    expect(button("Save summary")!.hasAttribute("disabled")).toBe(true)
  })

  it("lists the points and wires the footer buttons", () => {
    land(["Grace comes first.", "Then we answer it."])
    expect(points()).toEqual(["Grace comes first.", "Then we answer it."])
    expect(host.textContent).toContain("2 points are ready to send.")

    act(() => button("Send 2 points to Preview")!.click())
    act(() => button("Save summary")!.click())
    expect(sermon.present).toHaveBeenCalledTimes(1)
    expect(sermon.exportSummary).toHaveBeenCalledTimes(1)
  })

  it("edits a point in place and marks it as the operator's", () => {
    land(["Grace comes first.", "Then we answer it."])
    act(() => button("Edit point 2")!.click())
    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    expect(document.activeElement).toBe(field)
    type(field, "We answer with our lives.")
    act(() => button("Save")!.click())

    expect(store().paragraphs[1]).toBe("We answer with our lives.")
    expect(host.querySelector("textarea")).toBeNull()
    expect(host.textContent).toContain("Your wording")
  })

  it("holds the other points still while one is being edited", () => {
    land(["One.", "Two."])
    act(() => button("Edit point 2")!.click())
    expect(button("Drop point 1")!.hasAttribute("disabled")).toBe(true)
    expect(button("Edit point 1")!.hasAttribute("disabled")).toBe(true)
  })

  it("cancels an edit with Escape", () => {
    land(["Grace comes first."])
    act(() => button("Edit point 1")!.click())
    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    type(field, "Something else")
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(host.querySelector("textarea")).toBeNull()
    expect(store().paragraphs).toEqual(["Grace comes first."])
  })

  it("keeps what was typed when a rewrite lands, and saves it on the second try", () => {
    land(["Grace comes first."])
    act(() => button("Edit point 1")!.click())
    type(host.querySelector("textarea")!, "Grace, always first.")
    land(["Grace comes first, the preacher says."])
    act(() => button("Save")!.click())

    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    expect(field.value).toBe("Grace, always first.")
    expect(host.textContent).toContain("Hark rewrote this point while you typed.")

    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual(["Grace, always first."])
    expect(store().mine).toEqual([{ replaced: "Grace comes first, the preacher says." }])
  })

  it("follows the point being edited when a rewrite adds one above it", () => {
    land(["Grace comes first.", "Love follows faith."])
    act(() => button("Edit point 2")!.click())
    type(host.querySelector("textarea")!, "Love is how faith shows.")
    land(["Grace comes first.", "Prayer keeps us close.", "Love follows faith."])
    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual([
      "Grace comes first.",
      "Prayer keeps us close.",
      "Love is how faith shows.",
    ])
  })

  it("moves the editor with its point when a rewrite adds one above and rewords it", () => {
    land(["Grace comes first.", "Love follows faith."])
    act(() => button("Edit point 2")!.click())
    type(host.querySelector("textarea")!, "Love is how faith shows.")
    land(["Grace comes first.", "Prayer keeps us close.", "Love follows faith, always."])
    act(() => button("Save")!.click())

    // The editor is on point 3 now, with what was typed, and point 2 is untouched.
    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    expect(field.getAttribute("aria-label")).toBe("Point 3")
    expect(field.value).toBe("Love is how faith shows.")
    expect(store().paragraphs[1]).toBe("Prayer keeps us close.")

    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual([
      "Grace comes first.",
      "Prayer keeps us close.",
      "Love is how faith shows.",
    ])
  })

  it("drops a point with Undo in the island", () => {
    land(["One.", "Two."])
    act(() => button("Drop point 1")!.click())
    expect(points()).toEqual(["Two."])
    const notice = island.get().notice!
    expect(notice.title).toBe("Point dropped")
    act(() => notice.action!.run())
    expect(points()).toEqual(["One.", "Two."])
  })

  it("keeps the editor open when a rewrite takes its point away, and adds the words on Save", () => {
    land(["One.", "Two.", "Three."])
    act(() => button("Edit point 3")!.click())
    type(host.querySelector("textarea")!, "Three, in my words.")
    land(["One.", "Two."])

    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    expect(field.value).toBe("Three, in my words.")
    expect(host.textContent).toContain("this point is gone")
    expect(button("Cancel")).toBeDefined()

    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual(["One.", "Two.", "Three, in my words."])
    expect(document.activeElement).toBe(button("Edit point 3"))
  })

  it("keeps the editor open when listening starts again and clears the points", () => {
    land(["One."])
    act(() => button("Edit point 1")!.click())
    type(host.querySelector("textarea")!, "Mine.")
    act(() => store().reset())

    expect(host.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Mine.")
    act(() => button("Cancel")!.click())
    expect(host.querySelector("textarea")).toBeNull()
    expect(document.activeElement?.textContent).toBe("Sermon summary")
  })

  it("puts focus back on the point after Save or Escape, never on the page", () => {
    land(["One.", "Two."])
    act(() => button("Edit point 2")!.click())
    type(host.querySelector("textarea")!, "Two, reworded.")
    act(() => button("Save")!.click())
    expect(document.activeElement).toBe(button("Edit point 2"))

    act(() => button("Edit point 1")!.click())
    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(document.activeElement).toBe(button("Edit point 1"))
  })

  it("moves focus to a neighbour after a drop, or to the heading when none are left", () => {
    land(["One.", "Two."])
    act(() => button("Drop point 2")!.focus())
    act(() => button("Drop point 2")!.click())
    expect(document.activeElement).toBe(button("Edit point 1"))

    act(() => button("Drop point 1")!.click())
    expect(document.activeElement?.textContent).toBe("Sermon summary")
  })

  it("shows a failed rewrite in amber with a way to try again", () => {
    land(["One."])
    act(() => store().setError("timeout"))
    expect(host.textContent).toContain("Couldn't rewrite just now. Your points are unchanged.")
    expect(points()).toEqual(["One."])
    act(() => button("Try again")!.click())
    expect(sermon.refresh).toHaveBeenCalled()
  })

  // jsdom has no layout, so this checks the parts that make a short card
  // scroll as a whole. The sizes were measured in Chrome by hand.
  it("scrolls the whole card when it is short, so every action stays reachable", () => {
    land(["One.", "Two.", "Three."])
    const card = host.querySelector("[data-slot=summary-piece]")!
    const body = card.querySelector("[data-part=body]")!
    const list = body.querySelector("[data-part=points]")!
    const short = "[@container(height<20rem)]:"
    expect(card.className).toContain("[container-type:size]")
    expect(card.className).toContain("overflow-hidden")
    expect(body.parentElement).toBe(card)
    expect(body.className).toContain(`${short}overflow-y-auto`)
    expect(list.className).toContain("overflow-y-auto")
    expect(list.className).toContain(`${short}overflow-visible`)
    expect(list.className).toContain(`${short}flex-none`)
    // The heading and every footer action sit inside the part that scrolls.
    expect(body.contains(card.querySelector("h2"))).toBe(true)
    for (const label of ["Rewrite now", "Save summary", "Send 3 points to Preview"]) {
      expect(body.contains(button(label)!)).toBe(true)
    }
  })
})
