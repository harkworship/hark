// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// set_saved_value answers with the number the key holds, here always the set's own.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, a?: { order?: number }) =>
    Promise.resolve(cmd === "set_saved_value" ? a!.order : null),
  ),
}))
// desks.json, through the store plugin, so Done can say when it is saved.
const store = vi.hoisted(() => ({
  saved: new Map<string, unknown>(),
  save: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: () =>
    Promise.resolve({
      get: (k: string) => Promise.resolve(store.saved.get(k)),
      set: (k: string, v: unknown) => Promise.resolve(void store.saved.set(k, v)),
      save: store.save,
      length: () => Promise.resolve(store.saved.size),
      close: () => Promise.resolve(),
    }),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

// The real panels pull in the whole engine. A stand-in with its own state shows
// whether a piece keeps what it had while it is off the desk, and each one
// counts its renders. (desk-search.test.tsx runs the real Search piece.)
const renders = vi.hoisted(() => new Map<string, number>())
const boom = vi.hoisted(() => ({ on: false, crash: null as string | null }))
function Counter({ label }: { label: string }) {
  const [n, setN] = useState(0)
  if (boom.crash === label) throw new Error(`${label} broke`)
  renders.set(label, (renders.get(label) ?? 0) + 1)
  return (
    <>
      <button type="button" onClick={() => setN(n + 1)}>
        {label} {n}
      </button>
      <input aria-label={`${label} field`} />
    </>
  )
}
function Plain({ label }: { label: string }) {
  renders.set(label, (renders.get(label) ?? 0) + 1)
  return <p>{label}</p>
}
vi.mock("@/components/panels/detections-panel", () => ({
  DetectionsPanel: () => <Counter label="heard" />,
}))
vi.mock("@/components/panels/preview-panel", () => ({
  PreviewPanel: () => <Plain label="preview" />,
}))
vi.mock("@/components/panels/program-panel", () => ({
  ProgramPanel: () => <Plain label="program" />,
}))
vi.mock("@/components/panels/schedule-panel", () => ({
  SchedulePanel: () => <Plain label="schedule" />,
}))
vi.mock("@/components/search/search-piece", () => ({
  SearchPiece: () => <Plain label="search" />,
}))
vi.mock("@/components/panels/slide-strip", () => ({ SlideStrip: () => <Plain label="slides" /> }))
vi.mock("@/components/panels/transcript-panel", () => ({
  TranscriptPanel: () => <Counter label="transcript" />,
}))
vi.mock("@/components/sermon/summary-piece", () => ({
  SummaryPiece: () => {
    if (boom.on) throw new Error("summary broke")
    return <p>summary</p>
  },
}))
vi.mock("@/components/sermon/timer-piece", () => ({ TimerPiece: () => <p>timer</p> }))

import { TopBar } from "@/components/shell/top-bar"
import { desks, flushDesks, hydrateDesks } from "@/desks/store"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { scheduleActions } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { DeskView } from "./desk-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  store.saved.set("saved", { desks: desks.get().desks, activeId: "main" })
  return hydrateDesks()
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
/** The desk status line. A repeat ends in a no-break space, which trim drops. */
const status = () => host.querySelector('[role="status"]')!.textContent
const said = () => status().trim()

function key(el: HTMLElement, init: KeyboardEventInit) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
  })
}

describe("a piece that throws while rendering", () => {
  it("shows its own card and leaves the other pieces and the top bar working", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    act(() => root.unmount())
    boom.on = true
    root = createRoot(host)
    act(() =>
      root.render(
        <>
          <TopBar />
          <DeskView />
        </>,
      ),
    )
    act(() => desks.switchTo("sermon"))
    expect(piece("summary").textContent).toContain("Sermon summary stopped working.")
    expect(piece("timer").textContent).toBe("timer")
    expect(host.querySelector('[data-slot="crash"]')).toBeNull()
    expect(log).toHaveBeenCalled()

    boom.on = false
    const again = [...piece("summary").querySelectorAll("button")].find(
      (b) => b.textContent === "Try again",
    )!
    act(() => again.click())
    expect(piece("summary").textContent).toBe("summary")
    log.mockRestore()
  })
})

