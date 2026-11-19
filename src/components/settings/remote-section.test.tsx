// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { startRemote } from "@/engine/remote"
import { SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { RemoteSection } from "./remote-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

let root: Root
let stopRemote: () => void

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  useSettingsStore.setState({ remoteControl: false, oscControl: false })
  useRemoteStore.setState({ servers: SERVERS_OFF })
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(async () => {
  // The engine's last stops run before the next test changes the replies.
  stopRemote()
  await settle()
  act(() => root.unmount())
  document.body.innerHTML = ""
})

const status = () => document.querySelector('[role="status"]')!.textContent

it("says it is finding the phone address, not that there is no network, while the lookup runs", async () => {
  let reply: (a: {
    ip: string | null
    phoneUrl: string | null
    qrSvg: string | null
  }) => void = () => {}
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address") return new Promise((r) => (reply = r))
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))

  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  expect(status()).toBe("Finding the phone address…")
  expect(document.body.textContent).not.toContain("isn't on a network")
  expect(document.body.textContent).not.toContain("Scan the code")

  reply({
    ip: "192.168.1.20",
    phoneUrl: "http://192.168.1.20:8080/#key=abc",
    qrSvg: "<svg/>",
  })
  await settle()
  expect(status()).toBe("On. Scan the code below to connect a phone.")
  expect(document.body.textContent).toContain("http://192.168.1.20:8080/#key=abc")
})

it("says phones can't reach the computer when the lookup finds no network", async () => {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address")
      return Promise.resolve({ ip: null, phoneUrl: null, qrSvg: null })
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))

  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  expect(status()).toBe("On, but phones can't reach this computer yet.")
  expect(document.body.textContent).toContain("isn't on a network")
  expect(document.body.textContent).not.toContain("Scan the code")
})

it("says it is finding the address for control pads while their lookup runs", async () => {
  let reply: (a: {
    ip: string | null
    phoneUrl: string | null
    qrSvg: string | null
  }) => void = () => {}
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_osc") return Promise.resolve({ port: 8000, generation: 1 })
    if (cmd === "get_remote_address") return new Promise((r) => (reply = r))
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  const padStatus = () => document.querySelectorAll('[role="status"]')[1].textContent

  act(() => useSettingsStore.getState().setOscControl(true))
  await settle()
  expect(padStatus()).toBe("Finding the address…")
  expect(document.body.textContent).not.toContain("isn't on a network")

  reply({ ip: "192.168.1.20", phoneUrl: null, qrSvg: null })
  await settle()
  expect(padStatus()).toBe("On. Point your pad at the address below.")
  expect(document.body.textContent).toContain("192.168.1.20 · port 8000")
})

it("says control pads can't reach the computer when the lookup finds no network", async () => {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_osc") return Promise.resolve({ port: 8000, generation: 1 })
    if (cmd === "get_remote_address")
      return Promise.resolve({ ip: null, phoneUrl: null, qrSvg: null })
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  const padStatus = () => document.querySelectorAll('[role="status"]')[1].textContent

  act(() => useSettingsStore.getState().setOscControl(true))
  await settle()
  expect(padStatus()).toBe("On, but control pads can't reach this computer yet.")
  expect(document.body.textContent).toContain("isn't on a network")
  expect(document.body.textContent).not.toContain("port 8000")
})
