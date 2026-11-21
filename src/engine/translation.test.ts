import { beforeEach, describe, expect, it, vi } from "vitest"

const mockInvoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

import { useBibleStore } from "@/stores/bible-store"
import { island } from "./island"
import { chooseTranslation } from "./translation"

describe("chooseTranslation", () => {
  beforeEach(() => {
    mockInvoke.mockReset()
    useBibleStore.setState({ activeTranslationId: 1, translationRevision: 0 })
  })

  it("shows the Bible the reply says is in force, which a newer switch may have set", async () => {
    // The pick of ESV reaches Rust after a voice switch to NIV, so NIV wins.
    mockInvoke.mockResolvedValue({ translation_id: 4, revision: 9 })

    await chooseTranslation(3)

    expect(mockInvoke).toHaveBeenCalledWith("set_active_translation", { translationId: 3 })
    expect(useBibleStore.getState().activeTranslationId).toBe(4)
    expect(useBibleStore.getState().translationRevision).toBe(9)
  })

  it("keeps the Bible and says so when the switch fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const notify = vi.spyOn(island, "notify")
    mockInvoke.mockRejectedValue("Bible not installed")

    await chooseTranslation(3)

    expect(useBibleStore.getState().activeTranslationId).toBe(1)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "error", title: "Couldn't switch the Bible" }),
    )
  })
})
