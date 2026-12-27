// @vitest-environment jsdom
/** Settings while its sections are still loading, and when they can't load. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }))

type Sections = typeof import("./settings-body")
/** Each import of the sections waits here until the test answers it. */
const disk = vi.hoisted(() => ({
  asked: [] as { load: (m: unknown) => void; fail: (e: Error) => void }[],
}))
vi.mock("@/components/load-later", async (original) => {
  const { loadLater } = await original<typeof import("@/components/load-later")>()
  return {
    loadLater: () =>
      loadLater(
        () =>
          new Promise<Sections["SettingsBody"]>((load, fail) =>
            disk.asked.push({ load: load as (m: unknown) => void, fail }),
          ),
      ),
  }
})

import { Overlay } from "@/components/overlay"
import { openSettings, useSettingsDialogStore } from "@/lib/settings-dialog"
import { SettingsDialog } from "./settings-dialog"

let root: Root
let host: HTMLElement
let gear: HTMLButtonElement

const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  )!
/** Wait out Radix's timers, which hand focus back. */
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))
const openFromGear = async () => {
  gear.focus()
  await act(async () => openSettings("audio"))
  await tick()
}
const esc = async () => {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    )
  })
  await tick()
}
const answer = async (how: (one: (typeof disk.asked)[number]) => void) => {
  await act(async () => how(disk.asked.at(-1)!))
  await tick()
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  gear = document.body.appendChild(document.createElement("button"))
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  // As the top bar mounts it.
  act(() =>
    root.render(
      <Overlay
        name="Settings"
        useOpen={() => useSettingsDialogStore((s) => s.isOpen)}
        close={() => useSettingsDialogStore.getState().closeSettings()}
      >
        <SettingsDialog />
      </Overlay>,
    ),
  )
})

afterEach(() => {
  act(() => useSettingsDialogStore.getState().closeSettings())
  act(() => root.unmount())
  host.remove()
  gear.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// The sections stay loaded once they load, as they do in Hark, so the order counts.
describe("Settings before its sections load", { shuffle: false }, () => {
  it("asks for no sections until Settings opens, then takes focus and Esc before they arrive", async () => {
    expect(disk.asked).toHaveLength(0)

    await openFromGear()
    expect(disk.asked).toHaveLength(1)
    expect(dialog()!.querySelector("[aria-label='Opening Settings']")).not.toBeNull()
    expect(dialog()!.contains(document.activeElement)).toBe(true)

    await esc()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(gear)
  })

  it("says so when the sections can't load, and Try again asks for them again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await openFromGear()
    const asked = disk.asked.length
    await answer((one) => one.fail(new Error("gone")))
    expect(dialog()!.textContent).toContain("Settings stopped working.")

    await act(async () => button("Try again").click())
    await tick()
    expect(disk.asked).toHaveLength(asked + 1)

    const focused = document.activeElement
    await answer((one) => one.load(() => <p>The sections</p>))
    expect(dialog()!.textContent).toContain("The sections")
    // Their arrival moves nobody's focus.
    expect(dialog()!.contains(focused)).toBe(true)
    expect(document.activeElement).toBe(focused)
  })
})
