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
import { transcription } from "@/engine/transcription"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { VerseRenderData } from "@/types"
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

  it("says listening may still be on after a failed stop, and keeps focus on its retry", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription" ? Promise.reject("IPC bridge closed") : Promise.resolve(null),
    )
    await act(() => transcription.stop())
    expect(host.textContent).toContain("Listening may still be on")
    expect(host.textContent).toContain("Hark couldn't stop listening")
    expect(button("Start listening")).toBeUndefined()
    const retry = button("Try stopping again")!
    retry.focus()

    // The retry goes through, and the same button now offers to start.
    invoke.mockImplementation(() => Promise.resolve(null))
    await act(async () => {
      retry.click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(host.textContent).not.toContain("Listening may still be on")
    expect(host.textContent).not.toContain("couldn't stop listening")
    expect(button("Start listening")).toBe(retry)
    expect(document.activeElement).toBe(retry)
  })

  it("names what is on air, and what is held while the screens are blank", () => {
    expect(host.textContent).toContain("Off air")
    act(() => useBroadcastStore.setState({ program: verse("John 3:16") }))
    expect(host.textContent).toContain("On airJohn 3:16")
    act(() => useBroadcastStore.setState({ program: null, preBlackProgram: verse("John 3:16") }))
    expect(host.textContent).toContain("Screens blank")
    expect(host.textContent).toMatch(/John 3:16\s+is held/)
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
})
