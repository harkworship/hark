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
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Clear slide")!

describe("On screen after the control window reloads", () => {
  it("says the room still shows the old frame, and Clear slide clears it", async () => {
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
// footer to compact controls and the rest of the layout by its structure.
const NARROW = "@max-[22rem]/program-footer:"

describe("program piece", () => {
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
  const footer = () => document.querySelector<HTMLElement>('[data-slot="program-footer"]')!
  const button = (name: string) =>
    [...footer().querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name,
    )

  /** Open the ··· menu from the keyboard, as Radix wants a pointer it jsdom lacks. */
  async function openMenu() {
    const trigger = header().querySelector<HTMLButtonElement>('[data-slot="piece-menu"]')!
    await act(async () => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      )
    })
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  }

  it("holds Black and Show output in the ··· menu, not in the header", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(header().querySelectorAll("button")).toHaveLength(1)
    const items = await openMenu()
    expect(items.map((i) => i.textContent)).toEqual(["Black", "Show output"])
    await act(async () => items[0].click())
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("says Slide 1 of 3 and steps the live slide with the round arrows", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(footer().textContent).toContain("Slide 1 of 3")
    expect((button("Previous slide") as HTMLButtonElement).disabled).toBe(true)
    await act(async () => button("Next slide")!.click())
    expect(footer().textContent).toContain("Slide 2 of 3")
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
  })

  it("shows the tally edge and the On air tag only while on air", async () => {
    await act(async () => root.render(<ProgramPanel />))
    const monitor = () =>
      document.querySelector<HTMLElement>('[data-slot="program-monitor"]')!.firstElementChild!
    expect(monitor().className).not.toContain("border-live")
    expect(document.querySelector('[data-slot="badge"]')).toBeNull()

    scheduleActions.cueSong(SONG, 0)
    await act(async () => scheduleActions.commitLive())
    expect(monitor().className).toContain("border-live")
    expect(document.querySelector('[data-slot="badge"]')!.textContent).toBe("On air")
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
      expect(footer().textContent).toContain("Slide 2 of 3")
      expect((button("Next slide") as HTMLButtonElement).disabled).toBe(false)
    } finally {
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("keeps a long item's counter and Clear slide in the footer, which drops the label when narrow", async () => {
    const slides = Array.from({ length: 300 }, (_, i) => ({
      position: i,
      label: `Verse ${i + 1}`,
      kind: "verse" as const,
      text: `line ${i}`,
    }))
    scheduleActions.cueSong({ ...SONG, sections: slides }, 199)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(footer().textContent).toContain("Slide 200 of 300")
    const clear = button("Clear slide")!
    expect(clear.className).toContain(`${NARROW}size-10`)
    expect(clear.className).toContain(`${NARROW}px-0!`)
    // The label leaves the layout but still names the button.
    const label = [...clear.querySelectorAll("span")].find((x) => x.textContent === "Clear slide")!
    expect(label.className).toContain(`${NARROW}sr-only`)
    // The footer wraps rather than clipping.
    expect(footer().className).toContain("flex-wrap")
  })

  it("puts the footer controls in the order they show, with no order utilities", async () => {
    scheduleActions.cueSong(SONG, 1)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    const focusable = [...footer().querySelectorAll("button")].map(
      (b) => b.getAttribute("aria-label") ?? b.title,
    )
    expect(focusable).toEqual(["Previous slide", "Next slide", "Clear slide"])
    for (const el of footer().querySelectorAll("*")) {
      expect(el.getAttribute("class") ?? "", el.outerHTML.slice(0, 60)).not.toMatch(
        /(^|[\s:])order-/,
      )
    }
  })

  it("fits the frame to both the body's width and height", async () => {
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(button("Previous slide")).toBeUndefined()
    const body = document.querySelector('[data-slot="program-monitor"]')!
    const frame = body.firstElementChild!
    expect(body.className).toContain("[container-type:size]")
    expect(body.className).toContain("min-h-0")
    expect(frame.className).toContain("w-[min(100cqw,100cqh*16/9)]")
    expect(frame.className).toContain("aspect-video")
    expect(frame.className).not.toMatch(/(^|\s)w-full(\s|$)/)
  })
})
