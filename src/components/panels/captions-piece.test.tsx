// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { useAudioStore } from "@/stores/audio-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { TranscriptSegment } from "@/types"
import { BEHIND_MS, CaptionsPiece, SILENT_MS } from "./captions-piece"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

const piece = () => host.querySelector<HTMLElement>('[data-slot="captions-piece"]')!
const status = () => piece().querySelector('[data-part="status"]')!
const caption = () => piece().querySelector('[data-part="caption"]')!
const level = (rms: number) => useAudioStore.getState().setLevel({ rms, peak: rms })

function segment(text: string): TranscriptSegment {
  return { id: text, text, is_final: true, confidence: 1, words: [], timestamp: Date.now() }
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 22, 10, 44))
  useTranscriptStore.setState({
    segments: [],
    currentPartial: "",
    isTranscribing: false,
    isStarting: false,
    connectionStatus: "connected",
  })
  useSettingsStore.setState({ sttProvider: "whisper" })
  level(0)
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<CaptionsPiece />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe("Live captions", () => {
  it("names the button that starts listening when the mic is off", () => {
    expect(piece().dataset.state).toBe("off")
    expect(status().textContent).toBe("Mic is off")
    expect(caption().textContent).toBe("Press Start listening to see what Hark hears.")
    expect(caption().className).toContain("text-text-2")
  })

  it("shows the latest words with verse references marked", () => {
    act(() => useTranscriptStore.setState({ isTranscribing: true }))
    act(() => useTranscriptStore.getState().addSegment(segment("Open your Bibles.")))
    act(() => useTranscriptStore.getState().setPartial("Turn to John 3:16 with me"))

    expect(status().textContent).toBe("Hearing")
    expect(caption().textContent).toBe("Open your Bibles. Turn to John 3:16 with me")
    expect(caption().className).toContain("text-text")
    const ref = caption().querySelector("[data-ref]")!
    expect(ref.textContent).toBe("John 3:16")
    expect(ref.className).toContain("text-hear")
  })

  it("cuts the start of a long line so the newest words stay in view", () => {
    // The paragraph runs right to left for its overflow only; the words inside
    // stay left to right.
    act(() => useTranscriptStore.setState({ isTranscribing: true }))
    act(() => useTranscriptStore.getState().addSegment(segment("Open your Bibles.")))
    expect(caption().getAttribute("dir")).toBe("rtl")
    expect(caption().className).toContain("text-ellipsis")
    expect(caption().className).toContain("whitespace-nowrap")
    expect(caption().firstElementChild!.getAttribute("dir")).toBe("ltr")
  })

  it("reads a quiet note from its start and lets it wrap", () => {
    expect(caption().textContent).toBe("Press Start listening to see what Hark hears.")
    expect(caption().getAttribute("dir")).toBe("ltr")
    expect(caption().className).toContain("line-clamp-2")
    expect(caption().className).not.toContain("whitespace-nowrap")
  })

  it("says when it last heard words after a quiet spell, and recovers", () => {
    act(() => useTranscriptStore.setState({ isTranscribing: true }))
    act(() => useTranscriptStore.getState().addSegment(segment("Amen.")))
    act(() => vi.advanceTimersByTime(SILENT_MS - 1))
    expect(status().textContent).toBe("Hearing")

    act(() => vi.advanceTimersByTime(1))
    expect(piece().dataset.state).toBe("silent")
    expect(status().textContent).toBe("Not hearing")
    expect(status().className).toContain("text-warning")
    expect(caption().textContent).toMatch(/^Nothing heard since 10:44/)

    act(() => useTranscriptStore.getState().setPartial("Let us pray"))
    expect(status().textContent).toBe("Hearing")
    expect(caption().textContent).toBe("Amen. Let us pray")
  })

  it("counts the quiet from when listening started", () => {
    act(() => vi.advanceTimersByTime(SILENT_MS * 3))
    act(() => useTranscriptStore.setState({ isStarting: true }))
    expect(status().textContent).toBe("Hearing")
    act(() => vi.advanceTimersByTime(SILENT_MS))
    expect(status().textContent).toBe("Not hearing")
  })

  describe("with speech Whisper has not turned into words yet", () => {
    const speakThenWait = () => {
      act(() => useTranscriptStore.setState({ isTranscribing: true }))
      act(() => useTranscriptStore.getState().addSegment(segment("Amen.")))
      act(() => vi.advanceTimersByTime(5_000))
      act(() => level(0.05))
      act(() => level(0))
      act(() => vi.advanceTimersByTime(SILENT_MS - 5_000))
    }

    it("waits for the words, with the last ones up and no warning", () => {
      speakThenWait()
      expect(status().textContent).toBe("Waiting for words")
      expect(status().className).not.toContain("text-warning")
      expect(caption().textContent).toBe("Amen.")

      act(() => useTranscriptStore.getState().addSegment(segment("Let us pray.")))
      expect(status().textContent).toBe("Hearing")
    })

    it("says it is not hearing when the words never come", () => {
      speakThenWait()
      act(() => vi.advanceTimersByTime(BEHIND_MS - (SILENT_MS - 5_000) - 1))
      expect(status().textContent).toBe("Waiting for words")
      act(() => vi.advanceTimersByTime(1))
      expect(status().textContent).toBe("Not hearing")
    })

    it("stops warning as soon as someone speaks after a long quiet", () => {
      act(() => useTranscriptStore.setState({ isTranscribing: true }))
      act(() => vi.advanceTimersByTime(SILENT_MS * 2))
      expect(status().textContent).toBe("Not hearing")
      act(() => level(0.05))
      expect(status().textContent).toBe("Waiting for words")
    })

    it("still warns when Whisper reported an error", () => {
      act(() => useTranscriptStore.setState({ connectionStatus: "error" }))
      speakThenWait()
      expect(status().textContent).toBe("Not hearing")
    })

    it("still warns with Deepgram, whose words never take this long", () => {
      act(() => useSettingsStore.setState({ sttProvider: "deepgram" }))
      speakThenWait()
      expect(status().textContent).toBe("Not hearing")
    })
  })

  it("does not take the hum of an empty room for speech", () => {
    act(() => useTranscriptStore.setState({ isTranscribing: true }))
    act(() => level(0.004))
    act(() => vi.advanceTimersByTime(SILENT_MS))
    expect(status().textContent).toBe("Not hearing")
  })
})
