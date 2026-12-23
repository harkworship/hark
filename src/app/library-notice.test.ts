import { beforeEach, expect, it, vi } from "vitest"

const { invoke, error } = vi.hoisted(() => ({ invoke: vi.fn(), error: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@/engine/notify", () => ({ notify: { error } }))

import { announceLibraryFault } from "./library-notice"

beforeEach(() => vi.clearAllMocks())

it("stays quiet when the library opened", async () => {
  invoke.mockResolvedValue(null)

  await expect(announceLibraryFault()).resolves.toBe(true)

  expect(invoke).toHaveBeenCalledWith("library_fault")
  expect(error).not.toHaveBeenCalled()
})

it.each([
  ["missing", "Bibles and hymns didn't open", /missing.*still work.*Install Hark again/, false],
  [
    "damaged",
    "Bibles and hymns didn't open",
    /can't be read.*still work.*install Hark again/,
    false,
  ],
  ["additionsUnread", "The Bibles and hymnals you added didn't open", /nothing was deleted/, true],
])("says what is wrong and what to do when it is %s", async (fault, title, detail, opened) => {
  invoke.mockResolvedValue(fault)

  await expect(announceLibraryFault()).resolves.toBe(opened)

  expect(error).toHaveBeenCalledExactlyOnceWith(title, { detail: expect.stringMatching(detail) })
})

it("does not hold up the start when the backend can't say", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  invoke.mockRejectedValue(new Error("gone"))

  await expect(announceLibraryFault()).resolves.toBe(true)

  expect(error).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalled()
})
