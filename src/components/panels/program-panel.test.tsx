// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// A small backend: it keeps the live frame across a reload of this window and
// tells every listener when the frame changes, as live_output.rs does.
const backend = vi.hoisted(() => ({
  frame: null as Record<string, unknown> | null,
  listeners: new Map<string, Set<(e: { payload: unknown }) => void>>(),
}))
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
  invoke: vi.fn((cmd: string, args?: { payload?: Record<string, unknown> }) => {
    if (cmd === "live_output_is_open") return Promise.resolve(true)
    if (cmd === "get_live_output") return Promise.resolve(backend.frame)
    if (cmd === "set_live_output") {
      backend.frame = args?.payload ?? null
      for (const h of backend.listeners.get("live-output-changed") ?? [])
        h({ payload: backend.frame })
    }
    return Promise.resolve(null)
  }),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, h: (e: { payload: unknown }) => void) => {
    const set = backend.listeners.get(event) ?? new Set()
    set.add(h)
    backend.listeners.set(event, set)
    return Promise.resolve(() => set.delete(h))
  }),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { startOutputEvents } from "@/engine/outputs"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import type { Song, Verse } from "@/types"
import { ProgramPanel } from "./program-panel"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void = () => {}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  // John 3:16 went to the room screen before the control window reloaded.
  backend.frame = {
    verse: { reference: "John 3:16", segments: [{ text: "For God so loved", verseNumber: 16 }] },
    media: null,
    slide: null,
    countdown: null,
  }
  useOutputStore.setState({ outputOpen: false, retainedOnAir: false })
  useBroadcastStore.setState({
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
    preBlackProgram: null,
    preBlackMedia: null,
    preBlackSlide: null,
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  stop()
  stop = () => {}
  act(() => root.unmount())
  host.remove()
})

/** Start as the reloaded window does, and wait for the backend's answers. */
async function reload() {
  stop = startOutputEvents()
  await act(async () => root.render(<ProgramPanel />))
  for (let i = 0; i < 3; i++) await act(async () => {})
}

const title = () => host.querySelector('[data-slot="empty-state"] p')?.textContent
const black = () =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Black")!

describe("On screen after the control window reloads", () => {
  it("says the room still shows the old frame, and Black clears it", async () => {
    await reload()
    expect(useOutputStore.getState()).toMatchObject({ outputOpen: true, retainedOnAir: true })
    expect(title()).toBe("Still on the room screen")
    expect(black().disabled).toBe(false)

    await act(async () => black().click())
    // The room frame is empty now, and the panel is back to its plain words.
    expect(backend.frame).toMatchObject({ verse: null, media: null, slide: null, countdown: null })
    expect(useOutputStore.getState().retainedOnAir).toBe(false)
    expect(title()).toBe("Nothing on screen")
    expect(black().disabled).toBe(true)
  })

  it("is back to normal once something new is taken", async () => {
    await reload()
    expect(title()).toBe("Still on the room screen")
    useBroadcastStore.setState({
      preview: { reference: "Psalm 23:1", segments: [{ text: "The Lord", verseNumber: 1 }] },
    })
    await act(async () => useBroadcastStore.getState().take())
    expect(host.querySelector('[data-slot="empty-state"]')).toBeNull()
    await act(async () => black().click())
    expect(title()).toBe("Nothing on screen")
  })

  it("says nothing is on screen when the room frame was empty", async () => {
    backend.frame = null
    await reload()
    expect(title()).toBe("Nothing on screen")
    expect(black().disabled).toBe(true)
  })
})

const SONG: Song = {
  id: 7,
  number: 7,
  title: "Test Hymn",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "line a" },
    { position: 1, label: "Refrain", kind: "refrain", text: "ref a" },
    { position: 2, label: "Verse 2", kind: "verse", text: "line b" },
  ],
}

const VERSE: Verse = {
  id: 1,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: 16,
  text: "For God so loved the world",
}

// jsdom has no container queries, so these check the classes that switch the
// header to compact controls. Measured in Chrome, the title and full controls
// with a 200/300 counter need 376px inside the header's padding, so they go
// compact below 25rem (400px). The layout itself is not measured here.
const NARROW = "@max-[25rem]/panel-header:"

