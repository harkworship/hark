// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import type { Song, Verse } from "@/types"
import { ProgramPanel } from "./program-panel"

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
    expect(focusable).toEqual(["Black", "Show output", "Previous slide", "Next slide"])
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
