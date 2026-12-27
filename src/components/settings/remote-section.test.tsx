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

import { chooseRemoteRole, startRemote } from "@/engine/remote"
import { NOT_RUNNING } from "@/engine/not-running"
import { NO_CODES, NO_HOLD, SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { pass } from "@/test/clock"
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
  useSettingsStore.setState({ remoteControl: false, oscControl: false, remoteRelay: false })
  useRemoteStore.setState({
    servers: SERVERS_OFF,
    role: "preacher",
    codes: NO_CODES,
    codeHold: NO_HOLD,
  })
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(async () => {
  // The engine's last stops run before the next test changes the replies.
  stopRemote()
  await settle()
  act(() => root.unmount())
  document.body.innerHTML = ""
})

const status = () => document.getElementById("remote-status")!.textContent

/** The pad settings sit in a row that starts shut. */
function openPads() {
  const row = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Control pads"),
  )!
  if (row.getAttribute("aria-expanded") !== "true") act(() => row.click())
}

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
  expect(status()).toBe("On. No phones connected yet. Turns off when Hark closes.")
  expect(document.body.textContent).toContain("192.168.1.20:8080")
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
  const padStatus = () => document.getElementById("osc-status")!.textContent

  openPads()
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
  const padStatus = () => document.getElementById("osc-status")!.textContent

  openPads()
  act(() => useSettingsStore.getState().setOscControl(true))
  await settle()
  expect(padStatus()).toBe("On, but control pads can't reach this computer yet.")
  expect(document.body.textContent).toContain("isn't on a network")
  expect(document.body.textContent).not.toContain("port 8000")
})

it("says phones may still control Hark after a failed stop, locks the switch and offers the stop again", async () => {
  let reachable = true
  let running = false
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") {
      running = true
      return Promise.resolve({ port: 8080, generation: 1 })
    }
    if (cmd === "stop_http") {
      if (!reachable) return Promise.reject("IPC bridge closed")
      if (!running) return Promise.reject(NOT_RUNNING.http)
      running = false
    }
    if (cmd === "get_remote_address")
      return Promise.resolve({ ip: "192.168.1.20", phoneUrl: "http://x/#key=a", qrSvg: null })
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()

  reachable = false
  act(() => useSettingsStore.getState().setRemoteControl(false))
  await settle()
  expect(running).toBe(true)
  expect(status()).toBe(
    "Phones may still see what's on air. Hark ignores their commands, but couldn't stop remote control: IPC bridge closed",
  )
  const toggle = document.getElementById("remote-control")!
  expect(toggle.getAttribute("aria-disabled")).toBe("true")
  act(() => toggle.click())
  await settle()
  expect(useSettingsStore.getState().remoteControl).toBe(false)

  reachable = true
  const retry = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Try stopping again",
  )!
  retry.focus()
  await act(async () => retry.click())
  await settle()
  expect(running).toBe(false)
  expect(status()).toBe("Off. Phones and tablets can't control Hark.")
  expect(document.body.textContent).not.toContain("Try stopping again")
  expect(document.activeElement).toBe(toggle)
})

/** Click the switch as a mouse does, then as Space does once it has focus. */
function clickAndPress(toggle: HTMLElement, after: () => void) {
  act(() => toggle.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })))
  after()
  toggle.focus()
  // jsdom does not turn a key press on a button into a click, so fire the
  // click a browser sends for Space.
  act(() => {
    toggle.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))
    toggle.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }))
    toggle.click()
  })
  after()
}

/** The starts and stops sent since `from`. */
const serverCalls = (from: number) =>
  invoke.mock.calls
    .slice(from)
    .map(([cmd]) => cmd as string)
    .filter((cmd) => cmd.startsWith("start_") || cmd.startsWith("stop_"))

/**
 * A backend whose stops fail while `reachable` is false. A server runs until
 * a stop reaches it.
 */
function backend() {
  const state = { reachable: true, http: false, osc: false }
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http" || cmd === "start_osc") {
      state[cmd === "start_http" ? "http" : "osc"] = true
      return Promise.resolve({ port: cmd === "start_http" ? 8080 : 8000, generation: 1 })
    }
    if (cmd === "stop_http" || cmd === "stop_osc") {
      const t = cmd === "stop_http" ? "http" : "osc"
      if (!state.reachable) return Promise.reject("IPC bridge closed")
      if (!state[t]) {
        return Promise.reject(t === "http" ? NOT_RUNNING.http : NOT_RUNNING.osc)
      }
      state[t] = false
    }
    if (cmd === "get_remote_address")
      return Promise.resolve({ ip: "192.168.1.20", phoneUrl: "http://x/#key=a", qrSvg: null })
    return Promise.resolve()
  })
  return state
}

