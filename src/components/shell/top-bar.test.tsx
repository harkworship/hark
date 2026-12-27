// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: vi.fn(() => Promise.resolve([])),
  primaryMonitor: vi.fn(() => Promise.resolve(null)),
  currentMonitor: vi.fn(() => Promise.resolve(null)),
}))

import { invoke } from "@tauri-apps/api/core"

import { Said } from "@/components/desks/said"
import { type PieceId } from "@/desks/model"
import { desks } from "@/desks/store"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { outputs } from "@/engine/outputs"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSoundBackground } from "@/stores/sound-background-store"
import type { SoundLight } from "@/types/sound-background"
import { SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useOutputStore } from "@/stores/output-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { openSettings } from "@/lib/settings-dialog"
import { useUiStore } from "@/stores/ui-store"
import { until } from "@/test/clock"
import { TooltipProvider } from "@/components/ui/tooltip"
// Loaded up front, where there is no time limit. On a busy machine the designer's
// code takes ten seconds, and these tests are about focus, not about that.
import "@/components/broadcast/theme-designer"
import { TopBar } from "./top-bar"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  desks.reset()
  island.reset()
  useUiStore.setState({ screens: null, screensMenu: false })
  useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
  useOutputStore.setState(useOutputStore.getInitialState(), true)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 18, 23, 59, 30))
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() =>
    root.render(
      <TooltipProvider>
        <TopBar />
        <Said />
      </TooltipProvider>,
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// The desk status line, which follows the top bar. The island has its own.
const status = () => [...document.querySelectorAll('[role="status"]')].at(-1)!

describe("Add piece", () => {
  it("adds the piece on select, and says so once the menu has stopped hiding the window", async () => {
    vi.useRealTimers()
    act(() => {
      desks.startEdit()
      desks.removePiece("heard")
    })
    // Whether the menu was still up when the piece went in.
    const menuWhenAdded: boolean[] = []
    const add = desks.add.bind(desks)
    vi.spyOn(desks, "add").mockImplementation((id: PieceId) => {
      menuWhenAdded.push(document.querySelector('[role="menu"]') !== null)
      return add(id)
    })
    // Whether the status line was hidden from readers each time its words changed.
    const hiddenWhenSaid: (Element | null)[] = []
    const watch = new MutationObserver(() =>
      hiddenWhenSaid.push(status().closest('[aria-hidden="true"]')),
    )
    watch.observe(status(), { childList: true, characterData: true, subtree: true })

    const trigger = document.querySelector<HTMLElement>('button[title="Add piece"]')!
    act(() => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      )
    })
    // The open menu hides the rest of the window, status line included.
    expect(status().closest('[aria-hidden="true"]')).not.toBeNull()
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (m) => m.textContent === "Heard today",
    )!
    act(() => item.click())
    // The piece does not wait for the menu to finish closing. Only the words do.
    expect(menuWhenAdded).toEqual([true])
    expect(desks.get().edit!.draft.heard).toBeDefined()

    await act(() =>
      vi.waitFor(() => expect(status().textContent!.trim()).toBe("Heard today added")),
    )
    watch.disconnect()
    expect(hiddenWhenSaid.length).toBeGreaterThan(0)
    expect(hiddenWhenSaid.every((h) => h === null)).toBe(true)
  })
})

const SOUND: SoundLight = { look: "glow", colours: ["#fff"], strength: 0.5, light: false }

const date = (d: Date) =>
  d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })

