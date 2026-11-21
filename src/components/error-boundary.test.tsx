// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import { CrashCard } from "./crash-card"
import { ErrorBoundary } from "./error-boundary"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

function Crash(): never {
  throw new Error("boom")
}

async function crashInto(fallback?: (error: Error, stack: string | null) => React.ReactNode) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, "error").mockImplementation(() => {})
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <ErrorBoundary fallback={fallback}>
        <Crash />
      </ErrorBoundary>,
    ),
  )
  return {
    host,
    done() {
      act(() => root.unmount())
      host.remove()
      vi.restoreAllMocks()
    },
  }
}

describe("ErrorBoundary", () => {
  it("goes black without a fallback, so a room screen never shows an error", async () => {
    const { host, done } = await crashInto()
    expect(host.textContent).toBe("")
    expect(host.firstElementChild!.className).toContain("bg-black")
    done()
  })

  it("heads the crash card in warning amber and nothing in red", async () => {
    const { host, done } = await crashInto((error, stack) => (
      <CrashCard error={error} componentStack={stack} />
    ))
    expect(host.querySelector("h1")!.textContent).toBe("Hark hit a problem")
    // Red is for on air only. The card's accent is the warning token.
    expect(host.querySelector("svg")!.getAttribute("class")).toContain("text-warning")
    expect(host.innerHTML).not.toMatch(/\b(?:text|bg|border)-(?:live|red|destructive)/)
    done()
  })
})
