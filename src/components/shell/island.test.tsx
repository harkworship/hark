// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string) => Promise<unknown>>(() => Promise.resolve(null)),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

const { retryScreen } = vi.hoisted(() => ({ retryScreen: vi.fn() }))
vi.mock("@/engine/screen-watch", async (actual) => ({
  ...(await actual<typeof import("@/engine/screen-watch")>()),
  retryScreen,
}))

import { desks } from "@/desks/store"
import { HEARD_MS, island, SETTLE_MS, type Heard } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { outputs, startOutputEvents } from "@/engine/outputs"
import { sermon, startSermonLoop } from "@/engine/sermon"
import { sermonTimer } from "@/engine/sermon-timer"
import { startTranscriptionEvents, transcription } from "@/engine/transcription"
import { NDI_FEED_OFF, useNdiFeeds } from "@/stores/ndi-store"
import { useOutputStore } from "@/stores/output-store"
import { SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { listen } from "@tauri-apps/api/event"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { BroadcastState } from "@/stores/broadcast/state"
import { scheduleActions } from "@/stores/schedule-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import type { VerseRenderData } from "@/types"
import { ProgramPanel } from "@/components/panels/program-panel"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { SettingsDialog } from "@/components/settings/settings-dialog"
import { hotkeys } from "@/lib/hotkeys-live"
import { openSettings } from "@/lib/settings-dialog"
import { useSettingsStore } from "@/stores/settings-store"
import { useCloudStore } from "@/stores/cloud-store"
import { loadSettingsSections } from "@/test/settings-sections"
import { Island } from "./island"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

function mount() {
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<Island />))
}

function unmount() {
  act(() => root.unmount())
  host.remove()
}

beforeEach(() => {
  // Only the clock is faked, so Show can wait out its settle time.
  vi.useFakeTimers({ toFake: ["Date"] })
  island.reset()
  useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
  useBroadcastStore.setState({
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
    preBlackProgram: null,
    preBlackMedia: null,
    preBlackSlide: null,
    preBlackCountdown: null,
    cover: "none",
  })
  mount()
})

afterEach(() => {
  unmount()
  island.reset()
  hotkeys.resetAll()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The island portals itself onto the body, so look for it there. */
const page = () => document.body
const text = () => page().textContent ?? ""
const verse = (reference: string): VerseRenderData => ({ reference, segments: [] })
const button = (name: string) =>
  [...page().querySelectorAll("button")].find(
    (b) => b.textContent?.includes(name) || b.getAttribute("aria-label") === name,
  )
const card = () => page().querySelector('[role="group"]')
const settle = () => vi.setSystemTime(Date.now() + SETTLE_MS)

function item(key: string, seq: number, extra?: Partial<Heard>): Heard {
  return {
    key,
    seq,
    kind: "verse",
    title: key,
    text: "",
    preview: vi.fn(),
    show: vi.fn(),
    ...extra,
  }
}

/** A layer from a z-N class. */
const z = (el: Element) => Number(/(?:^|\s)z-(\d+)(?:\s|$)/.exec(el.className)?.[1])

/** Open a shared dialog on the body, as the app's dialogs mount. */
function openDialog(title = "Settings", flush = false) {
  const node = document.body.appendChild(document.createElement("div"))
  const dialog = createRoot(node)
  act(() =>
    dialog.render(
      <Dialog open>
        <DialogContent flush={flush}>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogContent>
      </Dialog>,
    ),
  )
  return {
    close() {
      act(() => dialog.unmount())
      node.remove()
    },
  }
}

/** Wait for the island's focus watcher, which runs after the DOM changes. */
const flush = () => act(() => Promise.resolve())
/** Wait out Radix's timers, which watch for outside presses and hand focus back. */
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))
/** A mouse press on the dialog's dimmed backdrop, as the webview sends it. */
const pressBackdrop = () =>
  act(async () => {
    page()
      .querySelector('[data-slot="dialog-overlay"]')!
      .dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }))
  })