describe("TopBar", () => {
  it("has the sound background's button only while its setting is on, and pauses from it", () => {
    const button = () => document.querySelector<HTMLButtonElement>("[data-sound]")
    expect(button()).toBeNull()
    act(() => useSettingsStore.setState({ soundBackground: true }))
    expect(button()!.getAttribute("aria-pressed")).toBe("true")
    expect(button()!.title).toBe("Keep the background still (M)")
    act(() => button()!.click())
    expect(button()!.getAttribute("aria-pressed")).toBe("false")
    expect(useSoundBackground.getState().paused).toBe(true)

    // Glacier says that Hark hears the music for what the room sees, and nothing less.
    const lit = () => button()!.querySelector("svg")!.classList.contains("text-action")
    act(() => useSoundBackground.setState({ paused: false, following: true }))
    expect(lit()).toBe(false)
    act(() => useBroadcastStore.setState({ programSound: SOUND }))
    expect(lit()).toBe(true)
    act(() => useSoundBackground.setState({ lost: true }))
    expect(lit()).toBe(false)
    act(() => {
      useSettingsStore.setState({ soundBackground: false })
      useSoundBackground.setState(useSoundBackground.getInitialState())
    })
    expect(button()).toBeNull()
  })

  it("moves the date on past midnight", () => {
    expect(host.textContent).toContain(date(new Date(2026, 10, 18)))
    act(() => vi.advanceTimersByTime(60_000))
    expect(host.textContent).toContain(date(new Date(2026, 10, 19)))
  })

  it("lets the operator pause automatic showing before anything is on air", () => {
    const button = host.querySelector<HTMLButtonElement>('[aria-keyshortcuts="B"]')!
    act(() => useSettingsStore.setState({ autoTake: true }))
    try {
      act(() => button.click())
      expect(button.getAttribute("aria-pressed")).toBe("true")
      act(() => button.click())
      expect(button.getAttribute("aria-pressed")).toBe("false")
    } finally {
      act(() => useSettingsStore.setState({ autoTake: false }))
    }
  })

  it("brings back a countdown held by Blank screen", () => {
    const blank = () => host.querySelector<HTMLButtonElement>('[aria-keyshortcuts="B"]')!
    expect(blank().getAttribute("aria-disabled")).toBe("true")
    act(() =>
      useBroadcastStore.getState().startCountdown({
        endsAtEpochMs: Date.now() + 60_000,
        message: "Starting soon",
        onZero: "hold",
      }),
    )
    act(() => blank().click())
    expect(useBroadcastStore.getState().programCountdown).toBeNull()
    expect(blank().getAttribute("aria-disabled")).toBe("false")
    expect(blank().textContent).toBe("Show screens")
    act(() => blank().click())
    expect(useBroadcastStore.getState().programCountdown).not.toBeNull()
  })

  it("stops a countdown held by Blank screen and keeps the screens blank", async () => {
    act(() =>
      useBroadcastStore.getState().startCountdown({
        endsAtEpochMs: Date.now() + 60_000,
        message: "Starting soon",
        onZero: "hold",
      }),
    )
    act(() => useBroadcastStore.getState().toggleBlack())
    const more = host.querySelector<HTMLButtonElement>('[aria-label="More"]')!
    await act(async () => {
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      )
    })
    const stop = [...document.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent === "Stop the countdown",
    ) as HTMLElement | undefined
    expect(stop).toBeDefined()
    await act(async () => stop!.click())

    const s = useBroadcastStore.getState()
    expect(s.programCountdown).toBeNull()
    expect(s.preBlackCountdown).toBeNull()
    // Nothing is held now, so B has nothing to bring back.
    const blank = host.querySelector<HTMLButtonElement>('[aria-keyshortcuts="B"]')!
    expect(blank.getAttribute("aria-disabled")).toBe("true")
  })

  it.each([
    ["from the schedule", true],
    ["from Preview alone", false],
  ])(
    "offers a new countdown once a verse taken live %s replaces a held one",
    async (_, scheduled) => {
      act(() =>
        useBroadcastStore.getState().startCountdown({
          endsAtEpochMs: Date.now() + 60_000,
          message: "Starting soon",
          onZero: "hold",
        }),
      )
      act(() => useBroadcastStore.getState().toggleBlack())
      const john = {
        id: 1,
        translation_id: 1,
        book_number: 43,
        book_name: "John",
        book_abbreviation: "Jn",
        chapter: 3,
        verse: 16,
        text: "For God so loved the world",
      }
      act(() => {
        useScheduleStore.setState({ items: [], cuedItem: null })
        if (scheduled) {
          useScheduleStore.getState().addScripture([john], "John 3:16")
          scheduleActions.selectItem(useScheduleStore.getState().items[0]!.id)
        } else {
          useBroadcastStore
            .getState()
            .setPreview({ reference: "John 3:16", segments: [] }, null, null, "scripture")
        }
        scheduleActions.commitLive()
      })
      expect(useBroadcastStore.getState().program).not.toBeNull()

      const more = host.querySelector<HTMLButtonElement>('[aria-label="More"]')!
      await act(async () => {
        more.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        )
      })
      const items = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)
      expect(items).toContain("Start a countdown")
      expect(items).not.toContain("Stop the countdown")
      await act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        )
      })
      // B blanks the verse and brings the verse back, not the countdown.
      act(() => useBroadcastStore.getState().toggleBlack())
      act(() => useBroadcastStore.getState().toggleBlack())
      expect(useBroadcastStore.getState().programCountdown).toBeNull()
      expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:16/)
    },
  )

  it.each([
    ["Esc", false],
    ["a click outside it", true],
  ])(
    "puts focus back on Screens when %s closes the menu it opened from the keyboard",
    async (_, outside) => {
      vi.useRealTimers()
      const stop = startKeymap()
      const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      try {
        const screens = host.querySelector<HTMLButtonElement>('[title="Screens"]')!
        const enter = () => {
          const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
          document.activeElement!.dispatchEvent(e)
          return e
        }
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
        screens.focus()
        // The webview presses the button for an Enter the keymap lets through.
        expect(enter().defaultPrevented).toBe(false)
        await act(async () => screens.click())
        const dialog = document.querySelector('[role="dialog"]')!
        expect(dialog.contains(document.activeElement)).toBe(true)

        if (outside) {
          // Radix starts watching for presses outside the menu a tick after it opens.
          await act(() => new Promise<void>((r) => setTimeout(r, 0)))
          await act(async () => {
            document.body.dispatchEvent(
              new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
            )
          })
        } else {
          await act(async () => {
            document.activeElement!.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
            )
          })
        }
        // Radix gives focus back a tick after the menu closes.
        await act(() => new Promise<void>((r) => setTimeout(r, 0)))
        expect(document.querySelector('[role="dialog"]')).toBeNull()
        expect(document.activeElement).toBe(screens)
        // After Esc, Enter opens Screens again rather than taking Preview. A click
        // outside moved on with the pointer, so it has no keys to give back.
        if (!outside) {
          expect(enter().defaultPrevented).toBe(false)
          expect(take).not.toHaveBeenCalled()
        }
      } finally {
        take.mockRestore()
        stop()
      }
    },
  )

  it.each([
    ["Start a countdown", "scripture"],
    ["Theme designer", "scripture"],
    ["Theme designer", "presentation"],
  ] as const)(
    "gives Enter back to More when the dialog %s opened from its menu closes (%s tab)",
    async (item, tab) => {
      vi.useRealTimers()
      useBroadcastStore.getState().setDesignerTab(tab)
      // The designer's canvas watches its size, which jsdom cannot.
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      const stop = startKeymap()
      const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      try {
        const more = host.querySelector<HTMLButtonElement>('[aria-label="More"]')!
        const key = (k: string) => {
          const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })
          document.activeElement!.dispatchEvent(e)
          return e
        }
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
        more.focus()
        await act(async () => key("Enter"))
        const pick = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (el) => el.textContent === item,
        )!
        // The menu item has focus when the dialog opens, and is gone when it closes.
        pick.focus()
        await act(async () => pick.click())
        await until(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
        await until(() => expect(pick.isConnected).toBe(false))
        if (item === "Theme designer")
          expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
            tab === "presentation" ? "Presentation theme studio" : "Scripture theme studio",
          )

        // The Theme Studio ignores Esc and closes from its Back button.
        if (item === "Theme designer") {
          // Focus is inside the Studio when it closes, as it is for a keyboard user.
          document.querySelector<HTMLElement>('[aria-label="Back"]')!.focus()
          await press(document.querySelector('[aria-label="Back"]')!)
        } else await act(async () => key("Escape"))
        await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
        // Radix hands focus on a tick after the dialog goes.
        await until(() => expect(document.activeElement).toBe(more))
        // Enter opens the menu again rather than taking Preview.
        await act(async () => key("Enter"))
        expect(document.querySelector('[role="menu"]')).not.toBeNull()
        expect(take).not.toHaveBeenCalled()
      } finally {
        take.mockRestore()
        stop()
        act(() => useBroadcastStore.getState().setDesignerOpen(false))
        useBroadcastStore.getState().setDesignerTab("scripture")
        vi.unstubAllGlobals()
      }
    },
  )

  it.each(["scripture", "presentation"] as const)(
    "gives Enter back to More when the Theme designer closes after a second open (%s tab)",
    async (tab) => {
      vi.useRealTimers()
      useBroadcastStore.getState().setDesignerTab(tab)
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      const stop = startKeymap()
      const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      try {
        const more = host.querySelector<HTMLButtonElement>('[aria-label="More"]')!
        const key = (k: string) => {
          const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })
          document.activeElement!.dispatchEvent(e)
          return e
        }
        const round = async () => {
          // Tab away and back, so More is a keyboard home again.
          more.blur()
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
          more.focus()
          await act(async () => key("Enter"))
          const pick = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (el) => el.textContent === "Theme designer",
          )!
          pick.focus()
          await act(async () => pick.click())
          await until(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
          await until(() => expect(pick.isConnected).toBe(false))
          document.querySelector<HTMLElement>('[aria-label="Back"]')!.focus()
          await press(document.querySelector('[aria-label="Back"]')!)
          await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
          await until(() => expect(document.activeElement).toBe(more))
        }
        // The first open loads the chunk. The second mounts the Studio the moment the menu closes.
        await round()
        await round()
        await act(async () => key("Enter"))
        expect(document.querySelector('[role="menu"]')).not.toBeNull()
        expect(take).not.toHaveBeenCalled()
      } finally {
        take.mockRestore()
        stop()
        act(() => useBroadcastStore.getState().setDesignerOpen(false))
        useBroadcastStore.getState().setDesignerTab("scripture")
        vi.unstubAllGlobals()
      }
    },
  )

  /** A mouse press as the webview sends it, from pointerdown to click. */
  const press = async (el: Element) => {
    await act(async () => {
      el.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      )
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      el.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }))
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
    })
  }
  const space = () => {
    const e = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    })
    ;(document.activeElement ?? document.body).dispatchEvent(e)
    return e
  }
  const menuItem = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.textContent === name,
    )!

  it.each([["Start a countdown"], ["Theme designer"]])(
    "leaves Space to Take when the dialog %s opened with the mouse closes",
    async (item) => {
      vi.useRealTimers()
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      const stop = startKeymap()
      const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
      try {
        const more = host.querySelector<HTMLButtonElement>('[aria-label="More"]')!
        await press(more)
        await until(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
        await press(menuItem(item))
        await until(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
        const dialog = document.querySelector('[role="dialog"]')!
        // The Theme Studio has a Back button where the dialog has Close.
        const close =
          dialog.querySelector<HTMLButtonElement>('[aria-label="Back"]') ??
          [...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Close")!
        await press(close)
        await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
        await act(() => new Promise<void>((r) => setTimeout(r, 0)))
        // More was clicked, so it does not get focus and its menu stays shut.
        expect(document.activeElement).not.toBe(more)
        await act(async () => space())
        expect(document.querySelector('[role="menu"]')).toBeNull()
        expect(take).toHaveBeenCalledTimes(1)
      } finally {
        take.mockRestore()
        stop()
        act(() => useBroadcastStore.getState().setDesignerOpen(false))
        vi.unstubAllGlobals()
      }
    },
  )

  it("gives Enter back to More after a menu item picked from the keyboard", async () => {
    vi.useRealTimers()
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    const more = host.querySelector<HTMLButtonElement>('[aria-label="More"]')!
    const key = (k: string) => {
      const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })
      document.activeElement!.dispatchEvent(e)
      return e
    }
    const pick = async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      more.focus()
      await act(async () => key("Enter"))
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.startsWith("Switch to"),
      )!
      item.focus()
      await act(async () => key("Enter"))
      await until(() => expect(document.querySelector('[role="menu"]')).toBeNull())
    }
    try {
      await pick()
      await until(() => expect(document.activeElement).toBe(more))
      // Enter opens the menu again rather than taking Preview.
      await act(async () => key("Enter"))
      expect(document.querySelector('[role="menu"]')).not.toBeNull()
      expect(take).not.toHaveBeenCalled()
      await act(async () => key("Escape"))
    } finally {
      take.mockRestore()
      // Put the mode back for the tests after.
      await pick()
      stop()
    }
  })

  it("leaves Space to Take after a menu item picked with the mouse", async () => {
    vi.useRealTimers()
    const stop = startKeymap()
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    const item = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.startsWith("Switch to"),
      )!
    try {
      const more = host.querySelector<HTMLButtonElement>('[aria-label="More"]')!
      await press(more)
      await until(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
      await press(item())
      await until(() => expect(document.querySelector('[role="menu"]')).toBeNull())
      await act(() => new Promise<void>((r) => setTimeout(r, 0)))
      expect(document.activeElement).not.toBe(more)
      await act(async () => space())
      expect(document.querySelector('[role="menu"]')).toBeNull()
      expect(take).toHaveBeenCalledTimes(1)
    } finally {
      take.mockRestore()
      stop()
      // Put the mode back for the tests after.
      await press(host.querySelector('[aria-label="More"]')!)
      await until(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
      await press(item())
    }
  })

  it("edges the buttons on the canvas with the canvas edge, which is 3:1 on Booth", () => {
    const onCanvas = [
      host.querySelector('[aria-keyshortcuts="B"]')!,
      host.querySelector('[title="Screens"]')!,
      host.querySelector('[aria-label="Settings"]')!,
    ]
    for (const b of onCanvas) {
      expect(b.className).toContain("border-canvas-edge")
      expect(b.className).not.toContain("border-control-line")
    }
  })

  it("hides the button labels below 1440 px, where they would run under the island", () => {
    // At 1440 the island's slot is 656 px, which leaves each side 360 px, room
    // for the labelled buttons (about 350 px). Below that they turn into
    // circles of 40 px.
    const label = [...host.querySelectorAll("span")].find((s) => s.textContent === "Screens")!
    expect(label.className).toContain("bar-tight:sr-only")
    // The leading icon's own padding goes too, or it sits off centre in the circle.
    const button = label.closest("button")!
    expect(button.className).toContain("bar-tight:has-[>svg:first-child]:pl-0")
  })
})

