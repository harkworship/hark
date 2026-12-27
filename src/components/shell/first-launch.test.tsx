// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, starts, handlers, emit, heard, listening, live, model } = vi.hoisted(() => {
  const handlers = new Map<string, (e: { payload: unknown }) => void>()
  /** The running transcription session, filled in once the engine is imported. */
  const live = { session: () => 0 }
  /**
   * A backend event, as the transcription engine hears it: tagged with the
   * session it came from, the running one unless the test says otherwise.
   */
  const emit = (event: string, data: unknown = null, session?: number | null) =>
    handlers.get(event)?.({
      payload: { session: session === undefined ? live.session() : session, data },
    })
  /** A level the running session's own capture measured. */
  const heard = () => emit("audio_level", { rms: 0.1, peak: 0.2 })
  /** The speech service connects and the mic sends a level, so Hark is listening. */
  const listening = () => {
    emit("stt_connected")
    heard()
  }
  // What start_transcription answers. By default Hark is listening by the
  // time the command returns. Each test can make it fail or wait.
  const starts = {
    next: (): Promise<unknown> => {
      listening()
      return Promise.resolve(null)
    },
  }
  /** What the speech model commands answer. By default it is here and fast enough. */
  const model = {
    status: { ready: true, removable: true, downloading: false, bytes: 874_188_075, partial: 0 },
    check: { verdict: "good", phraseSeconds: 1.2 } as {
      verdict: string
      phraseSeconds: number | null
    },
    /** Set to make the speed check fail with this reason. */
    checkError: null as string | null,
    download: (): Promise<unknown> => Promise.resolve({ ...model.status, ready: true }),
  }
  const invoke = vi.fn((cmd: string) =>
    cmd === "start_transcription"
      ? starts.next()
      : cmd === "whisper_model_status"
        ? Promise.resolve(model.status)
        : cmd === "check_whisper_speed"
          ? model.checkError === null
            ? Promise.resolve(model.check)
            : Promise.reject(model.checkError)
          : cmd === "download_whisper_model"
            ? model.download()
            : Promise.resolve([]),
  )
  return { invoke, starts, handlers, emit, heard, listening, live, model }
})
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  }),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { handleReadingAdvance, startDetectionEvents } from "@/engine/detection"
import { island, SETTLE_MS } from "@/engine/island"
import { showTopHeard } from "@/engine/heard-today"
import { startKeymap } from "@/engine/keymap"
import { startMicWatch, useMicCheck } from "@/engine/mic"
import { resetSermonState, sermon, startSermonLoop } from "@/engine/sermon"
import { startTranscriptionEvents, transcription } from "@/engine/transcription"
import {
  CONNECT_WAIT_MS,
  WHISPER_WAIT_MS,
  practicing,
  setup,
  setupShowing,
  tourOffer,
  useSetup,
} from "@/engine/first-launch"
import { useServiceKeys } from "@/lib/service-keys"
import { speechModel, useSpeechModel } from "@/lib/speech-model"
import { useSetupCovers } from "@/engine/setup-covers"
import { tour, useTour } from "@/engine/tour"
import { useAudioStore } from "@/stores/audio-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useCloudStore } from "@/stores/cloud-store"
import { useBibleStore } from "@/stores/bible-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongStore } from "@/stores/song-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { DetectionResult, VerseRenderData } from "@/types"
import { FirstLaunch } from "./first-launch"

live.session = transcription.session

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stopEvents: () => void

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  setup.reset()
  speechModel.reset()
  model.status = {
    ready: true,
    removable: true,
    downloading: false,
    bytes: 874_188_075,
    partial: 0,
  }
  model.check = { verdict: "good", phraseSeconds: 1.2 }
  model.checkError = null
  model.download = () => Promise.resolve({ ...model.status, ready: true })
  useSpeechModel.setState({ status: model.status })
  island.reset()
  useSettingsStore.setState({ autoTake: false })
  invoke.mockClear()
  stopEvents = startTranscriptionEvents()
  starts.next = () => {
    listening()
    return Promise.resolve(null)
  }
  useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
  useAudioStore.setState({ sourceLost: false, listed: false })
  useMicCheck.setState({ failed: false })
  useSettingsStore.setState({
    setupDone: false,
    tourOffered: false,
    deepgramApiKey: null,
    audioDeviceId: null,
    sttProvider: "whisper",
  })
  useDetectionStore.setState({ detections: [], heardAt: {} })
  useBibleStore.setState({ selectedVerse: null })
  useTranscriptStore.setState({ segments: [], currentPartial: "" })
  useBroadcastStore.setState({
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<FirstLaunch />))
})

afterEach(() => {
  act(() => tour.end())
  act(() => root.unmount())
  host.remove()
  stopEvents()
  vi.useRealTimers()
})

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const radio = (id: string) => host.querySelector<HTMLElement>(`#${id}`)
const setupCard = () => host.querySelector('[data-slot="first-launch"]')
const setupStatus = () => host.querySelector('[data-slot="setup-error"][role="status"]')
const offerCard = () => host.querySelector('[data-slot="tour-offer"]')
const heading = () => host.querySelector("[data-setup-heading]")
const startCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === "start_transcription")
const stopped = () => invoke.mock.calls.some(([cmd]) => cmd === "stop_transcription")

function toMic() {
  act(() => button("Set up Hark")!.click())
}
function toSpeech() {
  toMic()
  act(() => button("Use this mic")!.click())
}
/** On to Keys, past Bibles and songs. */
function toKeys() {
  toSpeech()
  act(() => button("Continue")!.click())
  act(() => button("Continue")!.click())
}
/** Through the steps with speech on this computer, then Try it starts listening. */
async function toTry() {
  toKeys()
  await act(async () => button("Continue")!.click())
}

/** Nothing about it on the island: setup says it, once. */
function islandQuiet() {
  expect(island.get().errors).toEqual([])
  expect(island.get().notice).toBeNull()
  expect(island.get().problem).toBeNull()
}

function detection(ref: string, text = "For God so loved the world"): DetectionResult {
  return {
    verse_ref: ref,
    verse_text: text,
    book_name: "John",
    book_number: 43,
    chapter: 3,
    verse: 16,
    confidence: 0.9,
    source: "direct",
    auto_queued: false,
    transcript_snippet: "",
    is_chapter_only: false,
    translation_id: 1,
  } as DetectionResult
}

