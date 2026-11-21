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
    const replies: Array<(active: Reply) => void> = []
    mockInvoke.mockImplementation(() => new Promise<Reply>((r) => replies.push(r)))
    const { transcript, transcription } = await load()
    transcript.setState({ isTranscribing: true, connectionStatus: "connected" })

    const first = transcription.stop()
    const second = transcription.stop()
    expect(second).toBe(first)
    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(["stop_transcription"])
    replies[0](kjv)
    await first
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

    // The provider ends while the stop is out, so the operator can start
    // again before the stop's reply arrives.
    emit("stt_ended", { error: null, translation_id: 1, revision: 1 }, transcription.session())
    await transcription.start()
    transcript.getState().setConnectionStatus("connected")
    replyToStop(kjv)
    await stopping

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
    const { transcript, startEvents } = await load()
    startEvents()
    emit("stt_error", "WebSocket closed unexpectedly")

    expect(transcript.getState().connectionStatus).toBe("error")
    expect(mockError).toHaveBeenCalledWith("Transcription error", {
      detail: "WebSocket closed unexpectedly",
    })
  })

  it("stt_ended stops listening when the provider ends on its own", async () => {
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

  it("starts the service clock when words arrive without stt_connected", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcription, startEvents } = await load()
    const { island } = await import("./island")
    startEvents()

    await transcription.start()
    emit("transcript_final", { text: "for God so loved", is_final: true, confidence: 0.9 })
    expect(island.get().serviceStart).toBeGreaterThan(0)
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
    expect(mockError).toHaveBeenCalledWith("Could not start transcription", {
      detail: "Whisper model failed to load",
    })
    expect(mockError).not.toHaveBeenCalledWith("Transcription stopped", expect.anything())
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
    expect(mockError).toHaveBeenLastCalledWith("Could not start transcription", {
      detail: "Whisper model failed to load",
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
    const { transcript, startEvents } = await load()
    startEvents()
    emit("transcript_partial", { text: "in the beg", is_final: false, confidence: 0.5 })
    emit("transcript_final", { text: "in the beginning", is_final: true, confidence: 0.9 })

    expect(transcript.getState().segments.map((s) => s.text)).toEqual(["in the beginning"])
    expect(transcript.getState().currentPartial).toBe("")
  })

  it.each(["transcript_partial", "transcript_final"])(
    "%s clears Reconnecting, since words only come from a working provider",
    async (event) => {
      const { transcript, startEvents } = await load()
      startEvents()
      transcript.getState().setTranscribing(true)
      emit("stt_error", "Whisper chunk failed")
      expect(transcript.getState().connectionStatus).toBe("error")

      emit(event, { text: "and we know", is_final: true, confidence: 0.9 })
      expect(transcript.getState().connectionStatus).toBe("connected")
    },
  )

  it("restarts listening on the new mic when the input changes", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { settings, transcript, transcription, startEvents } = await load()
    startEvents()
    settings.setState({ audioDeviceId: "usb-1" })
    await transcription.start()
    mockInvoke.mockClear()

    settings.getState().setAudioDeviceId("usb-2")
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(transcript.getState().isTranscribing).toBe(true))

    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "stop_transcription",
      "start_transcription",
    ])
    expect(mockInvoke).toHaveBeenLastCalledWith(
      "start_transcription",
      expect.objectContaining({ deviceId: "usb-2" }),
    )
  })

  it("follows a voice translation switch whose event a mic switch dropped", async () => {
    // Rust's active translation, which the stop and start replies carry.
    let active = { translation_id: 1, revision: 1 }
    mockInvoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "stop_transcription" || cmd === "start_transcription" ? active : null,
      ),
    )
    const { settings, transcription, startEvents } = await load()
    const { useBibleStore } = await import("@/stores/bible-store")
    useBibleStore.setState({ activeTranslationId: 1 })
    startEvents()
    settings.setState({ audioDeviceId: "usb-1" })
    await transcription.start()
    const old = transcription.session()

    // "read in NIV": Rust switches just before the mic switch stops the old capture.
    active = { translation_id: 3, revision: 2 }
    settings.getState().setAudioDeviceId("usb-2")
    await vi.waitFor(() => expect(transcription.session()).not.toBe(old))
    // Its event reaches the webview only after the switch, and is dropped.
    emit("translation_command", { abbreviation: "NIV", translation_id: 3, revision: 2 }, old)

    await vi.waitFor(() =>
      expect(mockInvoke).toHaveBeenLastCalledWith("start_transcription", expect.anything()),
    )
    await vi.waitFor(() => expect(useBibleStore.getState().activeTranslationId).toBe(3))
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

  it("moves a start still in flight to a mic picked meanwhile", async () => {
    const starts: Array<() => void> = []
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "start_transcription"
        ? new Promise<void>((r) => starts.push(r))
        : Promise.resolve(undefined),
    )
    const { settings, transcript, transcription, startEvents } = await load()
    startEvents()
    settings.setState({ audioDeviceId: "usb-1" })

    const pending = transcription.start()
    settings.getState().setAudioDeviceId("usb-2")
    starts.shift()!()
    await pending
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    starts.shift()!()
    await vi.waitFor(() => expect(transcript.getState().isTranscribing).toBe(true))

    expect(mockInvoke.mock.calls.map(([cmd, args]) => [cmd, args?.deviceId])).toEqual([
      ["start_transcription", "usb-1"],
      ["stop_transcription", undefined],
      ["start_transcription", "usb-2"],
    ])
  })

  it("ends on the last mic picked when picks come during a switch", async () => {
    const starts: Array<() => void> = []
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "start_transcription"
        ? new Promise<void>((r) => starts.push(r))
        : Promise.resolve(undefined),
    )
    const { settings, transcript, transcription, startEvents } = await load()
    startEvents()
    settings.setState({ audioDeviceId: "usb-1" })
    const first = transcription.start()
    starts.shift()!()
    await first
    mockInvoke.mockClear()

    settings.getState().setAudioDeviceId("usb-2")
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    // Two more picks while the switch to usb-2 is starting.
    settings.getState().setAudioDeviceId("usb-3")
    settings.getState().setAudioDeviceId("usb-4")
    await Promise.resolve()
    expect(starts).toHaveLength(1)
    starts.shift()!()
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    starts.shift()!()
    await vi.waitFor(() => expect(transcript.getState().isTranscribing).toBe(true))
    await Promise.resolve()

    expect(mockInvoke.mock.calls.map(([cmd, args]) => [cmd, args?.deviceId])).toEqual([
      ["stop_transcription", undefined],
      ["start_transcription", "usb-2"],
      ["stop_transcription", undefined],
      ["start_transcription", "usb-4"],
    ])
  })

  it("keeps who started listening across a mic switch", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { settings, transcript, transcription, startEvents } = await load()
    startEvents()
    settings.setState({ audioDeviceId: "usb-1" })
    await transcription.start()
    const run = transcription.run()
    const session = transcription.session()

    settings.getState().setAudioDeviceId("usb-2")
    await vi.waitFor(() => expect(transcription.session()).toBe(session + 2))
    await vi.waitFor(() => expect(transcript.getState().isTranscribing).toBe(true))
    expect(transcription.run()).toBe(run)

    await transcription.stop()
    expect(transcription.run()).not.toBe(run)
  })

  it("tries the mic picked during a start when that start fails", async () => {
    const starts: Array<{ ok: () => void; fail: (e: string) => void }> = []
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "start_transcription"
        ? new Promise<void>((ok, fail) => starts.push({ ok, fail }))
        : Promise.resolve(undefined),
    )
    const { settings, transcript, transcription, startEvents } = await load()
    startEvents()
    settings.setState({ audioDeviceId: "usb-1" })

    const pending = transcription.start()
    settings.getState().setAudioDeviceId("usb-2")
    starts.shift()!.fail("Audio device usb-1 not found")
    await pending
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    starts.shift()!.ok()
    await vi.waitFor(() => expect(transcript.getState().isTranscribing).toBe(true))

    expect(mockInvoke.mock.calls.map(([cmd, args]) => [cmd, args?.deviceId])).toEqual([
      ["start_transcription", "usb-1"],
      ["stop_transcription", undefined],
      ["start_transcription", "usb-2"],
    ])
    // The failed mic was already replaced, so there is nothing to report.
    expect(mockError).not.toHaveBeenCalled()
  })

  it("stays stopped after a failed start, even when a mic is picked later", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "start_transcription"
        ? Promise.reject("Audio device usb-1 not found")
        : Promise.resolve(undefined),
    )
    const { settings, transcript, transcription, startEvents } = await load()
    startEvents()
    settings.setState({ audioDeviceId: "usb-1" })
    await transcription.start()
    expect(mockError).toHaveBeenCalledWith("Could not start transcription", {
      detail: "Audio device usb-1 not found",
    })
    mockInvoke.mockClear()

    settings.getState().setAudioDeviceId("usb-2")
    await Promise.resolve()
    expect(mockInvoke).not.toHaveBeenCalled()
    expect(transcript.getState().isTranscribing).toBe(false)
  })

  it("leaves the mic setting alone while not listening", async () => {
    const { settings, startEvents } = await load()
    startEvents()
    settings.getState().setAudioDeviceId("usb-2")
    await Promise.resolve()
    expect(mockInvoke).not.toHaveBeenCalled()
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

  it("drops late transcript text from a stopped session", async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { transcript, transcription, startEvents } = await load()
    startEvents()
    await transcription.start()
    const first = transcription.session()
    await transcription.stop()
    await transcription.start()

    emit("transcript_partial", { text: "and the wor", is_final: false, confidence: 0.4 }, first)
    emit("transcript_final", { text: "and the word", is_final: true, confidence: 0.9 }, first)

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

  it("shows no level before a start", async () => {
    const { startEvents, transcription } = await load()
    const { useAudioStore } = await import("@/stores/audio-store")
    startEvents()
    level(transcription.session())
    expect(useAudioStore.getState().level).toEqual(quiet)
  })
})