const screens = () => host.querySelector<HTMLButtonElement>('[data-tour="screens"]')!

describe("the Screens button", () => {
  it("opens the Screens menu", () => {
    expect(screens().title).toBe("Screens")
    expect(screens().querySelector('[aria-hidden="true"].bg-warning')).toBeNull()
    act(() => screens().click())
    expect(useUiStore.getState().screensMenu).toBe(true)
    expect(useUiStore.getState().screens).toBeNull()
  })

  it.each([
    ["Screens menu", () => useUiStore.getState().openScreensMenu()],
    ["Set up screens window", () => useUiStore.getState().openScreens()],
    ["Settings window", () => openSettings()],
  ])("leaves the keys with a field pressed while the %s closes", async (_, open) => {
    vi.useRealTimers()
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(command === "get_audio_devices" ? [] : null),
    )
    onTestFinished(() => void vi.mocked(invoke).mockImplementation(() => Promise.resolve(null)))
    const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))
    const field = document.body.appendChild(document.createElement("input"))
    try {
      host.querySelector<HTMLElement>("[data-settings-gear]")!.focus()
      await act(async () => open())
      await tick()
      const front = document.querySelector('[role="dialog"]')!
      expect(front.contains(document.activeElement)).toBe(true)
      await act(async () => {
        field.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }))
        field.focus()
      })
      await tick()
      expect(document.querySelector('[role="dialog"]')).toBeNull()
      expect(document.activeElement).toBe(field)
    } finally {
      field.remove()
    }
  })

  it("gets focus back when Set up screens closes, so the next Space is not Take", async () => {
    vi.useRealTimers()
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === label)!
    /** Radix moves focus from a timer once a window has gone. */
    const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))
    act(() => screens().click())
    act(() => button("Set up screens").click())
    await settle()
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain("Main screen")
    expect(dialog.contains(document.activeElement)).toBe(true)

    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
    })
    await settle()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(screens())
  })

  it("marks a lost screen with an amber dot until it is back", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(screens().title).toBe("Screens: a screen needs attention")
    expect(screens().textContent).toContain("a screen needs attention")
    expect(screens().querySelector('[aria-hidden="true"].bg-warning')).not.toBeNull()
    // The button opens the same menu, which holds the way to fix it.
    act(() => screens().click())
    expect(useUiStore.getState().screensMenu).toBe(true)

    act(() => island.setScreenLost(null))
    expect(screens().title).toBe("Screens")
    expect(screens().querySelector('[aria-hidden="true"].bg-warning')).toBeNull()
  })
})

