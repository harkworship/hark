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

import { outputs, startOutputEvents } from "@/engine/outputs"
import { mainSwitch } from "@/engine/main-switch"
import { ScreensMenu } from "@/components/broadcast/screens-menu"
import { HARK_LOOK, startAlert } from "@/lib/alert"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { useAlerts } from "@/stores/alert-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import { useUiStore } from "@/stores/ui-store"
import { press } from "@/test/keys"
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

  it("marks the old frame in amber, never red, and says it in the row a strip keeps", async () => {
    await reload()
    const place = host.querySelector('[data-slot="program-place"]')!
    expect(place.textContent).toBe("Still on the room screen")
    expect(place.className).toContain("text-warning")
    const ring = host.querySelector('[data-slot="monitor-ring"]')!
    expect(ring.className).toContain("inset-ring-warning")
    expect(ring.className).not.toContain("inset-ring-live")
    expect(host.querySelector('[data-slot="program-dot"]')!.className).toContain("bg-warning")

    await act(async () => black().click())
    expect(place.textContent).toBe("")
    expect(ring.className).not.toContain("inset-ring-warning")
    expect(host.querySelector('[data-slot="program-dot"]')).toBeNull()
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

  it("doesn't say Hark reloaded while a slow computer is still clearing the room", async () => {
    backend.frame = null
    await reload()
    // What was up went out from this window, so the room kept nothing from before.
    const sent = { verse: { reference: "John 3:16", segments: [] }, media: null, slide: null }
    await act(async () => {
      for (const h of backend.listeners.get("live-output-changed")!) h({ payload: sent })
    })
    expect(useOutputStore.getState()).toMatchObject({ retainedOnAir: true, retainedKept: false })
    expect(title()).toBe("Nothing on screen")
    expect(host.querySelector('[data-slot="program-dot"]')).toBeNull()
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

/** Open a piece's More the way a mouse does, and list its items. */
async function openMore(label: string) {
  const more = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  await act(async () => {
    more.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
  })
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

describe("On screen piece", () => {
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
    useOutputStore.setState({ outputOpen: false, retainedOnAir: false })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  const header = () => document.querySelector<HTMLElement>('[data-slot="panel-header"]')!
  const controls = () => document.querySelector<HTMLElement>('[data-slot="program-controls"]')!
  const place = () => controls().querySelector('[data-slot="program-place"]')!.textContent
  const button = (name: string) =>
    [...controls().querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
    )

  it("keeps the header to the title and More, with the Main screen's switch in More", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(header().textContent).toBe("On screen")
    expect(
      [...header().querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["On screen options"])
    const items = await openMore("On screen options")
    expect(items.map((i) => i.textContent)).toEqual(["Turn on main screen"])
  })

  describe("the main screen in More", () => {
    const toggle = vi.spyOn(outputs, "toggle")
    const asked = () => document.querySelector('[data-slot="popover-content"]')?.textContent
    // The menu hands focus back from a timer once it has gone.
    const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))
    const open = () =>
      act(async () =>
        root.render(
          <>
            <ProgramPanel />
            <ScreensMenu>
              <button type="button">Screens</button>
            </ScreensMenu>
          </>,
        ),
      )
    beforeEach(() => {
      toggle.mockReset()
      toggle.mockResolvedValue(undefined)
    })
    afterEach(() => {
      act(() => useUiStore.getState().closeScreensMenu())
      mainSwitch.keepOn()
    })

    it("turns it on with one press", async () => {
      await open()
      const [item] = await openMore("On screen options")
      await act(async () => item.click())
      expect(toggle).toHaveBeenCalledExactlyOnceWith("live")
      expect(asked()).toBeUndefined()
    })

    it("asks under Screens before it turns off, since the room would see the desktop", async () => {
      useOutputStore.setState({ outputOpen: true })
      await open()
      const [item] = await openMore("On screen options")
      expect(item.textContent).toBe("Turn off main screen…")
      await act(async () => item.click())
      await settle()
      expect(toggle).not.toHaveBeenCalled()
      expect(asked()).toContain("Turn off the main screen?")
      expect(document.activeElement?.textContent).toBe("Keep it on")
    })

    it("asks the same way when the menu is worked from the keyboard", async () => {
      useOutputStore.setState({ outputOpen: true })
      await open()
      const more = document.querySelector<HTMLElement>('[aria-label="On screen options"]')!
      more.focus()
      await act(async () => void press(more, "Enter"))
      const item = document.querySelector<HTMLElement>('[role="menuitem"]')!
      await act(async () => void press(item, "Enter"))
      await settle()
      expect(toggle).not.toHaveBeenCalled()
      expect(asked()).toContain("Turn off the main screen?")
      expect(document.activeElement?.textContent).toBe("Keep it on")
    })
  })

  it("puts the place and Clear slide in the row under the monitor", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    const content = document.querySelector('[data-slot="program-content"]')!
    expect(content.className).toContain("justify-between")
    expect([...content.children].map((c) => c.getAttribute("data-slot"))).toEqual([
      "monitor",
      "program-controls",
    ])
    expect(controls().className).toContain("h-10")
    // DOM order is the order on screen, so Tab follows it.
    expect(
      [...controls().children].map((c) => c.getAttribute("aria-label") ?? c.textContent),
    ).toEqual(["Verse 1 · 1 of 3", "Clear slide"])
    // Slides and ↑ ↓ step the screen, so the row has no arrows.
    expect(button("Previous slide")).toBeUndefined()
    expect(button("Clear slide")!.dataset.variant).toBe("secondary")
    expect(button("Clear slide")!.className).toContain("border-control-edge")
    // The place label fills the row and gives way first.
    const label = controls().querySelector('[data-slot="program-place"]')!
    expect(label.className).toContain("flex-1")
    expect(label.className).toContain("truncate")
  })

  it("follows the screen's place as the part on screen steps", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    // Named as Slides names it, so the operator can find it in the hymnal.
    expect(place()).toBe("Verse 1 · 1 of 3")
    await act(async () => scheduleActions.liveAdvance(1))
    expect(place()).toBe("Refrain · 2 of 3")
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
    await act(async () => scheduleActions.liveAdvance(-1))
    expect(place()).toBe("Verse 1 · 1 of 3")
  })

  it("counts the verses of a hymn with no refrain", async () => {
    const verses = [1, 2, 3, 4].map((n) => ({
      position: n - 1,
      label: `Verse ${n}`,
      kind: "verse" as const,
      text: `line ${n}`,
    }))
    scheduleActions.cueSong({ ...SONG, sections: verses }, 2)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    expect(place()).toBe("Verse 3 of 4")
  })

  it("counts the song theme's title slide", async () => {
    const base = BUILTIN_THEMES[1]
    const theme = { ...base, id: "song-title", song: { ...songDesignOf(base), titleSlide: true } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [theme], songThemeId: theme.id })
    try {
      const two = { ...SONG, sections: SONG.sections.slice(0, 2) }
      scheduleActions.cueSong(two, 1)
      scheduleActions.commitLive()
      await act(async () => root.render(<ProgramPanel />))

      // Title, stanza 1 and stanza 2.
      expect(place()).toBe("Verse 1 · 2 of 3")
    } finally {
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("names a single verse instead of counting", async () => {
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))

    expect(place()).toBe(useBroadcastStore.getState().program!.reference)
  })

  it("Clear slide takes the screen to black, and is off with nothing on screen", async () => {
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    const clear = button("Clear slide") as HTMLButtonElement
    expect(clear.title).toBe("Clear slide")
    expect(clear.disabled).toBe(false)

    await act(async () => clear.click())
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(clear.disabled).toBe(true)
    expect(place()).toBe("")
  })

  it("drops the slide count once Clear slide takes a song off screen", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    expect(place()).toBe("Verse 1 · 1 of 3")

    await act(async () => (button("Clear slide") as HTMLButtonElement).click())
    expect(document.body.textContent).toContain("Nothing on screen")
    expect(place()).toBe("")
  })

  it("counts no slides while a countdown is up over the song", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    expect(place()).toBe("Verse 1 · 1 of 3")

    await act(async () =>
      useBroadcastStore.getState().startCountdown({
        message: "Service starts in",
        endsAtEpochMs: Date.now() + 600_000,
        onZero: "hold",
      }),
    )
    expect(place()).toBe("")
  })

  it("names what is up instead of counting the last item's slides", async () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    const { program } = useBroadcastStore.getState()
    useBroadcastStore.getState().setProgram({ ...program!, reference: "Psalm 23:1" })
    await act(async () => root.render(<ProgramPanel />))

    expect(place()).toBe("Psalm 23:1")
  })

  it("says the screen is blank, what is held and what brings it back", async () => {
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    const words = () =>
      [...document.querySelectorAll('[data-slot="empty-state"] p')].map((p) => p.textContent)

    await act(async () => useBroadcastStore.getState().toggleBlack())
    expect(words()).toEqual([
      "Screen is blank",
      "B brings John 3:16 back. Or take something from Preview to show it.",
    ])
    // A strip has no room for that, so its row says it. Nothing is wrong, so not in amber.
    expect(place()).toBe("Screen is blank. B brings John 3:16 back.")
    expect(controls().querySelector('[data-slot="program-place"]')!.className).not.toContain(
      "text-warning",
    )

    await act(async () => useBroadcastStore.getState().toggleBlack())
    expect(words()).toEqual([])
    await act(async () => useBroadcastStore.getState().clearProgram())
    expect(words()[0]).toBe("Nothing on screen")
  })

  it("keeps Clear slide's name when a narrow row makes it a circle", async () => {
    // jsdom has no container queries, so this checks the classes.
    await act(async () => root.render(<ProgramPanel />))
    const NARROW = "@max-[304px]/controls:"
    expect(controls().className).toContain("@container/controls")
    const clear = button("Clear slide")!
    expect(clear.className).toContain(`${NARROW}size-10`)
    expect(clear.className).toContain(`${NARROW}px-0!`)
    const label = [...clear.querySelectorAll("span")].find((s) => s.textContent === "Clear slide")!
    expect(label.className).toContain(`${NARROW}sr-only`)
  })

  it("keeps every tag over the picture on a solid fill, so a white slide can't show through", async () => {
    // jsdom draws nothing, so this checks the classes.
    useOutputStore.setState({ outputOpen: true })
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    const tag = () => document.querySelector('[data-slot="monitor"] [data-slot="monitor-tag"]')!
    const fills = () => tag().className.match(/(?<=^|\s)bg-\S+/g)
    expect(tag().textContent).toBe("On air")
    expect(fills()).toEqual(["bg-live"])

    await act(async () => useOutputStore.setState({ outputOpen: false }))
    expect(tag().textContent).toBe("Room screen off")
    expect(fills()).toEqual(["bg-control"])
  })

  it("takes On air off the words on a small monitor, and keeps Room screen off there", async () => {
    // jsdom has no layout, so this checks the classes. The ring still says it is on air.
    useOutputStore.setState({ outputOpen: true })
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    const tag = () => document.querySelector('[data-slot="monitor"] [data-slot="monitor-tag"]')!
    expect(tag().textContent).toBe("On air")
    expect(tag().classList).toContain("@max-[280px]/room:sr-only")

    // Something is wrong, so this one stays.
    await act(async () => useOutputStore.setState({ outputOpen: false }))
    expect(tag().textContent).toBe("Room screen off")
    expect(tag().className).not.toContain("sr-only")
  })

  it("keeps a slide that wipes or pushes in under the tag and the ring", async () => {
    // Those transitions lift their layer. jsdom draws nothing, so this checks
    // that the picture keeps its layers to itself.
    useOutputStore.setState({ outputOpen: true })
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    const picture = document.querySelector('[data-slot="monitor"]')!.firstElementChild!
    expect(picture.classList).toContain("isolate")
  })

  it("counts an alert as on air by itself, and takes it off from the header", async () => {
    useOutputStore.setState({ outputOpen: true })
    await act(async () => root.render(<ProgramPanel />))
    const ring = () => document.querySelector('[data-slot="monitor-ring"]')!.getAttribute("class")
    const band = () => document.querySelector("[data-alert-band]")?.textContent
    const up = startAlert("a", "Lunch is ready", HARK_LOOK, { size: 72, passMs: null }, Date.now())
    await act(async () => useAlerts.setState({ up }))
    expect(ring()).toContain("inset-ring-live")
    expect(band()).toBe("Lunch is ready")
    expect(document.body.textContent).not.toContain("Nothing on screen")

    // Behind Blank the room sees nothing, but the alert can still be removed.
    await act(async () => useAlerts.setState({ up: { ...up, hidden: true } }))
    expect(ring()).not.toContain("inset-ring-live")
    expect(band()).toBeUndefined()
    const remove = [...header().querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Remove alert"),
    )!
    await act(async () => remove.click())
    expect(useAlerts.getState().up).toBeNull()
    expect(header().textContent).toBe("On screen")
  })

  it("rings the monitor in live red with an On air tag only while something is on air", async () => {
    useOutputStore.setState({ outputOpen: true })
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    await act(async () => root.render(<ProgramPanel />))
    const monitor = document.querySelector<HTMLElement>('[data-slot="monitor"]')!
    const ring = () => monitor.querySelector('[data-slot="monitor-ring"]')!.getAttribute("class")
    const tag = () => monitor.querySelector('[data-slot="monitor-tag"]')!.textContent
    expect(ring()).toContain("inset-ring-3")
    expect(ring()).toContain("inset-ring-live")
    expect(tag()).toBe("On air")

    // With Main and its NDI feed off the room sees nothing, so no red.
    await act(async () => useOutputStore.setState({ outputOpen: false }))
    expect(ring()).toContain("inset-ring-warning")
    expect(ring()).not.toContain("inset-ring-live")
    expect(tag()).toBe("Room screen off")
    await act(async () => useOutputStore.setState({ outputOpen: true }))

    await act(async () => useBroadcastStore.getState().clearProgram())
    expect(ring()).toContain("inset-ring-hairline")
    expect(ring()).not.toContain("inset-ring-live")
    expect(monitor.querySelector('[data-slot="monitor-tag"]')).toBeNull()

    // The monitor is a size container and the frame takes the widest 16:9
    // box that fits both its width and its height.
    expect(monitor.className).toContain("[container-type:size]")
    expect(monitor.className).toContain("min-h-0")
    const frame = monitor.firstElementChild!
    expect(frame.className).toContain("w-[min(100cqw,100cqh*16/9)]")
    expect(frame.className).toContain("aspect-video")
    expect(frame.className).not.toMatch(/(^|\s)w-full(\s|$)/)
  })
})
