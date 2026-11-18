// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { island } from "@/engine/island"
import { placeCard, tour, TOUR_STEPS, useTour } from "@/lib/tour"
import { useBroadcastStore } from "@/stores/broadcast-store"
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
  useBroadcastStore.setState(offAir)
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

  it("stops if something goes on air midway", () => {
    const { from } = startFrom("Settings")
    key("ArrowRight")
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    expect(card()).toBeNull()
    expect(useTour.getState().steps).toBeNull()
    expect(document.activeElement).toBe(from)
  })

  it("steps aside while the island has something urgent, then carries on", () => {
    startFrom("Settings")
    key("ArrowRight")
    act(() => island.setScreenLost({ screen: "live", name: "Projector", lastSent: null }))
    expect(card()).toBeNull()
    act(() => island.setScreenLost(null))
    expect(title()).toBe("The island")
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