describe("Island", () => {
  it("hides the clock when the row is short of room, and brings it back when there is room", () => {
    // jsdom lays nothing out, so the row's widths are made up: 740 px in full,
    // and 30 px less for each thing it has given up.
    let room = 700
    const seen = new Map<Element, () => void>()
    vi.stubGlobal(
      "ResizeObserver",
      class {
        run: () => void
        constructor(run: () => void) {
          this.run = run
        }
        observe(el: Element) {
          seen.set(el, this.run)
        }
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0))
    const flags = (el: Element) => Object.keys((el as HTMLElement).dataset).length
    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(() => room)
    const scrollWidth = vi
      .spyOn(HTMLElement.prototype, "scrollWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return Math.max(740 - 30 * flags(this), room)
      })
    try {
      unmount()
      mount()
      const section = page().querySelector('[data-slot="island"]')!
      const row = section.querySelector<HTMLElement>(".group\\/row")!
      expect(row.dataset).toHaveProperty("noword")
      // scrollWidth leaves out what runs into the row's own padding, so it has none.
      expect(row.className).not.toMatch(/(?:^|\s)p[xlr]?-/)

      // A resized window is fitted at once. A frame later the row would already
      // have been drawn too wide.
      const frames = vi.fn(() => 1)
      vi.stubGlobal("requestAnimationFrame", frames)
      room = 760
      seen.get(section)!()
      expect(flags(row)).toBe(0)
      expect(frames).not.toHaveBeenCalled()
      vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0))

      // A clock that gains a digit resizes its part of the row.
      room = 520
      seen.get(row.lastElementChild!)!()
      expect(row.dataset).toHaveProperty("noclock")
    } finally {
      clientWidth.mockRestore()
      scrollWidth.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it("gives up room for Remote or the desk's edit buttons, only in a small window and only while they show", () => {
    const wide = () => page().querySelector('[data-slot="island"]')!.hasAttribute("data-wide-side")
    expect(wide()).toBe(false)
    act(() => useRemoteStore.setState({ servers: { ...SERVERS_OFF, running: true } }))
    expect(wide()).toBe(true)
    // Wider windows have a slot of their own, which a bare data-wide-side width would beat.
    for (const c of page().querySelector('[data-slot="island"]')!.className.split(" "))
      if (c.includes("data-wide-side:")) expect(c).toMatch(/^max-\[1279px\]:/)

    act(() => useRemoteStore.setState({ servers: SERVERS_OFF }))
    expect(wide()).toBe(false)

    act(() => desks.toggleEdit())
    expect(wide()).toBe(true)
    act(() => desks.finishEdit())
    expect(wide()).toBe(false)
  })

  it("keeps the chapter and verse whole when a verse name is short of room", () => {
    const parts = (name: string) =>
      [...page().querySelectorAll(`[title="${name}"] > span`)].map((s) => s.textContent)
    const onAir = (reference: string) =>
      act(() => useBroadcastStore.setState({ program: verse(reference) }))

    onAir("I Thessalonians 5:23-24 (KJV)")
    expect(parts("I Thessalonians 5:23-24 (KJV)")).toEqual([
      "I Thessalonians",
      " 5:23-24",
      " (KJV)",
    ])
    const [book, verses, version] = page().querySelectorAll(
      '[title="I Thessalonians 5:23-24 (KJV)"] > span',
    )
    expect(book.className).toContain("text-ellipsis")
    expect(verses.className).toBe("shrink-0")
    expect(version.className).toContain("group-data-[noversion]/row:hidden")

    onAir("Song of Solomon 2:1")
    expect(parts("Song of Solomon 2:1")).toEqual(["Song of Solomon", " 2:1"])
    // Anything that isn't a verse is one name, cut at its end.
    onAir("Hymn 108 (SDAH)")
    expect(parts("Hymn 108 (SDAH)")).toEqual([])
    expect(page().querySelector('[title="Hymn 108 (SDAH)"]')!.textContent).toBe("Hymn 108 (SDAH)")
  })

  it("keeps which verse of a hymn is up when its name is short of room", () => {
    const show = (song: NonNullable<VerseRenderData["song"]>, reference: string) =>
      act(() =>
        useBroadcastStore.setState({ program: { reference, segments: [{ text: "Words" }], song } }),
      )
    const parts = (name: string) => [...page().querySelectorAll(`[title="${name}"] > span`)]
    const words = (name: string) => parts(name).map((s) => s.textContent)
    const hymn = { kind: "verse", label: "Verse 3", title: "Amazing Grace", number: 14 }

    show(hymn, "Amazing Grace · #14 · Verse 3")
    expect(words("Amazing Grace · #14 · Verse 3")).toEqual([
      "Amazing Grace",
      " · #14",
      " · Verse 3",
    ])
    const [title, number, part] = parts("Amazing Grace · #14 · Verse 3")
    // jsdom has no layout, so this checks which part gives way.
    expect(title!.className).toBe("min-w-0 overflow-hidden text-ellipsis")
    expect(number!.className).toContain("group-data-[noversion]/row:hidden")
    expect(part!.classList).toContain("shrink-0")

    // A song with no number, and one with a dot in its title.
    show({ ...hymn, title: "Joy", number: null, label: "Chorus" }, "Joy · Chorus")
    expect(words("Joy · Chorus")).toEqual(["Joy", " · Chorus"])
    show({ ...hymn, title: "Holy · Holy" }, "Holy · Holy · #14 · Verse 3")
    expect(words("Holy · Holy · #14 · Verse 3")).toEqual(["Holy · Holy", " · #14", " · Verse 3"])
    act(() => useBroadcastStore.setState({ program: null }))
  })

  it("says whether Hark is listening and offers to start", () => {
    expect(text()).toContain("Listening")
    expect(button("Start listening")).toBeUndefined()
    act(() =>
      useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" }),
    )
    expect(text()).not.toContain("Listening")
    expect(button("Start listening")).toBeDefined()
  })

  it("stops listening when the meter is clicked", async () => {
    const stop = vi.spyOn(transcription, "stop").mockResolvedValue()
    const meter = button("Listening. Stop listening")!
    expect(meter.title).toBe("Stop listening")
    await act(async () => meter.click())
    expect(stop).toHaveBeenCalledOnce()
  })

  it("keeps the meter a plain readout while connecting", () => {
    act(() =>
      useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "connecting" }),
    )
    expect(text()).toContain("Connecting…")
    expect(button("Stop listening")).toBeUndefined()
  })

  it("hugs its content, with no room kept for an empty side", () => {
    const row = page().querySelector('[data-slot="island"] .h-13 > div')!
    expect(row.className).not.toContain("1fr")
    const [, right] = [...row.children].filter(
      (c) => c.tagName === "SPAN" && c.className.includes("gap-3"),
    )
    // Nothing on the right before the service starts, so that side is hidden.
    expect(right.childElementCount).toBe(0)
    expect(right.className).toContain("empty:hidden")
  })

  it("dims the whole window, top bar too, while the card is open, without taking clicks", () => {
    // The setup screens cover the window, dim included, until setup is done.
    act(() => useSettingsStore.setState({ setupDone: true }))
    const dim = page().querySelector('[data-slot="island-dim"]')!
    expect(dim.hasAttribute("data-open")).toBe(false)
    expect(dim.className).toContain("pointer-events-none")
    expect(dim.className).toContain("inset-0")
    act(() => island.hear(item("a", 1, { title: "John 3:16" })))
    expect(dim.hasAttribute("data-open")).toBe(true)
    // The open card is lifted off the black pieces.
    expect(page().querySelector('[data-slot="island"] [data-open]')!.className).toContain(
      "data-open:bg-raised",
    )
    act(() => island.reset())
    expect(dim.hasAttribute("data-open")).toBe(false)
    act(() => useSettingsStore.setState({ setupDone: false }))
  })

  it("says listening may still be on after a failed stop, and keeps focus on its retry", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription" ? Promise.reject("IPC bridge closed") : Promise.resolve(null),
    )
    await act(() => transcription.stop())
    expect(text()).toContain("Listening may still be on")
    expect(text()).toContain("Hark couldn't stop listening")
    expect(button("Start listening")).toBeUndefined()
    const retry = button("Try stopping again")!
    retry.focus()

    // The retry goes through, and the same button now offers to start.
    invoke.mockImplementation(() => Promise.resolve(null))
    await act(async () => {
      retry.click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(text()).not.toContain("Listening may still be on")
    expect(text()).not.toContain("couldn't stop listening")
    expect(button("Start listening")).toBe(retry)
    expect(document.activeElement).toBe(retry)
  })

  it("says Connecting until the speech provider reports it is connected", async () => {
    const handlers = new Map<string, (e: { payload: unknown }) => void>()
    vi.mocked(listen).mockImplementation((event, handler) => {
      handlers.set(event, handler as (e: { payload: unknown }) => void)
      return Promise.resolve(() => {})
    })
    const stop = startTranscriptionEvents()
    act(() =>
      useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" }),
    )
    // The start reply lands before a slow Deepgram connection does.
    await act(async () => button("Start listening")!.click())
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(text()).toContain("Connecting…")
    expect(text()).not.toContain("Listening")

    act(() =>
      handlers.get("stt_connected")!({
        payload: { session: transcription.session(), data: null },
      }),
    )
    expect(text()).toContain("Listening")
    stop()
    await act(() => transcription.stop())
    vi.mocked(listen).mockImplementation(() => Promise.resolve(() => {}))
  })

  it("says Connecting when the provider connects before the start reply lands", async () => {
    const handlers = new Map<string, (e: { payload: unknown }) => void>()
    vi.mocked(listen).mockImplementation((event, handler) => {
      handlers.set(event, handler as (e: { payload: unknown }) => void)
      return Promise.resolve(() => {})
    })
    let reply = () => {}
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "start_transcription"
        ? new Promise((resolve) => (reply = () => resolve(null)))
        : Promise.resolve(null),
    )
    const stop = startTranscriptionEvents()
    try {
      act(() =>
        useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" }),
      )
      await act(async () => button("Start listening")!.click())
      expect(text()).toContain("Connecting…")

      // Whisper's connected event beats the start reply to the webview.
      act(() =>
        handlers.get("stt_connected")!({
          payload: { session: transcription.session(), data: null },
        }),
      )
      expect(text()).toContain("Connecting…")
      expect(button("Start listening")).toBeUndefined()

      await act(async () => reply())
      expect(text()).toContain("Listening")
      expect(text()).not.toContain("Connecting…")
    } finally {
      stop()
      await act(() => transcription.stop())
      vi.mocked(listen).mockImplementation(() => Promise.resolve(() => {}))
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
    }
  })

  it("says Reconnecting, not Listening, while the speech provider is down", () => {
    act(() => useTranscriptStore.setState({ connectionStatus: "disconnected" }))
    expect(text()).toContain("Reconnecting…")
    expect(text()).not.toContain("Listening")
    act(() => useTranscriptStore.setState({ connectionStatus: "error" }))
    expect(text()).toContain("Reconnecting…")
    act(() => useTranscriptStore.setState({ connectionStatus: "connected" }))
    expect(text()).toContain("Listening")
  })

  it("says words come late while Deepgram's backup carries them", () => {
    act(() => useTranscriptStore.setState({ connectionStatus: "connected", late: true }))
    expect(text()).toContain("Listening, words late")
    expect(button("Listening, words arrive late. Stop listening")).toBeDefined()
    act(() => useTranscriptStore.setState({ late: false }))
    expect(text()).not.toContain("words late")
  })

  it("names what is on air, and what is held while the screens are blank", () => {
    expect(text()).toContain("Off air")
    act(() => useOutputStore.setState({ outputOpen: true }))
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    expect(text()).toContain("On airJohn 3:16")
    act(() => useBroadcastStore.setState({ cover: "clear" }))
    expect(text()).toContain("On airWords cleared")
    expect(text()).not.toContain("John 3:16")
    act(() =>
      useBroadcastStore.setState({
        program: null,
        preBlackProgram: verse("John 3:16"),
        cover: "black",
      }),
    )
    expect(text()).toContain("Screens blank")
    expect(text()).toMatch(/John 3:16\s+is held/)
    act(() => useOutputStore.setState({ outputOpen: false }))
  })

  it("names a countdown and a clip on air, and still names them while the screens are blank", () => {
    const programCountdown: BroadcastState["programCountdown"] = {
      endsAtEpochMs: Date.now() + 60_000,
      message: "Welcome",
      onZero: "hold",
    }
    const programMedia = { name: "Intro.mp4" } as BroadcastState["programMedia"]
    act(() => useOutputStore.setState({ outputOpen: true }))
    act(() => useBroadcastStore.setState({ programCountdown }))
    expect(text()).toContain("On airCountdown")
    act(() =>
      useBroadcastStore.setState({
        programCountdown: null,
        preBlackCountdown: programCountdown,
        cover: "black",
      }),
    )
    expect(text()).toMatch(/Screens blankCountdown\s+is held/)

    act(() => useBroadcastStore.setState({ preBlackCountdown: null, cover: "none", programMedia }))
    expect(text()).toContain("On airIntro.mp4")
    act(() =>
      useBroadcastStore.setState({
        programMedia: null,
        preBlackMedia: programMedia,
        cover: "black",
      }),
    )
    expect(text()).toMatch(/Screens blankIntro\.mp4\s+is held/)
    act(() => useOutputStore.setState({ outputOpen: false }))
  })

  it("is not red while no screen reaches the room", () => {
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    expect(text()).toContain("Room screen offJohn 3:16")
    expect(text()).not.toContain("On air")
    act(() => useNdiFeeds.setState({ audience: { ...NDI_FEED_OFF, on: true } }))
    expect(text()).toContain("On airJohn 3:16")
    // The feed draws verses and song words only, so a video reaches nobody.
    const media = { name: "Intro.mp4" } as NonNullable<
      ReturnType<typeof useBroadcastStore.getState>["programMedia"]
    >
    act(() => useBroadcastStore.setState({ program: null, programMedia: media }))
    expect(text()).toContain("Room screen offIntro.mp4")
    act(() => useBroadcastStore.setState({ program: verse("John 3:16"), programMedia: null }))
    act(() => useNdiFeeds.setState({ audience: NDI_FEED_OFF }))
    act(() => useOutputStore.setState({ outputOpen: true }))
    expect(text()).toContain("On airJohn 3:16")
    act(() => useOutputStore.setState({ outputOpen: false }))
  })

  it("opens Set up screens on Main from the mark that says the room screen is off", () => {
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    const mark = [...document.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Room screen off"),
    )!
    expect(mark.getAttribute("aria-label")).toContain("Turn Main on in Set up screens")
    expect(mark.title).toContain("Main and its NDI feed are off")
    // The feed runs, but it can't carry a video.
    const programMedia = { name: "Intro.mp4" } as BroadcastState["programMedia"]
    act(() => useBroadcastStore.setState({ program: null, programMedia }))
    act(() => useNdiFeeds.setState({ audience: { ...NDI_FEED_OFF, on: true } }))
    expect(mark.title).toContain("Main is off, and the NDI feed carries only verses and song words")
    act(() => useNdiFeeds.setState({ audience: NDI_FEED_OFF }))
    act(() => mark.click())
    expect(useUiStore.getState().screens).toBe("main")
    act(() => useUiStore.getState().closeScreens())
  })

  it("says the room still shows its frame after a reload, not off air", async () => {
    // This window reloaded while the room screen stayed up with a verse.
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "live_output_is_open"
          ? true
          : cmd === "get_live_output"
            ? { verse: verse("John 3:16") }
            : null,
      ),
    )
    const stop = startOutputEvents()
    try {
      await act(async () => {})
      expect(useOutputStore.getState()).toMatchObject({ outputOpen: true, retainedOnAir: true })
      expect(page().textContent).toContain("Still on room screen")
      expect(page().textContent).not.toContain("Off air")
      expect(page().querySelector(".bg-live")).toBeNull()
      // The hint is in the pill's accessible name, and names the Program button.
      const pill = page().querySelector<HTMLElement>('[role="group"][aria-label^="Still on room"]')!
      expect(pill.getAttribute("aria-label")).toContain("Press Remove in On screen to take it off")
      act(() => useBroadcastStore.setState({ program: verse("Psalm 23:1") }))
      expect(page().textContent).toContain("On airPsalm 23:1")
    } finally {
      stop()
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
      useOutputStore.setState({ outputOpen: false, retainedOnAir: false })
    }
  })

  it("says off air when Program is cleared while the room still holds a frame Hark sent", async () => {
    const heard = new Map<string, (e: { payload: unknown }) => void>()
    vi.mocked(listen).mockImplementation((event, handler) => {
      heard.set(event, handler as (e: { payload: unknown }) => void)
      return Promise.resolve(() => {})
    })
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "live_output_is_open" ? true : null),
    )
    const stop = startOutputEvents()
    try {
      await act(async () => {})
      // A verse went to the room, and the backend took it.
      act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
      act(() => heard.get("live-output-changed")!({ payload: { verse: verse("John 3:16") } }))
      expect(page().textContent).toContain("On airJohn 3:16")

      // Program is cleared. Until the backend takes the empty frame, or if it
      // refuses it, it still holds the verse. Hark didn't reload, so it is off air.
      act(() => useBroadcastStore.setState({ program: null }))
      expect(useOutputStore.getState()).toMatchObject({ outputOpen: true, retainedOnAir: true })
      expect(page().textContent).toContain("Off air")
      expect(page().textContent).not.toContain("Still on room screen")
    } finally {
      stop()
      vi.mocked(listen).mockImplementation(() => Promise.resolve(() => {}))
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
      useOutputStore.setState({ outputOpen: false, retainedOnAir: false })
    }
  })

  it("opens the heard card and acts on the item on screen", () => {
    const show = vi.fn()
    act(() => {
      island.hear(item("a", 1, { title: "John 3:16", text: "For God so loved", tag: "KJV", show }))
      island.hear(item("b", 2, { title: "Romans 8:28", text: "All things work together" }))
    })

    // The newer verse only raises the count. John 3:16 stays on screen.
    expect(card()!.getAttribute("aria-label")).toBe("Heard John 3:16")
    expect(card()!.textContent).toContain("Heard · 2 of 2")
    expect(card()!.textContent).toContain("KJV")
    expect(card()!.textContent).toContain("Hides in 20 s")

    // A press right after the card changed is ignored.
    act(() => button("Show")!.click())
    expect(show).not.toHaveBeenCalled()
    settle()
    act(() => button("Show")!.click())
    expect(show).toHaveBeenCalledOnce()
    expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
    expect(text()).toContain("Heard just now")

    act(() => button("Not now")!.click())
    expect(card()).toBeNull()
  })

  it("pages between heard items and marks unsure ones as Maybe", () => {
    act(() => {
      island.hear(item("Hymn 250", 1, { kind: "song" }))
      island.hear(item("Amazing Grace", 2, { kind: "song", maybe: true }))
    })
    const label = () => card()?.getAttribute("aria-label")
    const pager = (name: string) =>
      page().querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!

    expect(label()).toBe("Heard Hymn 250")
    expect(pager("Older").getAttribute("aria-disabled")).toBe("true")
    act(() => pager("Newer").click())
    expect(label()).toBe("Maybe Amazing Grace")
    expect(text()).toContain("Maybe · 1 of 2")
  })

  it("says a lone unsure one was heard just now", () => {
    act(() => void island.hear(item("Amazing Grace", 1, { kind: "song", maybe: true })))
    expect(card()!.textContent).toContain("Maybe · heard just now")
  })

  it("keeps a pager button at its end focusable, so Enter on it can't fall through to Take", () => {
    act(() => {
      island.hear(item("John 3:16", 1))
      island.hear(item("Romans 8:28", 2))
    })
    const newer = page().querySelector<HTMLButtonElement>('[aria-label="Newer"]')!
    newer.focus()
    act(() => newer.click())
    expect(newer.getAttribute("aria-disabled")).toBe("true")
    expect(newer.disabled).toBe(false)
    expect(document.activeElement).toBe(newer)
    // Pressing it again at its end does nothing.
    act(() => newer.click())
    expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
  })

  it("keeps focus in the island when a card closes under it, and swallows the next Enter", async () => {
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      act(() => island.hear(item("John 3:16", 1)))
      const notNow = button("Not now")!
      // Tab sets the keymap's mark before focus moves, as in the app.
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      notNow.focus()
      const enter = () =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        )

      // The button gets this Enter. Its card closes and focus would drop to the page.
      enter()
      act(() => notNow.click())
      await flush()
      expect(card()).toBeNull()
      const home = document.activeElement as HTMLElement
      expect(home).not.toBe(document.body)
      expect(page().querySelector('[data-slot="island"]')!.contains(home)).toBe(true)

      enter()
      expect(take).not.toHaveBeenCalled()
      enter()
      expect(take).toHaveBeenCalledOnce()
    } finally {
      stop()
    }
  })

  it("puts only the first hit on air while Enter is held on Show", async () => {
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      const first = item("John 3:16", 1)
      const second = item("Romans 8:28", 2)
      act(() => {
        island.hear(first)
        island.hear(second)
      })
      settle()
      // Tab to Show, as in the app.
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      const show = button("Show")!
      show.focus()

      // A native button clicks on each Enter keydown nothing prevented.
      const enter = (repeat: boolean) => {
        const e = new KeyboardEvent("keydown", {
          key: "Enter",
          repeat,
          bubbles: true,
          cancelable: true,
        })
        document.activeElement!.dispatchEvent(e)
        if (!e.defaultPrevented) act(() => (document.activeElement as HTMLElement).click())
      }

      enter(false)
      expect(first.show).toHaveBeenCalledOnce()
      expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
      // Show still has focus, and the key is still down.
      expect(document.activeElement).toBe(show)
      for (let i = 0; i < 30; i++) {
        vi.setSystemTime(Date.now() + 33)
        enter(true)
      }
      await flush()
      expect(second.show).not.toHaveBeenCalled()
      expect(take).not.toHaveBeenCalled()

      // A fresh press after the key came up still works.
      enter(false)
      expect(second.show).toHaveBeenCalledOnce()
    } finally {
      stop()
    }
  })

  it("doesn't put the next verse on air when Space is held on Show while the card moves on", async () => {
    // The card's own timers run here, so the first verse can run out.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      const first = item("John 3:16", 1)
      const second = item("Romans 8:28", 2)
      act(() => island.hear(first))
      act(() => vi.advanceTimersByTime(1000))
      act(() => island.hear(second))
      expect(card()?.getAttribute("aria-label")).toBe("Heard John 3:16")
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      const show = button("Show")!
      show.focus()

      // A native button clicks when Space comes up, if nothing prevented it.
      const space = (type: "keydown" | "keyup", repeat = false) => {
        const e = new KeyboardEvent(type, {
          key: " ",
          code: "Space",
          repeat,
          bubbles: true,
          cancelable: true,
        })
        document.activeElement!.dispatchEvent(e)
        if (type === "keyup" && !e.defaultPrevented) {
          act(() => (document.activeElement as HTMLElement).click())
        }
      }

      space("keydown")
      // The first verse runs out under the held key, and the second takes its place.
      act(() => vi.advanceTimersByTime(HEARD_MS - 1000))
      expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
      for (let i = 0; i < 20; i++) {
        act(() => vi.advanceTimersByTime(33))
        space("keydown", true)
      }
      expect(document.activeElement).toBe(show)
      space("keyup")
      await flush()
      expect(first.show).not.toHaveBeenCalled()
      expect(second.show).not.toHaveBeenCalled()
      expect(take).not.toHaveBeenCalled()

      // The next press is for the verse on screen, and shows it.
      space("keydown")
      space("keyup")
      expect(second.show).toHaveBeenCalledOnce()
    } finally {
      stop()
    }
  })

  it("doesn't show a pointer press when the card moved on before it lifted", () => {
    const first = item("John 3:16", 1)
    const second = item("Romans 8:28", 2)
    act(() => {
      island.hear(first)
      island.hear(second)
    })
    settle()
    const show = button("Show")!
    act(() => show.dispatchEvent(new Event("pointerdown", { bubbles: true })))
    // The pager moves to the newer verse before the pointer lifts.
    act(() => island.turn(-1))
    expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
    settle()
    // The click follows the lift in the same task.
    window.dispatchEvent(new Event("pointerup"))
    act(() => show.click())
    expect(first.show).not.toHaveBeenCalled()
    expect(second.show).not.toHaveBeenCalled()

    // A fresh click is for the verse on screen.
    act(() => show.click())
    expect(second.show).toHaveBeenCalledOnce()
  })

  it("doesn't show a touch press whose click comes a task after it lifted", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    const first = item("John 3:16", 1)
    const second = item("Romans 8:28", 2)
    act(() => {
      island.hear(first)
      island.hear(second)
    })
    settle()
    const show = button("Show")!
    act(() => show.dispatchEvent(new Event("pointerdown", { bubbles: true })))
    act(() => island.turn(-1))
    settle()
    window.dispatchEvent(new Event("pointerup"))
    // On touch the click comes a task or more after the lift.
    act(() => vi.advanceTimersByTime(50))
    act(() => show.click())
    expect(first.show).not.toHaveBeenCalled()
    expect(second.show).not.toHaveBeenCalled()

    // A touch that never clicks lets go of its mark after the grace time.
    act(() => island.turn(1))
    act(() => show.dispatchEvent(new Event("pointerdown", { bubbles: true })))
    act(() => island.turn(-1))
    window.dispatchEvent(new Event("pointerup"))
    act(() => vi.advanceTimersByTime(500))
    settle()
    act(() => show.click())
    expect(second.show).toHaveBeenCalledOnce()
    expect(first.show).not.toHaveBeenCalled()
  })

  it("acts on a click with no press of its own after Shift+Enter moved the card on", () => {
    const stop = startKeymap()
    try {
      const first = item("John 3:16", 1)
      const second = item("Romans 8:28", 2)
      act(() => {
        island.hear(first)
        island.hear(second)
      })
      settle()
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      const show = button("Show")!
      show.focus()
      const shiftEnter = (type: "keydown" | "keyup") =>
        act(() =>
          show.dispatchEvent(
            new KeyboardEvent(type, {
              key: "Enter",
              code: "Enter",
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        )

      // The keymap takes Shift+Enter for Show, so the button never clicks.
      shiftEnter("keydown")
      expect(first.show).toHaveBeenCalledOnce()
      expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
      shiftEnter("keyup")
      settle()
      // A screen reader's default action clicks with no keydown or pointerdown.
      act(() => show.click())
      expect(second.show).toHaveBeenCalledOnce()
    } finally {
      stop()
    }
  })

  it("acts on a click with no press of its own after a rebound Show key moved the card on", () => {
    act(() => hotkeys.set("showHeard", { mod: false, alt: true, shift: false, key: "Space" }))
    const stop = startKeymap()
    try {
      const first = item("John 3:16", 1)
      const second = item("Romans 8:28", 2)
      act(() => {
        island.hear(first)
        island.hear(second)
      })
      settle()
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      const show = button("Show")!
      show.focus()
      const altSpace = (type: "keydown" | "keyup") =>
        act(() =>
          show.dispatchEvent(
            new KeyboardEvent(type, {
              key: " ",
              code: "Space",
              altKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        )

      altSpace("keydown")
      expect(first.show).toHaveBeenCalledOnce()
      expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
      altSpace("keyup")
      settle()
      act(() => show.click())
      expect(second.show).toHaveBeenCalledOnce()
    } finally {
      stop()
    }
  })

  it("prints the key that shows the heard verse, also after it is changed", () => {
    act(() => island.hear(item("John 3:16", 1)))
    const key = () => button("Show")!.querySelector("kbd")?.textContent
    expect(key()).toBe("Shift Enter")
    act(() => hotkeys.set("showHeard", { mod: false, alt: false, shift: false, key: "KeyH" }))
    expect(key()).toBe("H")
  })

  it("acts on a later click after the keymap took a press as Take and the card moved on", async () => {
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      const first = item("John 3:16", 1)
      const second = item("Romans 8:28", 2)
      act(() => {
        island.hear(first)
        island.hear(second)
      })
      settle()
      // Focus from a click, not Tab, so Enter is Take and the button never clicks.
      const preview = button("Preview")!
      preview.focus()
      const enter = (type: "keydown" | "keyup") =>
        preview.dispatchEvent(
          new KeyboardEvent(type, { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
        )
      enter("keydown")
      expect(take).toHaveBeenCalledOnce()
      act(() => island.turn(-1))
      expect(card()?.getAttribute("aria-label")).toBe("Heard Romans 8:28")
      enter("keyup")
      await act(() => new Promise((done) => setTimeout(done)))

      act(() => preview.click())
      expect(second.preview).toHaveBeenCalledOnce()
      expect(first.preview).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })

  it("waits out the Show guard after a dialog closes on a verse that changed under it", async () => {
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      act(() => island.hear(item("John 3:16", 1, { tag: "KJV", text: "For God so loved" })))
      settle()
      const dialog = openDialog()
      await flush()
      expect(island.get().hidesAt).toBeGreaterThan(0)
      // A newer lookup swaps the verse for the new translation behind the dialog.
      const niv = item("John 3:16", 2, { tag: "NIV", text: "For God so loved the world" })
      act(() => island.hear(niv))
      vi.setSystemTime(Date.now() + 5000)
      dialog.close()
      await flush()
      expect(card()?.textContent).toContain("NIV")

      const shiftEnter = () =>
        act(() =>
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        )
      shiftEnter()
      expect(niv.show).not.toHaveBeenCalled()
      settle()
      shiftEnter()
      expect(niv.show).toHaveBeenCalledOnce()
      expect(take).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })

  it("shows the heard card under an open mic problem, so its time never runs out unseen", () => {
    act(() => {
      island.setProblem({
        label: "Mic disconnected",
        title: "Hark can't hear the sermon",
        detail: "Nothing heard.",
      })
      island.hear(item("John 3:16", 1))
    })
    expect(text()).toContain("Hark can't hear the sermon")
    expect(card()?.getAttribute("aria-label")).toBe("Heard John 3:16")
  })

  it("tells screen readers what was heard in one status line that is always there", () => {
    const status = page().querySelector('[data-slot="island"] [role="status"]')!
    expect(status.textContent).toBe("")
    act(() => island.hear(item("John 3:16", 1)))
    expect(page().querySelector('[data-slot="island"] [role="status"]')).toBe(status)
    expect(status.textContent).toBe("Heard John 3:16")
  })

  it("reads warnings and errors out once, from a line a dialog doesn't hide", () => {
    const alert = page().querySelector('[data-slot="island"] [role="alert"]')!
    // Radix dialogs hide the rest of the page from screen readers, except
    // elements that carry aria-live themselves.
    expect(alert.getAttribute("aria-live")).toBe("assertive")
    expect(page().querySelector('[role="status"]')!.getAttribute("aria-live")).toBe("polite")
    act(() => island.notify({ tone: "error", title: "Could not save", detail: "Disk full" }))
    expect(alert.textContent).toBe("Could not save. Disk full")
    expect(alerts().filter((a) => a === "Could not save. Disk full")).toHaveLength(1)
  })

  /** The words on each of the island's alert lines. */
  const alerts = () =>
    [...page().querySelectorAll('[data-slot="island"] [role="alert"]')].map((a) => a.textContent)

  it("reads a lost mic out once, and keeps it there when a notice lands in the same turn", () => {
    act(() => {
      island.setProblem({
        label: "Mic disconnected",
        title: "Hark can't hear the sermon",
        detail: "Nothing heard.",
      })
      island.notify({ tone: "info", title: "Saved" })
      island.notify({ tone: "busy", title: "Importing" })
    })
    expect(text()).toContain("Hark can't hear the sermon")
    expect(alerts().filter((a) => a === "Hark can't hear the sermon. Nothing heard.")).toHaveLength(
      1,
    )
    expect(page().querySelectorAll('[role="alert"]')).toHaveLength(2)
  })

  it("reads the mic coming back once, even with a notice in the same turn", () => {
    act(() =>
      island.setProblem({
        label: "Mic disconnected",
        title: "Hark can't hear the sermon",
        detail: "Nothing heard.",
      }),
    )
    act(() => {
      island.fixProblem("Mic is back")
      island.notify({ tone: "info", title: "Saved" })
    })
    expect(text()).not.toContain("Hark can't hear the sermon")
    expect(alerts()).toContain("Mic is back")
    const status = page().querySelector('[data-slot="island"] [role="status"]')!
    expect(status.textContent).toBe("Saved")
  })

  it("drains the countdown bar from the time left, even after the card mounts again", () => {
    act(() => island.hear(item("John 3:16", 1)))
    const bar = () => page().querySelector<HTMLElement>('[data-slot="island"] .bg-hear')!
    expect(bar().style.animation).toContain(`hark-countdown ${HEARD_MS}ms linear 0ms`)
    expect(bar().className).not.toContain("motion-reduce")

    vi.setSystemTime(Date.now() + 5000)
    unmount()
    mount()
    expect(bar().style.animation).toContain(`hark-countdown ${HEARD_MS}ms linear -5000ms`)
    expect(text()).toContain("Hides in 15 s")
  })

  it("shows errors in full until each one is dismissed", () => {
    const long = "The speech provider closed the connection. ".repeat(4).trim()
    act(() => {
      island.notify({ tone: "error", title: "Could not save", detail: "Disk full" })
      island.notify({ tone: "error", title: "Speech provider down", detail: long })
      island.notify({ tone: "info", title: "Saved" })
    })
    const alerts = () => [...page().querySelectorAll('[data-slot="notice"]')]
    expect(alerts().map((a) => a.textContent)).toEqual([
      `Speech provider down${long}`,
      "Could not saveDisk full",
      "Saved",
    ])
    // Nothing is cut down to fit the row.
    const cut = [...page().querySelectorAll(".truncate")].map((el) => el.textContent)
    expect(cut.join()).not.toContain("Speech provider")

    act(() => alerts()[0]!.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!.click())
    expect(alerts().map((a) => a.textContent)).toEqual(["Could not saveDisk full", "Saved"])
  })

  it("keeps amber for what went wrong, never for what went right", () => {
    act(() => {
      for (const tone of ["success", "info", "warn", "error"] as const) {
        island.notify({ tone, title: tone, detail: "What happened" })
      }
    })
    const amber = [...page().querySelectorAll('[data-slot="notice"]')]
      .filter((line) => line.querySelector(".text-warning"))
      .map((line) => line.querySelector("p")!.textContent)
    expect(amber.sort()).toEqual(["error", "warn"])
  })

  it("shows a job's bar in Glacier with its numbers, and a failed one with an amber icon and plain words", () => {
    act(() => {
      island.notify({
        id: "job",
        tone: "busy",
        title: "Hark Builder is making Easter",
        detail: "Planning the slides, 3 of 8",
        progress: 0.4,
        action: { label: "Cancel", run: vi.fn() },
      })
    })
    const bar = page().querySelector('[role="progressbar"]')!
    expect(bar.getAttribute("aria-valuenow")).toBe("40")
    expect(bar.firstElementChild?.className).toContain("bg-action")
    expect(button("Cancel")).toBeTruthy()

    act(() => {
      island.notify({
        id: "job",
        tone: "busy",
        title: "Hark Builder is making Easter",
        detail: "Reading your notes",
        progress: null,
      })
    })
    expect(page().querySelector('[role="progressbar"]')).toBeNull()

    act(() => {
      island.notify({
        id: "job",
        tone: "error",
        title: "Hark Builder couldn't make Easter",
        detail: "Check the internet connection and try again.",
        amberIcon: true,
        action: { label: "Try again", run: vi.fn() },
      })
    })
    expect(page().querySelector('[role="progressbar"]')).toBeNull()
    const line = page().querySelector('[data-slot="notice"]')!
    expect(line.querySelector("svg")?.getAttribute("class")).toContain("text-warning")
    expect(line.querySelector("p")?.className).not.toContain("text-warning")
    expect(button("Try again")).toBeTruthy()
  })

  it("sits on the body before the app, under a dialog's dim", () => {
    const section = page().querySelector('[data-slot="island"]')!
    const portal = section.parentElement!
    expect(portal.parentElement).toBe(document.body)
    // First in tab and reading order, as it is first on screen.
    expect(portal.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // One way to show notices over a dialog: its own slot. The island stays under the dim.
    expect(section.className).not.toContain("modal-open:")
  })

  it("folds the open card back to the bar under a dialog, and keeps the bar's surface", () => {
    act(() => island.notify({ tone: "error", title: "Could not start transcription" }))
    const card = page().querySelector('[data-slot="island"] [data-open]')!
    // The status row sits on this card, so hiding it left the row with no background.
    expect(card.className).not.toContain("modal-open:invisible")
    for (const c of ["modal-open:h-full", "modal-open:w-full", "modal-open:bg-ink"])
      expect(card.className).toContain(c)
    // Only what the card opened for goes.
    expect(card.lastElementChild!.className).toContain("modal-open:hidden")
  })

  it("shows notices in a row of an open dialog, where Tab reaches them, and reads them out once", () => {
    act(() => island.notify({ tone: "error", title: "Could not start transcription" }))
    const dialog = openDialog()
    try {
      const content = page().querySelector('[data-slot="dialog-content"]')!
      const slot = content.querySelector<HTMLElement>('[data-slot="dialog-notices"]')!
      expect(slot.textContent).toContain("Could not start transcription")
      expect(slot.hidden).toBe(false)
      // A row of its own after the content, so it covers none of it.
      expect(slot.className).not.toMatch(/(^|\s)(absolute|sticky|fixed)(\s|$)/)
      expect(content.querySelector("h2")!.compareDocumentPosition(slot)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )
      // Its buttons are in the dialog, inside the focus trap.
      const dismiss = slot.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!
      expect(dismiss.className).not.toContain("hidden")
      // Only the island's alert lines speak, and the error is on one of them.
      expect(slot.querySelector("[aria-live],[role=alert],[role=status]")).toBeNull()
      const lines = [...page().querySelectorAll('[role="alert"]')]
      expect(lines.every((a) => a.closest('[data-slot="island"]'))).toBe(true)
      expect(lines.filter((a) => a.textContent === "Could not start transcription")).toHaveLength(1)

      act(() => dismiss.click())
      expect(content.querySelector('[data-slot="dialog-notices"]')).toBeNull()
    } finally {
      dialog.close()
    }
  })

  it("puts the news of what was just done above older errors in a dialog, where the slot is short", () => {
    act(() => {
      island.notify({ tone: "error", title: "Could not import Hymns.txt" })
      island.notify({ tone: "error", title: "Could not import Songs.txt" })
      island.notify({ tone: "success", title: "Imported 12 songs" })
    })
    const dialog = openDialog()
    const titles = [
      ...page().querySelectorAll('[data-slot="dialog-notices"] [data-slot="notice"] p:first-child'),
    ].map((p) => p.textContent)
    dialog.close()
    expect(titles[0]).toBe("Imported 12 songs")
    expect(titles).toHaveLength(3)
  })

  it("runs the notices edge to edge in a dialog whose content does, with one outline", () => {
    act(() => island.notify({ tone: "info", title: "Schedule cleared" }))
    const slotOf = (flush: boolean) => {
      const dialog = openDialog("Find", flush)
      const { className } = page().querySelector('[data-slot="dialog-notices"]')!
      dialog.close()
      return className.split(" ")
    }
    expect(slotOf(false)).toEqual(expect.arrayContaining(["rounded-3xl", "border"]))
    const flush = slotOf(true)
    expect(flush).toEqual(expect.arrayContaining(["rounded-none", "border-0", "border-t"]))
    expect(flush).not.toContain("rounded-3xl")
    expect(flush).not.toContain("border")
  })

  it("shows the notices in the top dialog only, and dims a dialog under another", async () => {
    act(() => island.notify({ tone: "info", title: "Imported" }))
    const under = openDialog("Manage hymnals")
    let over: { close(): void } | null = openDialog("Delete hymnal")
    try {
      await flush()
      const slots = [...page().querySelectorAll<HTMLElement>('[data-slot="dialog-notices"]')]
      expect(slots).toHaveLength(2)
      expect(slots.map((s) => s.hidden)).toEqual([true, false])
      // The top dialog's dim is on the same layer as the dialog under it and
      // comes later on the body, so it covers it.
      const overlays = [...page().querySelectorAll('[data-slot="dialog-overlay"]')]
      const contents = [...page().querySelectorAll('[data-slot="dialog-content"]')]
      expect(z(overlays[1]!)).toBeGreaterThanOrEqual(z(contents[0]!))

      over.close()
      over = null
      await flush()
      expect(slots[0]!.hidden).toBe(false)
    } finally {
      over?.close()
      under.close()
    }
  })

  it("stops the heard card's time while a dialog covers it", async () => {
    act(() => island.hear(item("John 3:16", 1)))
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    dialog.dataset.state = "open"
    await act(async () => {
      document.body.appendChild(dialog)
    })
    vi.setSystemTime(Date.now() + 60_000)
    await act(async () => dialog.remove())

    expect(island.get().heard).toHaveLength(1)
    expect(island.get().hidesAt).toBe(Date.now() + HEARD_MS)
  })

  it.each([
    [" on Esc", "esc"],
    [" on Esc after a click inside it", "click"],
    [" on a click on its backdrop", "backdrop"],
    [" on Esc after the mic list in it was clicked away", "list"],
  ] as const)(
    "gives Enter back to Fix mic when the Settings it opened from the keyboard closes%s",
    async (_, mode) => {
      const stop = startKeymap()
      const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      // Settings measures the window and its meters. jsdom has neither.
      vi.stubGlobal("matchMedia", () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }))
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === "get_audio_devices" ? [] : null))
      const settingsHost = document.body.appendChild(document.createElement("div"))
      const settingsRoot = createRoot(settingsHost)
      try {
        act(() => settingsRoot.render(<SettingsDialog />))
        await loadSettingsSections()
        act(() =>
          island.setProblem({
            label: "Mic disconnected",
            title: "Hark can't hear the sermon",
            detail: "Nothing heard.",
            action: { label: "Fix mic", run: () => openSettings("audio") },
          }),
        )
        const fix = button("Fix mic")!
        const enter = () => {
          const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
          document.activeElement!.dispatchEvent(e)
          return e
        }
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
        fix.focus()

        // The webview presses the button for an Enter the keymap lets through.
        expect(enter().defaultPrevented).toBe(false)
        await act(async () => fix.click())
        await flush()
        const dialog = page().querySelector('[role="dialog"]')!
        expect(dialog.contains(document.activeElement)).toBe(true)
        // Radix starts watching for presses outside the dialog a tick after it opens.
        await tick()
        if (mode === "click") {
          const speech = [...dialog.querySelectorAll<HTMLElement>("button")].find(
            (b) => b.textContent?.trim() === "Speech to text",
          )!
          speech.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
          speech.focus()
          await act(async () => speech.click())
          await flush()
        }
        if (mode === "list") {
          // The list scrolls to its picked item and checks pointer capture. jsdom has neither.
          Element.prototype.scrollIntoView = () => {}
          Element.prototype.hasPointerCapture = () => false
          // The operator tabs to the mic list and opens it with Enter.
          const mic = dialog.querySelector<HTMLElement>('[role="combobox"]')!
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
          mic.focus()
          await act(async () => {
            mic.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            )
          })
          await tick()
          expect(page().querySelector('[role="listbox"]')).not.toBeNull()
          // A click beside the list: with the list open only the backdrop
          // takes presses, so that is where it lands, as in Chrome.
          await pressBackdrop()
          await tick()
          expect(page().querySelector('[role="listbox"]')).toBeNull()
          expect(document.activeElement).toBe(mic)
        }

        if (mode === "backdrop") {
          await pressBackdrop()
        } else {
          await act(async () => {
            document.activeElement!.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
            )
          })
        }
        await flush()
        await tick()
        expect(page().querySelector('[role="dialog"]')).toBeNull()
        expect(document.activeElement).toBe(button("Fix mic"))

        // Enter presses Fix mic again rather than taking Preview.
        expect(enter().defaultPrevented).toBe(false)
        expect(take).not.toHaveBeenCalled()
      } finally {
        act(() => settingsRoot.unmount())
        settingsHost.remove()
        vi.unstubAllGlobals()
        delete (Element.prototype as Partial<Element>).scrollIntoView
        delete (Element.prototype as Partial<Element>).hasPointerCapture
        stop()
      }
    },
  )

  it.each([
    [" on Esc", "esc"],
    [" on Esc after a click inside Settings", "click"],
    [" on a click on the close button Tab reached", "close"],
  ] as const)(
    "gives Enter to the Settings gear when Fix mic left while its Settings was open, closed%s",
    async (_, mode) => {
      const stop = startKeymap()
      const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      // Settings measures the window and its meters. jsdom has neither.
      vi.stubGlobal("matchMedia", () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }))
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === "get_audio_devices" ? [] : null))
      const settingsHost = document.body.appendChild(document.createElement("div"))
      const settingsRoot = createRoot(settingsHost)
      try {
        // The top bar's gear opens Settings. It is not mounted here.
        act(() =>
          settingsRoot.render(
            <>
              <button aria-label="Settings" data-settings-gear onClick={() => openSettings()} />
              <SettingsDialog />
            </>,
          ),
        )
        await loadSettingsSections()
        act(() =>
          island.setProblem({
            label: "Mic disconnected",
            title: "Hark can't hear the sermon",
            detail: "Nothing heard.",
            action: { label: "Fix mic", run: () => openSettings("audio") },
          }),
        )
        const fix = button("Fix mic")!
        const enter = () => {
          const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
          document.activeElement!.dispatchEvent(e)
          return e
        }
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
        fix.focus()
        expect(enter().defaultPrevented).toBe(false)
        await act(async () => fix.click())
        await flush()
        expect(page().querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true)

        if (mode === "click") {
          // The operator picks Speech Recognition with the mouse.
          const speech = [...page().querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
            (b) => b.textContent?.trim() === "Speech to text",
          )!
          speech.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
          speech.focus()
          await act(async () => speech.click())
          await flush()
        }

        // The mic comes back while Settings is open, so Fix mic leaves the page.
        act(() => island.fixProblem("Mic is back"))
        expect(button("Fix mic")).toBeUndefined()

        if (mode === "close") {
          // The operator tabs to the close button, then clicks it. It already
          // has focus, so the press moves none.
          const close = button("Close")!
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
          close.focus()
          close.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
          await act(async () => close.click())
        } else {
          await act(async () => {
            document.activeElement!.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
            )
          })
        }
        await flush()
        await tick()
        expect(page().querySelector('[role="dialog"]')).toBeNull()
        expect(document.activeElement).toBe(button("Settings"))

        // Enter presses the gear the keyboard landed on rather than taking Preview.
        expect(enter().defaultPrevented).toBe(false)
        expect(take).not.toHaveBeenCalled()
      } finally {
        act(() => settingsRoot.unmount())
        settingsHost.remove()
        vi.unstubAllGlobals()
        stop()
      }
    },
  )

  it("says the problem's own label on the status row", () => {
    act(() => island.setProblem({ label: "Screen trouble", title: "Something", detail: "Detail." }))
    act(() => button("Hide")!.click())
    expect(text()).toContain("Screen trouble")
    expect(text()).not.toContain("Mic disconnected")
  })

  it("opens a mic problem with its fix, and hides it down to the status row", () => {
    const fix = vi.fn()
    act(() =>
      island.setProblem({
        label: "Mic disconnected",
        title: "Hark can't hear the sermon",
        detail: "Nothing heard since 10:44.",
        action: { label: "Fix mic", run: fix },
      }),
    )
    expect(text()).toContain("Mic disconnected")
    act(() => button("Fix mic")!.click())
    expect(fix).toHaveBeenCalledOnce()

    // What is on screen, without the screen reader lines.
    const seen = () => {
      const copy = page().cloneNode(true) as HTMLElement
      for (const line of copy.querySelectorAll(".sr-only")) line.remove()
      return copy.textContent ?? ""
    }
    act(() => button("Hide")!.click())
    expect(seen()).not.toContain("Hark can't hear the sermon")
    act(() => button("Details")!.click())
    expect(seen()).toContain("Hark can't hear the sermon")
  })

  describe("with the keyboard", () => {
    let stopKeys: () => void
    let take: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      stopKeys = startKeymap()
      take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    })
    afterEach(() => {
      stopKeys()
      take.mockRestore()
    })

    // The island keeps focus on its own frame, which the page never tabs to.
    const home = () => page().querySelector('[data-slot="island"] [tabindex="-1"]')
    const key = (el: Element, init: KeyboardEventInit) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
    /** Tab to `el` and press Space, as the webview does: keydown, then click. */
    const tabAndPress = (el: HTMLElement) => {
      key(document.activeElement ?? document.body, { key: "Tab" })
      act(() => el.focus())
      key(el, { code: "Space", key: " " })
      act(() => el.click())
    }
    const space = () => key(document.activeElement ?? document.body, { code: "Space", key: " " })

    it("keeps focus and Space in the island after Undo, with no timer piece to take it", async () => {
      vi.useFakeTimers({ now: 0 })
      const stopLoop = startSermonLoop()
      const sermonOn = (on: boolean) =>
        act(() => {
          useSermonSummaryStore.setState({ enabled: on })
          useTranscriptStore.setState({ isTranscribing: on })
        })
      try {
        // A paused count from long ago, so Sermon on starts a new one with Undo.
        sermonTimer.reset()
        sermonOn(false)
        sermonOn(true)
        vi.advanceTimersByTime(60_000)
        sermonOn(false)
        vi.advanceTimersByTime(60 * 60_000)
        sermonOn(true)
        expect(island.get().notice?.title).toBe("Sermon timer started again")

        tabAndPress(button("Undo")!)
        expect(button("Undo")).toBeUndefined()
        await flush()
        expect(document.activeElement).toBe(home())
        space()
        expect(take).not.toHaveBeenCalled()
      } finally {
        stopLoop()
        act(() => useSermonSummaryStore.setState({ enabled: false }))
        vi.useRealTimers()
      }
    })

    /** Tab to `el` without pressing it. */
    const tabTo = (el: HTMLElement) => {
      key(document.activeElement ?? document.body, { key: "Tab" })
      act(() => el.focus())
    }
    const offer = () =>
      island.notify({
        tone: "info",
        title: "Sermon summary is ready",
        action: { label: "Save", run: () => {} },
        ms: 20_000,
      })

    it("keeps focus and Space in the island when a notice it was on runs out", async () => {
      vi.useFakeTimers()
      try {
        act(() => void offer())
        tabTo(button("Save")!)
        act(() => vi.advanceTimersByTime(20_000))
        expect(button("Save")).toBeUndefined()
        await flush()
        expect(document.activeElement).toBe(home())
        space()
        expect(take).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it("moves focus to the island when a newer notice replaces the one it was on", async () => {
      act(() => void offer())
      tabTo(button("Save")!)
      act(() => void island.notify({ tone: "info", title: "Settings saved" }))
      expect(page().textContent).toContain("Settings saved")
      await flush()
      expect(document.activeElement).toBe(home())
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it("keeps focus and Space in the island after Dismiss", async () => {
      act(() => void island.notify({ tone: "info", title: "Saved" }))
      tabAndPress(button("Dismiss")!)
      expect(page().textContent).not.toContain("Saved")
      await flush()
      expect(document.activeElement).toBe(home())
      space()
      expect(take).not.toHaveBeenCalled()
    })

    it("still takes on Space after a notice button was clicked", () => {
      act(() => void island.notify({ tone: "info", title: "Saved" }))
      const dismiss = button("Dismiss")!
      dismiss.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      act(() => dismiss.focus())
      act(() => dismiss.click())
      space()
      expect(take).toHaveBeenCalledTimes(1)
    })
  })

  it("warns in amber when a screen is lost, with what On screen held then", () => {
    act(() => useBroadcastStore.setState({ program: verse("Psalm 23:1") }))
    act(() =>
      island.setScreenLost([
        {
          screen: "live",
          name: "Epson Projector",
          onScreen: "Psalm 23:1",
          kept: true,
          why: "missing",
        },
      ]),
    )
    const alert = page().querySelector('div[role="alert"]')!
    expect(alert.textContent).toContain("Hark can't find Epson Projector")
    expect(alert.textContent).toContain("Hark can't check what the projector shows")
    expect(alert.textContent).toContain("On screen when Hark noticed")
    expect(alert.textContent).toContain("Psalm 23:1")
    expect(alert.textContent).toContain("that the projector is on")
    // The pill says the screen is lost instead of on air, and listening goes on.
    expect(button("Screen lost")?.getAttribute("aria-expanded")).toBe("true")
    expect(page().textContent).toContain("Still listening")
  })

  it("says Last sent, not what was on screen, for a frame Hark sent", () => {
    act(() =>
      island.setScreenLost([
        {
          screen: "live",
          name: "Epson Projector",
          onScreen: "Psalm 23:1",
          kept: false,
          why: "missing",
        },
      ]),
    )
    const alert = page().querySelector('div[role="alert"]')!
    expect(alert.textContent).toContain("Last sent")
    expect(alert.textContent).toContain("Psalm 23:1")
    expect(alert.textContent).not.toContain("On screen when Hark noticed")
  })

  it("changes the label when only whether the frame was kept changes", () => {
    const lost = (kept: boolean) => ({
      screen: "live" as const,
      name: "Epson Projector",
      onScreen: "Psalm 23:1",
      kept,
      why: "missing" as const,
    })
    act(() => island.setScreenLost([lost(true)]))
    const alert = () => page().querySelector('div[role="alert"]')!
    expect(alert().textContent).toContain("On screen when Hark noticed")
    // The same loss, now naming a frame Hark sent rather than the one kept.
    act(() => island.setScreenLost([lost(false)]))
    expect(alert().textContent).toContain("Last sent")
    expect(alert().textContent).not.toContain("On screen when Hark noticed")
  })

  it("opens the lost screen's setup from Choose screen, and hides down to the pill", () => {
    useUiStore.setState({ screens: null })
    act(() =>
      island.setScreenLost([
        { screen: "stage", name: "Stage TV", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(page().textContent).not.toContain("On screen when Hark noticed")
    act(() => button("Choose screen")!.click())
    expect(useUiStore.getState().screens).toBe("stage")

    act(() => button("Hide details")!.click())
    expect(page().querySelector('div[role="alert"]')).toBeNull()
    expect(button("Stage lost")?.getAttribute("aria-expanded")).toBe("false")
    act(() => button("Stage lost")!.click())
    expect(page().querySelector('div[role="alert"]')).not.toBeNull()
  })

  it("moves focus to the lost pill when Hide details is pressed by keyboard", () => {
    useBroadcastStore.setState({ preview: verse("John 3:16") })
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    const stop = startKeymap()
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))
    try {
      // Tab to Hide details, as the keymap sees it, then press it with Space.
      const hide = button("Hide details")!
      press(document.activeElement ?? document.body, "Tab")
      hide.focus()
      hide.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      act(() => {
        press(hide, " ", "Space")
        hide.click()
      })
      expect(hide.isConnected).toBe(false)
      expect(document.activeElement).toBe(button("Screen lost"))

      // The next Space presses the pill, never Take.
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).toBeNull()
    } finally {
      stop()
    }
  })

  describe("when the screen poll clears what the operator tabbed to", () => {
    const missing = (screen: "live" | "stage", name: string) => ({
      screen,
      name,
      onScreen: null,
      kept: false,
      why: "missing" as const,
    })
    const unconfirmed = { ...missing("live", "Epson Projector"), why: "unconfirmed" as const }

    function run(
      lost: Parameters<typeof island.setScreenLost>[0],
      target: string,
      after: Parameters<typeof island.setScreenLost>[0],
    ) {
      const home = document.body.appendChild(document.createElement("button"))
      home.dataset.focusHome = ""
      useBroadcastStore.setState({ preview: verse("John 3:16") })
      act(() => island.setScreenLost(lost))
      const stop = startKeymap()
      const press = (el: Element, key: string, code = key) =>
        el.dispatchEvent(
          new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }),
        )
      try {
        const el = button(target)!
        press(document.activeElement ?? document.body, "Tab")
        el.focus()
        el.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
        act(() => island.setScreenLost(after))
        expect(el.isConnected).toBe(false)
        expect(document.activeElement).toBe(home)
        act(() => {
          press(document.activeElement!, " ", "Space")
        })
        expect(useBroadcastStore.getState().program).toBeNull()
      } finally {
        stop()
        home.remove()
      }
    }

    it("keeps Space off Take when Choose screen goes with the card", () => {
      run([missing("live", "Epson Projector")], "Choose screen", null)
    })

    it("keeps Space off Take when Try again goes with the card", () => {
      run([unconfirmed], "Try again", null)
    })

    it("keeps Space off Take when Try again goes and the card stays", () => {
      run([unconfirmed, missing("stage", "LG TV")], "Try again", [missing("stage", "LG TV")])
    })

    it("leaves focus on the page when the card goes while nothing in it is focused", () => {
      const home = document.body.appendChild(document.createElement("button"))
      home.dataset.focusHome = ""
      useBroadcastStore.setState({ preview: verse("John 3:16") })
      try {
        act(() => island.setScreenLost([missing("live", "Epson Projector")]))
        const el = button("Choose screen")!
        ;(document.activeElement as HTMLElement | null)?.blur()
        expect(document.activeElement).toBe(document.body)
        act(() => island.setScreenLost(null))
        expect(el.isConnected).toBe(false)
        expect(document.activeElement).toBe(document.body)
      } finally {
        home.remove()
      }
    })
  })

  it("moves focus to On screen's More, which turns the main screen on, when Retry is pressed by keyboard", async () => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    // The backend refuses the frame, so the room stays hidden.
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === "set_live_output" ? Promise.reject(new Error("refused")) : Promise.resolve(null),
    )
    const panelHost = document.body.appendChild(document.createElement("div"))
    const panel = createRoot(panelHost)
    act(() => panel.render(<ProgramPanel />))
    // Screens is on the desk too. On screen's More has the main screen's switch and is nearer the room, so it wins.
    const screens = panelHost.appendChild(document.createElement("button"))
    screens.dataset.tour = "screens"
    useBroadcastStore.setState({ preview: verse("John 3:16") })
    const stop = startKeymap()
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))
    try {
      await act(() => outputs.toggle("live"))
      expect(page().textContent).toContain("The room screen stays hidden")

      // Tab to Retry, as the keymap sees it, then press it with Space.
      const retry = button("Retry")!
      press(document.activeElement ?? document.body, "Tab")
      retry.focus()
      retry.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      await act(async () => {
        press(retry, " ", "Space")
        retry.click()
      })
      expect(retry.isConnected).toBe(false)
      expect(document.activeElement).toBe(
        panelHost.querySelector('[aria-label="On screen options"]'),
      )

      // The next Space presses that control, never Take.
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).toBeNull()
      // Space opened More's menu. Escape closes it.
      act(() => {
        press(document.activeElement!, "Escape")
      })
      expect(document.querySelector('[role="menuitem"]')).toBeNull()

      // A mouse press on Retry leaves focus where it was.
      await act(() => outputs.toggle("live"))
      const other = panelHost.appendChild(document.createElement("button"))
      other.focus()
      await act(async () => button("Retry")!.click())
      expect(document.activeElement).toBe(other)
    } finally {
      stop()
      act(() => panel.unmount())
      panelHost.remove()
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
    }
  })

  it("keeps the on air pill when only the stage screen is lost", () => {
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    act(() =>
      island.setScreenLost([
        { screen: "stage", name: "Stage TV", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(page().textContent).toContain("John 3:16")
    expect(button("Stage lost")?.textContent).toContain("Stage TV")
    expect(button("Screen lost")).toBeUndefined()
  })

  it("lists both lost screens on one card, with the stage pill beside the room's", () => {
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    act(() =>
      island.setScreenLost([
        {
          screen: "live",
          name: "Epson Projector",
          onScreen: "John 3:16",
          kept: false,
          why: "missing",
        },
        { screen: "stage", name: "Stage TV", onScreen: "John 3:16", kept: false, why: "missing" },
      ]),
    )
    const alert = page().querySelector('div[role="alert"]')!
    expect(alert.textContent).toContain("Hark can't find Epson Projector")
    expect(alert.textContent).toContain("Hark can't find Stage TV")
    expect(button("Screen lost")).toBeDefined()
    expect(button("Stage lost")).toBeDefined()
    // One Choose screen for both.
    expect(
      [...page().querySelectorAll("button")].filter((b) => b.textContent === "Choose screen"),
    ).toHaveLength(1)
  })

  it("says it can't tell which of two look-alike displays went", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "LG TV", onScreen: null, kept: false, why: "unsure" },
      ]),
    )
    const alert = page().querySelector('div[role="alert"]')!
    expect(alert.textContent).toContain("One of the two LG TV displays went")
    expect(alert.textContent).toContain("it can't tell which one went")
    expect(alert.textContent).not.toContain("Hark can't find LG TV")
  })

  it("tells a window it couldn't confirm apart from a missing display, with Try again", () => {
    retryScreen.mockClear()
    act(() =>
      island.setScreenLost([
        {
          screen: "live",
          name: "Epson Projector",
          onScreen: null,
          kept: false,
          why: "unconfirmed",
        },
      ]),
    )
    const alert = page().querySelector('div[role="alert"]')!
    expect(alert.textContent).toContain("Hark couldn't confirm the projector is on Epson Projector")
    expect(alert.textContent).toContain("is connected, but")
    expect(alert.textContent).not.toContain("missing")
    act(() => button("Try again")!.click())
    expect(retryScreen).toHaveBeenCalledWith("live")
  })

  it("has no Try again for a display that is missing", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(button("Try again")).toBeUndefined()
  })

  it("opens the card again when the same screen is lost for another reason", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    act(() => button("Hide details")!.click())
    act(() =>
      island.setScreenLost([
        {
          screen: "live",
          name: "Epson Projector",
          onScreen: null,
          kept: false,
          why: "unconfirmed",
        },
      ]),
    )
    expect(page().querySelector('div[role="alert"]')).not.toBeNull()
  })

  it("leaves a repeated report of the same loss alone, hidden or not", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    act(() => button("Hide details")!.click())
    const before = island.get().screenLost
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(island.get().screenLost).toBe(before)
    expect(page().querySelector('div[role="alert"]')).toBeNull()
  })

  it("goes back to the on air pill once the screen is back", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    act(() => island.setScreenLost(null))
    expect(page().querySelector('div[role="alert"]')).toBeNull()
    expect(button("Screen lost")).toBeUndefined()
    expect(page().textContent).not.toContain("Still listening")
  })
})

