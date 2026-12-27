// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { NO_CODES, NO_HOLD, SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { island } from "./island"
import { sermon } from "./sermon"
import {
  chooseRemoteRole,
  disconnectAllPhones,
  newRemoteCode,
  startRemote,
  stopRemoteAgain,
} from "./remote"
import { NOT_RUNNING } from "./not-running"
import { forgetChapters } from "@/lib/chapters"
import { currentHeardId, snapshot } from "./remote-snapshot"
import { setProgramEnded, setProgress } from "./program-progress"
import type { MediaItem, Presentation, ScheduleItem, TextElement, Translation } from "@/types"

const mockInvoke = vi.fn()

let resumeOpen: { minutes: number; stoppedAt: number } | null = null
vi.mock("./sermon", async (original) => ({
  ...(await original<typeof import("./sermon")>()),
  resumeWindowNow: () => resumeOpen,
}))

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
  return (calls.at(-1)?.[1] as { status: { on_air: boolean; live_verse: string | null } }).status
}

/** Goes up with every test, past any Preview an earlier one counted to. */
let previewRev = 0

beforeEach(() => {
  mockInvoke.mockReset().mockResolvedValue(undefined)
  useBroadcastStore.setState({
    // For a moment after a Show, Hark holds a second one of the Preview it moved
    // on to. An earlier test's Show must not hold this one's.
    previewRev: (previewRev += 1000),
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
    preview: null,
    previewMedia: null,
    previewSlide: null,
    preBlackProgram: null,
    preBlackMedia: null,
    preBlackSlide: null,
    preBlackCountdown: null,
    preBlackSource: null,
    preBlackCleared: false,
    cover: "none",
    logoUp: null,
  })
})

/** Stops the engine the test started. */
let stop = () => {}
function start() {
  const end = startRemote()
  stop = () => {
    stop = () => {}
    end()
  }
}
// A test that fails must not leave its listeners to the next one. This runs
// before a test's own onTestFinished, which puts the stores back.
afterEach(() => stop())

/**
 * Phone control on, with a server that starts and an address, since status is
 * only built while the phone server runs. `other` answers every other command.
 */
async function phonesOn(
  other: (cmd: string) => Promise<unknown> = () => Promise.resolve(undefined),
) {
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "start_http") return Promise.resolve({ port: 8080, generation: 1 })
    if (cmd === "get_remote_address") {
      return Promise.resolve({
        ip: "192.168.1.20",
        phoneUrl: "http://192.168.1.20:8080/",
        qrSvg: "<svg/>",
      })
    }
    return other(cmd)
  })
  useSettingsStore.setState({ remoteControl: true })
  onTestFinished(() => useSettingsStore.setState({ remoteControl: false }))
  await flush()
  await flush()
}

const plainSlide = (id: string) => ({
  id,
  background: { type: "solid" as const, color: "#000", gradient: null, image: null },
  elements: [],
})
const plainDeck = (id: string, slides: string[]): Presentation => ({
  id,
  title: id,
  size: { w: 1920, h: 1080 },
  master: {
    background: { type: "solid", color: "#000", gradient: null, image: null },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  },
  slides: slides.map(plainSlide),
  createdAt: 0,
  updatedAt: 0,
})

