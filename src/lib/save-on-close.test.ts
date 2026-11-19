import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// A disk the tests control: each write takes a moment, as a real disk does,
// and can be made to fail.
const disk = vi.hoisted(() => ({ staged: null as unknown, items: null as unknown, fail: false }))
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
      save: vi.fn(
        () =>
          new Promise<void>((resolve, reject) =>
            setTimeout(() => {
              if (disk.fail) return reject(new Error("disk full"))
              disk.items = disk.staged
              resolve()
            }, 20),
          ),
      ),
    }),
  ),
}))

import { hydratePresentations, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types/presentation"
import { saveOnClose } from "./save-on-close"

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

  it("lets a second close through while the first still waits", async () => {
    let handler: Handler | null = null
    await saveOnClose({
      onCloseRequested: async (h: Handler) => {
        handler = h
        return () => {}
      },
    } as never)
    disk.fail = true
    // The question never gets an answer.
    askMock.mockReturnValue(new Promise(() => {}))
    const first = { preventDefault: vi.fn() }
    void handler!(first)
    const second = { preventDefault: vi.fn() }
    await handler!(second)
    expect(second.preventDefault).not.toHaveBeenCalled()
  })
})
