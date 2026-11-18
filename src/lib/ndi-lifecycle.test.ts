import { describe, expect, it, vi } from "vitest"
import { NDI_FEED_OFF, useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { applyNdiOutput } from "./ndi-lifecycle"

const invoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args) as unknown,
}))
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve() }))

describe("applyNdiOutput", () => {
  it("keeps the feed on when an earlier start fails after a later On started it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    useNdiFeeds.setState({ audience: NDI_FEED_OFF })
    let failFirst: (error: string) => void = () => {}
    let starts = 0
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "start_ndi" && ++starts === 1) {
        return new Promise((_, reject) => (failFirst = reject))
      }
      return Promise.resolve()
    })
    const set = (enabled: boolean) => {
      useNdiStore.getState().setOutput("audience", { enabled })
      return applyNdiOutput("audience")
    }

    // On, Off, On while the first start is still out.
    const applied = [set(true), set(false), set(true)]
    await new Promise((r) => setTimeout(r, 0))
    failFirst("NDI runtime not found")
    await Promise.all(applied)

    expect(invoke.mock.calls.map(([cmd]) => cmd as string)).toEqual([
      "start_ndi",
      "stop_ndi",
      "start_ndi",
    ])
    expect(useNdiFeeds.getState().audience).toEqual({ on: true, error: null })
  })
})
