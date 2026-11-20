import { beforeEach, describe, expect, it, vi } from "vitest"
import { NOT_RUNNING } from "./not-running"

const mockInvoke = vi.fn()
const mockError = vi.fn()
const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

vi.mock("./notify", () => ({
  notify: { error: (...args: unknown[]) => mockError(...args), warn: vi.fn(), success: vi.fn() },
}))

async function load() {
  vi.resetModules()
  const [transcript, settings, ui, mod] = await Promise.all([
    import("@/stores/transcript-store"),
    import("@/stores/settings-store"),
    import("@/stores/ui-store"),
    import("./transcription"),
  ])
  return {
    transcript: transcript.useTranscriptStore,
    settings: settings.useSettingsStore,
    ui: ui.useUiStore,
    transcription: mod.transcription,
    startEvents: mod.startTranscriptionEvents,
  }
}

beforeEach(() => {
  mockInvoke.mockReset()
  mockError.mockReset()
  handlers.clear()
})

describe("transcription.start", () => {
  it("sends settings to start_transcription and never forwards the key for Whisper", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { settings, transcription } = await load()
    settings.setState({
      sttProvider: "whisper",
      deepgramApiKey: "ignored",
      audioDeviceId: "dev-42",
      gain: 1.5,
    })

    await transcription.start()

    expect(mockInvoke).toHaveBeenCalledWith("start_transcription", {
      apiKey: "",
      deviceId: "dev-42",
      gain: 1.5,
      provider: "whisper",
      logTranscripts: false,
      session: expect.any(Number),
      test: false,
    })
  })

  it("tells the backend a mic test is only a test", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription } = await load()
    await transcription.startTest()
    expect(mockInvoke).toHaveBeenCalledWith(
      "start_transcription",
      expect.objectContaining({ test: true }),
    )
  })

  it("forwards the Deepgram key when Deepgram is the provider", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { settings, transcription } = await load()
    settings.setState({
      sttProvider: "deepgram",
      deepgramApiKey: "dg-live-123",
      audioDeviceId: null,
      gain: 1,
    })

    await transcription.start()

    expect(mockInvoke).toHaveBeenCalledWith(
      "start_transcription",
      expect.objectContaining({ apiKey: "dg-live-123", provider: "deepgram", deviceId: null }),
    )
  })

  it("shows connecting until the backend answers, then transcribing", async () => {
    let resolve: () => void = () => {}
    mockInvoke.mockReturnValue(new Promise<void>((r) => (resolve = r)))
    const { transcript, transcription } = await load()

    const pending = transcription.start()
    expect(transcript.getState().connectionStatus).toBe("connecting")
    expect(transcript.getState().isTranscribing).toBe(false)

    resolve()
    await pending
    expect(transcript.getState().isTranscribing).toBe(true)
  })

  it("asks for the Deepgram key instead of showing an error when it is missing", async () => {
    mockInvoke.mockRejectedValue(
      "No Deepgram API key provided. Set it in Settings or via DEEPGRAM_API_KEY env var.",
    )
    const { transcript, ui, transcription } = await load()

    await transcription.start()

    expect(ui.getState().keyPrompt).toBe("deepgram")
    expect(mockError).not.toHaveBeenCalled()
    expect(transcript.getState().connectionStatus).toBe("error")
  })

  it("reports any other start error", async () => {
    mockInvoke.mockRejectedValue("Whisper model not found")
    const { ui, transcription } = await load()

    await transcription.start()

    expect(ui.getState().keyPrompt).toBeNull()
    expect(mockError).toHaveBeenCalledWith("Could not start transcription", {
      detail: "Whisper model not found",
    })
  })
})

