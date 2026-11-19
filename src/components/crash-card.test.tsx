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
import { startKeymap } from "@/engine/keymap"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { CrashCard } from "./crash-card"
import { ErrorBoundary } from "./error-boundary"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
const writeText = vi.fn<(text: string) => Promise<void>>()

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
})

beforeEach(() => {
  writeText.mockReset()
  writeText.mockResolvedValue()
  useOutputStore.setState({ outputOpen: false })
  useTranscriptStore.setState({ isTranscribing: false })
  useBroadcastStore.setState({
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

function Boom(): never {
  throw new Error("Cannot read properties of undefined (reading 'slides')")
}

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(name))

function crash() {
  act(() =>
    root.render(
      <ErrorBoundary
        fallback={(error, stack) => <CrashCard error={error} componentStack={stack} />}
      >
        <Boom />
      </ErrorBoundary>,
    ),
  )
}

describe("the crash card", () => {
  it("is calm, says what happened and puts Reload first", () => {
    crash()
    const alert = host.querySelector('[role="alertdialog"]')!
    expect(alert.getAttribute("aria-modal")).toBe("true")
    expect(alert.textContent).toContain("Hark hit a problem")
    expect(alert.textContent).toContain("The control screen stopped. Reload it to carry on.")
    expect(document.activeElement?.textContent).toBe("Reload Hark")
    expect(host.textContent).toContain("Your schedule, songs and settings are saved")
  })

  it("only mentions room screens and listening when they are running", () => {
    crash()
    expect(host.textContent).not.toContain("Room screens")
    expect(host.textContent).not.toContain("Listening stops")
    act(() => root.unmount())

    useOutputStore.setState({ outputOpen: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useBroadcastStore.setState({ program: { reference: "Romans 8:28", segments: [] } })
    root = createRoot(host)
    crash()
    expect(host.textContent).toContain("They run separately, so this did not reach them.")
    expect(host.textContent).toContain("Listening stops when Hark reloads.")
  })

  it("doesn't say what the room shows, since a send to it can fail", () => {
    // Program holds Romans 8:28, but its send to the room window may have
    // failed, so the card can't promise the room shows it.
    useOutputStore.setState({ outputOpen: true })
    useBroadcastStore.setState({ program: { reference: "Romans 8:28", segments: [] } })
    crash()
    expect(host.textContent).toContain("They run separately, so this did not reach them.")
    expect(host.textContent).not.toContain("Romans 8:28")
    expect(host.textContent).not.toContain("Still showing")
  })

  it("doesn't vouch for a room screen whose display was lost", () => {
    useOutputStore.setState({ outputOpen: true })
    useBroadcastStore.setState({ program: { reference: "Romans 8:28", segments: [] } })
    island.setScreenLost([
      {
        screen: "live",
        name: "Epson Projector",
        onScreen: "Romans 8:28",
        kept: false,
        why: "missing",
      },
    ])
    try {
      crash()
      expect(host.textContent).toContain(
        "Epson Projector was disconnected before this, so Hark can't tell what the room sees.",
      )
      expect(host.textContent).not.toContain("Still showing")
    } finally {
      island.reset()
    }
  })

  it.each([
    [
      "unsure" as const,
      "One of the two Epson Projector displays went before this, and they look the same, so Hark can't tell what the room sees.",
    ],
    [
      "unconfirmed" as const,
      "Hark couldn't confirm the room screen was on Epson Projector before this, so Hark can't tell what the room sees.",
    ],
  ])("says why it can't vouch for the room screen when it is %s", (why, line) => {
    useOutputStore.setState({ outputOpen: true })
    island.setScreenLost([
      { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why },
    ])
    try {
      crash()
      expect(host.textContent).toContain(line)
      expect(host.textContent).not.toContain("was disconnected")
    } finally {
      island.reset()
    }
  })

  it("copies the error, stack, version and OS", async () => {
    crash()
    await act(async () => button("Copy details")!.click())
    const text = writeText.mock.calls[0][0]
    expect(text).toContain(`Hark ${__HARK_VERSION__}`)
    expect(text).toContain(`OS: ${navigator.platform || "unknown"}`)
    expect(text).toContain("Error: Cannot read properties of undefined (reading 'slides')")
    expect(text).toMatch(/Stack:\n[\s\S]*at Boom/)
    expect(text).toContain("Component stack:")
    expect(button("Copied")).toBeDefined()
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Details copied")
  })

  it("says so when the copy fails", async () => {
    writeText.mockRejectedValue(new Error("denied"))
    crash()
    await act(async () => button("Copy details")!.click())
    expect(button("Couldn't copy")).toBeDefined()
  })

  it("shows the same details on request", () => {
    crash()
    expect(host.querySelector("#crash-details")).toBeNull()
    act(() => button("Show technical details")!.click())
    expect(host.querySelector("#crash-details")?.textContent).toContain("Error: Cannot read")
  })
})

describe("keys on the crash card", () => {
  // The operator keys run on the window, as in the app. The card must keep
  // Space, Enter and B, so a press meant for Reload never changes the room.
  let stop: () => void
  const verse = { reference: "John 3:16", segments: [] }

  beforeEach(() => {
    useBroadcastStore.setState({ preview: verse, program: null })
    stop = startKeymap()
  })

  afterEach(() => stop())

  function press(init: KeyboardEventInit) {
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      )
    })
  }

  it("lets Enter and Space on Reload Hark reload, not Take", () => {
    crash()
    expect(document.activeElement?.textContent).toBe("Reload Hark")
    press({ key: "Enter", code: "Enter" })
    press({ key: " ", code: "Space" })
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("never blanks or takes, even with focus off the card", () => {
    const live = { reference: "Psalm 23:1", segments: [] }
    useBroadcastStore.setState({ program: live })
    crash()
    press({ key: "b", code: "KeyB" })
    expect(useBroadcastStore.getState().program).toBe(live)
    ;(document.activeElement as HTMLElement).blur()
    expect(document.activeElement).toBe(document.body)
    press({ key: "b", code: "KeyB" })
    expect(useBroadcastStore.getState().program).toBe(live)
    press({ key: " ", code: "Space" })
    expect(useBroadcastStore.getState().program).toBe(live)
  })
})

describe("the error boundary on a room screen", () => {
  it("goes black with no words, so the room never sees an error", () => {
    act(() =>
      root.render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      ),
    )
    expect(host.querySelector(".bg-black")).not.toBeNull()
    expect(host.textContent).toBe("")
  })
})
