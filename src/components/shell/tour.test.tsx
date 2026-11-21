// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string) => Promise<unknown>>(() => Promise.resolve(null)),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { startOutputEvents } from "@/engine/outputs"
import { placeCard, tour, TOUR_STEPS, useTour } from "@/lib/tour"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import type { VerseRenderData } from "@/types"
import { Tour } from "./tour"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let desk: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

/** jsdom lays nothing out, so a part on screen is given a box by hand. */
function part(html: string, shown = true): HTMLElement {
  const wrap = document.createElement("div")
  wrap.innerHTML = html
  const el = wrap.firstElementChild as HTMLElement
  desk.appendChild(el)
  if (!shown) return el
  for (const e of [el, ...el.querySelectorAll<HTMLElement>("*")]) {
    e.getClientRects = () => [{}] as unknown as DOMRectList
    e.getBoundingClientRect = () =>
      ({ left: 100, top: 100, width: 300, height: 400, right: 400, bottom: 500 }) as DOMRect
  }
  return el
}

const verse = (reference: string): VerseRenderData => ({ reference, segments: [] })
const offAir = {
  program: null,
  programMedia: null,
  programSlide: null,
  programCountdown: null,
}

beforeEach(() => {
  island.reset()
  invoke.mockImplementation(() => Promise.resolve(null))
  useBroadcastStore.setState(offAir)
  useOutputStore.setState({ outputOpen: false, retainedOnAir: false })
  desk = document.body.appendChild(document.createElement("div"))
  part('<header data-slot="top-bar"><button data-tour="settings">Settings</button></header>')
  part('<div data-slot="island"></div>')
  part('<section data-piece="schedule"></section>')
  part('<section data-piece="preview"></section>')
  part('<section data-piece="program"></section>')
  // Heard today sits on another desk, so it takes no room.
  part('<section data-piece="heard"></section>', false)
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<Tour />))
})

afterEach(() => {
  act(() => tour.end())
  act(() => root.unmount())
  host.remove()
  desk.remove()
})

const card = () => document.querySelector<HTMLElement>('[role="dialog"]')
const title = () => card()?.querySelector("h2")?.textContent
const button = (name: string) =>
  [...(card()?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes(name))

function key(name: string, init: KeyboardEventInit = {}) {
  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, ...init }),
    )
  })
}

function startFrom(label: string) {
  const from = [...desk.querySelectorAll("button")].find((b) => b.textContent === label)!
  from.focus()
  let started = false
  act(() => {
    started = tour.start()
  })
  return { from, started }
}

