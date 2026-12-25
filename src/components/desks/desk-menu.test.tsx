// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { type Layout, templateLayout } from "@/desks/model"
import { activeDesk, desks } from "@/desks/store"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { scheduleActions } from "@/stores/schedule-store"
import { DeskButton, NewDeskDialog } from "./desk-menu"
import { Said } from "./said"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
const onOpenChange = vi.fn()

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // The radio cards measure themselves. jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

beforeEach(() => {
  desks.reset()
  island.reset()
  // New desks copy the one you are on, so start somewhere that is not Main.
  desks.switchTo("sermon")
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
})

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    set.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function create(name: string, start: string) {
  type(document.querySelector<HTMLInputElement>('input[placeholder="Youth night"]')!, name)
  const card = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) =>
    r.textContent!.startsWith(start),
  )!
  act(() => card.click())
  expect(card.getAttribute("aria-checked")).toBe("true")
  const submit = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Create desk",
  )!
  act(() => submit.click())
}

describe("NewDeskDialog", () => {
  beforeEach(() => {
    act(() => root.render(<NewDeskDialog open onOpenChange={onOpenChange} />))
  })

  it.each<[string, Layout]>([
    ["This desk", templateLayout("sermon")],
    ["Empty", {}],
    ["Main", templateLayout("main")],
    ["Worship", templateLayout("worship")],
    ["Sermon", templateLayout("sermon")],
  ])("makes a desk from %s and goes to it", (start, pieces) => {
    create("Youth", start)
    const desk = activeDesk(desks.get())
    expect(desk.name).toBe("Youth")
    expect(desk.pieces).toEqual(pieces)
    expect(desks.get().desks).toHaveLength(4)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("stays open and says so when another desk has the name", () => {
    onOpenChange.mockClear()
    create(" worship ", "Empty")
    expect(desks.get().desks).toHaveLength(3)
    expect(onOpenChange).not.toHaveBeenCalled()
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Youth night"]')!
    expect(input.getAttribute("aria-invalid")).toBe("true")
    const note = document.getElementById(input.getAttribute("aria-describedby")!)!
    expect(note.textContent).toBe("Another desk has that name.")
    // Typing again clears it.
    type(input, "Worship 2")
    expect(input.getAttribute("aria-invalid")).toBe("false")
    expect(document.body.textContent).not.toContain("Another desk has that name.")
  })
})

describe("the desk button's name", () => {
  const name = () => document.querySelector("[data-desk-button]")!.getAttribute("aria-label")

  it("says which desk is up and the key that brings it back", () => {
    act(() => root.render(<DeskButton />))
    expect(name()).toBe("Desk: Sermon, Alt+3")
    act(() => desks.switchTo("main"))
    expect(name()).toBe("Desk: Main, Alt+1")
  })

  it("names no key for the tenth desk, which has none", () => {
    act(() => root.render(<DeskButton />))
    act(() => {
      for (let n = 4; n <= 10; n++) desks.create(`Desk ${n}`, "empty")
    })
    expect(name()).toBe("Desk: Desk 10")
  })
})

describe("desk button dialogs, by keyboard", () => {
  let stopKeys: () => void
  let take: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    stopKeys = startKeymap()
    act(() => root.render(<DeskButton />))
  })

  afterEach(() => {
    stopKeys()
    take.mockRestore()
  })

  const deskButton = () => document.querySelector<HTMLElement>("[data-desk-button]")!
  const button = (text: string) =>
    [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === text)!
  const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!

  function press(k: string) {
    const at = document.activeElement ?? document.body
    act(() => {
      at.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }))
    })
  }

  /** The dialog hands focus back a task after it closes. */
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

  /** Desk button, Enter, down to an item, Enter. */
  async function openFromMenu(item: string) {
    act(() => deskButton().focus())
    press("Enter")
    const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) =>
      m.textContent!.includes(item),
    )!
    act(() => entry.focus())
    press("Enter")
    await settle()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  }

  /** Focus is back on the desk button, and Enter opens its menu instead of taking. */
  async function expectBackOnButton() {
    await settle()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(deskButton())
    press("Enter")
    expect(take).not.toHaveBeenCalled()
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
  }

  it("after Esc closes Manage desks", async () => {
    await openFromMenu("Manage desks")
    press("Escape")
    await expectBackOnButton()
  })

  it("after Done in Manage desks", async () => {
    await openFromMenu("Manage desks")
    act(() => button("Done").click())
    await expectBackOnButton()
  })

  it("after the close button in Manage desks", async () => {
    await openFromMenu("Manage desks")
    act(() => button("Close").click())
    await expectBackOnButton()
  })

  it("after the desk on screen is deleted and Manage desks closes", async () => {
    desks.switchTo("main")
    await openFromMenu("Manage desks")
    act(() => byLabel("More for Main").focus())
    press("Enter")
    const del = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) =>
      m.textContent!.startsWith("Delete"),
    )!
    act(() => del.focus())
    press("Enter")
    await settle()
    act(() => button("Delete").click())
    await settle()
    expect(desks.get().desks.map((d) => d.name)).not.toContain("Main")
    press("Escape")
    await expectBackOnButton()
  })

  it("after New desk is cancelled", async () => {
    await openFromMenu("New desk")
    act(() => button("Cancel").click())
    await expectBackOnButton()
  })

  it("keeps focus in New desk when Manage desks hands over to it", async () => {
    await openFromMenu("Manage desks")
    act(() => button("New desk").click())
    await settle()
    expect(document.activeElement).toBe(document.querySelector('input[placeholder="Youth night"]'))
  })
})