describe("Retry on the room stays hidden notice", () => {
  it("moves focus to Screens when no Program panel is on the desk", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === "set_live_output" ? Promise.reject(new Error("refused")) : Promise.resolve(null),
    )
    const stop = startKeymap()
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))
    try {
      await act(() => outputs.toggle("live"))
      const retry = [...document.body.querySelectorAll("button")].find(
        (b) => b.textContent === "Retry",
      )!
      press(document.activeElement ?? document.body, "Tab")
      retry.focus()
      retry.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      await act(async () => {
        press(retry, " ", "Space")
        retry.click()
      })
      expect(retry.isConnected).toBe(false)
      expect(document.activeElement).toBe(screens())
    } finally {
      stop()
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
    }
  })
})

describe("Blank screen", () => {
  const blank = () => host.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="B"]')!

  const reset = () =>
    act(() => useOutputStore.setState({ outputOpen: false, retainedOnAir: false }))
  beforeEach(reset)
  afterEach(reset)

  it("clears a frame the room screen kept across a reload", () => {
    act(() =>
      useBroadcastStore.setState({
        program: null,
        programMedia: null,
        programSlide: null,
        programCountdown: null,
        preBlackProgram: null,
        preBlackMedia: null,
        preBlackSlide: null,
        preBlackCountdown: null,
      }),
    )
    expect(blank().getAttribute("aria-disabled")).toBe("true")
    // Program here is empty, but the open room screen still shows a verse.
    act(() => useOutputStore.setState({ outputOpen: true, retainedOnAir: true }))
    expect(blank().getAttribute("aria-disabled")).toBe("false")
    vi.mocked(invoke).mockClear()
    act(() => blank().click())
    expect(invoke).toHaveBeenCalledWith("set_live_output", {
      payload: expect.objectContaining({ verse: null, media: null, slide: null, countdown: null }),
    })
  })
})

