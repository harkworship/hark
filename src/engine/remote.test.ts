// @vitest-environment jsdom
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { island } from "./island"
import { startRemote, stopRemoteAgain } from "./remote"
import { NOT_RUNNING } from "./not-running"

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

describe("remote control switches", () => {
  const servers = () => useRemoteStore.getState().servers
  const settings = () => useSettingsStore.getState()
  const address = {
    ip: "192.168.1.20",
    phoneUrl: "http://192.168.1.20:8080/#key=abc",
    qrSvg: "<svg/>",
  }
  const calls = () => mockInvoke.mock.calls.map(([cmd]) => cmd as string)
  const order = () => calls().filter((c) => c.startsWith("start_") || c.startsWith("stop_"))

  beforeEach(() => {
    useSettingsStore.setState({ remoteControl: false, oscControl: false })
    useRemoteStore.setState({ servers: SERVERS_OFF })
    useSettingsDialogStore.setState({ isOpen: false, activeSection: "audio" })
  })

  /** Each server start gets the next run number, as the backend gives it. */
  let runs = 0
  const started = (port: number) => ({ port, generation: ++runs })

  function answer(overrides: Record<string, () => unknown> = {}) {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd in overrides) return Promise.resolve().then(overrides[cmd])
      if (cmd === "start_http") return Promise.resolve(started(8080))
      if (cmd === "start_osc") return Promise.resolve(started(8000))
      if (cmd === "get_remote_address") return Promise.resolve(address)
      return Promise.resolve(undefined)
    })
  }

  it("starts only the phone server and shows its address when the phone switch goes on", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()

    expect(calls()).not.toContain("start_osc")
    expect(servers()).toMatchObject({
      running: true,
      busy: false,
      error: null,
      httpPort: 8080,
      oscPort: null,
      phoneUrl: address.phoneUrl,
    })

    useSettingsStore.setState({ remoteControl: false })
    await flush()
    expect(calls()).toContain("stop_http")
    expect(servers()).toMatchObject({ running: false, httpPort: null, phoneUrl: null })
    stop()
  })

  it("starts the control pad server only from its own switch, and leaves the phone key alone", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    const before = order().length

    useSettingsStore.setState({ oscControl: true })
    await flush()
    // The phone server keeps running with the same key.
    expect(order().slice(before)).toEqual(["stop_osc", "start_osc"])
    expect(servers()).toMatchObject({ running: true, oscPort: 8000, ip: address.ip })

    useSettingsStore.setState({ oscControl: false })
    await flush()
    expect(order().slice(before)).toEqual(["stop_osc", "start_osc", "stop_osc"])
    expect(servers()).toMatchObject({ running: true, oscPort: null })
    stop()
  })

  it("gives control pads the address with the phone server off", async () => {
    answer({ get_remote_address: () => ({ ip: address.ip, phoneUrl: null, qrSvg: null }) })
    const stop = startRemote()
    useSettingsStore.setState({ oscControl: true })
    await flush()
    expect(calls()).not.toContain("start_http")
    expect(servers()).toMatchObject({ running: false, oscPort: 8000, ip: address.ip })
    stop()
  })

  it("starts with the servers off and stops any left from before a reload", async () => {
    answer()
    const stop = startRemote()
    await flush()
    expect(calls()).toEqual(expect.arrayContaining(["stop_http", "stop_osc"]))
    expect(calls()).not.toContain("start_http")
    expect(calls()).not.toContain("start_osc")
    expect(servers()).toEqual(SERVERS_OFF)
    stop()
  })

  it("reports the ports the backend chose when the usual ones are taken", async () => {
    answer({ start_http: () => started(51234), start_osc: () => started(51235) })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true, oscControl: true })
    await flush()
    expect(servers()).toMatchObject({ running: true, httpPort: 51234, oscPort: 51235 })
    stop()
  })

  it("turns the phone switch back off and keeps the error when the server can't start", async () => {
    answer({
      start_http: () => {
        throw "port 8080 is in use"
      },
    })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()

    expect(settings().remoteControl).toBe(false)
    expect(servers()).toMatchObject({ running: false, busy: false, error: "port 8080 is in use" })

    // Turning it on again tries again and clears the old error.
    answer()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    expect(settings().remoteControl).toBe(true)
    expect(servers()).toMatchObject({ running: true, error: null })
    stop()
  })

  it("stops the phone server and turns its switch off when the address cannot be read", async () => {
    answer({
      get_remote_address: () => {
        throw "no address"
      },
    })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()

    expect(order().slice(-2)).toEqual(["start_http", "stop_http"])
    expect(settings().remoteControl).toBe(false)
    expect(servers()).toMatchObject({
      running: false,
      httpPort: null,
      error: "no address",
      finding: false,
    })
    stop()
  })

  it("turns the control pad switch back off and keeps the error when it can't start", async () => {
    answer({
      start_osc: () => {
        throw "port 8000 is in use"
      },
    })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true, oscControl: true })
    await flush()

    expect(settings().oscControl).toBe(false)
    expect(servers()).toMatchObject({
      oscBusy: false,
      oscPort: null,
      oscError: "port 8000 is in use",
    })
    // The phone server is not touched.
    expect(settings().remoteControl).toBe(true)
    expect(servers()).toMatchObject({ running: true, error: null })
    stop()
  })

  it("stops the servers when the engine stops while they are still starting", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true, oscControl: true })
    stop()
    await flush()

    expect(order().slice(-6)).toEqual([
      "stop_http",
      "start_http",
      "stop_osc",
      "start_osc",
      "stop_http",
      "stop_osc",
    ])
    // Neither start was still wanted, so neither looked up the address.
    expect(calls()).not.toContain("get_remote_address")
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

  it("stops the phone server at once when Remote goes off while the address is read again", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    expect(servers().running).toBe(true)

    let lookup: (a: typeof address) => void = () => {}
    answer({ get_remote_address: () => new Promise((r) => (lookup = r)) })
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    mockInvoke.mockClear()
    useSettingsStore.setState({ remoteControl: false })
    await flush()

    // The stop did not wait for the lookup.
    expect(order()).toEqual(["stop_http"])
    expect(servers()).toMatchObject({ running: false, phoneUrl: null, busy: false })

    // The lookup's late reply does not bring the old address back.
    lookup(address)
    await flush()
    expect(servers()).toMatchObject({ running: false, phoneUrl: null, qrSvg: null })
    stop()
  })

  it("stops the phone server at once when phone control goes off while the pad server looks up the address", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()

    let lookup: (a: typeof address) => void = () => {}
    answer({ get_remote_address: () => new Promise((r) => (lookup = r)) })
    useSettingsStore.setState({ oscControl: true })
    await flush()
    expect(calls()).toContain("get_remote_address")
    mockInvoke.mockClear()
    useSettingsStore.setState({ remoteControl: false })
    await flush()

    // The stop did not wait for the pad server's lookup.
    expect(order()).toEqual(["stop_http"])
    expect(servers()).toMatchObject({ running: false, phoneUrl: null, oscPort: 8000 })

    // The late reply gives the pads the address but does not bring the phone link back.
    lookup(address)
    await flush()
    expect(servers()).toMatchObject({ running: false, phoneUrl: null, qrSvg: null, ip: address.ip })
    stop()
  })

  it("stops the phone server at once when phone control goes off while its own address is looked up", async () => {
    let lookup: (a: typeof address) => void = () => {}
    answer({ get_remote_address: () => new Promise((r) => (lookup = r)) })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    expect(calls()).toContain("get_remote_address")
    mockInvoke.mockClear()
    useSettingsStore.setState({ remoteControl: false })
    await flush()

    expect(order()).toEqual(["stop_http"])
    lookup(address)
    await flush()
    expect(servers()).toMatchObject({ running: false, phoneUrl: null, qrSvg: null })
    stop()
  })

  it("keeps phone control on when an address lookup from a replaced start fails late", async () => {
    let fail: (e: Error) => void = () => {}
    let lookups = 0
    answer({
      get_remote_address: () =>
        ++lookups === 1 ? new Promise((_, reject) => (fail = reject)) : address,
    })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    useSettingsStore.setState({ remoteControl: false })
    await flush()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    expect(servers()).toMatchObject({ running: true, phoneUrl: address.phoneUrl })

    fail(new Error("no network"))
    await flush()

    expect(settings().remoteControl).toBe(true)
    expect(servers()).toMatchObject({ running: true, phoneUrl: address.phoneUrl })
    expect(servers().error ?? null).toBeNull()
    stop()
  })

  /**
   * Address lookups that wait until the test answers them. Each reply is what
   * the backend would say when the lookup was sent: the phone link only while
   * the phone server runs, with the key of that run.
   */
  function heldLookups() {
    const pending: (() => void)[] = []
    let key: string | null = null
    let keys = 0
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "start_http") {
        key = `key${++keys}`
        return Promise.resolve(started(8080))
      }
      if (cmd === "stop_http") key = null
      if (cmd === "start_osc") return Promise.resolve(started(8000))
      if (cmd === "get_remote_address") {
        const phoneUrl = key ? `http://192.168.1.20:8080/#key=${key}` : null
        const reply = { ip: address.ip, phoneUrl, qrSvg: phoneUrl && `<svg>${key}</svg>` }
        return new Promise((r) => pending.push(() => r(reply)))
      }
      return Promise.resolve(undefined)
    })
    return pending
  }

  it.each([
    ["the pad lookup lands after the phone lookup", [1, 0]],
    ["the pad lookup lands first", [0, 1]],
  ])("keeps the phone link when control pads go on just before phones and %s", async (_, order) => {
    const lookups = heldLookups()
    const stop = startRemote()
    await flush()
    // Pads first, then phones before the pad server has started.
    useSettingsStore.setState({ oscControl: true })
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    // The pad lookup went out before the phone server started.
    expect(lookups).toHaveLength(2)

    for (const i of order) {
      lookups[i]()
      await flush()
    }

    expect(settings().remoteControl).toBe(true)
    expect(servers()).toMatchObject({
      running: true,
      ip: address.ip,
      phoneUrl: "http://192.168.1.20:8080/#key=key1",
      qrSvg: "<svg>key1</svg>",
      oscPort: 8000,
    })
    stop()
  })

  it("takes the phone link from a fresh lookup only while the phone server it read still runs", async () => {
    const lookups = heldLookups()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true, oscControl: true })
    await flush()
    lookups.splice(0).forEach((reply) => reply())
    await flush()
    expect(servers().phoneUrl).toBe("http://192.168.1.20:8080/#key=key1")

    // Settings opens Remote control, and its lookup reads the first run.
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(lookups).toHaveLength(1)
    const fresh = lookups.shift()!

    // Phones go off and on, with a new key, before that lookup replies.
    useSettingsStore.setState({ remoteControl: false })
    await flush()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    lookups.shift()!()
    await flush()
    expect(servers().phoneUrl).toBe("http://192.168.1.20:8080/#key=key2")

    fresh()
    await flush()
    expect(servers()).toMatchObject({
      running: true,
      phoneUrl: "http://192.168.1.20:8080/#key=key2",
      qrSvg: "<svg>key2</svg>",
    })

    // A fresh lookup of the run that is still on is taken.
    useSettingsDialogStore.setState({ isOpen: false })
    await flush()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    useRemoteStore.setState((s) => ({ servers: { ...s.servers, phoneUrl: null, qrSvg: null } }))
    lookups.shift()!()
    await flush()
    expect(servers().phoneUrl).toBe("http://192.168.1.20:8080/#key=key2")
    stop()
  })

  it("keeps the phone link when a fresh lookup sent before the phone server started lands last", async () => {
    const lookups = heldLookups()
    const stop = startRemote()
    useSettingsStore.setState({ oscControl: true })
    await flush()
    lookups.shift()!()
    await flush()

    // Phones go on, and Settings opens Remote control before the phone server starts.
    useSettingsStore.setState({ remoteControl: true })
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(lookups).toHaveLength(2)
    const [fresh, phone] = lookups
    phone()
    await flush()
    fresh()
    await flush()

    expect(servers()).toMatchObject({
      running: true,
      phoneUrl: "http://192.168.1.20:8080/#key=key1",
      qrSvg: "<svg>key1</svg>",
      ip: address.ip,
    })
    stop()
  })

  it("says it is finding the phone address until the lookup replies", async () => {
    const lookups = heldLookups()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    expect(servers()).toMatchObject({ running: true, busy: false, finding: true })

    lookups.shift()!()
    await flush()
    expect(servers()).toMatchObject({ running: true, finding: false })

    // Turning phones off settles it too.
    useSettingsStore.setState({ remoteControl: false })
    await flush()
    expect(servers().finding).toBe(false)
    stop()
  })

  /**
   * Address lookups that wait until the test answers them, each with its own
   * reply, as if the computer moved networks between them.
   */
  function numberedLookups() {
    const pending: ((reply: typeof address) => void)[] = []
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "start_http") return Promise.resolve(started(8080))
      if (cmd === "start_osc") return Promise.resolve(started(8000))
      if (cmd === "get_remote_address") return new Promise((r) => pending.push(r))
      return Promise.resolve(undefined)
    })
    return pending
  }
  const at = (ip: string) => ({
    ip,
    phoneUrl: `http://${ip}:8080/#key=k`,
    qrSvg: `<svg>${ip}</svg>`,
  })

  it("keeps the newest phone address when two lookups of one run land out of order", async () => {
    const lookups = numberedLookups()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    // The start's lookup, then a second one when Settings opens Remote control.
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(lookups).toHaveLength(2)
    const [first, second] = lookups

    second(at("10.0.0.5"))
    await flush()
    first(at("192.168.1.20"))
    await flush()

    expect(servers()).toMatchObject({
      running: true,
      finding: false,
      ip: "10.0.0.5",
      phoneUrl: "http://10.0.0.5:8080/#key=k",
      qrSvg: "<svg>10.0.0.5</svg>",
    })
    stop()
  })

  it("keeps the newest pad address when an older lookup lands last", async () => {
    const lookups = numberedLookups()
    const stop = startRemote()
    useSettingsStore.setState({ oscControl: true })
    await flush()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(lookups).toHaveLength(2)
    const [first, second] = lookups

    second(at("10.0.0.5"))
    await flush()
    first(at("192.168.1.20"))
    await flush()

    expect(servers()).toMatchObject({ oscPort: 8000, oscFinding: false, ip: "10.0.0.5" })
    stop()
  })

  it("keeps phone control on when the start's lookup fails after a newer one found the link", async () => {
    let fail: (e: string) => void = () => {}
    let lookups = 0
    answer({
      get_remote_address: () =>
        ++lookups === 1 ? new Promise((_, reject) => (fail = reject)) : address,
    })
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(servers().phoneUrl).toBe(address.phoneUrl)

    fail("no network")
    await flush()

    expect(settings().remoteControl).toBe(true)
    expect(servers()).toMatchObject({ running: true, finding: false, error: null })
    expect(servers().phoneUrl).toBe(address.phoneUrl)
    stop()
  })

  it.each(["online", "focus"])(
    "reads the address again on the window's %s event after phones could not reach it",
    async (event) => {
      let reply = { ip: null as string | null, phoneUrl: null as string | null, qrSvg: null }
      answer({ get_remote_address: () => reply })
      const stop = startRemote()
      useSettingsStore.setState({ remoteControl: true, oscControl: true })
      await flush()
      expect(servers()).toMatchObject({ running: true, ip: null, phoneUrl: null })

      reply = { ...address, qrSvg: null }
      window.dispatchEvent(new Event(event))
      await flush()
      expect(servers()).toMatchObject({ ip: address.ip, phoneUrl: address.phoneUrl })

      // Once the engine stops, the window's events read nothing.
      stop()
      await flush()
      mockInvoke.mockClear()
      window.dispatchEvent(new Event(event))
      await flush()
      expect(calls()).not.toContain("get_remote_address")
    },
  )

  it("does not read the address on the window's events while no server runs", async () => {
    answer()
    const stop = startRemote()
    await flush()
    mockInvoke.mockClear()
    window.dispatchEvent(new Event("online"))
    window.dispatchEvent(new Event("focus"))
    await flush()
    expect(calls()).not.toContain("get_remote_address")
    stop()
  })

  it("keeps control pads on with no address when their lookup fails", async () => {
    answer({
      get_remote_address: () => {
        throw "no address"
      },
    })
    const stop = startRemote()
    useSettingsStore.setState({ oscControl: true })
    await flush()

    expect(settings().oscControl).toBe(true)
    expect(servers()).toMatchObject({
      oscPort: 8000,
      oscFinding: false,
      oscError: null,
      ip: null,
    })
    stop()
  })

  /** The backend emits a remote command, tagged with the server run it came through. */
  const command = (name: string, data: string, transport: string, generation: number) =>
    handlers.get(`remote:${name}`)!({ payload: { transport, generation, data } })

  it("keeps a remote confidence between 0.80 and 1 and ignores one that is not finite", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true, confidenceThreshold: 0.9 })
    await flush()
    const send = (raw: string) => command("confidence", raw, "http", runs)

    send('{"value":0.3}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.8)
    send('{"value":1e999}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.8)
    send('{"value":0.95}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.95)
    stop()
  })

  it("ignores a Show the phone sent before its switch went off", async () => {
    answer()
    useScheduleStore.setState({ cuedItem: null })
    useBroadcastStore.setState({ program: null, preview: { reference: "John 3:16", segments: [] } })
    useRemoteStore.getState().clear()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    const phone = runs

    // Off, with the server's last Show still on its way to the webview.
    useSettingsStore.setState({ remoteControl: false })
    command("show", "{}", "http", phone)
    await flush()
    command("show", "{}", "http", phone)
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(useRemoteStore.getState().log).toEqual([])

    // A server from an earlier run, or the other transport, does not count either.
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    command("show", "{}", "http", phone)
    command("show", "{}", "osc", runs)
    expect(useBroadcastStore.getState().program).toBeNull()

    // The phone server running now does.
    command("show", "{}", "http", runs)
    expect(useBroadcastStore.getState().program).toMatchObject({ reference: "John 3:16" })
    stop()
  })

  it("leaves the switch on when a start that a later On replaced fails", async () => {
    let failFirst: (error: string) => void = () => {}
    let starts = 0
    answer({
      start_http: () =>
        ++starts === 1
          ? new Promise((_, reject) => (failFirst = reject))
          : Promise.resolve(started(8080)),
    })
    const stop = startRemote()
    // On, Off, On while the first start is still out.
    useSettingsStore.setState({ remoteControl: true })
    useSettingsStore.setState({ remoteControl: false })
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    failFirst("port 8080 is in use")
    await flush()
    await flush()

    expect(starts).toBe(2)
    expect(settings().remoteControl).toBe(true)
    expect(servers()).toMatchObject({ running: true, busy: false, error: null, httpPort: 8080 })
    stop()
  })

  it("leaves the control pad switch on when a start that a later On replaced fails", async () => {
    let starts = 0
    answer({
      start_osc: () => {
        if (++starts === 1) throw "port 8000 is in use"
        return started(8000)
      },
    })
    const stop = startRemote()
    useSettingsStore.setState({ oscControl: true })
    useSettingsStore.setState({ oscControl: false })
    useSettingsStore.setState({ oscControl: true })
    await flush()
    await flush()

    expect(starts).toBe(2)
    expect(settings().oscControl).toBe(true)
    expect(servers()).toMatchObject({ oscBusy: false, oscError: null, oscPort: 8000 })
    stop()
  })

  describe("when a stop fails", () => {
    /**
     * The backend as the stop commands see it: a server runs until a stop
     * reaches it. While `reachable` is false, stops fail before they get there.
     */
    function backend() {
      const state = {
        http: false,
        osc: false,
        reachable: true,
        // One server whose stops fail while the other's go through.
        stuck: null as "http" | "osc" | null,
      }
      const stop = (t: "http" | "osc", notRunning: string) => () => {
        if (!state.reachable || state.stuck === t) throw "IPC bridge closed"
        if (!state[t]) throw notRunning
        state[t] = false
      }
      answer({
        start_http: () => ((state.http = true), started(8080)),
        start_osc: () => ((state.osc = true), started(8000)),
        stop_http: stop("http", NOT_RUNNING.http),
        stop_osc: stop("osc", NOT_RUNNING.osc),
      })
      return state
    }

    /** The launch notice is an error, and the island keeps errors in their own list. */
    const stopNotice = () => island.get().errors.find((n) => n.id === "remote-stop-failed") ?? null

    it("says in the island when a server left from before a reload can't be stopped at launch", async () => {
      const rust = backend()
      rust.http = true
      rust.osc = true
      rust.reachable = false
      island.clearNotice("remote-stop-failed")
      const stop = startRemote()
      await flush()
      await flush()
      const notice = stopNotice()
      expect(notice).toMatchObject({
        tone: "error",
        title: "Hark couldn't stop remote control",
        detail: "IPC bridge closed",
      })
      notice!.action!.run()
      expect(useSettingsDialogStore.getState()).toMatchObject({
        isOpen: true,
        activeSection: "remote",
      })

      // The retries from Settings go through, and the notice comes down.
      rust.reachable = true
      await stopRemoteAgain("http")
      expect(stopNotice()).not.toBeNull()
      await stopRemoteAgain("osc")
      expect(stopNotice()).toBeNull()
      stop()
      await flush()
    })

    it("keeps the launch notice up past the usual time while a server may still run", async () => {
      const rust = backend()
      rust.http = true
      rust.reachable = false
      island.clearNotice("remote-stop-failed")
      vi.useFakeTimers()
      let stop = () => {}
      try {
        stop = startRemote()
        await vi.advanceTimersByTimeAsync(0)
        await vi.advanceTimersByTimeAsync(0)
        expect(stopNotice()?.title).toBe("Hark couldn't stop remote control")
        // A phone may still be reading the on-air state, so the notice stays.
        await vi.advanceTimersByTimeAsync(60_000)
        expect(stopNotice()?.title).toBe("Hark couldn't stop remote control")
      } finally {
        vi.useRealTimers()
        rust.reachable = true
        await stopRemoteAgain("http")
        await stopRemoteAgain("osc")
        stop()
        await flush()
      }
    })

    it("says in the island when only one server left from before a reload can't be stopped at launch", async () => {
      for (const t of ["http", "osc"] as const) {
        const rust = backend()
        rust[t] = true
        rust.stuck = t
        island.clearNotice("remote-stop-failed")
        const stop = startRemote()
        await flush()
        await flush()
        expect(stopNotice()).toMatchObject({
          tone: "error",
          title: "Hark couldn't stop remote control",
        })

        rust.stuck = null
        await stopRemoteAgain(t)
        expect(stopNotice()).toBeNull()
        stop()
        await flush()
      }
    })

    it("keeps the launch notice until the phone server's stop goes through too", async () => {
      const rust = backend()
      rust.http = true
      rust.osc = true
      rust.reachable = false
      island.clearNotice("remote-stop-failed")
      const stop = startRemote()
      await flush()
      await flush()
      expect(stopNotice()).not.toBeNull()

      // The pads stop first this time. The phone server may still run.
      rust.reachable = true
      rust.stuck = "http"
      await stopRemoteAgain("osc")
      expect(stopNotice()).not.toBeNull()
      rust.stuck = null
      await stopRemoteAgain("http")
      expect(stopNotice()).toBeNull()
      stop()
      await flush()
    })

    it("leaves the island alone when a pad stop asked for from Settings fails", async () => {
      const rust = backend()
      const stop = startRemote()
      useSettingsStore.setState({ oscControl: true })
      await flush()
      island.clearNotice("remote-stop-failed")
      rust.reachable = false
      useSettingsStore.setState({ oscControl: false })
      await flush()
      expect(servers().oscStopError).toBe("IPC bridge closed")
      expect(stopNotice()).toBeNull()
      stop()
      await flush()
    })

    it("leaves the island alone when a stop asked for from Settings fails", async () => {
      const rust = backend()
      const stop = startRemote()
      useSettingsStore.setState({ remoteControl: true })
      await flush()
      island.clearNotice("remote-stop-failed")
      rust.reachable = false
      useSettingsStore.setState({ remoteControl: false })
      await flush()
      expect(servers().stopError).toBe("IPC bridge closed")
      expect(stopNotice()).toBeNull()
      stop()
      await flush()
    })

    it("treats a phone server that was not running as stopped", async () => {
      backend()
      const stop = startRemote()
      await flush()
      expect(servers()).toEqual(SERVERS_OFF)
      stop()
      await flush()
    })

    it("says the phone server may still run, and stops it on the retry", async () => {
      const rust = backend()
      const stop = startRemote()
      useSettingsStore.setState({ remoteControl: true })
      await flush()
      expect(rust.http).toBe(true)

      rust.reachable = false
      useSettingsStore.setState({ remoteControl: false })
      await flush()
      expect(rust.http).toBe(true)
      expect(servers()).toMatchObject({
        running: false,
        busy: false,
        stopError: "IPC bridge closed",
      })
      // The server may still run, but Hark ignores its commands, as Settings says.
      useBroadcastStore.setState({
        program: null,
        preview: { reference: "John 3:16", segments: [] },
      })
      command("show", "{}", "http", runs)
      expect(useBroadcastStore.getState().program).toBeNull()

      rust.reachable = true
      await stopRemoteAgain("http")
      expect(rust.http).toBe(false)
      expect(servers()).toMatchObject({ running: false, busy: false, stopError: null })
      stop()
      await flush()
    })

    it("does not start the phone server over one a failed stop may have left running", async () => {
      const rust = backend()
      rust.reachable = false
      const stop = startRemote()
      await flush()
      expect(servers().stopError).toBe("IPC bridge closed")

      const before = order().length
      useSettingsStore.setState({ remoteControl: true })
      await flush()
      await flush()
      // The stop first fails again, so nothing starts and the switch goes back off,
      // which sends the stop once more.
      expect(order().slice(before)).toEqual(["stop_http", "stop_http"])
      expect(settings().remoteControl).toBe(false)
      expect(servers()).toMatchObject({ running: false, stopError: "IPC bridge closed" })
      rust.reachable = true
      stop()
      await flush()
    })

    it("keeps saying the phone server may run when a failed start's cleanup stop fails too", async () => {
      let down = false
      let stopsSinceDown = 0
      let finish: () => void = () => {}
      answer({
        // The start fails partway, and the bridge goes down with it.
        start_http: () => {
          down = true
          throw "port 8080 is in use"
        },
        stop_http: () => {
          if (!down) throw NOT_RUNNING.http
          // The start's own cleanup stop fails at once. The stop the switch
          // sends as it goes back off is still out when the test looks.
          if (++stopsSinceDown === 1) throw "IPC bridge closed"
          return new Promise<void>((_, reject) => (finish = () => reject("IPC bridge closed")))
        },
      })
      const stop = startRemote()
      // Later tests share the start and stop queue, so it drains even if this fails.
      onTestFinished(async () => {
        finish()
        down = false
        stop()
        await flush()
      })
      useSettingsStore.setState({ remoteControl: true })
      await flush()

      expect(order().slice(-3)).toEqual(["start_http", "stop_http", "stop_http"])
      expect(settings().remoteControl).toBe(false)
      // The cleanup stop failed, so the switch stays locked while the next stop is out.
      expect(servers()).toMatchObject({
        running: false,
        busy: true,
        error: "port 8080 is in use",
        stopError: "IPC bridge closed",
      })

      finish()
      await flush()
      expect(servers()).toMatchObject({ busy: false, stopError: "IPC bridge closed" })
    })

    it("says the control pad server may still run, and stops it on the retry", async () => {
      const rust = backend()
      const stop = startRemote()
      useSettingsStore.setState({ oscControl: true })
      await flush()
      expect(rust.osc).toBe(true)

      rust.reachable = false
      useSettingsStore.setState({ oscControl: false })
      await flush()
      expect(rust.osc).toBe(true)
      expect(servers()).toMatchObject({
        oscPort: null,
        oscBusy: false,
        oscStopError: "IPC bridge closed",
      })
      useBroadcastStore.setState({
        program: null,
        preview: { reference: "John 3:16", segments: [] },
      })
      command("show", "{}", "osc", runs)
      expect(useBroadcastStore.getState().program).toBeNull()

      // The pad switch cannot turn on over it either.
      const before = order().length
      useSettingsStore.setState({ oscControl: true })
      await flush()
      await flush()
      expect(order().slice(before)).not.toContain("start_osc")
      expect(settings().oscControl).toBe(false)

      rust.reachable = true
      await stopRemoteAgain("osc")
      expect(rust.osc).toBe(false)
      expect(servers()).toMatchObject({ oscPort: null, oscBusy: false, oscStopError: null })
      stop()
      await flush()
    })
  })

  it("runs a quick off and on in order", async () => {
    answer()
    const stop = startRemote()
    useSettingsStore.setState({ remoteControl: true })
    useSettingsStore.setState({ remoteControl: false })
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    await flush()

    expect(order()).toEqual([
      // Launch, with both switches off.
      "stop_http",
      "stop_osc",
      // On.
      "stop_http",
      "start_http",
      // Off.
      "stop_http",
      // On again.
      "stop_http",
      "start_http",
    ])
    expect(servers().running).toBe(true)
    stop()
  })
})
