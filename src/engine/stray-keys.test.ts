// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions } from "@/stores/schedule-store"
import { startKeymap } from "./keymap"

const toggleBlank = useBroadcastStore.getState().toggleBlack
const take = vi.fn(() => true)
const step = vi.fn()
const blank = vi.fn()
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML =
    '<input /><button>Row</button><div role="dialog"><button>In</button></div>'
  vi.spyOn(scheduleActions, "commitLive").mockImplementation(take)
  vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(step)
  useBroadcastStore.setState({ toggleBlack: blank })
  stop = startKeymap()
})

afterEach(() => {
  stop()
  useBroadcastStore.setState({ toggleBlack: toggleBlank })
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const row = () => document.querySelector<HTMLElement>("body > button")!

/** Something that happened `ago` milliseconds before Hark gets to it. */
function send(e: Event, to: Element, ago: number) {
  Object.defineProperty(e, "timeStamp", { value: performance.now() - ago })
  to.dispatchEvent(e)
  return e
}

/** A click on the page that does `what`, once it has the focus. */
function click(what?: () => void, ago = 0) {
  send(new Event("pointerdown", { bubbles: true }), row(), ago)
  row().focus()
  what?.()
}

/** A key that reaches the page `ago` milliseconds after it was pressed. */
const key = (code: string, ago = 0, init: KeyboardEventInit = {}) =>
  send(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      code,
      key:
        code === "Space"
          ? " "
          : code.replace(/^Key(.)$/, (_, letter: string) => letter.toLowerCase()),
      ...init,
    }),
    document.activeElement ?? document.body,
    ago,
  )

const newPreview = () => useBroadcastStore.setState((s) => ({ previewRev: s.previewRev + 1 }))

describe("a key a busy computer hands over after the click that followed it", () => {
  it("leaves the room alone when it was typed in a field", () => {
    document.querySelector("input")!.focus()
    click()
    for (const code of ["Space", "Enter", "KeyB", "ArrowDown"]) {
      expect(key(code, 200).defaultPrevented).toBe(true)
    }
    vi.runAllTimers()
    expect(take).not.toHaveBeenCalled()
    expect(blank).not.toHaveBeenCalled()
    expect(step).not.toHaveBeenCalled()
    // One pressed since the click is the page's.
    key("Space")
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("leaves the room alone when it was for a window, however many clicks came since", () => {
    document.querySelector<HTMLElement>('[role="dialog"] button')!.focus()
    click(undefined, 100)
    click(undefined, 50)
    key("Enter", 200)
    expect(take).not.toHaveBeenCalled()
  })

  it("does not show the item that click put in Preview", () => {
    click(newPreview, 50)
    key("Space", 200)
    expect(take).not.toHaveBeenCalled()
    click(undefined, 10)
    key("Enter", 200)
    expect(take).not.toHaveBeenCalled()
    key("Space")
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("still shows, blanks and steps when the click left Preview as it was", () => {
    click()
    key("Space", 90)
    key("KeyB", 90)
    key("ArrowDown", 90)
    expect(take).toHaveBeenCalledTimes(1)
    expect(blank).toHaveBeenCalledTimes(1)
    expect(step).toHaveBeenCalledTimes(1)
  })

  it("shows an item put in Preview by a click before the key, even one handled late", () => {
    click(newPreview, 200)
    key("Space", 100)
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("goes by when the key arrives if its own time makes no sense", () => {
    document.querySelector("input")!.focus()
    click(newPreview)
    key("Space", 60_000)
    key("Enter", -60_000)
    expect(take).toHaveBeenCalledTimes(2)
  })
})

describe("words typed on the page, by an operator who thinks a field has the keys", () => {
  const type = (text: string, each = 300) => {
    for (const letter of text) {
      key(letter === " " ? "Space" : `Key${letter.toUpperCase()}`)
      vi.advanceTimersByTime(each)
    }
  }

  it("show nothing", () => {
    type("o come b")
    key("Enter")
    expect(take).not.toHaveBeenCalled()
  })

  it("show nothing when a slow word ends in a letter that has a job of its own", () => {
    type("job", 600)
    key("Enter")
    expect(take).not.toHaveBeenCalled()
  })

  it("give Space back a moment later", () => {
    type("amazing")
    vi.advanceTimersByTime(1000)
    key("Space")
    expect(take).toHaveBeenCalledTimes(1)
  })

  const openWindow = (inside: string) => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div role="dialog" aria-modal="true" id="window">${inside}</div>`,
    )
    document.querySelector<HTMLElement>("#window > *")!.focus()
  }
  const closeWindow = () => {
    document.querySelector("#window")!.remove()
    row().focus()
  }

  it("show nothing when they began at a window that is closed since", () => {
    openWindow("<button>Close</button>")
    type("grace")
    closeWindow()
    key("Space")
    expect(take).not.toHaveBeenCalled()
  })

  it("let the page show at once what was picked by typing in a window's field", () => {
    openWindow("<input />")
    type("grace")
    closeWindow()
    key("Space")
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("never hold back Blank, for the operator whose finger slipped first", () => {
    key("KeyV")
    key("KeyB")
    key("Space")
    expect(blank).toHaveBeenCalledTimes(1)
  })

  it("leave the arrows and keys with Ctrl or Alt alone", () => {
    key("KeyC", 0, { ctrlKey: true })
    key("Space")
    expect(take).toHaveBeenCalledTimes(1)
    type("a")
    key("ArrowDown")
    expect(step).toHaveBeenCalledTimes(1)
  })
})
