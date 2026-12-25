import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))

import type { MediaItem, Slide } from "@/types"
import type { TransitionSpec } from "@/types/transition"
import { useBroadcastStore } from "@/stores/broadcast-store"

const store = () => useBroadcastStore.getState()
const VERSE = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }
const PICTURE = { id: "pic", kind: "image", src: "pic.jpg", name: "pic" } as unknown as MediaItem

/** How the last frame sent to the screens enters. */
const entered = () => {
  const [, args] = invokeMock.mock.calls.filter(([cmd]) => cmd === "set_live_output").at(-1)!
  const { backgroundKey, foregroundKey, transition } = (
    args as {
      payload: { backgroundKey: string; foregroundKey: string | null; transition: unknown }
    }
  ).payload
  return { backgroundKey, foregroundKey, transition }
}

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockResolvedValue(undefined)
  store().clearProgram()
})

describe("how a frame enters on the screens", () => {
  // A frame whose keys match the last one is swapped in place, with no fade.
  it("tells a countdown, a verse, a picture and a dark screen apart", () => {
    const keys = [
      () => store().setProgram(VERSE),
      () => store().setProgram({ reference: "", segments: [] }, PICTURE),
      () =>
        store().startCountdown({
          endsAtEpochMs: Date.now() + 60_000,
          message: "",
          onZero: "black",
        }),
      () => store().toggleBlack(),
    ].map((show) => {
      show()
      return entered().backgroundKey
    })
    expect(new Set(keys).size).toBe(4)
  })

  it("keeps the background still from one verse to the next, and brings in the words", () => {
    store().setProgram(VERSE)
    const first = entered()
    store().setProgram({ reference: "John 3:17", segments: [{ text: "For God sent not his Son" }] })
    const second = entered()
    expect(second.backgroundKey).toBe(first.backgroundKey)
    expect(second.foregroundKey).not.toBe(first.foregroundKey)
  })

  it("draws a hymn's title over its background, though it has no lines to sing", () => {
    store().setProgram(
      { reference: "Hymn 7", segments: [], song: { kind: "title", label: "Title" } } as never,
      PICTURE,
    )
    expect(entered().foregroundKey).not.toBeNull()
  })

  it("uses the slide's own transition before the usual one", () => {
    const transition: TransitionSpec = {
      type: "zoom",
      durationMs: 1234,
      easing: "linear",
      direction: "left",
    }
    const slide = {
      id: "s1",
      background: { type: "solid", color: "#000000" },
      elements: [],
      transition,
    } as unknown as Slide
    store().setProgram({ reference: "", segments: [] }, null, slide)
    expect(entered().transition).toEqual(transition)
  })
})

it("numbers the frames, so the room can answer the newest one", () => {
  const numbers = [VERSE, { ...VERSE, reference: "John 3:17" }].map((verse) => {
    store().setProgram(verse)
    const [, args] = invokeMock.mock.calls.filter(([cmd]) => cmd === "set_live_output").at(-1)!
    return (args as { payload: { push: number } }).payload.push
  })
  expect(numbers[1]! - numbers[0]!).toBe(1)
})
