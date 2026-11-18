// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

// The real panels pull in the whole engine. A stand-in with its own state shows
// whether a piece keeps what it had while it is off the desk.
function Counter({ label }: { label: string }) {
  const [n, setN] = useState(0)
  return (
    <button type="button" onClick={() => setN(n + 1)}>
      {label} {n}
    </button>
  )
}
vi.mock("@/components/panels/detections-panel", () => ({
  DetectionsPanel: () => <Counter label="heard" />,
}))
vi.mock("@/components/panels/preview-panel", () => ({ PreviewPanel: () => <p>preview</p> }))
vi.mock("@/components/panels/program-panel", () => ({ ProgramPanel: () => <p>program</p> }))
vi.mock("@/components/panels/schedule-panel", () => ({ SchedulePanel: () => <p>schedule</p> }))
vi.mock("@/components/search/search-piece", () => ({ SearchPiece: () => <p>search</p> }))
vi.mock("@/components/panels/slide-strip", () => ({ SlideStrip: () => <p>slides</p> }))
vi.mock("@/components/panels/transcript-panel", () => ({
  TranscriptPanel: () => <Counter label="transcript" />,
}))
vi.mock("@/components/sermon/summary-piece", () => ({ SummaryPiece: () => <p>summary</p> }))
vi.mock("@/components/sermon/timer-piece", () => ({ TimerPiece: () => <p>timer</p> }))

import { desks } from "@/desks/store"
import { island } from "@/engine/island"
import { DeskView } from "./desk-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  desks.reset()
  island.reset()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<DeskView />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
})

const piece = (id: string) => host.querySelector<HTMLElement>(`[data-piece="${id}"]`)!
const shown = (id: string) => getComputedStyle(piece(id)).display !== "none"
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!

function key(el: HTMLElement, init: KeyboardEventInit) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
  })
}

describe("DeskView", () => {
  it("puts the summary and the timer on the Sermon desk", () => {
    act(() => desks.switchTo("sermon"))
    expect(shown("summary")).toBe(true)
    expect(piece("summary").textContent).toBe("summary")
    expect(piece("summary").getAttribute("aria-label")).toBe("Sermon summary")
    expect(piece("timer").style.gridRow).toBe("8 / span 5")
    act(() => desks.switchTo("main"))
    expect(shown("timer")).toBe(false)
  })

  it("places each piece on its grid spot", () => {
    expect(piece("preview").style.gridColumn).toBe("4 / span 3")
    expect(piece("preview").style.gridRow).toBe("1 / span 5")
  })

  it("keeps a piece's state while another desk hides it", () => {
    const transcript = () => piece("transcript").querySelector("button")!
    act(() => transcript().click())
    act(() => transcript().click())
    expect(transcript().textContent).toBe("transcript 2")

    act(() => desks.switchTo("worship"))
    expect(shown("transcript")).toBe(false)
    expect(shown("schedule")).toBe(true)

    act(() => desks.switchTo("main"))
    expect(shown("transcript")).toBe(true)
    expect(transcript().textContent).toBe("transcript 2")
  })

  it("shows the empty desk with a way into edit layout", () => {
    act(() => {
      desks.create("Blank", "empty")
    })
    expect(host.textContent).toContain("No pieces yet")
    const edit = [...host.querySelectorAll("button")].find((b) => b.textContent === "Edit layout")!
    act(() => edit.click())
    expect(desks.get().edit).not.toBeNull()
    expect(host.textContent).toContain("Use Add piece at the top to start.")
  })

  describe("edit layout", () => {
    beforeEach(() => act(() => desks.switchTo("sermon")))

    it("locks the pieces and puts handles over them", () => {
      act(() => desks.startEdit())
      const grid = piece("preview").parentElement!
      expect(grid.hasAttribute("inert")).toBe(true)
      expect(byLabel("Move Transcript")).toBeTruthy()
      expect(byLabel("Move Sermon timer")).toBeTruthy()
      expect(byLabel("Move Search")).toBeNull()
    })

    it("moves with the arrows and resizes with Shift", () => {
      act(() => desks.startEdit())
      const status = host.querySelector('[role="status"]')!
      key(byLabel("Move Transcript"), { key: "ArrowLeft", shiftKey: true })
      expect(desks.get().edit!.draft.transcript).toEqual({ x: 0, y: 0, w: 2, h: 7 })
      expect(status.textContent).toBe("Transcript: column 1, row 1, 2 wide, 7 high")

      // One column is free now, so the first step right fits and the second runs into Preview.
      key(byLabel("Move Transcript"), { key: "ArrowRight" })
      expect(desks.get().edit!.draft.transcript!.x).toBe(1)
      key(byLabel("Move Transcript"), { key: "ArrowRight" })
      expect(status.textContent).toBe("No room there for Transcript")
      expect(desks.get().edit!.draft.transcript!.x).toBe(1)

      key(byLabel("Move Transcript"), { key: "ArrowLeft" })
      key(byLabel("Move Transcript"), { key: "ArrowLeft" })
      expect(status.textContent).toBe("Transcript is at the edge")
    })

    it("removes a plain piece at once and keeps focus on the desk", async () => {
      act(() => desks.startEdit())
      byLabel("Remove Sermon summary").focus()
      act(() => byLabel("Remove Sermon summary").click())
      expect(desks.get().edit!.draft.summary).toBeUndefined()
      expect(byLabel("Move Sermon summary")).toBeNull()
      await new Promise((r) => requestAnimationFrame(r))
      expect(document.activeElement).toBe(byLabel("Move Schedule"))
    })

    it("asks before taking On screen off the desk", () => {
      act(() => desks.startEdit())
      act(() => byLabel("Remove On screen").click())
      expect(desks.get().edit!.draft.program).toBeDefined()
      expect(document.body.textContent).toContain("Remove On screen from Sermon?")

      const remove = [...document.querySelectorAll('[role="dialog"] button')].find(
        (b) => b.textContent === "Remove",
      ) as HTMLElement
      act(() => remove.click())
      expect(desks.get().edit!.draft.program).toBeUndefined()
    })
  })
})
