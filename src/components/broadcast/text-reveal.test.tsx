// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { handlers, drawn } = vi.hoisted(() => {
  // Motion keeps the frame clock it finds as it loads. This one follows the faked timers.
  globalThis.requestAnimationFrame = (draw) => window.setTimeout(() => draw(performance.now()), 16)
  return {
    handlers: new Map<string, (e: { payload: unknown }) => void>(),
    /** How much of each verse every drawing of its words showed, from 0 to 1. */
    drawn: [] as { words: string; shown: number }[],
  }
})
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
  convertFileSrc: (path: string) => path,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  }),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@/lib/verse-renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/verse-renderer")>()),
  renderVerse: vi.fn(
    (
      _ctx: unknown,
      _theme: unknown,
      verse: VerseRenderData | null,
      o: { layer?: string; reveal?: { progress: number } },
    ) => {
      if (o.layer === "foreground" && verse)
        drawn.push({ words: verse.reference, shown: o.reveal?.progress ?? 1 })
      return {}
    },
  ),
}))

import { StagePreview } from "@/components/ui/stage-preview"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { pass } from "@/test/clock"
import type { BroadcastTheme, VerseRenderData } from "@/types"
import type { TransitionSpec } from "@/types/transition"
import { LiveOutputView } from "./live-output-view"

const FADE: TransitionSpec = {
  type: "crossfade",
  durationMs: 400,
  easing: "linear",
  direction: "up",
}
/** Long enough for the frame to change and every line to come up. */
const ALL_UP = 3000

/** The theme on air, as a fresh object each time, which is how an edit arrives. */
const theme = (size = 90): BroadcastTheme => {
  const [base] = BUILTIN_THEMES
  return {
    ...base,
    verseText: { ...base.verseText, fontSize: size },
    textReveal: { unit: "line", durationMs: 1000 },
  }
}
const verse = (reference: string): VerseRenderData => ({
  reference,
  segments: [{ text: "In the beginning" }],
})

type Show = { theme: BroadcastTheme; words: string | null }

let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      report: ResizeObserverCallback
      constructor(report: ResizeObserverCallback) {
        this.report = report
      }
      observe() {
        const contentRect = { width: 640, height: 360 } as DOMRectReadOnly
        this.report([{ contentRect } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    scale() {},
    fillRect() {},
  } as unknown as null)
  drawn.length = 0
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(async () => {
  act(() => root.unmount())
  // Motion's frame loop has to come to rest on this clock, or it never starts again.
  await pass(100)
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Each screen that builds the words in: the room's own window and the On screen monitor. */
const SCREENS: [string, () => Promise<(s: Show) => void>][] = [
  [
    "the room window",
    async () => {
      await act(async () => root.render(<LiveOutputView />))
      return ({ theme, words }) =>
        act(() =>
          handlers.get("live-output-changed")!({
            payload: {
              theme,
              verse: words && verse(words),
              backgroundKey: words ? "bg" : "__black__",
              foregroundKey: words,
              transition: FADE,
            },
          }),
        )
    },
  ],
  [
    "the On screen monitor",
    async () =>
      ({ theme, words }) =>
        act(() =>
          root.render(
            <StagePreview
              program
              theme={theme}
              verse={words ? verse(words) : null}
              media={null}
              slide={null}
              backgroundKey={words ? "bg" : "__black__"}
              foregroundKey={words}
              transition={FADE}
            />,
          ),
        ),
  ],
]

describe.each(SCREENS)("words that come up line by line, on %s", (_name, open) => {
  /** The least of `words` any drawing since the last look showed. */
  const least = (words: string) => {
    const seen = drawn.filter((d) => d.words === words).map((d) => d.shown)
    expect(seen).not.toHaveLength(0)
    return Math.min(...seen)
  }

  it("stay up while the theme on air is edited", async () => {
    const show = await open()
    show({ theme: theme(), words: "John 1:1" })
    await pass(ALL_UP)
    expect(least("John 1:1")).toBe(0)
    expect(drawn.at(-1)!.shown).toBe(1)
    drawn.length = 0
    show({ theme: theme(96), words: "John 1:1" })
    await pass(ALL_UP)
    expect(least("John 1:1")).toBe(1)
  })

  it("stay up when the theme on air is set to build them in", async () => {
    const show = await open()
    show({ theme: { ...theme(), textReveal: undefined }, words: "John 1:1" })
    await pass(ALL_UP)
    drawn.length = 0
    show({ theme: theme(), words: "John 1:1" })
    await pass(ALL_UP)
    expect(least("John 1:1")).toBe(1)
  })

  it("carry on from where they were when an edit lands half way", async () => {
    const show = await open()
    show({ theme: theme(), words: "John 1:1" })
    await pass(900)
    const before = drawn.at(-1)!.shown
    expect(before).toBeGreaterThan(0)
    expect(before).toBeLessThan(1)
    drawn.length = 0
    show({ theme: theme(96), words: "John 1:1" })
    await pass(ALL_UP)
    expect(least("John 1:1")).toBeGreaterThanOrEqual(before)
    expect(drawn.at(-1)!.shown).toBe(1)
  })

  it("come up again for a new verse, and for the same one after Blank", async () => {
    const show = await open()
    show({ theme: theme(), words: "John 1:1" })
    await pass(ALL_UP)
    show({ theme: theme(), words: "John 1:2" })
    await pass(ALL_UP)
    expect(least("John 1:2")).toBe(0)
    show({ theme: theme(), words: null })
    await pass(ALL_UP)
    drawn.length = 0
    show({ theme: theme(), words: "John 1:2" })
    await pass(ALL_UP)
    expect(least("John 1:2")).toBe(0)
    expect(drawn.at(-1)!.shown).toBe(1)
  })

  it("come up again when the verse is shown again before it has gone", async () => {
    const show = await open()
    show({ theme: theme(), words: "John 1:1" })
    await pass(ALL_UP)
    show({ theme: theme(), words: "John 1:2" })
    await pass(100)
    drawn.length = 0
    show({ theme: theme(), words: "John 1:1" })
    await pass(ALL_UP)
    expect(least("John 1:1")).toBe(0)
    expect(drawn.at(-1)!).toEqual({ words: "John 1:1", shown: 1 })
  })
})