describe("transcription.stop", () => {
  it("resets transcript state", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription } = await load()
    transcript.setState({
      isTranscribing: true,
      currentPartial: "partial",
      connectionStatus: "connected",
    })

    await transcription.stop()

    expect(transcript.getState()).toMatchObject({
      isTranscribing: false,
      currentPartial: "",
      connectionStatus: "disconnected",
    })
    expect(mockError).not.toHaveBeenCalled()
  })

  it("stays quiet when the backend says it was not running", async () => {
    mockInvoke.mockRejectedValue(NOT_RUNNING.transcription)
    const { transcription } = await load()
    await transcription.stop()
    expect(mockError).not.toHaveBeenCalled()
  })

  it("reports other stop errors and still resets", async () => {
    mockInvoke.mockRejectedValue("Audio device disappeared")
    const { transcript, transcription } = await load()
    transcript.setState({
      isTranscribing: true,
      currentPartial: "mid-sentence",
      connectionStatus: "connected",
    })

    await transcription.stop()

    expect(mockError).toHaveBeenCalledWith("Hark couldn't stop listening", {
      detail: "Audio device disappeared",
      id: "stop-failed",
    })
    expect(transcript.getState().isTranscribing).toBe(false)
  })

  it("keeps Start locked after a failed stop until a stop goes through", async () => {
    mockInvoke.mockRejectedValue("IPC bridge closed")
    const { transcript, transcription } = await load()
    await transcription.start()
    await transcription.stop()

    expect(transcription.unconfirmed()).toBe(true)
    expect(transcript.getState().stopError).toBe("IPC bridge closed")

    // Start does nothing while the backend may still be listening.
    mockInvoke.mockReset().mockResolvedValue(undefined)
    await transcription.start()
    await transcription.startTest()
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
    expect(transcript.getState().connectionStatus).toBe("disconnected")

    // Trying the stop again and having it go through unlocks Start.
    await transcription.stop()
    expect(transcription.unconfirmed()).toBe(false)
    expect(transcript.getState().stopError).toBeNull()
    await transcription.start()
    expect(mockInvoke).toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("says again that the stop failed when Start or Test mic is tried", async () => {
    mockInvoke.mockRejectedValue("IPC bridge closed")
    const { transcription } = await load()
    await transcription.stop()

    // The operator closed the notice, then pressed Start and Test mic.
    mockError.mockClear()
    await transcription.start()
    await transcription.startTest()
    expect(mockError).toHaveBeenCalledTimes(2)
    expect(mockError).toHaveBeenLastCalledWith("Hark couldn't stop listening", {
      detail: "IPC bridge closed",
      id: "stop-failed",
    })
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("refuses a start after a failed stop without showing it connecting or taking it over", async () => {
    mockInvoke.mockRejectedValue("IPC bridge closed")
    const { transcript, transcription } = await load()
    await transcription.start()
    const owner = transcription.origin()
    await transcription.stop()
    expect(transcription.unconfirmed()).toBe(true)

    const seen: string[] = []
    const off = transcript.subscribe((s) => seen.push(s.connectionStatus))
    await transcription.start()
    off()
    expect(seen).not.toContain("connecting")
    expect(transcription.origin()).toBe(owner)
  })

  it("keeps the stop error when an earlier stop goes through after a later one failed", async () => {
    let first!: () => void
    mockInvoke
      .mockImplementationOnce(() => new Promise<void>((r) => (first = r)))
      .mockRejectedValueOnce("IPC bridge closed")
    const { transcript, transcription } = await load()
    const earlier = transcription.stop()
    await transcription.stop()
    expect(transcript.getState().stopError).toBe("IPC bridge closed")

    first()
    await earlier
    expect(transcription.unconfirmed()).toBe(true)
    expect(transcript.getState().stopError).toBe("IPC bridge closed")
  })

  it("counts a retry the backend says found nothing running as a confirmed stop", async () => {
    mockInvoke.mockRejectedValue("IPC bridge closed")
    const { transcript, transcription } = await load()
    await transcription.stop()
    expect(transcription.unconfirmed()).toBe(true)

    mockInvoke.mockRejectedValue(NOT_RUNNING.transcription)
    await transcription.stop()
    expect(transcription.unconfirmed()).toBe(false)
    expect(transcript.getState().stopError).toBeNull()
  })

  it("does not send a start that waited on a stop that then failed", async () => {
    let fail: (e: string) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise((_, reject) => (fail = reject))
        : Promise.resolve(undefined),
    )
    const { transcript, transcription } = await load()
    const stopped = transcription.stop()
    const started = transcription.start()
    fail("IPC bridge closed")
    await Promise.all([stopped, started])

    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
    expect(transcription.listening()).toBe(false)
    expect(transcript.getState()).toMatchObject({
      isTranscribing: false,
      connectionStatus: "disconnected",
      stopError: "IPC bridge closed",
    })
  })

  it("stays unlocked when an older stop fails after a newer one went through", async () => {
    let fail: (e: string) => void = () => {}
    let stops = 0
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription" && ++stops === 1
        ? new Promise((_, reject) => (fail = reject))
        : Promise.resolve(undefined),
    )
    const { transcript, transcription } = await load()
    const first = transcription.stop()
    await transcription.stop()
    fail("IPC bridge closed")
    await first

    expect(transcription.unconfirmed()).toBe(false)
    expect(transcript.getState().stopError).toBeNull()
  })
})

