import { beforeEach, describe, expect, it, vi } from "vitest"
import { useOutputStore } from "@/stores/output-store"
import { outputs, startOutputEvents } from "./outputs"

const replies = new Map<string, (answer: unknown) => void>()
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
    // An open screen also says which display it was last shown on.
    const projector = {
      name: "Epson",
      position: { x: 1920, y: 0 },
      size: { width: 1920, height: 1080 },
    }
    replies.get("live_output_shown_on")!(projector)
    await flush()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(true)
    expect(useOutputStore.getState().shownOn.live).toEqual(projector)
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

  it("keeps a screen closed when it is hidden on its own while a show waits", async () => {
    const stop = startOutputEvents()
    replies.get("live_output_is_open")!(false)
    await flush()
    // A pick waits for the read-back. The screen covers the operator's
    // display, and Esc there hides it before the reply comes.
    const shown = outputs.show("live", undefined, true)
    await flush()
    handlers.get("screen-hidden")!({ payload: "live" })
    const display = {
      name: "Built-in",
      position: { x: 0, y: 0 },
      size: { width: 1920, height: 1080 },
    }
    replies.get("show_live_output")!({
      chosen: true,
      display,
      index: 0,
      on: display,
      hidden: false,
    })
    expect(await shown).toBeNull()
    stop()

    expect(useOutputStore.getState().outputOpen).toBe(false)
  })
})
