import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockInvoke = vi.fn()
const mockError = vi.fn()
const mockWarn = vi.fn()
const mockInfo = vi.fn()
const mockClear = vi.fn()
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
  notify: {
    error: (...args: unknown[]) => mockError(...args),
    warn: (...args: unknown[]) => mockWarn(...args),
    info: (...args: unknown[]) => mockInfo(...args),
    clear: (...args: unknown[]) => mockClear(...args),
    success: vi.fn(),
  },
}))

async function load() {
  vi.resetModules()
  const [transcript, settings, ui, mod] = await Promise.all([
    import("@/stores/transcript-store"),
    import("@/stores/settings-store"),
    import("@/stores/ui-store"),
    import("./transcription"),
  ])
  current = mod.transcription.session
  return {
    transcript: transcript.useTranscriptStore,
    settings: settings.useSettingsStore,
    ui: ui.useUiStore,
    transcription: mod.transcription,
    startEvents: mod.startTranscriptionEvents,
  }
}

type Reply = { translation_id: number; revision: number }
const kjv: Reply = { translation_id: 1, revision: 1 }

/** Deliver a backend event tagged with a session, the current one by default. */
function emit(event: string, data: unknown, session?: number) {
  handlers.get(event)!({ payload: { session: session ?? current(), data } })
}
let current = () => 0

