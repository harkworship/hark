// @vitest-environment jsdom
import { Activity, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>(() => new Promise(() => {})),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import { useBibleStore, type BibleState } from "@/stores/bible-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { MediaItem, ScheduleItem } from "@/types"
import type { Presentation } from "@/types/presentation"
import { startFileDropGuard } from "@/engine/file-drop"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { pass } from "@/test/clock"
import { cutText } from "@/test/cut-text"
import { looseLabels } from "@/test/hidden-labels"
import { clickInto, doubleClick, pointAt, press, tabTo } from "@/test/keys"
import { menuItem, mountEnv, openMenu, settle } from "./builder/test-helpers"
import { SchedulePanel } from "./schedule-panel"

const media: MediaItem = {
  id: "m1",
  kind: "image",
  src: "",
  path: "/tmp/m1.png",
  name: "Welcome",
  fit: "cover",
} as MediaItem
const item = { id: "i1", kind: "media", source: "manual", media } as unknown as ScheduleItem

describe("schedule row", () => {
  let root: Root

  beforeEach(() => {
    useOutputStore.setState({ outputOpen: true })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [item], liveItem: null, highlightedId: null })
    scheduleActions.takeItem("i1")
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("shows an item on a double-click, but not on one that lands on Remove", async () => {
    useBroadcastStore.getState().clearProgram()
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="0"]')!
    const remove = row.querySelector('button[aria-label^="Remove"]')!
    await act(async () => remove.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    expect(useBroadcastStore.getState().program).toBeNull()
    await act(async () => doubleClick(row))
    expect(useBroadcastStore.getState().program).not.toBeNull()
  })

  it("adds a sound background only while its setting is on, and says how it looks", async () => {
    mountEnv()
    useSettingsStore.setState({ soundBackground: false })
    await act(async () => root.render(<SchedulePanel />))
    const more = document.querySelector('button[aria-haspopup="menu"]')!
    const row = () => document.querySelector('[data-schedule-idx="1"]')
    openMenu(more)
    expect(menuItem("Clear schedule")).toBeDefined()
    expect(menuItem("Add sound background")).toBeUndefined()
    act(() => useSettingsStore.setState({ soundBackground: true, soundLook: "waves" }))
    await act(async () => menuItem("Add sound background")!.click())
    await settle()
    expect(row()!.textContent).toContain("Sound background")
    expect(row()!.textContent).toContain("Waves · Match background")
    act(() => useSettingsStore.setState({ soundBackground: false }))
    expect(row()!.textContent).toContain("Off in Settings")
  })

  it("keeps the On air and Next tags' hidden words in their rows, which scroll", async () => {
    const next = { ...item, id: "i2" } as ScheduleItem
    useScheduleStore.setState({ items: [item, next] })
    scheduleActions.selectItem("i2")
    await act(async () => root.render(<SchedulePanel />))
    expect(document.querySelector('[data-slot="next-tag"]')!.className).toContain("sr-only")
    expect(looseLabels(document.body)).toEqual([])
  })

  it("keeps the On air tag when the item on air is heard", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="0"]')!
    const tag = () => row.querySelector('[data-slot="on-air-tag"]')
    expect(tag()?.textContent).toBe("On air")
    expect(tag()!.className).toContain("bg-live")
    // On air is the tag alone: no red edge, tint or pulsing dot on the row.
    expect(row.className).not.toMatch(/border-live|bg-live/)
    expect(row.querySelector('[data-slot="live-dot"]')).toBeNull()

    await act(async () => useScheduleStore.setState({ highlightedId: "i1" }))
    expect(tag()?.textContent).toBe("On air")
    expect(row.className).toContain("inset-ring-hear/50")
    expect(row.className).not.toContain("bg-hear")
  })

  it("shows the Remove button when it has keyboard focus", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="0"]')!
    const remove = row.querySelector<HTMLButtonElement>('button[aria-label="Remove Welcome"]')!
    expect(row.className).toMatch(/\bgroup\b/)
    // Hover alone would leave it invisible to a keyboard user who tabs to it.
    expect(remove.className).toContain("group-focus-within:opacity-100")
    expect(remove.className).toContain("focus-visible:shadow-focus")
  })

  it("pulses a dot, not the label, when Hark hears a row that is not on air", async () => {
    const heard = {
      id: "i2",
      kind: "media",
      source: "ai-direct",
      media: { ...media, id: "m2", name: "Offering" },
    } as unknown as ScheduleItem
    useScheduleStore.setState({ items: [item, heard], highlightedId: "i2" })
    await act(async () => root.render(<SchedulePanel />))

    const row = document.querySelector('[data-schedule-idx="1"]')!
    expect(row.className).toContain("inset-ring-hear/50")
    expect(row.className).toContain("bg-hear/15")
    const label = [...row.querySelectorAll("span")].find((s) => s.textContent === "Offering")!
    const badge = row.querySelector('[data-slot="ai-mark"]')!
    expect(badge.textContent).toBe("AI")
    // Nothing that holds the label or the badge may fade.
    for (const el of [label, badge]) {
      for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
        expect(n.className, n.tagName).not.toMatch(/animate-/)
      }
    }
    expect(row.querySelector('[data-slot="heard-dot"]')!.className).toContain("animate-pulse")
  })
})

