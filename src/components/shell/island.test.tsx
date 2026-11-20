// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

const { retryScreen } = vi.hoisted(() => ({ retryScreen: vi.fn() }))
vi.mock("@/engine/screen-watch", async (actual) => ({
  ...(await actual<typeof import("@/engine/screen-watch")>()),
  retryScreen,
}))

import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { outputs, startOutputEvents } from "@/engine/outputs"
import { useOutputStore } from "@/stores/output-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import type { VerseRenderData } from "@/types"
import { ProgramPanel } from "@/components/panels/program-panel"
import { Island } from "./island"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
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
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<Island />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  island.reset()
})

const verse = (reference: string): VerseRenderData => ({ reference, segments: [] })
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(name))

describe("Island", () => {
  it("says whether Hark is listening and offers to start", () => {
    expect(host.textContent).toContain("Listening")
    expect(button("Start listening")).toBeUndefined()
    act(() =>
      useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" }),
    )
    expect(host.textContent).not.toContain("Listening")
    expect(button("Start listening")).toBeDefined()
  })

  it("names what is on air, and what is held while the screens are blank", () => {
    expect(host.textContent).toContain("Off air")
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    expect(host.textContent).toContain("On airJohn 3:16")
    act(() => useBroadcastStore.setState({ program: null, preBlackProgram: verse("John 3:16") }))
    expect(host.textContent).toContain("Screens blank")
    expect(host.textContent).toMatch(/John 3:16\s+is held/)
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
      expect(host.textContent).toContain("Still on room screen")
      expect(host.textContent).not.toContain("Off air")
      expect(host.querySelector(".bg-live")).toBeNull()
      act(() => useBroadcastStore.setState({ program: verse("Psalm 23:1") }))
      expect(host.textContent).toContain("On airPsalm 23:1")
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
      expect(host.textContent).toContain("On airJohn 3:16")

      // Program is cleared. Until the backend takes the empty frame, or if it
      // refuses it, it still holds the verse. Hark didn't reload, so it is off air.
      act(() => useBroadcastStore.setState({ program: null }))
      expect(useOutputStore.getState()).toMatchObject({ outputOpen: true, retainedOnAir: true })
      expect(host.textContent).toContain("Off air")
      expect(host.textContent).not.toContain("Still on room screen")
    } finally {
      stop()
      vi.mocked(listen).mockImplementation(() => Promise.resolve(() => {}))
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
      useOutputStore.setState({ outputOpen: false, retainedOnAir: false })
    }
  })

  it("opens the heard card and acts on the item on screen", () => {
    const show = vi.fn()
    const preview = vi.fn()
    act(() => {
      island.hear({
        key: "a",
        seq: 1,
        kind: "verse",
        title: "John 3:16",
        text: "For God so loved",
        preview: vi.fn(),
        show: vi.fn(),
      })
      island.hear({
        key: "b",
        seq: 2,
        kind: "verse",
        title: "Romans 8:28",
        tag: "KJV",
        text: "All things work together",
        preview,
        show,
      })
    })

    const card = host.querySelector('[role="group"]')!
    expect(card.getAttribute("aria-label")).toBe("Heard Romans 8:28")
    expect(card.textContent).toContain("Heard · 1 of 2")
    expect(card.textContent).toContain("KJV")
    expect(card.textContent).toContain("Hides in 20 s")

    act(() => button("Show")!.click())
    expect(show).toHaveBeenCalledOnce()
    expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Heard John 3:16")
    expect(host.textContent).toContain("Heard just now")

    act(() => button("Not now")!.click())
    expect(host.querySelector('[role="group"]')).toBeNull()
  })

  it("pages between heard items and marks unsure ones as Maybe", () => {
    const item = (key: string, seq: number, maybe: boolean) => ({
      key,
      seq,
      kind: "song" as const,
      title: key,
      text: "",
      maybe,
      preview: vi.fn(),
      show: vi.fn(),
    })
    act(() => {
      island.hear(item("Hymn 250", 1, false))
      island.hear(item("Amazing Grace", 2, true))
    })
    const label = () => host.querySelector('[role="group"]')?.getAttribute("aria-label")
    const pager = (name: string) =>
      host.querySelector(`[aria-label="${name}"]`) as HTMLButtonElement

    expect(label()).toBe("Maybe Amazing Grace")
    expect(pager("Newer").disabled).toBe(true)
    act(() => pager("Older").click())
    expect(label()).toBe("Heard Hymn 250")
    expect(host.textContent).toContain("Heard · 2 of 2")
    expect(pager("Older").disabled).toBe(true)
  })

  it("shows an error notice as an alert until it is dismissed", () => {
    act(() => island.notify({ tone: "error", title: "Could not save", detail: "Disk full" }))
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain("Could not save")
    expect(alert.textContent).toContain("Disk full")
    act(() => (host.querySelector('[aria-label="Dismiss"]') as HTMLButtonElement).click())
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("opens a mic problem with its fix, and hides it down to the status row", () => {
    const fix = vi.fn()
    act(() =>
      island.setProblem({
        title: "Hark can't hear the sermon",
        detail: "Nothing heard since 10:44.",
        action: { label: "Fix mic", run: fix },
      }),
    )
    expect(host.textContent).toContain("Mic disconnected")
    act(() => button("Fix mic")!.click())
    expect(fix).toHaveBeenCalledOnce()

    act(() => button("Hide")!.click())
    expect(host.textContent).not.toContain("Hark can't hear the sermon")
    act(() => button("Details")!.click())
    expect(host.textContent).toContain("Hark can't hear the sermon")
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
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain("Hark can't find Epson Projector")
    expect(alert.textContent).toContain("Hark can't check what the projector shows")
    expect(alert.textContent).toContain("On screen when Hark noticed")
    expect(alert.textContent).toContain("Psalm 23:1")
    expect(alert.textContent).toContain("that the projector is on")
    // The pill says the screen is lost instead of on air, and listening goes on.
    expect(button("Screen lost")?.getAttribute("aria-expanded")).toBe("true")
    expect(host.textContent).toContain("Still listening")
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
    const alert = host.querySelector('[role="alert"]')!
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
    const alert = () => host.querySelector('[role="alert"]')!
    expect(alert().textContent).toContain("On screen when Hark noticed")
    // The same loss, now naming a frame Hark sent rather than the one kept.
    act(() => island.setScreenLost([lost(false)]))
    expect(alert().textContent).toContain("Last sent")
    expect(alert().textContent).not.toContain("On screen when Hark noticed")
  })

  it("opens the Output tab from Choose screen, and hides down to the pill", () => {
    useUiStore.setState({ screens: null })
    act(() =>
      island.setScreenLost([
        { screen: "stage", name: "Stage TV", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(host.textContent).not.toContain("On screen when Hark noticed")
    act(() => button("Choose screen")!.click())
    expect(useUiStore.getState().screens).toBe("output")

    act(() => button("Hide details")!.click())
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(button("Stage lost")?.getAttribute("aria-expanded")).toBe("false")
    act(() => button("Stage lost")!.click())
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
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

  it("moves focus to the room's Show control when Retry is pressed by keyboard", async () => {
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
    // Screens is on the desk too. The Program panel's control is nearer the room, so it wins.
    const screens = panelHost.appendChild(document.createElement("button"))
    screens.dataset.tour = "screens"
    useBroadcastStore.setState({ preview: verse("John 3:16") })
    const stop = startKeymap()
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))
    try {
      await act(() => outputs.toggle("live"))
      expect(host.textContent).toContain("The room screen stays hidden")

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
        [...panelHost.querySelectorAll("button")].find((b) => b.title === "Show output"),
      )

      // The next Space presses that control, never Take.
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).toBeNull()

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
    expect(host.textContent).toContain("John 3:16")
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
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain("Hark can't find Epson Projector")
    expect(alert.textContent).toContain("Hark can't find Stage TV")
    expect(button("Screen lost")).toBeDefined()
    expect(button("Stage lost")).toBeDefined()
    // One Choose screen for both.
    expect(
      [...host.querySelectorAll("button")].filter((b) => b.textContent === "Choose screen"),
    ).toHaveLength(1)
  })

  it("says it can't tell which of two look-alike displays went", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "LG TV", onScreen: null, kept: false, why: "unsure" },
      ]),
    )
    const alert = host.querySelector('[role="alert"]')!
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
    const alert = host.querySelector('[role="alert"]')!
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
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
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
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("goes back to the on air pill once the screen is back", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    act(() => island.setScreenLost(null))
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(button("Screen lost")).toBeUndefined()
    expect(host.textContent).not.toContain("Still listening")
  })
})