beforeEach(() => {
  mockInvoke.mockReset()
  mockError.mockReset()
  mockWarn.mockReset()
  mockInfo.mockReset()
  mockClear.mockReset()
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
      practice: false,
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

  it("takes the Bible the start reply says is in force", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "start_transcription" ? { translation_id: 3, revision: 5 } : kjv),
    )
    const { transcription } = await load()
    const bible = (await import("@/stores/bible-store")).useBibleStore
    bible.setState({ activeTranslationId: 1, translationRevision: 0 })

    await transcription.start()

    expect(bible.getState().activeTranslationId).toBe(3)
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

  it("keeps one start when the provider connects before the start replies", async () => {
    let resolve: () => void = () => {}
    mockInvoke.mockReturnValue(new Promise<void>((r) => (resolve = r)))
    const { transcript, transcription, startEvents } = await load()
    startEvents()

    const pending = transcription.start()
    const id = transcription.session()
    emit("stt_connected", null, id)
    expect(transcript.getState().connectionStatus).toBe("connected")

    // A second click must not send a start the backend would refuse.
    const second = transcription.start()
    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(["start_transcription"])
    expect(transcription.session()).toBe(id)

    resolve()
    await Promise.all([pending, second])
    expect(transcript.getState()).toMatchObject({ isTranscribing: true, isStarting: false })
  })

  it("asks for the Deepgram key instead of showing an error when it is missing", async () => {
    mockInvoke.mockRejectedValue(
      "No Deepgram API key yet. Add it in Settings > Service keys, or switch to Whisper.",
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
    expect(mockError).toHaveBeenCalledWith("Couldn't start transcription", {
      detail: "Whisper model not found",
      id: "start-failed",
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

  it("tells the backend to refuse a start that has not reached it yet", async () => {
    // The start is still queued when the operator stops: the backend answers
    // neither until after the stop has been sent.
    const replies: Array<() => void> = []
    mockInvoke.mockImplementation(() => new Promise<void>((r) => replies.push(r)))
    const { transcript, transcription } = await load()

    const starting = transcription.start()
    const stopping = transcription.stop()
    replies.forEach((reply) => reply())
    await Promise.all([starting, stopping])

    const [[, start], [, stop]] = mockInvoke.mock.calls as Array<[string, { session: number }]>
    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "start_transcription",
      "stop_transcription",
    ])
    // The backend refuses a start at or below the stopped id (stt/session.rs).
    expect(stop.session).toBeGreaterThanOrEqual(start.session)
    expect(transcript.getState().isTranscribing).toBe(false)
  })

  it("sends a stop for each click of a double click, and both settle", async () => {
    const replies: Array<(active: Reply) => void> = []
    mockInvoke.mockImplementation(() => new Promise<Reply>((r) => replies.push(r)))
    const { transcript, transcription } = await load()
    transcript.setState({ isTranscribing: true, connectionStatus: "connected" })

    const first = transcription.stop()
    const second = transcription.stop()
    // Each stop is scoped to its own session, so an older one cannot stop a
    // newer start (P5's rule). Both go out and both settle.
    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "stop_transcription",
      "stop_transcription",
    ])
    replies[0](kjv)
    replies[1](kjv)
    await Promise.all([first, second])
    expect(transcript.getState().isTranscribing).toBe(false)
  })

  it("leaves a session started after the stop alone when the stop reply lands late", async () => {
    let replyToStop: (active: Reply) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<Reply>((r) => (replyToStop = r))
        : Promise.resolve(undefined),
    )
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const stopping = transcription.stop()

    // The provider ends while the stop is out. A start made now waits for the
    // stop's reply, then runs, and the reply leaves it alone.
    emit("stt_ended", { error: null, translation_id: 1, revision: 1 }, transcription.session())
    const starting = transcription.start()
    replyToStop(kjv)
    await stopping
    await starting
    transcript.getState().setConnectionStatus("connected")

    expect(transcript.getState().isTranscribing).toBe(true)
    expect(transcript.getState().connectionStatus).toBe("connected")
  })

  it("takes the translation the backend kept, from a switch whose event the stop dropped", async () => {
    let replyToStop: (active: Reply) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<Reply>((r) => (replyToStop = r))
        : Promise.resolve(undefined),
    )
    const { transcription, startEvents } = await load()
    const bible = (await import("@/stores/bible-store")).useBibleStore
    startEvents()
    await transcription.start()
    const heardIn = transcription.session()
    bible.setState({ activeTranslationId: 1 })

    // "read in ESV" is committed in the backend, then Stop is clicked before
    // its event arrives, so the event is dropped.
    const stopping = transcription.stop()
    emit("translation_command", { abbreviation: "ESV", translation_id: 3, revision: 2 }, heardIn)
    expect(bible.getState().activeTranslationId).toBe(1)

    replyToStop({ translation_id: 3, revision: 2 })
    await stopping
    expect(bible.getState().activeTranslationId).toBe(3)
  })

  it("takes the translation from a stop that lands after the provider ended", async () => {
    let replyToStop: (active: Reply) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<Reply>((r) => (replyToStop = r))
        : Promise.resolve(undefined),
    )
    const { transcript, transcription, startEvents } = await load()
    const bible = (await import("@/stores/bible-store")).useBibleStore
    startEvents()
    await transcription.start()
    const heardIn = transcription.session()
    bible.setState({ activeTranslationId: 1 })

    // "read in ESV" is committed, then the provider exits on its own. Stop is
    // clicked before either event arrives, so both are dropped.
    const stopping = transcription.stop()
    emit("translation_command", { abbreviation: "ESV", translation_id: 3, revision: 2 }, heardIn)
    emit("stt_ended", { error: null, translation_id: 3, revision: 2 }, heardIn)

    replyToStop({ translation_id: 3, revision: 2 })
    await stopping
    expect(bible.getState().activeTranslationId).toBe(3)
    expect(transcript.getState().isTranscribing).toBe(false)
    expect(mockError).not.toHaveBeenCalled()
  })

  it("keeps a translation picked by hand while the stop reply was on its way", async () => {
    let replyToStop: (active: Reply) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<Reply>((r) => (replyToStop = r))
        : Promise.resolve(undefined),
    )
    const { transcription } = await load()
    const bible = (await import("@/stores/bible-store")).useBibleStore
    await transcription.start()
    bible.getState().followTranslation({ translation_id: 1, revision: 1 })

    // The backend handles the stop first, holding KJV. The operator's pick of
    // NIV reaches it next, and its reply lands here before the stop's.
    const stopping = transcription.stop()
    bible.getState().followTranslation({ translation_id: 4, revision: 2 })
    replyToStop(kjv)
    await stopping

    expect(bible.getState().activeTranslationId).toBe(4)
  })

  it("stays quiet when the backend had nothing to stop", async () => {
    mockInvoke.mockResolvedValue(kjv)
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
      detail: "Listening may still be on. Audio device disappeared",
      id: "stop-failed",
      action: { label: "Try again", run: expect.any(Function) as () => void },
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
      detail: "Listening may still be on. IPC bridge closed",
      id: "stop-failed",
      action: { label: "Try again", run: expect.any(Function) as () => void },
    })
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())

    // Its button sends the stop again, and one that goes through frees Start.
    mockInvoke.mockReset().mockResolvedValue(undefined)
    const [, options] = mockError.mock.lastCall as [string, { action: { run: () => void } }]
    options.action.run()
    await vi.waitFor(() => expect(transcription.unconfirmed()).toBe(false))
    expect(mockInvoke).toHaveBeenCalledWith("stop_transcription", expect.anything())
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

  it("counts a retry that found nothing running as a confirmed stop", async () => {
    mockInvoke.mockRejectedValue("IPC bridge closed")
    const { transcript, transcription } = await load()
    await transcription.stop()
    expect(transcription.unconfirmed()).toBe(true)

    mockInvoke.mockResolvedValue(kjv)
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

describe("transcription.refusal", () => {
  const STOP_UNCONFIRMED =
    "Hark couldn't stop listening before. Try stopping again, then try again."

  it("says why a start that owns its errors was held by a failed stop, and only for that start", async () => {
    mockInvoke.mockRejectedValue("IPC bridge closed")
    const { transcription } = await load()
    await transcription.stop()

    expect(await transcription.start()).toBe("held")
    expect(transcription.refusal()).toBeNull()
    expect(await transcription.start({ ownErrors: true })).toBe("held")
    expect(transcription.refusal()).toBe(STOP_UNCONFIRMED)
  })

  it("says Hark is already starting while another start is on its way", async () => {
    mockInvoke.mockReturnValue(new Promise(() => {}))
    const { transcription } = await load()
    void transcription.start()

    expect(await transcription.start()).toBe("held")
    expect(transcription.refusal()).toBeNull()
    expect(await transcription.start({ ownErrors: true })).toBe("held")
    expect(transcription.refusal()).toBe("Hark is already starting. Try again in a moment.")
  })

  it("says the stop failed when a start that waited on it is held", async () => {
    let fail: (e: string) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise((_, reject) => (fail = reject))
        : Promise.resolve(undefined),
    )
    const { transcription } = await load()
    const stopped = transcription.stop()
    const started = transcription.start({ ownErrors: true })
    fail("IPC bridge closed")
    await stopped

    expect(await started).toBe("held")
    expect(transcription.refusal()).toBe(STOP_UNCONFIRMED)
  })

  it("says listening was stopped when a stop ends a start that waited on an earlier stop", async () => {
    const replies: Array<() => void> = []
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise((r) => replies.push(() => r(kjv)))
        : Promise.resolve(undefined),
    )
    const { transcription } = await load()
    const first = transcription.stop()
    const started = transcription.start({ ownErrors: true })
    const second = transcription.stop()
    for (const reply of replies) reply()
    await Promise.all([first, second])

    expect(await started).toBe("held")
    expect(transcription.refusal()).toBe("Listening was stopped.")
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("keeps the backend's reason for a refused start that owns its errors, and the island stays quiet", async () => {
    mockInvoke.mockRejectedValueOnce("Whisper model not found").mockResolvedValue(undefined)
    const { transcription } = await load()

    expect(await transcription.start({ ownErrors: true })).toBe("refused")
    expect(transcription.refusal()).toBe("Whisper model not found")
    expect(mockError).not.toHaveBeenCalled()

    // The next start goes out, so the reason goes.
    expect(await transcription.start({ ownErrors: true })).toBe("sent")
    expect(transcription.refusal()).toBeNull()
  })
})

describe("transcription.ready", () => {
  const MIC_FAILED =
    "Hark can't open the microphone. Check that it's plugged in, or choose another."
  const loud = { rms: 0.2, peak: 0.4 }
  /** What a promise settled with, or "still waiting", without waiting on it. */
  const settled = <T>(p: Promise<T>) => Promise.race([p, Promise.resolve("still waiting")])

  async function listening(ownErrors = false) {
    mockInvoke.mockResolvedValue(kjv)
    const loaded = await load()
    loaded.startEvents()
    expect(await loaded.transcription.start({ ownErrors })).toBe("sent")
    const { island } = await import("./island")
    return { ...loaded, island }
  }

  it("is ready once the provider connects after the mic already sent audio", async () => {
    const { transcription } = await listening()
    emit("audio_level", loud)
    const ready = transcription.ready()
    expect(await settled(ready)).toBe("still waiting")

    emit("stt_connected", null)
    expect(await settled(ready)).toBeNull()
  })

  it("waits for audio from a mic that came back, not the zero sent as it was lost", async () => {
    const { transcription, settings } = await listening()
    emit("stt_connected", null)
    emit("audio_source_lost", null)
    emit("audio_level", { rms: 0, peak: 0 })
    emit("audio_source_recovered", null)

    const ready = transcription.ready()
    expect(await settled(ready)).toBe("still waiting")
    expect(transcription.waitingForMic()).toBe(true)
    expect(settings.getState().setupDone).toBe(false)

    emit("audio_level", loud)
    expect(await settled(ready)).toBeNull()
    expect(settings.getState().setupDone).toBe(true)
  })

  it("tells a caller still waiting on the mic that listening was stopped", async () => {
    const { transcription } = await listening()
    emit("stt_connected", null)
    const ready = transcription.ready()
    await transcription.stop()

    expect(await settled(ready)).toBe("Listening was stopped.")
  })

  it("leaves a lost mic to a caller that owns its errors until the session is ready", async () => {
    const { transcription, island } = await listening(true)
    emit("stt_connected", null)
    const ready = transcription.ready()
    emit("audio_source_lost", null)
    expect(await settled(ready)).toBe(MIC_FAILED)
    expect(island.get().problem).toBeNull()

    // Once ready, the session's errors are the island's again.
    emit("audio_source_recovered", null)
    emit("audio_level", loud)
    expect(await settled(transcription.ready())).toBeNull()
    emit("audio_source_lost", null)
    expect(island.get().problem?.title).toBe("Hark can't hear the sermon")
  })

  it("drops a saved early speech error once the provider connects or falls back to late words", async () => {
    const { transcription } = await listening(true)
    // Error arrives before ready() is called, then Deepgram falls back to REST.
    emit("stt_error", "WebSocket closed")
    emit("stt_late", "Using backup connection")
    emit("audio_level", loud)

    expect(await settled(transcription.ready())).toBeNull()
    transcription.releaseErrors()
    expect(mockError).not.toHaveBeenCalled()
  })

  it("drops a saved early mic-lost error once the mic recovers", async () => {
    const { transcription } = await listening(true)
    emit("stt_connected", null)
    emit("audio_source_lost", null)
    emit("audio_source_recovered", null)
    emit("audio_level", loud)

    expect(await settled(transcription.ready())).toBeNull()
    transcription.releaseErrors()
    expect(mockError).not.toHaveBeenCalled()
  })
})

describe("transcription.stopAll", () => {
  /**
   * The backend as stop_transcription sees it after a reload: the old
   * webview's session 57 still listens. A numbered stop only stops sessions
   * up to its number, and replies Ok and leaves the rest running.
   */
  function backend() {
    const state = { listening: true, reachable: false }
    mockInvoke.mockImplementation((cmd: string, args?: { session?: number }) => {
      if (cmd !== "stop_transcription") return Promise.resolve(undefined)
      if (!state.reachable) return Promise.reject("IPC bridge closed")
      const stops = state.listening && (args?.session === undefined || 57 <= args.session)
      if (!stops) return Promise.resolve(kjv)
      state.listening = false
      return Promise.resolve(kjv)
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
      return Promise.resolve(kjv)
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
    mockInvoke.mockResolvedValue(kjv)
    const { transcription } = await load()
    await transcription.stopAll()
    expect(transcription.unconfirmed()).toBe(false)
    await transcription.stop()
    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {
      session: expect.any(Number),
    })
  })
})

describe("a stop the backend never answers", () => {
  afterEach(() => vi.useRealTimers())

  /** stop_transcription hangs until `answer` is called. */
  function hanging() {
    const answer: { ok: () => void; fail: (e: string) => void } = { ok: () => {}, fail: () => {} }
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd !== "stop_transcription") return Promise.resolve(undefined)
      return new Promise((resolve, reject) => {
        answer.ok = () => resolve(kjv)
        answer.fail = reject
      })
    })
    return answer
  }

  it("counts as failed after 5 seconds, shows the retry notice and holds the next start", async () => {
    vi.useFakeTimers()
    hanging()
    const { transcript, transcription } = await load()
    const boot = transcription.stopAll()
    await vi.advanceTimersByTimeAsync(4999)
    expect(transcription.unconfirmed()).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await boot
    expect(transcription.unconfirmed()).toBe(true)
    expect(transcript.getState().stopError).not.toBeNull()
    expect(mockError).toHaveBeenCalledWith(
      "Hark couldn't stop listening",
      expect.objectContaining({
        id: "stop-failed",
        detail: "Listening may still be on. It didn't answer within 5 seconds.",
      }),
    )

    // Held at once, not waiting on the stop that never replied.
    await transcription.start()
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
    expect(transcript.getState().connectionStatus).toBe("disconnected")
  })

  it("lets a start that was waiting on the stop go held instead of stuck", async () => {
    vi.useFakeTimers()
    hanging()
    const { transcript, transcription } = await load()
    const stopped = transcription.stop()
    const started = transcription.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(transcript.getState().connectionStatus).toBe("connecting")
    await vi.advanceTimersByTimeAsync(5000)
    await Promise.all([stopped, started])
    expect(transcript.getState().connectionStatus).toBe("disconnected")
    expect(mockInvoke).not.toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("is cleared by a late OK reply, and the next start runs", async () => {
    vi.useFakeTimers()
    const answer = hanging()
    const { transcript, transcription } = await load()
    const boot = transcription.stopAll()
    await vi.advanceTimersByTimeAsync(5000)
    await boot
    expect(transcription.unconfirmed()).toBe(true)

    mockInvoke.mockResolvedValue(kjv)
    answer.ok()
    await vi.advanceTimersByTimeAsync(0)
    expect(transcription.unconfirmed()).toBe(false)
    expect(transcript.getState().stopError).toBeNull()

    await transcription.start()
    expect(mockInvoke).toHaveBeenCalledWith("start_transcription", expect.anything())
  })

  it("stays owed when the late reply is a failure", async () => {
    vi.useFakeTimers()
    const answer = hanging()
    const { transcription } = await load()
    const boot = transcription.stopAll()
    await vi.advanceTimersByTimeAsync(5000)
    await boot
    answer.fail("bridge closed")
    await vi.advanceTimersByTimeAsync(0)
    expect(transcription.unconfirmed()).toBe(true)
  })
})

describe("transcription practice", () => {
  const practiceSent = () =>
    (mockInvoke.mock.calls as [string, { practice?: boolean }][])
      .filter(([c]) => c === "start_transcription")
      .map(([, a]) => a.practice)

  it("carries practice through a mic restart until it ends", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription } = await load()
    await transcription.start({ practice: true })
    await transcription.stopToRestart()
    await transcription.resume()
    transcription.endPractice()
    await transcription.stopToRestart()
    await transcription.resume()
    expect(practiceSent()).toEqual([true, true, false])
  })

  it("never saves practice words as a sermon transcript", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { settings, transcription } = await load()
    settings.setState({ saveTranscripts: true })
    await transcription.start({ practice: true })
    await transcription.stop()
    await transcription.start()
    const logged = (mockInvoke.mock.calls as [string, { logTranscripts?: boolean }][])
      .filter(([c]) => c === "start_transcription")
      .map(([, a]) => a.logTranscripts)
    expect(logged).toEqual([false, true])
  })

  it("leaves marking setup done to Try it for a practice session", async () => {
    mockInvoke.mockResolvedValue(kjv)
    const { settings, transcription, startEvents } = await load()
    startEvents()
    settings.setState({ setupDone: false })
    await transcription.start({ practice: true })
    emit("stt_connected", null)
    emit("audio_level", { rms: 0.2, peak: 0.4 })
    expect(await transcription.ready()).toBeNull()
    expect(settings.getState().setupDone).toBe(false)
  })

  it("drops late finals and missed-speech warnings from a retired practice session", async () => {
    mockInvoke.mockResolvedValue(kjv)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start({ practice: true })
    const practice = transcription.session()
    await transcription.stopToRestart()
    transcription.endPractice()
    await transcription.start()

    emit(
      "transcript_final",
      { text: "practice words after handover", is_final: true, confidence: 0.9 },
      practice,
    )
    emit("stt_missed", "3 seconds of speech were lost.", practice)

    expect(transcript.getState().segments).toEqual([])
    expect(mockWarn).not.toHaveBeenCalled()
  })

  it("takes only the practice words away when Try it closes, a half-heard line too", async () => {
    mockInvoke.mockResolvedValue(kjv)
    const { transcript, transcription, startEvents } = await load()
    const lines = () => transcript.getState().segments.map((s) => s.text)
    const say = (text: string) => emit("transcript_final", { text, is_final: true, confidence: 1 })
    const start = (text: string) =>
      emit("transcript_partial", { text, is_final: false, confidence: 0.5 })
    startEvents()
    await transcription.start()
    say("welcome to church")
    await transcription.stopToRestart()

    await transcription.start({ practice: true })
    say("John chapter three")
    start("verse six")
    expect(lines()).toEqual(["welcome to church", "John chapter three"])
    expect(transcript.getState().currentPartial).toBe("verse six")

    transcription.clearPracticeWords()
    expect(lines()).toEqual(["welcome to church"])
    expect(transcript.getState().currentPartial).toBe("")

    // Practice still listens for a moment after its card closes.
    start("verse sixteen")
    say("verse sixteen")
    expect(lines()).toEqual(["welcome to church"])
    expect(transcript.getState().currentPartial).toBe("")
  })

  it("leaves the service's half-heard line up when old practice words are cleared", async () => {
    mockInvoke.mockResolvedValue(kjv)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start({ practice: true })
    await transcription.stopToRestart()
    transcription.endPractice()
    await transcription.start()
    emit("transcript_partial", { text: "let us pr", is_final: false, confidence: 0.5 })
    transcription.clearPracticeWords()
    expect(transcript.getState().currentPartial).toBe("let us pr")
  })
})

