import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { island } from "@/engine/island"
import { refreshDevices } from "@/lib/settings-dialog"
import { useAudioStore } from "@/stores/audio-store"
import type { DeviceInfo } from "@/types"

const usb = { id: "usb-1", name: "USB mic" } as DeviceInfo

beforeEach(() => {
  invoke.mockReset()
  island.reset()
  useAudioStore.setState({ devices: [usb] })
})

describe("refreshDevices", () => {
  it("keeps the newest list when an older look replies last", async () => {
    let older!: (d: DeviceInfo[]) => void
    invoke.mockReturnValueOnce(new Promise((r) => (older = r))).mockResolvedValueOnce([])
    const first = refreshDevices()
    await refreshDevices()
    older([usb])
    await first
    expect(useAudioStore.getState().devices).toEqual([])
  })

  it("says on the island when the mics can't be listed", async () => {
    invoke.mockRejectedValueOnce("the audio system is not running")
    await refreshDevices()
    const said = JSON.stringify(island.get())
    expect(said).toContain("Hark couldn't list the mics")
    expect(said).toContain("the audio system is not running")
  })

  it("clears an earlier mic-list island error once a later look succeeds", async () => {
    invoke.mockRejectedValueOnce("the audio system is not running").mockResolvedValueOnce([usb])
    await refreshDevices()
    expect(island.get().errors.some((e) => e.id === "mic-list")).toBe(true)
    await refreshDevices()
    expect(island.get().errors.some((e) => e.id === "mic-list")).toBe(false)
  })

  it("stays quiet with no backend", async () => {
    invoke.mockRejectedValueOnce(new TypeError("no backend"))
    await refreshDevices()
    expect(JSON.stringify(island.get())).not.toContain("couldn't list")
    expect(useAudioStore.getState().devices).toEqual([usb])
  })
})