describe("schedule row content", () => {
  let root: Root
  const verse = { translation_id: 7, book_name: "John", chapter: 3, verse: 16, text: "For God" }
  const rows = [
    {
      id: "s1",
      kind: "scripture",
      source: "manual",
      reference: "John 3:16-21",
      verses: [verse],
    },
    {
      id: "h1",
      kind: "song",
      source: "manual",
      number: 108,
      title: "Amazing Grace",
      sections: [
        { position: 1, kind: "verse", text: "a" },
        { position: 2, kind: "refrain", text: "b" },
        { position: 3, kind: "verse", text: "c" },
      ],
    },
    {
      id: "v1",
      kind: "media",
      source: "manual",
      media: { ...media, kind: "video", inPoint: 5, outPoint: 50 },
    },
    { id: "i1", kind: "media", source: "manual", media },
  ] as unknown as ScheduleItem[]
  const row = (i: number) => document.querySelector(`[data-schedule-idx="${i}"]`)!
  const lines = (i: number) =>
    [...row(i).querySelectorAll(".flex-col > span")].map((s) => s.textContent)

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useOutputStore.setState({ outputOpen: true })
    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setPreview(null)
    useBibleStore.setState({
      translations: [{ id: 7, abbreviation: "KJV" }] as BibleState["translations"],
    })
    useScheduleStore.setState({
      items: rows,
      liveItem: null,
      cuedItem: null,
      activeItemId: null,
      highlightedId: null,
    })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SchedulePanel />))
  })

  afterEach(() => act(() => root.unmount()))

  it("shows the title over a meta line of kind and one fact", () => {
    expect(lines(0)).toEqual(["John 3:16-21", "Scripture · KJV"])
    expect(lines(1)).toEqual(["Amazing Grace", "Hymn 108 · 2 verses"])
    expect(lines(2)).toEqual(["Welcome", "Video · 0:45"])
    expect(lines(3)).toEqual(["Welcome", "Image"])
    const icons = rows.map((_, i) => row(i).querySelector("svg")!.getAttribute("class"))
    for (const [i, name] of ["book-open", "music", "film", "image"].entries()) {
      expect(icons[i]).toContain(`lucide-${name}`)
    }
    // The hymn number stays in the Remove label.
    expect(row(1).querySelector('button[aria-label="Remove 108. Amazing Grace"]')).not.toBeNull()
  })

  it("keeps the verse number out of the part that is cut when a row is narrow", () => {
    expect(cutText(row(0))).toEqual(["John", "Scripture · KJV"])
  })

  it("says only what it knows about a row", async () => {
    const song = rows[1] as Extract<ScheduleItem, { kind: "song" }>
    const refrain = song.sections.filter((s) => s.kind === "refrain")
    const items = [
      { ...song, sections: refrain },
      { ...song, id: "h2", number: null, sections: song.sections.slice(0, 2) },
      { ...rows[0], id: "s2", verses: [{ ...verse, translation_id: 99 }] },
      { ...rows[2], id: "v2", media: { ...media, kind: "video" } },
    ] as unknown as ScheduleItem[]
    await act(async () => useScheduleStore.setState({ items }))
    expect(items.map((_, i) => lines(i)[1])).toEqual([
      "Hymn 108",
      "Hymn · 1 verse",
      // Its Bible was removed since, so there is no version to name.
      "Scripture",
      // Never trimmed, so its length isn't known without loading it.
      "Video",
    ])
  })

  it("has no item count in the header", () => {
    const header = document.querySelector('[data-slot="panel-header"]')!
    expect(header.textContent).toBe("Schedule")
  })

  it("tags the row loaded in Preview Next, and the selected row fills", async () => {
    await act(async () => scheduleActions.selectItem("h1"))
    const tag = row(1).querySelector('[data-slot="next-tag"]')
    expect(tag?.textContent).toBe("Next")
    expect(row(1).className).toContain("bg-sel")
    expect(row(1).className).toContain("inset-ring-sel-edge")
    expect(row(1).querySelector(".flex-col > span")!.className).toContain("text-sel-text")
    expect(document.querySelectorAll('[data-slot="next-tag"]')).toHaveLength(1)

    // Clear preview keeps the selection but Preview no longer holds the row.
    await act(async () => scheduleActions.clearCue())
    expect(row(1).querySelector('[data-slot="next-tag"]')).toBeNull()
    expect(row(1).className).toContain("bg-sel")
  })

  it("tags a clip and a slide in Preview Next too, not only words", async () => {
    const deck = {
      id: "d1",
      kind: "presentation",
      source: "manual",
      presentationId: "deck",
      title: "Notices",
      master: { elements: [] },
      slides: [{ id: "one", background: { type: "solid", color: "#000" }, elements: [] }],
    } as unknown as ScheduleItem
    await act(async () => useScheduleStore.setState({ items: [...rows, deck] }))
    for (const [id, i] of [
      ["v1", 2],
      ["d1", 4],
    ] as const) {
      await act(async () => scheduleActions.selectItem(id))
      expect(row(i).querySelector('[data-slot="next-tag"]')?.textContent, id).toBe("Next")
      expect(document.querySelectorAll('[data-slot="next-tag"]')).toHaveLength(1)
    }
  })

  it("swaps Next for On air when the row is taken", async () => {
    await act(async () => scheduleActions.takeItem("s1"))
    expect(row(0).querySelector('[data-slot="on-air-tag"]')?.textContent).toBe("On air")
    expect(row(0).querySelector('[data-slot="next-tag"]')).toBeNull()

    // Cue the hymn next: two tags on two rows.
    await act(async () => scheduleActions.selectItem("h1"))
    expect(row(0).querySelector('[data-slot="on-air-tag"]')).not.toBeNull()
    expect(row(1).querySelector('[data-slot="next-tag"]')).not.toBeNull()
  })
})

