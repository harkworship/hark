// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Calls wait until the test ends, so a start still in flight does not hold the
// engine's busy flag into the next test.
const waiting: (() => void)[] = []
const mockInvoke = vi.fn<(...args: unknown[]) => Promise<void>>(
  () => new Promise((resolve) => waiting.push(resolve)),
)

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}))

import { useTranscriptStore } from "@/stores/transcript-store"
import { TranscriptPanel } from "./transcript-panel"

function button(label: string) {
  return Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label)
}

describe("transcript panel footer", () => {
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    mockInvoke.mockClear()
    useTranscriptStore.setState({
      isTranscribing: false,
      isStarting: false,
      connectionStatus: "disconnected",
    })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<TranscriptPanel />))
  })

  afterEach(async () => {
    act(() => root.unmount())
    await act(async () => waiting.splice(0).forEach((resolve) => resolve()))
  })

  it("lets the operator cancel a start that is still connecting", async () => {
    await act(async () => button("Start transcribing")!.click())
    expect(useTranscriptStore.getState().connectionStatus).toBe("connecting")
    expect(button("Start transcribing")).toBeUndefined()

    mockInvoke.mockResolvedValueOnce(undefined)
    await act(async () => button("Stop transcribing")!.click())

    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {
      session: expect.any(Number),
    })
    expect(useTranscriptStore.getState().connectionStatus).toBe("disconnected")
    expect(button("Start transcribing")).toBeDefined()
  })

  it("keeps Stop while a start that already connected waits for its reply", async () => {
    await act(async () => button("Start transcribing")!.click())
    // stt_connected for this session lands before start_transcription replies.
    act(() => useTranscriptStore.getState().setConnectionStatus("connected"))

    expect(button("Start transcribing")).toBeUndefined()
    expect(button("Stop transcribing")).toBeDefined()
  })
})