describe("program header", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // The monitor sizes itself with a ResizeObserver, which jsdom lacks.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  const header = () => document.querySelector<HTMLElement>('[data-slot="panel-header"]')!
  const button = (name: string) =>
    [...header().querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
    )

  function expectCompactLabels() {
    for (const name of ["Black", "Show output"]) {
      const b = button(name)!
      expect(b, name).toBeDefined()
      expect(b.className).toContain(`${NARROW}size-6`)
      expect(b.className).toContain(`${NARROW}px-0!`)
      // The label leaves the layout but still names the button.
      const label = [...b.querySelectorAll("span")].find((s) => s.textContent === name)!
      expect(label.className).toContain(`${NARROW}sr-only`)
    }
    // The title stays on one line and the group may wrap under it.
    expect(header().className).toContain("flex-wrap")
    expect(header().firstElementChild!.className).toContain("whitespace-nowrap")
  }

  it("switches a multi-slide item's controls to compact ones in a narrow header", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(button("Previous slide")).toBeDefined()
    expect(button("Next slide")).toBeDefined()
    expect(header().textContent).toContain("1/3")
    expectCompactLabels()
    const group = button("Black")!.parentElement!
    expect(group.className).toContain(`${NARROW}gap-1`)
  })

  it("counts the song theme's title slide and keeps Next on for the last stanza", async () => {
    const base = BUILTIN_THEMES[1]
    const theme = { ...base, id: "song-title", song: { ...songDesignOf(base), titleSlide: true } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [theme], songThemeId: theme.id })
    try {
      const two = { ...SONG, sections: SONG.sections.slice(0, 2) }
      scheduleActions.cueSong(two, 1)
      scheduleActions.commitLive()
      await act(async () => root.render(<ProgramPanel />))

      // Title, stanza 1 and stanza 2: slide 2 of 3, so one more to go.
      expect(header().textContent).toContain("2/3")
      expect((button("Next slide") as HTMLButtonElement).disabled).toBe(false)
    } finally {
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("wraps the step and output controls as separate groups", async () => {
    // A 300-slide item at slide 200: compact, the controls are 153px wide but
    // a 1024px window leaves 136px, so one row would clip the left arrow.
    const slides = Array.from({ length: 300 }, (_, i) => ({
      position: i,
      label: `Verse ${i + 1}`,
      kind: "verse" as const,
      text: `line ${i}`,
    }))
    scheduleActions.cueSong({ ...SONG, sections: slides }, 199)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(header().textContent).toContain("200/300")
    const step = button("Previous slide")!.parentElement!
    const output = button("Black")!.parentElement!
    expect(step.contains(button("Black")!)).toBe(false)
    expect(output.contains(button("Previous slide")!)).toBe(false)
    expect(step.parentElement).toBe(output.parentElement)
    expect(step.parentElement!.className).toContain("flex-wrap")
  })

  it("keeps a 160px header to two rows and fits the frame in the body", async () => {
    // Measured in headless Chrome at a 1024x600 window (panel 162x155) with
    // a 200/300 counter: the controls row used to wrap into two rows under the
    // title, leaving a 40px body under a 77px frame. Now the header is 65px,
    // the body 64px and the frame 71x40.
    const slides = Array.from({ length: 300 }, (_, i) => ({
      position: i,
      label: `Verse ${i + 1}`,
      kind: "verse" as const,
      text: `line ${i}`,
    }))
    scheduleActions.cueSong({ ...SONG, sections: slides }, 199)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    // Below 14rem the wrapper and the controls row dissolve, so the step and
    // output groups wrap as header items: output on the title row, step on
    // the second row.
    const TWO_ROW = "@max-[14rem]/panel-header:"
    expect(header().className).toContain("[&>div]:contents")
    // The header is the container, so a container variant on it never applies.
    expect(header().className).not.toContain("@max-")
    expect(header().children).toHaveLength(2)
    const step = button("Previous slide")!.parentElement!
    const output = button("Black")!.parentElement!
    expect(step.parentElement!.className).toContain(`${TWO_ROW}contents`)
    expect(step.className).toContain(`${TWO_ROW}basis-full`)
    expect(output.className).toContain(`${TWO_ROW}ml-auto`)

    // The body is a size container and the frame takes the widest 16:9 box
    // that fits both its width and its height.
    const panel = document.querySelector('[data-slot="program-panel"]')!
    const body = panel.lastElementChild!
    const frame = body.firstElementChild!
    expect(body.className).toContain("[container-type:size]")
    expect(body.className).toContain("min-h-0")
    expect(frame.className).toContain("w-[min(100cqw,100cqh*16/9)]")
    expect(frame.className).toContain("aspect-video")
    expect(frame.className).not.toMatch(/(^|\s)w-full(\s|$)/)
  })

  it("puts the header controls in the DOM in the order they show", async () => {
    // Below 14rem the output buttons sit on the title row and the step group
    // on the row under it. Wider, both share one row in the same order. No
    // `order` utility moves a group, so Tab visits Black and the output
    // button before the arrows at every width.
    scheduleActions.cueSong(SONG, 1)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    const focusable = [...header().querySelectorAll("button")].map(
      (b) => b.getAttribute("aria-label") ?? b.title,
    )
    expect(focusable).toEqual([
      "Black",
      "Show output",
      "On screen options",
      "Previous slide",
      "Next slide",
    ])
    for (const el of header().querySelectorAll("*")) {
      expect(el.getAttribute("class") ?? "", el.outerHTML.slice(0, 60)).not.toMatch(
        /(^|[\s:])order-/,
      )
    }
    const output = button("Black")!.parentElement!
    const step = button("Previous slide")!.parentElement!
    expect(output.nextElementSibling).toBe(step)
  })

  it("switches a single-slide item's controls to compact ones in a narrow header", async () => {
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(button("Previous slide")).toBeUndefined()
    expectCompactLabels()
  })
})
