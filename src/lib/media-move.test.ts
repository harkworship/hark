import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { libraryPictures } from "./media-move"

beforeEach(() => invoke.mockReset())

describe("libraryPictures", () => {
  it("sends bare file names and keeps the answers in order", async () => {
    invoke.mockResolvedValue(["deck-media/0123456789abcdef.jpg", null])
    const refs = await libraryPictures(["/data/media/Sunrise.jpg", "C:\\Hark\\media\\Hill.png"])
    expect(invoke).toHaveBeenCalledWith("media_from_library", {
      names: ["Sunrise.jpg", "Hill.png"],
    })
    expect(refs).toEqual(["deck-media/0123456789abcdef.jpg", null])
  })

  it("asks nothing for no photos", async () => {
    expect(await libraryPictures([])).toEqual([])
    expect(invoke).not.toHaveBeenCalled()
  })

  it("gives null for every photo when the copy fails or answers something odd", async () => {
    invoke.mockRejectedValueOnce(new Error("disk full"))
    expect(await libraryPictures(["/a.jpg", "/b.jpg"])).toEqual([null, null])
    invoke.mockResolvedValueOnce(["media/x.jpg"])
    expect(await libraryPictures(["/a.jpg"])).toEqual([null])
  })
})
