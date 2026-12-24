// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const less = vi.hoisted(() => ({ motion: false }))
vi.mock("motion/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("motion/react")>()),
  useReducedMotion: () => less.motion,
}))

import type { BackgroundMotion } from "@/types/presentation"
import type { TransitionSpec } from "@/types/transition"
import { BackgroundMotionLayer, TransitionCompositor } from "./transition-compositor"

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Whether the background sits in a layer that moves. */
function moves(type: BackgroundMotion["type"]) {
  const host = document.createElement("div")
  const root = createRoot(host)
  act(() =>
    root.render(
      <BackgroundMotionLayer motion={{ type, durationMs: 20_000, intensity: 6 }}>
        <i />
      </BackgroundMotionLayer>,
    ),
  )
  const moving = host.querySelector("i")!.parentElement !== host
  act(() => root.unmount())
  return moving
}

it("holds a moving background still where less motion is asked for", () => {
  less.motion = false
  expect([moves("kenburns"), moves("drift"), moves("none")]).toEqual([true, true, false])
  less.motion = true
  expect([moves("kenburns"), moves("drift"), moves("none")]).toEqual([false, false, false])
})

const FADE: TransitionSpec = {
  type: "fade",
  durationMs: 400,
  easing: "ease-in-out",
  direction: "left",
}

/** The time between two drawn pictures. */
const DRAW = 16

/** One layer, showing the frames asked for, on a clock the test moves. */
function layer(type: TransitionSpec["type"]) {
  const host = document.createElement("div")
  const root = createRoot(host)
  /** Lets `ms` go by, a drawn picture at a time. */
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= DRAW)
      await act(() => vi.advanceTimersByTimeAsync(Math.min(DRAW, left)))
  }
  return {
    wait,
    /** Asks for `key` after `ms`, before the page draws what else changed just then. */
    show: async (key: string, ms = 0) => {
      await wait(ms - DRAW)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(Math.min(DRAW, ms))
        root.render(
          <TransitionCompositor contentKey={key} transition={{ ...FADE, type }}>
            <i>{key}</i>
          </TransitionCompositor>,
        )
      })
    },
    /** What the room sees: every frame up, and how solid it is. */
    up: () =>
      [...host.querySelectorAll("i")]
        .map((i) => `${i.textContent} at ${i.parentElement?.style.opacity || "1"}`)
        .join(", "),
    /** Takes the layer down, and lets the animation loop finish on this clock. */
    end: async () => {
      await act(() => root.unmount())
      await wait(100)
    },
  }
}

describe("quick steps", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    less.motion = false
  })

  it("end on the last item, whenever each one comes", async () => {
    const wrong: string[] = []
    // Every place around the end of the fade the third step can land.
    for (let ms = 380; ms <= 480; ms += 4) {
      const room = layer("fade")
      await room.show("verse 1")
      await room.show("verse 2", 1000)
      await room.show("verse 3", ms)
      await room.wait(2000)
      if (room.up() !== "verse 3 at 1") wrong.push(`${ms} ms: ${room.up()}`)
      await room.end()
    }
    expect(wrong).toEqual([])
  })

  it.each(["wipe", "iris", "cover", "crossfade"] as const)(
    "back to an item as it leaves with %s shows it again",
    async (type) => {
      const wrong: string[] = []
      for (let ms = 340; ms <= 480; ms += 4) {
        const room = layer(type)
        await room.show("verse 1")
        await room.show("verse 2", 1000)
        await room.show("verse 1", ms)
        await room.wait(2000)
        if (room.up() !== "verse 1 at 1") wrong.push(`${ms} ms: ${room.up()}`)
        await room.end()
      }
      expect(wrong).toEqual([])
    },
  )
})
