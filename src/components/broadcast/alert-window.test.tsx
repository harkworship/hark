// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const sent = vi.hoisted(() => [] as (Record<string, unknown> | null)[])
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: { alert: Record<string, unknown> | null }) => {
    if (cmd === "set_alert") sent.push(args!.alert)
    return Promise.resolve(null)
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { startAlerts } from "@/engine/alert"
import { startKeymap } from "@/engine/keymap"
import { HARK_LOOK } from "@/lib/alert"
import { useAlerts } from "@/stores/alert-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"
import { until } from "@/test/clock"
import { enter } from "@/test/keys"
import { AlertWindow, BroadcastSettings } from "./windows"
import { RemoveAlert } from "./remove-alert"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stops: (() => void)[] = []

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

function Screens() {
  const tab = useUiStore((s) => s.screens)
  const { closeScreens } = useUiStore.getState()
  return (
    <BroadcastSettings
      open={tab !== null}
      onOpenChange={(open) => !open && closeScreens()}
      tab={tab ?? "main"}
    />
  )
}

beforeEach(async () => {
  sent.length = 0
  useAlerts.setState(useAlerts.getInitialState(), true)
  useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
  useOutputStore.setState({ ...useOutputStore.getInitialState(), outputOpen: true }, true)
  useUiStore.setState({ alertOpen: false, screens: null, backToAlert: false })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  stops = [startKeymap(), startAlerts()]
  await act(async () =>
    root.render(
      <>
        <RemoveAlert />
        <AlertWindow />
        <Screens />
      </>,
    ),
  )
})

afterEach(async () => {
  if (box()) await write("")
  for (const stop of stops) stop()
  act(() => root.unmount())
  host.remove()
})

const box = () => document.querySelector<HTMLTextAreaElement>("textarea")!
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name),
  )!
const click = (name: string) => act(async () => button(name).click())
const status = () => document.querySelector('[role="dialog"] footer [role="status"]')!.textContent
const write = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value)
    box().dispatchEvent(new Event("input", { bubbles: true }))
  })
const key = (init: KeyboardEventInit) =>
  act(
    async () =>
      void (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      ),
  )
const open = async () => {
  await key({ key: "a", code: "KeyA" })
  await until(() => expect(box()).toBeTruthy())
}

describe("the Alert window", () => {
  it("opens on A, and nothing reaches the room until Show", async () => {
    await open()
    expect(document.activeElement).toBe(box())
    await write("Lunch is ready")
    expect(status()).toContain("The room sees nothing until you press Show")
    expect(sent).toEqual([])
    await click("Show to the room")
    expect(sent).toMatchObject([{ words: "Lunch is ready", hidden: false }])
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("On screen now")
  })

  it("needs two presses of Enter, and one held down is only one", async () => {
    await open()
    await write("Lunch is ready")
    await key({ key: "Enter", code: "Enter" })
    expect(document.activeElement).toBe(button("Show to the room"))
    await key({ key: "Enter", code: "Enter", repeat: true })
    expect(sent).toEqual([])
    await act(async () => enter((run) => run()))
    expect(sent).toHaveLength(1)
  })

  it("won't show words with a blank still to fill", async () => {
    await open()
    await click("Car")
    expect(box().value).toBe("Car [number plate] is blocking the gate")
    expect(box().value.slice(box().selectionStart, box().selectionEnd)).toBe("[number plate]")
    expect(status()).toBe("Fill in the number plate, then show it")
    await click("Show to the room")
    expect(sent).toEqual([])
  })

  it("won't show anything while the screen is blank or off, and says why", async () => {
    await open()
    await write("Lunch is ready")
    act(() => useBroadcastStore.setState({ holdAutomatic: true }))
    expect(status()).toContain("The screen is blank")
    await click("Show to the room")
    act(() => useBroadcastStore.setState({ holdAutomatic: false }))
    act(() => useOutputStore.setState({ outputOpen: false }))
    expect(status()).toContain("The main screen is off")
    await click("Show to the room")
    expect(sent).toEqual([])
  })

  it("won't send the same alert twice, and takes new words in its place", async () => {
    await open()
    await write("One")
    await click("Show to the room")
    await click("Show it again")
    expect(sent).toHaveLength(1)
    await write("Two")
    await click("Show new words")
    expect(sent).toMatchObject([{ words: "One" }, { words: "Two" }])
  })

  it("lets one alert stay till it is removed, and leaves the saved look alone", async () => {
    await open()
    await write("Lunch is ready")
    await click("Till I remove it")
    await click("Show to the room")
    expect(sent).toMatchObject([{ end: null }])
    expect(useAlerts.getState().look).toEqual(HARK_LOOK)
  })

  it("says an alert behind Blank comes back by itself", async () => {
    await open()
    await write("Lunch is ready")
    await click("Show to the room")
    act(() => useBroadcastStore.setState({ holdAutomatic: true }))
    expect(status()).toContain("It comes back with the screen")
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      "Waiting for the screen",
    )
  })

  it("keeps words that were typed and not shown when the window is closed", async () => {
    await open()
    await write("Car 21")
    await key({ key: "Escape", code: "Escape" })
    await until(() => expect(box()).toBeNull())
    await open()
    expect(box().value).toBe("Car 21")
  })

  it("comes back with the words after Change look", async () => {
    await open()
    await write("Car 21")
    await click("Change look")
    await until(() => expect(document.body.textContent).toContain("Ready-made looks"))
    expect(box()).toBeNull()
    await click("Night")
    await click("Done")
    await until(() => expect(box()?.value).toBe("Car 21"))
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Night")
    expect(sent).toEqual([])
  })

  it("saves the words, once, and deletes only the ones in use", async () => {
    await open()
    await write("Prayer meeting at 6")
    await click("Save these words")
    expect(useAlerts.getState().words.at(-1)).toBe("Prayer meeting at 6")
    expect(button("Save these words").disabled).toBe(true)
    await click("Delete the saved words")
    expect(useAlerts.getState().words).not.toContain("Prayer meeting at 6")
    expect(useAlerts.getState().words).toHaveLength(3)
    expect(box().value).toBe("Prayer meeting at 6")
  })
})

describe("taking an alert off", () => {
  it("goes on Shift+A, and the button is there only while one is up", async () => {
    expect(button("Remove alert")).toBeUndefined()
    await key({ key: "A", code: "KeyA", shiftKey: true })
    expect(sent).toEqual([])
    await open()
    await write("Lunch is ready")
    await click("Show to the room")
    await key({ key: "Escape", code: "Escape" })
    await until(() => expect(box()).toBeNull())
    expect(button("Remove alert").textContent).toContain("30 s")
    await key({ key: "A", code: "KeyA", shiftKey: true })
    expect(sent.at(-1)).toBeNull()
    expect(button("Remove alert")).toBeUndefined()
  })

  it("does not remove one while a capital A is typed", async () => {
    await open()
    await write("Lunch is ready")
    await click("Show to the room")
    box().focus()
    await key({ key: "A", code: "KeyA", shiftKey: true })
    expect(sent).toHaveLength(1)
  })

  it("goes from inside the window, and focus stays in it", async () => {
    await open()
    await write("Lunch is ready")
    await click("Show to the room")
    const inside = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    await act(async () => inside.find((b) => b.textContent === "Remove")!.click())
    expect(sent.at(-1)).toBeNull()
    expect(document.activeElement).toBe(box())
  })
})
