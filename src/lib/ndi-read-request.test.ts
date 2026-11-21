import { beforeEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(() => Promise.resolve()) }))

import { applyNdiOutput, readNdiFeeds } from "@/lib/ndi-lifecycle"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"

beforeEach(() => invoke.mockReset())

// Module state starts fresh in this file, as it does after a webview reload.
it("lets a stop asked for during the boot read decide over a read that finds the feed on", async () => {
  const held: (() => void)[] = []
  invoke.mockImplementation((cmd: string, args?: { outputId: string }) => {
    if (cmd === "get_ndi_status") {
      const reply = args?.outputId === "hark-audience" ? { active: true } : null
      return new Promise((r) => held.push(() => r(reply)))
    }
    return Promise.resolve()
  })
  const read = readNdiFeeds()
  useNdiStore.getState().setOutput("audience", { enabled: false })
  await applyNdiOutput("audience")
  expect(invoke).toHaveBeenCalledWith("stop_ndi", { outputId: "hark-audience" })

  held.splice(0).forEach((reply) => reply())
  await read
  expect(useNdiStore.getState().audience.enabled).toBe(false)
  expect(useNdiFeeds.getState().audience).toEqual({
    on: false,
    unknown: false,
    error: null,
    busy: false,
  })
})
