import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSettingsStore } from "@/stores/settings-store"
import { anyRejected, serviceKeys, useServiceKeys } from "./service-keys"

const mockInvoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

const entry = () => {
  const { status, draft } = useServiceKeys.getState().deepgram
  return { status, draft }
}

beforeEach(() => {
  mockInvoke.mockReset()
  useSettingsStore.setState({ deepgramApiKey: "old-key", openrouterApiKey: null })
  useServiceKeys.setState({
    deepgram: { status: "idle", draft: "", request: 0 },
    openrouter: { status: "idle", draft: "", request: 0 },
  })
})

describe("serviceKeys.check", () => {
  it("saves a key the service accepts", async () => {
    mockInvoke.mockResolvedValue("ok")
    serviceKeys.edit("deepgram")
    serviceKeys.type("deepgram", "  new-key ")

    expect(await serviceKeys.check("deepgram")).toBe("idle")
    expect(mockInvoke).toHaveBeenCalledWith("check_service_key", {
      service: "deepgram",
      key: "new-key",
    })
    expect(useSettingsStore.getState().deepgramApiKey).toBe("new-key")
    expect(entry()).toEqual({ status: "idle", draft: "" })
  })

  it("keeps the saved key when the service turns the new one down", async () => {
    mockInvoke.mockResolvedValue("rejected")
    expect(await serviceKeys.check("deepgram", "bad-key")).toBe("rejected")
    expect(useSettingsStore.getState().deepgramApiKey).toBe("old-key")
    expect(entry()).toEqual({ status: "rejected", draft: "bad-key" })
    expect(anyRejected(useServiceKeys.getState())).toBe(true)
  })

  it("counts a rejected invoke as an error, not an unreachable service, and saves nothing", async () => {
    mockInvoke.mockRejectedValue(new Error("command failed"))
    expect(await serviceKeys.check("deepgram", "new-key")).toBe("error")
    expect(useSettingsStore.getState().deepgramApiKey).toBe("old-key")
  })

  it("keeps the saved key when the service answers with an error", async () => {
    mockInvoke.mockResolvedValue("error")
    expect(await serviceKeys.check("deepgram", "new-key")).toBe("error")
    expect(useSettingsStore.getState().deepgramApiKey).toBe("old-key")
    expect(entry()).toEqual({ status: "error", draft: "new-key" })
    expect(anyRejected(useServiceKeys.getState())).toBe(false)
  })

  it("ignores an answer for a key that was changed during the check", async () => {
    let reply: (v: string) => void = () => {}
    mockInvoke.mockImplementation(() => new Promise((r) => (reply = r)))
    const pending = serviceKeys.check("deepgram", "first-key")
    serviceKeys.type("deepgram", "second-key")
    reply("ok")

    expect(await pending).toBe("editing")
    expect(useSettingsStore.getState().deepgramApiKey).toBe("old-key")
    expect(entry()).toEqual({ status: "editing", draft: "second-key" })
  })

  it("ignores the answer to a cancelled check of the same key", async () => {
    const replies: Array<(v: string) => void> = []
    mockInvoke.mockImplementation(() => new Promise((r) => replies.push(r)))
    const first = serviceKeys.check("deepgram", "same-key")
    serviceKeys.cancel("deepgram")
    const second = serviceKeys.check("deepgram", "same-key")

    replies[0]("ok")
    expect(await first).toBe("checking")
    replies[1]("rejected")
    expect(await second).toBe("rejected")
    expect(useSettingsStore.getState().deepgramApiKey).toBe("old-key")
    expect(entry()).toEqual({ status: "rejected", draft: "same-key" })
  })

  it("does nothing for an empty key", async () => {
    serviceKeys.edit("deepgram", "   ")
    expect(await serviceKeys.check("deepgram")).toBe("editing")
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  it("forgets the saved key on remove", () => {
    serviceKeys.remove("deepgram")
    expect(useSettingsStore.getState().deepgramApiKey).toBeNull()
  })
})
