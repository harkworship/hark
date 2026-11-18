import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { startRemote } from "./remote"

const mockInvoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

function lastStatus() {
  const calls = mockInvoke.mock.calls.filter(([cmd]) => cmd === "update_remote_status")
  return calls.at(-1)?.[1] as { onAir: boolean; liveVerse: string | null }
}

beforeEach(() => {
  mockInvoke.mockReset().mockResolvedValue(undefined)
})

describe("remote status", () => {
  it("reports a countdown as on air and sends null once the verse is cleared", async () => {
    const stop = startRemote()

    useBroadcastStore.setState({
      program: { reference: "John 3:16", segments: [] },
      programCountdown: null,
    })
    await flush()
    expect(lastStatus()).toMatchObject({ onAir: true, liveVerse: "John 3:16" })

    useBroadcastStore.setState({
      program: null,
      programCountdown: { endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" },
    })
    await flush()
    expect(lastStatus()).toMatchObject({ onAir: true, liveVerse: null })

    useBroadcastStore.setState({ programCountdown: null })
    await flush()
    expect(lastStatus()).toMatchObject({ onAir: false, liveVerse: null })
    stop()
  })

  it("sends one status at a time and skips to the newest", async () => {
    useBroadcastStore.setState({ program: null, programCountdown: null })
    let release: () => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "update_remote_status"
        ? new Promise<void>((r) => (release = r))
        : Promise.resolve(undefined),
    )
    const stop = startRemote()
    await flush()
    const sent = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "update_remote_status")
    expect(sent()).toHaveLength(1)

    for (const reference of ["John 3:16", "John 3:17", "John 3:18"]) {
      useBroadcastStore.setState({ program: { reference, segments: [] } })
      await flush()
    }
    // The first write is still out, so nothing else has gone.
    expect(sent()).toHaveLength(1)

    release()
    await flush()
    expect(sent()).toHaveLength(2)
    expect(lastStatus()).toMatchObject({ liveVerse: "John 3:18" })
    stop()
  })
})

describe("remote control switch", () => {
  const servers = () => useRemoteStore.getState().servers
  const address = {
    ip: "192.168.1.20",
    phoneUrl: "http://192.168.1.20:8080/?key=abc",
    qrSvg: "<svg/>",
  }
  const calls = () => mockInvoke.mock.calls.map(([cmd]) => cmd as string)

  beforeEach(() => {
    useSettingsStore.setState({ remoteControl: false })
    useRemoteStore.setState({ servers: SERVERS_OFF })
    useSettingsDialogStore.setState({ isOpen: false, activeSection: "audio" })
  })

  function answer(overrides: Record<string, () => unknown> = {}) {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd in overrides) return Promise.resolve().then(overrides[cmd])
      if (cmd === "start_http") return Promise.resolve(8080)
      if (cmd === "start_osc") return Promise.resolve(8000)
      if (cmd === "get_remote_address") return Promise.resolve(address)
      return Promise.resolve(undefined)
    })
  }

  it("starts both servers and shows the phone address when switched on", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()

    expect(servers()).toMatchObject({
      running: true,
      busy: false,
      error: null,
      httpPort: 8080,
      oscPort: 8000,
      phoneUrl: address.phoneUrl,
    })

    useSettingsStore.setState({ remoteControl: false })
    await flush()
    expect(calls()).toEqual(expect.arrayContaining(["stop_http", "stop_osc"]))
    expect(servers()).toEqual(SERVERS_OFF)
    stop()
  })

  it("starts with the servers off and stops any left from before a reload", async () => {
    answer()
    const stop = startRemote()
    await flush()
    expect(calls()).toEqual(expect.arrayContaining(["stop_http", "stop_osc"]))
    expect(calls()).not.toContain("start_http")
    expect(servers()).toEqual(SERVERS_OFF)
    stop()
  })

  it("reports the ports the backend chose when the usual ones are taken", async () => {
    answer({ start_http: () => 51234, start_osc: () => 51235 })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    expect(servers()).toMatchObject({ running: true, httpPort: 51234, oscPort: 51235 })
    stop()
  })

  it("stops both servers when the address cannot be read after they started", async () => {
    answer({
      get_remote_address: () => {
        throw "no address"
      },
    })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()

    const order = calls().filter((c) => c.startsWith("start_") || c.startsWith("stop_"))
    expect(order.slice(-4)).toEqual(["start_http", "start_osc", "stop_http", "stop_osc"])
    expect(servers()).toEqual({ ...SERVERS_OFF, error: "no address" })
    stop()
  })

  it("stops the servers when the engine stops while they are still starting", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    stop()
    await flush()

    const order = calls().filter((c) => c.startsWith("start_") || c.startsWith("stop_"))
    expect(order.slice(-4)).toEqual(["start_http", "start_osc", "stop_http", "stop_osc"])
    expect(servers()).toEqual(SERVERS_OFF)
  })

  it("reads the address again when Settings opens Remote control", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    const reads = () => calls().filter((c) => c === "get_remote_address").length
    expect(reads()).toBe(1)

    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(reads()).toBe(2)
    // Staying on the section does not read it again.
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(reads()).toBe(2)
    stop()
  })

  it("keeps a remote confidence between 0.80 and 1 and ignores one that is not finite", () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ confidenceThreshold: 0.9 })
    const send = (raw: string) => handlers.get("remote:confidence")!({ payload: raw })

    send('{"value":0.3}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.8)
    send('{"value":1e999}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.8)
    send('{"value":0.95}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.95)
    stop()
  })

  it("stops the HTTP server again when the OSC server cannot start", async () => {
    answer({
      start_osc: () => {
        throw "port 8000 is in use"
      },
    })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()

    expect(calls()).toContain("stop_http")
    expect(servers()).toEqual({ ...SERVERS_OFF, error: "port 8000 is in use" })
    stop()
  })

  it("runs a quick off and on in order", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    useSettingsStore.setState({ remoteControl: false })
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    await flush()

    const order = calls().filter((c) => c.startsWith("start_") || c.startsWith("stop_"))
    expect(order).toEqual([
      // Launch, with the switch off.
      "stop_http",
      "stop_osc",
      // On.
      "stop_http",
      "stop_osc",
      "start_http",
      "start_osc",
      // Off.
      "stop_http",
      "stop_osc",
      // On again.
      "stop_http",
      "stop_osc",
      "start_http",
      "start_osc",
    ])
    expect(servers().running).toBe(true)
    stop()
  })
})