describe("buttons that go off while they have focus", () => {
  const undoButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Undo",
    )!

  it("keeps focus on Undo after the last undo, and B still blanks", () => {
    const stop = startKeymap()
    const real = useBroadcastStore.getState().toggleBlack
    const blank = vi.fn()
    useBroadcastStore.setState({ toggleBlack: blank })
    try {
      act(() => {
        desks.startEdit()
        desks.removePiece("heard")
      })
      const undo = undoButton()
      act(() => undo.focus())
      act(() => undo.click())
      expect(desks.get().edit!.undo).toHaveLength(0)

      expect(document.activeElement).toBe(undo)
      expect(undo.disabled).toBe(false)
      expect(undo.getAttribute("aria-disabled")).toBe("true")

      // Another press does nothing, and the keymap still gets its keys.
      act(() => undo.click())
      undo.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyB", key: "b", bubbles: true }))
      expect(blank).toHaveBeenCalledOnce()
    } finally {
      useBroadcastStore.setState({ toggleBlack: real })
      stop()
    }
  })

  it("keeps focus on Blank screen when Program empties under it", () => {
    const stop = startKeymap()
    const real = useBroadcastStore.getState().toggleBlack
    const toggle = vi.fn()
    useBroadcastStore.setState({ toggleBlack: toggle })
    try {
      act(() => useBroadcastStore.getState().setProgram({ reference: "John 3:16", segments: [] }))
      const blank = host.querySelector<HTMLButtonElement>('[aria-keyshortcuts="B"]')!
      expect(blank.getAttribute("aria-disabled")).toBe("false")
      act(() => blank.focus())
      act(() => useBroadcastStore.getState().clearProgram())

      expect(document.activeElement).toBe(blank)
      expect(blank.disabled).toBe(false)
      expect(blank.getAttribute("aria-disabled")).toBe("true")
      // Clicking it while off does nothing. The key still reaches the keymap.
      act(() => blank.click())
      expect(toggle).not.toHaveBeenCalled()
      blank.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyB", key: "b", bubbles: true }))
      expect(toggle).toHaveBeenCalledOnce()
    } finally {
      useBroadcastStore.setState({ toggleBlack: real })
      stop()
    }
  })
})

