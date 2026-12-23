// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import { speechModel } from "@/lib/speech-model"
import { SpeechModel } from "./speech-model"

const READY = { ready: true, removable: true, downloading: false, bytes: 874_188_075, partial: 0 }
let host: HTMLDivElement
let root: Root
let useDeepgram: ReturnType<typeof vi.fn<() => void>>

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  speechModel.reset()
  useDeepgram = vi.fn<() => void>()
  invoke.mockReset().mockImplementation((cmd: string) => {
    if (cmd === "whisper_model_status") return Promise.resolve(READY)
    if (cmd === "check_whisper_speed")
      return Promise.resolve({ verdict: "slow", phraseSeconds: 3.4 })
    if (cmd === "delete_whisper_model") return Promise.resolve({ ...READY, ready: false })
    return Promise.resolve()
  })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const button = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)

const question = () => document.querySelector('[role="alertdialog"]')

async function render(autoCheck: boolean) {
  await act(async () =>
    root.render(<SpeechModel autoCheck={autoCheck} onUseDeepgram={useDeepgram} />),
  )
}

describe("SpeechModel in Settings", () => {
  it("waits for the button before working the processor", async () => {
    await render(false)
    expect(invoke).not.toHaveBeenCalledWith("check_whisper_speed")
    await act(async () => button("Check this computer's speed")!.click())
    expect(host.textContent).toContain("words land about 3.4 seconds after each phrase")
    act(() => button("Use Deepgram instead")!.click())
    expect(useDeepgram).toHaveBeenCalledOnce()
  })

  it("removes a downloaded model, and setup never offers to", async () => {
    await render(true)
    expect(host.textContent).toContain("Speech model downloaded")
    expect(button("Remove")).toBeUndefined()

    await render(false)
    await act(async () => button("Remove")!.click())
    expect(question()!.textContent).toContain("Remove the speech model from this computer?")
    expect(question()!.textContent).toContain("download all 874 MB again")
    await act(async () => button("Keep it", question()!)!.click())
    expect(question()).toBeNull()
    expect(invoke).not.toHaveBeenCalledWith("delete_whisper_model")

    await act(async () => button("Remove")!.click())
    await act(async () => button("Remove", question()!)!.click())
    expect(invoke).toHaveBeenCalledWith("delete_whisper_model")
    expect(button("Download speech model (874 MB)")).toBeDefined()
  })

  it("removes a download that stopped part way, in Settings only", async () => {
    const partial = { ...READY, ready: false, removable: false, partial: 312_000_000 }
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "whisper_model_status") return Promise.resolve(partial)
      if (cmd === "delete_whisper_model") return Promise.resolve({ ...partial, partial: 0 })
      return Promise.resolve({ verdict: "good", phraseSeconds: 1.2 })
    })
    await render(true)
    expect(host.textContent).not.toContain("Remove partial download")

    await render(false)
    await act(async () => button("Remove partial download (312 MB)")!.click())
    expect(question()!.textContent).toContain("starts from the beginning")
    expect(invoke).not.toHaveBeenCalledWith("delete_whisper_model")
    await act(async () => button("Remove", question()!)!.click())
    expect(invoke).toHaveBeenCalledWith("delete_whisper_model")
    expect(host.textContent).not.toContain("Remove partial download")
    expect(button("Download speech model (874 MB)")).toBeDefined()
  })

  it("offers the download only once the check has said how it would go", async () => {
    let answer!: (check: unknown) => void
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "whisper_model_status") return Promise.resolve({ ...READY, ready: false })
      if (cmd === "check_whisper_speed") return new Promise((r) => (answer = r))
      return Promise.resolve()
    })
    await render(true)
    expect(host.textContent).toContain("Checking how fast this computer is…")
    expect(host.textContent).not.toContain("Download")

    await act(async () => answer({ verdict: "too_slow", phraseSeconds: 53 }))
    expect(button("Download anyway (874 MB)")).toBeDefined()
  })

  it("asks for a check with enough memory before offering the download", async () => {
    const checks = [
      { verdict: "low_memory", phraseSeconds: null },
      { verdict: "good", phraseSeconds: 1.2 },
    ]
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "whisper_model_status") return Promise.resolve({ ...READY, ready: false })
      if (cmd === "check_whisper_speed") return Promise.resolve(checks.shift())
      return Promise.resolve()
    })
    await render(true)
    expect(host.textContent).toContain("Not enough free memory right now.")
    expect(button("Use Deepgram instead")).toBeDefined()
    expect(host.textContent).not.toContain("Download")

    await act(async () => button("Check again")!.click())
    expect(button("Download speech model (874 MB)")).toBeDefined()
  })
})
