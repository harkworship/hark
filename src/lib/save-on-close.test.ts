import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// A disk the tests control: each write takes a moment, as a real disk does,
// and can be made to fail.
const disk = vi.hoisted(() => ({
  staged: null as unknown,
  items: null as unknown,
  fail: false,
  // A write waits on this before it lands, so a test can hold the disk.
  hold: null as Promise<void> | null,
}))
const { askMock } = vi.hoisted(() => ({ askMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: askMock }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() =>
    Promise.resolve({
      get: vi.fn(),
      set: vi.fn((key: string, value: unknown) => {
        if (key === "items") disk.staged = structuredClone(value)
      }),
      save: vi.fn(async () => {
        const staged = disk.staged
        await new Promise((resolve) => setTimeout(resolve, 20))
        await disk.hold
        if (disk.fail) throw new Error("disk full")
        disk.items = staged
      }),
    }),
  ),
}))

import { hydratePresentations, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types/presentation"
import { SAVE_STALL_MS, saveOnClose } from "./save-on-close"

type Handler = (event: { preventDefault: () => void }) => Promise<void>

/** Tauri's own close: wait for the handler, then destroy the window unless it was stopped. */
async function closeWindow(during?: () => void) {
  let handler: Handler | null = null
  const win = {
    onCloseRequested: vi.fn(async (h: Handler) => {
      handler = h
      return () => {}
    }),
  }
  await saveOnClose(win as never)
  const event = { preventDefault: vi.fn() }
  const done = handler!(event)
  during?.()
  await done
  return { destroyed: event.preventDefault.mock.calls.length === 0, onDisk: disk.items }
}

const onDisk = (items: unknown, id: string) =>
  (items as Presentation[] | null)?.find((p) => p.id === id)

beforeAll(() => hydratePresentations())

beforeEach(() => {
  disk.fail = false
  disk.hold = null
  askMock.mockReset()
  usePresentationStore.getState().openNew()
})

describe("saveOnClose", () => {
  it("writes the open deck, edits and all, before the window goes", async () => {
    // An edit the Studio hasn't saved yet: its pause hasn't run out.
    usePresentationStore.getState().addText()
    const draft = usePresentationStore.getState().draft!

    const { destroyed, onDisk: items } = await closeWindow()
    expect(destroyed).toBe(true)
    expect(onDisk(items, draft.id)?.slides[0].elements.map((e) => e.id)).toEqual(
      draft.slides[0].elements.map((e) => e.id),
    )
  })

  it("writes an edit made while the close write runs", async () => {
    const id = usePresentationStore.getState().draft!.id
    const { destroyed, onDisk: items } = await closeWindow(() =>
      usePresentationStore.getState().setTitle("Renamed while closing"),
    )
    expect(destroyed).toBe(true)
    expect(onDisk(items, id)?.title).toBe("Renamed while closing")
    expect(askMock).not.toHaveBeenCalled()
  })

  it("asks before quitting when the write fails, and stays open on Don't quit", async () => {
    disk.fail = true
    askMock.mockResolvedValue(false)
    expect((await closeWindow()).destroyed).toBe(false)
    expect(askMock).toHaveBeenCalledWith(
      expect.stringContaining("If you quit now"),
      expect.objectContaining({ okLabel: "Quit without saving" }),
    )

    askMock.mockResolvedValue(true)
    expect((await closeWindow()).destroyed).toBe(true)
  })

  it("still closes when the handler throws", async () => {
    disk.fail = true
    askMock.mockRejectedValue(new Error("no dialog"))
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await closeWindow()).destroyed).toBe(true)

    // Something deeper breaks: the handler must not throw, or Tauri never closes.
    const spy = vi.spyOn(usePresentationStore, "getState").mockImplementation(() => {
      throw new Error("store gone")
    })
    expect((await closeWindow()).destroyed).toBe(true)
    spy.mockRestore()
    err.mockRestore()
  })

  it("stops a second close while the write runs, and closes once the write lands", async () => {
    const handler = await listen()
    let release!: () => void
    disk.hold = new Promise((resolve) => (release = resolve))
    usePresentationStore.getState().setTitle("Held write")
    const id = usePresentationStore.getState().draft!.id

    const first = { preventDefault: vi.fn() }
    const closing = handler(first)
    const second = { preventDefault: vi.fn() }
    await handler(second)
    expect(second.preventDefault).toHaveBeenCalled()
    expect(onDisk(disk.items, id)?.title).not.toBe("Held write")

    release()
    await closing
    expect(first.preventDefault).not.toHaveBeenCalled()
    expect(onDisk(disk.items, id)?.title).toBe("Held write")
    expect(askMock).not.toHaveBeenCalled()
  })

  describe("a write that stalls", () => {
    let release: () => void
    beforeEach(() => {
      vi.useFakeTimers()
      disk.hold = new Promise((resolve) => (release = resolve))
    })
    // Let the held write land, so the next test's write isn't queued behind it.
    afterEach(async () => {
      release()
      await vi.runAllTimersAsync()
      vi.useRealTimers()
    })

    it("asks once whether to quit without saving, and Quit closes", async () => {
      const handler = await listen()
      let answer!: (quit: boolean) => void
      askMock.mockReturnValue(new Promise((resolve) => (answer = resolve)))

      const first = { preventDefault: vi.fn() }
      let closed = false
      void handler(first).then(() => (closed = true))
      await vi.advanceTimersByTimeAsync(SAVE_STALL_MS - 100)
      expect(askMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(askMock).toHaveBeenCalledTimes(1)
      expect(askMock).toHaveBeenCalledWith(
        expect.stringContaining("still writing"),
        expect.objectContaining({
          title: "Quit without saving?",
          okLabel: "Quit without saving",
          cancelLabel: "Wait",
        }),
      )

      // Closing again while the question is open does not close or ask again.
      const second = { preventDefault: vi.fn() }
      await handler(second)
      await vi.advanceTimersByTimeAsync(SAVE_STALL_MS * 2)
      expect(second.preventDefault).toHaveBeenCalled()
      expect(askMock).toHaveBeenCalledTimes(1)
      expect(closed).toBe(false)

      answer(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).toBe(true)
      expect(first.preventDefault).not.toHaveBeenCalled()
    })

    it("Wait keeps the window until the write lands", async () => {
      const handler = await listen()
      askMock.mockResolvedValue(false)
      usePresentationStore.getState().setTitle("Slow write")
      const id = usePresentationStore.getState().draft!.id

      const first = { preventDefault: vi.fn() }
      let closed = false
      void handler(first).then(() => (closed = true))
      await vi.advanceTimersByTimeAsync(SAVE_STALL_MS + 100)
      expect(askMock).toHaveBeenCalledTimes(1)
      expect(closed).toBe(false)

      release()
      await vi.advanceTimersByTimeAsync(100)
      expect(closed).toBe(true)
      expect(first.preventDefault).not.toHaveBeenCalled()
      expect(onDisk(disk.items, id)?.title).toBe("Slow write")
    })
  })
})

/** Install the close handler and hand it back, as Tauri would call it. */
async function listen(): Promise<Handler> {
  let handler: Handler | null = null
  await saveOnClose({
    onCloseRequested: async (h: Handler) => {
      handler = h
      return () => {}
    },
  } as never)
  return handler!
}
