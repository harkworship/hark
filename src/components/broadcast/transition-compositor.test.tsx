// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const less = vi.hoisted(() => ({ motion: false }))
vi.mock("motion/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("motion/react")>()),
  useReducedMotion: () => less.motion,
}))

import type { BackgroundMotion } from "@/types/presentation"
import { BackgroundMotionLayer } from "./transition-compositor"

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true))
afterEach(() => vi.unstubAllGlobals())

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
