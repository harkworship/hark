// @vitest-environment jsdom
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

const { sermon } = vi.hoisted(() => ({
  sermon: {
    toggle: vi.fn(),
    refresh: vi.fn(),
    exportSummary: vi.fn(),
    saveEarlier: vi.fn(),
    dismissEarlier: vi.fn(),
  },
}))
vi.mock("@/engine/sermon", () => ({ sermon, wordCount: (t: string) => t.split(" ").length }))

// Counts the piece's renders. The hook itself runs as it is.
const { renders } = vi.hoisted(() => ({ renders: { count: 0 } }))
vi.mock("@/hooks/use-sermon-summary", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/use-sermon-summary")>()
  return {
    ...real,
    useSermonSummary: () => {
      renders.count++
      return real.useSermonSummary()
    },
  }
})

import { island } from "@/engine/island"
import { startSummaryDeck, summaryDeck, useSummaryDeck } from "@/engine/summary-deck"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { startKeymap } from "@/engine/keymap"
import { useCloudStore } from "@/stores/cloud-store"
import { scheduleActions } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { SummaryPiece } from "./summary-piece"

let root: Root
let host: HTMLElement
/** Render inside StrictMode, as main.tsx does in development. */
let strict = false
const store = () => useSermonSummaryStore.getState()

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.clearAllMocks()
  island.reset()
  store().reset()
  useCloudStore.setState({ phase: "unknown", email: null, signInError: null })
  useSermonSummaryStore.setState({ enabled: true, editing: null, editorText: null, earlier: [] })
  useTranscriptStore.setState({ isTranscribing: true, segments: [] })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() =>
    root.render(
      strict ? (
        <StrictMode>
          <SummaryPiece />
        </StrictMode>
      ) : (
        <SummaryPiece />
      ),
    ),
  )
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