describe("schedule scroll", () => {
  let root: Root
  const other = { ...item, id: "i2", media: { ...media, id: "m2", name: "Notices" } }
  const scrolled: string[] = []

  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SchedulePanel />
        </Activity>,
      ),
    )

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    scrolled.length = 0
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? "")
    }
    document.body.innerHTML = ""
    useScheduleStore.setState({
      items: [item, other],
      liveItem: item,
      highlightedId: null,
      activeItemId: null,
    })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    show(true)
    await frame()
  })

  afterEach(() => act(() => root.unmount()))

  it("leaves a scrolled list alone when the piece comes back", async () => {
    expect(scrolled).toEqual([expect.stringContaining("Welcome")])
    scrolled.length = 0
    show(false)
    show(true)
    await frame()
    expect(scrolled).toEqual([])
  })

  it("jumps to the live item with no glide when the computer asks for less motion", async () => {
    const how: unknown[] = []
    Element.prototype.scrollIntoView = (o) => void how.push((o as ScrollIntoViewOptions).behavior)
    act(() => useScheduleStore.setState({ liveItem: other }))
    await frame()
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") }))
    act(() => useScheduleStore.setState({ liveItem: item }))
    await frame()
    vi.unstubAllGlobals()
    expect(how).toEqual(["smooth", "auto"])
  })

  it("shows the item that went live just before the piece was hidden", async () => {
    scrolled.length = 0
    act(() => useScheduleStore.setState({ liveItem: other }))
    // Hidden before the frame that scrolls.
    show(false)
    await frame()
    show(true)
    await frame()
    expect(scrolled).toEqual([expect.stringContaining("Notices")])
  })

  it("does not scroll when live goes to another item and back before the frame", async () => {
    scrolled.length = 0
    act(() => {
      useScheduleStore.setState({ liveItem: other })
      useScheduleStore.setState({ liveItem: item })
    })
    await frame()
    expect(scrolled).toEqual([])
  })

  it("brings the row that was picked into view, unless the piece only came back", async () => {
    scrolled.length = 0
    act(() => useScheduleStore.setState({ activeItemId: other.id }))
    await frame()
    expect(scrolled).toEqual([expect.stringContaining("Notices")])
    show(false)
    show(true)
    await frame()
    expect(scrolled).toHaveLength(1)
  })

  it("keeps the rows still between the two presses of a double click", () => {
    vi.useFakeTimers()
    try {
      scrolled.length = 0
      const row = document.querySelector<HTMLElement>('[data-schedule-idx="1"]')!
      act(() => pointAt(row))
      act(() => void row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })))
      expect(useScheduleStore.getState().activeItemId).toBe(other.id)
      // Something heard in between must not move them either.
      act(() => vi.advanceTimersByTime(300))
      act(() => useScheduleStore.setState({ highlightedId: item.id }))
      act(() => vi.advanceTimersByTime(190))
      expect(scrolled).toEqual([])
      act(() => vi.advanceTimersByTime(50))
      expect(scrolled).toEqual([expect.stringContaining("Notices")])
      act(() => vi.advanceTimersByTime(2000))
      expect(scrolled).toEqual([
        expect.stringContaining("Notices"),
        expect.stringContaining("Welcome"),
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it("removes one item for a double click on Remove, not the next one too", () => {
    const twice = (el: () => Element) => {
      for (const detail of [1, 2])
        act(() => void el().dispatchEvent(new MouseEvent("click", { bubbles: true, detail })))
    }
    // The next row slides up, so its button is under the second press.
    twice(() => document.querySelector('button[aria-label^="Remove"]')!)
    expect(useScheduleStore.getState().items).toEqual([other])
  })

  it("scrolls to the item heard only once the pointer is off the rows", async () => {
    vi.useFakeTimers()
    try {
      // Later than the pointer of the test before.
      act(() => vi.advanceTimersByTime(10_000))
      scrolled.length = 0
      const row = document.querySelector<HTMLElement>('[data-schedule-idx="0"]')!
      act(() => pointAt(row))
      act(() => useScheduleStore.setState({ highlightedId: other.id }))
      await pass(1000)
      expect(scrolled).toEqual([])

      // A row picked meanwhile comes into view by itself.
      act(() => useScheduleStore.setState({ activeItemId: item.id }))
      await pass(100)
      expect(scrolled).toEqual([expect.stringContaining("Welcome")])

      act(() => void row.closest(".overflow-y-auto")!.dispatchEvent(new Event("pointerleave")))
      await pass(100)
      expect(scrolled).toEqual([
        expect.stringContaining("Welcome"),
        expect.stringContaining("Notices"),
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it("scrolls only to the last of two items heard while the pointer was on the rows", async () => {
    vi.useFakeTimers()
    try {
      act(() => vi.advanceTimersByTime(10_000))
      scrolled.length = 0
      const row = document.querySelector<HTMLElement>('[data-schedule-idx="0"]')!
      act(() => pointAt(row))
      act(() => useScheduleStore.setState({ highlightedId: item.id }))
      act(() => useScheduleStore.setState({ highlightedId: other.id }))
      act(() => void row.closest(".overflow-y-auto")!.dispatchEvent(new Event("pointerleave")))
      await pass(100)
      expect(scrolled).toEqual([expect.stringContaining("Notices")])
    } finally {
      vi.useRealTimers()
    }
  })

  it("scrolls to the item heard though its light went out first, and again next time", async () => {
    vi.useFakeTimers()
    try {
      act(() => vi.advanceTimersByTime(10_000))
      scrolled.length = 0
      const rowAt = (i: number) => document.querySelector(`[data-schedule-idx="${i}"]`)!
      for (const times of [1, 2]) {
        act(() => pointAt(rowAt(0)))
        act(() => useScheduleStore.getState().flashItem(other.id))
        await pass(1900)
        expect(useScheduleStore.getState().highlightedId).toBeNull()
        expect(scrolled).toHaveLength(times - 1)
        // A row that was in view already isn't pointed out twice.
        const below = { top: 0, bottom: times === 1 ? 40 : 0 } as DOMRect
        const rect = vi.spyOn(rowAt(1), "getBoundingClientRect").mockReturnValue(below)
        await pass(200)
        expect(scrolled).toHaveLength(times)
        expect(useScheduleStore.getState().highlightedId).toBe(times === 1 ? other.id : null)
        rect.mockRestore()
        await pass(3000)
        expect(useScheduleStore.getState().highlightedId).toBeNull()
        expect(scrolled).toHaveLength(times)
      }
      expect(scrolled[1]).toContain("Notices")
    } finally {
      vi.useRealTimers()
    }
  })

  it("shows the item that went live while the piece was away", async () => {
    scrolled.length = 0
    show(false)
    act(() => useScheduleStore.setState({ liveItem: other }))
    show(true)
    await frame()
    expect(scrolled).toEqual([expect.stringContaining("Notices")])
  })
})

describe("drops on the schedule panel with the file drop guard on", () => {
  let root: Root
  let stop: () => void

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useScheduleStore.setState({ items: [], liveItem: null, highlightedId: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    stop = startFileDropGuard()
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
    usePresentationStore.setState(usePresentationStore.getInitialState())
  })

  function dropOn(el: Element, types: string[], json = "", clientY = 0) {
    const e = new MouseEvent("drop", { bubbles: true, cancelable: true, clientY })
    const dataTransfer = {
      types,
      dropEffect: "copy",
      files: types.includes("Files") ? [new File(["x"], "choir.jpg")] : [],
      getData: (type: string) => (type === "application/json" ? json : ""),
    }
    Object.defineProperty(e, "dataTransfer", { value: dataTransfer })
    act(() => void el.dispatchEvent(e))
    return e
  }

  it("still adds a dragged-in item, and a file or link dropped there does not leave Hark", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const panel = document.querySelector('[data-slot="schedule-panel"]')!
    const list = panel.querySelector(".overflow-y-auto")!

    const added = dropOn(list, ["application/json"], JSON.stringify({ kind: "media", media }))
    expect(added.defaultPrevented).toBe(true)
    expect(useScheduleStore.getState().items).toHaveLength(1)

    for (const type of ["Files", "text/uri-list"]) {
      expect(dropOn(list, [type]).defaultPrevented).toBe(true)
      expect(useScheduleStore.getState().items).toHaveLength(1)
    }
  })

  it("adds the deck that was dragged in, not another one", async () => {
    const slides = [{ id: "s1", elements: [], background: { type: "color", color: "#000" } }]
    const decks = ["easter", "harvest"].map((id) => ({ id, title: id, slides }))
    usePresentationStore.setState({ items: decks as unknown as Presentation[] })
    await act(async () => root.render(<SchedulePanel />))
    const list = document.querySelector('[data-slot="schedule-panel"] .overflow-y-auto')!
    dropOn(list, ["application/json"], JSON.stringify({ kind: "presentation", id: "harvest" }))
    expect(useScheduleStore.getState().items).toMatchObject([{ presentationId: "harvest" }])
  })

  it("keeps a scroll bar drawn over the list off each row's ×", async () => {
    useScheduleStore.setState({ items: [item] })
    await act(async () => root.render(<SchedulePanel />))
    const list = document.querySelector("[data-row]")!.closest(".overflow-y-auto")!
    // jsdom draws nothing, so this checks the classes: room beside the rows, taken from the card's edge.
    expect([...list.classList]).toEqual(expect.arrayContaining(["pr-3", "-mr-3"]))
  })

  it("puts a row last when it is let go under them all, and leaves it in the gap beside it", async () => {
    const rows = ["a", "b", "c"].map((id) => ({ ...item, id }))
    useScheduleStore.setState({ items: rows })
    await act(async () => root.render(<SchedulePanel />))
    const order = () => useScheduleStore.getState().items.map((i) => i.id)
    const list = document.querySelector('[data-slot="schedule-panel"] .overflow-y-auto')!
    document.querySelectorAll("[data-row]").forEach((row, i) => {
      row.getBoundingClientRect = () => new DOMRect(0, i * 54, 200, 52)
    })
    const row = JSON.stringify({ kind: "row", id: "a" })

    dropOn(document.querySelector('[data-row="b"]')!, ["application/json"], row, 80)
    expect(order()).toEqual(["b", "a", "c"])
    dropOn(list, ["application/json"], row, 53)
    expect(order()).toEqual(["b", "a", "c"])
    dropOn(list, ["application/json"], row, 300)
    expect(order()).toEqual(["b", "c", "a"])
  })

  it("says a file dropped there was not added, and where it goes", async () => {
    island.reset()
    await act(async () => root.render(<SchedulePanel />))
    dropOn(document.querySelector('[data-slot="schedule-panel"] .overflow-y-auto')!, ["Files"])
    expect(island.get().errors.at(-1)).toMatchObject({
      title: "Hark can't add choir.jpg to the schedule",
    })
    expect(island.get().errors.at(-1)!.detail).toMatch(/Media.*Slides/)
  })

  it("says so when something dragged from the Library is there already", async () => {
    island.reset()
    await act(async () => root.render(<SchedulePanel />))
    const list = document.querySelector('[data-slot="schedule-panel"] .overflow-y-auto')!
    const json = JSON.stringify({ kind: "media", media })
    dropOn(list, ["application/json"], json)
    expect(island.get().notice?.title).toBe("Added to the schedule")
    dropOn(list, ["application/json"], json)
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice?.title).toBe("Already in the schedule")
  })

  it("prevents a file or link dropped on the header, which takes no drops", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const header = document.querySelector('[data-slot="schedule-panel"] button')!
    expect(dropOn(header, ["Files"]).defaultPrevented).toBe(true)
    expect(dropOn(header, ["text/uri-list"]).defaultPrevented).toBe(true)
  })
})

describe("a song dropped from the library", () => {
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ""
    island.reset()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SchedulePanel />))
  })

  afterEach(() => {
    invoke.mockImplementation(() => new Promise(() => {}))
    act(() => root.unmount())
  })

  const dropSong = () =>
    act(async () => {
      const drop = new Event("drop", { bubbles: true, cancelable: true })
      const data = JSON.stringify({ kind: "song", hymnal: "sda", id: 108 })
      Object.assign(drop, { dataTransfer: { getData: () => data, types: ["application/json"] } })
      document.querySelector('[data-slot="schedule-panel"] .overflow-y-auto')!.dispatchEvent(drop)
    })

  it("goes on the schedule", async () => {
    invoke.mockResolvedValue({ id: 108, number: 108, title: "Amazing Grace", sections: [] })
    await dropSong()
    expect(invoke).toHaveBeenLastCalledWith("get_song", { hymnal: "sda", id: 108 })
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().errors).toEqual([])
  })

  it("says so when it can't be read, or is gone", async () => {
    for (const answer of [() => Promise.reject(new Error("db locked")), async () => null]) {
      island.reset()
      invoke.mockImplementation(answer)
      await dropSong()
      expect(useScheduleStore.getState().items).toEqual([])
      expect(island.get().errors.map((e) => e.title)).toEqual(["Couldn't add that song"])
    }
  })
})

