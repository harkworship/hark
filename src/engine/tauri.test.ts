import { describe, expect, it, vi } from "vitest"

const { listen } = vi.hoisted(() => ({ listen: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({ listen }))

import { on, reportListenFailures } from "./tauri"

describe("on", () => {
  it("reports a listener that fails to register to the part that asked for it", async () => {
    listen.mockRejectedValueOnce("no event bus")
    const failed = vi.fn()
    reportListenFailures(failed, () => on("stt_ended", () => {}))
    await new Promise<void>((r) => setTimeout(r, 0))

    expect(failed).toHaveBeenCalledWith(new Error("Could not listen for stt_ended: no event bus"))
  })

  it("stays quiet about a failure after it was disposed", async () => {
    listen.mockRejectedValueOnce("no event bus")
    const failed = vi.fn()
    const off = reportListenFailures(failed, () => on("stt_ended", () => {}))
    off()
    await new Promise<void>((r) => setTimeout(r, 0))

    expect(failed).not.toHaveBeenCalled()
  })
})
