import { describe, expect, it } from "vitest"
import { collage } from "./collage"
import { linocut } from "./linocut"
import { KITS, frameById } from "./index"
import { withArtFixes } from "./art-fixes"

describe("withArtFixes", () => {
  it("keeps Linocut's words above the birds and sun on the wave art", () => {
    for (const f of KITS.linocut.frames) {
      if (f.background.kind !== "art" || f.background.art !== "notes" || !f.calm) continue
      if (f.role === "notes-bg") continue
      // Words may fill the designer's own boxes, but never grow past them toward the art.
      const design = Math.max(...f.layers.map((l) => (l.type === "text" ? l.box.y + l.box.h : 0)))
      expect(f.calm.y + f.calm.h, f.id).toBeLessThanOrEqual(Math.max(560, design))
    }
  })

  it("keeps Linocut's words below the moon's rays", () => {
    for (const f of KITS.linocut.frames) {
      if (f.background.kind !== "art" || f.background.art !== "verse" || f.background.flipX)
        continue
      if (f.calm) expect(f.calm.y, f.id).toBeGreaterThanOrEqual(250)
    }
  })

  it("keeps Collage's flipped explanation clear of the leaves", () => {
    const f = frameById(KITS.collage, "point-sub.2")!
    for (const l of f.layers)
      if (l.type === "text") expect(l.box.x + l.box.w).toBeLessThanOrEqual(1590)
    expect(frameById(KITS.collage, "point-sub.3")!.calm!.y).toBeGreaterThanOrEqual(400)
  })

  it("leaves the generated kits and frames without fixes as they were", () => {
    const fixed = withArtFixes(linocut)
    expect(linocut.frames.find((f) => f.id === "scripture.3")!.calm!.h).toBe(720)
    expect(fixed.frames.find((f) => f.id === "scripture")).toBe(
      linocut.frames.find((f) => f.id === "scripture"),
    )
    expect(withArtFixes(collage).frames).toHaveLength(collage.frames.length)
    expect(withArtFixes(KITS.cinematic)).toBe(KITS.cinematic)
  })
})