describe("the tour", () => {
  it("covers only the parts on screen, and keeps the finder", () => {
    const { started } = startFrom("Settings")
    expect(started).toBe(true)
    const ids = useTour.getState().steps!.map((s) => s.id)
    expect(ids).toEqual([
      "top-bar",
      "island",
      "schedule",
      "preview",
      "program",
      "finder",
      "settings",
    ])
    // Desks and Heard today aren't on this desk, so they are left out.
    expect(ids).not.toContain("heard")
    expect(ids).not.toContain("desks")
    expect(TOUR_STEPS.find((s) => s.id === "finder")?.keep).toBe(true)
  })

  it("shows the sermon pieces before Settings when they are on the desk", () => {
    part('<section data-piece="summary"></section>')
    part('<section data-piece="timer"></section>')
    startFrom("Settings")
    const ids = useTour.getState().steps!.map((s) => s.id)
    expect(ids.slice(-3)).toEqual(["summary", "timer", "settings"])
  })

  it("is a labelled dialog that announces each step and takes focus", () => {
    startFrom("Settings")
    const dialog = card()!
    expect(dialog.getAttribute("aria-modal")).toBe("true")
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe(
      "The top bar",
    )
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      "Tour, step 1 of 7: The top bar",
    )
    expect(document.activeElement?.textContent).toBe("Next")
    expect(dialog.textContent).toContain("Step 1 of 7")
  })

  it("steps forward and back with the buttons and the arrow keys", () => {
    startFrom("Settings")
    expect(button("Back")).toBeUndefined()
    act(() => button("Next")!.click())
    expect(title()).toBe("The island")
    key("ArrowRight")
    expect(title()).toBe("Schedule")
    key("ArrowLeft")
    expect(title()).toBe("The island")
    act(() => button("Back")!.click())
    expect(title()).toBe("The top bar")
  })

  it("ends on Done and gives focus back", () => {
    const { from } = startFrom("Settings")
    for (let i = 0; i < 6; i++) act(() => button("Next")!.click())
    expect(title()).toBe("Settings")
    act(() => button("Done")!.click())
    expect(card()).toBeNull()
    expect(useTour.getState().steps).toBeNull()
    expect(document.activeElement).toBe(from)
  })

  it("skips with Escape or Skip tour and gives focus back", () => {
    const { from } = startFrom("Settings")
    key("ArrowRight")
    key("Escape")
    expect(card()).toBeNull()
    expect(document.activeElement).toBe(from)

    startFrom("Settings")
    act(() => button("Skip tour")!.click())
    expect(card()).toBeNull()
    expect(document.activeElement).toBe(from)
  })

  it("keeps Tab inside the card", () => {
    startFrom("Settings")
    key("ArrowRight")
    // Skip tour, Back, Next.
    expect(document.activeElement?.textContent).toBe("Next")
    key("Tab")
    expect(document.activeElement?.textContent).toBe("Skip tour")
    key("Tab", { shiftKey: true })
    expect(document.activeElement?.textContent).toBe("Next")
    // Focus wandering out is brought back.
    act(() => desk.querySelector<HTMLElement>('[data-tour="settings"]')!.focus())
    expect(card()!.contains(document.activeElement)).toBe(true)
  })

  it("focuses Next on a card that can take focus", () => {
    // A real webview won't focus anything under visibility: hidden, so the card
    // must not use it while it waits to be measured. jsdom focuses it anyway.
    const hidden: string[] = []
    const focus = vi.spyOn(HTMLElement.prototype, "focus")
    focus.mockImplementation(function (this: HTMLElement) {
      const card = this.closest("[data-tour-card]")
      if (card?.classList.contains("invisible")) hidden.push(this.textContent ?? "")
    })
    try {
      startFrom("Settings")
      key("ArrowRight")
    } finally {
      focus.mockRestore()
    }
    expect(hidden).toEqual([])
  })

  it("won't start while something is on air", () => {
    useBroadcastStore.setState({ program: verse("John 3:16") })
    const { started } = startFrom("Settings")
    expect(started).toBe(false)
    expect(card()).toBeNull()
  })

  it("won't start over a slide the room screen kept across a reload", async () => {
    // This window reloaded, so Program here is empty, but the room screen is
    // open and the backend still holds the slide it shows.
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "live_output_is_open"
          ? true
          : cmd === "get_live_output"
            ? { verse: null, slide: { id: "welcome" } }
            : null,
      ),
    )
    const stop = startOutputEvents()
    try {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(useOutputStore.getState()).toMatchObject({ outputOpen: true, retainedOnAir: true })
      const { started } = startFrom("Settings")
      expect(started).toBe(false)
      expect(card()).toBeNull()
    } finally {
      stop()
    }
  })

  it("starts once the room screen is closed, even if the backend kept a slide", () => {
    useOutputStore.setState({ outputOpen: false, retainedOnAir: true })
    expect(startFrom("Settings").started).toBe(true)
  })

  it("stops if the room screen turns out to show something midway", () => {
    const { from } = startFrom("Settings")
    key("ArrowRight")
    act(() => useOutputStore.setState({ outputOpen: true, retainedOnAir: true }))
    expect(card()).toBeNull()
    expect(document.activeElement).toBe(from)
  })

  it("stops if something goes on air midway", () => {
    const { from } = startFrom("Settings")
    key("ArrowRight")
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    expect(card()).toBeNull()
    expect(useTour.getState().steps).toBeNull()
    expect(document.activeElement).toBe(from)
  })

  it("ends when the island has a warning, and stays ended once it clears", () => {
    // The operator goes to fix the mic or screen in a dialog. The tour must not
    // come back over that dialog and pull focus from it.
    const { from } = startFrom("Settings")
    key("ArrowRight")
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(card()).toBeNull()
    expect(useTour.getState().steps).toBeNull()
    expect(document.activeElement).toBe(from)
    act(() => island.setScreenLost(null))
    expect(card()).toBeNull()

    startFrom("Settings")
    act(() =>
      island.setProblem({
        label: "Mic disconnected",
        title: "Mic lost",
        detail: "Check the cable.",
      }),
    )
    expect(useTour.getState().steps).toBeNull()
  })

  it("won't start while the island has a warning", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    const { started } = startFrom("Settings")
    expect(started).toBe(false)
    expect(card()).toBeNull()
  })
})

