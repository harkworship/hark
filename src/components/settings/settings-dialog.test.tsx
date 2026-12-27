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

import { island } from "@/engine/island"
import { startMicWatch, useMicCheck, useMicTest } from "@/engine/mic"
import { transcription } from "@/engine/transcription"
import { openSettings, SETTINGS_SECTIONS, useSettingsDialogStore } from "@/lib/settings-dialog"
import { useServiceKeys } from "@/lib/service-keys"
import { useAudioStore } from "@/stores/audio-store"
import { applyNdiOutput } from "@/lib/ndi-lifecycle"
import { useBibleStore } from "@/stores/bible-store"
import { NDI_FEED_OFF, useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { SERVERS_OFF, useRemoteStore } from "@/stores/remote-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { until } from "@/test/clock"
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
      Promise.resolve(
        cmd === "get_audio_devices"
          ? useAudioStore.getState().devices
          : cmd === "whisper_model_status"
            ? { ready: true, removable: true, downloading: false, bytes: 874_188_075 }
            : undefined,
      ),
    )
  useServiceKeys.setState({
    deepgram: { status: "idle", draft: "", request: 0 },
  })
  useSettingsStore.setState({ deepgramApiKey: "dg-saved-key-1234" })
  useAudioStore.setState({ sourceLost: false, devices: [], level: { rms: 0, peak: 0 } })
  useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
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
        built_in: true,
      },
      {
        id: 2,
        abbreviation: "WEB",
        title: "World English",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
        built_in: true,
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
  // Sections leave notices on the island, and any warning holds the tour back.
  act(() => island.reset())
})

const open = (section: (typeof SETTINGS_SECTIONS)[number]) =>
  act(() => useSettingsDialogStore.getState().openSettings(section))

const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!
const region = () => dialog().querySelector<HTMLElement>("section[aria-labelledby]")!
/** What a screen reader says after the control's name. */
const descriptionOf = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
    .join(" ")
const nameOf = (el: Element) =>
  el.getAttribute("aria-label") ??
  document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent?.trim()

