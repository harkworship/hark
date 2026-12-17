import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { FIXTURE_DECK } from "./__fixtures__/render-deck"
import { libraryPictures, mediaRefsIn, moveMedia } from "./media-move"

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

describe("refs in a converted deck", () => {
  const picture = "deck-media/1111111111111111.png"
  const bullet = "deck-media/2222222222222222.png"
  const preview = "deck-media/3333333333333333.png"
  const deck = structuredClone(FIXTURE_DECK)
  deck.slides[1].elements.push({
    ...{ id: "fill", x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1, zIndex: 9 },
    ...{ type: "shape", shape: "path", path: "M0 0 L10 10 Z", fill: "none", stroke: "#000" },
    ...{ strokeWidth: 1, radius: 0, imageFill: { src: picture, fit: "cover" } },
  })
  deck.slides[0].elements.push({
    ...{ id: "list", x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1, zIndex: 9 },
    ...{ type: "text", text: "a", fontFamily: "Calibri", fontSize: 20, fontWeight: 400 },
    ...{ color: "#000", align: "left", vAlign: "top", lineHeight: 1, letterSpacing: 0 },
    paragraphs: [{ runs: [{ text: "a" }], bullet: { image: bullet } }],
  })
  deck.slides[4].elements.push({
    ...{ id: "ole", x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1, zIndex: 9 },
    ...{ type: "preview", src: preview, what: "ole" },
  })

  it("finds pictures, bullets, previews, sound and video, and never a drawn path", () => {
    expect([...mediaRefsIn(deck)].sort()).toEqual(
      [
        picture,
        bullet,
        preview,
        "deck-media/aaaaaaaaaaaaaaaa.mp3",
        "deck-media/bbbbbbbbbbbbbbbb.mp3",
        "deck-media/cccccccccccccccc.mp4",
      ].sort(),
    )
  })

  it("moves embedded pictures and leaves drawn paths alone", async () => {
    // The fixture holds one embedded picture, used by a shape fill and a preview.
    const moved = "deck-media/0000000000000000.svg"
    invoke.mockResolvedValue([moved])
    const { value, changed } = await moveMedia(FIXTURE_DECK)
    expect(changed).toBe(true)
    expect(invoke).toHaveBeenCalledTimes(1)
    const [chevron, open, , photo] = value.slides[1].elements
    expect(chevron.type === "shape" && chevron.path).toBe(
      "M0 0 L260 0 L360 100 L260 200 L0 200 L100 100 Z",
    )
    expect(open.type === "shape" && open.path).toBe("M0 180 C100 0 300 0 400 180")
    expect(photo.type === "shape" && photo.imageFill?.src).toBe(moved)
    const [preview] = value.slides[4].elements
    expect(preview.type === "preview" && preview.src).toBe(moved)
  })
})