describe("desk menu changes a screen reader hears", () => {
  const status = () => document.querySelector('[role="status"]')!
  // Whether the menu was still up each time a change ran.
  let menuWhenRun: boolean[]
  // Whether the status line was hidden from readers each time its words changed.
  let hiddenWhenSaid: (Element | null)[]
  let watch: MutationObserver
  const menuOpen = () => document.querySelector('[role="menu"]') !== null

  beforeEach(() => {
    menuWhenRun = []
    hiddenWhenSaid = []
    for (const name of ["switchTo", "toggleEdit"] as const) {
      const real = desks[name].bind(desks)
      vi.spyOn(desks, name).mockImplementation((...args: unknown[]) => {
        menuWhenRun.push(menuOpen())
        return (real as (...a: unknown[]) => void)(...args)
      })
    }
    act(() =>
      root.render(
        <>
          <DeskButton />
          <Said />
        </>,
      ),
    )
    watch = new MutationObserver(() =>
      hiddenWhenSaid.push(status().closest('[aria-hidden="true"]')),
    )
    watch.observe(status(), { childList: true, characterData: true, subtree: true })
  })

  afterEach(() => {
    watch.disconnect()
    vi.restoreAllMocks()
  })

  /** Open the menu and click an item. Resolves once focus is back on the desk button. */
  async function pick(item: string, check: () => void) {
    const trigger = document.querySelector<HTMLElement>("[data-desk-button]")!
    act(() => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      )
    })
    // The open menu hides the rest of the window, status line included.
    expect(status().closest('[aria-hidden="true"]')).not.toBeNull()
    const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) =>
      m.textContent!.includes(item),
    )!
    act(() => entry.click())
    // The change does not wait for the menu to finish closing. Only the words do.
    expect(menuWhenRun).toEqual([true])
    expect(status().textContent!.trim()).toBe("")
    check()
    await act(() => vi.waitFor(() => expect(document.activeElement).toBe(trigger)))
    expect(hiddenWhenSaid.every((h) => h === null)).toBe(true)
  }

  it("switches desk on select, and says so once the menu has closed", async () => {
    // With a warning standing in the island, the switch is said on the status line.
    island.notify({ tone: "warn", title: "Mic lost" })
    await pick("Worship", () => expect(activeDesk(desks.get()).name).toBe("Worship"))
    expect(status().textContent!.trim()).toBe("Worship desk")
    expect(hiddenWhenSaid.length).toBeGreaterThan(0)
  })

  it("shows the switch notice once the menu has closed", async () => {
    // Clear the notice from the switch to Sermon before each test.
    island.reset()
    const notify = island.notify.bind(island)
    const menuWhenShown: boolean[] = []
    vi.spyOn(island, "notify").mockImplementation((n) => {
      menuWhenShown.push(menuOpen())
      return notify(n)
    })
    await pick("Worship", () => expect(island.get().notice).toBeNull())
    expect(menuWhenShown).toEqual([false])
    expect(island.get().notice?.title).toBe("Worship desk")
  })

  it("drops the menu's switch notice when ⌥3 switched again before the menu closed", async () => {
    island.reset()
    const stopKeys = startKeymap()
    try {
      await pick("Worship", () => {
        const at = document.activeElement ?? document.body
        act(() => {
          at.dispatchEvent(
            new KeyboardEvent("keydown", {
              code: "Digit3",
              key: "£",
              altKey: true,
              bubbles: true,
              cancelable: true,
            }),
          )
        })
        expect(activeDesk(desks.get()).name).toBe("Sermon")
      })
    } finally {
      stopKeys()
    }
    // The Sermon notice stays, with the way back to Worship.
    expect(island.get().notice?.title).toBe("Sermon desk")
    expect(island.get().notice?.action?.label).toMatch(/^Worship /)
  })

  it("starts editing on select, and says so once the menu has closed", async () => {
    await pick("Edit layout", () => expect(desks.get().edit).not.toBeNull())
    expect(status().textContent!.trim()).toMatch(/^Editing Sermon\./)
    expect(hiddenWhenSaid.length).toBeGreaterThan(0)
  })
})