describe("transcription.stopAll", () => {
  /**
   * The backend as stop_transcription sees it after a reload: the old
   * webview's session 57 still listens. A numbered stop only stops sessions
   * up to its number, and says "not running" for the rest.
   */
  function backend() {
    const state = { listening: true, reachable: false }
    mockInvoke.mockImplementation((cmd: string, args?: { session?: number }) => {
      if (cmd !== "stop_transcription") return Promise.resolve(undefined)
      if (!state.reachable) return Promise.reject("IPC bridge closed")
      const stops = state.listening && (args?.session === undefined || 57 <= args.session)
      if (!stops) return Promise.reject(NOT_RUNNING.transcription)
      state.listening = false
      return Promise.resolve(undefined)
    })
    return state
  }

  it("keeps Start and Test mic locked after a failed boot stop until a stop with no session goes through", async () => {
    const rust = backend()
    const { transcript, transcription } = await load()

    await transcription.stopAll()
    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {})
    expect(transcription.unconfirmed()).toBe(true)
    expect(transcript.getState().stopError).toBe("IPC bridge closed")

    await transcription.start()
    await transcription.startTest()
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())

    // The retry from this webview carries no session, so it reaches the old one.
    rust.reachable = true
    await transcription.stop()
    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {})
    expect(rust.listening).toBe(false)
    expect(transcription.unconfirmed()).toBe(false)
    expect(transcript.getState().stopError).toBeNull()

    await transcription.start()
    expect(mockInvoke).toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("keeps Start locked when a numbered stop goes through while the failed boot stop was out", async () => {
    let fail: (e: string) => void = () => {}
    mockInvoke.mockImplementation((cmd: string, args?: { session?: number }) => {
      if (cmd !== "stop_transcription") return Promise.resolve(undefined)
      if (args?.session === undefined) return new Promise((_, reject) => (fail = reject))
      // The old webview's session 57 still listens, so a numbered stop from here finds nothing.
      return Promise.reject(NOT_RUNNING.transcription)
    })
    const { transcript, transcription } = await load()
    const boot = transcription.stopAll()

    // Sermon is pressed and stopped again before the boot stop replies.
    const started = transcription.start()
    await transcription.stop()
    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {
      session: expect.any(Number),
    })
    fail("IPC bridge closed")
    await Promise.all([boot, started])

    expect(transcription.unconfirmed()).toBe(true)
    expect(transcript.getState().stopError).toBe("IPC bridge closed")
    await transcription.start()
    await transcription.startTest()
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("keeps Start locked when the retry fails too", async () => {
    backend()
    const { transcription } = await load()
    await transcription.stopAll()
    await transcription.stop()
    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {})
    expect(transcription.unconfirmed()).toBe(true)
    await transcription.start()
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("sends numbered stops again once the boot stop is confirmed", async () => {
    mockInvoke.mockRejectedValue(NOT_RUNNING.transcription)
    const { transcription } = await load()
    await transcription.stopAll()
    expect(transcription.unconfirmed()).toBe(false)
    await transcription.stop()
    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {
      session: expect.any(Number),
    })
  })
})