describe("remote status", () => {
  it("reports a countdown as on air and sends null once the verse is cleared", async () => {
    start()
    await phonesOn()

    useBroadcastStore.setState({
      program: { reference: "John 3:16", segments: [] },
      programCountdown: null,
    })
    await flush()
    expect(lastStatus()).toMatchObject({ on_air: true, live_verse: "John 3:16" })

    useBroadcastStore.setState({
      program: null,
      programCountdown: { endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" },
    })
    await flush()
    expect(lastStatus()).toMatchObject({ on_air: true, live_verse: null })

    useBroadcastStore.setState({ programCountdown: null })
    await flush()
    expect(lastStatus()).toMatchObject({ on_air: false, live_verse: null })
  })

  it("tells phones when the main screen closes and opens again", async () => {
    useOutputStore.setState({ outputOpen: true })
    onTestFinished(() => useOutputStore.setState({ outputOpen: false }))
    start()
    await phonesOn()
    await flush()
    expect(lastStatus()).toMatchObject({ screen_closed: false })

    useOutputStore.setState({ outputOpen: false })
    await flush()
    expect(lastStatus()).toMatchObject({ screen_closed: true })

    useOutputStore.setState({ outputOpen: true })
    await flush()
    expect(lastStatus()).toMatchObject({ screen_closed: false })
  })

  it("sends one status at a time and skips to the newest", async () => {
    useBroadcastStore.setState({ program: null, programCountdown: null })
    let release: () => void = () => {}
    start()
    await phonesOn((cmd) =>
      cmd === "update_remote_status"
        ? new Promise<void>((r) => (release = r))
        : Promise.resolve(undefined),
    )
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
    expect(lastStatus()).toMatchObject({ live_verse: "John 3:18" })
  })

  it("sends a live video's time when it starts and when it jumps, not on every tick", async () => {
    const clip = { id: "v1", kind: "video", name: "Choir anthem", paused: false } as MediaItem
    start()
    await phonesOn()
    onTestFinished(() => {
      setProgress({ currentTime: 0, duration: 0 })
      useBroadcastStore.setState({ programMedia: null, program: null })
    })
    useBroadcastStore.setState({ program: null, programCountdown: null, programMedia: clip })
    setProgress({ currentTime: 0, duration: 270 })
    await flush()
    const sent = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "update_remote_status")
    const video = () => (lastStatus() as unknown as { live: { video?: unknown } }).live.video
    expect(video()).toEqual({ pos: 0, dur: 270, playing: true })
    const before = sent().length

    // Normal ticks: the phone counts these itself.
    setProgress({ currentTime: 0.25, duration: 270 })
    setProgress({ currentTime: 0.5, duration: 270 })
    await flush()
    expect(sent()).toHaveLength(before)

    // A seek is a jump.
    setProgress({ currentTime: 60, duration: 270 })
    await flush()
    expect(video()).toEqual({ pos: 60, dur: 270, playing: true })

    // A clip that played to its end sits on its last frame and stops the phone's clock.
    onTestFinished(() => setProgramEnded(false))
    setProgramEnded(true)
    await flush()
    expect(video()).toMatchObject({ playing: false })
    setProgramEnded(false)
    await flush()
    expect(video()).toMatchObject({ playing: true })

    useBroadcastStore.setState({ programMedia: { ...clip, paused: true } })
    await flush()
    expect(video()).toMatchObject({ playing: false })
  })

  it("builds no status while the phone server is off, and sends one when it starts", async () => {
    start()
    await flush()
    useBroadcastStore.setState({ program: { reference: "John 3:16", segments: [] } })
    await flush()
    expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "update_remote_status")).toBe(false)
    await phonesOn()
    expect(lastStatus()).toMatchObject({ live_verse: "John 3:16" })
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
    start()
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
  })

  it("starts the control pad server only from its own switch, and leaves the phone key alone", async () => {
    answer()
    start()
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
  })

  it("gives control pads the address with the phone server off", async () => {
    answer({ get_remote_address: () => ({ ip: address.ip, phoneUrl: null, qrSvg: null }) })
    start()
    useSettingsStore.setState({ oscControl: true })
    await flush()
    expect(calls()).not.toContain("start_http")
    expect(servers()).toMatchObject({ running: false, oscPort: 8000, ip: address.ip })
  })

  it("starts with the servers off and stops any left from before a reload", async () => {
    answer()
    start()
    await flush()
    expect(calls()).toEqual(expect.arrayContaining(["stop_http", "stop_osc"]))
    expect(calls()).not.toContain("start_http")
    expect(calls()).not.toContain("start_osc")
    expect(servers()).toEqual(SERVERS_OFF)
  })

  it("reports the ports the backend chose when the usual ones are taken", async () => {
    answer({ start_http: () => started(51234), start_osc: () => started(51235) })
    start()
    useSettingsStore.setState({ remoteControl: true, oscControl: true })
    await flush()
    expect(servers()).toMatchObject({ running: true, httpPort: 51234, oscPort: 51235 })
  })

  it("turns the phone switch back off and keeps the error when the server can't start", async () => {
    answer({
      start_http: () => {
        throw "port 8080 is in use"
      },
    })
    start()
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
  })

  it("stops the phone server and turns its switch off when the address cannot be read", async () => {
    answer({
      get_remote_address: () => {
        throw "no address"
      },
    })
    start()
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
  })

  it("turns the control pad switch back off and keeps the error when it can't start", async () => {
    answer({
      start_osc: () => {
        throw "port 8000 is in use"
      },
    })
    start()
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
  })

  it("stops the servers when the engine stops while they are still starting", async () => {
    answer()
    start()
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
    start()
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
  })

  it("stops the phone server at once when Remote goes off while the address is read again", async () => {
    answer()
    start()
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
  })

  it("stops the phone server at once when phone control goes off while the pad server looks up the address", async () => {
    answer()
    start()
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
  })

  it("stops the phone server at once when phone control goes off while its own address is looked up", async () => {
    let lookup: (a: typeof address) => void = () => {}
    answer({ get_remote_address: () => new Promise((r) => (lookup = r)) })
    start()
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
  })

  it("keeps phone control on when an address lookup from a replaced start fails late", async () => {
    let fail: (e: Error) => void = () => {}
    let lookups = 0
    answer({
      get_remote_address: () =>
        ++lookups === 1 ? new Promise((_, reject) => (fail = reject)) : address,
    })
    start()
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
    start()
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
  })

  it("takes the phone link from a fresh lookup only while the phone server it read still runs", async () => {
    const lookups = heldLookups()
    start()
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
  })

  it("keeps the phone link when a fresh lookup sent before the phone server started lands last", async () => {
    const lookups = heldLookups()
    start()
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
  })

  it("says it is finding the phone address until the lookup replies", async () => {
    const lookups = heldLookups()
    start()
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
    start()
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
  })

  it("keeps the newest pad address when an older lookup lands last", async () => {
    const lookups = numberedLookups()
    start()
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
  })

  it("keeps phone control on when the start's lookup fails after a newer one found the link", async () => {
    let fail: (e: string) => void = () => {}
    let lookups = 0
    answer({
      get_remote_address: () =>
        ++lookups === 1 ? new Promise((_, reject) => (fail = reject)) : address,
    })
    start()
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
  })

  it.each(["online", "focus"])(
    "reads the address again on the window's %s event after phones could not reach it",
    async (event) => {
      let reply = { ip: null as string | null, phoneUrl: null as string | null, qrSvg: null }
      answer({ get_remote_address: () => reply })
      start()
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
    start()
    await flush()
    mockInvoke.mockClear()
    window.dispatchEvent(new Event("online"))
    window.dispatchEvent(new Event("focus"))
    await flush()
    expect(calls()).not.toContain("get_remote_address")
  })

  it("keeps control pads on with no address when their lookup fails", async () => {
    answer({
      get_remote_address: () => {
        throw "no address"
      },
    })
    start()
    useSettingsStore.setState({ oscControl: true })
    await flush()

    expect(settings().oscControl).toBe(true)
    expect(servers()).toMatchObject({
      oscPort: 8000,
      oscFinding: false,
      oscError: null,
      ip: null,
    })
  })

  /** The backend emits a remote command, tagged with the server run it came through. */
  const command = (name: string, data: string, transport: string, generation: number) =>
    handlers.get(`remote:${name}`)!({ payload: { transport, generation, data } })

  it("keeps a remote confidence between 0.80 and 1 and ignores one that is not finite", async () => {
    answer()
    start()
    useSettingsStore.setState({ remoteControl: true, confidenceThreshold: 0.9 })
    await flush()
    const send = (raw: string) => command("confidence", raw, "http", runs)

    send('{"value":0.3}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.8)
    send('{"value":1e999}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.8)
    send('{"value":0.95}')
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.95)
  })

  it("says why a theme or a confidence it can't use changed nothing", async () => {
    answer()
    start()
    useSettingsStore.setState({ remoteControl: true, confidenceThreshold: 0.9 })
    await flush()
    const theme = useBroadcastStore.getState().scriptureThemeId
    command("theme", '{"name":"No such theme"}', "http", runs)
    command("confidence", '{"value":"high"}', "http", runs)
    expect(useRemoteStore.getState().log.slice(0, 2)).toMatchObject([
      { command: "confidence", outcome: "refused", reason: "That isn't a number" },
      { command: "theme", outcome: "refused", reason: "No scripture theme with that name" },
    ])
    expect(useBroadcastStore.getState().scriptureThemeId).toBe(theme)
    expect(useSettingsStore.getState().confidenceThreshold).toBe(0.9)
  })

  it("ignores a Show the phone sent before its switch went off", async () => {
    answer()
    useScheduleStore.setState({ cuedItem: null })
    useBroadcastStore.setState({ program: null, preview: { reference: "John 3:16", segments: [] } })
    useRemoteStore.getState().clear()
    start()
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
    start()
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
  })

  it("leaves the control pad switch on when a start that a later On replaced fails", async () => {
    let starts = 0
    answer({
      start_osc: () => {
        if (++starts === 1) throw "port 8000 is in use"
        return started(8000)
      },
    })
    start()
    useSettingsStore.setState({ oscControl: true })
    useSettingsStore.setState({ oscControl: false })
    useSettingsStore.setState({ oscControl: true })
    await flush()
    await flush()

    expect(starts).toBe(2)
    expect(settings().oscControl).toBe(true)
    expect(servers()).toMatchObject({ oscBusy: false, oscError: null, oscPort: 8000 })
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
      start()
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
      try {
        start()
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
        start()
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
      start()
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
      start()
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
      start()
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
      start()
      await flush()
      expect(servers()).toEqual(SERVERS_OFF)
      stop()
      await flush()
    })

    it("says the phone server may still run, and stops it on the retry", async () => {
      const rust = backend()
      start()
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
      start()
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
      start()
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
      start()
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
    start()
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
  })
})

