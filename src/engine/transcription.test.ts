import { beforeEach, describe, expect, it, vi } from "vitest"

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

/** Deliver a backend event tagged with the session it came from. */
function emit(event: string, session: number, data: unknown = null) {
  handlers.get(event)!({ payload: { session, data } })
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
    })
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
    emit("stt_connected", id)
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
    // The backend refuses a start at or below the stopped id (stt.rs).
    expect(stop.session).toBeGreaterThanOrEqual(start.session)
    expect(transcript.getState().isTranscribing).toBe(false)
  })

  it("sends one stop for a double click", async () => {
    const replies: Array<(translation: number) => void> = []
    mockInvoke.mockImplementation(() => new Promise<number>((r) => replies.push(r)))
    const { transcript, transcription } = await load()
    transcript.setState({ isTranscribing: true, connectionStatus: "connected" })

    const first = transcription.stop()
    const second = transcription.stop()
    expect(second).toBe(first)
    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(["stop_transcription"])
    replies[0](1)
    await first
    expect(transcript.getState().isTranscribing).toBe(false)
  })

  it("leaves a session started after the stop alone when the stop reply lands late", async () => {
    let replyToStop: (translation: number) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<number>((r) => (replyToStop = r))
        : Promise.resolve(undefined),
    )
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const stopping = transcription.stop()

    // The provider ends while the stop is out, so the operator can start
    // again before the stop's reply arrives.
    emit("stt_ended", transcription.session(), null)
    await transcription.start()
    transcript.getState().setConnectionStatus("connected")
    replyToStop(1)
    await stopping

    expect(transcript.getState().isTranscribing).toBe(true)
    expect(transcript.getState().connectionStatus).toBe("connected")
  })

  it("takes the translation the backend kept, from a switch whose event the stop dropped", async () => {
    let replyToStop: (translation: number) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<number>((r) => (replyToStop = r))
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
    emit("translation_command", heardIn, { abbreviation: "ESV", translation_id: 3 })
    expect(bible.getState().activeTranslationId).toBe(1)

    replyToStop(3)
    await stopping
    expect(bible.getState().activeTranslationId).toBe(3)
  })

  it("takes the translation from a stop that lands after the provider ended", async () => {
    let replyToStop: (translation: number) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<number>((r) => (replyToStop = r))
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
    emit("translation_command", heardIn, { abbreviation: "ESV", translation_id: 3 })
    emit("stt_ended", heardIn, null)

    replyToStop(3)
    await stopping
    expect(bible.getState().activeTranslationId).toBe(3)
    expect(transcript.getState().isTranscribing).toBe(false)
    expect(mockError).not.toHaveBeenCalled()
  })

  it("keeps a translation picked by hand while the stop reply was on its way", async () => {
    let replyToStop: (translation: number) => void = () => {}
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "stop_transcription"
        ? new Promise<number>((r) => (replyToStop = r))
        : Promise.resolve(undefined),
    )
    const { transcription } = await load()
    const bible = (await import("@/stores/bible-store")).useBibleStore
    await transcription.start()
    bible.getState().setActiveTranslation(1)

    // The backend handles the stop first, holding KJV. The operator's pick of
    // NIV reaches it next, and its reply lands here before the stop's.
    const stopping = transcription.stop()
    bible.getState().setActiveTranslation(4)
    replyToStop(1)
    await stopping

    expect(bible.getState().activeTranslationId).toBe(4)
  })

  it("stays quiet when the backend says it was not running", async () => {
    mockInvoke.mockRejectedValue("Transcription is not running")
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

    expect(mockError).toHaveBeenCalledWith("Could not stop transcription", {
      detail: "Audio device disappeared",
    })
    expect(transcript.getState().isTranscribing).toBe(false)
  })
})

describe("backend events", () => {
  it("stt_error sets the error state and reports it", async () => {
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    emit("stt_error", transcription.session(), "WebSocket closed unexpectedly")

    expect(transcript.getState().connectionStatus).toBe("error")
    expect(mockError).toHaveBeenCalledWith("Transcription error", {
      detail: "WebSocket closed unexpectedly",
    })
  })

  it("stt_ended stops listening when the provider ends on its own", async () => {
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    transcript.getState().setTranscribing(true)
    transcript.getState().setPartial("for God so")
    emit("stt_ended", transcription.session(), "socket closed")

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
    emit("stt_ended", transcription.session(), "socket closed")
    resolve()
    await pending

    expect(transcript.getState().isTranscribing).toBe(false)
    expect(transcript.getState().connectionStatus).toBe("error")
  })

  it("transcript_final appends a segment and clears the partial", async () => {
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    const id = transcription.session()
    emit("transcript_partial", id, { text: "in the beg", is_final: false, confidence: 0.5 })
    emit("transcript_final", id, { text: "in the beginning", is_final: true, confidence: 0.9 })

    expect(transcript.getState().segments.map((s) => s.text)).toEqual(["in the beginning"])
    expect(transcript.getState().currentPartial).toBe("")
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

    emit("stt_ended", first, "socket closed")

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

    emit("stt_disconnected", first)
    emit("stt_error", first, "WebSocket closed unexpectedly")
    emit("audio_source_lost", first)

    expect(transcript.getState().connectionStatus).toBe("connected")
    expect(mockError).not.toHaveBeenCalled()
  })

  it("drops late transcript text from a stopped session", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const first = transcription.session()
    await transcription.stop()
    await transcription.start()

    emit("transcript_partial", first, { text: "and the wor", is_final: false, confidence: 0.4 })
    emit("transcript_final", first, { text: "and the word", is_final: true, confidence: 0.9 })

    expect(transcript.getState().segments).toEqual([])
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

    emit("translation_command", first, { abbreviation: "ESV", translation_id: before + 1 })
    expect(useBibleStore.getState().activeTranslationId).toBe(before)

    emit("translation_command", transcription.session(), {
      abbreviation: "ESV",
      translation_id: before + 1,
    })
    expect(useBibleStore.getState().activeTranslationId).toBe(before + 1)
  })

  it("stops delivering once disposed, even before listen resolves", async () => {
    const { transcript, startEvents } = await load()
    const stop = startEvents()
    const handler = handlers.get("stt_connected")!
    stop()
    handler({ payload: null })
    expect(transcript.getState().connectionStatus).toBe("disconnected")
  })
})

describe("mic meter", () => {
  const loud = { rms: 0.6, peak: 0.9 }
  const quiet = { rms: 0, peak: 0 }
  const level = (session: number, data = loud) => emit("audio_level", session, data)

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
    mockInvoke.mockResolvedValue(1)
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
        : Promise.resolve(1),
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
    emit("stt_ended", first, "socket closed")
    expect(audio.getState().level).toEqual(quiet)

    level(first)
    expect(audio.getState().level).toEqual(quiet)
  })

  it("shows no level before a start", async () => {
    const { startEvents, transcription } = await load()
    const { useAudioStore } = await import("@/stores/audio-store")
    startEvents()
    level(transcription.session())
    expect(useAudioStore.getState().level).toEqual(quiet)
  })
})