it("ignores a click or key on the phone switch while its stop is unconfirmed, even once a stop could go through", async () => {
  const rust = backend()
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  rust.reachable = false
  act(() => useSettingsStore.getState().setRemoteControl(false))
  await settle()
  expect(useRemoteStore.getState().servers.stopError).toBe("IPC bridge closed")

  // The bridge is back, but only Try stopping again sends the stop.
  rust.reachable = true
  const from = invoke.mock.calls.length
  const toggle = document.getElementById("remote-control")!
  clickAndPress(toggle, () => expect(useSettingsStore.getState().remoteControl).toBe(false))
  await settle()
  expect(serverCalls(from)).toEqual([])
  expect(rust.http).toBe(true)
  expect(status()).toContain("Phones may still see what's on air. Hark ignores their commands")
})

it("ignores a click or key on the pad switch while its stop is unconfirmed, even once a stop could go through", async () => {
  const rust = backend()
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setOscControl(true))
  await settle()
  rust.reachable = false
  act(() => useSettingsStore.getState().setOscControl(false))
  await settle()
  expect(useRemoteStore.getState().servers.oscStopError).toBe("IPC bridge closed")

  rust.reachable = true
  const from = invoke.mock.calls.length
  openPads()
  const toggle = document.getElementById("osc-control")!
  clickAndPress(toggle, () => expect(useSettingsStore.getState().oscControl).toBe(false))
  await settle()
  expect(serverCalls(from)).toEqual([])
  expect(rust.osc).toBe(true)
  expect(document.getElementById("osc-status")!.textContent).toContain(
    "Hark ignores control pads, but couldn't stop listening for them",
  )
})

it("says the copy failed when the clipboard refuses, and clears its timer on unmount", async () => {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address") {
      return Promise.resolve({ ip: "192.168.1.20", phoneUrl: "http://x/#key=a", qrSvg: null })
    }
    return Promise.resolve()
  })
  const writeText = vi.fn(() => Promise.reject(new Error("denied")))
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  act(() =>
    useRemoteStore.setState({
      codes: { preacher: { code: "482917", expiresAt: Date.now() + 120_000 }, operator: null },
    }),
  )
  const copy = () => document.querySelector<HTMLElement>("button[title]")!
  await act(async () => copy().click())
  await settle()
  expect(writeText).toHaveBeenCalledWith("482917")
  expect(copy().getAttribute("aria-label")).toBe("Couldn't copy")

  const clear = vi.spyOn(window, "clearTimeout")
  act(() => root.unmount())
  expect(clear).toHaveBeenCalled()
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

it("says Copied for the whole time after a second copy, not until the first one's time is up", async () => {
  backend()
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  act(() =>
    useRemoteStore.setState({
      codes: { preacher: { code: "482917", expiresAt: Date.now() + 120_000 }, operator: null },
    }),
  )
  const copy = document.querySelector<HTMLElement>('button[title="Copy code"]')!
  vi.useFakeTimers()
  try {
    await act(async () => copy.click())
    expect(copy.title).toBe("Copied")
    await pass(1000)
    await act(async () => copy.click())
    await pass(1000)
    expect(copy.title).toBe("Copied")
    await pass(1000)
    expect(copy.title).toBe("Copy code")
  } finally {
    vi.useRealTimers()
  }
})

it("turns the relay on only while the phone remote runs", async () => {
  backend()
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  const relay = () => document.getElementById("remote-relay")!
  const on = () => useSettingsStore.getState().remoteRelay
  expect(relay().getAttribute("aria-disabled")).toBe("true")
  clickAndPress(relay(), () => expect(on()).toBe(false))

  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  act(() => relay().click())
  expect(on()).toBe(true)
  expect(relay().getAttribute("aria-checked")).toBe("true")
  act(() => relay().click())
  expect(on()).toBe(false)
})

it("says why there is no code when Hark stopped it or couldn't make one", async () => {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address")
      return Promise.resolve({ ip: "192.168.1.20", phoneUrl: "http://x/#key=a", qrSvg: null })
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  expect(document.body.textContent).toContain("Making a code…")

  act(() => useRemoteStore.setState({ codeHold: { preacher: "guessing", operator: null } }))
  expect(document.body.textContent).toContain(
    "Code stopped after too many wrong tries. Press New code.",
  )
  act(() => useRemoteStore.setState({ codeHold: { preacher: "failed", operator: null } }))
  expect(document.body.textContent).toContain(
    "Hark couldn't make a code. Press New code to try again.",
  )
})

