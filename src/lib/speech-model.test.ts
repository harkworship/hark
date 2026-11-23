import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, handlers } = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  }),
}))

import { island } from "@/engine/island"
import { megabytes, speechModel, useSpeechModel, verdictWords } from "./speech-model"

const MISSING = {
  ready: false,
  removable: false,
  downloading: false,
  bytes: 874_188_075,
  partial: 0,
}
const READY = { ...MISSING, ready: true, removable: true }
const state = () => useSpeechModel.getState()
const progress = (received: number, stage = "download") =>
  handlers.get("whisper_download")?.({ payload: { received, total: MISSING.bytes, stage } })

beforeEach(() => {
  invoke.mockReset()
  handlers.clear()
  speechModel.reset()
  island.reset()
  useSpeechModel.setState({ status: MISSING })
})

describe("download", () => {
  it("shows progress, then the check, then ready", async () => {
    let finish!: (s: unknown) => void
    invoke.mockReturnValue(new Promise((r) => (finish = r)))
    const done = speechModel.download()
    expect(state().received).toBe(0)
    await Promise.resolve()
    progress(400_000_000)
    expect(state().received).toBe(400_000_000)
    progress(MISSING.bytes, "check")
    expect(state().verifying).toBe(true)
    finish(READY)
    await done
    expect(state()).toMatchObject({ status: READY, received: null, verifying: false, error: null })
    expect(handlers.has("whisper_download")).toBe(false)
    expect(island.get().notice?.title).toBe("Speech on this computer is ready")
  })

  it("starts once while one is running, and not when the model is here", async () => {
    let finish!: (s: unknown) => void
    invoke.mockReturnValue(new Promise((r) => (finish = r)))
    const first = speechModel.download()
    await speechModel.download()
    expect(invoke).toHaveBeenCalledTimes(1)
    finish(READY)
    await first
    await speechModel.download()
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it("keeps the reason inline and on the island when it fails", async () => {
    invoke.mockRejectedValue(
      "The download stopped early. Press Download to pick up where it left off.",
    )
    await speechModel.download()
    expect(state().received).toBeNull()
    expect(state().error).toBe(
      "The download stopped early. Press Download to pick up where it left off.",
    )
    expect(island.get().errors.map((n) => n.detail)).toEqual([state().error])
  })

  it("asks how much arrived after a broken download, so Settings can offer to remove it", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "download_whisper_model"
        ? Promise.reject("The download stopped early. Press Download to pick up where it left off.")
        : Promise.resolve({ ...MISSING, partial: 300_000_000 }),
    )
    await speechModel.download()
    await Promise.resolve()
    expect(invoke).toHaveBeenLastCalledWith("whisper_model_status")
    expect(state().status?.partial).toBe(300_000_000)
  })

  it("shows Cancel taking hold until the download stops", async () => {
    let refuse!: (why: unknown) => void
    invoke.mockImplementation((cmd: string) =>
      cmd === "download_whisper_model"
        ? new Promise((_, r) => (refuse = r))
        : Promise.resolve(cmd === "whisper_model_status" ? MISSING : undefined),
    )
    speechModel.cancel()
    expect(state().cancelling).toBe(false)
    const done = speechModel.download()
    speechModel.cancel()
    speechModel.cancel()
    expect(state().cancelling).toBe(true)
    expect(invoke.mock.calls.filter(([c]) => c === "cancel_whisper_download")).toHaveLength(1)
    refuse("Download cancelled")
    await done
    expect(state()).toMatchObject({ received: null, cancelling: false, error: null })
  })

  it("treats a cancel as the operator's choice, not a failure", async () => {
    invoke.mockRejectedValue("Download cancelled")
    await speechModel.download()
    expect(state()).toMatchObject({ received: null, error: null })
    expect(island.get().errors).toEqual([])
  })
})

describe("speed check", () => {
  it("keeps the verdict, and says why when the check fails", async () => {
    invoke.mockResolvedValueOnce({ verdict: "too_slow", phraseSeconds: 104.6 })
    await speechModel.checkSpeed()
    expect(state()).toMatchObject({ checking: false, check: { verdict: "too_slow" } })
    expect(verdictWords(state().check!)).toContain("about 105 seconds")

    invoke.mockRejectedValueOnce("Stop listening first. The speed check needs the whole computer.")
    await speechModel.checkSpeed()
    expect(state().error).toBe("Stop listening first. The speed check needs the whole computer.")
  })
})

describe("remove", () => {
  it("frees the disk, and says why it couldn't", async () => {
    useSpeechModel.setState({ status: READY })
    invoke.mockResolvedValueOnce(MISSING)
    await speechModel.remove()
    expect(invoke).toHaveBeenCalledWith("delete_whisper_model")
    expect(state()).toMatchObject({ status: MISSING, removing: false })

    invoke.mockRejectedValueOnce("Stop listening before removing the speech model.")
    await speechModel.remove()
    expect(state()).toMatchObject({
      removing: false,
      error: "Stop listening before removing the speech model.",
    })
  })
})

describe("words", () => {
  it("gives sizes in decimal megabytes and delays in plain seconds", () => {
    expect(megabytes(874_188_075)).toBe("874 MB")
    expect(verdictWords({ verdict: "good", phraseSeconds: 0.4 })).toContain("under a second")
    expect(verdictWords({ verdict: "slow", phraseSeconds: 3.24 })).toContain("3.2 seconds")
  })
})
