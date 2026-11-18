import { describe, expect, it, vi } from "vitest"

const disk = vi.hoisted(() => ({ staged: null as unknown, items: null as unknown }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() =>
    Promise.resolve({
      get: vi.fn(),
      set: vi.fn((key: string, value: unknown) => {
        if (key === "items") disk.staged = structuredClone(value)
      }),
      // The write takes a moment, as a real disk does.
      save: vi.fn(
        () =>
          new Promise<void>((r) =>
            setTimeout(() => {
              disk.items = disk.staged
              r()
            }, 20),
          ),
      ),
    }),
  ),
}))

import { hydratePresentations, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types/presentation"
import { saveOnClose } from "./save-on-close"

describe("saveOnClose", () => {
  it("writes the open deck, edits and all, before the window goes", async () => {
    await hydratePresentations()
    const ps = usePresentationStore.getState()
    ps.openNew()
    // An edit the Studio hasn't saved yet: its pause hasn't run out.
    usePresentationStore.getState().addText()
    const draft = usePresentationStore.getState().draft!

    // Tauri's own close: wait for the handler, then destroy the window.
    let handler: (() => Promise<void>) | null = null
    const win = {
      onCloseRequested: vi.fn(async (h: () => Promise<void>) => {
        handler = h
        return () => {}
      }),
    }
    await saveOnClose(win as never)
    await handler!()
    const onDiskAtDestroy = disk.items as Presentation[] | null

    const saved = onDiskAtDestroy?.find((p) => p.id === draft.id)
    expect(saved?.slides[0].elements.map((e) => e.id)).toEqual(
      draft.slides[0].elements.map((e) => e.id),
    )
  })
})
