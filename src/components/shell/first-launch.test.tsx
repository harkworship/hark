// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, starts, handlers, emit, heard, listening, live } = vi.hoisted(() => {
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
  const invoke = vi.fn((cmd: string) =>
    cmd === "start_transcription" ? starts.next() : Promise.resolve([]),
  )
  return { invoke, starts, handlers, emit, heard, listening, live }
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

import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { startTranscriptionEvents, transcription } from "@/engine/transcription"
import {
  CONNECT_WAIT_MS,
  WHISPER_WAIT_MS,
  setup,
  setupShowing,
  tourOffer,
  useSetup,
} from "@/lib/first-launch"
import { tour, useTour } from "@/lib/tour"
import { useAudioStore } from "@/stores/audio-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { VerseRenderData } from "@/types"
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
  island.reset()
  invoke.mockClear()
  stopEvents = startTranscriptionEvents()
  starts.next = () => {
    listening()
    return Promise.resolve(null)
  }
  useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
  useAudioStore.setState({ sourceLost: false })
  useSettingsStore.setState({
    setupDone: false,
    tourOffered: false,
    deepgramApiKey: null,
    audioDeviceId: null,
    sttProvider: "whisper",
  })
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
const setupCard = () => host.querySelector('[data-slot="first-launch"]')
const setupStatus = () => host.querySelector('[data-slot="setup-error"][role="status"]')
const offerCard = () => host.querySelector('[data-slot="tour-offer"]')
const startCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === "start_transcription")

async function startListening() {
  await act(async () => button("Start listening")!.click())
}

/** Steps 1 and 2 with speech on this computer. */
function readyOffline() {
  act(() => button("Choose microphone")!.click())
  act(() => button("Use this mic")!.click())
  act(() => button("No key? Try speech on this computer")!.click())
}

const stopped = () => invoke.mock.calls.some(([cmd]) => cmd === "stop_transcription")

/** Nothing about it on the island: setup says it, once. */
function islandQuiet() {
  expect(island.get().errors).toEqual([])
  expect(island.get().notice).toBeNull()
  expect(island.get().problem).toBeNull()
}

