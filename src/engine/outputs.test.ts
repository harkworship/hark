import { beforeEach, describe, expect, it, vi } from "vitest"
import { useOutputStore } from "@/stores/output-store"
import { startOutputEvents } from "./outputs"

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
})
