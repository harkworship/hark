// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { PreviewPanel } from "./preview-panel"
import { useBroadcastStore, useScheduleStore, scheduleActions } from "@/stores"
import { summaryDeck, startSummaryDeck } from "@/engine/summary-deck"
import { startDeckFollow } from "@/stores/schedule-store"
import { soundMedia } from "@/lib/sound-background"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { Verse } from "@/types"

const verse = (v: number): Verse => ({
  id: v,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: v,
  text: `verse ${v}`,
})

/** Open a piece's More the way a mouse does, and list its items. */
async function openMore(label: string) {
  const more = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  await act(async () => {
    more.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
  })
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

describe("Preview piece", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    document.body.innerHTML = ""
    scheduleActions.clearCue()
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], activeItemId: null, liveItem: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
  })

  const header = () => document.querySelector<HTMLElement>('[data-slot="panel-header"]')!
  const controls = () => document.querySelector<HTMLElement>('[data-slot="preview-controls"]')!
  const control = (name: string) =>
    [...controls().querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
    )!

  it("says when the sound background is off, and can be shown once it is turned on", async () => {
    useSettingsStore.setState({ soundBackground: false })
    useScheduleStore.getState().addMedia(soundMedia())
    scheduleActions.selectItem(useScheduleStore.getState().items[0]!.id)
    await act(async () => root.render(<PreviewPanel />))
    expect(document.body.textContent).toContain("Sound background is off")
    expect(document.querySelector('[data-slot="next-tag"]')).toBeNull()
    expect(control("Show").disabled).toBe(true)

    const turnOn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Turn on",
    )!
    await act(async () => turnOn.click())
    expect(document.body.textContent).not.toContain("Sound background is off")
    expect(control("Show").disabled).toBe(false)
    act(() => useSettingsStore.setState({ soundBackground: false }))
  })

  it("keeps the header to the title and More, with Clear preview in More", async () => {
    scheduleActions.cueVerse(verse(16), "John 3:16")
    await act(async () => root.render(<PreviewPanel />))

    expect(header().textContent).toBe("Preview")
    expect(
      [...header().querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Preview options"])

    const items = await openMore("Preview options")
    expect(items.map((i) => i.textContent)).toEqual(["Clear preview"])
    await act(async () => items[0].click())
    expect(useBroadcastStore.getState().preview).toBeNull()
    expect(useScheduleStore.getState().cuedItem).toBeNull()
  })

  it("puts Show alone in the row under the monitor", async () => {
    await act(async () => root.render(<PreviewPanel />))
    const content = document.querySelector('[data-slot="preview-content"]')!
    // Monitor on top, the 40px row at the bottom, at least 8 apart.
    expect(content.className).toContain("justify-between")
    expect(content.className).toContain("gap-2")
    expect([...content.children].map((c) => c.getAttribute("data-slot"))).toEqual([
      "monitor",
      "preview-controls",
    ])
    expect(controls().className).toContain("h-10")

    const names = [...controls().querySelectorAll("button")].map(
      (b) => b.getAttribute("aria-label") ?? b.textContent,
    )
    // The schedule keys and Slides step Preview, so Show stands alone.
    expect(names).toEqual(["Show"])
    expect(control("Show").dataset.variant).toBe("default")
    expect(control("Show").className).toContain("h-10")
  })

  it("Show takes Preview to the screen, as Take did", async () => {
    await act(async () => root.render(<PreviewPanel />))
    expect((control("Show") as HTMLButtonElement).disabled).toBe(true)

    act(() => scheduleActions.cueVerse(verse(16), "John 3:16"))
    expect((control("Show") as HTMLButtonElement).disabled).toBe(false)
    expect(control("Show").title).toBe("Show (Enter)")
    await act(async () => control("Show").click())
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:16\b/)
  })

  it("keeps Show's word and drops its icons and the key hint when the row is narrow", async () => {
    // jsdom has no container queries, so this checks the classes.
    await act(async () => root.render(<PreviewPanel />))
    expect(controls().className).toContain("@container/controls")
    for (const icon of control("Show").querySelectorAll("svg")) {
      expect(icon.getAttribute("class")).toContain("@max-[224px]/controls:hidden")
    }
    const hint = controls().querySelector('[data-slot="preview-key-hint"]')!
    expect(hint.textContent).toBe("or press Enter")
    expect(hint.className).toContain("hidden")
    expect(hint.className).toContain("@min-[448px]/controls:inline")
  })

  it("draws the monitor with a hairline ring and a Next tag, and fits the frame in it", async () => {
    scheduleActions.cueVerse(verse(16), "John 3:16")
    await act(async () => root.render(<PreviewPanel />))
    const monitor = document.querySelector<HTMLElement>('[data-slot="monitor"]')!
    expect(monitor.className).toContain("bg-[#050508]")
    expect(monitor.className).toContain("rounded-md")
    expect(monitor.className).toContain("aspect-[11/6]")
    expect(monitor.className).toContain("[container-type:size]")
    const ring = monitor.querySelector('[data-slot="monitor-ring"]')!
    expect(ring.getAttribute("class")).toContain("inset-ring-hairline")
    expect(monitor.querySelector('[data-slot="monitor-tag"]')!.textContent).toBe("Next")

    const frame = monitor.firstElementChild!
    expect(frame.className).toContain("w-[min(100cqw,100cqh*16/9)]")
    expect(frame.className).not.toMatch(/(^|\s)w-full(\s|$)/)
  })

  it("starts a trimmed video at its in-point, the picture the room will see first", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    scheduleActions.cueMedia({
      id: "clip",
      kind: "video",
      name: "Clip",
      src: "/clip.mp4",
      path: "/clip.mp4",
      fit: "contain",
      loop: false,
      mute: false,
      inPoint: 12,
    })
    await act(async () => root.render(<PreviewPanel />))
    const video = document.querySelector("video")!
    Object.defineProperty(video, "readyState", { value: 1 })
    act(() => void video.dispatchEvent(new Event("loadedmetadata")))
    expect(video.currentTime).toBe(12)
  })

  it("takes Next off the words on a small monitor", async () => {
    // jsdom has no layout, so this checks the class.
    scheduleActions.cueVerse(verse(16), "John 3:16")
    await act(async () => root.render(<PreviewPanel />))
    const tag = document.querySelector('[data-slot="monitor-tag"]')!
    expect(tag.textContent).toBe("Next")
    expect(tag.classList).toContain("@max-[280px]/room:sr-only")
  })

  it("shows no tag while Preview is empty", async () => {
    await act(async () => root.render(<PreviewPanel />))
    expect(document.querySelector('[data-slot="monitor-tag"]')).toBeNull()
    expect(document.querySelector('[data-slot="empty-state"]')).not.toBeNull()
  })

  it("shows the theme chip only while Preview holds the summary deck", async () => {
    const stopFollow = startDeckFollow()
    const stopDeck = startSummaryDeck()
    try {
      const sum = useSermonSummaryStore.getState()
      sum.reset()
      sum.applyResult("One.\n\nTwo.", ["One.", "Two."], 100, Date.now(), "Sermon")
      summaryDeck.add()
      const chip = () =>
        [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Theme"))

      scheduleActions.cueVerse(verse(16), "John 3:16")
      await act(async () => root.render(<PreviewPanel />))
      expect(chip()).toBeUndefined()

      summaryDeck.cue()
      await act(async () => {})
      expect(chip()?.textContent).toContain("Theme · Notes")
    } finally {
      stopDeck()
      stopFollow()
      useSermonSummaryStore.getState().reset()
    }
  })
})