describe("first launch setup", () => {
  it("shows on a fresh install with step 3 locked", () => {
    expect(setupShowing()).toBe(true)
    expect(setupCard()?.textContent).toContain("Get Hark ready")
    expect(setupCard()?.textContent).toContain("Choose your microphone")
    expect(setupCard()?.textContent).toContain("Connect speech recognition")
    expect(button("Start listening")!.disabled).toBe(true)
    expect(host.querySelector('[aria-label="Locked"]')).not.toBeNull()
    expect(host.textContent).toContain("Complete steps 1 and 2 to unlock.")
  })

  it("dims the window behind the card, under the island", () => {
    const scrim = host.querySelector('[data-slot="first-launch-scrim"]')
    expect(scrim?.contains(setupCard())).toBe(true)
    expect(scrim?.className).toMatch(/\bbg-black\/55\b/)
    // The island is z-40, so its Start listening stays lit above the scrim.
    expect(scrim?.className).toMatch(/\bz-30\b/)
    // It takes the clicks meant for what it dims.
    expect(scrim?.className).not.toMatch(/pointer-events-none/)

    act(() => button("Hide for now")!.click())
    expect(host.querySelector('[data-slot="first-launch-scrim"]')).toBeNull()
  })

  it("doesn't show once setup is done", () => {
    act(() => useSettingsStore.setState({ setupDone: true }))
    expect(setupCard()).toBeNull()
    expect(offerCard()).toBeNull()
  })

  it("puts itself away for now with Hide for now", () => {
    act(() => button("Hide for now")!.click())
    expect(setupCard()).toBeNull()
    expect(setupShowing()).toBe(false)
    // Only for now: setup still isn't done, so it shows when Hark next starts.
    expect(useSettingsStore.getState().setupDone).toBe(false)
  })

  it("opens the mic list and level bar, then marks step 1 done", () => {
    act(() => button("Choose microphone")!.click())
    expect(host.querySelector('[aria-label="Microphone"]')).not.toBeNull()
    expect(host.querySelector('[role="meter"]')).not.toBeNull()
    act(() => button("Use this mic")!.click())
    expect(host.textContent).toContain("System default")
    expect(button("Change")).toBeDefined()
    expect(host.querySelectorAll('[aria-label="Done"]')).toHaveLength(1)
  })

  it("unlocks step 3 with a saved key and finishes for good", async () => {
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    expect(button("Start listening")!.disabled).toBe(true)
    // KeyField saves a key only once it passes its check.
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    expect(button("Start listening")!.disabled).toBe(false)

    await startListening()
    const s = useSettingsStore.getState()
    expect(s.setupDone).toBe(true)
    expect(s.sttProvider).toBe("deepgram")
    expect(startCalls()).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(setupCard()).toBeNull()
  })

  it("can try speech on this computer instead of a key", async () => {
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => button("No key? Try speech on this computer")!.click())
    // It can't promise Whisper is in this copy of Hark.
    expect(host.textContent).not.toContain("No key needed")
    expect(host.textContent).toContain("if this copy of Hark includes it")
    await startListening()
    expect(useSettingsStore.getState().sttProvider).toBe("whisper")
    expect(useSettingsStore.getState().setupDone).toBe(true)
  })

  it("isn't done until Hark is listening", async () => {
    let answer: (rows: unknown) => void = () => {}
    starts.next = () => new Promise((r) => (answer = r))
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await startListening()
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupCard()).not.toBeNull()
    expect(button("Starting…")!.getAttribute("aria-disabled")).toBe("true")
    // The start command returns before Deepgram's socket is open.
    await act(async () => answer(null))
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(button("Starting…")!.getAttribute("aria-disabled")).toBe("true")
    await act(async () => emit("stt_connected"))
    // Connected, but no sound from the mic yet.
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(button("Starting…")!.getAttribute("aria-disabled")).toBe("true")
    await act(async () => heard())
    expect(useSettingsStore.getState().setupDone).toBe(true)
    expect(setupCard()).toBeNull()
  })

  it("stays open with the reason when speech fails after the start returns", async () => {
    starts.next = () => Promise.resolve(null)
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await startListening()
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
    expect(button("Start listening")!.disabled).toBe(false)
    expect(offerCard()).toBeNull()
  })

  it("stops and says so when the speech service never answers", async () => {
    vi.useFakeTimers()
    starts.next = () => Promise.resolve(null)
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await startListening()
    await act(async () => vi.advanceTimersByTimeAsync(CONNECT_WAIT_MS - 1))
    expect(button("Starting…")).toBeDefined()

    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(invoke.mock.calls.some(([cmd]) => cmd === "stop_transcription")).toBe(true)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupStatus()?.textContent).toContain("The speech service didn't connect.")
  })

  it("does not stop a session the operator started, when its own session ended as theirs began", async () => {
    starts.next = () => Promise.resolve(null)
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await startListening()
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

  it("stays with the reason when Hark can't start listening", async () => {
    starts.next = () =>
      Promise.reject(new Error("Whisper model not found. Run: bun run download:whisper"))
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => button("No key? Try speech on this computer")!.click())
    await startListening()
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(useSetup.getState().finished).toBe(false)
    // A routine failure is said politely. Alerts are for crashes and lost screens.
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(setupStatus()?.textContent).toContain(
      "Speech on this computer isn't included in this copy of Hark.",
    )
    expect(offerCard()).toBeNull()

    // Back to a key, which can then start.
    const keyInstead = [...setupStatus()!.querySelectorAll("button")][0]
    act(() => (keyInstead as HTMLButtonElement).click())
    expect(setupStatus()?.textContent).toBe("")
    expect(button("No key? Try speech on this computer")).toBeDefined()
    starts.next = () => {
      listening()
      return Promise.resolve(null)
    }
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await startListening()
    expect(useSettingsStore.getState().sttProvider).toBe("deepgram")
    expect(useSettingsStore.getState().setupDone).toBe(true)
  })

  it("isn't done when the mic can't open, though the speech service connects", async () => {
    starts.next = () => {
      emit("stt_connected")
      emit("audio_source_lost")
      emit("audio_level", { rms: 0, peak: 0 })
      return Promise.resolve(null)
    }
    readyOffline()
    await startListening()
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
    readyOffline()
    const old = live.session()
    await startListening()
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
    readyOffline()
    await startListening()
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
    readyOffline()
    await startListening()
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
    act(() => button("Hide for now")!.click())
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
    readyOffline()
    await startListening()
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
    readyOffline()
    await startListening()
    await act(async () => vi.advanceTimersByTimeAsync(CONNECT_WAIT_MS))
    expect(button("Starting…")).toBeDefined()
    await act(async () => emit("stt_connected"))
    await act(async () => vi.advanceTimersByTimeAsync(WHISPER_WAIT_MS - CONNECT_WAIT_MS))
    expect(useSettingsStore.getState().setupDone).toBe(false)
    expect(setupStatus()?.textContent).toContain("Hark didn't get any sound from the microphone.")
    expect(stopped()).toBe(true)
  })

  it("says a start that fails only on the card", async () => {
    starts.next = () => Promise.reject(new Error("Audio device busy"))
    readyOffline()
    await startListening()
    expect(setupStatus()?.textContent).toContain(
      "Hark couldn't start listening. Error: Audio device busy",
    )
    islandQuiet()
  })

  it("says the speech service ending during setup only on the card", async () => {
    starts.next = () => Promise.resolve(null)
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    await startListening()
    await act(async () =>
      emit("stt_ended", {
        error: "Max reconnection attempts reached: HTTP 401",
        translation_id: 1,
        revision: 1,
      }),
    )
    expect(setupStatus()?.textContent).toContain("HTTP 401")
    islandQuiet()
  })

  describe("a start whose card was hidden while it was starting", () => {
    const startThenHide = async () => {
      readyOffline()
      await startListening()
      act(() => button("Hide for now")!.click())
    }

    it("says a failed start on the island", async () => {
      let fail: (e: Error) => void = () => {}
      starts.next = () => new Promise((_, reject) => (fail = reject))
      await startThenHide()
      await act(async () => fail(new Error("Audio device busy")))
      expect(island.get().errors).toMatchObject([{ title: "Could not start transcription" }])
    })

    it("says the speech service ending on the island", async () => {
      starts.next = () => Promise.resolve(null)
      await startThenHide()
      await act(async () =>
        emit("stt_ended", { error: "HTTP 401", translation_id: 1, revision: 1 }),
      )
      expect(island.get().errors).toMatchObject([{ detail: "HTTP 401" }])
    })

    it("says a start that times out on the island", async () => {
      vi.useFakeTimers()
      starts.next = () => Promise.resolve(null)
      await startThenHide()
      await act(async () => vi.advanceTimersByTimeAsync(WHISPER_WAIT_MS))
      expect(island.get().errors).toMatchObject([{ title: "Hark did not start listening" }])
    })
  })

  it("is done once Hark listens from anywhere, after Hide for now", async () => {
    act(() => button("Hide for now")!.click())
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
    act(() => button("Hide for now")!.click())
    starts.next = () => Promise.reject(new Error("Audio device busy"))
    await act(async () => void (await transcription.start()))
    expect(island.get().errors).toMatchObject([{ title: "Could not start transcription" }])
  })

  it("takes focus on its heading when it opens, and Space still takes", () => {
    const heading = host.querySelector("#setup-title")
    expect(document.activeElement).toBe(heading)
    const verse = { reference: "John 3:16", segments: [] }
    useBroadcastStore.setState({ preview: verse, program: null })
    const stop = startKeymap()
    try {
      act(() => {
        heading!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: " ",
            code: "Space",
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      expect(useBroadcastStore.getState().program).toBe(verse)
    } finally {
      stop()
    }
  })

  it("moves focus on from Use this mic, so the next Space doesn't take", () => {
    act(() => button("No key? Try speech on this computer")!.click())
    act(() => button("Choose microphone")!.click())
    const verse = { reference: "John 3:16", segments: [] }
    useBroadcastStore.setState({ preview: verse, program: null })
    const stop = startKeymap()
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))
    try {
      // Tab to the button, as the keymap sees it, then press it with Space.
      const use = button("Use this mic")!
      press(document.activeElement ?? document.body, "Tab")
      use.focus()
      use.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      act(() => {
        press(use, " ", "Space")
        use.click()
      })
      expect(use.isConnected).toBe(false)
      expect(document.activeElement).toBe(button("Use a key instead"))

      // The next Space presses the focused button, never Take.
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).toBeNull()
    } finally {
      stop()
    }
  })

  describe("switching speech by keyboard", () => {
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))

    /** Tab to `name`, as the keymap sees it, then press it with Space. */
    function tabAndPress(name: string) {
      const el = button(name)!
      press(document.activeElement ?? document.body, "Tab")
      el.focus()
      el.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      act(() => {
        press(el, " ", "Space")
        el.click()
      })
      expect(el.isConnected).toBe(false)
    }

    /** Space where focus is now must not Take the queued verse. */
    function spaceDoesNotTake() {
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).toBeNull()
    }

    let stop: () => void
    beforeEach(() => {
      useBroadcastStore.setState({
        preview: { reference: "John 3:16", segments: [] },
        program: null,
      })
      stop = startKeymap()
    })
    afterEach(() => stop())

    it("moves focus on from Try speech on this computer", () => {
      tabAndPress("No key? Try speech on this computer")
      expect(document.activeElement).toBe(button("Use a key instead"))
      spaceDoesNotTake()
    })

    it("moves focus to the mic list from Choose microphone", () => {
      tabAndPress("Choose microphone")
      expect(document.activeElement).toBe(host.querySelector("#setup-mic"))
      spaceDoesNotTake()
    })

    it("moves focus to the mic list from Change", () => {
      act(() => button("Choose microphone")!.click())
      act(() => button("Use this mic")!.click())
      act(() => (document.activeElement as HTMLElement).blur())
      tabAndPress("Change")
      expect(document.activeElement).toBe(host.querySelector("#setup-mic"))
      spaceDoesNotTake()
    })

    it("lets Space Take after a mouse click on Try speech once a tabbed control went alone", () => {
      // A tabbed control goes on its own, then a webview that doesn't focus a
      // clicked button clicks Try speech. switchSpeech passes a `from` that has
      // gone too, but the click cleared the stale tabbed control first.
      const stale = host.appendChild(document.createElement("button"))
      press(document.activeElement ?? document.body, "Tab")
      stale.focus()
      stale.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      stale.remove()
      const trySpeech = button("No key? Try speech on this computer")!
      trySpeech.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      act(() => trySpeech.click())
      expect(document.activeElement).toBe(button("Use a key instead"))
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).not.toBeNull()
    })

    it("moves focus on from Use a key instead", () => {
      act(() => button("No key? Try speech on this computer")!.click())
      // The click left focus on Use a key instead. Tab to it afresh.
      act(() => (document.activeElement as HTMLElement).blur())
      tabAndPress("Use a key instead")
      expect(document.activeElement).toBe(host.querySelector('[data-key-service="deepgram"]'))
      spaceDoesNotTake()
    })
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
      // The top bar's Settings button stays when a card goes.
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

    it("moves focus to Settings from Hide for now", () => {
      const hide = button("Hide for now")!
      tabTo(hide)
      act(() => {
        press(hide, " ", "Space")
        hide.click()
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(settings())
      spaceDoesNotTake()
    })

    it("moves focus to the tour offer from Start listening", async () => {
      readyOffline()
      act(() => (document.activeElement as HTMLElement).blur())
      const start = button("Start listening")!
      tabTo(start)
      await act(async () => {
        press(start, " ", "Space")
        start.click()
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(button("Not now"))
      spaceDoesNotTake()
    })

    it("moves focus to Settings from Start listening when the tour was offered before", async () => {
      useSettingsStore.setState({ tourOffered: true })
      readyOffline()
      act(() => (document.activeElement as HTMLElement).blur())
      const start = button("Start listening")!
      tabTo(start)
      await act(async () => {
        press(start, " ", "Space")
        start.click()
      })
      expect(setupCard()).toBeNull()
      expect(offerCard()).toBeNull()
      expect(document.activeElement).toBe(settings())
      spaceDoesNotTake()
    })

    it("leaves focus where the operator put it while Hark started", async () => {
      readyOffline()
      starts.next = () => {
        settings().focus()
        listening()
        return Promise.resolve(null)
      }
      await startListening()
      expect(offerCard()).not.toBeNull()
      expect(document.activeElement).toBe(settings())
    })

    it("doesn't move focus to the top bar when Hark can't start listening", async () => {
      readyOffline()
      starts.next = () => {
        // The operator clicked the empty page while Hark tried to start.
        ;(document.activeElement as HTMLElement | null)?.blur()
        return Promise.reject(new Error("no mic"))
      }
      await startListening()
      expect(setupCard()).not.toBeNull()
      expect(document.activeElement).toBe(document.body)
    })

    it("keeps focus on Start listening while Hark starts, and a second press does nothing", async () => {
      readyOffline()
      let answer: (rows: unknown) => void = () => {}
      starts.next = () => new Promise((r) => (answer = r))
      act(() => (document.activeElement as HTMLElement).blur())
      const start = button("Start listening")!
      tabTo(start)
      await act(async () => start.click())
      // A disabled button would lose focus to the page in a browser.
      expect(button("Starting…")).toBe(start)
      expect(start.disabled).toBe(false)
      expect(document.activeElement).toBe(start)
      await act(async () => start.click())
      expect(startCalls()).toHaveLength(1)
      spaceDoesNotTake()
      await act(async () => {
        listening()
        answer(null)
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(button("Not now"))
    })

    it("keeps Space from Taking when the operator tabs to another card control while Hark starts", async () => {
      readyOffline()
      let answer: (rows: unknown) => void = () => {}
      starts.next = () => new Promise((r) => (answer = r))
      act(() => (document.activeElement as HTMLElement).blur())
      const start = button("Start listening")!
      tabTo(start)
      await act(async () => {
        press(start, "Enter")
        start.click()
      })
      // Shift+Tab back up the card to the mic step's Change.
      tabTo(button("Change")!)
      await act(async () => {
        listening()
        answer(null)
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(button("Not now"))
      spaceDoesNotTake()
      act(() => {
        press(document.activeElement!, "Enter")
      })
      expect(useBroadcastStore.getState().program).toBeNull()
    })

    it("keeps Space from Taking when the operator clicks Start listening, then tabs within the card", async () => {
      readyOffline()
      let answer: (rows: unknown) => void = () => {}
      starts.next = () => new Promise((r) => (answer = r))
      const start = button("Start listening")!
      start.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      await act(async () => {
        start.focus()
        start.click()
      })
      // The click left the keys with Take. Tab moves them to the card's Change.
      tabTo(button("Change")!)
      await act(async () => {
        listening()
        answer(null)
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(button("Not now"))
      spaceDoesNotTake()
    })

    it("lets Space Take after a click on Start listening that follows a tabbed control going", async () => {
      readyOffline()
      let answer: (rows: unknown) => void = () => {}
      starts.next = () => new Promise((r) => (answer = r))
      const gone = document.body.appendChild(document.createElement("button"))
      tabTo(gone)
      act(() => gone.remove())
      // In WebKit a click does not focus a button, so focus stays on the page.
      const start = button("Start listening")!
      start.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      await act(async () => start.click())
      expect(document.activeElement).toBe(document.body)
      await act(async () => {
        listening()
        answer(null)
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(button("Not now"))
      act(() => {
        press(document.activeElement!, " ", "Space")
      })
      expect(useBroadcastStore.getState().program).not.toBeNull()
    })

    it("moves focus to Done from Hide for now while a desk is being edited", () => {
      // In desk edit mode the top bar holds Done, not Settings.
      top.innerHTML = "<button data-focus-home>Done</button>"
      const hide = button("Hide for now")!
      tabTo(hide)
      act(() => {
        press(hide, " ", "Space")
        hide.click()
      })
      expect(setupCard()).toBeNull()
      expect(document.activeElement).toBe(top.querySelector("button"))
      spaceDoesNotTake()
    })

    it("moves focus to Settings from the tour offer's Not now", async () => {
      readyOffline()
      await startListening()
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

  it("leaves focus where it is when it comes back", () => {
    act(() => button("Hide for now")!.click())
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

  it("closes the mic check when the tour starts from setup", () => {
    const top = document.body.appendChild(document.createElement("header"))
    top.dataset.slot = "top-bar"
    top.getClientRects = () => [{}] as unknown as DOMRectList
    try {
      act(() => button("Choose microphone")!.click())
      expect(useSetup.getState().choosingMic).toBe(true)
      act(() => button("Take the tour")!.click())
      expect(useTour.getState().steps).not.toBeNull()
      // The level bar's mic check runs only while the mic list is open.
      expect(useSetup.getState().choosingMic).toBe(false)
    } finally {
      top.remove()
    }
  })
})

describe("the tour offer after setup", () => {
  async function finish() {
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => button("No key? Try speech on this computer")!.click())
    await startListening()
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
    const offer = "Want a short walk around the live screen? About two minutes."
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

  it("is offered when the island's Start listening finishes setup while the card shows", async () => {
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => button("No key? Try speech on this computer")!.click())
    // Step 3 says "Press Start listening", but the operator uses the island's.
    await act(async () => void (await transcription.start()))
    expect(useSettingsStore.getState().setupDone).toBe(true)
    expect(setupCard()).toBeNull()
    expect(offerCard()?.textContent).toContain("Hark is set up")
  })

  it("isn't offered when setup finishes elsewhere after Hide for now", async () => {
    act(() => button("Hide for now")!.click())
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
})
