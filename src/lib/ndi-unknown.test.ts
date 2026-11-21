import { beforeEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(() => Promise.resolve()) }))

beforeEach(() => {
  vi.resetModules()
  invoke.mockReset()
  vi.spyOn(console, "error").mockImplementation(() => {})
})

/** The lifecycle and stores fresh, as after a webview reload. */
async function boot() {
  const lifecycle = await import("@/lib/ndi-lifecycle")
  const stores = await import("@/stores/ndi-store")
  return { ...lifecycle, ...stores }
}

it("keeps a feed unknown and locked when the boot read fails, until a read or a stop settles it", async () => {
  const { readNdiFeeds, readNdiFeed, useNdiFeeds } = await boot()
  invoke.mockImplementation((cmd: string) =>
    cmd === "get_ndi_status" ? Promise.reject("NDI runtime busy") : Promise.resolve(),
  )
  await readNdiFeeds()
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: true,
    error: null,
    busy: false,
  })

  // Read again: the backend answers this time, and the feed is off.
  invoke.mockImplementation(() => Promise.resolve(null))
  await readNdiFeed("audience")
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: false,
    error: null,
    busy: false,
  })
})

it("stops a feed whose boot read failed, and stays unknown when the stop and its read-back fail too", async () => {
  const { readNdiFeeds, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
  invoke.mockImplementation((cmd: string) =>
    cmd === "get_ndi_status" || cmd === "stop_ndi"
      ? Promise.reject("NDI runtime busy")
      : Promise.resolve(),
  )
  await readNdiFeeds()
  useNdiStore.getState().setOutput("audience", { enabled: false })
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toMatchObject({ on: false, unknown: true })

  // Stopping again goes through, and only then is the feed off.
  invoke.mockImplementation(() => Promise.resolve(null))
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: false,
    error: null,
    busy: false,
  })
})

it("shows a feed the boot read found on as still on when a later stop and its read-back fail", async () => {
  const { readNdiFeeds, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
  let statusFails = false
  invoke.mockImplementation((cmd: string, args?: { outputId: string }) => {
    if (cmd === "get_ndi_status") {
      if (statusFails) return Promise.reject("NDI runtime busy")
      return Promise.resolve(args?.outputId === "hark-audience" ? { active: true } : null)
    }
    if (cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
    return Promise.resolve()
  })
  await readNdiFeeds()
  expect(useNdiStore.getState().audience.enabled).toBe(true)

  statusFails = true
  useNdiStore.getState().setOutput("audience", { enabled: false })
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toEqual({
    on: true,
    unknown: false,
    error: "NDI runtime busy",
    failed: "stop",
    busy: false,
  })
})

it("keeps a feed on or unknown when a stop asked for during the boot read fails with its read-back, in either order", async () => {
  // The boot read replies first, finding the feed on, then the stop fails.
  {
    const { readNdiFeeds, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
    let replyRead: () => void = () => {}
    let failStop: () => void = () => {}
    let statusFails = false
    invoke.mockImplementation((cmd: string, args?: { outputId: string }) => {
      if (cmd === "get_ndi_status") {
        if (statusFails) return Promise.reject("NDI runtime busy")
        const reply = args?.outputId === "hark-audience" ? { active: true } : null
        return args?.outputId === "hark-audience"
          ? new Promise((r) => (replyRead = () => r(reply)))
          : Promise.resolve(reply)
      }
      if (cmd === "stop_ndi") return new Promise((_, reject) => (failStop = () => reject("busy")))
      return Promise.resolve()
    })
    const read = readNdiFeeds()
    useNdiStore.getState().setOutput("audience", { enabled: false })
    const stop = applyNdiOutput("audience")
    await new Promise((r) => setTimeout(r, 0))
    replyRead()
    await read
    statusFails = true
    failStop()
    await stop
    expect(useNdiFeeds.getState().audience).toEqual({
      on: true,
      unknown: false,
      error: "busy",
      failed: "stop",
      busy: false,
    })
  }

  // The stop fails first, then the boot read replies.
  vi.resetModules()
  invoke.mockReset()
  {
    const { readNdiFeeds, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
    let replyRead: () => void = () => {}
    invoke.mockImplementation((cmd: string, args?: { outputId: string }) => {
      if (cmd === "get_ndi_status") {
        if (args?.outputId !== "hark-audience") return Promise.resolve(null)
        // The first status call is the boot read. Later ones fail.
        if (
          invoke.mock.calls.filter(([c, a]) => c === cmd && a?.outputId === "hark-audience")
            .length > 1
        )
          return Promise.reject("NDI runtime busy")
        return new Promise((r) => (replyRead = () => r({ active: true })))
      }
      if (cmd === "stop_ndi") return Promise.reject("busy")
      return Promise.resolve()
    })
    const read = readNdiFeeds()
    useNdiStore.getState().setOutput("audience", { enabled: false })
    await applyNdiOutput("audience")
    expect(useNdiFeeds.getState().audience).toMatchObject({ on: false, unknown: true, busy: true })
    replyRead()
    await read
    // Still unknown, not off, and the settings unlock only for the retry.
    expect(useNdiFeeds.getState().audience).toMatchObject({ unknown: true, busy: false })
  }
})

it("keeps the switch off when a read after a failed stop finds the feed still on", async () => {
  const { readNdiFeeds, readNdiFeed, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
  invoke.mockImplementation((cmd: string) =>
    cmd === "get_ndi_status" || cmd === "stop_ndi"
      ? Promise.reject("NDI runtime busy")
      : Promise.resolve(),
  )
  await readNdiFeeds()
  useNdiStore.getState().setOutput("audience", { enabled: false })
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toMatchObject({ on: false, unknown: true })

  // Read again: the backend answers, and the feed still runs.
  invoke.mockImplementation((cmd: string) =>
    cmd === "get_ndi_status" ? Promise.resolve({ active: true }) : Promise.resolve(),
  )
  await readNdiFeed("audience")
  expect(useNdiFeeds.getState().audience).toEqual({
    on: true,
    unknown: false,
    error: "NDI runtime busy",
    failed: "stop",
    busy: false,
  })
  // The Off that was asked for stands, so Hark offers the stop again.
  expect(useNdiStore.getState().audience.enabled).toBe(false)
})

it("reads a feed only after the stop still out has replied", async () => {
  const { applyNdiOutput, readNdiFeed, useNdiFeeds, useNdiStore } = await boot()
  // The backend: the feed runs until a stop reaches it. A status read
  // answers for the moment it arrives, and its reply waits for the test.
  let sending = true
  let finishStop: () => void = () => {}
  const replies: (() => void)[] = []
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "stop_ndi") {
      return new Promise<void>((r) => {
        finishStop = () => {
          sending = false
          r()
        }
      })
    }
    if (cmd === "get_ndi_status") {
      const reply = { active: sending }
      return new Promise((r) => replies.push(() => r(reply)))
    }
    return Promise.resolve()
  })
  const tick = () => new Promise((r) => setTimeout(r, 0))

  useNdiStore.getState().setOutput("audience", { enabled: false })
  const stopping = applyNdiOutput("audience")
  // Read again while the stop is out.
  const read = readNdiFeed("audience")
  await tick()
  expect(invoke).toHaveBeenCalledWith("stop_ndi", { outputId: "hark-audience" })
  expect(invoke).not.toHaveBeenCalledWith("get_ndi_status", expect.anything())

  finishStop()
  await tick()
  replies.splice(0).forEach((reply) => reply())
  await Promise.all([stopping, read])
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: false,
    error: null,
    busy: false,
  })
})

