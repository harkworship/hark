import { describe, expect, it } from "vitest"
import { fontMeter } from "@/test/font-meter"
import { KIT_ART } from "../kit-art"
import { KIT_IDS, KITS } from "./index"
import { sampleService } from "./sample-service"
import { isConnector } from "./lockup"
import type { Kit, Layer, TextLayer } from "./types"

const artOf = (l: Layer | { art: string }) => ("art" in l ? l.art : "")

const textsOf = (kit: Kit) =>
  kit.frames.flatMap((f) =>
    f.layers.filter((l): l is TextLayer => l.type === "text").map((l) => ({ f, l })),
  )

/** Whether the designer drew the box around the sample, one row for each line typed. */
function hugsSample({ box, style: s, text }: TextLayer): boolean {
  const lines = text.split("\n")
  if (Math.round(box.h / (s.size * s.lineHeight)) !== lines.length) return false
  const font = { ...s, letterSpacing: s.letterSpacing * s.size }
  return box.w <= Math.max(...lines.map((t) => fontMeter(s.upper ? t.toUpperCase() : t, font)))
}

describe("kit data", () => {
  for (const id of KIT_IDS) {
    const kit = KITS[id]
    describe(id, () => {
      it("uses only art the app ships, and ships no art no frame uses", () => {
        const shipped = KIT_ART[id] as readonly string[]
        const used = new Set<string>()
        for (const f of kit.frames) {
          if (f.background.kind === "art") used.add(f.background.art)
          for (const l of f.layers) if (l.type === "image") used.add(artOf(l))
        }
        for (const name of used) expect(shipped, name).toContain(name)
        // Linocut ships a first blank that its dump has no frame for.
        const unused = shipped.filter((name) => !used.has(name))
        expect(unused).toEqual(id === "linocut" ? ["blank"] : [])
        for (const info of Object.values(kit.art))
          expect(info.ref.startsWith(`kit:${id}/`)).toBe(true)
      })

      it("has unique frame ids and a plain frame for each role it has", () => {
        const ids = kit.frames.map((f) => f.id)
        expect(new Set(ids).size).toBe(ids.length)
        for (const f of kit.frames) if (f.id.includes(".")) expect(ids).toContain(f.role)
      })

      it("keeps every text size at 40 or more", () => {
        for (const f of kit.frames)
          for (const l of f.layers)
            if (l.type === "text")
              expect(l.style.size, `${f.id} ${l.slot}`).toBeGreaterThanOrEqual(40)
      })

      it("keeps every text box inside the slide", () => {
        for (const f of kit.frames)
          for (const l of f.layers)
            if (l.type === "text") {
              expect(l.box.x).toBeGreaterThanOrEqual(0)
              expect(l.box.x + l.box.w).toBeLessThanOrEqual(1920)
              expect(l.box.y + l.box.h).toBeLessThanOrEqual(1080)
            }
      })

      it("sets words of one kind in one case and slope on every slide but the opening one", () => {
        const looks: Record<string, Record<string, string[]>> = {}
        for (const { f, l } of textsOf(kit)) {
          const slot = l.slot === "lockup" && isConnector(l.text) ? "joining word" : l.slot
          const kind = `${f.role === "title" ? "opening " : ""}${slot}, ${l.style.family} ${l.style.weight}`
          const look = `${l.style.upper ? "capitals" : "as typed"}, ${l.style.italic ? "italic" : "upright"}`
          ;((looks[kind] ??= {})[look] ??= []).push(f.id)
        }
        const mixed = Object.entries(looks).filter(([, l]) => Object.keys(l).length > 1)
        expect(Object.fromEntries(mixed)).toEqual({})
      })

      it("lets words grow to the margin where the box was drawn around the sample", () => {
        const wrong = textsOf(kit)
          .filter(({ l }) => l.slot !== "lockup" && l.text && !!l.tight !== hugsSample(l))
          .map(({ f, l }) => `${f.id} ${l.slot}: tight should be ${!l.tight}`)
        expect(wrong).toEqual([])
      })

      it("has a sample service of 14 or 15 slides, each on a frame that exists", () => {
        const sample = sampleService(id)
        expect(sample.length).toBeGreaterThanOrEqual(14)
        for (const s of sample) expect(kit.frames.some((f) => f.id === s.frame)).toBe(true)
      })
    })
  }

  it("keeps Linocut's eight scripture frames and its variants", () => {
    expect(KITS.linocut.frames.filter((f) => f.role === "scripture").length).toBe(8)
  })
})