function button(name: string): HTMLButtonElement {
  const found = [...dialog().querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  )
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

const hasButton = (name: string) => {
  try {
    button(name)
    return true
  } catch {
    return false
  }
}

const NAV = [
  "Microphone",
  "Speech to text",
  "Bible version",
  "Verse detection",
  "Words on screen",
  "Sound background",
  "Remote control",
  "Video feed",
  "Hark Cloud",
  "Service keys",
  "Shortcuts",
  "Help",
]

describe("SettingsDialog", () => {
  it("puts focus back on what opened it when Esc closes it", async () => {
    const opener = document.createElement("button")
    opener.addEventListener("click", () => openSettings("help"))
    document.body.appendChild(opener)
    opener.focus()
    act(() => opener.click())
    expect(dialog().contains(document.activeElement)).toBe(true)

    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
    })
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(useSettingsDialogStore.getState().isOpen).toBe(false)
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it("lists every section in the nav", () => {
    open("audio")
    const names = [...dialog().querySelectorAll("nav button")].map((b) => b.textContent)
    expect(names).toEqual(NAV)
  })

  it.each(NAV)("opens %s from the nav as a region named by its heading", async (name) => {
    open(name === "Microphone" ? "help" : "audio")
    act(() => button(name).click())
    // Some sections load their code when they open.
    await until(() => expect(nameOf(region())).toBe(name))
    expect(region().querySelector("h2")?.textContent).toBe(name)
  })

  it("starts a section at its top, not where the last one was scrolled to", () => {
    open("audio")
    region().scrollTop = 240
    act(() => button("Help").click())
    expect(region().scrollTop).toBe(0)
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

  it("says whether the mic hears anything in a status region that holds every line", async () => {
    useAudioStore.setState({ level: { rms: 0.2, peak: 0.2 } })
    open("audio")
    await act(async () => {})
    const status = dialog()
      .querySelector<HTMLElement>("[role=meter]")!
      .parentElement!.parentElement!.querySelector<HTMLElement>("[role=status]")!
    const [yes, no, failed] = status.querySelectorAll<HTMLElement>("[data-hearing-status]")
    expect(yes.textContent).toBe("Hearing you")
    expect(yes.hidden).toBe(false)
    expect(no.textContent).toBe("Not hearing anything")
    expect(no.hidden).toBe(true)
    expect(failed.hidden).toBe(true)

    // The mic check could not open the mic.
    act(() => useMicCheck.setState({ failed: true }))
    expect(failed.textContent).toBe("Can't open this mic. Trying again.")
    expect(failed.hidden).toBe(false)
    expect(yes.hidden).toBe(true)
    act(() => useMicCheck.setState({ failed: false }))
    expect(failed.hidden).toBe(true)
  })

  it("reads out each finished phrase of a mic test once, not the words still coming in", async () => {
    useTranscriptStore.setState({ segments: [], currentPartial: "" })
    act(() => useMicTest.setState({ open: true, ownsListening: true, from: 0 }))
    open("audio")
    await act(async () => {})
    const live = [...dialog().querySelectorAll<HTMLElement>("[aria-live]")]
    expect(live).toHaveLength(1)
    const said = live[0]
    const card = dialog().querySelector<HTMLElement>("[data-heard-phrase]")!.previousElementSibling!
    expect(card.closest("[aria-live]")).toBeNull()

    const segment = (id: string, text: string) => ({
      id,
      text,
      is_final: true,
      confidence: 1,
      words: [],
      timestamp: 0,
    })
    act(() => useTranscriptStore.setState({ currentPartial: "in the" }))
    expect(card.textContent).toBe("in the")
    expect(said.textContent).toBe("")

    act(() =>
      useTranscriptStore.setState({
        segments: [segment("a", "In the beginning was the Word.")],
        currentPartial: "",
      }),
    )
    act(() => useTranscriptStore.setState({ currentPartial: "and the Word" }))
    expect(card.textContent).toBe("In the beginning was the Word. and the Word")
    expect(said.textContent).toBe("In the beginning was the Word.")

    act(() =>
      useTranscriptStore.setState((s) => ({
        segments: [...s.segments, segment("b", "And the Word was with God.")],
        currentPartial: "",
      })),
    )
    expect(said.textContent).toBe("And the Word was with God.")
    act(() => useMicTest.setState({ open: false, ownsListening: false, from: 0 }))
  })

  it("says listening may still be on after a failed stop and offers the stop again in place of Test mic", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription" ? Promise.reject("IPC bridge closed") : Promise.resolve([]),
    )
    await act(() => transcription.stop())
    open("audio")
    await act(async () => {})

    expect(hasButton("Test mic")).toBe(false)
    expect(region().textContent).toContain(
      "Listening may still be on. Hark couldn't stop it: IPC bridge closed",
    )
    const retry = button("Try stopping again")
    retry.focus()

    invoke.mockImplementation(() => Promise.resolve([]))
    await act(async () => retry.click())
    expect(invoke).toHaveBeenLastCalledWith("stop_transcription", { session: expect.any(Number) })
    expect(button("Test mic")).toBe(retry)
    expect(document.activeElement).toBe(retry)
    expect(region().textContent).not.toContain("Listening may still be on")
  })

  it("offers the stop again when a mic change's stop fails while Test mic is open over the service", async () => {
    await act(() => transcription.start())
    const stopWatch = startMicWatch()
    open("audio")
    await act(async () => {})
    await act(async () => button("Test mic").click())
    expect(useMicTest.getState()).toMatchObject({ open: true, ownsListening: false })
    expect(hasButton("Stop test")).toBe(true)

    // A new mic restarts the service, but its stop fails, so the service does not resume.
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription" ? Promise.reject("IPC bridge closed") : Promise.resolve([]),
    )
    await act(async () => {
      useSettingsStore.getState().setAudioDeviceId("usb-mic")
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(region().textContent).toContain("Listening may still be on")
    // The retry shows at once, not only after Stop test.
    expect(hasButton("Stop test")).toBe(false)
    // Nothing is heard for the test now, so its words card goes with the stop.
    expect(region().textContent).not.toContain("Listening. Say a sentence.")
    const retry = button("Try stopping again")
    // A retry that fails too leaves the test open behind the retry.
    await act(async () => retry.click())
    expect(useMicTest.getState().open).toBe(true)
    expect(region().textContent).toContain("Listening may still be on")
    expect(region().textContent).not.toContain("Listening. Say a sentence.")
    invoke.mockImplementation(() => Promise.resolve([]))
    await act(async () => retry.click())
    expect(region().textContent).not.toContain("Listening may still be on")
    // Nothing listens once the stop goes through, so the test ends with it.
    expect(useMicTest.getState().open).toBe(false)
    expect(hasButton("Stop test")).toBe(false)
    expect(region().textContent).not.toContain("Listening. Say a sentence.")
    expect(button("Test mic")).toBeTruthy()
    stopWatch()
    act(() => useMicTest.setState({ open: false, ownsListening: false, from: 0 }))
    useSettingsStore.getState().setAudioDeviceId(null)
  })

  it("names the threshold and mic boost sliders on their thumbs", async () => {
    open("detection")
    const [threshold] = dialog().querySelectorAll("[role=slider]")
    expect(nameOf(threshold)).toBe("How sure Hark must be that it heard a verse or hymn")
    // The threshold also decides whether a heard hymn goes live or joins the schedule.
    expect(dialog().textContent).toContain(
      "Raise it if Hark adds or shows verses or hymns nobody mentioned.",
    )
    expect(threshold.getAttribute("aria-valuemin")).toBe("80")
    expect(threshold.getAttribute("aria-valuemax")).toBe("100")
    open("audio")
    await act(async () => {})
    const [boost] = dialog().querySelectorAll("[role=slider]")
    expect(nameOf(boost)).toBe("Mic boost")
  })

  it("says the speech choices wait for the next start only while Hark is listening", () => {
    open("speech")
    const note = "Applies the next time Hark starts listening."
    expect(dialog().textContent).not.toContain(note)
    act(() => useTranscriptStore.setState({ isTranscribing: true }))
    expect(dialog().textContent?.split(note).length).toBe(3)
  })

  it("says a saved Deepgram key is saved, not connected, on the speech page", () => {
    open("speech")
    expect(dialog().textContent).toContain("Key saved")
    expect(dialog().textContent).not.toContain("Key connected")
  })

  it("keeps Add a key out of the speech choices, where Shift+Tab would stick", () => {
    act(() => useSettingsStore.setState({ deepgramApiKey: null }))
    open("speech")
    expect(button("Add a key").closest('[role="radiogroup"]')).toBeNull()
    act(() => button("Add a key").click())
    expect(dialog().querySelector('[data-key-service="deepgram"]')).not.toBeNull()
  })

  it("switches the Bible in use", async () => {
    open("bible")
    await act(async () => button("Use WEB").click())
    expect(invoke).toHaveBeenCalledWith("set_active_translation", { translationId: 2 })
  })

  /** The pad settings sit in a row that starts shut. */
  const openPads = () =>
    act(() =>
      [...dialog().querySelectorAll("button")]
        .find((b) => b.textContent?.startsWith("Control pads"))!
        .click(),
    )

  it("shows the phone address and the ports the servers got", () => {
    useSettingsStore.setState({ remoteControl: true, oscControl: true })
    useRemoteStore.setState({
      servers: {
        ...SERVERS_OFF,
        running: true,
        httpPort: 51234,
        oscPort: 51235,
        ip: "192.168.1.20",
        phoneUrl: "http://192.168.1.20:51234/#key=abc",
        qrSvg: "<svg/>",
      },
    })
    open("remote")
    expect(dialog().textContent).toContain("192.168.1.20:51234")
    expect(dialog().textContent).toContain("Turns off when Hark closes.")
    openPads()
    expect(dialog().textContent).toContain("192.168.1.20 · port 51235")
  })

  it("gives control pads their own switch that says they use no key", () => {
    useSettingsStore.setState({ remoteControl: false, oscControl: false })
    useRemoteStore.setState({ servers: { ...SERVERS_OFF, ip: "192.168.1.20" } })
    open("remote")
    openPads()
    expect(dialog().textContent).toContain(
      "Control pads use no key. While this is on, anything on this network can send Hark commands, not only your pad.",
    )
    expect(dialog().textContent).not.toContain("port")
    act(() => document.getElementById("osc-control")!.click())
    expect(useSettingsStore.getState()).toMatchObject({ oscControl: true, remoteControl: false })

    act(() =>
      useRemoteStore.setState({ servers: { ...SERVERS_OFF, ip: "192.168.1.20", oscPort: 8000 } }),
    )
    expect(dialog().textContent).toContain("192.168.1.20 · port 8000")
    expect(dialog().textContent).toContain("Off. Phones and tablets can't control Hark.")
  })

  it("says a remote Confidence command covers hymns too", () => {
    open("remote")
    openPads()
    expect(dialog().textContent).toContain(
      "Change how sure Hark must be that it heard a verse or hymn.",
    )
  })

  it("reads the control pad warning with its switch", () => {
    open("remote")
    openPads()
    expect(descriptionOf(document.getElementById("osc-control")!)).toContain(
      "anything on this network can send Hark commands",
    )
  })

  it("names hymns in the automatic switch and warns with it, since a heard hymn goes live too", () => {
    open("detection")
    const auto = document.getElementById("auto-take")!
    expect(document.querySelector("label[for=auto-take]")?.textContent).toBe(
      "Show heard verses and hymns on screen automatically",
    )
    expect(descriptionOf(auto)).toBe(
      "When on, heard verses and hymns go on the room's screens without your approval.",
    )
    expect(document.querySelector("label[for=add-heard]")?.textContent).toBe(
      "Add heard verses and hymns to the schedule",
    )
  })

  it("says the video feed is off and why when it fails to start", async () => {
    useNdiFeeds.setState({ audience: NDI_FEED_OFF })
    invoke.mockImplementation((cmd: string) =>
      cmd === "start_ndi" ? Promise.reject("NDI runtime not found") : Promise.resolve(),
    )
    useNdiStore.getState().setOutput("audience", { enabled: true })
    open("ndi")
    expect(dialog().textContent).toContain("Starting the feed…")

    await act(() => applyNdiOutput("audience"))
    expect(dialog().textContent).toContain("Video feed is off")
    expect(dialog().textContent).not.toContain("Video feed is on")
    expect(dialog().textContent).toContain("The feed didn't start: NDI runtime not found")
    // The status dot turns amber on a failed start, as the NDI page's does.
    const dot = dialog().querySelector('[role="status"] > span[aria-hidden]')!
    expect(dot.className).toContain("bg-warning")
    // The switch went off with it, so Screens says the same.
    expect(useNdiStore.getState().audience.enabled).toBe(false)

    // Once the backend has started it, it says so.
    invoke.mockImplementation(() => Promise.resolve())
    act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
    await act(() => applyNdiOutput("audience"))
    expect(dialog().textContent).toContain("Video feed is on")
    act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
    await act(() => applyNdiOutput("audience"))
    expect(dialog().textContent).toContain("Video feed is off")
  })

  it("keeps the picture settings locked while a feed whose stop failed is still on", async () => {
    useNdiFeeds.setState({ audience: NDI_FEED_OFF })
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
    useNdiStore.getState().setOutput("audience", { enabled: true })
    open("ndi")
    await act(() => applyNdiOutput("audience"))
    const size = () => document.getElementById("feed-size") as HTMLButtonElement
    expect(size().disabled).toBe(true)

    act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
    await act(() => applyNdiOutput("audience"))
    expect(dialog().textContent).toContain("Video feed is on")
    expect(dialog().textContent).toContain("The feed didn't stop: NDI runtime busy")
    expect(size().disabled).toBe(true)
    // The switch in Screens already reads off, so it does not say to turn it off there.
    expect(dialog().textContent).toContain(
      "These settings lock while the feed is on. The feed is still running, so stop it again.",
    )
    expect(dialog().textContent).not.toContain("turn the feed off in Screens")
    expect(dialog().textContent).not.toContain("Turn the feed off or on in Screens.")

    // The retry stays where it is while its stop runs, so focus stays on it.
    let fail: (e: string) => void = () => {}
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "stop_ndi") return new Promise((_, reject) => (fail = reject))
      if (cmd === "get_ndi_status") return Promise.resolve({ active: true })
      return Promise.resolve()
    })
    const retry = button("Try stopping again")!
    retry.focus()
    await act(async () => {
      retry.click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(button("Try stopping again")).toBe(retry)
    expect(document.activeElement).toBe(retry)
    expect(retry.getAttribute("aria-disabled")).toBe("true")
    expect(dialog().textContent).toContain("Video feed is stopping")
    expect(dialog().textContent).toContain("These settings stay locked until the feed has stopped.")
    // A second click while it runs sends nothing more.
    act(() => retry.click())
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "stop_ndi")).toHaveLength(2)

    // It fails again, and the same button offers another try.
    await act(async () => {
      fail("NDI runtime busy")
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(button("Try stopping again")).toBe(retry)
    expect(document.activeElement).toBe(retry)
    expect(retry.getAttribute("aria-disabled")).toBe("false")
    expect(dialog().textContent).toContain("Video feed is on")

    // Trying again stops it, and the settings unlock.
    invoke.mockImplementation(() => Promise.resolve())
    await act(async () => {
      retry.click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(invoke).toHaveBeenLastCalledWith("stop_ndi", expect.anything())
    expect(dialog().textContent).toContain("Video feed is off")
    expect(size().disabled).toBe(false)
    // The retry is gone, so focus moves on to Open Screens, and the change is read out.
    expect(hasButton("Try stopping again")).toBe(false)
    expect(document.activeElement).toBe(button("Open Screens"))
    expect(
      [...dialog().querySelectorAll('[role="status"]')].some(
        (s) => s.textContent === "Video feed is off",
      ),
    ).toBe(true)
  })

  it("says the same thing about the feed in its header and its lock note", async () => {
    useNdiFeeds.setState({ audience: NDI_FEED_OFF })
    invoke.mockImplementation((cmd: string) =>
      cmd === "start_ndi" ? Promise.reject("NDI runtime not found") : Promise.resolve(),
    )
    useNdiStore.getState().setOutput("audience", { enabled: true })
    open("ndi")
    await act(() => applyNdiOutput("audience"))

    // The start failed, so the feed is off and so is its switch.
    expect(dialog().textContent).toContain("Video feed is off")
    expect(dialog().textContent).not.toContain("while the feed is on")
    expect(dialog().textContent).not.toContain("These settings lock while the feed is switched on")
    expect(dialog().textContent).toContain("Next, turn the feed on in Screens.")
    act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
    expect(dialog().textContent).toContain(
      "These settings lock while the feed is switched on in Screens. To change them, switch it off there.",
    )

    // While an Off's stop is out, both say it is stopping.
    let finishStop: () => void = () => {}
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_ndi" ? new Promise<void>((r) => (finishStop = r)) : Promise.resolve(),
    )
    act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
    const off = applyNdiOutput("audience")
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(dialog().textContent).toContain("Video feed is stopping")
    expect(dialog().textContent).toContain("These settings stay locked until the feed has stopped.")
    finishStop()
    await act(() => off)
    expect(dialog().textContent).toContain("Video feed is off")
  })

  it("closes and opens Screens on the video feed tab", () => {
    open("ndi")
    act(() => button("Open Screens").click())
    expect(useSettingsDialogStore.getState().isOpen).toBe(false)
    expect(useUiStore.getState().screens).toBe("ndi")
    act(() => useUiStore.getState().closeScreens())
  })
})

describe("Words on screen", () => {
  it("turns Keep words large off and says words shrink before they move on", () => {
    useSettingsStore.setState({ keepWordsLarge: true })
    open("words")
    const toggle = document.getElementById("keep-words-large")!
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    expect(dialog().textContent).toContain("Words stay at their theme's size.")
    act(() => toggle.click())
    expect(useSettingsStore.getState().keepWordsLarge).toBe(false)
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(dialog().textContent).toContain("down to three quarters of their size")
  })
})

describe("Word size", () => {
  afterEach(() => useSettingsStore.setState({ wordSize: 100 }))

  const thumb = () => dialog().querySelector<HTMLElement>("[role=slider]")!
  const key = (k: string) =>
    act(() => {
      thumb().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }))
    })

  it("starts at the theme's size and makes words bigger a step at a time", () => {
    useSettingsStore.setState({ wordSize: 100 })
    open("words")
    expect(nameOf(thumb())).toBe("Word size")
    expect(thumb().getAttribute("aria-valuenow")).toBe("100")
    expect(thumb().getAttribute("aria-valuemax")).toBe("200")
    expect(dialog().textContent).toContain("100%")
    expect(dialog().textContent).toContain("Bigger words split into more slides.")

    key("ArrowRight")
    expect(useSettingsStore.getState().wordSize).toBe(110)
    expect(dialog().textContent).toContain("110%")
    key("End")
    expect(useSettingsStore.getState().wordSize).toBe(200)
    key("Home")
    expect(useSettingsStore.getState().wordSize).toBe(100)
  })

  it("shows a Word size set somewhere else", () => {
    open("words")
    act(() => useSettingsStore.getState().setWordSize(160))
    expect(thumb().getAttribute("aria-valuenow")).toBe("160")
    expect(dialog().textContent).toContain("160%")
  })
})