describe("a piece that crashes with focus inside it", () => {
  it("moves focus to Try again, where Space does not Take", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      const button = piece("transcript").querySelector("button")!
      button.focus()
      expect(document.activeElement).toBe(button)
      // The next render of the transcript piece throws, with its button focused.
      boom.crash = "transcript"
      act(() => button.click())

      const again = [...piece("transcript").querySelectorAll("button")].find(
        (b) => b.textContent === "Try again",
      )!
      expect(piece("transcript").textContent).toContain("Transcript stopped working.")
      expect(document.activeElement).toBe(again)
      key(again, { code: "Space", key: " " })
      expect(take).not.toHaveBeenCalled()
      boom.crash = null
    } finally {
      boom.crash = null
      stop()
      take.mockRestore()
      log.mockRestore()
    }
  })

  it("leaves focus alone when a piece without focus crashes", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const other = piece("heard").querySelector("button")!
      other.focus()
      boom.crash = "transcript"
      const button = piece("transcript").querySelector("button")!
      act(() => button.click())
      expect(piece("transcript").textContent).toContain("Transcript stopped working.")
      expect(document.activeElement).toBe(other)
    } finally {
      boom.crash = null
      log.mockRestore()
    }
  })
})

describe("DeskView", () => {
  it("puts the summary and the timer on the Sermon desk", () => {
    act(() => desks.switchTo("sermon"))
    expect(shown("summary")).toBe(true)
    expect(piece("summary").textContent).toBe("summary")
    expect(piece("summary").getAttribute("aria-label")).toBe("Sermon summary")
    expect(piece("timer").style.gridRow).toBe("7 / span 6")
    act(() => desks.switchTo("main"))
    expect(shown("timer")).toBe(false)
  })

  // jsdom draws no scroll bars, so this holds the class. The colour is inherited,
  // so it reaches every list unless a piece sets one of its own.
  it("clears its scroll bars while a dialog is open, which Linux would draw over it", () => {
    const desk = host.querySelector('[data-slot="desk"]')!
    expect([...desk.classList]).toContain("modal-open:[scrollbar-color:transparent_transparent]")
  })

  it("marks no words when a drag starts in a gap", () => {
    expect([...host.querySelector('[data-slot="desk"]')!.classList]).toContain("select-none")
  })

  it("places each piece on its grid spot", () => {
    expect(piece("preview").style.gridColumn).toBe("4 / span 3")
    expect(piece("preview").style.gridRow).toBe("3 / span 4")
    expect(piece("captions").style.gridRow).toBe("1 / span 2")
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

  it("renders no piece again on a switch or an edit step", () => {
    const before = new Map(renders)
    expect(before.size).toBe(7)

    act(() => desks.switchTo("worship"))
    act(() => desks.switchTo("sermon"))
    act(() => desks.startEdit())
    key(byLabel("Move Transcript"), { key: "ArrowLeft", shiftKey: true })
    key(byLabel("Move Transcript"), { key: "ArrowRight" })
    act(() => desks.undo())
    act(() => desks.cancelEdit())
    act(() => desks.switchTo("main"))

    expect(desks.get().activeId).toBe("main")
    expect(renders).toEqual(before)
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

  it("moves focus to Add piece when Edit layout on an empty desk goes away", async () => {
    const bar = createRoot(document.body.appendChild(document.createElement("div")))
    act(() => bar.render(<TopBar />))
    act(() => {
      desks.create("Blank", "empty")
    })
    const edit = [...host.querySelectorAll("button")].find((b) => b.textContent === "Edit layout")!
    edit.focus()
    act(() => edit.click())
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.activeElement).toBe(document.querySelector('button[title="Add piece"]'))
    act(() => bar.unmount())
  })

  it("takes focus out of a field when ⌥N moves to a desk without its piece", () => {
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    const toggleBlack = useBroadcastStore.getState().toggleBlack
    const black = vi.fn<() => void>()
    useBroadcastStore.setState({ toggleBlack: black })
    try {
      const field = byLabel("transcript field") as HTMLInputElement
      field.focus()
      // Sermon keeps the transcript, so the field keeps focus.
      key(field, { code: "Digit3", key: "£", altKey: true })
      expect(document.activeElement).toBe(field)

      // Worship has no transcript.
      key(field, { code: "Digit2", key: "™", altKey: true })
      expect(desks.get().activeId).toBe("worship")
      expect(shown("transcript")).toBe(false)
      expect(document.activeElement).not.toBe(field)

      key(document.activeElement as HTMLElement, { code: "Space", key: " " })
      expect(take).toHaveBeenCalledTimes(1)
      key(document.activeElement as HTMLElement, { code: "KeyB", key: "b" })
      expect(black).toHaveBeenCalledTimes(1)
    } finally {
      stop()
      useBroadcastStore.setState({ toggleBlack })
      vi.restoreAllMocks()
    }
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
      key(byLabel("Move Transcript"), { key: "ArrowLeft", shiftKey: true })
      expect(desks.get().edit!.draft.transcript).toEqual({ x: 0, y: 0, w: 2, h: 6 })
      expect(said()).toBe("Transcript: column 1, row 1, 2 wide, 6 high")

      // One column is free now, so the first step right fits and the second runs into Preview.
      key(byLabel("Move Transcript"), { key: "ArrowRight" })
      expect(desks.get().edit!.draft.transcript!.x).toBe(1)
      key(byLabel("Move Transcript"), { key: "ArrowRight" })
      expect(said()).toBe("No room there for Transcript")
      expect(desks.get().edit!.draft.transcript!.x).toBe(1)
      // The same refusal again changes the line, so a reader says it again.
      const first = status()
      key(byLabel("Move Transcript"), { key: "ArrowRight" })
      expect(said()).toBe("No room there for Transcript")
      expect(status()).not.toBe(first)

      key(byLabel("Move Transcript"), { key: "ArrowLeft" })
      key(byLabel("Move Transcript"), { key: "ArrowLeft" })
      expect(said()).toBe("Transcript is at the edge")

      // Shrinking stops at two wide, which is the minimum, not an edge.
      key(byLabel("Move Transcript"), { key: "ArrowLeft", shiftKey: true })
      expect(desks.get().edit!.draft.transcript!.w).toBe(2)
      key(byLabel("Move Transcript"), { key: "ArrowLeft", shiftKey: true })
      expect(desks.get().edit!.draft.transcript!.w).toBe(2)
      expect(said()).toBe("Transcript is as small as it goes")
    })

    it("says what each edit step did", () => {
      expect(status()).toBe("")
      act(() => desks.startEdit())
      expect(said()).toBe("Editing Sermon. Done saves. Esc asks before discarding changes.")
      act(() => byLabel("Remove Sermon summary").click())
      expect(said()).toBe("Sermon summary removed")
      act(() => void desks.add("summary"))
      expect(said()).toBe("Sermon summary added")
      act(() => desks.undo())
      expect(said()).toBe("Undone")
      act(() => desks.undo())
      expect(said()).toBe("Undone. Nothing left to undo.")
      act(() => desks.cancelEdit())
      expect(said()).toBe("Edit cancelled. Sermon is as it was.")
    })

    it("says Done saved only once the file has it", async () => {
      // A save a change in an earlier test left on its timer.
      await act(() => flushDesks())
      let finish = () => {}
      store.save.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
      act(() => desks.startEdit())
      act(() => desks.finishEdit())
      await act(() => new Promise((r) => setTimeout(r, 0)))
      expect(store.save).toHaveBeenCalled()
      expect(said()).toBe("Editing Sermon. Done saves. Esc asks before discarding changes.")
      finish()
      await act(() => flushDesks())
      expect(said()).toBe("Sermon saved")
    })

    it("says Done did not save when the write fails", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      await act(() => flushDesks())
      store.save.mockRejectedValue(new Error("The disk is full"))
      act(() => desks.startEdit())
      act(() => desks.finishEdit())
      await act(() => flushDesks())
      expect(said()).toBe("Sermon changed but not saved")
      expect(island.get().notice?.title).toBe("Desks were not saved")
      store.save.mockReset()
      vi.restoreAllMocks()
    })

    it("removes a plain piece at once and keeps focus on the desk", async () => {
      act(() => desks.startEdit())
      byLabel("Remove Sermon summary").focus()
      act(() => byLabel("Remove Sermon summary").click())
      expect(desks.get().edit!.draft.summary).toBeUndefined()
      expect(byLabel("Move Sermon summary")).toBeNull()
      await new Promise((r) => requestAnimationFrame(r))
      expect(document.activeElement).toBe(byLabel("Move Sermon timer"))
    })

    describe("with the top bar and the operator keys", () => {
      let bar: Root
      let stop: () => void
      let take: ReturnType<typeof vi.spyOn>

      beforeEach(() => {
        bar = createRoot(document.body.appendChild(document.createElement("div")))
        act(() => bar.render(<TopBar />))
        stop = startKeymap()
        take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      })

      afterEach(() => {
        stop()
        act(() => bar.unmount())
        vi.restoreAllMocks()
      })

      const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))

      /** What the webview does for Tab: keydown, focus moves, keyup. */
      function tabTo(el: HTMLElement) {
        key((document.activeElement as HTMLElement) ?? document.body, { key: "Tab" })
        el.focus()
        el.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      }

      /** Enter on a button: the keymap first, then the click the webview makes when it lets it through. */
      function enter(el: HTMLElement) {
        const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
        act(() => {
          el.dispatchEvent(e)
          if (!e.defaultPrevented && el.matches("button")) el.click()
        })
      }

      it("puts focus on Add piece when the last piece is removed, so Enter does not Take", async () => {
        act(() => {
          desks.create("One", "empty")
          desks.startEdit()
          desks.add("summary")
        })
        tabTo(byLabel("Remove Sermon summary"))
        enter(byLabel("Remove Sermon summary"))
        expect(desks.get().edit!.draft.summary).toBeUndefined()
        await frame()

        expect(document.activeElement).toBe(document.querySelector("[data-add-piece]"))
        enter(document.activeElement as HTMLElement)
        expect(take).not.toHaveBeenCalled()
      })

      it("hands Enter and Space to the next grip when a piece is removed by keyboard", async () => {
        act(() => desks.startEdit())
        tabTo(byLabel("Remove Sermon summary"))
        enter(byLabel("Remove Sermon summary"))
        expect(desks.get().edit!.draft.summary).toBeUndefined()
        await frame()

        const grip = byLabel("Move Sermon timer")
        expect(document.activeElement).toBe(grip)
        enter(grip)
        key(grip, { code: "Space", key: " " })
        expect(take).not.toHaveBeenCalled()

        // Take from the page is unchanged.
        grip.blur()
        key(document.body, { code: "Space", key: " " })
        expect(take).toHaveBeenCalledTimes(1)
      })

      it("leaves the grip without the keys when Remove was clicked", async () => {
        act(() => desks.startEdit())
        const remove = byLabel("Remove Sermon summary")
        remove.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
        remove.focus()
        act(() => remove.click())
        await frame()

        expect(document.activeElement).toBe(byLabel("Move Sermon timer"))
        key(document.activeElement as HTMLElement, { code: "Space", key: " " })
        expect(take).toHaveBeenCalledTimes(1)
      })

      it("gives the keys back when Remove is clicked after Tab put focus on it", async () => {
        act(() => desks.startEdit())
        const remove = byLabel("Remove Sermon summary")
        tabTo(remove)
        remove.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
        act(() => remove.click())
        await frame()

        expect(document.activeElement).toBe(byLabel("Move Sermon timer"))
        key(document.activeElement as HTMLElement, { code: "Space", key: " " })
        expect(take).toHaveBeenCalledTimes(1)
      })

      it("puts focus on the handle of the piece after the one removed, in desk order", async () => {
        act(() => desks.startEdit())
        tabTo(byLabel("Remove Sermon summary"))
        enter(byLabel("Remove Sermon summary"))
        await frame()
        expect(document.activeElement).toBe(byLabel("Move Sermon timer"))

        // The last piece hands focus back to the one before it.
        tabTo(byLabel("Remove Sermon timer"))
        enter(byLabel("Remove Sermon timer"))
        expect(desks.get().edit!.draft.timer).toBeUndefined()
        await frame()
        expect(document.activeElement).toBe(byLabel("Move On screen"))
      })

      it("moves focus off Done to the desk button, so the next Enter does not open Screens", async () => {
        act(() => desks.startEdit())
        const done = [...document.querySelectorAll("button")].find((b) => b.textContent === "Done")!
        tabTo(done)
        enter(done)
        expect(desks.get().edit).toBeNull()
        await frame()

        expect(document.activeElement).toBe(document.querySelector("[data-desk-button]"))
        enter(document.activeElement as HTMLElement)
        expect(document.querySelector('[role="dialog"]')).toBeNull()
        expect(take).not.toHaveBeenCalled()
      })

      it("leaves focus on the page after ⌥E and Esc, so Space still Takes", async () => {
        document.body.focus()
        key(document.body, { code: "KeyE", key: "´", altKey: true })
        await frame()
        expect(document.activeElement).toBe(document.body)
        key(document.body, { key: "Escape", code: "Escape" })
        await frame()
        expect(document.activeElement).toBe(document.body)

        key(document.body, { code: "Space", key: " " })
        expect(take).toHaveBeenCalledTimes(1)
      })

      it("puts focus on the desk button when ⌥E removes the grip that had it", async () => {
        act(() => desks.startEdit())
        const grip = byLabel("Move Transcript")
        grip.focus()
        key(grip, { code: "KeyE", key: "´", altKey: true })
        expect(desks.get().edit).toBeNull()
        await frame()
        expect(document.activeElement).toBe(document.querySelector("[data-desk-button]"))
      })
    })

    describe("Esc while editing", () => {
      let stop: () => void
      beforeEach(() => void (stop = startKeymap()))
      afterEach(() => stop())
      const esc = () => key(document.body, { key: "Escape", code: "Escape" })
      const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')

      it("puts a dragged piece back and keeps the edit open", () => {
        act(() => desks.startEdit())
        const before = { ...desks.get().edit!.draft.transcript! }
        const grip = byLabel("Move Transcript")
        grip.setPointerCapture = () => {}
        const fire = (type: string, clientX: number) =>
          act(() => void grip.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX })))
        fire("pointerdown", 0)
        fire("pointermove", 1)
        expect(document.body.textContent).toMatch(
          /Release to place Transcript|No room here\. Transcript goes back/,
        )

        esc()
        expect(document.body.textContent).not.toMatch(/Release to place|No room here/)
        expect(dialog()).toBeNull()
        expect(desks.get().edit).not.toBeNull()
        expect(said()).toBe("Transcript went back")

        // The pointer coming up afterwards has nothing left to drop.
        fire("pointerup", 1)
        expect(desks.get().edit!.draft.transcript).toEqual(before)
        expect(desks.get().edit!.undo).toHaveLength(0)
      })

      it("ignores a second pointer while a drag is under way", () => {
        act(() => desks.startEdit())
        const grip = byLabel("Move Transcript")
        const other = byLabel("Move Sermon summary")
        grip.setPointerCapture = () => {}
        other.setPointerCapture = () => {}
        const fire = (el: HTMLElement, type: string, clientX: number) =>
          act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX })))
        fire(grip, "pointerdown", 0)
        fire(grip, "pointermove", 1)
        fire(other, "pointerdown", 0)
        fire(other, "pointermove", 1)
        // Esc still reaches the first drag, so it is not left stuck.
        esc()
        expect(document.body.textContent).not.toMatch(/Release to place|No room here/)
        expect(said()).toBe("Transcript went back")
      })

      it("ends the edit at once when nothing changed", () => {
        act(() => desks.startEdit())
        esc()
        expect(desks.get().edit).toBeNull()
        expect(dialog()).toBeNull()
      })

      it("asks before dropping changes, with Keep editing focused", () => {
        act(() => desks.startEdit())
        act(() => byLabel("Remove Sermon summary").click())
        esc()
        expect(desks.get().edit).not.toBeNull()
        expect(dialog()!.textContent).toContain("Discard your changes to this desk?")
        expect(document.activeElement?.textContent).toBe("Keep editing")

        // Esc on the question answers no.
        act(() => {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          )
        })
        expect(dialog()).toBeNull()
        expect(desks.get().edit!.draft.summary).toBeUndefined()

        esc()
        const discard = [...dialog()!.querySelectorAll("button")].find(
          (b) => b.textContent === "Discard",
        )!
        act(() => discard.click())
        expect(desks.get().edit).toBeNull()
        expect(desks.get().desks.find((d) => d.id === "sermon")!.pieces.summary).toBeDefined()
      })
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

    it("says that Enter still shows what is next before taking Preview off", () => {
      act(() => desks.startEdit())
      act(() => byLabel("Remove Preview").click())
      expect(desks.get().edit!.draft.preview).toBeDefined()
      const question = document.querySelector('[role="dialog"]')!.textContent
      expect(question).toContain("Enter and Space still put it on screen")
      expect(question).not.toContain("keeps showing it")
    })
  })
})
