import { readdirSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => `asset://${p}` }))

import { KIT_ART, isKitArtRef, kitArtRef, kitArtUrl, type KitId } from "./kit-art"
import { isMediaRef, mediaUrl, setMediaRoot } from "./media-ref"
import { moveMedia } from "./media-move"
import { slideBackgroundStyle } from "./slide-style"

const dir = join(__dirname, "../../public/kits")

beforeEach(() => invoke.mockReset())

describe("kit art refs", () => {
  it("lists exactly the files in public/kits", () => {
    const onDisk = readdirSync(dir).sort()
    expect(onDisk).toEqual(Object.keys(KIT_ART).sort())
    for (const kit of onDisk) {
      expect(readdirSync(join(dir, kit)).sort(), kit).toEqual(
        KIT_ART[kit as KitId].map((n) => `${n}.webp`).sort(),
      )
    }
  })

  it("ships a preview and resolves every kit background offline", () => {
    const previews = readdirSync(join(dir, "../kit-previews")).sort()
    expect(previews).toEqual(
      Object.keys(KIT_ART)
        .map((id) => `${id}.webp`)
        .sort(),
    )
    for (const id of Object.keys(KIT_ART) as KitId[]) {
      for (const art of KIT_ART[id]) {
        expect(mediaUrl(kitArtRef(id, art))).toBe(`/kits/${id}/${art}.webp`)
      }
    }
  })

  it("accepts a shipped picture and nothing else", () => {
    expect(isKitArtRef("kit:linocut/hero")).toBe(true)
    expect(isKitArtRef(kitArtRef("collage", "hero-2"))).toBe(true)
    expect(isKitArtRef("kit:linocut/hero-2")).toBe(true)
    expect(isKitArtRef("kit:luminist/hero-2")).toBe(false)
    expect(isKitArtRef("kit:nope/hero")).toBe(false)
    expect(isKitArtRef("kit:linocut/../../etc/passwd")).toBe(false)
    expect(isKitArtRef("kit:__proto__/hero")).toBe(false)
    expect(isKitArtRef("deck-media/0123456789abcdef.png")).toBe(false)
    expect(isKitArtRef(null)).toBe(false)
    expect(isMediaRef("kit:linocut/hero")).toBe(false)
  })

  it("resolves to the bundled file, with or without a media root", () => {
    expect(kitArtUrl("kit:engraving/side")).toBe("/kits/engraving/side.webp")
    expect(mediaUrl("kit:engraving/side")).toBe("/kits/engraving/side.webp")
    setMediaRoot("/data")
    expect(mediaUrl("kit:engraving/side")).toBe("/kits/engraving/side.webp")
    expect(mediaUrl("deck-media/0123456789abcdef.png")).toBe(
      "asset:///data/deck-media/0123456789abcdef.png",
    )
  })

  it("draws as a slide background", () => {
    const style = slideBackgroundStyle({
      type: "image",
      color: "#fff",
      image: { src: "kit:linocut/notes", fit: "cover" },
    })
    expect(style.backgroundImage).toBe('url("/kits/linocut/notes.webp")')
  })

  it("is left alone when a deck is saved, so no copy goes into the media store", async () => {
    const deck = { slides: [{ background: { image: { src: "kit:collage/verse" } } }] }
    const out = await moveMedia(deck)
    expect(out.changed).toBe(false)
    expect(out.value).toBe(deck)
    expect(invoke).not.toHaveBeenCalled()
  })

  it("keeps a deck's JSON free of anything the packer follows", () => {
    const json = JSON.stringify({ src: kitArtRef("linocut", "hero") })
    expect(json).not.toMatch(/(media|fonts)\//)
  })
})
