import { afterEach, beforeEach, expect, it, vi } from "vitest"

const { load, error } = vi.hoisted(() => ({ load: vi.fn(), error: vi.fn() }))
vi.mock("@/search/bible", () => ({ bibleActions: { loadTranslations: load } }))
vi.mock("@/engine/notify", () => ({ notify: { error } }))

import type { NotifyOptions } from "@/engine/notify"
import { readBibleNames, retryBibleNames } from "./bible-names"

beforeEach(() => {
  vi.useFakeTimers()
  load.mockReset().mockRejectedValue("database is locked")
  error.mockReset()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it("says whether the names came, and never holds up the start", async () => {
  await expect(readBibleNames()).resolves.toBe(false)
  load.mockResolvedValue([])
  await expect(readBibleNames()).resolves.toBe(true)
})

it("tries again by itself, and stays quiet once the names come", async () => {
  load.mockRejectedValueOnce("database is locked").mockResolvedValue([])
  void retryBibleNames()
  expect(load).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledTimes(2)
  expect(error).not.toHaveBeenCalled()
})

it("tells the operator after the last try, and tries again when asked", async () => {
  void retryBibleNames()
  await vi.advanceTimersByTimeAsync(60_000)
  const tries = load.mock.calls.length
  expect(tries).toBeGreaterThan(1)
  expect(error).toHaveBeenCalledOnce()
  const [title, o] = error.mock.calls[0] as [string, NotifyOptions]
  expect(title).toBe("The list of Bibles did not load")
  expect(o.detail).toMatch(/without their Bible's name/)

  o.action!.run()
  await vi.advanceTimersByTimeAsync(0)
  expect(load).toHaveBeenCalledTimes(tries + 1)
  expect(error).toHaveBeenCalledTimes(2)

  load.mockResolvedValue([])
  o.action!.run()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(error).toHaveBeenCalledTimes(2)
})