// StrictMode lets go of each ref and sets it again on mount. A production
// build does not, so every test runs both ways.
describe.each([
  ["SummaryPiece", false],
  ["SummaryPiece under StrictMode", true],
])("%s", (_, mode) => {
  beforeAll(() => void (strict = mode))
  it("offers to turn Sermon on when it is off", () => {
    act(() => useSermonSummaryStore.setState({ enabled: false }))
    expect(host.textContent).toContain("Sermon is off")
    act(() => button("Turn on Sermon")!.click())
    expect(sermon.toggle).toHaveBeenCalled()
  })

  it("keeps the footer in a short card with Sermon off once words are heard", () => {
    const footer = () => host.querySelector("[data-part=hint]")!.parentElement!
    act(() => useSermonSummaryStore.setState({ enabled: false }))
    expect(footer().className).toContain("[@container(height<320px)]:hidden")
    act(() => useTranscriptStore.setState({ segments: [{ text: "grace and peace" }] as never }))
    expect(footer().className).not.toContain("[@container(height<320px)]:hidden")
    expect(button("Rewrite now")!.disabled).toBe(false)
  })

  it("says so, with a Sign in button, instead of claiming to listen when signed out", () => {
    act(() => useCloudStore.setState({ phase: "signedOut" }))
    expect(host.textContent).toContain("needs a free Hark Cloud account")
    expect(host.textContent).toContain("Signed out of Hark Cloud")
    expect(host.textContent).not.toContain("Listening")
    // Points can't come before the sign-in, so nothing promises or offers them.
    expect(host.textContent).not.toContain("150 words")
    expect(host.textContent).toContain("Sign in and the points show here as the preacher speaks.")
    act(() => useTranscriptStore.setState({ segments: [{ text: "grace and peace" }] as never }))
    expect(button("Rewrite now")!.disabled).toBe(true)
    act(() => button("Sign in")!.click())
    expect(useCloudStore.getState().phase).toBe("signingIn")
    expect(host.textContent).toContain("Finish signing in in your browser")
    expect(button("Sign in")).toBeUndefined()
  })

  it("says nothing about Hark Cloud when signed in, or when Sermon is off", () => {
    act(() => useCloudStore.setState({ phase: "signedIn" }))
    expect(host.textContent).not.toContain("Hark Cloud")
    act(() => {
      useCloudStore.setState({ phase: "signedOut" })
      useSermonSummaryStore.setState({ enabled: false })
    })
    expect(host.textContent).not.toContain("needs a free Hark Cloud account")
  })

  it("shows the sermon's title above its points", () => {
    expect(host.querySelector("[data-part=title]")).toBeNull()
    act(() => store().applyResult("One.", ["One."], 200, Date.now(), "Grace alone"))
    expect(host.querySelector("[data-part=title]")?.textContent).toBe("Grace alone")
    expect(points()).toEqual(["One."])
  })

  it("says the summary has stopped once Hark Cloud has capped it", () => {
    act(() => store().setCapped(true))
    expect(host.textContent).toContain("Summary stopped for this sermon")
  })

  it("tells the operator when the first points come", () => {
    expect(host.textContent).toContain("Listening · 0 words heard")
    expect(host.textContent).toContain("The first points come after about 150 words.")
    expect(button("Add to schedule")!.hasAttribute("disabled")).toBe(true)
    expect(button("Save summary")!.hasAttribute("disabled")).toBe(true)
  })

  it("counts only the words of this sermon, without what was heard while Sermon was off", () => {
    act(() => {
      useTranscriptStore.setState({
        segments: [{ text: "one two" }, { text: "coffee in the hall" }, { text: "three" }] as never,
      })
    })
    expect(host.textContent).toContain("Listening · 7 words heard")
    act(() => store().skip(1, 2))
    expect(host.textContent).toContain("Listening · 3 words heard")
  })

  it("lists the points and wires the footer buttons", () => {
    const add = vi.spyOn(summaryDeck, "add").mockReturnValue(true)
    land(["Grace comes first.", "Then we answer it."])
    expect(points()).toEqual(["Grace comes first.", "Then we answer it."])
    expect(host.textContent).toContain("2 points. Add to schedule makes a deck.")

    act(() => button("Add to schedule")!.click())
    act(() => button("Save summary")!.click())
    expect(add).toHaveBeenCalledTimes(1)
    add.mockRestore()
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
    // The wording a second Save replaces is in sight.
    expect(host.querySelector("[data-part=replacing]")?.textContent).toBe(
      "Grace comes first, the preacher says.",
    )

    act(() => button("Replace point")!.click())
    expect(store().paragraphs).toEqual(["Grace, always first."])
    expect(store().mine).toEqual([{ replaced: "Grace comes first, the preacher says." }])
  })

  it("shows a reworded point's new wording as soon as the rewrite lands", () => {
    land(["Grace comes first."])
    act(() => button("Edit point 1")!.click())
    type(host.querySelector("textarea")!, "Grace, always first.")
    land(["Grace comes first, the preacher says."])

    // Before any Save, the editor says the point changed and shows how it reads.
    expect(host.textContent).toContain("Hark rewrote this point while you typed.")
    expect(host.querySelector("[data-part=replacing]")?.textContent).toBe(
      "Grace comes first, the preacher says.",
    )
    // The first Save still does not replace it.
    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual(["Grace comes first, the preacher says."])
    expect(button("Replace point")).toBeDefined()
  })

  it("moves focus to the new wording after the first Save, and names the action Replace point", () => {
    land(["Grace comes first."])
    act(() => button("Edit point 1")!.click())
    type(host.querySelector("textarea")!, "Grace, always first.")
    land(["Grace comes first, the preacher says."])
    act(() => button("Save")!.click())

    // Focus is on the confirmation, whose name holds the note and the new wording.
    const confirm = host.querySelector<HTMLElement>("[data-part=confirm]")!
    expect(document.activeElement).toBe(confirm)
    const name = confirm
      .getAttribute("aria-labelledby")!
      .split(" ")
      .map((id) => document.getElementById(id)!.textContent)
      .join(" ")
    expect(name).toBe(
      "Hark rewrote this point while you typed. Replace it with your wording? It now reads: Grace comes first, the preacher says.",
    )
    // The action says what it does and is described by the wording it replaces.
    const replace = button("Replace point")!
    expect(button("Save")).toBeUndefined()
    expect(document.getElementById(replace.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Grace comes first, the preacher says.",
    )
  })

  it("asks again when a second rewrite rewords the point after the first Save", () => {
    land(["Grace comes first."])
    act(() => button("Edit point 1")!.click())
    type(host.querySelector("textarea")!, "Grace, always first.")
    land(["Grace comes first, the preacher says."])
    act(() => button("Save")!.click())
    expect(button("Replace point")).toBeDefined()
    // Another rewrite lands before the operator replaces it.
    land(["Grace comes first, the preacher says again."])
    expect(button("Replace point")).toBeUndefined()
    const note = host.querySelector("[data-part=confirm]")!.textContent
    expect(note).toContain("It now reads:")
    expect(note).not.toContain("Replace it with your wording?")
    expect(note).toContain("Grace comes first, the preacher says again.")
    // Save asks once more and replaces nothing.
    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual(["Grace comes first, the preacher says again."])
    act(() => button("Replace point")!.click())
    expect(store().paragraphs).toEqual(["Grace, always first."])
  })

  it("opens the editor on the copy of a repeated point that was picked", () => {
    land(["Grace.", "Faith.", "Grace."])
    act(() => button("Edit point 3")!.click())
    expect(host.querySelector("textarea")!.getAttribute("aria-label")).toBe("Point 3")
    type(host.querySelector("textarea")!, "Grace, again.")
    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual(["Grace.", "Faith.", "Grace, again."])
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

    act(() => button("Replace point")!.click())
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
    expect(notice.title).toBe("Point 1 dropped")
    expect(notice.ms).toBe(8_000)
    act(() => notice.action!.run())
    expect(points()).toEqual(["One.", "Two."])
  })

  it("drops one point for a double click, not the next one too", () => {
    land(["One.", "Two."])
    for (const detail of [1, 2]) {
      const press = new MouseEvent("click", { bubbles: true, detail })
      act(() => void button("Drop point 1")!.dispatchEvent(press))
    }
    expect(points()).toEqual(["Two."])
  })

  it("Undo of a drop brings back the point's id and takes it off the dropped list", () => {
    land(["One.", "Two."])
    const ids = store().ids
    act(() => button("Drop point 1")!.click())
    expect(store().ids).toEqual([ids[1]])
    expect(store().dropped).toEqual(["One."])

    act(() => island.get().notice!.action!.run())
    expect(store().paragraphs).toEqual(["One.", "Two."])
    // One id for each point, the dropped point's own among them.
    expect(store().ids).toHaveLength(store().paragraphs.length)
    expect(store().ids).toEqual(ids)
    // A point put back can come again in the next rewrite.
    expect(store().dropped).toEqual([])
    land(["One.", "Two.", "Three."])
    expect(store().paragraphs).toEqual(["One.", "Two.", "Three."])
    expect(store().ids.slice(0, 2)).toEqual(ids)
  })

  it("keeps Undo of a drop working when a rewrite comes back the same", () => {
    land(["One.", "Two."])
    act(() => button("Drop point 1")!.click())
    const undo = island.get().notice!.action!
    // The next rewrite leaves the dropped point out and changes nothing else.
    land(["Two."])
    act(() => undo.run())
    expect(points()).toEqual(["One.", "Two."])
  })

  it("says when a rewrite lands, in a polite status the status line does not spam", () => {
    const status = host.querySelector("[data-part=announce]")!
    expect(status.getAttribute("role")).toBe("status")
    act(() => store().applyResult("x", ["One.", "Two."], 200, 1_000))
    expect(status.textContent).toBe("Summary updated. 2 points.")
    // Words heard leave it alone.
    act(() => useTranscriptStore.getState().addSegment({ text: "grace" } as never))
    expect(status.textContent).toBe("Summary updated. 2 points.")
    // The same words again would not be read out, so they change.
    act(() => store().applyResult("x", ["Three.", "Four."], 400, 2_000))
    expect(status.textContent).not.toBe("Summary updated. 2 points.")
    expect(status.textContent?.trim()).toBe("Summary updated. 2 points.")
    // A rewrite that changes nothing says so.
    act(() => store().applyResult("x", ["Three.", "Four."], 600, 3_000))
    expect(status.textContent).toBe("Summary checked. No change.")
  })

  it("keeps the editor on its point when a rewrite adds one above, before Save", () => {
    land(["Grace comes first.", "Love follows faith."])
    act(() => button("Edit point 2")!.click())
    type(host.querySelector("textarea")!, "Love is how faith shows.")
    land(["Grace comes first.", "Prayer keeps us close.", "Love follows faith."])

    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    expect(field.getAttribute("aria-label")).toBe("Point 3")
    expect(field.value).toBe("Love is how faith shows.")
    // The new point shows as itself, not under the editor.
    expect(points()).toEqual(["Grace comes first.", "Prayer keeps us close."])

    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual([
      "Grace comes first.",
      "Prayer keeps us close.",
      "Love is how faith shows.",
    ])
  })

  it("keeps the editor open when a rewrite takes its point away, and adds the words on Save", async () => {
    land(["One.", "Two.", "Three."])
    act(() => button("Edit point 3")!.click())
    type(host.querySelector("textarea")!, "Three, in my words.")
    land(["One.", "Two."])

    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    expect(field.value).toBe("Three, in my words.")
    expect(host.textContent).toContain("this point is gone")
    expect(button("Cancel")).toBeDefined()

    await act(async () => button("Save")!.click())
    expect(store().paragraphs).toEqual(["One.", "Two.", "Three, in my words."])
    expect(document.activeElement).toBe(button("Edit point 3"))
  })

  it("does not save a draft into the summary of a sermon that began after it", () => {
    land(["Old point."])
    act(() => button("Edit point 1")!.click())
    type(host.querySelector("textarea")!, "Old point, my words.")
    // A new sermon starts and gets its own first point.
    act(() => store().reset())
    land(["New point."])

    expect(host.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Old point, my words.")
    expect(host.textContent).toContain("this is a new summary")
    expect(button("Save")!.hasAttribute("disabled")).toBe(true)
    const field = host.querySelector("textarea")!
    act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      )
    })
    act(() => field.form!.requestSubmit())
    expect(store().paragraphs).toEqual(["New point."])
  })

  it("renders the points only when they change, not on every word heard", () => {
    land(["One.", "Two."])
    act(() => useTranscriptStore.getState().addSegment({ text: "grace" } as never))
    const before = renders.count
    act(() => useTranscriptStore.getState().addSegment({ text: "and peace" } as never))
    expect(host.textContent).toContain("3 words heard")
    expect(renders.count).toBe(before)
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

  it("puts focus back on the point after Save or Escape, never on the page", async () => {
    land(["One.", "Two."])
    act(() => button("Edit point 2")!.click())
    type(host.querySelector("textarea")!, "Two, reworded.")
    await act(async () => button("Save")!.click())
    expect(document.activeElement).toBe(button("Edit point 2"))

    act(() => button("Edit point 1")!.click())
    const field = host.querySelector<HTMLTextAreaElement>("textarea")!
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(document.activeElement).toBe(button("Edit point 1"))
  })

  it("moves focus to a neighbour after a drop, or to the heading when none are left", () => {
    land(["One.", "Two."])
    act(() => button("Drop point 2")!.focus())
    act(() => button("Drop point 2")!.click())
    expect(document.activeElement).toBe(button("Drop point 1"))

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
    const short = "[@container(height<320px)]:"
    expect(card.className).toContain("[container-type:size]")
    expect(card.className).toContain("overflow-hidden")
    expect(body.parentElement).toBe(card)
    expect(body.className).toContain(`${short}overflow-y-auto`)
    expect(list.className).toContain("overflow-y-auto")
    expect(list.className).toContain(`${short}overflow-visible`)
    expect(list.className).toContain(`${short}flex-none`)
    // The heading and every footer action sit inside the part that scrolls.
    expect(body.contains(card.querySelector("h2"))).toBe(true)
    for (const label of ["Rewrite now", "Save summary", "Add to schedule"]) {
      expect(body.contains(button(label)!)).toBe(true)
    }
  })

  it("ticks the status line without rendering the piece", () => {
    vi.useFakeTimers()
    try {
      land(["One."])
      expect(host.textContent).toContain("Updated 0 s ago")
      const before = renders.count
      act(() => {
        vi.advanceTimersByTime(40_000)
      })
      expect(host.textContent).toContain("Updated 40 s ago")
      act(() => {
        vi.advanceTimersByTime(140_000)
      })
      expect(host.textContent).toContain("Updated 3 min ago")
      expect(renders.count).toBe(before)
    } finally {
      vi.useRealTimers()
    }
  })

  it("offers Bring back dropped points in the piece's menu", () => {
    land(["One."])
    expect(button("Sermon summary options")).toBeDefined()
  })

  describe("with its deck in the schedule", () => {
    let stopDeck: () => void
    beforeEach(() => {
      useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null })
      stopDeck = startSummaryDeck()
    })
    afterEach(() => {
      stopDeck()
      useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null })
      useBroadcastStore.setState({ programSlide: null, previewSlide: null })
    })

    it("swaps Add to schedule for Cue in Preview and says so", () => {
      land(["One.", "Two."])
      expect(button("Cue in Preview")).toBeUndefined()
      act(() => button("Add to schedule")!.click())
      expect(useScheduleStore.getState().items).toHaveLength(1)
      expect(button("Add to schedule")).toBeUndefined()
      expect(button("Cue in Preview")).toBeDefined()
      expect(host.querySelector("[data-part=hint]")!.textContent).toContain(
        "The deck in the schedule updates",
      )
      // Adding does not stage anything.
      expect(useBroadcastStore.getState().previewSlide).toBeNull()
      act(() => button("Cue in Preview")!.click())
      expect(useBroadcastStore.getState().previewSlide).not.toBeNull()
    })

    it("marks the on-air point and the point in Preview with new wording", () => {
      land(["One.", "Two."])
      act(() => button("Add to schedule")!.click())
      const { presentationId, ids } = store()
      const rows = [...host.querySelectorAll("ol > li")]
      const intoView = rows.map((row) => (row.scrollIntoView = vi.fn()))
      act(() => {
        useOutputStore.setState({ outputOpen: true })
        useBroadcastStore.setState({
          programSlide: { id: `${presentationId}-${ids[1]}` } as never,
          previewSlide: { id: `${presentationId}-${ids[0]}` } as never,
        })
        useSummaryDeck.setState({ newWording: `${presentationId}-${ids[0]}` })
      })
      expect(rows[0]!.textContent).toContain("New wording")
      expect(rows[0]!.textContent).not.toContain("On air")
      expect(rows[1]!.textContent).toContain("On air")
      // The list scrolls to the point the room sees, not to the first one.
      expect(intoView.map((scroll) => scroll.mock.calls.length)).toEqual([0, 1])
    })
  })

  describe("with the keyboard", () => {
    let stopKeys: () => void
    let take: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      stopKeys = startKeymap()
      take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    })
    afterEach(() => {
      stopKeys()
      take.mockRestore()
    })

    const key = (el: Element, init: KeyboardEventInit) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
    /** Tab to `el` and press Space, as the webview does: keydown, then click. */
    const tabAndPress = (el: HTMLElement) => {
      key(document.activeElement ?? document.body, { key: "Tab" })
      act(() => el.focus())
      key(el, { code: "Space", key: " " })
      act(() => el.click())
    }
    const press = (init: KeyboardEventInit) => key(document.activeElement ?? document.body, init)
    const space = () => press({ code: "Space", key: " " })

    it("keeps focus and the keys on Drop after a drop, and on the heading after the last", () => {
      land(["One.", "Two.", "Three."])
      tabAndPress(button("Drop point 2")!)
      expect(points()).toEqual(["One.", "Three."])
      expect(document.activeElement).toBe(button("Drop point 2"))
      space()
      expect(take).not.toHaveBeenCalled()

      // Space presses the focused Drop again: the last row goes, and focus
      // moves up to the row that is last now.
      act(() => button("Drop point 2")!.click())
      expect(document.activeElement).toBe(button("Drop point 1"))
      press({ code: "Enter", key: "Enter" })
      expect(take).not.toHaveBeenCalled()

      act(() => button("Drop point 1")!.click())
      expect(document.activeElement?.textContent).toBe("Sermon summary")
      space()
      press({ code: "Enter", key: "Enter" })
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps the keys on Edit after Escape or Ctrl+Enter closes the editor", async () => {
      land(["One.", "Two."])
      tabAndPress(button("Edit point 1")!)
      const field = host.querySelector("textarea")!
      expect(document.activeElement).toBe(field)
      await act(async () => void key(field, { key: "Escape" }))
      expect(document.activeElement).toBe(button("Edit point 1"))
      press({ code: "Enter", key: "Enter" })
      expect(take).not.toHaveBeenCalled()

      // Enter on the focused Edit opens it again. Save with Ctrl+Enter.
      act(() => button("Edit point 1")!.click())
      type(host.querySelector("textarea")!, "One, mine.")
      await act(
        async () => void key(host.querySelector("textarea")!, { key: "Enter", ctrlKey: true }),
      )
      expect(store().paragraphs[0]).toBe("One, mine.")
      expect(document.activeElement).toBe(button("Edit point 1"))
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps the keys on the new wording when Save moves focus there", () => {
      land(["Grace comes first."])
      act(() => button("Edit point 1")!.click())
      type(host.querySelector("textarea")!, "Grace, always first.")
      land(["Grace comes first, the preacher says."])
      tabAndPress(button("Save")!)
      const confirm = host.querySelector("[data-part=confirm]")
      expect(confirm).not.toBeNull()
      expect(document.activeElement).toBe(confirm)
      space()
      press({ code: "Enter", key: "Enter" })
      expect(take).not.toHaveBeenCalled()
      expect(store().paragraphs).toEqual(["Grace comes first, the preacher says."])
    })

    it.each([
      ["a rewrite drops the point", () => land(["Something else entirely."])],
      ["listening starts again", () => store().reset(0)],
    ])("keeps focus and the keys in the field when %s under the new wording", (_, change) => {
      land(["Grace comes first."])
      tabAndPress(button("Edit point 1")!)
      type(host.querySelector("textarea")!, "Grace, always first.")
      land(["Grace comes first, the preacher says."])
      tabAndPress(button("Save")!)
      expect(document.activeElement).toBe(host.querySelector("[data-part=confirm]"))
      act(change)
      // The editor stays with what was typed, and the confirmation goes.
      expect(host.querySelector("[data-part=confirm]")).toBeNull()
      const field = host.querySelector("textarea")!
      expect(field.value).toBe("Grace, always first.")
      expect(document.activeElement).toBe(field)
      space()
      press({ code: "Enter", key: "Enter" })
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps focus and the keys in the field when a rewrite moves the editor's row to the end", async () => {
      land(["Grace comes first.", "Then we answer it."])
      tabAndPress(button("Edit point 1")!)
      type(host.querySelector("textarea")!, "Grace, always first.")
      land(["Grace comes first, the preacher says.", "Then we answer it."])
      tabAndPress(button("Save")!)
      expect(document.activeElement).toBe(host.querySelector("[data-part=confirm]"))

      // The reworded point goes and the second stays, so the editor's row
      // moves from first to last.
      await act(async () => {
        store().applyResult("Then we answer it.", ["Then we answer it."], 300, Date.now())
      })
      const rows = host.querySelectorAll("ol > li")
      const field = host.querySelector("textarea")!
      expect(rows[rows.length - 1]!.contains(field)).toBe(true)
      expect(field.value).toBe("Grace, always first.")
      expect(document.activeElement).toBe(field)
      space()
      press({ code: "Enter", key: "Enter" })
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps focus and the keys in the piece after Turn on Sermon goes", () => {
      sermon.toggle.mockImplementation(() => useSermonSummaryStore.setState({ enabled: true }))
      act(() => useSermonSummaryStore.setState({ enabled: false }))
      tabAndPress(button("Turn on Sermon")!)
      expect(button("Turn on Sermon")).toBeUndefined()
      expect(document.activeElement?.textContent).toBe("Sermon summary")
      space()
      expect(take).not.toHaveBeenCalled()
    })

    /** Tab to `el`, as the operator does, without pressing it. */
    const tabTo = (el: HTMLElement) => {
      key(document.activeElement ?? document.body, { key: "Tab" })
      act(() => el.focus())
    }
    const heading = () => host.querySelector("h2")

    it.each(["Edit point 2", "Drop point 2"])(
      "keeps focus and the keys in the piece when a rewrite takes away the row with %s",
      async (label) => {
        land(["One.", "Two."])
        tabTo(button(label)!)
        land(["Only one."])
        expect(button(label)).toBeUndefined()
        expect(document.activeElement).toBe(heading())
        space()
        press({ code: "Enter", key: "Enter" })
        // The look again after React's commit leaves the keys on the heading
        // too, not on the control that went with its row.
        await act(async () => {})
        expect(document.activeElement).toBe(heading())
        space()
        press({ code: "Enter", key: "Enter" })
        expect(take).not.toHaveBeenCalled()
      },
    )

    it.each(["Edit point 1", "Drop point 2"])(
      "keeps focus and the keys in the piece when a new sermon clears the points under %s",
      (label) => {
        land(["One.", "Two."])
        tabTo(button(label)!)
        act(() => store().reset(0))
        expect(host.querySelector("ol")).toBeNull()
        expect(document.activeElement).toBe(heading())
        space()
        press({ code: "Enter", key: "Enter" })
        expect(take).not.toHaveBeenCalled()
      },
    )

    it("keeps focus and the keys in the piece when Try again goes as the rewrite starts", () => {
      sermon.refresh.mockImplementationOnce(() => store().setStatus("updating"))
      land(["One."])
      act(() => store().setError("timeout"))
      tabAndPress(button("Try again")!)
      expect(sermon.refresh).toHaveBeenCalled()
      expect(button("Try again")).toBeUndefined()
      expect(document.activeElement).toBe(heading())
      space()
      press({ code: "Enter", key: "Enter" })
      expect(take).not.toHaveBeenCalled()
    })

    // jsdom leaves focus on a disabled button, where a browser moves it to the
    // page. Focus on the heading is what keeps Space from Take there.
    it("keeps focus and the keys in the piece when Rewrite now turns disabled as it starts", () => {
      sermon.refresh.mockImplementationOnce(() => store().setStatus("updating"))
      act(() =>
        useTranscriptStore.setState({
          segments: [
            {
              id: "s1",
              text: "Grace first",
              is_final: true,
              confidence: 1,
              words: [],
              timestamp: 0,
            },
          ],
        }),
      )
      land(["One."])
      tabAndPress(button("Rewrite now")!)
      expect(button("Rewrite now")!.disabled).toBe(true)
      expect(document.activeElement).toBe(heading())
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it.each(["Save summary", "Add to schedule"])(
      "keeps focus and the keys in the piece when a new sermon disables %s",
      (label) => {
        land(["One.", "Two."])
        tabTo(button(label)!)
        act(() => store().reset(0))
        expect(document.activeElement).toBe(heading())
        space()
        press({ code: "Enter", key: "Enter" })
        expect(take).not.toHaveBeenCalled()
      },
    )

    it("keeps focus and the keys in the piece when a new sermon disables the editor's Save", () => {
      land(["One."])
      tabAndPress(button("Edit point 1")!)
      tabTo(button("Save")!)
      act(() => store().reset(0))
      expect(button("Save")!.disabled).toBe(true)
      expect(document.activeElement).toBe(heading())
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps focus and the keys when the editor's row goes after a rewrite took its point", () => {
      land(["One.", "Two.", "Three."])
      tabAndPress(button("Edit point 2")!)
      // A rewrite takes the point away. The editor stays, with focus in it.
      land(["One."])
      expect(document.activeElement).toBe(host.querySelector("textarea"))
      // Cancel: the editor's row goes and focus lands on the last Edit.
      tabAndPress(button("Cancel")!)
      expect(host.querySelector("textarea")).toBeNull()
      expect(document.activeElement).toBe(button("Edit point 1"))
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps focus on the same point's Drop when a rewrite adds a point above it", () => {
      land(["One.", "Two.", "Three."])
      tabTo(button("Drop point 2")!)
      land(["New.", "One.", "Two.", "Three."])
      const drop = document.activeElement as HTMLElement
      expect(drop.getAttribute("aria-label")).toBe("Drop point 3")
      // Space, as the webview does it: keydown, then a click on the focused button.
      space()
      act(() => drop.click())
      expect(points()).toEqual(["New.", "One.", "Three."])
      expect(store().dropped).toEqual(["Two."])
      expect(take).not.toHaveBeenCalled()
    })

    it("moves focus to the heading when a rewrite rewords the point under Drop", () => {
      land(["One.", "Two."])
      tabTo(button("Drop point 2")!)
      land(["One.", "Two, said again."])
      expect(document.activeElement).toBe(heading())
      space()
      expect(points()).toEqual(["One.", "Two, said again."])
      expect(take).not.toHaveBeenCalled()
    })

    it("still takes on Space after the operator clicked Drop with the mouse", () => {
      land(["One.", "Two."])
      const drop = button("Drop point 2")!
      drop.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      act(() => drop.focus())
      act(() => drop.click())
      space()
      expect(take).toHaveBeenCalledTimes(1)
    })
  })
})