describe("Help", () => {
  it("holds the tour back while the island has a problem, and says why", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    open("help")
    expect(button("Start tour").disabled).toBe(true)
    expect(dialog().textContent).toContain(
      "The tour can start once the problem on the island is fixed.",
    )
    act(() => island.setScreenLost(null))
    expect(button("Start tour").disabled).toBe(false)
  })
})

describe("Service keys", () => {
  const field = () => dialog().querySelector<HTMLInputElement>('[data-key-service="deepgram"]')!
  const checks = () => invoke.mock.calls.filter(([cmd]) => cmd === "check_service_key")

  /** Types into a React-controlled input. */
  function type(input: HTMLInputElement, text: string) {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    act(() => {
      set.call(input, text)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  function paste(input: HTMLInputElement, text: string) {
    const event = new Event("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } })
    act(() => input.dispatchEvent(event))
  }

  function escape(target: HTMLElement) {
    act(() =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
  }

  /** A clipboard whose reads finish when the test says so. */
  function slowClipboard() {
    const reads: ((text: string) => void)[] = []
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: () => new Promise<string>((done) => reads.push(done)) },
    })
    return reads
  }

  const verdict = (answer: string) =>
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "check_service_key" ? answer : undefined),
    )

  it("marks Service keys when a new key was rejected and offers to paste another", () => {
    useServiceKeys.setState({ deepgram: { status: "rejected", draft: "bad", request: 0 } })
    open("api-keys")
    const marker = [...dialog().querySelectorAll("nav .sr-only")].map((e) => e.textContent)
    expect(marker).toEqual([", a new key was rejected"])
    expect(dialog().textContent).toContain("New key rejected. Your current key is still saved.")
    expect(button("Paste new key")).toBeTruthy()
  })

  it("never shows a saved key in full", () => {
    open("api-keys")
    expect(field().value).not.toContain("dg-saved")
    expect(field().value.endsWith("1234")).toBe(true)
  })

  it("asks before removing the saved key, then shows the empty field", () => {
    open("api-keys")
    act(() => button("Remove key").click())
    // One click only asks. Keep key sits where Remove key was and takes focus.
    expect(useSettingsStore.getState().deepgramApiKey).toBe("dg-saved-key-1234")
    expect(dialog().textContent).toContain("Remove this key?")
    expect(document.activeElement).toBe(button("Keep key"))
    act(() => button("Keep key").click())
    expect(useSettingsStore.getState().deepgramApiKey).toBe("dg-saved-key-1234")
    expect(hasButton("Remove key")).toBe(true)

    act(() => button("Remove key").click())
    act(() => button("Remove").click())
    expect(useSettingsStore.getState().deepgramApiKey).toBeNull()
    expect(field().value).toBe("")
    expect(field().readOnly).toBe(false)
    expect(dialog().textContent).toContain("No key yet?")
    expect(hasButton("Replace key")).toBe(false)
  })

  it("keeps a new key masked when the field is focused, and masks it again once accepted", async () => {
    verdict("ok")
    open("api-keys")
    act(() => button("Replace key").click())
    act(() => field().focus())
    type(field(), "dg-new-key-5678")
    expect(field().type).toBe("password")
    act(() => button("Show key").click())
    expect(field().type).toBe("text")
    expect(field().value).toBe("dg-new-key-5678")
    await act(async () => button("Check key").click())
    expect(useSettingsStore.getState().deepgramApiKey).toBe("dg-new-key-5678")
    expect(field().value).not.toContain("dg-new")
    expect(field().value.endsWith("5678")).toBe(true)
    expect(button("Show key")).toBeTruthy()
  })

  it("cancels the edit on Esc in the key field and leaves Settings open", () => {
    open("api-keys")
    act(() => button("Replace key").click())
    type(field(), "half a key")
    escape(field())
    expect(useSettingsDialogStore.getState().isOpen).toBe(true)
    expect(useServiceKeys.getState().deepgram.status).toBe("idle")
    expect(field().value.endsWith("1234")).toBe(true)
    // With nothing being edited, Esc closes Settings as usual.
    escape(field())
    expect(useSettingsDialogStore.getState().isOpen).toBe(false)
  })

  it("drops a half-typed key when Settings closes, wherever focus was", () => {
    open("api-keys")
    act(() => button("Replace key").click())
    type(field(), "half a key")
    act(() => useSettingsDialogStore.getState().closeSettings())
    expect(useServiceKeys.getState().deepgram).toMatchObject({ status: "idle", draft: "" })
  })

  it("lets a key already being checked finish after Settings closes", async () => {
    let answer: (verdict: string) => void = () => {}
    invoke.mockImplementation((cmd: string) =>
      cmd === "check_service_key"
        ? new Promise<string>((done) => (answer = done))
        : Promise.resolve(undefined),
    )
    open("api-keys")
    act(() => button("Replace key").click())
    type(field(), "dg-new-key-5678")
    act(() => button("Check key").click())
    act(() => useSettingsDialogStore.getState().closeSettings())
    await act(async () => answer("ok"))
    expect(useSettingsStore.getState().deepgramApiKey).toBe("dg-new-key-5678")
  })

  it("ignores a paste on the saved key and checks one pasted into a new key", async () => {
    verdict("rejected")
    open("api-keys")
    paste(field(), "dg-pasted-9999")
    expect(checks()).toEqual([])
    act(() => button("Replace key").click())
    await act(async () => paste(field(), "dg-pasted-9999"))
    expect(checks()).toEqual([
      ["check_service_key", { service: "deepgram", key: "dg-pasted-9999" }],
    ])
  })

  it("drops a clipboard read that finishes after Keep current key", async () => {
    const reads = slowClipboard()
    useServiceKeys.setState({ deepgram: { status: "rejected", draft: "bad", request: 0 } })
    open("api-keys")
    act(() => button("Paste new key").click())
    act(() => button("Keep current key").click())
    await act(async () => reads[0]("dg-late-0000"))
    expect(useServiceKeys.getState().deepgram).toMatchObject({ status: "idle", draft: "" })
    expect(checks()).toEqual([])
  })

  it("uses only the latest of two clipboard reads", async () => {
    const reads = slowClipboard()
    verdict("rejected")
    useServiceKeys.setState({ deepgram: { status: "rejected", draft: "bad", request: 0 } })
    open("api-keys")
    act(() => button("Paste new key").click())
    act(() => button("Paste new key").click())
    await act(async () => reads[1]("dg-second-2222"))
    await act(async () => reads[0]("dg-first-1111"))
    expect(checks()).toEqual([
      ["check_service_key", { service: "deepgram", key: "dg-second-2222" }],
    ])
  })

  it("explains a service error apart from no answer", async () => {
    open("api-keys")
    act(() => button("Replace key").click())
    type(field(), "dg-new-key-5678")
    verdict("error")
    await act(async () => button("Check key").click())
    expect(dialog().textContent).toContain(
      "The key wasn't checked, so nothing was saved. Try again in a minute.",
    )
    expect(useSettingsStore.getState().deepgramApiKey).toBe("dg-saved-key-1234")
    verdict("unreachable")
    await act(async () => button("Check key").click())
    expect(dialog().textContent).toContain(
      "Couldn't reach Deepgram. Check the internet connection.",
    )
    // A rejected invoke is Hark's own failure, so it never says the service is down.
    invoke.mockImplementation(() => Promise.reject(new Error("command failed")))
    await act(async () => button("Check key").click())
    expect(dialog().textContent).not.toContain("Couldn't reach Deepgram")
    expect(dialog().textContent).toContain("The key wasn't checked")
  })
})
