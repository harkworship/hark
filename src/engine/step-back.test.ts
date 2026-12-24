// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { FIXTURE_DECK, FIXTURE_ELEMENTS } from "@/lib/__fixtures__/render-deck"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { Presentation } from "@/types"
import { startKeymap } from "./keymap"
import { startRemote } from "./remote"

const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address") {
      return Promise.resolve({ ip: "192.168.1.20", phoneUrl: "http://192.168.1.20:8080/" })
    }
    return Promise.resolve(undefined)
  },
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
  emit: () => Promise.resolve(),
}))

const text = FIXTURE_ELEMENTS.text![0]
const click = { type: "fade", durationMs: 300, delayMs: 0, trigger: "click" } as const
/** Three slides: one whose three points each wait for a click, a plain one, and one with a build. */
const deck: Presentation = {
  ...FIXTURE_DECK,
  slides: [
    { ...FIXTURE_DECK.slides[0]!, id: "points" },
    { ...FIXTURE_DECK.slides[0]!, id: "plain" },
    { ...FIXTURE_DECK.slides[0]!, id: "last" },
  ].map((slide) => ({
    ...slide,
    elements:
      slide.id === "points"
        ? [1, 2, 3].map((order) => ({ ...text, id: `p${order}`, animation: { ...click, order } }))
        : [{ ...text, animation: slide.id === "last" ? click : undefined }],
  })),
}

/** The slide the room sees, and how many of its points are showing. */
const room = () => {
  const { programSlide, programBuildStep } = useBroadcastStore.getState()
  return [programSlide?.id, programBuildStep]
}

const key = (code: string) =>
  void document.body.dispatchEvent(
    new KeyboardEvent("keydown", { code, key: code, bubbles: true, cancelable: true }),
  )

describe("stepping the screen back onto a slide with click builds", () => {
  let stop: () => void

  beforeEach(() => {
    const before = [
      useBroadcastStore.getState(),
      useScheduleStore.getState(),
      useSettingsStore.getState(),
    ] as const
    onTestFinished(() => {
      useBroadcastStore.setState(before[0], true)
      useScheduleStore.setState(before[1], true)
      useSettingsStore.setState(before[2], true)
    })
    stop = startKeymap()
    scheduleActions.cuePresentation(deck, 0)
    scheduleActions.commitLive()
  })
  afterEach(() => stop())

  /** Walk forward through every point and on to the plain slide. */
  function toPlain() {
    expect(room()).toEqual(["points", 0])
    for (const at of [1, 2, 3]) {
      key("ArrowDown")
      expect(room()).toEqual(["points", at])
    }
    key("ArrowDown")
    expect(room()).toEqual(["plain", 0])
  }

  it("shows every point again on the Up key, then takes them off one press at a time", () => {
    toPlain()
    key("ArrowUp")
    expect(room()).toEqual(["points", 3])
    key("ArrowUp")
    expect(room()).toEqual(["points", 2])
  })

  it("does the same for a clicker set to step the screen", () => {
    useSettingsStore.setState({ hotkeys: { livePrev: "PageUp" } })
    toPlain()
    key("PageUp")
    expect(room()).toEqual(["points", 3])
  })

  it("does the same for Previous on the phone", async () => {
    const end = startRemote()
    onTestFinished(end)
    useSettingsStore.setState({ remoteControl: true })
    toPlain()
    await vi.waitFor(() => {
      handlers.get("remote:prev")!({ payload: { transport: "http", generation: 1, data: "{}" } })
      expect(room()[0]).toBe("points")
    })
    expect(room()).toEqual(["points", 3])
  })

  it("still starts with no points on a slide it steps forward to, or jumps to", () => {
    toPlain()
    key("ArrowDown")
    expect(room()).toEqual(["last", 0])
    key("Home")
    expect(room()).toEqual(["points", 0])
  })
})