describe("backend events", () => {
  it("stt_error sets the error state and reports it", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    handlers.get("stt_error")!({
      payload: { session: transcription.session(), data: "WebSocket closed unexpectedly" },
    })

    expect(transcript.getState().connectionStatus).toBe("error")
    expect(mockError).toHaveBeenCalledWith("Transcription error", {
      detail: "WebSocket closed unexpectedly",
    })
  })

  it("stt_ended stops listening when the provider ends on its own", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    transcript.getState().setPartial("for God so")
    handlers.get("stt_ended")!({
      payload: { session: transcription.session(), data: "socket closed" },
    })

    expect(transcript.getState().isTranscribing).toBe(false)
    expect(transcript.getState().currentPartial).toBe("")
    expect(transcript.getState().connectionStatus).toBe("error")
    expect(mockError).toHaveBeenCalledWith("Transcription stopped", { detail: "socket closed" })
  })

  it("stt_ended wins over a start reply that arrives after it", async () => {
    let resolve: () => void = () => {}
    mockInvoke.mockReturnValue(new Promise<void>((r) => (resolve = r)))
    const { transcript, transcription, startEvents } = await load()
    startEvents()

    const pending = transcription.start()
    handlers.get("stt_ended")!({
      payload: { session: transcription.session(), data: "socket closed" },
    })
    resolve()
    await pending

    expect(transcript.getState().isTranscribing).toBe(false)
    expect(transcript.getState().connectionStatus).toBe("error")
  })

  it("ignores an end, error or status from an old run that lands after a new start", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const old = transcription.session()
    // The old provider exits on its own, then the operator listens again
    // before its end reaches the webview.
    await transcription.stop()
    await transcription.start()
    const now = transcription.session()
    handlers.get("stt_connected")!({ payload: { session: now, data: null } })

    handlers.get("stt_ended")!({ payload: { session: old, data: "socket closed" } })
    handlers.get("stt_error")!({ payload: { session: old, data: "socket closed" } })
    handlers.get("stt_disconnected")!({ payload: { session: old, data: null } })

    expect(transcription.session()).toBe(now)
    expect(transcript.getState().isTranscribing).toBe(true)
    expect(transcript.getState().connectionStatus).toBe("connected")
    expect(mockError).not.toHaveBeenCalled()
    // The new run's words still count.
    handlers.get("transcript_final")!({
      payload: { session: now, text: "for God so loved", is_final: true, confidence: 0.9 },
    })
    expect(transcript.getState().segments.map((s) => s.text)).toEqual(["for God so loved"])
  })

  it("transcript_final appends a segment and clears the partial", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const session = transcription.session()
    handlers.get("transcript_partial")!({
      payload: { session, text: "in the beg", is_final: false, confidence: 0.5 },
    })
    expect(transcript.getState().currentPartial).toBe("in the beg")
    handlers.get("transcript_final")!({
      payload: { session, text: "in the beginning", is_final: true, confidence: 0.9 },
    })

    expect(transcript.getState().segments.map((s) => s.text)).toEqual(["in the beginning"])
    expect(transcript.getState().currentPartial).toBe("")
  })

  it("drops a partial from a session that has stopped", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const stopped = transcription.session()
    await transcription.stop()
    handlers.get("transcript_partial")!({
      payload: { session: stopped, text: "and the word", is_final: false, confidence: 0.5 },
    })
    expect(transcript.getState().currentPartial).toBe("")
  })

  it("follows a voice Bible command only from the session it was heard in, never in a mic test", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    const setActiveTranslation = vi.fn()
    useBibleStore.setState({ setActiveTranslation })
    startEvents()
    const say = (session: number) =>
      handlers.get("translation_command")!({
        payload: { session, data: { abbreviation: "WEB", translation_id: 2 } },
      })

    await transcription.start()
    const service = transcription.session()
    say(service)
    expect(setActiveTranslation).toHaveBeenCalledWith(2)

    await transcription.stop()
    say(service)
    await transcription.startTest()
    say(transcription.session())
    expect(setActiveTranslation).toHaveBeenCalledTimes(1)
  })

  it("stops delivering once disposed, even before listen resolves", async () => {
    const { transcript, startEvents } = await load()
    const stop = startEvents()
    const handler = handlers.get("stt_connected")!
    stop()
    handler({ payload: { session: 0, data: null } })
    expect(transcript.getState().connectionStatus).toBe("disconnected")
  })
})