describe("an earlier summary in the piece", () => {
  const earlier = {
    id: "earlier-1",
    generation: null,
    title: "",
    startedAt: new Date(2026, 10, 15, 10, 30).getTime(),
    paragraphs: ["Grace comes first.", "Then we answer it."],
    mine: [null, null],
    ids: ["a", "b"],
    dropped: [],
    words: 400,
    draft: false,
  }

  it("shows it with Save earlier summary and Dismiss until the operator acts", () => {
    act(() => useSermonSummaryStore.setState({ earlier: [earlier] }))
    expect(host.textContent).toContain("Earlier sermon summary")
    expect(host.textContent).toContain("2 points")
    act(() => button("Save earlier summary")!.click())
    expect(sermon.saveEarlier).toHaveBeenCalledWith("earlier-1")
    act(() => button("Dismiss")!.click())
    expect(sermon.dismissEarlier).toHaveBeenCalledWith("earlier-1")
  })

  it("says it misses the end only when Hark stopped before the last summary", () => {
    act(() => useSermonSummaryStore.setState({ earlier: [earlier] }))
    expect(host.textContent).not.toContain("Misses the end")
    act(() => useSermonSummaryStore.setState({ earlier: [{ ...earlier, draft: true }] }))
    expect(host.textContent).toContain("Misses the end")
  })

  it("goes once it is removed", () => {
    act(() => useSermonSummaryStore.setState({ earlier: [earlier] }))
    act(() => store().removeEarlier("earlier-1"))
    expect(host.textContent).not.toContain("Earlier sermon summary")
  })
})

describe("the point editor across a desk switch", () => {
  it("is still open, with what was typed, when the piece mounts again", () => {
    land(["Grace comes first."])
    act(() => button("Edit point 1")!.click())
    type(host.querySelector("textarea")!, "Grace, always first.")

    // Alt+1 to Alt+9 swaps the desk, which unmounts the piece and mounts it again.
    act(() => root.unmount())
    root = createRoot(host)
    act(() => root.render(<SummaryPiece />))

    const field = host.querySelector<HTMLTextAreaElement>("textarea")
    expect(field?.value).toBe("Grace, always first.")
    act(() => button("Save")!.click())
    expect(store().paragraphs).toEqual(["Grace, always first."])
  })
})
