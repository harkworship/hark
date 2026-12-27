// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) =>
    Promise.resolve(cmd.startsWith("list_") || cmd.startsWith("search_") ? [] : null),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { forcedColorRules } from "@/test/forced-colors"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import type { Song } from "@/types"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Segments } from "@/components/broadcast/alert-fields"
import { SchedulePanel } from "./schedule-panel"
import { SlideStrip } from "./slide-strip"

// Contrast Themes repaint backgrounds as Canvas and borders and text in one
// colour, so states drawn with a tint, a border colour or a red dot vanish.
// jsdom cannot match the forced-colors query, so these tests read the rules
// in index.css and check that each one picks out the live or selected element
// on the real panels and leaves its neighbours alone.
const rules = forcedColorRules()
const decl = (sel: string) => rules.get(sel)?.replace(/\s+/g, " ") ?? ""

const song = (id: number, title: string): Song =>
  ({
    id,
    hymnalSlug: "sda",
    number: id,
    title,
    sections: [
      { position: 0, label: "Verse 1", kind: "verse", text: `${title} one` },
      { position: 1, label: "Verse 2", kind: "verse", text: `${title} two` },
    ],
  }) as Song

describe("forced colours on the panels", () => {
  let root: Root

  beforeEach(() => {
    // The room sees it only while a screen is on.
    useOutputStore.setState({ outputOpen: true })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, highlightedId: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("fills the chosen segment with Highlight and leaves the others", () => {
    const sel = '[data-slot="segment"][data-state="checked"]'
    const options = [
      [15, "15 s"],
      [30, "30 s"],
    ] as const
    act(() =>
      root.render(<Segments label="Leaves after" value={30} options={options} onPick={() => {}} />),
    )
    expect([...document.querySelectorAll(sel)].map((e) => e.textContent)).toEqual(["30 s"])
    expect(decl(sel)).toContain("background: Highlight")
  })

  it("edges the live schedule row and the part on screen in Highlight and keeps the On air red", async () => {
    const schedule = useScheduleStore.getState()
    schedule.addSong(song(1, "Praise"))
    schedule.addSong(song(2, "Amazing"))
    scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
    await act(async () =>
      root.render(
        <>
          <SchedulePanel />
          <SlideStrip />
        </>,
      ),
    )

    const rows = document.querySelectorAll("[data-schedule-idx]")
    const parts = document.querySelectorAll('[data-slot="slide-list"][data-side="screen"] button')
    expect(rows).toHaveLength(2)
    expect(parts).toHaveLength(2)
    const live = [...document.querySelectorAll("[data-live]")]
    expect(live).toEqual([rows[0], parts[0]])
    // The row says On air in a red tag that keeps its colours. The part says
    // on screen in its name, and its half is named On screen.
    const tag = rows[0].querySelector('[data-slot="on-air-tag"]')!
    expect(tag.textContent).toBe("On air")
    expect(tag.className).toContain("forced-color-adjust-none")
    expect(parts[0].getAttribute("aria-label")).toContain("on screen")
    expect(document.querySelectorAll('[data-slot="live-dot"]')).toHaveLength(1)

    expect(decl("[data-live]")).toContain("border-width: 3px")
    expect(decl("[data-live]")).toContain("border-color: Highlight")
    expect(decl('[data-slot="live-dot"]')).toContain("forced-color-adjust: none")

    // The next song waits in Preview. Its held part gets a dashed edge.
    const held = document.querySelector(
      '[data-slot="slide-list"][data-side="preview"] [data-state="in-preview"]',
    )
    expect(held).not.toBeNull()
    expect(decl('[data-slot="slide-list"] [data-state="in-preview"]')).toContain("dashed")

    // Black takes the item off air. The row and part lose the Highlight edge.
    await act(async () => useBroadcastStore.getState().clearProgram())
    expect(document.querySelectorAll("[data-live]")).toHaveLength(0)
    expect(document.querySelectorAll('[data-slot="live-dot"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-slot="on-air-tag"]')).toHaveLength(0)
  })

  it.each(["image", "video"] as const)(
    "edges the live %s bar in Highlight and keeps its dot red",
    async (kind) => {
      useScheduleStore.getState().addMedia({
        id: "m1",
        kind,
        src: "asset://m1",
        path: "/m1",
        name: "Welcome",
        fit: "cover",
        loop: false,
        mute: true,
      })
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      await act(async () => root.render(<SlideStrip />))

      const live = [...document.querySelectorAll("[data-live]")]
      expect(live).toHaveLength(1)
      expect(live[0].querySelector('[data-slot="live-media-bar"]')).not.toBeNull()
      expect(document.querySelectorAll('[data-slot="live-dot"]')).toHaveLength(1)

      await act(async () => useBroadcastStore.getState().toggleBlack())
      expect(document.querySelectorAll("[data-live]")).toHaveLength(0)
      expect(document.querySelectorAll('[data-slot="live-dot"]')).toHaveLength(0)
    },
  )

  it("fills the active tab with Highlight", async () => {
    await act(async () =>
      root.render(
        <Tabs defaultValue="songs">
          <TabsList>
            <TabsTrigger value="songs">Songs</TabsTrigger>
            <TabsTrigger value="verses">Verses</TabsTrigger>
          </TabsList>
        </Tabs>,
      ),
    )
    const active = '[data-slot="tabs-trigger"][data-state="active"]'
    const triggers = [...document.querySelectorAll('[data-slot="tabs-trigger"]')]
    expect(triggers.filter((t) => t.matches(active))).toEqual([triggers[0]])

    const d = decl(active)
    expect(d).toContain("forced-color-adjust: none")
    expect(d).toContain("background: Highlight")
    expect(d).toContain("color: HighlightText")
    expect(decl(`${active} *`)).toContain("color: HighlightText")
  })
})
