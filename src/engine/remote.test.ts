import { beforeEach, describe, expect, it, vi } from "vitest"

const mockInvoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}))

const flush = () => new Promise<void>((r) => queueMicrotask(r))

function lastStatus() {
  const calls = mockInvoke.mock.calls.filter(([cmd]) => cmd === "update_remote_status")
  return calls.at(-1)?.[1] as { onAir: boolean; liveVerse: string | null }
}

beforeEach(() => mockInvoke.mockReset().mockResolvedValue(undefined))

describe("remote status", () => {
  it("reports a countdown as on air and sends null once the verse is cleared", async () => {
    vi.resetModules()
    const [{ startRemote }, { useBroadcastStore }] = await Promise.all([
      import("./remote"),
      import("@/stores/broadcast-store"),
    ])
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
})
