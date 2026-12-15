// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HarkCloudPanel, type CloudPanelState } from "./hark-cloud-panel"
import { mountEnv, settle } from "./test-helpers"

let root: Root
let host: HTMLElement

beforeEach(() => {
  mountEnv()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
})

const btn = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)

async function show(state: CloudPanelState, extra: { note?: string; onStart?: () => void } = {}) {
  const onOpenChange = vi.fn()
  await act(async () =>
    root.render(<HarkCloudPanel open onOpenChange={onOpenChange} state={state} {...extra} />),
  )
  await settle()
  return onOpenChange
}

describe("HarkCloudPanel", () => {
  it("says what Hark Cloud is, what it pays for and what it costs", async () => {
    await show("join")
    const text = document.body.textContent!
    expect(text).toContain("Hark is free. Hark Cloud pays for the online parts.")
    for (const perk of [
      "Hark Builder, which makes a presentation from a prompt or your notes",
      "Sermon summaries",
      "Transcription without a fast computer",
    ]) {
      expect(text).toContain(perk)
    }
    expect(text).toContain("$4 a month")
    expect(text).not.toMatch(/claude/i)
  })

  it("starts Hark Cloud from its one primary, and Not now closes", async () => {
    const onStart = vi.fn()
    const onOpenChange = await show("join", { onStart })
    await act(async () => btn("Start Hark Cloud")!.click())
    expect(onStart).toHaveBeenCalledTimes(1)
    await act(async () => btn("Not now")!.click())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("says it needs the internet when offline, with no way to start", async () => {
    await show("offline")
    expect(document.body.textContent).toContain("Hark Cloud needs the internet")
    expect(btn("Start Hark Cloud")).toBeUndefined()
    expect(btn("$4 a month")).toBeUndefined()
    expect(document.body.textContent).not.toContain("$4 a month")
  })

  it("says the limit was reached, with the note, and offers only Close", async () => {
    const onOpenChange = await show("limit", { note: "Back on Dec 1." })
    expect(document.body.textContent).toContain(
      "Hark Cloud has reached its limit for now. Back on Dec 1.",
    )
    expect(btn("Start Hark Cloud")).toBeUndefined()
    await act(async () => btn("Close")!.click())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("uses no red", async () => {
    await show("limit")
    expect(document.querySelector('[role="dialog"]')!.innerHTML).not.toMatch(/\blive\b|bg-red/)
  })
})
