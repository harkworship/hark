import { expect, it, onTestFinished, vi } from "vitest"
import { moveMedia } from "@/lib/media-move"
import { tryMove } from "./move-pictures"

vi.mock("@/lib/media-move", () => ({ moveMedia: vi.fn() }))

it("keeps a deck as it was when its pictures can't be moved out", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => logged.mockRestore())
  const deck = { background: "data:image/png;base64,AA==" }
  vi.mocked(moveMedia).mockRejectedValueOnce(new Error("disk full"))
  // Not changed, so nothing is written over the file that holds the pictures.
  expect(await tryMove(deck)).toEqual({ value: deck, changed: false })
  expect(logged).toHaveBeenCalled()
})
