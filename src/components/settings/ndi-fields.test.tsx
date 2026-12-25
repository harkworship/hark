// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: vi.fn(() => Promise.resolve([])),
  primaryMonitor: vi.fn(() => Promise.resolve(null)),
  currentMonitor: vi.fn(() => Promise.resolve(null)),
}))

import { applyNdiOutput } from "@/lib/ndi-lifecycle"
import { NDI_FEED_OFF, useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { BroadcastSettings } from "@/components/broadcast/broadcast-settings"
import { ndiErrorText } from "@/lib/ndi-status"
import { VideoSection } from "./video-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root

/** The NDI stream in the Screens dialog. */
const Screens = () => <BroadcastSettings open onOpenChange={() => {}} tab="ndi" />

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

beforeEach(() => {
  useNdiFeeds.setState({ audience: NDI_FEED_OFF, stage: NDI_FEED_OFF })
  useNdiStore.getState().setOutput("audience", { enabled: false })
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

/** The last start or stop sent. */
const lastFeedCall = () =>
  invoke.mock.calls
    .map(([cmd]) => cmd as string)
    .filter((cmd) => cmd !== "get_ndi_status")
    .at(-1)

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
  invoke.mockReset()
})

/** This output's switch in Screens. The stage display's is in a popover of its own. */
async function switchFor(id: "audience" | "stage"): Promise<() => HTMLButtonElement> {
  if (id === "stage") {
    const opener = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Stage display feed"),
    )!
    await act(async () => opener.click())
  }
  const name = id === "stage" ? "screens-ndi-stage" : "screens-pane-title"
  return () => document.querySelector(`[role="switch"][aria-labelledby="${name}"]`)!
}

/** What a screen reader says after a control's name. */
const why = (control: Element) => {
  const id = control.getAttribute("aria-describedby")
  return id === null ? null : document.getElementById(id)?.textContent
}

it.each(["audience", "stage"] as const)(
  "says why the %s settings can't be changed in Screens, on every one of them",
  async (id) => {
    invoke.mockResolvedValue(null)
    act(() => root.render(<Screens />))
    await switchFor(id)
    const reasons = () =>
      ["name", "size", "rate", "background"].map((field) =>
        why(document.getElementById(`ndi-${id}-${field}`)!),
      )
    const all = (words: string | null) => [words, words, words, words]
    const feed = (enabled: boolean, now: Partial<typeof NDI_FEED_OFF>) =>
      act(() => {
        useNdiStore.getState().setOutput(id, { enabled })
        useNdiFeeds.setState({ [id]: { ...NDI_FEED_OFF, ...now } })
      })
    expect(reasons()).toEqual(all(null))

    feed(true, { on: true })
    expect(reasons()).toEqual(all("Turn the feed off to change these settings."))
    feed(false, { on: true, busy: true })
    expect(reasons()).toEqual(all("These settings stay locked until the feed has stopped."))
    // The stop failed, so the switch is off while the feed runs on.
    feed(false, { on: true, error: "NDI runtime busy", failed: "stop" })
    expect(reasons()).toEqual(
      all("The feed is still running. Turn it on, then off, to stop it again."),
    )
    feed(false, { unknown: true })
    expect(reasons()).toEqual(all("These settings stay locked until Hark knows the feed is off."))

    feed(false, {})
    expect(reasons()).toEqual(all(null))
  },
)

it("reads a feed again when Hark can't tell if it is off, and only once at a time", async () => {
  let answer: (status: null) => void = () => {}
  invoke.mockImplementation(() => new Promise((r) => (answer = r)))
  act(() => root.render(<Screens />))
  act(() => useNdiFeeds.setState({ audience: { ...NDI_FEED_OFF, unknown: true } }))
  const again = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Read again",
  )!
  invoke.mockClear()

  await act(async () => again.click())
  expect(invoke.mock.calls.map(([cmd]) => cmd as string)).toEqual(["get_ndi_status"])
  await act(async () => again.click())
  expect(invoke).toHaveBeenCalledTimes(1)

  await act(async () => answer(null))
  expect(document.body.textContent).not.toContain("Hark can't tell if this feed is off.")
})

it("keeps a feed's settings locked in Screens while a feed whose stop failed is still on", async () => {
  let feedRunning = false
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_ndi") {
      feedRunning = true
      return Promise.resolve()
    }
    if (cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
    if (cmd === "get_ndi_status") return Promise.resolve(feedRunning ? { active: true } : null)
    return Promise.resolve()
  })
  act(() => root.render(<Screens />))
  const sourceName = () => document.querySelector<HTMLInputElement>("input")!

  act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
  await act(() => applyNdiOutput("audience"))
  expect(sourceName().disabled).toBe(true)

  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  await act(() => applyNdiOutput("audience"))
  expect(useNdiFeeds.getState().audience.on).toBe(true)
  expect(sourceName().disabled).toBe(true)
})