describe("transcription.stoppedByHand", () => {
  it("is set by the operator's stop and cleared by the next service start", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription } = await load()
    expect(transcription.stoppedByHand()).toBe(false)
    await transcription.start()
    await transcription.stop()
    expect(transcription.stoppedByHand()).toBe(true)

    await transcription.start()
    expect(transcription.stoppedByHand()).toBe(false)
    await transcription.resume()
    await transcription.stop()
    expect(transcription.stoppedByHand()).toBe(true)
    await transcription.resume()
    expect(transcription.stoppedByHand()).toBe(false)
  })

  it("stays clear for a stop that restarts listening and for the boot stop", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription } = await load()
    await transcription.start()
    await transcription.stopToRestart()
    expect(transcription.stoppedByHand()).toBe(false)

    await transcription.stopAll()
    expect(transcription.stoppedByHand()).toBe(false)
  })

  it("is not set by ending Test mic, and Test mic does not clear it", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription } = await load()
    await transcription.start()
    await transcription.stop()
    expect(transcription.stoppedByHand()).toBe(true)

    await transcription.startTest()
    expect(transcription.stoppedByHand()).toBe(true)
    await transcription.stop()
    expect(transcription.stoppedByHand()).toBe(true)

    await transcription.start()
    await transcription.stopToRestart()
    await transcription.startTest()
    await transcription.stop()
    expect(transcription.stoppedByHand()).toBe(false)
  })

  it("says a provider that ends the service on its own was not stopped by hand", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    await transcription.stop()
    expect(transcription.stoppedByHand()).toBe(true)
    await transcription.start()
    emit("stt_connected", null)
    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })
    expect(transcription.stoppedByHand()).toBe(false)
  })

  it("is left as it was by a retry of a failed stop", async () => {
    const { transcription } = await load()
    // A restart's stop fails, then the operator's stop retries it.
    mockInvoke.mockResolvedValue(undefined)
    await transcription.start()
    mockInvoke.mockRejectedValue("IPC bridge closed")
    await transcription.stopToRestart()
    expect(transcription.unconfirmed()).toBe(true)
    mockInvoke.mockReset().mockResolvedValue(undefined)
    await transcription.stop()
    expect(transcription.unconfirmed()).toBe(false)
    expect(transcription.stoppedByHand()).toBe(false)

    // And the other way round: a stop by hand that failed stays by hand.
    await transcription.start()
    mockInvoke.mockRejectedValue("IPC bridge closed")
    await transcription.stop()
    expect(transcription.stoppedByHand()).toBe(true)
    mockInvoke.mockReset().mockResolvedValue(undefined)
    await transcription.stopToRestart()
    expect(transcription.unconfirmed()).toBe(false)
    expect(transcription.stoppedByHand()).toBe(true)
  })
})

