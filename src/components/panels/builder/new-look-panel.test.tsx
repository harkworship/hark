// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve([])),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
vi.mock("@/engine/ai-deck/run", async (orig) => ({
  ...(await orig<typeof import("@/engine/ai-deck/run")>()),
  startJob: vi.fn(() => Promise.resolve()),
}))

import { closeNewLook, openNewLook, useNewLookUi } from "@/engine/ai-deck/new-look-ui"
import { startJob } from "@/engine/ai-deck/run"
import { createDomMeasurer } from "@/components/presentation/measure-text"
import { usePresentationStore } from "@/stores/presentation-store"
import { NewLookPanel } from "./new-look-panel"
import { mountEnv, settle, type } from "./test-helpers"

let root: Root
let host: HTMLElement

beforeEach(() => {
  mountEnv()
  vi.mocked(startJob).mockClear()
  const ps = usePresentationStore.getState()
  ps.openNew()
  ps.setTitle("Sunday")
  ps.saveEditor()
  ps.closeEditor()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
  closeNewLook()
  online(true)
  usePresentationStore.setState({ items: [], isEditorOpen: false, draft: null })
})

const online = (on: boolean) => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(on)
  window.dispatchEvent(new Event(on ? "online" : "offline"))
}
const back = vi.fn()
const deck = () => usePresentationStore.getState().items[0]!
const btn = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!
const feel = () => document.querySelector<HTMLInputElement>("input")!

describe("NewLookPanel", () => {
  it("is closed until a deck asks for it", async () => {
    await act(async () => root.render(<NewLookPanel />))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => openNewLook(deck().id, back))
    await settle()
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    expect(document.body.textContent).toContain("The original won't change")
    expect(document.body.textContent).not.toMatch(/claude/i)
  })

  it("starts the job for the deck with no feel when none was typed", async () => {
    await act(async () => root.render(<NewLookPanel />))
    await act(async () => openNewLook(deck().id, back))
    await settle()
    await act(async () => btn("Start").click())
    expect(startJob).toHaveBeenCalledTimes(1)
    expect(startJob).toHaveBeenCalledWith({
      kind: "newLook",
      deck: deck(),
      feel: undefined,
      measure: createDomMeasurer,
    })
    expect(useNewLookUi.getState().deckId).toBeNull()
  })

  it("keeps the feel while the computer is offline", async () => {
    await act(async () => root.render(<NewLookPanel />))
    await act(async () => openNewLook(deck().id, back))
    await settle()
    type(feel(), "calm")
    act(() => online(false))
    expect(document.body.textContent).toContain("Hark Builder needs the internet")
    expect(btn("Start").disabled).toBe(true)
    await act(async () => feel().form!.requestSubmit())
    expect(startJob).not.toHaveBeenCalled()
    act(() => online(true))
    await act(async () => btn("Start").click())
    expect(startJob).toHaveBeenCalledWith({
      kind: "newLook",
      deck: deck(),
      feel: "calm",
      measure: createDomMeasurer,
    })
  })

  it("passes the feel, trimmed, and starts on Enter in the field", async () => {
    await act(async () => root.render(<NewLookPanel />))
    await act(async () => openNewLook(deck().id, back))
    await settle()
    type(feel(), "  warm and simple  ")
    await act(async () => {
      feel().form!.requestSubmit()
    })
    expect(startJob).toHaveBeenCalledWith({
      kind: "newLook",
      deck: deck(),
      feel: "warm and simple",
      measure: createDomMeasurer,
    })
  })

  it("starts nothing on Cancel, and the feel does not carry to the next deck", async () => {
    await act(async () => root.render(<NewLookPanel />))
    await act(async () => openNewLook(deck().id, back))
    await settle()
    type(feel(), "bold")
    back.mockClear()
    await act(async () => btn("Cancel").click())
    await settle()
    expect(back).toHaveBeenCalledOnce()
    expect(startJob).not.toHaveBeenCalled()
    expect(useNewLookUi.getState().deckId).toBeNull()

    await act(async () => openNewLook(deck().id, back))
    await settle()
    expect(feel().value).toBe("")
  })

  it("closes without starting when the deck has gone", async () => {
    await act(async () => root.render(<NewLookPanel />))
    await act(async () => openNewLook(deck().id, back))
    await settle()
    await act(async () => usePresentationStore.setState({ items: [] }))
    await act(async () => btn("Start").click())
    expect(startJob).not.toHaveBeenCalled()
    expect(useNewLookUi.getState().deckId).toBeNull()
  })
})