describe("a row dragged up or down the schedule", () => {
  let root: Root
  const named = (id: string): ScheduleItem =>
    ({ id, kind: "media", source: "manual", media: { ...media, id: `m-${id}` } }) as ScheduleItem
  const order = () => useScheduleStore.getState().items.map((i) => i.id)
  const row = (id: string) =>
    document.querySelector(`[data-schedule-idx="${order().indexOf(id)}"]`) as HTMLElement

  /** What a drag carries, filled when it starts, as the browser does. */
  function carried() {
    const held = new Map<string, string>()
    return {
      types: held.keys(),
      setData: (type: string, data: string) => void held.set(type, data),
      getData: (type: string) => held.get(type) ?? "",
    }
  }
  function send(el: Element, name: string, dataTransfer: object, clientY = 0) {
    const e = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: 9, clientY })
    Object.assign(e, { dataTransfer })
    act(() => void el.dispatchEvent(e))
  }

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ""
    const items = ["a", "b", "c", "d"].map(named)
    useScheduleStore.setState({ items, liveItem: null, cuedItem: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SchedulePanel />))
  })

  afterEach(() => act(() => root.unmount()))

  it("lands on the row it was dropped on", () => {
    const drag = carried()
    send(row("a"), "dragstart", drag)
    send(row("c"), "drop", drag)
    expect(order()).toEqual(["b", "c", "a", "d"])
  })

  describe("shows a line where it will land", () => {
    const list = () => document.querySelector('[data-slot="schedule-panel"] .overflow-y-auto')!
    /** "above c", or null with no line up. The line hangs from a row, half a gap outside it. */
    const line = () => {
      const lines = [...document.querySelectorAll('[data-slot="drop-line"]')]
      expect(lines.length).toBeLessThan(2)
      const side = lines[0]?.classList.contains("-top-0.5") ? "above" : "below"
      return lines[0] ? `${side} ${lines[0].closest<HTMLElement>("[data-row]")!.dataset.row}` : null
    }

    beforeEach(() => {
      // Rows 52 tall and 2 apart, in a list with room under them.
      list().getBoundingClientRect = () => new DOMRect(0, 0, 200, 400)
      order().forEach((id, i) => {
        row(id).getBoundingClientRect = () => new DOMRect(0, 4 + i * 54, 200, 52)
      })
    })

    it.each([
      ["a", "c", "above d", "bcad"],
      ["a", "d", "below d", "bcda"],
      ["d", "b", "above b", "adbc"],
      ["b", "a", "above a", "bacd"],
      ["b", "b", null, "abcd"],
    ])("%s over %s", (from, over, where, after) => {
      const drag = carried()
      send(row(from), "dragstart", drag)
      expect(line()).toBeNull()
      send(row(over), "dragover", drag)
      expect(line()).toBe(where)
      send(row(over), "drop", drag)
      expect(order().join("")).toBe(after)
      expect(line()).toBeNull()
    })

    it("at the end when it is under them all, and on the line itself", () => {
      const drag = carried()
      send(row("b"), "dragstart", drag)
      send(list(), "dragover", drag, 300)
      expect(line()).toBe("below d")
      // Between c and d, where the pointer is on no row.
      send(list(), "dragover", drag, 165)
      expect(line()).toBe("above d")
      send(list(), "drop", drag, 165)
      expect(order().join("")).toBe("acbd")
    })

    it("until it leaves the list or is let go elsewhere", () => {
      const drag = carried()
      send(row("a"), "dragstart", drag)
      send(row("c"), "dragenter", drag)
      send(row("c"), "dragover", drag)
      // On to the next row, which it goes onto before it leaves this one.
      send(row("d"), "dragenter", drag)
      send(row("c"), "dragleave", drag)
      expect(line()).toBe("above d")
      // Out of the window so fast that the pointer was last seen over the list.
      send(row("d"), "dragleave", drag, 170)
      expect(line()).toBeNull()
      send(row("c"), "dragover", drag)
      send(row("a"), "dragend", drag)
      expect(line()).toBeNull()
      // Something from the Library lands on no row.
      send(row("c"), "dragover", carried())
      expect(line()).toBeNull()
    })
  })

  it("is still the one that moves when a row above it went meanwhile", () => {
    const drag = carried()
    send(row("b"), "dragstart", drag)
    act(() => useScheduleStore.getState().removeItem("a"))
    send(row("d"), "drop", drag)
    expect(order()).toEqual(["c", "d", "b"])
  })

  it("moves nothing when it was itself removed meanwhile", () => {
    const drag = carried()
    send(row("b"), "dragstart", drag)
    act(() => useScheduleStore.getState().removeItem("b"))
    send(row("a"), "drop", drag)
    expect(order()).toEqual(["a", "c", "d"])
  })

  it("is forgotten when let go outside, so the next thing dropped only adds itself", () => {
    send(row("a"), "dragstart", carried())
    const picture = carried()
    picture.setData("application/json", JSON.stringify({ kind: "media", media }))
    send(row("c"), "drop", picture)
    expect(order().slice(0, 4)).toEqual(["a", "b", "c", "d"])
    expect(order()).toHaveLength(5)
  })
})

