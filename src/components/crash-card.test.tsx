// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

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
    const alert = host.querySelector('[role="alert"]')!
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
    expect(host.textContent).toContain("Still showing Romans 8:28.")
    expect(host.textContent).toContain("Listening stops when Hark reloads.")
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