describe("the Blank button", () => {
  it("keeps Blank screen dark when it is off, dimming only its label and icon", () => {
    const blank = [...document.querySelectorAll<HTMLElement>("button")].find((b) =>
      b.title.startsWith("Blank every screen"),
    )!
    expect(blank.getAttribute("aria-disabled")).toBe("true")
    expect(blank.className).toContain("aria-disabled:opacity-100")
    expect(blank.className).toContain("aria-disabled:text-off")
  })

  it("names the key the operator gave it", () => {
    act(() => useSettingsStore.setState({ hotkeys: { blank: "KeyH" } }))
    try {
      const blank = [...document.querySelectorAll<HTMLElement>("button")].find((b) =>
        b.title.endsWith("(H)"),
      )!
      expect(blank.title).toBe("Blank every screen (H)")
      expect(blank.getAttribute("aria-keyshortcuts")).toBe("H")
    } finally {
      act(() => useSettingsStore.setState({ hotkeys: {} }))
    }
  })
})

describe("the Remote pill", () => {
  const pill = () =>
    [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.title.startsWith("Remote"))

  afterEach(() =>
    act(() =>
      useRemoteStore.setState({ servers: SERVERS_OFF, clients: { preacher: 0, operator: 0 } }),
    ),
  )

  it("is not there while the phone server is off", () => {
    expect(pill()).toBeUndefined()
  })

  it("shows while the phone server runs, with the count of phones, and opens Remote settings", () => {
    act(() => useRemoteStore.setState({ servers: { ...SERVERS_OFF, running: true } }))
    expect(pill()!.textContent).toBe("Remote")
    act(() => useRemoteStore.setState({ clients: { preacher: 1, operator: 2 } }))
    expect(pill()!.title).toBe("Remote: 3 connected")
    expect(pill()!.textContent).toBe("Remote3")
    expect(pill()!.className).not.toContain("red")
  })
})
