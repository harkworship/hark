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
vi.mock("@/engine/ai-deck/run", async (orig) => ({
  ...(await orig<typeof import("@/engine/ai-deck/run")>()),
  cancelJob: vi.fn(),
  retryJob: vi.fn(() => null),
  dismissJob: vi.fn(),
}))

import { cancelJob, dismissJob, resetJobs, retryJob, useJobStore } from "@/engine/ai-deck/run"
import { JobCard } from "./job-card"
import { mountEnv } from "./test-helpers"

let root: Root
let host: HTMLElement

beforeEach(() => {
  mountEnv()
  vi.clearAllMocks()
  resetJobs()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetJobs()
})

const btn = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!

describe("JobCard while building", () => {
  it("says it is redesigning when the job is a New look", () => {
    act(() =>
      useJobStore.setState({ phase: "running", kind: "newLook", title: "Sunday", progress: 0.4 }),
    )
    act(() => root.render(<JobCard />))
    expect(host.querySelector('[role="progressbar"]')!.getAttribute("aria-label")).toBe(
      "Redesigning",
    )
  })

  const running = {
    phase: "running" as const,
    kind: "builder" as const,
    title: "Easter welcome",
    line: "Planning the slides",
    stage: "plan" as const,
  }

  it("shows the title and the stage line, and no bar while the size is unknown", async () => {
    useJobStore.setState({ ...running, progress: null })
    await act(async () => root.render(<JobCard />))
    expect(host.querySelector('[data-testid="building-card"]')).toBeTruthy()
    expect(host.textContent).toContain("Easter welcome")
    expect(host.querySelector('[role="status"]')!.textContent).toBe("Planning the slides")
    expect(host.querySelector('[role="progressbar"]')).toBeNull()
  })

  it("shows a bar once progress is known", async () => {
    useJobStore.setState({
      ...running,
      stage: "layout",
      line: "Laying out 3 of 8",
      progress: 0.375,
    })
    await act(async () => root.render(<JobCard />))
    const bar = host.querySelector('[role="progressbar"]')!
    expect(bar.getAttribute("aria-valuenow")).toBe("38")
  })

  it("cancels, and then says it is cancelling", async () => {
    useJobStore.setState({ ...running, progress: null })
    await act(async () => root.render(<JobCard />))
    await act(async () => btn("Cancel").click())
    expect(cancelJob).toHaveBeenCalledTimes(1)

    await act(async () => useJobStore.setState({ cancelling: true }))
    expect(btn("Cancelling").disabled).toBe(true)
  })

  it("uses neutral surfaces: no red and no white", async () => {
    useJobStore.setState({ ...running, progress: 0.5 })
    await act(async () => root.render(<JobCard />))
    const card = host.querySelector<HTMLElement>('[data-testid="building-card"]')!
    expect(card.className).not.toMatch(/live|bg-sel|destructive/)
    expect(host.querySelector('[role="progressbar"] > div')!.className).toContain("bg-action")
  })
})

describe("JobCard when it failed", () => {
  const failed = {
    phase: "failed" as const,
    kind: "builder" as const,
    title: "Easter welcome",
    error: { kind: "unavailable" as const, message: "Hark Builder isn't answering. Try again." },
  }

  it("has a neutral outline, an amber icon, the message and Try again", async () => {
    useJobStore.setState(failed)
    await act(async () => root.render(<JobCard />))
    const card = host.querySelector<HTMLElement>('[data-testid="failed-card"]')!
    expect(card.className).toContain("border-field-edge")
    expect(card.className).not.toMatch(/border-live|border-warning|text-live/)
    expect(card.querySelector("svg")!.getAttribute("class")).toContain("text-warning")
    expect(card.textContent).toContain("Hark Builder isn't answering. Try again.")

    await act(async () => btn("Try again").click())
    expect(retryJob).toHaveBeenCalledTimes(1)
  })

  it("removes the card with a plain bin button, not a red one", async () => {
    useJobStore.setState(failed)
    await act(async () => root.render(<JobCard />))
    const remove = btn("Remove")
    expect(remove.querySelector("svg")!.getAttribute("class")).toContain("lucide-trash")
    expect(remove.className).not.toMatch(/live|destructive|red/)
    await act(async () => remove.click())
    expect(dismissJob).toHaveBeenCalledTimes(1)
  })

  it("offers no Try again when there is no key to try with", async () => {
    useJobStore.setState({
      ...failed,
      error: { kind: "noKey", message: "Hark Builder needs Hark Cloud." },
    })
    await act(async () => root.render(<JobCard />))
    expect(host.textContent).toContain("Hark Builder needs Hark Cloud.")
    expect(btn("Try again")).toBeUndefined()
  })

  it("says the limit was reached in the card's words", async () => {
    useJobStore.setState({
      ...failed,
      error: {
        kind: "limit",
        message: "You've used this month's decks. They come back on the 1st.",
      },
    })
    await act(async () => root.render(<JobCard />))
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("used this month's decks")
  })
})

describe("JobCard when idle or done", () => {
  it("renders nothing", async () => {
    await act(async () => root.render(<JobCard />))
    expect(host.innerHTML).toBe("")
    await act(async () => useJobStore.setState({ phase: "done", deckId: "d1" }))
    expect(host.innerHTML).toBe("")
  })
})