it("keeps Screens and Video locked after On then Off until the stop replies", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  let finishStart: () => void = () => {}
  let finishStop: () => void = () => {}
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_ndi") return new Promise<void>((r) => (finishStart = r))
    if (cmd === "stop_ndi") return new Promise<void>((r) => (finishStop = r))
    return Promise.resolve()
  })
  act(() =>
    root.render(
      <>
        <Screens />
        <VideoSection />
      </>,
    ),
  )
  const sourceName = () => document.querySelector<HTMLInputElement>("input")!
  const size = () => document.getElementById("feed-size") as HTMLButtonElement
  const settle = () => act(() => new Promise((r) => setTimeout(r, 0)))

  // On, then Off before the start replies.
  act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
  const on = applyNdiOutput("audience")
  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  const off = applyNdiOutput("audience")

  await settle()
  expect(invoke).toHaveBeenCalledWith("start_ndi", expect.anything())

  // The start succeeds. The feed runs until the stop replies.
  finishStart()
  await settle()
  expect(sourceName().disabled).toBe(true)
  expect(size().disabled).toBe(true)
  // The stop has not failed, so there is nothing to try again yet.
  expect(document.body.textContent).not.toContain("Try stopping again")
  for (const field of [sourceName(), size()]) {
    expect(why(field)).toBe("These settings stay locked until the feed has stopped.")
  }
  expect(document.body.textContent).not.toContain("turn the feed off in Screens")

  expect(lastFeedCall()).toBe("stop_ndi")
  finishStop()
  await act(() => Promise.all([on, off]))
  expect(sourceName().disabled).toBe(false)
  expect(size().disabled).toBe(false)
})

it("locks Screens and Video from On through Off, before the start replies and until the stop does", async () => {
  let finishStart: () => void = () => {}
  let finishStop: () => void = () => {}
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_ndi") return new Promise<void>((r) => (finishStart = r))
    if (cmd === "stop_ndi") return new Promise<void>((r) => (finishStop = r))
    return Promise.resolve()
  })
  act(() =>
    root.render(
      <>
        <Screens />
        <VideoSection />
      </>,
    ),
  )
  const sourceName = () => document.querySelector<HTMLInputElement>("input")!
  const size = () => document.getElementById("feed-size") as HTMLButtonElement
  const settle = () => act(() => new Promise((r) => setTimeout(r, 0)))

  // On, then Off before the start replies.
  act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
  const on = applyNdiOutput("audience")
  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  const off = applyNdiOutput("audience")
  await settle()

  // The start already took the profile, so neither panel takes changes.
  expect(lastFeedCall()).toBe("start_ndi")
  expect(sourceName().disabled).toBe(true)
  expect(size().disabled).toBe(true)
  for (const field of [sourceName(), size()]) {
    expect(why(field)).toBe("These settings stay locked until the feed has stopped.")
  }

  finishStart()
  await settle()
  expect(lastFeedCall()).toBe("stop_ndi")
  expect(sourceName().disabled).toBe(true)
  expect(size().disabled).toBe(true)

  finishStop()
  await act(() => Promise.all([on, off]))
  expect(sourceName().disabled).toBe(false)
  expect(size().disabled).toBe(false)
})

it("drops an old start error once a new request is made, so Video doesn't say a stop failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  let starts = 0
  const stops: (() => void)[] = []
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_ndi") {
      return ++starts === 1 ? Promise.reject("NDI runtime not found") : Promise.resolve()
    }
    if (cmd === "stop_ndi") return new Promise<void>((r) => stops.push(r))
    // The failed start left nothing running.
    if (cmd === "get_ndi_status") return Promise.resolve(null)
    return Promise.resolve()
  })
  act(() => root.render(<VideoSection />))
  const set = (enabled: boolean) => {
    act(() => useNdiStore.getState().setOutput("audience", { enabled }))
    return applyNdiOutput("audience")
  }
  const settle = () => act(() => new Promise((r) => setTimeout(r, 0)))

  await act(() => set(true))
  expect(document.body.textContent).toContain("The feed didn't start: NDI runtime not found")

  // Off, On, Off quickly. The first stop replies, the middle start succeeds.
  const applied = [set(false), set(true), set(false)]
  await settle()
  stops.shift()!()
  await settle()
  await settle()
  expect(useNdiFeeds.getState().audience.on).toBe(true)
  expect(document.body.textContent).not.toContain("didn't stop")
  expect(document.body.textContent).not.toContain("Try stopping again")
  expect(document.body.textContent).toContain(
    "These settings stay locked until the feed has stopped.",
  )

  stops.shift()!()
  await act(() => Promise.all(applied))
  expect(useNdiFeeds.getState().audience).toMatchObject({ on: false, error: null })
})