describe("remote v2", () => {
  const calls = (cmd: string) => mockInvoke.mock.calls.filter(([c]) => c === cmd)
  const log = () => useRemoteStore.getState().log
  const lastLog = () => log()[0]
  const verse = (reference: string) => ({ reference, segments: [{ text: "word", verseNumber: 1 }] })
  let runs = 100

  /** Phone control on, with its server answering and a generation to send commands through. */
  async function running() {
    const generation = ++runs
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "start_http") return Promise.resolve({ port: 8080, generation })
      if (cmd === "get_remote_address") {
        return Promise.resolve({
          ip: "192.168.1.20",
          phoneUrl: "http://192.168.1.20:8080/",
          qrSvg: "<svg/>",
          relayUrl: "https://remote-hark.jtechinnovations.tech/#a",
        })
      }
      if (cmd === "new_remote_code") return Promise.resolve(undefined)
      return Promise.resolve(undefined)
    })
    start()
    useSettingsStore.setState({ remoteControl: true })
    await flush()
    await flush()
    const send = (name: string, data = "{}", source?: string) =>
      handlers.get(`remote:${name}`)!({
        payload: { transport: "http", generation, source, data },
      })
    return { send }
  }

  beforeEach(() => {
    useSettingsStore.setState({
      remoteControl: false,
      oscControl: false,
      remoteRelay: false,
      preacherCanShowHeard: false,
      preacherCanBlank: false,
    })
    useRemoteStore.setState({
      servers: SERVERS_OFF,
      role: "preacher",
      codes: NO_CODES,
      codeHold: NO_HOLD,
    })
    useRemoteStore.getState().clear()
    useSettingsDialogStore.setState({ isOpen: false, activeSection: "audio" })
    island.reset()
  })

  it("blanks, brings back and toggles, and logs who sent each command", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: verse("John 3:16") })
    await flush()

    send("blank", '{"value":true}', "preacher")
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(lastLog()).toMatchObject({ command: "blank", source: "preacher", outcome: "done" })
    await flush()
    expect(lastStatus()).toMatchObject({ blanked: true, on_air: false })
    // Blank holds what was up.
    expect(lastStatus()).toMatchObject({ live: { kind: "verse", title: "John 3:16" } })

    send("blank", '{"value":true}')
    expect(useBroadcastStore.getState().program).toBeNull()
    send("blank", '{"value":false}')
    expect(useBroadcastStore.getState().program?.reference).toBe("John 3:16")
    send("blank")
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("tells phones the words are cleared, on air and not blanked, and refuses Next and Previous", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: verse("John 3:16") })
    useBroadcastStore.getState().toggleClear()
    await flush()
    expect(lastStatus()).toMatchObject({
      on_air: true,
      blanked: false,
      cleared: true,
      logo: false,
      live: { kind: "verse", title: "John 3:16", text: "Words cleared" },
    })

    for (const command of ["next", "prev"]) {
      send(command)
      expect(lastLog()).toMatchObject({
        command,
        outcome: "refused",
        reason: "The words are cleared. Bring them back first.",
      })
    }
    expect(useBroadcastStore.getState().cover).toBe("clear")
  })

  it("tells phones the logo is up, on air and not blanked, and lets them blank it", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: verse("John 3:16") })
    const logo = { id: "x", name: "Church front", slideSeconds: 10, sound: false, index: 0 }
    useBroadcastStore.getState().showLogo({ ...logo, slides: [], media: null })
    await flush()
    expect(lastStatus()).toMatchObject({
      on_air: true,
      blanked: false,
      cleared: false,
      logo: true,
      next: null,
      live: { title: "Logo", text: "Church front" },
    })

    send("next")
    expect(lastLog()).toMatchObject({
      outcome: "refused",
      reason: "Your logo is up. Take it down first.",
    })
    send("blank", '{"value":true}')
    await flush()
    expect(lastStatus()).toMatchObject({ on_air: false, blanked: true })
    expect(useBroadcastStore.getState()).toMatchObject({ cover: "black", logoUp: null })
    useBroadcastStore.getState().clearProgram()
  })

  it("clears the words from a phone or a pad, and brings the same ones back", async () => {
    const { send } = await running()
    const rev = () => (lastStatus() as unknown as { screen_rev: number }).screen_rev
    useBroadcastStore.setState({ program: verse("John 3:16") })
    send("clear", '{"value":true}', "operator")
    expect(lastLog()).toMatchObject({ command: "clear", outcome: "done" })
    expect(useBroadcastStore.getState().cover).toBe("clear")

    // Pressed again on a phone that hasn't caught up, it stays cleared.
    send("clear", '{"value":true}', "operator")
    expect(useBroadcastStore.getState().cover).toBe("clear")

    await flush()
    send("clear", JSON.stringify({ value: false, screen_rev: rev() }), "operator")
    expect(useBroadcastStore.getState()).toMatchObject({
      cover: "none",
      program: { reference: "John 3:16" },
    })

    send("clear")
    send("clear")
    expect(useBroadcastStore.getState().cover).toBe("none")
  })

  it("says why there is nothing to clear, and puts no card up on the computer", async () => {
    const { send } = await running()
    island.reset()
    send("clear", '{"value":true}', "operator")
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "There is nothing to clear" })

    const picture = { id: "p1", kind: "image", src: "a", path: "a", name: "Church" } as MediaItem
    useBroadcastStore.setState({ programMedia: picture })
    send("clear", '{"value":true}', "operator")
    expect(lastLog()).toMatchObject({
      outcome: "refused",
      reason: "There are no words to clear. Blank or Logo hides it.",
    })
    expect(useBroadcastStore.getState().cover).toBe("none")
    expect(island.get().notice).toBeNull()
  })

  it("shows the logo from a phone, and takes it down again", async () => {
    const { send } = await running()
    const rev = () => (lastStatus() as unknown as { screen_rev: number }).screen_rev
    const decks = usePresentationStore.getState().items
    onTestFinished(() => {
      usePresentationStore.setState({ items: decks })
      useSettingsStore.setState({ logo: null })
      useBroadcastStore.getState().clearProgram()
    })
    useBroadcastStore.setState({ program: verse("John 3:16") })
    island.reset()

    send("logo", '{"value":true}', "operator")
    await flush()
    expect(lastLog()).toMatchObject({
      command: "logo",
      outcome: "refused",
      reason: "No logo chosen yet. Choose one on the computer.",
    })
    expect(island.get().notice).toBeNull()

    usePresentationStore.setState({ items: [plainDeck("d1", ["a", "b"])] })
    useSettingsStore.setState({
      logo: { kind: "presentation", id: "d1", slideSeconds: 10, sound: false },
    })
    send("logo", '{"value":true}', "operator")
    await flush()
    await flush()
    expect(useBroadcastStore.getState()).toMatchObject({ cover: "logo", logoUp: { name: "d1" } })
    expect(lastLog()).toMatchObject({ command: "logo", outcome: "done" })

    send("logo", JSON.stringify({ value: false, screen_rev: rev() }), "operator")
    expect(useBroadcastStore.getState()).toMatchObject({
      cover: "none",
      logoUp: null,
      program: { reference: "John 3:16" },
    })
  })

  it("refuses a phone's late Clear or Logo once the booth has covered the screen", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: verse("John 3:16") })
    await flush()
    const seen = (lastStatus() as unknown as { screen_rev: number }).screen_rev
    useBroadcastStore.getState().toggleBlack()

    for (const command of ["clear", "logo"]) {
      send(command, JSON.stringify({ value: true, screen_rev: seen }), "operator")
      expect(lastLog()).toMatchObject({
        command,
        outcome: "refused",
        reason: "The screen changed. Look at it, then try again.",
      })
    }
    expect(useBroadcastStore.getState().cover).toBe("black")
  })

  it("brings back words that were cleared before Blank still cleared", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: verse("John 3:16") })
    useBroadcastStore.getState().toggleClear()
    send("blank", '{"value":true}')
    await flush()
    expect(lastStatus()).toMatchObject({ blanked: true, on_air: false })

    send("blank", '{"value":false}')
    expect(lastLog()).toMatchObject({ outcome: "done" })
    expect(useBroadcastStore.getState()).toMatchObject({
      cover: "clear",
      program: { reference: "John 3:16" },
    })
  })

  it("refuses a phone's late unblank once the booth changed the screen behind Blank", async () => {
    const { send } = await running()
    const b0 = useBroadcastStore.getState()
    onTestFinished(() => useBroadcastStore.setState(b0, true))
    useBroadcastStore.setState({ program: verse("John 3:16") })
    send("blank", '{"value":true}', "preacher")
    await flush()
    const rev = () => (lastStatus() as unknown as { screen_rev: number }).screen_rev
    const seen = rev()

    // Meanwhile the booth brings the screen back, puts up a psalm and blanks that.
    useBroadcastStore.getState().toggleBlack()
    useBroadcastStore.setState({ program: verse("Psalm 23:1") })
    useBroadcastStore.getState().toggleBlack()
    await flush()
    expect(rev()).not.toBe(seen)

    send("blank", JSON.stringify({ value: false, screen_rev: seen }), "preacher")
    expect(lastLog()).toMatchObject({
      outcome: "refused",
      reason: "The screen changed. Look at it, then try again.",
    })
    expect(useBroadcastStore.getState().program).toBeNull()

    // Blanking needs no check, and an unblank for the screen it saw goes through.
    send("blank", JSON.stringify({ value: true, screen_rev: seen }), "operator")
    expect(lastLog()).toMatchObject({ outcome: "done" })
    send("blank", JSON.stringify({ value: false, screen_rev: rev() }), "operator")
    expect(lastLog()).toMatchObject({ outcome: "done" })
    expect(useBroadcastStore.getState().program?.reference).toBe("Psalm 23:1")
  })

  it("refuses Next, Show and Preview while blanked, and Show with nothing in Preview", async () => {
    const { send } = await running()
    send("show", "{}", "operator")
    expect(lastLog()).toMatchObject({
      source: "operator",
      outcome: "refused",
      reason: "Preview is empty",
    })

    useBroadcastStore.setState({ program: verse("John 3:16"), preview: verse("John 3:17") })
    send("blank", '{"value":true}')
    send("show")
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "Screen is blanked" })
    send("next")
    expect(lastLog()).toMatchObject({ command: "next", outcome: "refused" })
    send("cue_item", '{"id":"x"}')
    expect(lastLog()).toMatchObject({ command: "cue_item", outcome: "refused" })
    send("cue_song", '{"id":"sda:1"}')
    expect(lastLog()).toMatchObject({
      command: "cue_song",
      outcome: "refused",
      reason: "Screen is blanked",
    })
    send("cue_verse", '{"id":"1:43:3:16"}')
    expect(lastLog()).toMatchObject({
      command: "cue_verse",
      outcome: "refused",
      reason: "Screen is blanked",
    })
    expect(calls("get_song")).toHaveLength(0)
    expect(calls("get_chapter")).toHaveLength(0)
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  /** Answer what a cue loads, on top of what `running` already answers. */
  function loads(answers: Record<string, unknown>) {
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, args: unknown) =>
      cmd in answers ? Promise.resolve(answers[cmd]) : base(cmd, args),
    )
  }

  const HYMN = {
    id: 108,
    number: 108,
    title: "Amazing Grace",
    collection: "SDA Hymnal",
    hymnalSlug: "sda",
    sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "Amazing grace" }],
  }

  it("puts a song from Search in Preview and never on the screen", async () => {
    const { send } = await running()
    loads({ get_song: HYMN, list_hymnals: [] })
    send("cue_song", '{"id":"sda:108"}', "operator")
    await flush()
    expect(lastLog()).toMatchObject({ command: "cue_song", outcome: "done", source: "operator" })
    expect(calls("get_song")[0]![1]).toEqual({ hymnal: "sda", id: 108 })
    expect(useBroadcastStore.getState().preview).not.toBeNull()
    expect(useBroadcastStore.getState().program).toBeNull()
    // Search marks this hymn by its id, not every hymn titled Amazing Grace.
    expect(snapshot().preview).toMatchObject({ kind: "hymn", song_id: "sda:108" })
  })

  it("puts a verse and a run of verses from Search in Preview", async () => {
    const { send } = await running()
    const at = (verse: number) => ({
      id: verse,
      translation_id: 1,
      book_number: 43,
      book_name: "John",
      book_abbreviation: "Joh",
      chapter: 7,
      verse,
      text: `verse ${verse}`,
    })
    loads({ get_chapter: [at(16), at(17), at(18)] })
    send("cue_verse", '{"id":"1:43:7:17"}', "operator")
    await flush()
    expect(lastLog()).toMatchObject({ command: "cue_verse", outcome: "done" })
    expect(useBroadcastStore.getState().preview?.reference).toMatch(/^John 7:17\b/)
    send("cue_verse", '{"id":"1:43:7:16-18"}', "operator")
    await flush()
    expect(useBroadcastStore.getState().preview?.reference).toMatch(/^John 7:16–18\b/)
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("refuses an id that is not a song or a verse and says so when one can't be opened", async () => {
    const { send } = await running()
    send("cue_song", '{"id":"nonsense"}')
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "Not a song Hark knows" })
    send("cue_song", "{}")
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "Not a song Hark knows" })
    send("cue_verse", '{"id":"john 3:16"}')
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "Not a verse Hark knows" })
    expect(calls("get_song")).toHaveLength(0)

    // A song that won't load tells the operator on the island and leaves Preview alone.
    loads({ get_song: null, list_hymnals: [] })
    send("cue_song", '{"id":"sda:999"}')
    await flush()
    expect(JSON.stringify(island.get())).toContain("Couldn't open that song")
    // So does a verse whose chapter is not there.
    loads({ get_chapter: [] })
    send("cue_verse", '{"id":"1:43:9:9"}')
    await flush()
    expect(JSON.stringify(island.get())).toContain("Couldn't open that verse")
    expect(useBroadcastStore.getState().preview).toBeNull()
  })

  it("leaves Preview alone when Blank goes on while a song is still loading", async () => {
    const { send } = await running()
    let release: (song: unknown) => void = () => {}
    loads({ list_hymnals: [] })
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, args: unknown) =>
      cmd === "get_song" ? new Promise((r) => (release = r)) : base(cmd, args),
    )
    send("cue_song", '{"id":"sda:108"}')
    await flush()
    useBroadcastStore.setState({ program: verse("John 3:16") })
    send("blank", '{"value":true}')
    release(HYMN)
    await flush()
    expect(useBroadcastStore.getState().preview).toBeNull()
  })

  it("tells the phone that sent a command what came of it", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: null, preview: verse("John 3:17") })
    await flush()
    // Hark keeps the last few for the whole run, so other tests' are in there too.
    const outcomes = () =>
      (lastStatus() as unknown as { outcomes?: { req: string }[] }).outcomes?.filter((o) =>
        ["a1", "a2"].includes(o.req),
      )
    send("show", JSON.stringify({ preview_rev: 1, req: "a1" }), "operator")
    await flush()
    expect(outcomes()).toEqual([
      { req: "a1", why: "Preview changed. Check it and press Show again." },
    ])
    send("blank", JSON.stringify({ value: true, req: "a2" }), "operator")
    await flush()
    expect(outcomes()).toEqual([
      { req: "a2", why: null },
      { req: "a1", why: "Preview changed. Check it and press Show again." },
    ])
  })

  it("keeps the outcomes of a burst of taps so none reads as unanswered", async () => {
    const { send } = await running()
    for (let i = 1; i <= 8; i++)
      send("blank", JSON.stringify({ value: true, req: `t${i}` }), "operator")
    await flush()
    const reqs = (lastStatus() as unknown as { outcomes: { req: string }[] }).outcomes.map(
      (o) => o.req,
    )
    for (let i = 1; i <= 8; i++) expect(reqs).toContain(`t${i}`)
  })

  it("tells the phone when Show or a schedule row put nothing up", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: null, preview: verse("John 3:17") })
    await flush()
    const rev = (lastStatus() as unknown as { preview_rev: number }).preview_rev
    // Hark's own guard holds back a Show just after Preview moved on.
    vi.spyOn(scheduleActions, "commitLive").mockReturnValueOnce(false)
    send("show", JSON.stringify({ preview_rev: rev, req: "s1" }), "operator")
    await flush()
    const outcomes = () => (lastStatus() as unknown as { outcomes: unknown[] }).outcomes
    expect(outcomes()[0]).toEqual({
      req: "s1",
      why: "Hark didn't show it. Check Preview, then press Show again.",
    })

    const s0 = useScheduleStore.getState()
    onTestFinished(() => useScheduleStore.setState(s0, true))
    useScheduleStore.getState().addPresentation(plainDeck("Notices", ["n1"]))
    const row = useScheduleStore.getState().items.at(-1)!.id
    vi.spyOn(scheduleActions, "selectItem").mockReturnValueOnce(false)
    send("cue_item", JSON.stringify({ id: row, req: "c1" }), "operator")
    await flush()
    expect(outcomes()[0]).toEqual({ req: "c1", why: "That item has nothing to show" })
  })

  it("drops a Search pick when Preview changed while it loaded", async () => {
    const { send } = await running()
    let release: (song: unknown) => void = () => {}
    loads({ list_hymnals: [] })
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, args: unknown) =>
      cmd === "get_song" ? new Promise((r) => (release = r)) : base(cmd, args),
    )
    send("cue_song", '{"id":"sda:108","req":"b1"}', "operator")
    await flush()
    // The booth puts a verse in Preview while the hymn is still loading.
    useBroadcastStore.setState({ preview: verse("John 3:18") })
    release(HYMN)
    await flush()
    expect(useBroadcastStore.getState().preview?.reference).toBe("John 3:18")
    expect(lastLog()).toMatchObject({ command: "cue_song", outcome: "refused" })
    expect((lastStatus() as unknown as { outcomes: unknown[] }).outcomes[0]).toEqual({
      req: "b1",
      why: "Preview changed while that loaded. Pick it again if you still want it.",
    })
  })

  it("puts the newest Search pick in Preview, whichever loads first", async () => {
    const [b0, s0] = [useBroadcastStore.getState(), useScheduleStore.getState()]
    onTestFinished(() => {
      useBroadcastStore.setState(b0, true)
      useScheduleStore.setState(s0, true)
    })
    const { send } = await running()
    const release = new Map<number, (song: unknown) => void>()
    loads({ list_hymnals: [] })
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, args: unknown) =>
      cmd === "get_song"
        ? new Promise((r) => release.set((args as { id: number }).id, r))
        : base(cmd, args),
    )
    send("cue_song", '{"id":"sda:108","req":"a1"}', "operator")
    send("cue_song", '{"id":"sda:100","req":"b2"}', "operator")
    await flush()
    // The first pick loads first. It mustn't take the place of the second.
    release.get(108)!(HYMN)
    await flush()
    release.get(100)!({ ...HYMN, id: 100, number: 100, title: "Great Is Thy Faithfulness" })
    await flush()
    expect(snapshot().preview).toMatchObject({ song_id: "sda:100" })
    expect((lastStatus() as unknown as { outcomes: unknown[] }).outcomes.slice(0, 2)).toEqual([
      { req: "b2", why: null },
      { req: "a1", why: "A newer pick took its place" },
    ])
    stop()
    await flush()
  })

  it("names the next verse once its chapter loads, not the last slide", async () => {
    await running()
    const [b0, s0] = [useBroadcastStore.getState(), useScheduleStore.getState()]
    const { translations } = useBibleStore.getState()
    useBibleStore.setState({ translations: [{ id: 1, abbreviation: "KJV" } as Translation] })
    onTestFinished(() => {
      useBibleStore.setState({ translations })
      useBroadcastStore.setState(b0, true)
      useScheduleStore.setState(s0, true)
      forgetChapters()
    })
    forgetChapters()
    const at = (n: number) => ({
      id: n,
      translation_id: 1,
      book_number: 43,
      book_name: "John",
      book_abbreviation: "Joh",
      chapter: 7,
      verse: n,
      text: `verse ${n}`,
    })
    let answer: (verses: unknown) => void = () => {}
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, args: unknown) =>
      cmd === "get_chapter" ? new Promise((done) => (answer = done)) : base(cmd, args),
    )
    scheduleActions.cueVerse(at(16), "John 7:16")
    scheduleActions.commitLive()
    await flush()
    expect(lastStatus()).toMatchObject({ live: { title: "John 7:16 (KJV)" }, next: null })
    expect(mockInvoke).toHaveBeenCalledWith("get_chapter", expect.anything())

    answer([at(16), at(17)])
    await flush()
    await flush()
    expect(lastStatus()).toMatchObject({ next: { title: "John 7:17", text: "verse 17" } })
  })

  it("offers as Up next only what the phone's Next reaches", () => {
    const [b0, s0, p0] = [
      useBroadcastStore.getState(),
      useScheduleStore.getState(),
      usePresentationStore.getState(),
    ]
    onTestFinished(() => {
      useBroadcastStore.setState(b0, true)
      useScheduleStore.setState(s0, true)
      usePresentationStore.setState(p0, true)
    })
    const a = plainDeck("Opening", ["a1", "a2"])
    const b = plainDeck("Sermon", ["b1"])
    for (const d of [a, b]) {
      usePresentationStore.getState().upsert(d)
      useScheduleStore.getState().addPresentation(d)
    }
    const [opening, message] = useScheduleStore.getState().items
    scheduleActions.takeItem(opening!.id)
    expect(snapshot().next).toMatchObject({ title: "Opening", slide_index: 1 })
    // On the last slide, Next stays put, so the sermon is not offered.
    scheduleActions.nextSlide()
    expect(useBroadcastStore.getState().programSlide?.id).toBe("a2")
    expect(snapshot().next).toBeNull()
    scheduleActions.nextSlide()
    expect(useBroadcastStore.getState().programSlide?.id).toBe("a2")
    // The rows say which is on screen and which is in Preview.
    scheduleActions.selectItem(message!.id)
    expect(snapshot().schedule).toMatchObject({
      items: [
        { id: opening!.id, state: "on_screen" },
        { id: message!.id, state: "preview" },
      ],
      index: 0,
    })
    useBroadcastStore.getState().setPreview(null)
    expect(snapshot().schedule!.items.map((r) => r.state)).toEqual(["on_screen", null])
  })

  it("gives a hymn's row its number, and no other row one", () => {
    const s0 = useScheduleStore.getState()
    onTestFinished(() => useScheduleStore.setState(s0, true))
    const song = (id: string, number: number | null) =>
      ({
        id,
        kind: "song",
        title: "Amazing Grace",
        number,
        sections: [],
      }) as unknown as ScheduleItem
    useScheduleStore.setState({ items: [song("a", 108), song("b", null)] })
    expect(snapshot().schedule!.items).toEqual([
      { id: "a", kind: "hymn", title: "Amazing Grace", number: 108, state: null },
      { id: "b", kind: "song", title: "Amazing Grace", state: null },
    ])
  })

  it("leaves text hidden in the Studio out of what a phone shows", () => {
    const text = (id: string, words: string, hidden?: boolean) => ({
      ...({ id, type: "text", text: words } as TextElement),
      hidden,
    })
    useBroadcastStore.setState({
      programSlide: {
        id: "s1",
        background: { type: "solid", color: "#000" },
        elements: [text("a", "Welcome"), text("b", "Private note", true)],
      },
    })
    expect(snapshot().live).toMatchObject({ kind: "slide", text: "Welcome" })
  })

  it("names the picture or video on screen, with no words of its own", () => {
    const s0 = useScheduleStore.getState()
    const b0 = useBroadcastStore.getState()
    onTestFinished(() => {
      useScheduleStore.setState(s0, true)
      useBroadcastStore.setState(b0, true)
    })
    useBroadcastStore.setState({ programSlide: null })
    useScheduleStore.setState({ items: [], activeItemId: null, cuedItem: null, liveItem: null })
    const media = { id: "m1", kind: "image", name: "Harvest poster", src: "p.png" } as MediaItem
    useScheduleStore.getState().addMedia(media)
    scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
    expect(snapshot().live).toMatchObject({ kind: "media", title: "Harvest poster", text: null })
  })

  it("only shows what the phone saw: a stale or missing preview revision is refused", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: null, preview: verse("John 3:17") })
    await flush()
    const first = (lastStatus() as unknown as { preview_rev: number }).preview_rev
    expect(first).toBeGreaterThan(0)

    // Preview moved after the phone looked.
    useBroadcastStore.setState({ preview: verse("John 3:18") })
    send("show", JSON.stringify({ preview_rev: first }), "operator")
    expect(lastLog()).toMatchObject({
      outcome: "refused",
      reason: "Preview changed. Check it and press Show again.",
    })
    expect(useBroadcastStore.getState().program).toBeNull()

    // No revision at all is refused too, and so is a phone's on_air.
    send("show", "{}", "operator")
    expect(lastLog()).toMatchObject({ outcome: "refused" })
    send("on_air", '{"active":true}', "operator")
    expect(lastLog()).toMatchObject({ outcome: "refused" })
    expect(useBroadcastStore.getState().program).toBeNull()

    // The revision the phone sees now works, and a Stream Deck needs none.
    await flush()
    const now = (lastStatus() as unknown as { preview_rev: number }).preview_rev
    expect(now).toBeGreaterThan(first)
    send("show", JSON.stringify({ preview_rev: now }), "operator")
    expect(lastLog()).toMatchObject({ outcome: "done" })
    expect(useBroadcastStore.getState().program?.reference).toBe("John 3:18")
    useBroadcastStore.setState({ program: null, preview: verse("John 3:19") })
    send("show", "{}", "pad")
    expect(useBroadcastStore.getState().program?.reference).toBe("John 3:19")
  })

  it("shows the code the backend announced last, whatever order replies come back in", async () => {
    await running()
    const base = mockInvoke.getMockImplementation()!
    const pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = []
    mockInvoke.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "new_remote_code"
        ? new Promise((resolve, reject) => pending.push({ resolve, reject }))
        : base(cmd, ...rest),
    )
    const code = (digits: string) => ({ code: digits, expiresAt: Date.now() + 300_000 })
    const announce = (c: unknown, role = "operator") =>
      handlers.get("remote:code")!({ payload: { role, code: c } })

    // An automatic relay code lands while New code is out. The backend
    // announces New code's last, so that's the one Settings shows.
    const pressed = newRemoteCode("operator")
    announce(code("111111"))
    announce(code("222222"))
    pending[0]!.resolve(code("222222"))
    await pressed
    expect(useRemoteStore.getState().codes.operator?.code).toBe("222222")

    // A reply on its own sets nothing.
    const quiet = newRemoteCode("operator")
    pending[1]!.resolve(code("333333"))
    await quiet
    expect(useRemoteStore.getState().codes.operator?.code).toBe("222222")

    // A failure that a newer code overtook doesn't mark the code failed.
    const failing = newRemoteCode("operator")
    announce(code("444444"))
    pending[2]!.reject("busy")
    await failing
    expect(useRemoteStore.getState()).toMatchObject({
      codes: { operator: { code: "444444" } },
      codeHold: { operator: null },
    })

    // A retirement holds, and a late reply doesn't undo it.
    const late = newRemoteCode("operator")
    handlers.get("remote:code_retired")!({ payload: { role: "operator" } })
    pending[3]!.resolve(code("555555"))
    await late
    expect(useRemoteStore.getState()).toMatchObject({
      codes: { operator: null },
      codeHold: { operator: "guessing" },
    })
  })

  it("makes a new code when Disconnect all lands while a refresh is out", async () => {
    await running()
    const base = mockInvoke.getMockImplementation()!
    const pending: Array<(v: unknown) => void> = []
    mockInvoke.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "new_remote_code"
        ? new Promise((resolve) => pending.push(resolve))
        : base(cmd, ...rest),
    )
    const code = (digits: string) => ({ code: digits, expiresAt: Date.now() + 300_000 })
    const announce = (c: unknown) =>
      handlers.get("remote:code")!({ payload: { role: "preacher", code: c } })

    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(pending).toHaveLength(1)

    // The refresh made a code, then Disconnect all retired it before the reply.
    announce(code("111111"))
    announce(null)
    pending[0]!(code("111111"))
    await flush()
    expect(pending).toHaveLength(2)
    announce(code("222222"))
    pending[1]!(code("222222"))
    await flush()
    expect(useRemoteStore.getState().codes.preacher?.code).toBe("222222")
    expect(pending).toHaveLength(2)
    useSettingsDialogStore.setState({ isOpen: false })
  })

  it("refuses a cue for an item that is not in the schedule", async () => {
    const { send } = await running()
    send("cue_item", '{"id":"nope"}')
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "Not in the schedule" })
  })

  it("refuses a command whose words are not JSON, and goes on", async () => {
    const { send } = await running()
    expect(() => send("cue_item", "not json")).not.toThrow()
    expect(lastLog()).toMatchObject({ command: "cue_item", outcome: "refused" })
  })

  it("logs a pad's command as a pad and a script's as a script", async () => {
    await running()
    const generation = runs
    handlers.get("remote:hide")!({ payload: { transport: "http", generation, data: "{}" } })
    expect(lastLog()).toMatchObject({ source: "api", outcome: "done" })
  })

  it("sends the contract snapshot in snake_case and trims long text", async () => {
    await running()
    useBroadcastStore.setState({
      program: { reference: "Psalm 119", segments: [{ text: "a".repeat(400), verseNumber: 1 }] },
      preview: verse("John 3:17"),
    })
    await flush()
    const s = lastStatus() as unknown as Record<string, unknown> & {
      live: { text: string }
      preview: { kind: string; title: string }
    }
    expect(s.live.text).toHaveLength(280)
    expect(s.live.text.endsWith("…")).toBe(true)
    expect(s.preview).toMatchObject({ kind: "verse", title: "John 3:17" })
    expect(s).toMatchObject({
      on_air: true,
      blanked: false,
      can_show: true,
      heard: null,
      schedule: null,
      policy: { preacher_heard: false, preacher_blank: false },
    })
    for (const key of [
      "service",
      "next",
      "stage_message",
      "queue_length",
      "confidence_threshold",
    ]) {
      expect(s).toHaveProperty(key)
    }
    expect(s).not.toHaveProperty("onAir")
  })

  it("says a held preview cannot be shown while blanked", async () => {
    const { send } = await running()
    useBroadcastStore.setState({ program: verse("John 3:16"), preview: verse("John 3:17") })
    send("blank", '{"value":true}')
    await flush()
    expect(lastStatus()).toMatchObject({ blanked: true, can_show: false })
  })

  it("pushes the preacher rules and does not push twice for the same status", async () => {
    await running()
    await flush()
    const before = calls("update_remote_status").length
    useSettingsStore.setState({ preacherCanBlank: true })
    await flush()
    expect(calls("update_remote_status")).toHaveLength(before + 1)
    expect(lastStatus()).toMatchObject({ policy: { preacher_blank: true } })
    // A change nothing in the status is built from sends nothing.
    useSettingsStore.setState({
      confidenceThreshold: useSettingsStore.getState().confidenceThreshold,
    })
    useBroadcastStore.setState({ previewKind: useBroadcastStore.getState().previewKind })
    await flush()
    expect(calls("update_remote_status")).toHaveLength(before + 1)
  })

  it("matches a heard card by its id and refuses a stale one", async () => {
    const { send } = await running()
    const preview = vi.fn()
    const show = vi.fn()
    act_hear({
      key: "Romans 8:28",
      seq: 1,
      kind: "verse",
      title: "Romans 8:28",
      text: "All things",
      preview,
      show,
    })
    await flush()
    expect(lastStatus()).toMatchObject({ heard: { kind: "verse", title: "Romans 8:28" } })
    const id = (lastStatus() as unknown as { heard: { id: string } }).heard.id
    expect(id).toMatch(/^Romans 8:28#/)
    const asks = (cmd: string, card: string) => send(cmd, JSON.stringify({ id: card }))

    asks("preview_heard", "John 3:16")
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "That card has gone" })
    expect(preview).not.toHaveBeenCalled()

    asks("preview_heard", id)
    expect(lastLog()).toMatchObject({ outcome: "done" })
    expect(preview).toHaveBeenCalledTimes(1)

    // The card has only just appeared, so Show waits.
    asks("show_heard", id)
    expect(lastLog()).toMatchObject({ outcome: "refused" })
    expect(show).not.toHaveBeenCalled()
  })

  it("refuses a phone's Show for words the heard card no longer says", async () => {
    // Only the clock is faked, so the card's settle time can pass at once.
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => void vi.useRealTimers())
    const { send } = await running()
    const show = vi.fn()
    const card = { key: "Romans 8:28", seq: 1, kind: "verse" as const, title: "Romans 8:28" }
    act_hear({ ...card, tag: "KJV", text: "All things work together", preview: vi.fn(), show })
    await flush()
    const seen = (lastStatus() as unknown as { heard: { id: string } }).heard.id

    // Heard again in another translation: same verse, other words.
    act_hear({ ...card, tag: "NIV", text: "In all things God works", preview: vi.fn(), show })
    await flush()
    vi.setSystemTime(Date.now() + 1_000)
    send("show_heard", JSON.stringify({ id: seen }))
    expect(lastLog()).toMatchObject({ outcome: "refused", reason: "That card has gone" })
    expect(show).not.toHaveBeenCalled()

    send("show_heard", JSON.stringify({ id: currentHeardId() }))
    expect(lastLog()).toMatchObject({ outcome: "done" })
  })

  it("keeps a code only while Remote settings is open, and asks for one when it opens", async () => {
    await running()
    expect(calls("new_remote_code")).toHaveLength(0)

    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(calls("new_remote_code")).toHaveLength(1)

    expect(calls("new_remote_code")[0]).toEqual(["new_remote_code", { role: "preacher" }])

    useRemoteStore.setState((s) => ({
      codes: { ...s.codes, preacher: { code: "482917", expiresAt: Date.now() + 120_000 } },
    }))
    await flush()
    // A code with time left is kept.
    expect(calls("new_remote_code")).toHaveLength(1)

    useSettingsDialogStore.setState({ isOpen: false })
    useRemoteStore.setState({ codes: { preacher: null, operator: null } })
    await flush()
    expect(calls("new_remote_code")).toHaveLength(1)
  })

  it("keeps a code for the role Settings shows, and starts on Preacher each time it opens", async () => {
    await running()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(useRemoteStore.getState().role).toBe("preacher")
    expect(calls("new_remote_code")).toEqual([["new_remote_code", { role: "preacher" }]])

    // Choosing Operator makes that role's code and leaves the Preacher one alone.
    chooseRemoteRole("operator")
    await flush()
    expect(calls("new_remote_code")).toEqual([
      ["new_remote_code", { role: "preacher" }],
      ["new_remote_code", { role: "operator" }],
    ])

    // Closing and opening Settings starts on Preacher again.
    useSettingsDialogStore.setState({ isOpen: false })
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(useRemoteStore.getState().role).toBe("preacher")
    useSettingsDialogStore.setState({ isOpen: false })
  })

  it("replaces the shown role's code when it runs out, not when the other role's does", async () => {
    await running()
    vi.useFakeTimers()
    onTestFinished(() => {
      useSettingsDialogStore.setState({ isOpen: false })
      vi.useRealTimers()
    })
    const announce = (role: string, code: string, seconds: number) =>
      handlers.get("remote:code")!({
        payload: { role, code: { code, expiresAt: Date.now() + seconds * 1000 } },
      })
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    announce("preacher", "482917", 60)
    await vi.advanceTimersByTimeAsync(0)
    chooseRemoteRole("operator")
    announce("operator", "654321", 80)
    await vi.advanceTimersByTimeAsync(0)
    mockInvoke.mockClear()

    // The Preacher code has run out by now. The Operator one someone may be
    // typing still has a second left.
    await vi.advanceTimersByTimeAsync(79_000)
    expect(calls("new_remote_code")).toEqual([])
    await vi.advanceTimersByTimeAsync(1_100)
    expect(calls("new_remote_code")).toEqual([["new_remote_code", { role: "operator" }]])
  })

  it("makes only the chosen role's code for New code and keeps the other's hold", async () => {
    await running()
    useRemoteStore.setState({ codeHold: { preacher: "guessing", operator: null } })
    await newRemoteCode("operator")
    expect(calls("new_remote_code")).toEqual([["new_remote_code", { role: "operator" }]])
    expect(useRemoteStore.getState().codeHold).toEqual({ preacher: "guessing", operator: null })
  })

  it("keeps each role's phone link from the address", async () => {
    await running()
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "get_remote_address"
        ? Promise.resolve({
            ip: "192.168.1.20",
            phoneUrl: "http://192.168.1.20:8080/#key=op&role=operator",
            qrSvg: "<svg id='op'/>",
            relayUrl: null,
            preacher: {
              phoneUrl: "http://192.168.1.20:8080/#key=pr&role=preacher",
              qrSvg: "<svg id='pr'/>",
              relayUrl: null,
            },
          })
        : base(cmd, ...rest),
    )
    await disconnectAllPhones()
    await flush()
    expect(useRemoteStore.getState().servers).toMatchObject({
      phoneUrl: "http://192.168.1.20:8080/#key=op&role=operator",
      preacher: { phoneUrl: "http://192.168.1.20:8080/#key=pr&role=preacher" },
    })
  })

  it("keeps clients, code and relay from the backend's events", async () => {
    await running()
    handlers.get("remote:clients")!({ payload: { preacher: 1, operator: 2 } })
    expect(useRemoteStore.getState().clients).toEqual({ preacher: 1, operator: 2 })
    handlers.get("remote:code")!({
      payload: { role: "preacher", code: { code: "123456", expiresAt: 5 } },
    })
    expect(useRemoteStore.getState().codes).toEqual({
      preacher: { code: "123456", expiresAt: 5 },
      operator: null,
    })
    handlers.get("remote:code")!({
      payload: { role: "operator", code: { code: "654321", expiresAt: 6 } },
    })
    handlers.get("remote:code")!({ payload: { role: "preacher", code: null } })
    expect(useRemoteStore.getState().codes).toEqual({
      preacher: null,
      operator: { code: "654321", expiresAt: 6 },
    })
    handlers.get("remote:relay")!({ payload: { state: "failed", error: "no route" } })
    expect(useRemoteStore.getState().relay).toMatchObject({ state: "failed", error: "no route" })
    handlers.get("remote:paired")!({ payload: { source: "lan", role: "preacher" } })
    expect(island.get().notice).toMatchObject({
      id: "remote-paired",
      title: "A Preacher phone connected.",
    })
    handlers.get("remote:paired")!({ payload: { source: "relay", role: "operator" } })
    expect(island.get().notice?.title).toBe("An Operator phone connected.")
  })

  it("starts the relay with its switch and stops it with the switch or the phone server", async () => {
    await running()
    expect(calls("start_relay")).toHaveLength(0)

    useSettingsStore.setState({ remoteRelay: true })
    await flush()
    expect(calls("start_relay")).toHaveLength(1)

    useSettingsStore.setState({ remoteRelay: false })
    await flush()
    expect(calls("stop_relay")).toHaveLength(1)

    useSettingsStore.setState({ remoteRelay: true })
    await flush()
    useSettingsStore.setState({ remoteControl: false })
    await flush()
    await flush()
    // The relay goes off with the phone server.
    expect(useSettingsStore.getState().remoteRelay).toBe(false)
    expect(calls("stop_relay").length).toBeGreaterThanOrEqual(2)
  })

  it("turns the relay switch off and says why when it will not start", async () => {
    await running()
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "start_relay" ? Promise.reject("No route to the relay") : Promise.resolve(undefined),
    )
    useSettingsStore.setState({ remoteRelay: true })
    await flush()
    await flush()
    expect(useSettingsStore.getState().remoteRelay).toBe(false)
    expect(useRemoteStore.getState().relay).toMatchObject({
      state: "failed",
      error: "No route to the relay",
    })
  })

  it("runs a quick relay off and on in order, so the new start is not undone", async () => {
    await running()
    useSettingsStore.setState({ remoteRelay: true })
    await flush()
    let stopped: () => void = () => {}
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "stop_relay" ? new Promise<void>((r) => (stopped = r)) : base(cmd, ...rest),
    )
    useSettingsStore.setState({ remoteRelay: false })
    await flush()
    useSettingsStore.setState({ remoteRelay: true })
    await flush()
    // The start waits for the stop before it.
    expect(calls("start_relay")).toHaveLength(1)
    stopped()
    await flush()
    await flush()
    const order = mockInvoke.mock.calls
      .map(([cmd]) => cmd as string)
      .filter((c) => c === "start_relay" || c === "stop_relay")
    expect(order).toEqual(["start_relay", "stop_relay", "start_relay"])
    expect(useRemoteStore.getState().relay.state).toBe("connecting")
  })

  it("ignores a relay notice from a run a newer one replaced", async () => {
    await running()
    const relay = (payload: object) => handlers.get("remote:relay")!({ payload })
    relay({ state: "connected", url: "https://remote-hark.jtechinnovations.tech/#a", run: 7 })
    relay({ state: "off", run: 6 })
    expect(useRemoteStore.getState().relay.state).toBe("connected")
    relay({ state: "off", run: 7 })
    expect(useRemoteStore.getState().relay.state).toBe("off")
  })

  it("keeps a code retired for guessing retired until New code, and says so", async () => {
    await running()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    const kept = { code: "654321", expiresAt: Date.now() + 120_000 }
    useRemoteStore.setState({
      codes: { preacher: { code: "482917", expiresAt: Date.now() + 120_000 }, operator: kept },
    })
    await flush()
    const asked = calls("new_remote_code").length

    handlers.get("remote:code_retired")!({ payload: { role: "preacher" } })
    await flush()
    // Only the retired role's code goes. The other one stays.
    expect(useRemoteStore.getState()).toMatchObject({
      codes: { preacher: null, operator: kept },
      codeHold: { preacher: "guessing", operator: null },
    })
    expect(calls("new_remote_code")).toHaveLength(asked)
    expect(island.get().notice).toMatchObject({
      id: "remote-code-retired-preacher",
      title: "Hark stopped the Preacher phone code",
    })

    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd !== "new_remote_code") return Promise.resolve(undefined)
      const made = { code: "111222", expiresAt: Date.now() + 300_000 }
      handlers.get("remote:code")!({ payload: { role: "preacher", code: made } })
      return Promise.resolve(made)
    })
    await newRemoteCode("preacher")
    expect(useRemoteStore.getState()).toMatchObject({
      codes: { preacher: { code: "111222" }, operator: kept },
      codeHold: { preacher: null, operator: null },
    })
    useSettingsDialogStore.setState({ isOpen: false })
  })

  it("says so when Hark can't make a code, instead of waiting forever", async () => {
    await running()
    const base = mockInvoke.getMockImplementation()!
    mockInvoke.mockImplementation((cmd: string, ...rest: unknown[]) =>
      cmd === "new_remote_code" ? Promise.reject("busy") : base(cmd, ...rest),
    )
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    await flush()
    expect(useRemoteStore.getState().codeHold).toEqual({ preacher: "failed", operator: null })
    // It doesn't keep asking on its own.
    const asked = calls("new_remote_code").length
    useRemoteStore.setState({ clients: { preacher: 0, operator: 0 } })
    useSettingsDialogStore.setState({ isOpen: false })
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "remote" })
    await flush()
    expect(calls("new_remote_code")).toHaveLength(asked)
    useSettingsDialogStore.setState({ isOpen: false })
  })

  it("starts with the relay off even if it was left on", async () => {
    useSettingsStore.setState({ remoteControl: false, remoteRelay: true })
    mockInvoke.mockResolvedValue(undefined)
    start()
    expect(useSettingsStore.getState().remoteRelay).toBe(false)
    stop()
    await flush()
  })

  describe("sermon", () => {
    const toggle = () => {
      const press = vi.spyOn(sermon, "toggle").mockImplementation(() => {})
      onTestFinished(() => press.mockRestore())
      return press
    }
    const on = (enabled: boolean) => useSermonSummaryStore.setState({ enabled })

    beforeEach(() => {
      resumeOpen = null
      on(false)
    })

    it("starts Sermon from a phone, and does nothing when it is already on", async () => {
      const press = toggle()
      const { send } = await running()
      send("sermon_start", '{"req":"a"}')
      expect(press).toHaveBeenCalledTimes(1)
      expect(lastLog()).toMatchObject({ command: "sermon_start", outcome: "done" })
      on(true)
      send("sermon_start", '{"req":"b"}')
      expect(press).toHaveBeenCalledTimes(1)
      expect(lastLog()).toMatchObject({ outcome: "done" })
    })

    it("ends Sermon from a phone as the island button does, and does nothing when it is off", async () => {
      const press = toggle()
      const { send } = await running()
      send("sermon_end")
      expect(press).not.toHaveBeenCalled()
      on(true)
      send("sermon_end")
      expect(press).toHaveBeenCalledTimes(1)
    })

    it("resumes inside the ten minutes and refuses outside them", async () => {
      const press = toggle()
      const { send } = await running()
      send("sermon_resume")
      expect(press).not.toHaveBeenCalled()
      expect(lastLog()).toMatchObject({
        outcome: "refused",
        reason: expect.stringContaining("ten minutes"),
      })
      resumeOpen = { minutes: 34, stoppedAt: Date.now() }
      send("sermon_resume")
      expect(press).toHaveBeenCalledTimes(1)
      expect(lastLog()).toMatchObject({ outcome: "done" })
    })

    it("sends the sermon block in the status, and again only when it changes", async () => {
      toggle()
      await running()
      const sent = () => calls("update_remote_status").length
      const block = () =>
        (lastStatus() as unknown as { sermon: { on: boolean; after_end: string } }).sermon
      expect(block()).toMatchObject({ on: false, hearing: false })
      expect(block()).not.toHaveProperty("timer")
      const before = sent()
      on(true)
      await flush()
      expect(sent()).toBeGreaterThan(before)
      expect(block()).toMatchObject({ on: true, timer: { running: false } })
      const after = sent()
      await flush()
      expect(sent()).toBe(after)
    })
  })

  it("disconnects every phone, says so, and reads the address again", async () => {
    await running()
    const reads = calls("get_remote_address").length
    await disconnectAllPhones()
    expect(calls("remote_disconnect_all")).toHaveLength(1)
    expect(island.get().notice?.title === "Phones disconnected").toBe(true)
    expect(calls("get_remote_address").length).toBeGreaterThan(reads)
  })

  it("tells the phone when a command breaks, rather than leave it waiting", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { send } = await running()
    vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(() => {
      throw new Error("no such slide")
    })
    expect(() => send("next", '{"req":"r1"}')).not.toThrow()
    expect(lastLog()).toMatchObject({
      command: "next",
      outcome: "refused",
      reason: "Hark couldn't do that",
    })
    await flush()
    expect(JSON.stringify(lastStatus())).toContain("Hark couldn't do that")
    vi.restoreAllMocks()
  })
})

function act_hear(item: Parameters<typeof island.hear>[0]) {
  island.hear(item)
}
