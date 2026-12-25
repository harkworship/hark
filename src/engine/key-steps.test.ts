// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Presentation, Slide } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { invoke } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { startKeymap } from "./keymap"

const slides = Array.from({ length: 12 }, (_, i) => ({
  id: `s${i + 1}`,
  background: { type: "solid", color: "#000000", gradient: null, image: null },
  elements: [],
})) as unknown as Slide[]

const deck: Presentation = {
  id: "d1",
  title: "Notices",
  size: { w: 1920, h: 1080 },
  master: { background: slides[0]!.background, elements: [], textDefaults: {}, shapeDefaults: {} },
  slides,
  createdAt: 0,
  updatedAt: 0,
}

/** A key, made `ago` milliseconds before Hark gets to it. */
function key(code: string, ago = 0, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    code,
    key: code === "Space" ? " " : code === "KeyB" ? "b" : code,
    ...init,
  })
  Object.defineProperty(e, "timeStamp", { value: performance.now() - ago })
  document.body.dispatchEvent(e)
}

const down = (ago?: number, init?: KeyboardEventInit) => key("ArrowDown", ago, init)
const onScreen = () => useBroadcastStore.getState().programSlide?.id
const inPreview = () => useBroadcastStore.getState().previewSlide?.id
/** The slides sent to the room, in order. */
const sent = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === "set_live_output")
    .map(([, args]) => (args as { payload: { slide: Slide | null } }).payload.slide?.id)

let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  usePresentationStore.setState({ items: [deck] })
  useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null, liveSlideIndex: 0 })
  useScheduleStore.getState().addPresentation(deck)
  scheduleActions.takeItem(useScheduleStore.getState().items[0]!.id)
  scheduleActions.selectItem(useScheduleStore.getState().items[0]!.id)
  vi.mocked(invoke).mockClear()
  stop = startKeymap()
})

afterEach(() => {
  stop()
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  useBroadcastStore.getState().clearProgram()
  useBroadcastStore.getState().setPreview(null)
  useScheduleStore.setState({ items: [], activeItemId: null, cuedItem: null, liveItem: null })
  usePresentationStore.setState({ items: [] })
})

describe("arrow presses Hark gets to on time", () => {
  it("step at once, each one", () => {
    down()
    expect(onScreen()).toBe("s2")
    down()
    expect(onScreen()).toBe("s3")
    expect(sent()).toEqual(["s2", "s3"])
  })
})

describe("arrow presses that piled up while Hark was drawing", () => {
  it("go straight to the part they were counted to, and the room is sent only that one", () => {
    for (const ago of [900, 780, 660, 540, 420, 300, 180]) down(ago)
    vi.advanceTimersByTime(50)
    expect(onScreen()).toBe("s8")
    expect(sent()).toEqual(["s8"])
  })

  it("count back as well as on, and stop at the ends as single presses do", () => {
    for (let i = 0; i < 20; i++) down(900)
    for (let i = 0; i < 3; i++) key("ArrowUp", 200)
    vi.advanceTimersByTime(50)
    expect(onScreen()).toBe("s9")
  })

  it("are all counted before a press that comes on time", () => {
    down(300)
    down(200)
    down()
    expect(onScreen()).toBe("s4")
  })

  it("are all counted before Show, so what airs is the part Preview was stepped to", () => {
    key("ArrowRight", 400)
    key("ArrowRight", 300)
    key("Space", 200)
    expect(sent()).toEqual(["s3"])
  })

  it("are all counted before Blank", () => {
    down(400)
    down(300)
    key("KeyB", 200)
    vi.advanceTimersByTime(50)
    // Blank keeps what was up, so it comes back to the part the presses reached.
    key("KeyB")
    expect(onScreen()).toBe("s3")
  })

  it("are all counted before a click", () => {
    key("ArrowRight", 400)
    key("ArrowRight", 300)
    const seen = vi.fn(() => inPreview())
    document.body.addEventListener("pointerdown", seen, { once: true })
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    expect(seen).toHaveReturnedWith("s3")
  })

  // WebKit hands over one key event for each frame it draws, down and up.
  it("are counted together though the webview hands them over a frame or two apart", () => {
    for (const ago of [900, 820, 740, 660, 580, 500, 420]) {
      down(ago)
      vi.advanceTimersByTime(34)
    }
    vi.advanceTimersByTime(60)
    expect(onScreen()).toBe("s8")
    expect(sent()).toEqual(["s8"])
  })

  it("still move the room along while more keep coming", () => {
    for (let i = 0; i < 11; i++) {
      down(900)
      vi.advanceTimersByTime(34)
    }
    expect(sent()).toEqual([])
    for (let i = 0; i < 30; i++) {
      key("ArrowUp", 900)
      key("ArrowDown", 900)
      vi.advanceTimersByTime(34)
    }
    expect(sent().length).toBeGreaterThan(0)
    expect(sent().length).toBeLessThan(4)
    expect(onScreen()).toBe("s12")
  })

  it("wait for no others when they are only a little late", () => {
    down(200)
    vi.advanceTimersByTime(35)
    expect(onScreen()).toBe("s2")
  })

  it("are made though the window is not being drawn", () => {
    vi.stubGlobal("requestAnimationFrame", () => 0)
    down(900)
    down(800)
    vi.advanceTimersByTime(1000)
    vi.unstubAllGlobals()
    expect(onScreen()).toBe("s3")
  })

  it("are not lost where the webview gives presses a clock Hark can't read", () => {
    down(1e9)
    vi.advanceTimersByTime(50)
    expect(onScreen()).toBe("s2")
  })
})

describe("a held arrow", () => {
  const held = (ago?: number) => down(ago, { repeat: true })
  /** Until the step before has been drawn. */
  const drawn = () => vi.advanceTimersByTime(20)

  it("steps again only once the last step has been drawn", () => {
    down()
    held()
    held()
    expect(onScreen()).toBe("s2")
    drawn()
    held()
    expect(onScreen()).toBe("s3")
  })

  it("stops when it is let go, whatever piled up behind it", () => {
    down()
    for (const ago of [400, 300, 200, 100, 20]) held(ago)
    drawn()
    vi.advanceTimersByTime(1000)
    expect(onScreen()).toBe("s2")
  })

  // They come one for each frame WebKit draws, long after the key came up.
  it("does not run on through repeats that waited in a queue", () => {
    down()
    for (const ago of [1200, 1100, 1000, 900, 800]) {
      vi.advanceTimersByTime(34)
      held(ago)
    }
    expect(onScreen()).toBe("s2")
    vi.advanceTimersByTime(34)
    held(20)
    expect(onScreen()).toBe("s3")
  })

  it("still steps where the webview gives presses a clock Hark can't read", () => {
    down(1e9)
    vi.advanceTimersByTime(100)
    held(1e9)
    expect(onScreen()).toBe("s3")
  })

  it("still steps while the window is not being drawn", () => {
    vi.stubGlobal("requestAnimationFrame", () => 0)
    down()
    vi.advanceTimersByTime(600)
    held()
    vi.unstubAllGlobals()
    expect(onScreen()).toBe("s3")
  })
})
