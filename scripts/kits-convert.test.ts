import { describe, expect, it } from "vitest"
import { convertKit, cssFamily, kitSource } from "./kits-convert-lib.ts"
import type { FrameDump, KitDump } from "./kits-convert-lib.ts"

const text = (slot: string, characters: string, extra: object = {}) => ({
  type: "text" as const,
  slot,
  characters,
  box: { x: 100, y: 200, w: 800, h: 150 },
  family: "Source Serif 4",
  weight: 500,
  italic: false,
  size: 80,
  color: "#111111",
  letterSpacing: { unit: "percent", value: 4 },
  lineHeight: { unit: "px", value: 100 },
  align: "left" as const,
  autoResize: "height",
  textCase: "none",
  shadow: null,
  ...extra,
})

const frame = (
  role: string,
  sample: number | undefined,
  layers: unknown[],
  file = "linocut/notes.png",
) => ({
  name: `Linocut / ${role}`,
  role,
  ...(sample ? { sample } : {}),
  background: { kind: "image" as const, file, flip: null, crop: null, fallbackColor: "#F4ECD8" },
  layers,
  calm: { x: 0, y: 0, w: 1560, h: 720 },
})

const dump = (frames: unknown[]): FrameDump => ({ kit: "linocut", frames }) as FrameDump

const info: KitDump = {
  kit: "linocut",
  colors: [{ name: "ink", hex: "#1B1A18", role: "text" }],
  fontsByRole: { verse: { family: "Source Serif 4", weight: 500, italic: false, size: [78, 88] } },
  shadow: null,
  cornerBug: { layers: [] },
  calmByBackground: {
    "linocut/notes.png": { x: 0, y: 0, w: 1560, h: 720 },
    "linocut/side.png": null,
  },
}

describe("kit converter", () => {
  it("maps units: percent letter spacing to em, px line height to a multiple", () => {
    const { kit } = convertKit(
      dump([frame("scripture", undefined, [text("verse", "In the beginning")])]),
      info,
    )
    const layer = kit.frames[0].layers[0]
    expect(layer.type === "text" && layer.style.letterSpacing).toBe(0.04)
    expect(layer.type === "text" && layer.style.lineHeight).toBe(1.25)
    expect(layer.type === "text" && layer.style.family).toBe("Source Serif 4 Variable")
  })

  it("keeps a frame variant and folds a duplicate sample into the plain frame", () => {
    const base = frame("scripture", undefined, [text("verse", "Plain words")])
    const dup = frame("scripture", 2, [text("verse", "Other words, same place")])
    const moved = frame("scripture", 3, [
      text("verse", "Other", { box: { x: 700, y: 200, w: 800, h: 150 } }),
    ])
    const { kit, samples } = convertKit(dump([moved, dup, base]), info)
    expect(kit.frames.map((f) => f.id)).toEqual(["scripture", "scripture.2"])
    expect(kit.frames[0].samples).toEqual([2])
    expect(kit.frames[1].samples).toEqual([3])
    expect(samples.map((s) => [s.n, s.frame])).toEqual([
      [2, "scripture"],
      [3, "scripture.2"],
    ])
  })

  it("records a key word from mixed runs and marks it in the sample words", () => {
    const run = (start: number, end: number, color: string, family: string) => ({
      start,
      end,
      family,
      weight: 400,
      italic: false,
      size: 140,
      color,
    })
    const layer = text("title", "Jesus was there", {
      runs: [run(0, 5, "#1A4BA6", "Archivo Black"), run(5, 15, "#15183A", "Archivo Black")],
    })
    const { kit, samples } = convertKit(dump([frame("point", 1, [layer])]), info)
    const l = kit.frames[0].layers[0]
    expect(l.type === "text" && l.key).toEqual({ colour: "#1A4BA6" })
    expect(l.type === "text" && l.style.colour).toBe("#15183A")
    expect(samples[0].slots.title).toBe("*Jesus* was there")
  })

  it("flags capitals and flips", () => {
    const f = frame("scripture", undefined, [text("reference", "JOHN 1:1")])
    f.background.flip = "x" as never
    const { kit } = convertKit(dump([f]), info)
    const l = kit.frames[0].layers[0]
    expect(l.type === "text" && l.style.upper).toBe(true)
    expect(kit.frames[0].background).toMatchObject({ kind: "art", flipX: true })
  })

  it("stops on art outside the kit and on an unknown slot", () => {
    expect(() =>
      convertKit(dump([frame("point", undefined, [], "collage/hero.png")]), info),
    ).toThrow(/outside the kit/)
    expect(() => convertKit(dump([frame("point", undefined, [text("bogus", "x")])]), info)).toThrow(
      /Unknown slot/,
    )
  })

  it("writes source that names the kit", () => {
    const { kit } = convertKit(dump([frame("point", undefined, [])]), info)
    expect(kitSource(kit)).toContain("export const linocut: Kit =")
    expect(cssFamily("Inter")).toBe("Inter Variable")
  })
})