it("keeps a feed unknown when a failed start and then a failed stop both lose their read-back", async () => {
  const { readNdiFeeds, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
  // The boot read fails, then every start, stop and read-back fails too.
  invoke.mockImplementation(() => Promise.reject("NDI runtime busy"))
  await readNdiFeeds()
  expect(useNdiFeeds.getState().audience).toMatchObject({ unknown: true })

  useNdiStore.getState().setOutput("audience", { enabled: true })
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toMatchObject({ on: false, unknown: true })

  useNdiStore.getState().setOutput("audience", { enabled: false })
  await applyNdiOutput("audience")
  // The sender from before the reload may still run, so this is not off.
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: true,
    error: "NDI runtime busy",
    failed: "stop",
    busy: false,
  })
})

it("shows a feed confirmed off as off when a start and its read-back fail", async () => {
  const { readNdiFeeds, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
  invoke.mockImplementation(() => Promise.resolve(null))
  await readNdiFeeds()
  invoke.mockImplementation(() => Promise.reject("NDI runtime busy"))
  useNdiStore.getState().setOutput("audience", { enabled: true })
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: false,
    error: "NDI runtime busy",
    failed: "start",
    busy: false,
  })
})

it("makes a feed confirmed on unknown when a start and its read-back fail", async () => {
  const { readNdiFeeds, applyNdiOutput, useNdiFeeds, useNdiStore } = await boot()
  // A feed from before the reload is running, and the boot read finds it.
  invoke.mockImplementation(() => Promise.resolve({ active: true }))
  await readNdiFeeds()
  expect(useNdiFeeds.getState().audience).toMatchObject({ on: true, unknown: false })

  // The operator switches it off, and the stop and its read-back fail: still on.
  invoke.mockImplementation(() => Promise.reject("NDI runtime busy"))
  useNdiStore.getState().setOutput("audience", { enabled: false })
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toMatchObject({ on: true, unknown: false })

  // They switch it back on, and that start and its read-back fail too. The
  // start may have stopped the old sender, so Hark can't say it is on.
  useNdiStore.getState().setOutput("audience", { enabled: true })
  await applyNdiOutput("audience")
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: true,
    error: "NDI runtime busy",
    failed: "start",
    busy: false,
  })
})