it("keeps a feed's profile locked in Screens while Hark can't tell if it is off, and stops it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  useNdiFeeds.setState({ audience: { ...NDI_FEED_OFF, unknown: true } })
  invoke.mockImplementation(() => Promise.resolve(null))
  act(() => root.render(<Screens />))
  const sourceName = () => document.querySelector<HTMLInputElement>("input")!
  expect(document.body.textContent).toContain("Hark can't tell if this feed is off.")
  expect(sourceName().disabled).toBe(true)

  const stop = [...document.querySelectorAll("button")].find((b) => b.textContent === "Stop")!
  await act(async () => {
    stop.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(lastFeedCall()).toBe("stop_ndi")
  expect(document.body.textContent).not.toContain("Hark can't tell if this feed is off.")
  expect(sourceName().disabled).toBe(false)
})

it.each(["audience", "stage"] as const)(
  "shows why a %s start failed in Screens and leaves its switch off",
  async (id) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "start_ndi") return Promise.reject("NDI runtime not found")
      // The failed start left nothing running.
      if (cmd === "get_ndi_status") return Promise.resolve(null)
      return Promise.resolve()
    })
    act(() => root.render(<Screens />))
    const toggle = await switchFor(id)
    // Nothing polls the feeds while the dialog is open.
    expect(invoke.mock.calls.filter(([cmd]) => (cmd as string).includes("ndi"))).toEqual([])

    await act(async () => {
      toggle().click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(invoke).toHaveBeenCalledWith(
      "start_ndi",
      expect.objectContaining({ outputId: `hark-${id}` }),
    )
    expect(document.body.textContent).toContain("Didn't start: NDI runtime not found")
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(document.body.textContent).not.toContain("Sending as")
    // The profile is open again, so it can be fixed before trying again.
    expect((document.getElementById(`ndi-${id}-name`) as HTMLInputElement).disabled).toBe(false)
  },
)

it.each(["audience", "stage"] as const)(
  "turns the %s switch off in the store after a failed start, so Screens and Video agree",
  async (id) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "start_ndi") return Promise.reject("NDI runtime not found")
      if (cmd === "get_ndi_status") return Promise.resolve(null)
      return Promise.resolve()
    })
    act(() =>
      root.render(
        <>
          <Screens />
          <VideoSection />
        </>,
      ),
    )
    const toggle = await switchFor(id)
    await act(async () => {
      toggle().click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(useNdiStore.getState()[id].enabled).toBe(false)
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    if (id === "audience") {
      const text = document.body.textContent
      expect(text).toContain("The feed didn't start: NDI runtime not found")
      expect(text).toContain("Video feed is off")
      expect(text).not.toContain("These settings lock while the feed is switched on")
      expect(text).not.toContain("Starting the feed")
      expect(text).toContain("Next, turn the feed on in Screens.")
      expect(document.getElementById("feed-size")!.hasAttribute("disabled")).toBe(false)
    }
  },
)

it("reads a failed stop as a stop that failed in Screens and Video, with the feed still on", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
    if (cmd === "get_ndi_status") return Promise.resolve({ active: true })
    return Promise.resolve()
  })
  act(() =>
    root.render(
      <>
        <Screens />
        <VideoSection />
      </>,
    ),
  )
  act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
  act(() => useNdiFeeds.setState({ audience: { ...NDI_FEED_OFF, on: true } }))
  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  await act(() => applyNdiOutput("audience"))
  const text = document.body.textContent
  expect(text).toContain("Didn't stop: NDI runtime busy")
  expect(text).toContain("The feed didn't stop: NDI runtime busy")
  expect(text).toContain("Video feed is on")
  expect(document.getElementById("feed-size")!.hasAttribute("disabled")).toBe(true)
})

it("puts a missing NDI library in words and leaves other errors as they came", () => {
  expect(ndiErrorText("unable to locate NDI library at sdk/ndi/linux/libndi.so")).toBe(
    "Hark couldn't find NDI on this computer.",
  )
  expect(ndiErrorText("failed to load NDI library: bad ELF header")).toBe(
    "Hark couldn't find NDI on this computer.",
  )
  expect(ndiErrorText("NDI runtime not found")).toBe("NDI runtime not found")
})