it("names the relay Hark uses, and says why it failed in one sentence", async () => {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address")
      return Promise.resolve({
        ip: "192.168.1.20",
        phoneUrl: "http://x/#key=a",
        qrSvg: null,
        relayHost: "relay.example.dev",
      })
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  act(() => useSettingsStore.setState({ remoteRelay: true }))
  act(() => useRemoteStore.setState({ relay: { state: "connecting" } }))
  expect(document.body.textContent).toContain("Connecting to relay.example.dev…")

  act(() =>
    useRemoteStore.setState({
      relay: {
        state: "failed",
        error: "The relay turned Hark away. Phones on the same Wi-Fi still work.",
      },
    }),
  )
  expect(document.getElementById("relay-status")!.textContent).toBe(
    "The relay turned Hark away. Phones on the same Wi-Fi still work. Hark keeps trying.",
  )

  act(() => useRemoteStore.setState({ relay: { state: "connected" } }))
  expect(document.body.textContent).toContain(
    "Scan it, or type this Preacher code at the address below",
  )
})

const tab = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === name)!

const shown = (role: "preacher" | "operator") =>
  ({
    preacher: { code: "111222", expiresAt: Date.now() + 120_000 },
    operator: { code: "333444", expiresAt: Date.now() + 120_000 },
  })[role]

async function withRoles() {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address") {
      return Promise.resolve({
        ip: "192.168.1.20",
        phoneUrl: "http://192.168.1.20:8080/#key=op&role=operator",
        qrSvg: "<svg id='op'/>",
        preacher: {
          phoneUrl: "http://192.168.1.20:8080/#key=pr&role=preacher",
          qrSvg: "<svg id='pr'/>",
          relayUrl: null,
        },
      })
    }
    return Promise.resolve()
  })
  stopRemote = startRemote()
  act(() => root.render(<RemoteSection />))
  act(() => useSettingsStore.getState().setRemoteControl(true))
  await settle()
  act(() =>
    useRemoteStore.setState({
      codes: { preacher: shown("preacher"), operator: shown("operator") },
    }),
  )
}

it("shows the Preacher code first, and each role's own code, QR and words when chosen", async () => {
  await withRoles()
  const alt = () => document.querySelector("img")!.getAttribute("alt")
  const picture = () => decodeURIComponent(document.querySelector("img")!.src)
  expect(tab("Preacher").getAttribute("aria-selected")).toBe("true")
  expect(document.body.textContent).toContain("111 222")
  expect(document.body.textContent).not.toContain("333 444")
  expect(document.body.textContent).toContain("Sees On screen and what's next")
  expect(document.body.textContent).toContain("Scan it, or type this Preacher code")
  expect(alt()).toContain("Preacher phones")
  expect(alt()).toContain("key=pr&role=preacher")
  // The code a phone scans, which must never be the one that gives full control.
  expect(picture()).toContain("id='pr'")

  act(() => chooseRemoteRole("operator"))
  expect(tab("Operator").getAttribute("aria-selected")).toBe("true")
  expect(document.body.textContent).toContain("333 444")
  expect(document.body.textContent).not.toContain("111 222")
  expect(document.body.textContent).toContain("Full control: Preview, Show, Blank, Clear, Logo")
  expect(document.body.textContent).toContain("Give this code only to whoever runs the screens.")
  expect(document.body.textContent).toContain("Scan it, or type this Operator code")
  expect(alt()).toContain("key=op&role=operator")
  expect(picture()).toContain("id='op'")
})

it("picks the role from the control, and New code asks for that role only", async () => {
  await withRoles()
  invoke.mockClear()
  const newCode = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === "New code")!
  await act(async () => newCode().click())
  expect(invoke).toHaveBeenCalledWith("new_remote_code", { role: "preacher" })

  // Radix tabs choose on a mouse press.
  await act(async () => {
    tab("Operator").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
  })
  expect(useRemoteStore.getState().role).toBe("operator")
  invoke.mockClear()
  await act(async () => newCode().click())
  expect(invoke).toHaveBeenCalledWith("new_remote_code", { role: "operator" })
  expect(invoke).not.toHaveBeenCalledWith("new_remote_code", { role: "preacher" })
})

it("says how many phones of each role are connected, and keeps the preacher switches on both tabs", async () => {
  await withRoles()
  act(() => useRemoteStore.setState({ clients: { preacher: 1, operator: 1 } }))
  expect(document.body.textContent).toContain("2 phones connected · 1 Preacher, 1 Operator")
  for (const role of ["preacher", "operator"] as const) {
    act(() => chooseRemoteRole(role))
    expect(document.getElementById("preacher-heard")).not.toBeNull()
    expect(document.getElementById("preacher-blank")).not.toBeNull()
  }
})