describe("the schedule from the keyboard", () => {
  let root: Root
  let stopKeys: () => void
  const hymn = {
    id: "hymn",
    kind: "song",
    source: "manual",
    number: 108,
    title: "Amazing Grace",
    sections: ["a", "b", "c"].map((text, i) => ({ position: i + 1, kind: "verse", text })),
  }
  const picture = (id: string) => ({
    id,
    kind: "media",
    source: "manual",
    media: { ...media, id: `m-${id}`, name: id },
  })
  const rows = [hymn, picture("one"), picture("two"), picture("three")]
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!
  const focused = () => (document.activeElement as HTMLElement).dataset.row
  const inTabOrder = () => [...document.querySelectorAll('[data-row][tabindex="0"]')]
  const cued = () => useScheduleStore.getState().cuedItem?.id
  /** What the room sees. A step or a Take puts something else there. */
  const onScreen = () => {
    const s = useBroadcastStore.getState()
    return JSON.stringify([s.program, s.programMedia, useScheduleStore.getState().liveSlideIndex])
  }
  const key = (name: string) => act(async () => void press(document.activeElement!, name))

  beforeEach(async () => {
    mountEnv()
    document.body.innerHTML = ""
    stopKeys = startKeymap()
    useOutputStore.setState({ outputOpen: true })
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({
      items: rows as unknown as ScheduleItem[],
      liveItem: null,
      highlightedId: null,
    })
    // On its second verse, so the page's arrows have a way to go both ways.
    scheduleActions.takeItem("hymn")
    scheduleActions.nextSlide()
    scheduleActions.selectItem("one")
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SchedulePanel />))
  })

  afterEach(() => {
    act(() => root.unmount())
    stopKeys()
  })

  it("is one Tab stop, on the selected row, and the arrows move from there", async () => {
    const room = onScreen()
    expect(inTabOrder()).toEqual([row("one")])
    act(() => tabTo(row("one")))
    await key("ArrowDown")
    expect(focused()).toBe("two")
    expect(inTabOrder()).toEqual([row("two")])
    // Its Remove is the next Tab, and no other row's is.
    const removes = [...document.querySelectorAll<HTMLElement>('button[aria-label^="Remove"]')]
    expect(removes.filter((b) => b.tabIndex === 0)).toEqual([row("two").querySelector("button")])
    await key("End")
    expect(focused()).toBe("three")
    await key("ArrowDown")
    expect(focused()).toBe("three")
    await key("Home")
    expect(focused()).toBe("hymn")
    await key("ArrowUp")
    expect(focused()).toBe("hymn")
    // Moving cues nothing and shows nothing.
    expect(cued()).toBe("one")
    expect(onScreen()).toBe(room)
  })

  it.each([
    ["Enter", "Enter"],
    ["Space", " "],
  ])("%s puts the row in Preview, and nothing on screen", async (_name, pressed) => {
    const room = onScreen()
    act(() => tabTo(row("one")))
    await key("ArrowDown")
    await key(pressed)
    expect(cued()).toBe("two")
    expect(onScreen()).toBe(room)
    expect(focused()).toBe("two")
  })

  it.each(["altKey", "ctrlKey", "metaKey"])(
    "leaves a key held with %s to the computer",
    async (held) => {
      act(() => tabTo(row("one")))
      for (const name of ["ArrowDown", "End"]) {
        await act(async () => void press(document.activeElement!, name, { [held]: true }))
        expect(focused(), name).toBe("one")
      }
      await key("ArrowDown")
      expect(focused()).toBe("two")
    },
  )

  it("leaves the page its keys after a click on a row", async () => {
    await act(async () => clickInto(row("two")))
    const room = onScreen()
    await key("ArrowDown")
    expect(focused()).toBe("two")
    expect(onScreen()).not.toBe(room)
    await key(" ")
    expect(useBroadcastStore.getState().programMedia?.name).toBe("two")
  })

  it("opens the row's menu, and Remove leaves focus on the row after it", async () => {
    act(() => tabTo(row("one")))
    await key("ArrowDown")
    act(() => void row("two").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })))
    expect(document.querySelector('[role="menu"]')!.textContent).toContain("two")
    await act(async () => menuItem("Remove from schedule")!.click())
    await settle()
    expect(useScheduleStore.getState().items.map((i) => i.id)).toEqual(["hymn", "one", "three"])
    expect(focused()).toBe("three")
    const room = onScreen()
    await key(" ")
    expect(cued()).toBe("three")
    expect(onScreen()).toBe(room)
  })

  it("gives the keys back to the row when its menu closes on Send to Preview", async () => {
    act(() => tabTo(row("one")))
    await key("End")
    act(() => void row("three").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })))
    await act(async () => menuItem("Send to Preview")!.click())
    await settle()
    expect(cued()).toBe("three")
    expect(focused()).toBe("three")
    const room = onScreen()
    await key("Enter")
    expect(onScreen()).toBe(room)
  })

  it("keeps focus in the list when Remove on the row is pressed", async () => {
    act(() => tabTo(row("three").querySelector("button")!))
    await act(async () => row("three").querySelector("button")!.click())
    expect(focused()).toBe("two")
  })

  it("draws only the rows that changed when another is picked or reached", async () => {
    const drawn = new Set<string>()
    const watched = rows.slice(1).map((r) => ({
      ...r,
      get media() {
        drawn.add(r.id)
        return (r as ReturnType<typeof picture>).media
      },
    }))
    const items = [hymn, ...watched, picture("four")] as unknown as ScheduleItem[]
    await act(async () => useScheduleStore.setState({ items }))
    drawn.clear()
    await act(async () => scheduleActions.selectItem("two"))
    expect(drawn).toEqual(new Set(["one", "two"]))
    drawn.clear()
    act(() => tabTo(row("two")))
    await key("End")
    expect(focused()).toBe("four")
    expect(drawn).toEqual(new Set(["two"]))
  })
})
