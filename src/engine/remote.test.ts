import { beforeEach, describe, expect, it, vi } from "vitest"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { startRemote } from "./remote"

const mockInvoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}))

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

function lastStatus() {
  const calls = mockInvoke.mock.calls.filter(([cmd]) => cmd === "update_remote_status")
  return calls.at(-1)?.[1] as { onAir: boolean; liveVerse: string | null }
}

beforeEach(() => {
  mockInvoke.mockReset().mockResolvedValue(undefined)
})

describe("remote status", () => {
  it("reports a countdown as on air and sends null once the verse is cleared", async () => {
    const stop = startRemote()

    useBroadcastStore.setState({
      program: { reference: "John 3:16", segments: [] },
      programCountdown: null,
    })
    await flush()
    expect(lastStatus()).toMatchObject({ onAir: true, liveVerse: "John 3:16" })

    useBroadcastStore.setState({
      program: null,
      programCountdown: { endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" },
    })
    await flush()
    expect(lastStatus()).toMatchObject({ onAir: true, liveVerse: null })

    useBroadcastStore.setState({ programCountdown: null })
    await flush()
    expect(lastStatus()).toMatchObject({ onAir: false, liveVerse: null })
    stop()
  })

  it("sends one status at a time and skips to the newest", async () => {
    useBroadcastStore.setState({ program: null, programCountdown: null })
    let release: () => void = () => {}
    mockInvoke.mockImplementation(() => new Promise<void>((r) => (release = r)))
    const stop = startRemote()
    await flush()
    const sent = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "update_remote_status")
    expect(sent()).toHaveLength(1)

    for (const reference of ["John 3:16", "John 3:17", "John 3:18"]) {
      useBroadcastStore.setState({ program: { reference, segments: [] } })
      await flush()
    }
    // The first write is still out, so nothing else has gone.
    expect(sent()).toHaveLength(1)

    release()
    await flush()
    expect(sent()).toHaveLength(2)
    expect(lastStatus()).toMatchObject({ liveVerse: "John 3:18" })
    stop()
  })
})