describe("Island Sermon button and summary chip", () => {
  const sermonButton = () => page().querySelector<HTMLElement>('[data-slot="sermon-button"]')!
  const chip = () => page().querySelector<HTMLElement>('[data-slot="summary-chip"]')
  const heardPoint = { title: "Mic lost", detail: "", label: "Mic disconnected" }

  afterEach(() => {
    act(() => {
      useSermonSummaryStore.setState({ enabled: false })
      useSermonSummaryStore.getState().clearCloudProblems()
      useCloudStore.setState({ phase: "signedOut", offline: false })
      useSettingsStore.setState({ summariesEnabled: true })
    })
  })

  it("is plain while Sermon is off, Glacier while it hears, and white while it can't", () => {
    expect(sermonButton().getAttribute("aria-pressed")).toBe("false")
    expect(sermonButton().dataset.hearing).toBeUndefined()
    act(() => useSermonSummaryStore.setState({ enabled: true }))
    expect(sermonButton().getAttribute("aria-pressed")).toBe("true")
    expect(sermonButton().dataset.hearing).toBe("")
    expect(sermonButton().className).toContain("border-action")
    act(() => useTranscriptStore.setState({ connectionStatus: "disconnected" }))
    expect(sermonButton().dataset.hearing).toBeUndefined()
    expect(sermonButton().className).toContain("border-text")
  })

  it("starts and ends the sermon with one press, and names its key", () => {
    const toggle = vi.spyOn(sermon, "toggle").mockImplementation(() => {})
    expect(sermonButton().title).toContain("Alt")
    act(() => sermonButton().click())
    expect(toggle).toHaveBeenCalledOnce()
  })

  it("shows the sermon time in a fixed-width tick node", () => {
    const tick = sermonButton().querySelector("[data-tick]")!
    expect(tick.textContent).toMatch(/^\d+:\d{2}$/)
  })

  it("shows one chip for the first problem, and hides it with the mic problem", () => {
    act(() => {
      useSermonSummaryStore.setState({ enabled: true })
      useCloudStore.setState({ phase: "signedOut" })
    })
    expect(chip()?.dataset.kind).toBe("signedOut")
    act(() => useCloudStore.setState({ phase: "signedIn", offline: true }))
    expect(chip()?.dataset.kind).toBe("offline")
    act(() => island.setProblem(heardPoint))
    expect(chip()).toBeNull()
    act(() => island.setProblem(null))
    expect(chip()?.dataset.kind).toBe("offline")
  })

  it("shows no chip while summaries are off or Sermon is off", () => {
    act(() => useCloudStore.setState({ phase: "signedOut" }))
    expect(chip()).toBeNull()
    act(() => {
      useSermonSummaryStore.setState({ enabled: true })
      useSettingsStore.setState({ summariesEnabled: false })
    })
    expect(chip()).toBeNull()
  })

  describe("notice buttons", () => {
    const notice = (extra: object = {}) =>
      act(
        () =>
          void island.notify({
            tone: "info",
            title: "Sign in for a sermon summary",
            detail: "Summaries need a free Hark Cloud account.",
            action: { label: "Sign in", primary: true, run: vi.fn() },
            alt: { label: "Timer only", run: vi.fn() },
            ms: 0,
            ...extra,
          }),
      )
    const primary = () => button("Sign in")!

    it("draws the primary action as the one Glacier button, with the alt beside it", () => {
      notice()
      expect(primary().className).toContain("bg-action")
      expect(button("Timer only")!.className).not.toContain("bg-action")
    })

    it("under a heard card shows the title and buttons only, all grey", () => {
      act(() => island.hear(item("John 3:16", 1, { title: "John 3:16", text: "For God so loved" })))
      notice()
      const line = page().querySelector('[data-slot="notice"]')!.textContent
      expect(line).toContain("Sign in for a sermon summary")
      expect(line).not.toContain("Summaries need a free Hark Cloud account.")
      expect(primary().className).not.toContain("bg-action")
    })

    it("runs onDismiss when the notice is closed with its ×, and not when it is cleared", () => {
      const onDismiss = vi.fn()
      notice({ onDismiss })
      act(() => island.clearNotice(island.get().notice!.id))
      expect(onDismiss).not.toHaveBeenCalled()
      notice({ onDismiss })
      act(() => button("Dismiss")!.click())
      expect(onDismiss).toHaveBeenCalledOnce()
    })
  })
})