describe("the tour and the operator keys", () => {
  let stop: () => void
  const next = verse("John 3:16")

  beforeEach(() => {
    useBroadcastStore.setState({ preview: next })
    stop = startKeymap()
  })

  afterEach(() => stop())

  it("keeps focus on the card when the veil is clicked", () => {
    startFrom("Settings")
    const veil = document.querySelector('[data-slot="tour"] > div')!
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
    veil.dispatchEvent(down)
    // The webview moves focus to the page on a mousedown it is let have.
    expect(down.defaultPrevented).toBe(true)
  })

  it("runs the tour's keys and never Take, even with focus off the card", () => {
    startFrom("Settings")
    act(() => (document.activeElement as HTMLElement).blur())
    expect(document.activeElement).toBe(document.body)
    key("ArrowRight")
    expect(title()).toBe("The island")
    key("Enter")
    key(" ", { code: "Space" })
    key("b", { code: "KeyB" })
    expect(useBroadcastStore.getState().program).toBeNull()
    key("Escape")
    expect(useTour.getState().steps).toBeNull()
  })

  const settings = () => desk.querySelector<HTMLElement>('[data-tour="settings"]')!
  const enterAndSpace = () => {
    key("Enter")
    key(" ", { code: "Space" })
  }

  it("never Takes on the next Enter or Space after Escape, started from Help", () => {
    // Help closes Settings, then starts the tour with the Settings button to go back to.
    act(() => void tour.start(settings()))
    key("Escape")
    expect(document.activeElement).toBe(settings())
    enterAndSpace()
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("never Takes on the next Enter or Space after Escape, started from the setup card", () => {
    // The setup card's button goes away once the tour is offered, so focus falls back to Settings.
    part("<button>Take the tour</button>").focus()
    act(() => void tour.start())
    desk.lastElementChild!.remove()
    key("Escape")
    expect(document.activeElement).toBe(settings())
    enterAndSpace()
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("never Takes after Done or Skip tour pressed from the keyboard", () => {
    act(() => void tour.start(settings()))
    // A button pressed with Enter or Space clicks with detail 0.
    act(() =>
      button("Skip tour")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })),
    )
    enterAndSpace()
    expect(useBroadcastStore.getState().program).toBeNull()

    act(() => void tour.start(settings()))
    for (let i = 0; i < 6; i++) key("ArrowRight")
    act(() => button("Done")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })))
    expect(document.activeElement).toBe(settings())
    enterAndSpace()
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("never Takes after an automatic end when the tour was driven by keyboard", () => {
    // Started with a click, then stepped with the arrow keys.
    act(() => void tour.start(settings()))
    key("ArrowRight")
    act(() =>
      island.setProblem({
        label: "Mic disconnected",
        title: "Mic lost",
        detail: "Check the cable.",
      }),
    )
    expect(useTour.getState().steps).toBeNull()
    expect(document.activeElement).toBe(settings())
    enterAndSpace()
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("never Takes after an automatic end when the tour was started by keyboard", () => {
    act(() => void tour.start(settings(), true))
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(useTour.getState().steps).toBeNull()
    expect(document.activeElement).toBe(settings())
    enterAndSpace()
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("follows the click rule after an automatic end of a tour run by mouse: Space Takes", () => {
    act(() => void tour.start(settings()))
    act(() => button("Next")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })))
    act(() =>
      island.setProblem({
        label: "Mic disconnected",
        title: "Mic lost",
        detail: "Check the cable.",
      }),
    )
    expect(document.activeElement).toBe(settings())
    key(" ", { code: "Space" })
    expect(useBroadcastStore.getState().program).toEqual(next)
  })

  it("follows the click rule after Skip tour is clicked: Space Takes", () => {
    act(() => void tour.start(settings()))
    act(() =>
      button("Skip tour")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
    )
    expect(document.activeElement).toBe(settings())
    key(" ", { code: "Space" })
    expect(useBroadcastStore.getState().program).toEqual(next)
  })
})

describe("placeCard", () => {
  const view = { width: 1600, height: 900 }
  const size = { width: 370, height: 220 }

  it("puts the card below a short part like the top bar", () => {
    const p = placeCard({ left: 0, top: 0, width: 1600, height: 64 }, size, view)
    expect(p.side).toBe("below")
    expect(p.top).toBe(64 + 18)
    expect(p.left).toBe((1600 - 370) / 2)
  })

  it("puts the card beside a tall piece, left first", () => {
    const p = placeCard({ left: 800, top: 80, width: 400, height: 700 }, size, view)
    expect(p.side).toBe("left")
    expect(p.left).toBe(800 - 18 - 370)
  })

  it("goes right when there is no room on the left", () => {
    const p = placeCard({ left: 20, top: 80, width: 400, height: 700 }, size, view)
    expect(p.side).toBe("right")
    expect(p.left).toBe(20 + 400 + 18)
  })

  it("keeps the arrow on the card's edge", () => {
    const p = placeCard({ left: 0, top: 0, width: 40, height: 40 }, size, view)
    expect(p.side).toBe("below")
    expect(p.left).toBe(16)
    expect(p.arrow).toBeGreaterThanOrEqual(24)
  })

  it("sits in the middle when there is no part or no room", () => {
    expect(placeCard(null, size, view)).toEqual({
      left: (1600 - 370) / 2,
      top: (900 - 220) / 2,
      side: null,
      arrow: 0,
    })
    const p = placeCard({ left: 0, top: 0, width: 1600, height: 900 }, size, view)
    expect(p.side).toBeNull()
  })
})
