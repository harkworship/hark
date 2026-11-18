// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { SETTINGS_SECTIONS, useSettingsDialogStore } from "@/lib/settings-dialog"
import { useServiceKeys } from "@/lib/service-keys"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore } from "@/stores/bible-store"
import { SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import { SettingsDialog } from "./settings-dialog"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

beforeEach(() => {
  invoke
    .mockReset()
    .mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_audio_devices" ? useAudioStore.getState().devices : undefined),
    )
  useServiceKeys.setState({
    deepgram: { status: "idle", draft: "" },
    openrouter: { status: "idle", draft: "" },
  })
  useSettingsStore.setState({ deepgramApiKey: "dg-saved-key-1234", openrouterApiKey: null })
  useAudioStore.setState({ sourceLost: false, devices: [] })
  useRemoteStore.setState({ servers: SERVERS_OFF })
  useBibleStore.setState({
    activeTranslationId: 1,
    translations: [
      {
        id: 1,
        abbreviation: "KJV",
        title: "King James",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
      },
      {
        id: 2,
        abbreviation: "WEB",
        title: "World English",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
      },
    ],
  })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<SettingsDialog />))
})

afterEach(() => {
  act(() => useSettingsDialogStore.getState().closeSettings())
  act(() => root.unmount())
  host.remove()
})

const open = (section: (typeof SETTINGS_SECTIONS)[number]) =>
  act(() => useSettingsDialogStore.getState().openSettings(section))

const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!
const heading = () => dialog().querySelector("[role=tabpanel] h2, [role=tabpanel] h3")?.textContent

function button(name: string): HTMLButtonElement {
  const found = [...dialog().querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  )
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

describe("SettingsDialog", () => {
  it("shows every section from the nav", () => {
    open("audio")
    const names = [...dialog().querySelectorAll("nav button")].map((b) => b.textContent)
    expect(names).toEqual([
      "Microphone",
      "Speech to text",
      "Bible version",
      "Verse detection",
      "Remote control",
      "Video feed",
      "Service keys",
      "Help",
    ])
    for (const name of names) {
      act(() => button(name!).click())
      expect(dialog().querySelector("[role=tabpanel]")?.getAttribute("aria-label")).toBe(name)
      expect(heading()).toBe(name)
    }
  })

  it("walks through fixing a mic that went away", async () => {
    useAudioStore.setState({
      sourceLost: true,
      devices: [{ id: "usb", name: "USB Mic", is_default: true }] as never,
    })
    open("audio")
    await act(async () => {})
    expect(dialog().querySelector("[role=alert]")?.textContent).toContain("Mic disconnected")
    expect(dialog().textContent).toContain("Picks USB Mic, this computer's default.")
    expect(button("Test mic").disabled).toBe(true)
  })

  it("marks Service keys when a new key was rejected and offers to paste another", () => {
    useServiceKeys.setState({ deepgram: { status: "rejected", draft: "bad" } })
    open("api-keys")
    expect(dialog().querySelector('[aria-label="A new key was rejected"]')).not.toBeNull()
    expect(dialog().textContent).toContain("New key rejected. Your current key is still connected.")
    expect(button("Paste new key")).toBeTruthy()
  })

  it("never shows a saved key in full", () => {
    open("api-keys")
    const field = dialog().querySelector<HTMLInputElement>("#deepgram-key")
    expect(field?.value).not.toContain("dg-saved")
    expect(field?.value.endsWith("1234")).toBe(true)
  })

  it("switches the Bible in use", async () => {
    open("bible")
    await act(async () => button("Use WEB").click())
    expect(invoke).toHaveBeenCalledWith("set_active_translation", { translationId: 2 })
  })

  it("shows the phone address once remote control is running", () => {
    useRemoteStore.setState({
      servers: {
        ...SERVERS_OFF,
        running: true,
        httpPort: 8080,
        oscPort: 8000,
        ip: "192.168.1.20",
        phoneUrl: "http://192.168.1.20:8080",
        qrSvg: "<svg/>",
      },
    })
    open("remote")
    expect(dialog().textContent).toContain("http://192.168.1.20:8080")
    expect(dialog().textContent).toContain("192.168.1.20 · port 8000")
  })

  it("closes and opens Screens on the video feed tab", () => {
    open("ndi")
    act(() => button("Open Screens").click())
    expect(useSettingsDialogStore.getState().isOpen).toBe(false)
    expect(useUiStore.getState().screens).toBe("ndi")
    act(() => useUiStore.getState().closeScreens())
  })
})
