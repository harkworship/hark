import { beforeEach, describe, expect, it, vi } from "vitest"
import { useOutputStore } from "@/stores/output-store"
import { outputs, startOutputEvents } from "./outputs"

const replies = new Map<string, (open: boolean) => void>()
const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => new Promise((resolve) => replies.set(cmd, resolve)),
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  replies.clear()
  useOutputStore.setState({ outputOpen: false, stageOpen: false })
})

describe("output visibility", () => {
  it("follows the backend's answer when nothing changed meanwhile", async () => {
    const stop = startOutputEvents()
    replies.get("live_output_is_open")!(true)
    await flush()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(true)
  })

  it("keeps a hide that lands while an older refresh is out", async () => {
    useOutputStore.setState({ outputOpen: true })
    const stop = startOutputEvents()
    // The operator hides the output after the refresh asked but before it answered.
    handlers.get("screen-hidden")!({ payload: "live" })
    replies.get("live_output_is_open")!(true)
    await flush()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(false)
  })

  it("does not mark a screen open when it was hidden while Show was running", async () => {
    const stop = startOutputEvents()
    replies.get("stage_display_is_open")!(false)
    await flush()

    const showing = outputs.show("stage")
    // The window manager hides the stage window after it appears, before
    // the Show reply lands.
    handlers.get("screen-hidden")!({ payload: "stage" })
    replies.get("show_stage_display")!(true)
    await showing
    // The reply was out of date, so the backend is asked again.
    replies.get("stage_display_is_open")!(false)
    await flush()
    stop()

    expect(useOutputStore.getState().stageOpen).toBe(false)
  })

  it("marks a screen open when nothing hid it while Show ran", async () => {
    const stop = startOutputEvents()
    replies.get("stage_display_is_open")!(false)
    await flush()

    const showing = outputs.show("stage")
    replies.get("show_stage_display")!(true)
    await showing
    stop()

    expect(useOutputStore.getState().stageOpen).toBe(true)
  })
})