describe("backend events", () => {
  it("reads a recovered mic out on the problem's line, not the status line", async () => {
    const { startEvents } = await load()
    const { island } = await import("./island")
    startEvents()
    emit("audio_source_lost", null)
    expect(island.get().problemSaid).toContain("Hark can't hear the sermon")

    emit("audio_source_recovered", null)
    expect(island.get().problem).toBeNull()
    expect(island.get().problemSaid).toBe("Mic is back")
    expect(island.get().said).toBe("")
  })

  it("stt_error sets the error state and reports it", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, startEvents } = await load()
    startEvents()
    emit("stt_error", "WebSocket closed unexpectedly")

    expect(transcript.getState().connectionStatus).toBe("error")
    expect(mockError).toHaveBeenCalledWith("Transcription error", {
      detail: "WebSocket closed unexpectedly",
      id: "stt-error",
    })
  })

  it("stt_ended stops listening when the provider ends on its own", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, startEvents } = await load()
    startEvents()
    transcript.getState().setTranscribing(true)
    emit("stt_connected", null)
    transcript.getState().setPartial("for God so")
    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })

    expect(transcript.getState().isTranscribing).toBe(false)
    expect(transcript.getState().currentPartial).toBe("")
    expect(transcript.getState().connectionStatus).toBe("error")
    expect(mockError).toHaveBeenCalledWith("Transcription stopped", { detail: "socket closed" })
  })

  it("starts the service clock when the provider is ready, not on the start reply", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    const { island } = await import("./island")
    startEvents()

    await transcription.start()
    // Whisper replies before its model has loaded.
    expect(island.get().serviceStart).toBe(0)
    emit("stt_connected", null)
    expect(island.get().serviceStart).toBeGreaterThan(0)
  })

  it("restarts the service clock for a second service after a long stop", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(1_000_000)
      mockInvoke.mockResolvedValue(undefined)
      const { transcription, startEvents } = await load()
      const { island } = await import("./island")
      startEvents()

      await transcription.start()
      emit("stt_connected", null)
      expect(island.get().serviceStart).toBe(1_000_000)
      await transcription.stop()

      // A short gap is the same service.
      vi.setSystemTime(1_000_000 + 5 * 60_000)
      await transcription.start()
      emit("stt_connected", null)
      expect(island.get().serviceStart).toBe(1_000_000)
      await transcription.stop()

      vi.setSystemTime(1_000_000 + 30 * 60_000)
      await transcription.start()
      emit("stt_connected", null)
      expect(island.get().serviceStart).toBe(1_000_000 + 30 * 60_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it("starts the service clock when words arrive without stt_connected", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    const { island } = await import("./island")
    startEvents()

    await transcription.start()
    emit("transcript_final", { text: "for God so loved", is_final: true, confidence: 0.9 })
    expect(island.get().serviceStart).toBeGreaterThan(0)
  })

  it("never starts the service clock for Test mic", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    const { island } = await import("./island")
    startEvents()

    await transcription.startTest()
    emit("stt_connected", null)
    emit("transcript_partial", { text: "testing one two", is_final: false, confidence: 0.9 })
    emit("transcript_final", { text: "testing one two", is_final: true, confidence: 0.9 })

    expect(island.get().serviceStart).toBe(0)
  })

  it("reports a provider that ends before it was ready as a failed start, with no clock", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    const { island } = await import("./island")
    startEvents()

    await transcription.start()
    emit("stt_ended", { error: "Whisper model failed to load", translation_id: 1, revision: 1 })

    expect(island.get().serviceStart).toBe(0)
    expect(transcript.getState().isTranscribing).toBe(false)
    expect(mockError).toHaveBeenCalledWith("Couldn't start transcription", {
      detail: "Whisper model failed to load",
      id: "start-failed",
    })
    expect(mockError).not.toHaveBeenCalledWith("Transcription stopped", expect.anything())
  })

  describe("a failed start's notice", () => {
    /** The id the failed start's notice went up under, so taking it down can be checked. */
    const failedId = () => (mockError.mock.calls.at(-1)![1] as { id?: string }).id

    const failOnce = async () => {
      mockInvoke.mockResolvedValue(undefined)
      const loaded = await load()
      loaded.startEvents()
      mockInvoke.mockRejectedValueOnce("Speech on this computer isn't downloaded yet.")
      await loaded.transcription.start()
      expect(mockError).toHaveBeenLastCalledWith(
        "Couldn't start transcription",
        expect.objectContaining({ detail: "Speech on this computer isn't downloaded yet." }),
      )
      expect(failedId()).toBeTruthy()
      mockClear.mockClear()
      return loaded
    }

    it("comes down once a later start is listening, and not before", async () => {
      const { transcription } = await failOnce()

      await transcription.start()
      expect(mockClear).not.toHaveBeenCalledWith(failedId())
      emit("stt_connected", null)
      expect(mockClear).toHaveBeenCalledWith(failedId())
    })

    it("stays up through a mic test, which is not the service listening", async () => {
      const { transcription } = await failOnce()

      await transcription.startTest()
      emit("stt_connected", null)
      expect(mockClear).not.toHaveBeenCalledWith(failedId())
    })

    it("is replaced, not stacked, when the next start fails too", async () => {
      const { transcription } = await failOnce()
      const first = failedId()

      await transcription.start()
      emit("stt_ended", { error: "Whisper model failed to load", translation_id: 1, revision: 1 })
      expect(failedId()).toBe(first)
    })
  })

  it("tells a stop from a failed start by the session that was ready", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()

    await transcription.start()
    emit("stt_connected", null)
    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })
    expect(mockError).toHaveBeenLastCalledWith("Transcription stopped", { detail: "socket closed" })

    // The next start never gets ready.
    await transcription.start()
    emit("stt_ended", { error: "Whisper model failed to load", translation_id: 1, revision: 1 })
    expect(mockError).toHaveBeenLastCalledWith("Couldn't start transcription", {
      detail: "Whisper model failed to load",
      id: "start-failed",
    })

    // And the one after that is ready before it ends.
    await transcription.start()
    emit("transcript_final", { text: "for God so loved", is_final: true, confidence: 0.9 })
    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })
    expect(mockError).toHaveBeenLastCalledWith("Transcription stopped", { detail: "socket closed" })
  })

  it("stt_ended wins over a start reply that arrives after it", async () => {
    let resolve: () => void = () => {}
    mockInvoke.mockReturnValue(new Promise<void>((r) => (resolve = r)))
    const { transcript, transcription, startEvents } = await load()
    startEvents()

    const pending = transcription.start()
    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })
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
    emit("stt_connected", null, now)

    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 }, old)
    emit("stt_error", "socket closed", old)
    emit("stt_disconnected", null, old)

    expect(transcription.session()).toBe(now)
    expect(transcript.getState().isTranscribing).toBe(true)
    expect(transcript.getState().connectionStatus).toBe("connected")
    expect(mockError).not.toHaveBeenCalled()
    // The new run's words still count.
    emit("transcript_final", { text: "for God so loved", is_final: true, confidence: 0.9 }, now)
    expect(transcript.getState().segments.map((s) => s.text)).toEqual(["for God so loved"])
  })

  it("stt_ended moves the picker to a translation a voice command switched to", async () => {
    const { startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    useBibleStore.getState().followTranslation({ translation_id: 1, revision: 1 })
    startEvents()
    const ended = current()

    // "read in NIV" switched Rust, then the provider died before its event went out.
    emit("stt_ended", { error: "socket closed", translation_id: 3, revision: 2 })
    // The command's event, if it comes now, is from an ended session and is dropped.
    emit("translation_command", { abbreviation: "NIV", translation_id: 3, revision: 2 }, ended)
    expect(useBibleStore.getState().activeTranslationId).toBe(3)
  })

  it("a late stt_ended does not undo a newer pick", async () => {
    const { startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    useBibleStore.getState().followTranslation({ translation_id: 1, revision: 1 })
    startEvents()

    // "read in NIV" (revision 2) ends the session, then the operator picks ESV
    // (revision 3). The pick's reply lands before stt_ended does.
    useBibleStore.getState().followTranslation({ translation_id: 5, revision: 3 })
    emit("stt_ended", { error: "socket closed", translation_id: 3, revision: 2 })
    expect(useBibleStore.getState().activeTranslationId).toBe(5)
  })

  it("a voice command's event does not undo a newer pick", async () => {
    const { startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    useBibleStore.getState().followTranslation({ translation_id: 1, revision: 1 })
    startEvents()

    useBibleStore.getState().followTranslation({ translation_id: 5, revision: 3 })
    emit("translation_command", { abbreviation: "NIV", translation_id: 3, revision: 2 })
    expect(useBibleStore.getState().activeTranslationId).toBe(5)
    // One that came after the pick does count.
    emit("translation_command", { abbreviation: "NIV", translation_id: 3, revision: 4 })
    expect(useBibleStore.getState().activeTranslationId).toBe(3)
  })

  it("says so once when a voice command changes the Bible", async () => {
    const { startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    useBibleStore.getState().followTranslation({ translation_id: 1, revision: 1 })
    startEvents()

    const niv = { abbreviation: "NIV", translation_id: 3 }
    emit("translation_command", { ...niv, revision: 2 })
    expect(mockInfo).toHaveBeenCalledWith("Bible changed to NIV", { id: "voice-bible" })
    // The finished words ask again for the Bible that the unfinished ones switched to.
    emit("translation_command", { ...niv, revision: 3 })
    // A newer pick is in force, so this one changes nothing.
    useBibleStore.getState().followTranslation({ translation_id: 5, revision: 5 })
    emit("translation_command", { ...niv, revision: 4 })
    expect(mockInfo).toHaveBeenCalledTimes(1)
  })

  it("says when a Bible asked for by voice isn't on this computer, but never in a test or practice", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const service = transcription.session()
    emit("bible_missing", "NIV", service)
    const detail = "Settings > Bible version has the Bibles you can add."
    expect(mockInfo).toHaveBeenCalledWith("The NIV isn't on this computer", {
      id: "voice-bible",
      detail,
    })
    // Asked for by its language, so it is called by its language.
    emit("bible_missing", "FreJND", service)
    expect(mockInfo).toHaveBeenLastCalledWith("The French Bible isn't on this computer", {
      id: "voice-bible",
      detail,
    })

    await transcription.stop()
    emit("bible_missing", "NIV", service)
    await transcription.startTest()
    emit("bible_missing", "NIV", transcription.session())
    await transcription.stop()
    await transcription.start({ practice: true })
    emit("bible_missing", "NIV", transcription.session())
    expect(mockInfo).toHaveBeenCalledTimes(2)
  })

  it("a stop pressed as the provider ends still brings a voice command's translation", async () => {
    // Rust's state: "read in NIV" switched it, then the provider ended.
    mockInvoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "start_transcription"
          ? { translation_id: 1, revision: 1 }
          : cmd === "stop_transcription"
            ? { translation_id: 3, revision: 2 }
            : null,
      ),
    )
    const { transcription, startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    startEvents()
    await transcription.start()
    expect(useBibleStore.getState().activeTranslationId).toBe(1)
    const ended = current()

    // Stop goes first, so stt_ended and the command's event come from a session
    // that is over, and are dropped. The stop's reply carries the translation.
    const stopping = transcription.stop()
    emit("stt_ended", { error: "socket closed", translation_id: 3, revision: 2 }, ended)
    emit("translation_command", { abbreviation: "NIV", translation_id: 3, revision: 2 }, ended)
    await stopping
    expect(useBibleStore.getState().activeTranslationId).toBe(3)
    expect(mockError).not.toHaveBeenCalled()
  })

  it("transcript_final appends a segment and clears the partial", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, startEvents } = await load()
    startEvents()
    emit("transcript_partial", { text: "in the beg", is_final: false, confidence: 0.5 })
    emit("transcript_final", { text: "in the beginning", is_final: true, confidence: 0.9 })

    expect(transcript.getState().segments.map((s) => s.text)).toEqual(["in the beginning"])
    expect(transcript.getState().currentPartial).toBe("")
  })

  it.each(["transcript_partial", "transcript_final"])(
    "%s clears Reconnecting for Whisper, whose next words follow a failed chunk",
    async (event) => {
      mockInvoke.mockResolvedValue(undefined)
      const { settings, transcript, transcription, startEvents } = await load()
      settings.setState({ sttProvider: "whisper" })
      startEvents()
      await transcription.start()
      emit("stt_error", "Whisper chunk failed")
      expect(transcript.getState().connectionStatus).toBe("error")

      emit(event, { text: "and we know", is_final: true, confidence: 0.9 })
      expect(transcript.getState().connectionStatus).toBe("connected")
    },
  )

  it.each(["transcript_partial", "transcript_final"])(
    "%s from Deepgram's backup keeps Reconnecting until the socket is up",
    async (event) => {
      mockInvoke.mockResolvedValue(undefined)
      const { settings, transcript, transcription, startEvents } = await load()
      settings.setState({ sttProvider: "deepgram", deepgramApiKey: "dg-key" })
      startEvents()
      await transcription.start()
      emit("stt_disconnected", null)
      emit("stt_error", "Deepgram is having trouble on its side.")
      expect(transcript.getState().connectionStatus).toBe("error")

      emit(event, { text: "and we know", is_final: true, confidence: 0.9 })
      expect(transcript.getState().connectionStatus).toBe("error")
      expect(transcript.getState().segments.map((s) => s.text)).toEqual(
        event === "transcript_final" ? ["and we know"] : [],
      )

      emit("stt_connected", null)
      expect(transcript.getState().connectionStatus).toBe("connected")
    },
  )

  it("tells the operator about lost speech without touching the connection, even after a stop", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const running = transcription.session()
    emit("stt_connected", null)
    await transcription.stop()
    mockWarn.mockClear()

    emit("stt_missed", "The last 7 seconds of speech weren't transcribed.", running)
    expect(mockWarn).toHaveBeenCalledWith(
      "Some speech wasn't transcribed",
      expect.objectContaining({ detail: "The last 7 seconds of speech weren't transcribed." }),
    )
    expect(transcript.getState().connectionStatus).toBe("disconnected")
  })

  it("shows lost speech from two recent stops, as two mic changes in an outage make", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const first = transcription.session()
    emit("stt_connected", null)
    await transcription.stop()
    await transcription.start()
    const second = transcription.session()
    emit("stt_connected", null)
    await transcription.stop()
    mockWarn.mockClear()

    emit("stt_missed", "from the first session", first)
    emit("stt_missed", "from the second session", second)
    expect(mockWarn).toHaveBeenCalledTimes(2)
  })

  it("replaces a repeated lost-speech notice and keeps a different one", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const running = transcription.session()
    emit("stt_connected", null)
    mockWarn.mockClear()

    emit("stt_missed", "Hark fell behind on the audio.", running)
    emit("stt_missed", "Hark fell behind on the audio.", running)
    emit("stt_missed", "The last 4 seconds of speech weren't transcribed.", running)
    const ids = mockWarn.mock.calls.map(([, options]) => options.id)
    expect(ids[0]).toBe(ids[1])
    expect(ids[2]).not.toBe(ids[0])
  })

  it("keeps a stopped session's lost speech through stops that had nothing to stop", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const running = transcription.session()
    emit("stt_connected", null)
    await transcription.stop()
    for (let i = 0; i < 5; i++) await transcription.stop()
    mockWarn.mockClear()

    emit("stt_missed", "from the real session", running)
    expect(mockWarn).toHaveBeenCalledTimes(1)
  })

  it("shows lost speech from a stopped session however late, but not from Test mic", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.startTest()
    const test = transcription.session()
    emit("stt_connected", null)
    await transcription.stop()
    await transcription.start()
    const first = transcription.session()
    emit("stt_connected", null)
    await transcription.stop()
    mockWarn.mockClear()

    // Whisper reports after it has decoded its backlog, which can take over 15 s.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000)
    try {
      emit("stt_missed", "from Test mic", test)
      expect(mockWarn).not.toHaveBeenCalled()
      emit("stt_missed", "from the first session", first)
      expect(mockWarn).toHaveBeenCalledTimes(1)
    } finally {
      clock.mockRestore()
    }
    expect(transcript.getState().connectionStatus).toBe("disconnected")
  })

  it("shows lost speech from the running session and leaves its status alone", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    emit("stt_connected", null)
    mockWarn.mockClear()

    emit("stt_missed", "Whisper fell behind")
    expect(mockWarn).toHaveBeenCalledWith(
      "Some speech wasn't transcribed",
      expect.objectContaining({ detail: "Whisper fell behind" }),
    )
    expect(transcript.getState().connectionStatus).toBe("connected")
  })

  it("drops lost speech from a session several stops back", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const old = transcription.session()
    emit("stt_connected", null)
    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })
    for (let i = 0; i < 5; i++) {
      await transcription.start()
      await transcription.stop()
    }
    await transcription.start()
    mockWarn.mockClear()

    emit("stt_missed", "from long ago", old)
    expect(mockWarn).not.toHaveBeenCalled()
  })

  describe("Deepgram start", () => {
    const deepgram = async () => {
      mockInvoke.mockResolvedValue(undefined)
      const loaded = await load()
      loaded.settings.setState({ sttProvider: "deepgram", deepgramApiKey: "dg-key" })
      loaded.startEvents()
      await loaded.transcription.start()
      return loaded
    }

    it("is not ready from words alone, so an end then says Couldn't start", async () => {
      await deepgram()
      const { island } = await import("./island")
      emit("transcript_final", { text: "for God so loved", is_final: true, confidence: 0.9 })
      expect(island.get().serviceStart).toBe(0)
      emit("stt_ended", { error: "Can't reach Deepgram.", translation_id: 1, revision: 1 })
      expect(mockError).toHaveBeenLastCalledWith("Couldn't start transcription", {
        detail: "Can't reach Deepgram.",
        id: "start-failed",
      })
    })

    it("is ready once the live socket is blocked and REST carries the words", async () => {
      const { transcript } = await deepgram()
      const { island } = await import("./island")
      emit("stt_late", "Words arrive a few seconds late.")
      expect(mockWarn).toHaveBeenCalledWith(
        "Words are arriving late",
        expect.objectContaining({ detail: "Words arrive a few seconds late." }),
      )
      expect(transcript.getState().connectionStatus).toBe("connected")
      expect(island.get().serviceStart).toBeGreaterThan(0)

      emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 })
      expect(mockError).toHaveBeenLastCalledWith("Transcription stopped", {
        detail: "socket closed",
      })
    })
  })

  describe("Deepgram on its backup", () => {
    const listening = async () => {
      mockInvoke.mockResolvedValue(undefined)
      const loaded = await load()
      loaded.settings.setState({ sttProvider: "deepgram", deepgramApiKey: "dg-key" })
      loaded.startEvents()
      await loaded.transcription.start()
      return loaded
    }

    it("says words come late until the socket connects", async () => {
      const { transcript } = await listening()
      emit("stt_late", "Words arrive a few seconds late.")
      expect(transcript.getState().late).toBe(true)
      emit("stt_connected", null)
      expect(transcript.getState().late).toBe(false)
      expect(transcript.getState().connectionStatus).toBe("connected")
    })

    it("takes the outage notice down when the backup answers again", async () => {
      const { transcript } = await listening()
      emit("stt_late", "Words arrive a few seconds late.")
      emit("stt_error", "Can't reach Deepgram.")
      expect(transcript.getState().connectionStatus).toBe("error")
      expect(transcript.getState().late).toBe(false)
      mockClear.mockClear()

      emit("stt_late", "Words arrive a few seconds late.")
      expect(mockClear).toHaveBeenCalledWith("stt-error")
      expect(transcript.getState().connectionStatus).toBe("connected")
      expect(transcript.getState().late).toBe(true)
    })

    it("tells the first late start even when its caller owns the start's errors", async () => {
      mockInvoke.mockResolvedValue(undefined)
      const loaded = await load()
      loaded.settings.setState({ sttProvider: "deepgram", deepgramApiKey: "dg-key" })
      loaded.startEvents()
      await loaded.transcription.start({ ownErrors: true })
      emit("stt_late", "Words arrive a few seconds late.")
      expect(mockWarn).toHaveBeenCalledWith(
        "Words are arriving late",
        expect.objectContaining({ detail: "Words arrive a few seconds late." }),
      )
    })

    it("keeps Test mic free of the late notice", async () => {
      mockInvoke.mockResolvedValue(undefined)
      const loaded = await load()
      loaded.settings.setState({ sttProvider: "deepgram", deepgramApiKey: "dg-key" })
      loaded.startEvents()
      await loaded.transcription.startTest()
      emit("stt_late", "Words arrive a few seconds late.")
      expect(mockWarn).not.toHaveBeenCalled()
    })

    it("takes the outage notice down when the socket comes back", async () => {
      await listening()
      emit("stt_error", "Can't reach Deepgram.")
      mockClear.mockClear()
      emit("stt_connected", null)
      expect(mockClear).toHaveBeenCalledWith("stt-error")
    })
  })

  it("still shows a stop's lost speech after Test mic opens and closes behind it", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const service = transcription.session()
    emit("stt_connected", null)
    await transcription.stop()
    await transcription.startTest()
    await transcription.stop()
    mockWarn.mockClear()

    emit("stt_missed", "The last 4 seconds of speech weren't transcribed.", service)
    expect(mockWarn).toHaveBeenCalledTimes(1)
  })

  it("keeps a translation picked while a stop's reply was on its way", async () => {
    let reply: (active: Reply) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription" ? new Promise<Reply>((r) => (reply = r)) : Promise.resolve(kjv),
    )
    const { transcription } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    await transcription.start()

    const stopping = transcription.stop()
    // The operator picks ESV in Settings, after Rust took the stop, and the
    // pick's reply lands before the stop's.
    useBibleStore.getState().followTranslation({ translation_id: 5, revision: 2 })
    reply(kjv)
    await stopping
    expect(useBibleStore.getState().activeTranslationId).toBe(5)
  })

  it("keeps the last pick when the picker went away and back while a stop's reply was on its way", async () => {
    let reply: (active: Reply) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription" ? new Promise<Reply>((r) => (reply = r)) : Promise.resolve(kjv),
    )
    const { transcription } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    await transcription.start()

    const stopping = transcription.stop()
    // KJV, then ESV, then KJV again before the reply lands. The reply says ESV,
    // as Rust took the stop between the two picks.
    useBibleStore.getState().followTranslation({ translation_id: 5, revision: 2 })
    useBibleStore.getState().followTranslation({ translation_id: 1, revision: 3 })
    reply({ translation_id: 5, revision: 2 })
    await stopping
    expect(useBibleStore.getState().activeTranslationId).toBe(1)
  })

  it("drops a partial from a session that has stopped", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const stopped = transcription.session()
    await transcription.stop()
    emit("transcript_partial", { text: "and the word", is_final: false, confidence: 0.5 }, stopped)
    expect(transcript.getState().currentPartial).toBe("")
  })

  it("follows a voice Bible command only from the session it was heard in, never in a mic test", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    const followTranslation = vi.fn()
    useBibleStore.setState({ followTranslation })
    startEvents()
    const say = (session: number) =>
      emit("translation_command", { abbreviation: "WEB", translation_id: 2, revision: 2 }, session)

    await transcription.start()
    const service = transcription.session()
    say(service)
    expect(followTranslation).toHaveBeenCalledWith(expect.objectContaining({ translation_id: 2 }))

    await transcription.stop()
    say(service)
    await transcription.startTest()
    say(transcription.session())
    expect(followTranslation).toHaveBeenCalledTimes(1)
  })

  it("a late stt_ended from a stopped session leaves the next one listening", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const first = transcription.session()
    await transcription.stop()
    await transcription.start()
    const second = transcription.session()

    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 }, first)

    expect(transcription.session()).toBe(second)
    expect(transcript.getState().isTranscribing).toBe(true)
    expect(transcript.getState().connectionStatus).toBe("connecting")
    expect(mockError).not.toHaveBeenCalled()
  })

  it("drops late connection and audio events from a stopped session", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const first = transcription.session()
    await transcription.stop()
    await transcription.start()
    transcript.getState().setConnectionStatus("connected")

    emit("stt_disconnected", null, first)
    emit("stt_error", "WebSocket closed unexpectedly", first)
    emit("audio_source_lost", null, first)

    expect(transcript.getState().connectionStatus).toBe("connected")
    expect(mockError).not.toHaveBeenCalled()
  })

  it("drops a late partial from a stopped session and keeps its late final words", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const first = transcription.session()
    await transcription.stop()
    await transcription.start()

    emit("transcript_partial", { text: "and the wor", is_final: false, confidence: 0.4 }, first)
    emit("transcript_final", { text: "and the word", is_final: true, confidence: 0.9 }, first)

    // Service words that arrive late still belong in the transcript. Only a
    // Test mic session's words are dropped (see mic.test.ts).
    expect(transcript.getState().segments.map((x) => x.text)).toEqual(["and the word"])
    expect(transcript.getState().currentPartial).toBe("")
  })

  it("drops a late translation switch from a stopped session", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    startEvents()
    await transcription.start()
    const first = transcription.session()
    await transcription.stop()
    await transcription.start()
    const before = useBibleStore.getState().activeTranslationId

    emit(
      "translation_command",
      { abbreviation: "ESV", translation_id: before + 1, revision: 5 },
      first,
    )
    expect(useBibleStore.getState().activeTranslationId).toBe(before)

    emit(
      "translation_command",
      { abbreviation: "ESV", translation_id: before + 1, revision: 5 },
      transcription.session(),
    )
    expect(useBibleStore.getState().activeTranslationId).toBe(before + 1)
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

describe("mic meter", () => {
  const loud = { rms: 0.6, peak: 0.9 }
  const quiet = { rms: 0, peak: 0 }
  const level = (session: number, data = loud) => emit("audio_level", data, session)

  async function listening() {
    mockInvoke.mockResolvedValue(undefined)
    const loaded = await load()
    const { useAudioStore } = await import("@/stores/audio-store")
    loaded.startEvents()
    await loaded.transcription.start()
    level(loaded.transcription.session())
    expect(useAudioStore.getState().level).toEqual(loud)
    return { ...loaded, audio: useAudioStore }
  }

  it("drops to zero on Stop and ignores levels the capture sends after it", async () => {
    const { transcription, audio } = await listening()
    const first = transcription.session()
    mockInvoke.mockResolvedValue(kjv)
    await transcription.stop()
    expect(audio.getState().level).toEqual(quiet)

    level(first)
    expect(audio.getState().level).toEqual(quiet)
  })

  it("ignores a late level from the last capture after a quick restart", async () => {
    let replyToStart: () => void = () => {}
    const { transcription, audio } = await listening()
    const first = transcription.session()
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "start_transcription"
        ? new Promise<void>((r) => (replyToStart = r))
        : Promise.resolve(kjv),
    )
    await transcription.stop()
    const starting = transcription.start()

    // The old capture's last frame lands after the new start was sent.
    level(first)
    expect(audio.getState().level).toEqual(quiet)
    replyToStart()
    await starting
    level(first)
    expect(audio.getState().level).toEqual(quiet)

    level(transcription.session())
    expect(audio.getState().level).toEqual(loud)
  })

  it("drops to zero when the provider ends on its own", async () => {
    const { transcription, audio } = await listening()
    const first = transcription.session()
    emit("stt_ended", { error: "socket closed", translation_id: 1, revision: 1 }, first)
    expect(audio.getState().level).toEqual(quiet)

    level(first)
    expect(audio.getState().level).toEqual(quiet)
  })

  it("shows the Settings mic check only while nothing is listening", async () => {
    const { transcription, audio } = await listening()
    const check = (data: typeof loud) =>
      handlers.get("audio_level")!({ payload: { session: null, data } })

    // The mic check's untagged level can't take over a running meter.
    check({ rms: 0.2, peak: 0.3 })
    expect(audio.getState().level).toEqual(loud)

    mockInvoke.mockResolvedValue(kjv)
    await transcription.stop()
    check({ rms: 0.2, peak: 0.3 })
    expect(audio.getState().level).toEqual({ rms: 0.2, peak: 0.3 })
  })

  it("shows no level before a start", async () => {
    const { startEvents, transcription } = await load()
    const { useAudioStore } = await import("@/stores/audio-store")
    startEvents()
    level(transcription.session())
    expect(useAudioStore.getState().level).toEqual(quiet)
  })
})