describe("first launch setup", () => {
  it("opens on the welcome, over everything", () => {
    expect(setupShowing()).toBe(true)
    const card = setupCard()!
    expect(card.getAttribute("role")).toBe("dialog")
    expect(card.getAttribute("aria-modal")).toBe("true")
    expect(heading()?.textContent).toBe("Welcome to Hark")
    expect(card.textContent).toContain("Hark listens to the sermon")
    for (const t of ["It listens", "It finds the verse", "You show it"]) {
      expect(card.textContent).toContain(t)
    }
    expect(card.textContent).toContain("Takes about two minutes.")
    expect(button("Set up Hark")).toBeDefined()
    expect(button("Take the tour first")).toBeDefined()
    // The brand mark leads the welcome, so only the steps repeat it in a header.
    expect(card.textContent).not.toContain("Get Hark ready")
  })

  it("asks the dashboard to put what is behind it out of reach", () => {
    function Probe() {
      return <i data-covers={String(useSetupCovers())} />
    }
    const probe = document.body.appendChild(document.createElement("div"))
    const r = createRoot(probe)
    try {
      act(() => r.render(<Probe />))
      expect(probe.querySelector("i")?.dataset.covers).toBe("true")
      act(() => button("Skip setup for now")!.click())
      expect(probe.querySelector("i")?.dataset.covers).toBe("false")
    } finally {
      act(() => r.unmount())
      probe.remove()
    }
  })

  it("doesn't show once setup is done", () => {
    act(() => useSettingsStore.setState({ setupDone: true }))
    expect(setupCard()).toBeNull()
    expect(offerCard()).toBeNull()
  })

  it("puts itself away for now with Skip setup for now", () => {
    act(() => button("Skip setup for now")!.click())
    expect(setupCard()).toBeNull()
    expect(setupShowing()).toBe(false)
    // Only for now: setup still isn't done, so it shows when Hark next starts.
    expect(useSettingsStore.getState().setupDone).toBe(false)
  })

  it("skips from any step", () => {
    toSpeech()
    act(() => button("Skip setup for now")!.click())
    expect(setupCard()).toBeNull()
  })

  it("goes from the welcome to step 1, with the mic list and level bar", () => {
    toMic()
    expect(heading()?.textContent).toBe("Which mic should Hark listen to?")
    expect(host.textContent).toContain("Step 1 of 5")
    expect(host.querySelector('[role="radiogroup"]')).not.toBeNull()
    expect(radio("mic-__default__")?.getAttribute("aria-checked")).toBe("true")
    expect(host.querySelector('[role="meter"]')).not.toBeNull()
    expect(host.textContent).toContain("Mic not listed? Check it is plugged in and turned on.")
    // The level bar's mic check runs while this step shows.
    expect(useSetup.getState().choosingMic).toBe(true)
  })

  it("lists the mics and saves the one picked", () => {
    useAudioStore.setState({
      devices: [
        { id: "usb-1", name: "Desk mic", sample_rate: 48000, channels: 1, is_default: false },
      ],
    })
    toMic()
    expect(host.textContent).toContain("Desk mic")
    act(() => radio("mic-usb-1")!.click())
    expect(useSettingsStore.getState().audioDeviceId).toBe("usb-1")
    // The card names the mic that was chosen.
    expect(host.querySelector('[data-slot="first-launch-card"]')?.textContent).toContain(
      "Mono · 48 kHz",
    )
    useAudioStore.setState({ devices: [] })
  })

  it("says on the mic step when the mics can't be listed", async () => {
    toMic()
    const usual = invoke.getMockImplementation()!
    invoke.mockImplementation((c: string) =>
      c === "get_audio_devices" ? Promise.reject("the audio system is not running") : usual(c),
    )
    try {
      await act(async () => button("Look again")!.click())
    } finally {
      invoke.mockImplementation(usual)
    }
    expect(host.textContent).toContain("Hark couldn't list the mics")
    expect(host.textContent).toContain("the audio system is not running")
    islandQuiet()
    await act(async () => button("Look again")!.click())
    expect(host.textContent).not.toContain("Hark couldn't list the mics")
  })

  it("says on the island a mic list failure that lands after the mic step", async () => {
    toMic()
    const usual = invoke.getMockImplementation()!
    let fail!: (why: string) => void
    invoke.mockImplementation((c: string) =>
      c === "get_audio_devices" ? new Promise((_, reject) => (fail = reject)) : usual(c),
    )
    try {
      await act(async () => button("Look again")!.click())
      act(() => button("Use this mic")!.click())
      await act(async () => fail("the audio system is not running"))
    } finally {
      invoke.mockImplementation(usual)
    }
    await act(async () => button("Skip setup for now")!.click())
    expect(JSON.stringify(island.get())).toContain("Hark couldn't list the mics")
  })

  it("says the saved mic is gone when the list comes back empty", () => {
    act(() => useSettingsStore.setState({ audioDeviceId: "usb-1" }))
    act(() => useAudioStore.getState().setDevices([]))
    toMic()
    const card = host.querySelector('[data-slot="first-launch-card"]')!
    expect(card.textContent).toContain("usb-1")
    expect(card.textContent).toContain("Not found")
    expect(button("Use this mic")!.disabled).toBe(true)
    act(() => useSettingsStore.setState({ audioDeviceId: null }))
  })

  it("holds Use this mic when no microphones were found or the chosen mic won't open", () => {
    toMic()
    act(() => useAudioStore.getState().setDevices([]))
    expect(button("Use this mic")!.disabled).toBe(true)
    expect(host.textContent).toContain("No microphone found")

    act(() =>
      useAudioStore
        .getState()
        .setDevices([
          { id: "usb-1", name: "Desk mic", sample_rate: 48000, channels: 1, is_default: true },
        ]),
    )
    expect(button("Use this mic")!.disabled).toBe(false)

    act(() => useMicCheck.setState({ failed: true }))
    expect(button("Use this mic")!.disabled).toBe(true)
  })

  it("looks for mics again", () => {
    toMic()
    invoke.mockClear()
    act(() => button("Look again")!.click())
    expect(invoke.mock.calls.length).toBeGreaterThan(0)
  })

  it("goes through the steps in order and back", async () => {
    toMic()
    expect(useSetup.getState().stage).toBe("mic")
    act(() => button("Use this mic")!.click())
    expect(useSetup.getState().stage).toBe("speech")
    expect(heading()?.textContent).toBe("How should Hark hear the sermon?")
    expect(useSetup.getState().choosingMic).toBe(false)
    act(() => button("Continue")!.click())
    expect(useSetup.getState().stage).toBe("library")
    expect(heading()?.textContent).toBe("Your Bibles and hymnals")
    act(() => button("Continue")!.click())
    expect(useSetup.getState().stage).toBe("keys")
    expect(heading()?.textContent).toBe("Learn the keys")
    await act(async () => button("Continue")!.click())
    expect(useSetup.getState().stage).toBe("try")
    expect(heading()?.textContent).toBe("Try it. Say a verse out loud.")
    for (const back of ["keys", "library", "speech"]) {
      act(() => button("Back")!.click())
      expect(useSetup.getState().stage).toBe(back)
    }
    act(() => button("Back")!.click())
    expect(useSetup.getState().stage).toBe("mic")
    expect(useSetup.getState().choosingMic).toBe(true)
  })

  it("marks the steps before the current one done on the step bar", async () => {
    const bar = () => host.querySelector('ol[aria-label="Setup steps"]')
    const done = () =>
      [...(bar()?.querySelectorAll("li") ?? [])].filter((li) => li.textContent?.endsWith(", done"))
        .length
    // The welcome has no step bar.
    expect(bar()).toBeNull()
    toMic()
    expect(done()).toBe(0)
    expect(bar()!.querySelector('[data-step="1"]')?.getAttribute("aria-current")).toBe("step")
    expect(bar()!.textContent).toBe("MicrophoneHearingBibles and songsKeysTry it")
    act(() => button("Use this mic")!.click())
    expect(done()).toBe(1)
    act(() => button("Continue")!.click())
    act(() => button("Continue")!.click())
    expect(done()).toBe(3)
    expect(bar()!.querySelector('[data-step="4"]')?.getAttribute("aria-current")).toBe("step")
    act(() => button("Back")!.click())
    expect(done()).toBe(2)
  })

  it("moves focus to each step's heading", async () => {
    expect(document.activeElement).toBe(heading())
    toMic()
    expect(document.activeElement).toBe(heading())
    expect(document.activeElement?.textContent).toBe("Which mic should Hark listen to?")
    act(() => button("Use this mic")!.click())
    expect(document.activeElement?.textContent).toBe("How should Hark hear the sermon?")
    act(() => button("Continue")!.click())
    expect(document.activeElement?.textContent).toBe("Your Bibles and hymnals")
    act(() => button("Continue")!.click())
    expect(document.activeElement?.textContent).toBe("Learn the keys")
    await act(async () => button("Continue")!.click())
    expect(document.activeElement?.textContent).toBe("Try it. Say a verse out loud.")
  })

  it("keeps the app's shortcuts quiet while it shows", () => {
    const verse = { reference: "John 3:16", segments: [] }
    useBroadcastStore.setState({ preview: verse, program: null })
    const stop = startKeymap()
    try {
      act(() => {
        heading()!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: " ",
            code: "Space",
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      expect(useBroadcastStore.getState().program).toBeNull()
    } finally {
      stop()
    }
  })

  describe("step 2", () => {
    it("starts on this computer with no key, and on Deepgram with one", () => {
      toSpeech()
      expect(radio("speech-whisper")?.getAttribute("aria-checked")).toBe("true")
      expect(host.textContent).toContain("No key needed")
      expect(host.textContent).toContain("Works offline")
      expect(button("Continue")!.disabled).toBe(false)
      act(() => setup.reset())
      act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
      toSpeech()
      expect(radio("speech-deepgram")?.getAttribute("aria-checked")).toBe("true")
      expect(button("Continue")!.disabled).toBe(false)
    })

    it("asks for a key on Deepgram, and says what to do without one", () => {
      toSpeech()
      act(() => radio("speech-deepgram")!.click())
      expect(host.textContent).toContain("Most accurate")
      expect(host.textContent).toContain("console.deepgram.com")
      const cont = button("Paste a key to continue")!
      expect(cont.disabled).toBe(true)
      expect(button("Continue")).toBeUndefined()
      invoke.mockClear()
      act(() => button("Open Deepgram")!.click())
      expect(invoke).toHaveBeenCalledWith("open_key_page", { service: "deepgram" })
    })

    it("disables Continue and says why when the key was rejected", () => {
      toSpeech()
      act(() => radio("speech-deepgram")!.click())
      act(() =>
        useServiceKeys.setState({
          deepgram: { status: "rejected", draft: "bad", request: 1 },
        }),
      )
      const cont = button("Paste a working key to continue")!
      expect(cont.disabled).toBe(true)
      expect(button("Continue")).toBeUndefined()
      act(() => useServiceKeys.setState({ deepgram: { status: "idle", draft: "", request: 0 } }))
    })

    const verdict = () => host.querySelector('[data-slot="setup-verdict"] h3')?.textContent

    /** The model isn't on this computer yet. */
    function noModel() {
      model.status = { ...model.status, ready: false }
      useSpeechModel.setState({ status: model.status })
    }
    const flush = () => act(async () => Promise.resolve())
    const progress = (received: number, stage = "download") =>
      act(() =>
        handlers.get("whisper_download")?.({
          payload: { received, total: model.status.bytes, stage },
        }),
      )

    it("checks the speed, then downloads the model before Continue", async () => {
      noModel()
      let finish!: (status: unknown) => void
      model.download = () => new Promise((r) => (finish = r))
      toSpeech()
      await flush()
      expect(invoke).toHaveBeenCalledWith("check_whisper_speed")
      expect(host.textContent).toContain(
        "This computer is fast enough. Words show up about 1.2 seconds after each phrase.",
      )
      expect(button("Download the speech model to continue")!.disabled).toBe(true)

      await act(async () => button("Download speech model (874 MB)")!.click())
      progress(312_000_000)
      expect(host.textContent).toContain("Downloading 312 MB of 874 MB")
      expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("36")
      progress(874_188_075, "check")
      expect(host.textContent).toContain("Checking the download…")
      expect(button("Cancel")!.disabled).toBe(true)

      await act(async () => finish({ ...model.status, ready: true }))
      expect(host.textContent).toContain("Speech model downloaded")
      expect(island.get().notice?.title).toBe("Speech on this computer is ready")
      act(() => button("Continue")!.click())
      expect(useSettingsStore.getState().sttProvider).toBe("whisper")
      expect(useSetup.getState().stage).toBe("library")
    })

    it("says the model keeps downloading only while it does, and only when it is wanted", async () => {
      noModel()
      let finish!: (status: unknown) => void
      model.download = () => new Promise((r) => (finish = r))
      const said = () => host.textContent!.includes("keeps downloading while you carry on")
      toSpeech()
      await flush()
      expect(said()).toBe(false)

      await act(async () => button("Download speech model (874 MB)")!.click())
      progress(100_000_000)
      expect(said()).toBe(true)
      // Carry on, as it says.
      expect(button("Continue")!.disabled).toBe(false)

      act(() => radio("speech-deepgram")!.click())
      expect(said()).toBe(false)
      act(() => radio("speech-whisper")!.click())
      expect(said()).toBe(true)

      await act(async () => finish({ ...model.status, ready: true }))
      expect(said()).toBe(false)
    })

    it("says why a download failed, and tries again from the button", async () => {
      noModel()
      const why =
        "The download stopped because the internet connection dropped. Press Download to pick up where it left off."
      model.download = () => Promise.reject(why)
      toSpeech()
      await flush()
      await act(async () => button("Download speech model (874 MB)")!.click())
      expect(host.querySelector('[data-slot="speech-model-error"]')?.textContent).toBe(why)
      expect(island.get().errors.map((n) => n.title)).toEqual(["The speech model didn't download"])
      expect(button("Download the speech model to continue")!.disabled).toBe(true)

      model.download = () => Promise.resolve({ ...model.status, ready: true })
      await act(async () => button("Download speech model (874 MB)")!.click())
      expect(host.querySelector('[data-slot="speech-model-error"]')?.textContent).toBe("")
      expect(button("Continue")!.disabled).toBe(false)
      expect(island.get().errors).toEqual([])
    })

    it("says nothing when the operator cancels the download", async () => {
      noModel()
      let refuse!: (why: unknown) => void
      model.download = () => new Promise((_, r) => (refuse = r))
      toSpeech()
      await flush()
      await act(async () => button("Download speech model (874 MB)")!.click())
      act(() => button("Cancel")!.click())
      expect(invoke).toHaveBeenCalledWith("cancel_whisper_download")
      await act(async () => refuse("Download cancelled"))
      expect(host.querySelector('[data-slot="speech-model-error"]')?.textContent).toBe("")
      islandQuiet()
      expect(button("Download speech model (874 MB)")).toBeDefined()
    })

    it("points a computer that is too slow at Deepgram", async () => {
      noModel()
      model.check = { verdict: "too_slow", phraseSeconds: 105 }
      toSpeech()
      await flush()
      expect(verdict()).toBe("Too slow on this computer")
      expect(host.textContent).toContain(
        "Too slow here. Words would land about 105 seconds behind the preacher.",
      )
      expect(button("Download anyway (874 MB)")).toBeDefined()
      act(() => button("Use Deepgram instead")!.click())
      expect(radio("speech-deepgram")?.getAttribute("aria-checked")).toBe("true")
      expect(button("Paste a key to continue")!.disabled).toBe(true)
    })

    it("offers no download when the processor can't run it", async () => {
      noModel()
      model.check = { verdict: "old_processor", phraseSeconds: null }
      toSpeech()
      await flush()
      expect(verdict()).toBe("This processor is too old")
      expect(
        [...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Download")),
      ).toBe(false)
      expect(button("Choose Deepgram to continue")!.disabled).toBe(true)
    })

    it("won't continue on a processor that can't run speech, even with the model here", async () => {
      model.check = { verdict: "old_processor", phraseSeconds: null }
      toSpeech()
      await flush()
      expect(button("Continue")).toBeUndefined()
      expect(button("Choose Deepgram to continue")!.disabled).toBe(true)
    })

    it("says to free memory when there isn't enough to check", async () => {
      noModel()
      model.check = { verdict: "low_memory", phraseSeconds: null }
      toSpeech()
      await flush()
      expect(verdict()).toBe("Not enough free memory")
      expect(button("Free some memory, or choose Deepgram")!.disabled).toBe(true)
      expect(button("Check again")).toBeDefined()
    })

    it("offers the check again, and no download, when the check fails", async () => {
      noModel()
      model.checkError = "The speed check stopped: no threads"
      toSpeech()
      await flush()
      expect(host.querySelector('[data-slot="speech-model-error"]')?.textContent).toBe(
        "The speed check stopped: no threads",
      )
      expect(button("Check again, or choose Deepgram")!.disabled).toBe(true)
      expect(
        [...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Download")),
      ).toBe(false)

      model.checkError = null
      await act(async () => button("Check again")!.click())
      expect(host.textContent).toContain("This computer is fast enough.")
      expect(button("Download speech model (874 MB)")).toBeDefined()
    })

    it("keeps a running download in view after switching to Deepgram", async () => {
      noModel()
      model.download = () => new Promise(() => {})
      toSpeech()
      await flush()
      await act(async () => button("Download speech model (874 MB)")!.click())
      progress(100_000_000)
      act(() => radio("speech-deepgram")!.click())
      expect(radio("speech-deepgram")?.getAttribute("aria-checked")).toBe("true")
      expect(host.textContent).toContain("Downloading 100 MB of 874 MB")
      act(() => button("Cancel")!.click())
      expect(invoke).toHaveBeenCalledWith("cancel_whisper_download")
      expect(button("Cancelling…")!.disabled).toBe(true)
    })

    it("lets Continue through once a key is saved", async () => {
      toSpeech()
      act(() => radio("speech-deepgram")!.click())
      // KeyField saves a key only once it passes its check.
      act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
      act(() => button("Continue")!.click())
      act(() => button("Continue")!.click())
      await act(async () => button("Continue")!.click())
      expect(useSettingsStore.getState().sttProvider).toBe("deepgram")
      expect(startCalls()).toHaveLength(1)
    })

    it("saves Deepgram as the service once Continue leaves Hearing", () => {
      toSpeech()
      act(() => radio("speech-deepgram")!.click())
      act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key", sttProvider: "whisper" }))
      act(() => button("Continue")!.click())
      expect(useSettingsStore.getState().sttProvider).toBe("deepgram")
    })
  })

  describe("Bibles and songs", () => {
    const bibles = [
      {
        id: 1,
        abbreviation: "KJV",
        title: "King James Version",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
        built_in: true,
      },
      {
        id: 2,
        abbreviation: "NIV",
        title: "New International Version",
        language: "en",
        is_copyrighted: true,
        is_downloaded: true,
        built_in: true,
      },
      {
        id: 3,
        abbreviation: "ESV",
        title: "English Standard Version",
        language: "en",
        is_copyrighted: true,
        is_downloaded: false,
        built_in: true,
      },
    ]
    const hymnal = (
      slug: string,
      name: string,
      songCount: number,
      family: string | null = null,
    ) => ({
      slug,
      name,
      language: "en",
      family,
      builtin: true,
      sortOrder: 0,
      songCount,
    })

    it("lists the installed Bibles and hymnals, and switches the Bible", async () => {
      act(() => useBibleStore.setState({ translations: bibles, activeTranslationId: 1 }))
      act(() =>
        useSongStore.setState({
          hymnals: [
            hymnal("sda", "SDA Hymnal", 695, "sda"),
            hymnal("sda-twi", "SDA Twi", 600, "sda"),
            hymnal("popular", "Popular", 1),
          ] as never,
        }),
      )
      toSpeech()
      act(() => button("Continue")!.click())
      expect(heading()?.textContent).toBe("Your Bibles and hymnals")
      const card = host.querySelector('[data-slot="first-launch-card"]')!
      // Only the installed ones, and one hymnal per family.
      expect(card.textContent).toContain("2 installed")
      expect(card.textContent).not.toContain("ESV")
      expect(card.textContent).toContain("695 hymns")
      expect(card.textContent).toContain("1 hymn")
      expect(card.textContent).not.toContain("SDA Twi")
      expect(radio("bible-1")?.getAttribute("aria-checked")).toBe("true")
      expect(card.textContent).toContain("Hark uses this one")

      invoke.mockClear()
      await act(async () => radio("bible-2")!.click())
      expect(invoke).toHaveBeenCalledWith("set_active_translation", { translationId: 2 })
    })

    it("says it is still looking when nothing has loaded yet", () => {
      act(() => useBibleStore.setState({ translations: [], activeTranslationId: 1 }))
      act(() => useSongStore.setState({ hymnals: [] }))
      toSpeech()
      act(() => button("Continue")!.click())
      expect(host.textContent).toContain("Looking for the Bibles on this computer…")
      expect(host.textContent).toContain("Looking for the hymnals on this computer…")
    })

    /** Answers `cmd` with `answer` while `run` goes, and everything else as usual. */
    async function answering(
      cmd: string,
      answer: () => Promise<unknown>,
      run: () => Promise<void>,
    ) {
      const usual = invoke.getMockImplementation()!
      invoke.mockImplementation((c: string) => (c === cmd ? answer() : usual(c)))
      try {
        await run()
      } finally {
        invoke.mockImplementation(usual)
      }
    }
    const settle = () => act(async () => Promise.resolve())

    it("loads the lists again, and says when one failed or is empty", async () => {
      act(() => useBibleStore.setState({ translations: [], activeTranslationId: 1 }))
      act(() => useSongStore.setState({ hymnals: [] }))
      await answering(
        "list_translations",
        () => Promise.reject("database locked"),
        async () => {
          toSpeech()
          act(() => button("Continue")!.click())
          await settle()
        },
      )
      expect(host.textContent).toContain("The Bibles on this computer didn't load.")
      expect(host.textContent).toContain("No hymnals yet.")
      await answering(
        "list_translations",
        () => Promise.resolve(bibles),
        async () => {
          await act(async () => button("Try again")!.click())
        },
      )
      expect(host.textContent).not.toContain("didn't load")
      expect(radio("bible-1")?.getAttribute("aria-checked")).toBe("true")
    })

    it("says nothing about an older pick that fails after a newer one", async () => {
      act(() => useBibleStore.setState({ translations: bibles, activeTranslationId: 1 }))
      act(() => useSongStore.setState({ hymnals: [hymnal("sda", "SDA Hymnal", 695)] as never }))
      toSpeech()
      act(() => button("Continue")!.click())
      const replies: Array<{ ok: (v: unknown) => void; no: (why: string) => void }> = []
      await answering(
        "set_active_translation",
        () => new Promise((ok, no) => replies.push({ ok, no })),
        async () => {
          await act(async () => radio("bible-2")!.click())
          await act(async () => radio("bible-1")!.click())
          await act(async () => replies[1].ok({ translation_id: 1, revision: 5 }))
          expect(button("Continue")!.disabled).toBe(false)
          await act(async () => replies[0].no("disk full"))
        },
      )
      expect(host.querySelector('[data-slot="bibles-problem"]')?.textContent).toBe("")
      expect(radio("bible-1")?.getAttribute("aria-checked")).toBe("true")
      expect(button("Continue")!.disabled).toBe(false)
    })

    it("still waits for a Bible switch after Back and returning", async () => {
      act(() => useBibleStore.setState({ translations: bibles, activeTranslationId: 1 }))
      act(() => useSongStore.setState({ hymnals: [hymnal("sda", "SDA Hymnal", 695)] as never }))
      toSpeech()
      act(() => button("Continue")!.click())
      let fail!: (why: string) => void
      await answering(
        "set_active_translation",
        () => new Promise((_, reject) => (fail = reject)),
        async () => {
          await act(async () => radio("bible-2")!.click())
          act(() => button("Back")!.click())
          act(() => button("Continue")!.click())
          expect(host.textContent).toContain("Switching…")
          expect(button("Continue")!.disabled).toBe(true)
          await act(async () => fail("disk full"))
        },
      )
      expect(button("Continue")!.disabled).toBe(false)
      expect(host.querySelector('[data-slot="bibles-problem"]')?.textContent).toContain("disk full")
    })

    it("says a switch that fails after Skip on the island, since the step is gone", async () => {
      act(() => useBibleStore.setState({ translations: bibles, activeTranslationId: 1 }))
      act(() => useSongStore.setState({ hymnals: [hymnal("sda", "SDA Hymnal", 695)] as never }))
      toSpeech()
      act(() => button("Continue")!.click())
      let fail!: (why: string) => void
      await answering(
        "set_active_translation",
        () => new Promise((_, reject) => (fail = reject)),
        async () => {
          await act(async () => radio("bible-2")!.click())
          await act(async () => button("Skip setup for now")!.click())
          await act(async () => fail("database locked"))
        },
      )
      expect(JSON.stringify(island.get())).toContain("Couldn't switch the Bible")
      expect(JSON.stringify(island.get())).toContain("database locked")
    })

    it("holds Continue while the Bible switches, and says when it couldn't", async () => {
      act(() => useBibleStore.setState({ translations: bibles, activeTranslationId: 1 }))
      act(() => useSongStore.setState({ hymnals: [hymnal("sda", "SDA Hymnal", 695)] as never }))
      toSpeech()
      act(() => button("Continue")!.click())
      let fail!: (why: string) => void
      await answering(
        "set_active_translation",
        () => new Promise((_, reject) => (fail = reject)),
        async () => {
          await act(async () => radio("bible-2")!.click())
          expect(host.textContent).toContain("Switching…")
          expect(button("Continue")!.disabled).toBe(true)
          await act(async () => fail("disk full"))
        },
      )
      expect(button("Continue")!.disabled).toBe(false)
      expect(radio("bible-1")?.getAttribute("aria-checked")).toBe("true")
      expect(host.querySelector('[data-slot="bibles-problem"]')?.textContent).toBe(
        "Hark couldn't switch to NIV, so it still uses the one ticked. disk fullTry again",
      )
      // Said here, since setup covers the island, and kept off it for later.
      expect(island.get().errors).toEqual([])
      await answering(
        "set_active_translation",
        () => Promise.resolve({ translation_id: 2, revision: 9 }),
        async () => {
          await act(async () => button("Try again")!.click())
        },
      )
      expect(host.querySelector('[data-slot="bibles-problem"]')?.textContent).toBe("")
      expect(radio("bible-2")?.getAttribute("aria-checked")).toBe("true")
    })
  })

  describe("Learn the keys", () => {
    const tile = (t: string) => host.querySelector(`[data-tile="${t}"]`)!
    const screen = () => host.querySelector('[data-slot="practice-screen"]')!.textContent
    const preview = () => host.querySelector('[data-slot="practice-preview"]')!.textContent
    const tried = () => host.querySelector('[data-slot="keys-tried"]')!.textContent
    const key = (init: KeyboardEventInit, target: EventTarget = document.body) =>
      act(() => {
        target.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
        )
      })

    it("shows each key with its default label, and rings the next one to try", () => {
      toKeys()
      expect(heading()?.textContent).toBe("Learn the keys")
      expect(host.querySelectorAll("[data-tile]")).toHaveLength(9)
      const caps = (t: string) => [...tile(t).querySelectorAll("kbd")].map((k) => k.textContent)
      expect(caps("take")).toEqual(["Space"])
      expect(caps("blank")).toEqual(["B", "C"])
      expect(caps("findSong")).toEqual(["Ctrl", "K"])
      expect(caps("openBible")).toEqual(["Ctrl", "J"])
      expect(caps("openLibrary")).toEqual(["Ctrl", "L"])
      expect(tile("take").textContent).toContain("Try it now")
      expect(tried()).toBe("0 of 9 tried")
    })

    it("does what each key does, on the practice screen only", () => {
      toKeys()
      invoke.mockClear()
      expect(preview()).toContain("Psalm 23:1")
      expect(screen()).toContain("John 3:16")
      key({ key: " ", code: "Space" })
      expect(screen()).toContain("Psalm 23:1")
      expect(preview()).toContain("John 3:16")
      key({ key: "Enter", code: "Enter" })
      expect(screen()).toContain("Psalm 23:1")
      expect(host.querySelector('[data-slot="keys-shown"]')?.textContent).toBe(
        "Preview just moved on. Check it, then Show it.",
      )
      key({ key: "b", code: "KeyB" })
      expect(screen()).toContain("Blank")
      key({ key: "c", code: "KeyC" })
      expect(screen()).toContain("Words cleared")
      expect(screen()).not.toContain("Blank")
      key({ key: "c", code: "KeyC" })
      expect(screen()).toContain("Psalm 23:1")
      key({ key: "ArrowRight", code: "ArrowRight" })
      expect(preview()).toContain("John 3:17")
      key({ key: "k", code: "KeyK", ctrlKey: true })
      expect(host.querySelector('[data-slot="keys-said"]')?.textContent).toBe(
        "In Hark, this opens the finder for hymns and songs.",
      )
      expect(tried()).toBe("4 of 9 tried")
      expect(tile("take").getAttribute("data-tried")).toBe("true")
      expect(tile("take").querySelector('[aria-label="Tried"]')).not.toBeNull()
      expect(tile("heard").querySelector('[aria-label="Tried"]')).toBeNull()
      expect(tile("heard").textContent).toContain("Try it now")
      // Nothing reached the room, and nothing was asked of the backend.
      expect(useBroadcastStore.getState().program).toBeNull()
      expect(invoke).not.toHaveBeenCalled()
    })

    it("ignores a held Blank, and leaves Space on a button to the button", () => {
      toKeys()
      key({ key: "b", code: "KeyB" })
      key({ key: "b", code: "KeyB", repeat: true })
      expect(screen()).toContain("Blank")
      const back = button("Back")!
      key({ key: " ", code: "Space" }, back)
      expect(tried()).toBe("1 of 9 tried")
      expect(tile("take").getAttribute("data-tried")).toBe("false")
    })

    it("stops listening for keys once it moves on", async () => {
      toKeys()
      await act(async () => button("Continue")!.click())
      key({ key: "b", code: "KeyB" })
      expect(host.querySelector('[data-slot="practice-screen"]')).toBeNull()
    })
  })

  describe("Try it", () => {
    it("listens with the chosen service, and setup is done once Hark really listens", async () => {
      await toTry()
      const s = useSettingsStore.getState()
      expect(s.setupDone).toBe(true)
      expect(s.sttProvider).toBe("whisper")
      expect(startCalls()).toHaveLength(1)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      // Done, but the operator hasn't opened Hark yet, so the screen stays.
      expect(setupCard()).not.toBeNull()
      expect(heading()?.textContent).toBe("Try it. Say a verse out loud.")
      expect(offerCard()).toBeNull()
      expect(button("Open Hark")!.disabled).toBe(false)
      expect(host.textContent).toContain("Nothing goes on screen until you press Show.")
      expect(host.textContent).toContain("Hearing")
    })

    it("uses Deepgram when a key is saved", async () => {
      act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key", sttProvider: "whisper" }))
      await toTry()
      expect(useSettingsStore.getState().sttProvider).toBe("deepgram")
    })

    it("shows the words Hark hears", async () => {
      await toTry()
      expect(host.textContent).toContain("Waiting for words")
      act(() =>
        useTranscriptStore.setState({
          segments: [{ id: "s1", text: "the Lord is my shepherd" }] as never,
          currentPartial: "I shall",
        }),
      )
      expect(host.textContent).toContain("the Lord is my shepherd I shall")
      act(() => useTranscriptStore.setState({ segments: [], currentPartial: "" }))
    })

    it("shows the first verse Hark detects, and a sample of Heard today", async () => {
      await toTry()
      expect(host.textContent).toContain("Waiting for a verse")
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)")]),
      )
      const found = host.querySelector('[data-slot="setup-found"]')!
      expect(found.textContent).toContain("Hark found it")
      expect(found.textContent).toContain("John 3:16")
      expect(found.textContent).not.toContain("(KJV)")
      expect(found.textContent).toContain("In Hark, the verse also waits in Heard today.")
      expect(host.querySelector('[data-slot="setup-preview"]')?.textContent).toContain(
        "For God so loved the world",
      )
      // A later detection doesn't replace the first.
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("Psalm 23:1 (KJV)", "The Lord")]),
      )
      expect(host.querySelector('[data-slot="setup-found"]')?.textContent).toContain("John 3:16")
    })

    it("finds the strongest verse with words in the first batch heard", async () => {
      await toTry()
      await act(async () =>
        useDetectionStore
          .getState()
          .addDetections([
            { ...detection("John 3:17 (KJV)", ""), confidence: 0.95 },
            detection("John 3:16 (KJV)"),
            { ...detection("John 3:18 (KJV)", "He that believeth"), confidence: 0.6 },
          ]),
      )
      expect(host.querySelector('[data-slot="setup-found"]')?.textContent).toContain("John 3:16")
    })

    it("keeps the verse found while Hark got ready when it is heard again", async () => {
      let answer: () => void = () => {}
      starts.next = () => new Promise((resolve) => (answer = () => resolve(null)))
      toKeys()
      await act(async () => button("Continue")!.click())
      await act(async () =>
        useDetectionStore
          .getState()
          .addDetections([
            detection("John 3:16 (KJV)"),
            { ...detection("John 3:17 (KJV)", "For God sent not"), confidence: 0.6 },
          ]),
      )
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)")]),
      )
      await act(async () => {
        listening()
        answer()
      })
      await act(async () => emit("stt_connected"))
      await act(async () => heard())
      await act(async () => Promise.resolve())
      expect(useSetup.getState().listening).toBe(true)
      expect(host.querySelector('[data-slot="setup-found"]')?.textContent).toContain("John 3:16")
    })

    it("gives a guess from meaning way to a reference said after it", async () => {
      await toTry()
      await act(async () =>
        useDetectionStore.getState().addDetections([
          {
            ...detection("John 3:1 (KJV)", "There was a man of the Pharisees"),
            source: "vector",
          },
        ]),
      )
      expect(host.querySelector('[data-slot="setup-found"]')?.textContent).toContain("John 3:1")
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)")]),
      )
      expect(host.querySelector('[data-slot="setup-found"]')?.textContent).toContain("John 3:16")
      // Another guess after the reference changes nothing.
      await act(async () =>
        useDetectionStore.getState().addDetections([
          {
            ...detection("Psalm 23:1 (KJV)", "The Lord is my shepherd"),
            source: "vector",
          },
        ]),
      )
      expect(host.querySelector('[data-slot="setup-found"]')?.textContent).toContain("John 3:16")
    })

    it("gives a verse found without words way to the same verse with them", async () => {
      await toTry()
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)", "")]),
      )
      expect(host.querySelector('[data-slot="setup-found"]')?.textContent).toContain("John 3:16")
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)")]),
      )
      expect(host.querySelector('[data-slot="setup-preview"]')?.textContent).toContain(
        "For God so loved the world",
      )
    })

    it("looks up the words of a verse found without them", async () => {
      await toTry()
      const usual = invoke.getMockImplementation()!
      invoke.mockImplementation((c: string) =>
        c === "get_verse"
          ? Promise.resolve({ text: "For God so loved the world", translation_id: 1 })
          : usual(c),
      )
      try {
        await act(async () =>
          useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)", "")]),
        )
        await act(async () => Promise.resolve())
      } finally {
        invoke.mockImplementation(usual)
      }
      expect(host.querySelector('[data-slot="setup-preview"]')?.textContent).toContain(
        "For God so loved the world",
      )
    })

    it("stops looking up heard verses once setup is skipped", async () => {
      await toTry()
      await act(async () => button("Skip setup for now")!.click())
      invoke.mockClear()
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)", "")]),
      )
      expect(invoke.mock.calls.some(([c]) => c === "get_verse")).toBe(false)
    })

    it("keeps the verse shown on the practice screen when another is heard", async () => {
      await toTry()
      const usual = invoke.getMockImplementation()!
      invoke.mockImplementation((c: string) =>
        c === "get_verse" ? new Promise(() => {}) : usual(c),
      )
      try {
        await act(async () =>
          useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)", "")]),
        )
        act(() => button("Show")!.click())
        await act(async () =>
          useDetectionStore.getState().addDetections([detection("Psalm 23:1 (KJV)", "The Lord")]),
        )
      } finally {
        invoke.mockImplementation(usual)
      }
      expect(host.querySelector('[data-slot="setup-preview"]')?.textContent).toContain("John 3:16")
      expect(button("Shown")!.disabled).toBe(true)
    })

    it("starts practice so a spoken Bible switch changes nothing", async () => {
      await toTry()
      const args = () =>
        (invoke.mock.calls as unknown as [string, unknown][])
          .filter(([cmd]) => cmd === "start_transcription")
          .at(-1)![1]
      expect(args()).toMatchObject({ practice: true })
      await act(async () => button("Open Hark")!.click())
      await act(async () => Promise.resolve())
      expect(args()).toMatchObject({ practice: false })
    })

    it("ignores a verse heard before Try it began", async () => {
      useDetectionStore.setState({
        detections: [detection("Romans 8:1 (KJV)")],
        heardAt: { "Romans 8:1 (KJV)": Date.now() - 60_000 },
      })
      await toTry()
      expect(host.querySelector('[data-slot="setup-found"]')).toBeNull()
      expect(host.textContent).toContain("Waiting for a verse")
    })

    it("shows a found verse on the practice screen, and nowhere else", async () => {
      await toTry()
      await act(async () =>
        useDetectionStore.getState().addDetections([detection("John 3:16 (KJV)")]),
      )
      expect(host.textContent).toContain("Only you can see this")
      act(() => button("Show")!.click())
      expect(button("Shown")!.disabled).toBe(true)
      expect(host.textContent).toContain("Practice screen")
      expect(host.textContent).toContain("Nobody else sees it")
      // Practice only: nothing went to the real screen.
      expect(useBroadcastStore.getState().program).toBeNull()
      expect(invoke.mock.calls.some(([cmd]) => String(cmd).includes("live"))).toBe(false)
    })

    it("says nothing was heard after 15 seconds, and offers the mic step", async () => {
      vi.useFakeTimers()
      await toTry()
      await act(async () => vi.advanceTimersByTimeAsync(14_999))
      expect(host.textContent).not.toContain("Nothing heard for 15 seconds")
      expect(host.textContent).not.toContain("Not hearing anything")
      await act(async () => vi.advanceTimersByTimeAsync(1))
      expect(host.textContent).toContain("Not hearing anything")
      expect(host.textContent).toContain("Nothing heard for 15 seconds")
      expect(host.textContent).toContain("Hark can't hear you")
      expect(host.textContent).toContain("speak a little closer and read slowly")
      expect(button("Open Hark")).toBeUndefined()

      act(() => button("Check the microphone")!.click())
      expect(useSetup.getState().stage).toBe("mic")
      expect(heading()?.textContent).toBe("Which mic should Hark listen to?")
    })

    it("blames slow words, not the mic, when the speed check said too slow", async () => {
      vi.useFakeTimers()
      await toTry()
      act(() => useSpeechModel.setState({ check: { verdict: "too_slow", phraseSeconds: 200 } }))
      await act(async () => vi.advanceTimersByTimeAsync(15_000))
      expect(host.textContent).toContain("Words are slow on this computer")
      expect(host.textContent).toContain("about 200 seconds")
      expect(host.textContent).not.toContain("Hark can't hear you")

      act(() => button("Use Deepgram instead")!.click())
      expect(useSetup.getState().stage).toBe("speech")
      expect(useSetup.getState().offline).toBe(false)
    })

    it("goes into the tour from Open Hark anyway once Hark is listening", async () => {
      vi.useFakeTimers()
      await toTry()
      await act(async () => vi.advanceTimersByTimeAsync(15_000))
      act(() => button("Open Hark anyway")!.click())
      expect(setupCard()).toBeNull()
      expect(useSetup.getState().finished).toBe(true)
      expect(useTour.getState().steps).not.toBeNull()
      expect(useSettingsStore.getState().tourOffered).toBe(true)
    })

    it("doesn't say nothing was heard once words arrive", async () => {
      vi.useFakeTimers()
      await toTry()
      await act(async () => vi.advanceTimersByTimeAsync(10_000))
      act(() => useTranscriptStore.setState({ currentPartial: "in the beginning" }))
      await act(async () => vi.advanceTimersByTimeAsync(10_000))
      expect(host.textContent).not.toContain("Not hearing anything")
      act(() => useTranscriptStore.setState({ currentPartial: "" }))
    })

    it("stops the session it started when the operator goes back", async () => {
      await toTry()
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      await act(async () => button("Back")!.click())
      expect(stopped()).toBe(true)
      expect(useSetup.getState().listening).toBe(false)
    })

    it("stops the session it started when the operator went back while it was starting", async () => {
      let answer: () => void = () => {}
      starts.next = () => new Promise((resolve) => (answer = () => resolve(null)))
      await toTry()
      await act(async () => button("Back")!.click())
      expect(stopped()).toBe(true)
      await act(async () => answer())
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
      expect(useSetup.getState().listening).toBe(false)
    })

    it("starts once more after Back and Continue while the first start was out", async () => {
      let answer: () => void = () => {}
      starts.next = () => {
        starts.next = () => {
          listening()
          return Promise.resolve(null)
        }
        return new Promise((resolve) => (answer = () => resolve(null)))
      }
      const startCount = () =>
        invoke.mock.calls.filter(([cmd]) => cmd === "start_transcription").length
      await toTry()
      await act(async () => button("Back")!.click())
      await act(async () => button("Continue")!.click())
      expect(useSetup.getState().stage).toBe("try")
      expect(startCount()).toBe(1)
      // The first start replies. It stops what it made, then the new try starts.
      await act(async () => answer())
      expect(stopped()).toBe(true)
      expect(startCount()).toBe(2)
      expect(useSetup.getState().listening).toBe(true)
      expect(useSetup.getState().error).toBeNull()
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    })

    it("drops the start waiting its turn when setup is skipped", async () => {
      let answer: () => void = () => {}
      starts.next = () => {
        starts.next = () => {
          listening()
          return Promise.resolve(null)
        }
        return new Promise((resolve) => (answer = () => resolve(null)))
      }
      const startCount = () =>
        invoke.mock.calls.filter(([cmd]) => cmd === "start_transcription").length
      await toTry()
      await act(async () => button("Back")!.click())
      await act(async () => button("Continue")!.click())
      await act(async () => button("Skip setup for now")!.click())
      await act(async () => answer())
      expect(startCount()).toBe(1)
      expect(useSetup.getState().starting).toBe(false)
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    })

    it("takes Open Hark away when listening stops after Try it was listening", async () => {
      await toTry()
      expect(button("Open Hark")!.disabled).toBe(false)
      await act(async () =>
        emit("stt_ended", { error: "Connection lost", translation_id: 1, revision: 1 }),
      )
      expect(useSetup.getState().listening).toBe(false)
      expect(setupStatus()?.textContent).toContain("Hark stopped listening")
      expect(button("Open Hark")).toBeUndefined()
      expect(button("Try again")).toBeDefined()
    })

    it("takes Open Hark away while the mic is unplugged, and gives it back", async () => {
      await toTry()
      expect(button("Open Hark")!.disabled).toBe(false)
      await act(async () => emit("audio_source_lost", null))
      expect(useSetup.getState().listening).toBe(false)
      expect(setupStatus()?.textContent).toContain("Hark can't hear the microphone.")
      expect(button("Open Hark")).toBeUndefined()
      await act(async () => emit("audio_source_recovered", null))
      expect(useSetup.getState().listening).toBe(true)
      expect(setupStatus()?.textContent).not.toContain("microphone")
      expect(button("Open Hark")!.disabled).toBe(false)
    })

    it("keeps Open Hark away when the mic comes back but speech is in error", async () => {
      await toTry()
      await act(async () => emit("audio_source_lost", null))
      await act(async () => emit("stt_error", "Connection lost"))
      await act(async () => emit("audio_source_recovered", null))
      expect(useSetup.getState().listening).toBe(false)
      expect(button("Open Hark")).toBeUndefined()
    })

    it("gives Open Hark back once speech connects again after the mic and the service dropped", async () => {
      await toTry()
      await act(async () => emit("audio_source_lost", null))
      await act(async () => emit("stt_error", "Connection lost"))
      await act(async () => emit("audio_source_recovered", null))
      expect(setupStatus()?.textContent).toContain("connecting again")
      await act(async () => emit("stt_connected"))
      expect(useSetup.getState().listening).toBe(true)
      expect(button("Open Hark")!.disabled).toBe(false)
    })

    it("listens in a new session after Skip in hands-off mode, so practice stays behind", async () => {
      act(() => useSettingsStore.setState({ autoTake: true }))
      await toTry()
      const practice = transcription.session()
      invoke.mockClear()
      await act(async () => button("Skip setup for now")!.click())
      await act(async () => Promise.resolve())
      expect(stopped()).toBe(true)
      expect(transcription.session()).not.toBe(practice)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    })

    it("takes Open Hark away while the speech service is disconnected", async () => {
      await toTry()
      await act(async () => emit("stt_disconnected"))
      expect(setupStatus()?.textContent).toContain("connecting again")
      expect(button("Open Hark")).toBeUndefined()
      await act(async () => emit("stt_connected"))
      expect(button("Open Hark")!.disabled).toBe(false)
    })

    it("keeps Open Hark away when the mic comes back before the service reconnects", async () => {
      await toTry()
      await act(async () => emit("audio_source_lost", null))
      await act(async () => emit("stt_disconnected"))
      await act(async () => emit("audio_source_recovered", null))
      expect(useSetup.getState().listening).toBe(false)
      expect(button("Open Hark")).toBeUndefined()
    })

    it("counts words as practice after Back then Skip while Try it's start is still out", async () => {
      let answer: () => void = () => {}
      starts.next = () => new Promise((resolve) => (answer = () => resolve(null)))
      await toTry()
      await act(async () => button("Back")!.click())
      await act(async () => button("Skip setup for now")!.click())
      expect(setupShowing()).toBe(false)
      expect(practicing()).toBe(true)
      await act(async () => answer())
      expect(practicing()).toBe(false)
    })

    it("neither shows nor offers a reading-mode verse after Back then Skip while a start is out", async () => {
      act(() => useSettingsStore.setState({ autoTake: true }))
      let answer: () => void = () => {}
      starts.next = () => new Promise((resolve) => (answer = () => resolve(null)))
      await toTry()
      await act(async () => button("Back")!.click())
      await act(async () => button("Skip setup for now")!.click())
      act(() =>
        handleReadingAdvance({
          translation_id: 1,
          book_number: 43,
          book_name: "John",
          chapter: 3,
          verse: 17,
          verse_text: "For God sent not his Son",
          reference: "John 3:17",
          confidence: 1,
        }),
      )
      await act(async () => answer())
      expect(useBibleStore.getState().selectedVerse).toBeNull()
      expect(island.get().heard).toEqual([])
    })

    it("lets go of Try it's session as practice when a mic change stopped it before Skip's swap", async () => {
      starts.next = () => Promise.resolve(null)
      toKeys()
      await act(async () => button("Continue")!.click())
      await act(async () => button("Skip setup for now")!.click())
      // A new mic in Settings: listening stops, then resumes with the same origin.
      const origin = transcription.origin()
      await act(async () => transcription.stopToRestart())
      starts.next = () => {
        listening()
        return Promise.resolve(null)
      }
      await act(async () => {
        await transcription.resume()
      })
      expect(transcription.origin()).toBe(origin)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      expect(practicing()).toBe(false)
    })

    it("swaps the session for a fresh one once a start out when Skip was pressed settles", async () => {
      let answer: () => void = () => {}
      starts.next = () => {
        starts.next = () => {
          listening()
          return Promise.resolve(null)
        }
        return new Promise((resolve) => (answer = () => resolve(null)))
      }
      toKeys()
      await act(async () => button("Continue")!.click())
      await act(async () => button("Skip setup for now")!.click())
      expect(practicing()).toBe(true)
      await act(async () => {
        listening()
        answer()
      })
      await act(async () => emit("stt_connected"))
      await act(async () => emit("audio_level", { rms: 0.1, peak: 0.2 }))
      await act(async () => Promise.resolve())
      expect(practicing()).toBe(false)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    })

    it("never puts a verse heard in Try it on the island after Skip while its start was out", async () => {
      // The island's heard card outlives setup, and its Show reaches the room.
      const stopDetect = startDetectionEvents()
      let answer: () => void = () => {}
      starts.next = () => {
        starts.next = () => {
          listening()
          return Promise.resolve(null)
        }
        return new Promise((resolve) => (answer = () => resolve(null)))
      }
      try {
        toKeys()
        await act(async () => button("Continue")!.click())
        await act(async () => button("Skip setup for now")!.click())
        // Words already flow while the start has yet to reply.
        act(() => listening())
        expect(practicing()).toBe(true)
        const heard = {
          ...detection("John 3:16"),
          translation_id: useBibleStore.getState().activeTranslationId,
        }
        await act(async () => emit("verse_detections", [heard]))
        expect(useDetectionStore.getState().detections).toHaveLength(1)
        expect(island.get().heard).toEqual([])
        expect(useBroadcastStore.getState().program).toBeNull()
        // The key that shows Heard today's newest row passes over it too.
        const later = Date.now() + SETTLE_MS
        vi.spyOn(Date, "now").mockReturnValue(later)
        expect(showTopHeard()).toBe(false)
        vi.mocked(Date.now).mockRestore()
      } finally {
        await act(async () => answer())
        stopDetect()
      }
    })

    it("leaves setup undone when Back comes before a start that was already listening", async () => {
      let answer: () => void = () => {}
      starts.next = () => {
        listening()
        return new Promise((resolve) => (answer = () => resolve(null)))
      }
      await toTry()
      act(() => button("Back")!.click())
      await act(async () => answer())
      await act(async () => Promise.resolve())
      expect(useSettingsStore.getState().setupDone).toBe(false)
      expect(offerCard()).toBeNull()
      expect(button("Continue")).not.toBeNull()
    })

    it("leaves the service's session alone when Try it's start replies after it", async () => {
      let answer: () => void = () => {}
      starts.next = () => {
        starts.next = () => {
          listening()
          return Promise.resolve(null)
        }
        return new Promise((resolve) => (answer = () => resolve(null)))
      }
      toKeys()
      const sent = () => invoke.mock.calls.filter(([cmd]) => cmd === "start_transcription").length
      const before = sent()
      await act(async () => button("Continue")!.click())
      await act(async () => button("Skip setup for now")!.click())
      // Stopped from Transcript, then started again for the service.
      await act(async () => transcription.stop())
      await act(async () => {
        await transcription.start()
      })
      const service = transcription.origin()
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      // The service's words aren't practice, even before the old reply lands.
      expect(practicing()).toBe(false)
      await act(async () => answer())
      await act(async () => Promise.resolve())
      expect(transcription.origin()).toBe(service)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      expect(practicing()).toBe(false)
      expect(sent() - before).toBe(2)
    })

    it("sends no start after Skip while Try again waited for the old session to stop", async () => {
      await toTry()
      await act(async () => emit("audio_source_lost", null))
      const usual = invoke.getMockImplementation()!
      let stop: () => void = () => {}
      invoke.mockImplementation((c: string) =>
        c === "stop_transcription" ? new Promise((ok) => (stop = () => ok(null))) : usual(c),
      )
      try {
        await act(async () => button("Try again")!.click())
        await act(async () => button("Skip setup for now")!.click())
        invoke.mockClear()
        await act(async () => stop())
      } finally {
        invoke.mockImplementation(usual)
      }
      expect(invoke.mock.calls.some(([c]) => c === "start_transcription")).toBe(false)
      expect(useSetup.getState().starting).toBe(false)
    })

    it("listens in a new session after Open Hark in hands-off mode, so practice stays behind", async () => {
      act(() => useSettingsStore.setState({ autoTake: true }))
      await toTry()
      const practice = transcription.session()
      invoke.mockClear()
      await act(async () => button("Open Hark")!.click())
      await act(async () => Promise.resolve())
      expect(stopped()).toBe(true)
      expect(invoke.mock.calls.some(([c]) => c === "start_transcription")).toBe(true)
      expect(transcription.session()).not.toBe(practice)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    })

    it("listens in a new session after Open Hark when hands-off mode is off too", async () => {
      await toTry()
      const practice = transcription.session()
      await act(async () => button("Open Hark")!.click())
      await act(async () => Promise.resolve())
      expect(stopped()).toBe(true)
      expect(transcription.session()).not.toBe(practice)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      expect(practicing()).toBe(false)
    })

    it("doesn't start listening after Open Hark anyway while the model downloads", async () => {
      model.status = { ...model.status, ready: false }
      act(() => useSpeechModel.setState({ status: model.status, received: 100 }))
      toKeys()
      await act(async () => button("Continue")!.click())
      expect(host.querySelector('[data-slot="setup-model-wait"]')).not.toBeNull()
      act(() => button("Open Hark anyway")!.click())
      expect(setupCard()).toBeNull()
      invoke.mockClear()
      act(() => useSpeechModel.setState({ status: { ...model.status, ready: true } }))
      await act(async () => Promise.resolve())
      expect(invoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    })

    it("says so instead of waiting on when the model's download stops", async () => {
      model.status = { ...model.status, ready: false }
      act(() => useSpeechModel.setState({ status: model.status, received: 100 }))
      toKeys()
      await act(async () => button("Continue")!.click())
      expect(host.querySelector('[data-slot="setup-model-wait"]')).not.toBeNull()

      act(() => useSpeechModel.setState({ received: null }))
      expect(host.querySelector('[data-slot="setup-error"]')!.textContent).toContain(
        "The speech model stopped downloading",
      )

      // The model lands after all, so Try again listens and has nothing to wait for.
      model.status = { ...model.status, ready: true }
      act(() => useSpeechModel.setState({ status: model.status }))
      await act(async () => button("Try again")!.click())
      expect(startCalls()).toHaveLength(1)
      expect(host.querySelector('[data-slot="setup-model-wait"]')).toBeNull()
    })

    it("opens Hark with Hark still listening, straight into the tour", async () => {
      await toTry()
      await act(async () => button("Open Hark")!.click())
      expect(setupCard()).toBeNull()
      expect(useSetup.getState().finished).toBe(true)
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      expect(useTour.getState().steps).not.toBeNull()
      expect(useSettingsStore.getState().tourOffered).toBe(true)
      // The tour is the offer taken, so none waits behind it.
      act(() => tour.end())
      expect(offerCard()).toBeNull()
    })

    it("offers the tour instead when something on air blocks it", async () => {
      await toTry()
      act(() => useBroadcastStore.setState({ program: { reference: "John 3:16", segments: [] } }))
      act(() => button("Open Hark")!.click())
      expect(useTour.getState().steps).toBeNull()
      expect(useSettingsStore.getState().tourOffered).toBe(false)
      expect(offerCard()?.textContent).toContain("The tour can start once nothing is on air.")
    })
  })

  it("isn't done until Hark is listening", async () => {
    let answer: (rows: unknown) => void = () => {}
    starts.next = () => new Promise((r) => (answer = r))
    await toTry()
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupCard()).not.toBeNull()
    expect(button("Starting…")!.disabled).toBe(true)
    // The start command returns before the speech service is open.
    await act(async () => answer(null))
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(button("Starting…")).toBeDefined()
    await act(async () => emit("stt_connected"))
    // Connected, but no sound from the mic yet.
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(button("Starting…")).toBeDefined()
    await act(async () => heard())
    expect(useSettingsStore.getState().setupDone).toBe(true)
    expect(button("Open Hark")!.disabled).toBe(false)
    expect(setupCard()).not.toBeNull()
  })

  it("stays on Try it with the reason when speech fails after the start returns", async () => {
    starts.next = () => Promise.resolve(null)
    await toTry()
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    await act(async () =>
      emit("stt_ended", {
        error: "Max reconnection attempts reached: HTTP 401",
        translation_id: 1,
        revision: 1,
      }),
    )
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(useSetup.getState().finished).toBe(false)
    expect(setupStatus()?.textContent).toContain(
      "Hark couldn't start listening. Max reconnection attempts reached: HTTP 401",
    )
    expect(button("Try again")).toBeDefined()
    expect(offerCard()).toBeNull()
    islandQuiet()
  })

  it.each([
    [
      "ends",
      () =>
        emit("stt_ended", { error: "The model file is damaged.", translation_id: 1, revision: 1 }),
    ],
    ["errors", () => emit("stt_error", "The model file is damaged.")],
  ])("says why when speech %s before the start replies", async (_, fail) => {
    starts.next = () => {
      fail()
      return Promise.resolve(null)
    }
    toKeys()
    await act(async () => button("Continue")!.click())
    await act(async () => Promise.resolve())
    expect(setupStatus()?.textContent).toContain("The model file is damaged.")
    expect(useSetup.getState().listening).toBe(false)
    islandQuiet()
    // Said on the card already, so Skip doesn't say it again.
    await act(async () => button("Skip setup for now")!.click())
    islandQuiet()
  })

  it("says on the island why speech failed before the start replied, after Skip", async () => {
    let answer: () => void = () => {}
    starts.next = () => {
      emit("stt_ended", { error: "HTTP 401", translation_id: 1, revision: 1 })
      return new Promise((resolve) => (answer = () => resolve(null)))
    }
    toKeys()
    await act(async () => button("Continue")!.click())
    await act(async () => button("Skip setup for now")!.click())
    await act(async () => answer())
    await act(async () => Promise.resolve())
    const errors = island.get().errors
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ title: "Couldn't start transcription", detail: "HTTP 401" })
  })

  it("says on the island why Try it failed when Skip comes while it stops", async () => {
    starts.next = () => Promise.resolve(null)
    toKeys()
    await act(async () => button("Continue")!.click())
    const usual = invoke.getMockImplementation()!
    let stop: () => void = () => {}
    invoke.mockImplementation((c: string) =>
      c === "stop_transcription" ? new Promise((ok) => (stop = () => ok(null))) : usual(c),
    )
    try {
      await act(async () => emit("audio_source_lost", null))
      await act(async () => button("Skip setup for now")!.click())
      await act(async () => stop())
      await act(async () => Promise.resolve())
    } finally {
      invoke.mockImplementation(usual)
    }
    const errors = island.get().errors
    expect(errors).toHaveLength(1)
    expect(errors[0].detail).toContain("microphone")
  })

  it("stops and says so when the speech service never answers", async () => {
    vi.useFakeTimers()
    starts.next = () => Promise.resolve(null)
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await toTry()
    await act(async () => vi.advanceTimersByTimeAsync(CONNECT_WAIT_MS - 1))
    expect(button("Starting…")).toBeDefined()

    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(stopped()).toBe(true)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupStatus()?.textContent).toContain("The speech service didn't connect.")
  })

  it("does not stop a session the operator started, when its own session ended as theirs began", async () => {
    starts.next = () => Promise.resolve(null)
    await toTry()
    expect(button("Starting…")).toBeDefined()

    // The stop tells setup its session ended. Before setup looks again, the
    // operator's own start from the island is already the running session.
    await act(async () => {
      void transcription.stop()
      void transcription.start()
      useTranscriptStore.setState({ isTranscribing: true })
    })
    invoke.mockClear()
    await act(async () => Promise.resolve())
    expect(stopped()).toBe(false)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("says why Hark can't start listening, and offers a key instead", async () => {
    starts.next = () =>
      Promise.reject(
        new Error(
          "Speech on this computer isn't downloaded yet. Download it in Settings > Speech to text, or use Deepgram.",
        ),
      )
    await toTry()
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(useSetup.getState().finished).toBe(false)
    // A routine failure is said politely. Alerts are for crashes and lost screens.
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(setupStatus()?.textContent).toContain(
      "Speech on this computer isn't downloaded yet. Go back to download it",
    )
    expect(offerCard()).toBeNull()

    // Back to a key, which can then start.
    act(() => button("Use a key instead")!.click())
    expect(useSetup.getState().stage).toBe("speech")
    expect(radio("speech-deepgram")?.getAttribute("aria-checked")).toBe("true")
    starts.next = () => {
      listening()
      return Promise.resolve(null)
    }
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    act(() => button("Continue")!.click())
    act(() => button("Continue")!.click())
    await act(async () => button("Continue")!.click())
    expect(useSettingsStore.getState().sttProvider).toBe("deepgram")
    expect(useSettingsStore.getState().setupDone).toBe(true)
  })

  it("tries again from the error", async () => {
    starts.next = () => Promise.reject(new Error("Audio device busy"))
    await toTry()
    expect(setupStatus()?.textContent).toContain(
      "Hark couldn't start listening. Error: Audio device busy",
    )
    islandQuiet()
    starts.next = () => {
      listening()
      return Promise.resolve(null)
    }
    await act(async () => button("Try again")!.click())
    expect(setupStatus()?.textContent).toBe("")
    expect(useSettingsStore.getState().setupDone).toBe(true)
    expect(button("Open Hark")).toBeDefined()
  })

  it("isn't done when the mic can't open, though the speech service connects", async () => {
    starts.next = () => {
      emit("stt_connected")
      emit("audio_source_lost")
      emit("audio_level", { rms: 0, peak: 0 })
      return Promise.resolve(null)
    }
    await toTry()
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupStatus()?.textContent).toContain("Hark can't open the microphone.")
    // The session is stopped, so nothing listens behind the card.
    expect(stopped()).toBe(true)
    islandQuiet()
  })

  it("stays on its error when the mic comes back after setup was told it failed", async () => {
    starts.next = () => {
      emit("stt_connected")
      emit("audio_source_lost")
      return Promise.resolve(null)
    }
    const old = live.session()
    await toTry()
    expect(setupStatus()?.textContent).toContain("Hark can't open the microphone.")
    expect(stopped()).toBe(true)

    // Setup stops the session it gave up on, so its recovery and its level
    // come from a session that is no longer the current one and are dropped.
    await act(async () => {
      emit("audio_source_recovered", null, old + 1)
      emit("audio_level", { rms: 0.1, peak: 0.2 }, old + 1)
    })
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(useSetup.getState().finished).toBe(false)
    expect(setupCard()).not.toBeNull()
    expect(offerCard()).toBeNull()
    expect(setupStatus()?.textContent).toContain("Hark can't open the microphone.")
  })

  it("isn't done when the mic is lost while setup waits for sound", async () => {
    starts.next = () => {
      emit("stt_connected")
      return Promise.resolve(null)
    }
    await toTry()
    expect(button("Starting…")).toBeDefined()
    await act(async () => emit("audio_source_lost"))
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupStatus()?.textContent).toContain("Hark can't open the microphone.")
    expect(stopped()).toBe(true)
    islandQuiet()
  })

  it("isn't done by a stray level that isn't from the new session's capture", async () => {
    starts.next = () => {
      emit("stt_connected")
      // The mic check closes as listening starts and sends a last zero.
      emit("audio_level", { rms: 0, peak: 0 }, null)
      return Promise.resolve(null)
    }
    await toTry()
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupCard()).not.toBeNull()
    // A level from an older session doesn't count either.
    await act(async () => emit("audio_level", { rms: 0.1, peak: 0.2 }, live.session() - 1))
    expect(useSettingsStore.getState().setupDone).toBe(false)

    await act(async () => heard())
    expect(useSettingsStore.getState().setupDone).toBe(true)
  })

  it("isn't done when the mic drops before the speech service connects", async () => {
    // Listening starts from the island. The mic sends a level, then drops.
    act(() => button("Skip setup for now")!.click())
    starts.next = () => {
      heard()
      return Promise.resolve(null)
    }
    await act(async () => void (await transcription.start()))
    await act(async () => emit("audio_source_lost"))
    await act(async () => emit("stt_connected"))
    expect(useSettingsStore.getState().setupDone).toBe(false)

    // Once the mic is back, Hark is listening and setup is done.
    await act(async () => emit("audio_source_recovered"))
    expect(useSettingsStore.getState().setupDone).toBe(true)
  })

  it("isn't done when the Whisper model fails to load after the start returns", async () => {
    starts.next = () => Promise.resolve(null)
    await toTry()
    await act(async () => heard())
    expect(useSettingsStore.getState().setupDone).toBe(false)
    await act(async () => emit("stt_error", "Failed to load Whisper model: bad magic"))
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupStatus()?.textContent).toContain(
      "Hark couldn't start listening. Failed to load Whisper model: bad magic",
    )
    expect(stopped()).toBe(true)
    islandQuiet()
  })

  it("gives Whisper longer to load, then says the mic sent nothing", async () => {
    vi.useFakeTimers()
    starts.next = () => Promise.resolve(null)
    await toTry()
    await act(async () => vi.advanceTimersByTimeAsync(CONNECT_WAIT_MS))
    expect(button("Starting…")).toBeDefined()
    await act(async () => emit("stt_connected"))
    await act(async () => vi.advanceTimersByTimeAsync(WHISPER_WAIT_MS - CONNECT_WAIT_MS))
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupStatus()?.textContent).toContain("Hark didn't get any sound from the microphone.")
    expect(stopped()).toBe(true)
  })

  describe("a start whose screens were skipped while it was starting", () => {
    const startThenSkip = async () => {
      await toTry()
      act(() => button("Skip setup for now")!.click())
    }

    it("says a failed start on the island", async () => {
      let fail: (e: Error) => void = () => {}
      starts.next = () => new Promise((_, reject) => (fail = reject))
      await startThenSkip()
      await act(async () => fail(new Error("Audio device busy")))
      expect(island.get().errors).toMatchObject([{ title: "Couldn't start transcription" }])
    })

    it("says the speech service ending on the island", async () => {
      starts.next = () => Promise.resolve(null)
      await startThenSkip()
      await act(async () =>
        emit("stt_ended", { error: "HTTP 401", translation_id: 1, revision: 1 }),
      )
      expect(island.get().errors).toMatchObject([{ detail: "HTTP 401" }])
    })

    it("says a start that times out on the island", async () => {
      vi.useFakeTimers()
      starts.next = () => Promise.resolve(null)
      await startThenSkip()
      await act(async () => vi.advanceTimersByTimeAsync(WHISPER_WAIT_MS))
      expect(island.get().errors).toMatchObject([{ title: "Hark did not start listening" }])
    })
  })

  it("is done once Hark listens from anywhere, after Skip", async () => {
    act(() => button("Skip setup for now")!.click())
    // The operator sets things up in Settings and starts from the island.
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key", sttProvider: "deepgram" }))
    await act(async () => void (await transcription.start()))
    expect(useSettingsStore.getState().setupDone).toBe(true)
    // The next launch has no setup card.
    act(() => setup.reset())
    expect(setupShowing()).toBe(false)
    expect(setupCard()).toBeNull()
  })

  it("isn't done by Test mic, which only shows words", async () => {
    await act(async () => void (await transcription.startTest()))
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(useSettingsStore.getState().setupDone).toBe(false)
    await act(async () => transcription.stop())
  })

  it("still says an error from a session started elsewhere on the island", async () => {
    act(() => button("Skip setup for now")!.click())
    starts.next = () => Promise.reject(new Error("Audio device busy"))
    await act(async () => void (await transcription.start()))
    expect(island.get().errors).toMatchObject([{ title: "Couldn't start transcription" }])
  })

  it("leaves focus where it is when it comes back", () => {
    act(() => button("Skip setup for now")!.click())
    const other = document.body.appendChild(document.createElement("button"))
    try {
      other.focus()
      act(() => setup.reset())
      expect(setupCard()).not.toBeNull()
      expect(document.activeElement).toBe(other)
    } finally {
      other.remove()
    }
  })

  describe("closing by keyboard", () => {
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))

    /** Tab to `el`, as the keymap sees it. */
    function tabTo(el: HTMLElement) {
      press(document.activeElement ?? document.body, "Tab")
      el.focus()
      el.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
    }

    /** Space where focus is now must not Take the queued verse. */
    function spaceDoesNotTake() {
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).toBeNull()
    }

    let stop: () => void
    let top: HTMLElement
    const settings = () => top.querySelector("button")!
    beforeEach(() => {
      // The top bar's Settings button stays when the screens go.
      top = document.body.appendChild(document.createElement("header"))
      top.innerHTML = '<button data-tour="settings" data-focus-home aria-label="Settings"></button>'
      useBroadcastStore.setState({
        preview: { reference: "John 3:16", segments: [] },
        program: null,
      })
      stop = startKeymap()
    })
    afterEach(() => {
      stop()
      top.remove()
    })

    it("moves focus to the tour offer when listening started elsewhere ends setup", async () => {
      toSpeech()
      const go = button("Continue")!
      tabTo(go)
      await act(async () => void (await transcription.start()))
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(button("Not now"))
      spaceDoesNotTake()
    })

    it("moves focus to Settings from Skip setup for now", () => {
      const skip = button("Skip setup for now")!
      tabTo(skip)
      act(() => {
        press(skip, " ", "Space")
        skip.click()
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(settings())
      spaceDoesNotTake()
    })

    it("moves focus to Done from Skip while a desk is being edited", () => {
      // In desk edit mode the top bar holds Done, not Settings.
      top.innerHTML = "<button data-focus-home>Done</button>"
      const skip = button("Skip setup for now")!
      tabTo(skip)
      act(() => {
        press(skip, " ", "Space")
        skip.click()
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(top.querySelector("button"))
      spaceDoesNotTake()
    })

    it("hands focus to Settings when the tour from Open Hark ends", async () => {
      await toTry()
      const open = button("Open Hark")!
      tabTo(open)
      act(() => {
        press(open, " ", "Space")
        open.click()
      })
      expect(setupCard()).toBeNull()
      expect(useTour.getState().steps).not.toBeNull()
      act(() => tour.end(true))
      expect(document.activeElement).toBe(settings())
      spaceDoesNotTake()
    })

    it("moves focus to the tour offer from Open Hark when the tour can't start", async () => {
      await toTry()
      act(() => useBroadcastStore.setState({ program: { reference: "John 3:16", segments: [] } }))
      const open = button("Open Hark")!
      tabTo(open)
      act(() => {
        press(open, " ", "Space")
        open.click()
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(button("Not now"))
    })

    it("moves focus to Settings from Open Hark when the tour was offered before", async () => {
      useSettingsStore.setState({ tourOffered: true })
      await toTry()
      const open = button("Open Hark")!
      tabTo(open)
      act(() => {
        press(open, " ", "Space")
        open.click()
      })
      expect(setupCard()).toBeNull()
      expect(offerCard()).toBeNull()
      expect(document.activeElement).toBe(settings())
      spaceDoesNotTake()
    })

    it("hands focus to Settings when the tour from Open Hark anyway ends", async () => {
      vi.useFakeTimers()
      await toTry()
      await act(async () => vi.advanceTimersByTimeAsync(15_000))
      const anyway = button("Open Hark anyway")!
      tabTo(anyway)
      act(() => {
        press(anyway, " ", "Space")
        anyway.click()
      })
      expect(setupCard()).toBeNull()
      expect(useTour.getState().steps).not.toBeNull()
      act(() => tour.end(true))
      expect(document.activeElement).toBe(settings())
      spaceDoesNotTake()
    })

    it("moves focus to Settings from the tour offer's Not now", async () => {
      await toTry()
      // On air, so the tour waits and the offer shows instead.
      act(() => useBroadcastStore.setState({ program: { reference: "John 3:16", segments: [] } }))
      act(() => button("Open Hark")!.click())
      act(() => useBroadcastStore.setState({ program: null }))
      const notNow = button("Not now")!
      act(() => (document.activeElement as HTMLElement).blur())
      tabTo(notNow)
      act(() => {
        press(notNow, " ", "Space")
        notNow.click()
      })
      expect(offerCard()).toBeNull()
      expect(document.activeElement).toBe(settings())
      spaceDoesNotTake()
    })
  })

  describe("the tour from the welcome", () => {
    function withTopBar() {
      const top = document.body.appendChild(document.createElement("header"))
      top.dataset.slot = "top-bar"
      top.getClientRects = () => [{}] as unknown as DOMRectList
      return top
    }

    it("starts the tour and counts as the offer", () => {
      const top = withTopBar()
      try {
        act(() => button("Take the tour first")!.click())
        expect(useTour.getState().steps).not.toBeNull()
        expect(useSettingsStore.getState().tourOffered).toBe(true)
        // The screens step aside while the tour runs.
        expect(setupCard()).toBeNull()
      } finally {
        top.remove()
      }
    })

    it("waits while something is on air", () => {
      act(() => useBroadcastStore.setState({ program: { reference: "John 3:16", segments: [] } }))
      expect(button("Take the tour first")!.disabled).toBe(true)
      expect(button("Take the tour first")!.title).toBe(
        "The tour can start once nothing is on air.",
      )
    })
  })
})

describe("the tour offer after setup", () => {
  /** Finish setup while something is on air, so the offer shows in place of the tour. */
  async function finish() {
    await toTry()
    act(() => useBroadcastStore.setState({ program: { reference: "John 3:16", segments: [] } }))
    act(() => button("Open Hark")!.click())
    act(() => useBroadcastStore.setState({ program: null }))
  }

  it("is offered once, right after setup", async () => {
    expect(tourOffer(true, false, false)).toBe(false)
    expect(tourOffer(true, true, true)).toBe(false)
    expect(tourOffer(true, false, true)).toBe(true)

    await finish()
    expect(offerCard()?.textContent).toContain("Hark is set up")
    act(() => button("Not now")!.click())
    expect(useSettingsStore.getState().tourOffered).toBe(true)
    expect(offerCard()).toBeNull()
  })

  it("describes Not now and Take the tour with the offer, or why it waits", async () => {
    /** What a screen reader says after the button's name. */
    const description = (b: HTMLElement) =>
      (b.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim()
    await finish()
    const offer = "Want a short walk around the live screen? Six stops, about a minute."
    expect(description(button("Not now")!)).toBe(offer)
    expect(description(button("Take the tour")!)).toBe(offer)
    act(() => useBroadcastStore.setState({ program: { reference: "John 3:16", segments: [] } }))
    expect(description(button("Not now")!)).toBe("The tour can start once nothing is on air.")
  })

  it("waits while something is on air and isn't used up by it", async () => {
    await finish()
    const verse: VerseRenderData = { reference: "John 3:16", segments: [] }
    act(() => useBroadcastStore.setState({ program: verse }))
    expect(offerCard()?.textContent).toContain("The tour can start once nothing is on air.")
    expect(button("Take the tour")!.disabled).toBe(true)
    expect(useSettingsStore.getState().tourOffered).toBe(false)
  })

  it("is offered when the island's Start listening finishes setup on an early screen", async () => {
    toSpeech()
    await act(async () => void (await transcription.start()))
    expect(useSettingsStore.getState().setupDone).toBe(true)
    // Nothing is left asking for the mic check, which would open the mic again.
    expect(useSetup.getState().choosingMic).toBe(false)
    expect(setupCard()).toBeNull()
    expect(offerCard()?.textContent).toContain("Hark is set up")
  })

  it("isn't offered when setup finishes elsewhere after Skip", async () => {
    act(() => button("Skip setup for now")!.click())
    await act(async () => void (await transcription.start()))
    expect(useSettingsStore.getState().setupDone).toBe(true)
    expect(offerCard()).toBeNull()
  })

  it("starts the tour and counts as the offer", async () => {
    const top = document.body.appendChild(document.createElement("header"))
    top.dataset.slot = "top-bar"
    top.getClientRects = () => [{}] as unknown as DOMRectList
    await finish()
    act(() => button("Take the tour")!.click())
    expect(useTour.getState().steps).not.toBeNull()
    expect(useSettingsStore.getState().tourOffered).toBe(true)
    // The offer steps aside while the tour runs.
    expect(offerCard()).toBeNull()
    top.remove()
  })

  it("lets a Deepgram REST fallback finish past 20 seconds and explains late words in Try it", async () => {
    vi.useFakeTimers()
    starts.next = () => Promise.resolve(null)
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await toTry()

    // Still waiting past 20 s so Deepgram's socket tries + REST verdict can finish.
    await act(async () => vi.advanceTimersByTimeAsync(25_000))
    expect(button("Starting…")).toBeDefined()
    expect(stopped()).toBe(false)

    await act(async () => {
      emit("stt_late", "Deepgram's live connection is blocked.")
      heard()
    })
    expect(useSetup.getState().listening).toBe(true)
    expect(host.textContent).toContain("words late")

    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    expect(host.textContent).toContain("Words are arriving late")
    expect(host.textContent).not.toContain("Hark can't hear you")
    expect(host.textContent).toContain("Listening, words late")
    expect(host.textContent).not.toContain("Not hearing anything")

    // Its way out goes back to Hearing, with this computer chosen and ready.
    act(() => button("Use speech on this computer")!.click())
    expect(radio("speech-whisper")?.getAttribute("aria-checked")).toBe("true")
    expect(button("Continue")!.disabled).toBe(false)
  })

  it("does not enable Open Hark when listening stops right after ready resolves", async () => {
    starts.next = () => Promise.resolve(null)
    await toTry()
    // Ready resolves, then the provider ends in the same tick before readyInTime handles it.
    await act(async () => {
      emit("stt_connected")
      heard()
      emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })
    })
    expect(useSetup.getState().listening).toBe(false)
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(button("Open Hark")).toBeUndefined()
    expect(setupStatus()?.textContent).toContain("socket closed")
  })

  it("does not enable Open Hark when listening stops between readyInTime returning and startTry committing", async () => {
    starts.next = () => Promise.resolve(null)
    await toTry()
    await act(async () => {
      emit("stt_connected")
      heard()
      // Schedule stt_ended after Promise.race + readyInTime's return microtasks
      // so it lands right before startTry's continuation commits listening/setupDone.
      queueMicrotask(() =>
        queueMicrotask(() =>
          emit("stt_ended", { error: "socket closed late", translation_id: 1, revision: 1 }),
        ),
      )
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(useSetup.getState().listening).toBe(false)
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(button("Open Hark")).toBeUndefined()
    expect(setupStatus()?.textContent).toContain("socket closed late")
  })

  it("drops practice phrases that arrive after Back while Try it's start is still pending", async () => {
    let reply: (() => void) | undefined
    starts.next = () => new Promise<void>((r) => (reply = r))
    try {
      await toTry()
      const pending = transcription.session()
      // Leave Try it while start_transcription is still in flight.
      act(() => button("Back")!.click())
      act(() => button("Skip setup for now")!.click())
      // A final arrives from the canceled practice session before start_transcription replies.
      await act(async () => {
        emit(
          "transcript_final",
          {
            text: "late practice after back",
            is_final: true,
            confidence: 0.9,
          },
          pending,
        )
      })
      // Never even briefly visible in the desk Transcript.
      expect(useTranscriptStore.getState().segments).toEqual([])
      await act(async () => reply?.())
      reply = undefined
      expect(useTranscriptStore.getState().segments).toEqual([])
    } finally {
      await act(async () => reply?.())
    }
  })

  it("never restarts a canceled Try it start on a mic change or puts a verse On screen", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + 60_000)
    const stopMic = startMicWatch()
    const stopDetect = startDetectionEvents()
    let reply: (() => void) | undefined
    try {
      starts.next = () => {
        starts.next = () => {
          listening()
          return Promise.resolve(null)
        }
        return new Promise<void>((r) => (reply = r))
      }
      act(() => useSettingsStore.setState({ autoTake: true }))
      await toTry()
      const pending = transcription.session()
      // Back to mic step while start_transcription is still pending, pick another mic, then Skip.
      act(() => button("Back")!.click())
      act(() => button("Back")!.click())
      act(() => button("Back")!.click())
      act(() => button("Back")!.click())
      act(() => useSettingsStore.setState({ audioDeviceId: "usb-2" }))
      act(() => button("Skip setup for now")!.click())
      // Now the canceled start replies.
      await act(async () => reply?.())
      reply = undefined
      await act(async () => Promise.resolve())
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
      // Neither the canceled session nor any current session event reaches On screen.
      const eligible = {
        ...detection("John 3:16"),
        translation_id: useBibleStore.getState().activeTranslationId,
        auto_queued: true,
      }
      await act(async () => {
        emit("verse_detections", [eligible], pending)
      })
      expect(useBroadcastStore.getState().program).toBeNull()
      // Confirm the same harness really auto-takes for a real service session.
      await act(async () => void (await transcription.start()))
      await act(async () => emit("verse_detections", [eligible]))
      expect(useBroadcastStore.getState().program?.reference).toContain("John 3:16")
    } finally {
      await act(async () => reply?.())
      await act(async () => transcription.stop())
      stopDetect()
      stopMic()
      vi.useRealTimers()
    }
  })

  it("hides practice words from Transcript immediately when skipping directly from Try it", async () => {
    let reply: (() => void) | undefined
    starts.next = () => new Promise<void>((r) => (reply = r))
    try {
      await toTry()
      // Skip directly from Try it while start_transcription is still pending.
      act(() => button("Skip setup for now")!.click())
      await act(async () => {
        emit("transcript_partial", {
          text: "practice partial after skip",
          is_final: false,
          confidence: 0.9,
        })
        emit("transcript_final", {
          text: "practice final after skip",
          is_final: true,
          confidence: 0.9,
        })
      })
      expect(useTranscriptStore.getState().currentPartial).toBe("")
      expect(useTranscriptStore.getState().segments).toEqual([])
      await act(async () => reply?.())
      reply = undefined
    } finally {
      await act(async () => reply?.())
      await act(async () => transcription.stop())
    }
  })

  it("does not post a stale error to the island when Back then Skip abandons a failing start", async () => {
    // Every stop sent is held until the test lets it reply, and all of them
    // reply in teardown so no later test waits behind a leftover stop.
    const held: (() => void)[] = []
    const reply = () => held.splice(0).forEach((r) => r())
    const usual = invoke.getMockImplementation()!
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<null>((r) => held.push(() => r(null)))
        : usual(cmd),
    )
    try {
      starts.next = () => Promise.resolve(null)
      await toTry()
      // Provider fails, readyInTime starts stopping and waits for stop_transcription.
      await act(async () => emit("stt_error", "WebSocket closed"))
      // Operator abandons the failed attempt with Back, then skips setup before stop replies.
      act(() => button("Back")!.click())
      act(() => button("Skip setup for now")!.click())
      await act(async () => reply())
      expect(island.get().errors).toEqual([])
    } finally {
      await act(async () => reply())
      invoke.mockImplementation(usual)
    }
  })

  it.each([
    ["stt_error", () => emit("stt_error", "WebSocket closed")],
    [
      "stt_ended",
      () => emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 }),
    ],
  ])(
    "drops a buffered early %s startup error when Back abandons the pending start before Skip",
    async (_, fail) => {
      let reply: (() => void) | undefined
      starts.next = () => new Promise<void>((r) => (reply = r))
      try {
        await toTry()
        // Failure arrives before start_transcription replies, buffering ownFailure.
        await act(async () => fail())
        // Operator leaves with Back, then skips setup.
        act(() => button("Back")!.click())
        act(() => button("Skip setup for now")!.click())
        await act(async () => reply?.())
        reply = undefined
        expect(island.get().errors).toEqual([])
      } finally {
        await act(async () => reply?.())
        await act(async () => transcription.stop())
      }
    },
  )

  it("never snapshots practice words for a sermon summary when the provider drops", async () => {
    resetSermonState()
    const stopSermon = startSermonLoop()
    try {
      act(() => useCloudStore.setState({ phase: "signedIn", email: "ama@example.com" }))
      await toTry()
      await act(async () =>
        emit("transcript_final", {
          text: "practice words before provider drop",
          is_final: true,
          confidence: 0.9,
        }),
      )
      await act(async () =>
        emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 }),
      )
      act(() => button("Skip setup for now")!.click())
      invoke.mockClear()
      await act(async () => sermon.refresh())
      expect(invoke).not.toHaveBeenCalledWith("cloud_summarize", expect.anything())
    } finally {
      stopSermon()
      resetSermonState()
      act(() => useCloudStore.setState({ phase: "unknown", email: null }))
    }
  })

  it("does not reopen the mic when Skip runs during Back, Continue while the old stop is pending", async () => {
    // Every stop sent is held until the test lets it reply, and all of them
    // reply in teardown so no later test waits behind a leftover stop.
    const held: (() => void)[] = []
    const reply = () => held.splice(0).forEach((r) => r())
    const usual = invoke.getMockImplementation()!
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<null>((r) => held.push(() => r(null)))
        : usual(cmd),
    )
    try {
      await toTry()
      invoke.mockClear()
      // Back sends stop_transcription (pending), Continue queues a new practice start, Skip abandons it.
      act(() => button("Back")!.click())
      await act(async () => button("Continue")!.click())
      act(() => button("Skip setup for now")!.click())
      await act(async () => reply())
      await act(async () => Promise.resolve())
      expect(invoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    } finally {
      await act(async () => reply())
      invoke.mockImplementation(usual)
      await act(async () => transcription.stop())
    }
  })

  it("does not let Back's pending stop wipe the next Try it attempt's words or error ownership", async () => {
    // Every stop sent is held until the test lets it reply, and all of them
    // reply in teardown so no later test waits behind a leftover stop.
    const held: (() => void)[] = []
    const reply = () => held.splice(0).forEach((r) => r())
    const usual = invoke.getMockImplementation()!
    invoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<null>((r) => held.push(() => r(null)))
        : usual(cmd),
    )
    try {
      await toTry()
      // Back starts stop_transcription (pending), Continue returns to Try it before stop replies.
      act(() => button("Back")!.click())
      await act(async () => button("Continue")!.click())
      await act(async () => reply())
      await act(async () => Promise.resolve())
      // The retried Try it session must still display its words.
      await act(async () =>
        emit("transcript_final", {
          text: "retried practice words",
          is_final: true,
          confidence: 0.9,
        }),
      )
      expect(host.textContent).toContain("retried practice words")
    } finally {
      await act(async () => reply())
      invoke.mockImplementation(usual)
      await act(async () => transcription.stop())
    }
  })

  it("does not start the island Service clock or sermon timer during practice", async () => {
    resetSermonState()
    const stopSermon = startSermonLoop()
    try {
      starts.next = () => Promise.resolve(null)
      await toTry()
      // Connected, waiting for mic audio.
      await act(async () => emit("stt_connected"))
      expect(island.get().serviceStart).toBe(0)
      act(() => button("Skip setup for now")!.click())
      act(() => useSermonSummaryStore.getState().setEnabled(true))
      expect(island.get().serviceStart).toBe(0)
      expect(useSermonSummaryStore.getState().startedAt).toBeNull()
    } finally {
      act(() => useSermonSummaryStore.getState().setEnabled(false))
      stopSermon()
      resetSermonState()
      await act(async () => transcription.stop())
    }
  })

  it("drops practice phrases already received from Transcript on Open Hark", async () => {
    await toTry()
    await act(async () =>
      emit("transcript_final", {
        text: "practice John 3 16",
        is_final: true,
        confidence: 0.9,
      }),
    )
    expect(useTranscriptStore.getState().segments.map((s) => s.text)).toEqual([
      "practice John 3 16",
    ])
    await act(async () => button("Open Hark")!.click())
    expect(useTranscriptStore.getState().segments).toEqual([])
  })

  it("keeps Try it listening when stt_late or mic recovery lands right after an error settles ready", async () => {
    starts.next = () => Promise.resolve(null)
    await toTry()
    // Both fire in the same tick before readyInTime's continuation runs.
    await act(async () => {
      emit("stt_error", "WebSocket closed")
      emit("stt_late", "Using backup connection")
      heard()
    })
    expect(useSetup.getState().listening).toBe(true)
    expect(useSetup.getState().error).toBeNull()
    expect(stopped()).toBe(false)
  })

  it("explains on the island when mic loss ends a skipped Try it start", async () => {
    starts.next = () => Promise.resolve(null)
    await toTry()
    act(() => button("Skip setup for now")!.click())
    await act(async () => emit("audio_source_lost", null))
    expect(stopped()).toBe(true)
    expect(island.get().problem).toBeNull()
    expect(JSON.stringify(island.get().errors)).toContain("Hark did not start listening")
  })
})
