/**
 * A text meter for tests that reads the advance widths out of the font files
 * Hark ships, so a kit layout wraps in a test where it wraps in the app.
 *
 * It reads WOFF2 with Node's own Brotli: the character map, the advances and,
 * for the variable faces, the advance deltas at the weight and optical size
 * the browser picks. It leaves out kerning and ligatures, which makes a line
 * come out a percent or two wider than a browser sets it. That errs towards wrapping
 * early, the safe side for a test that says a verse fits.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { brotliDecompressSync } from "node:zlib"
import type { Font, Meter } from "@/lib/kits/meter"

const ROOT = join(__dirname, "../..")
const PUBLIC = "public/fonts"
const FONTSOURCE = "node_modules/@fontsource"

/** Where each face lives. Variable faces name one file for every weight. */
function fileFor(f: Font): string | null {
  const style = f.italic ? "italic" : "normal"
  const slug = f.family.toLowerCase().replace(/ /g, "-")
  switch (f.family) {
    case "Inter Variable":
      return `${FONTSOURCE}-variable/inter/files/inter-latin-wght-${style}.woff2`
    case "Source Serif 4 Variable":
      return `${FONTSOURCE}-variable/source-serif-4/files/source-serif-4-latin-wght-${style}.woff2`
    case "Source Serif 4 Display":
      return `${PUBLIC}/source-serif-4-display-${style}.woff2`
    case "Barlow Condensed":
      return `${FONTSOURCE}/barlow-condensed/files/barlow-condensed-latin-${f.weight}-${style}.woff2`
    case "Abril Fatface":
    case "Archivo Black":
    case "Instrument Serif":
    case "Cormorant Garamond":
    case "Libre Caslon Text":
      return `${PUBLIC}/${slug}-${f.weight}-${style}.woff2`
    default:
      return null
  }
}

// The table tags WOFF2 names by number, in the order the format gives them.
const KNOWN_TAGS =
  "cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill"
    .match(/.{4} ?/g)!
    .map((t) => t.slice(0, 4))

function tablesOf(file: Buffer): Map<string, Buffer> {
  if (file.toString("latin1", 0, 4) !== "wOF2") throw new Error("Not a WOFF2 file")
  const count = file.readUInt16BE(12)
  let p = 48
  const base128 = () => {
    let v = 0
    for (;;) {
      const c = file[p++]
      v = v * 128 + (c & 127)
      if (!(c & 128)) return v
    }
  }
  const entries: { tag: string; length: number }[] = []
  for (let i = 0; i < count; i++) {
    const flags = file[p++]
    let tag = KNOWN_TAGS[flags & 63]
    if ((flags & 63) === 63) {
      tag = file.toString("latin1", p, p + 4)
      p += 4
    }
    const original = base128()
    // glyf and loca are transformed at version 0, every other table at any other version.
    const transformed = tag === "glyf" || tag === "loca" ? flags >> 6 === 0 : flags >> 6 !== 0
    entries.push({ tag, length: transformed ? base128() : original })
  }
  const data = brotliDecompressSync(file.subarray(p, p + file.readUInt32BE(20)))
  const out = new Map<string, Buffer>()
  let at = 0
  for (const e of entries) {
    out.set(e.tag, data.subarray(at, at + e.length))
    at += e.length
  }
  return out
}

function glyphMap(cmap: Buffer): (code: number) => number {
  const n = cmap.readUInt16BE(2)
  let fmt4 = -1
  let fmt12 = -1
  for (let i = 0; i < n; i++) {
    const off = cmap.readUInt32BE(8 + i * 8)
    const format = cmap.readUInt16BE(off)
    if (format === 4) fmt4 = off
    if (format === 12) fmt12 = off
  }
  if (fmt12 >= 0) {
    const groups = cmap.readUInt32BE(fmt12 + 12)
    return (code) => {
      for (let g = 0; g < groups; g++) {
        const o = fmt12 + 16 + g * 12
        const start = cmap.readUInt32BE(o)
        if (code >= start && code <= cmap.readUInt32BE(o + 4))
          return cmap.readUInt32BE(o + 8) + code - start
      }
      return 0
    }
  }
  if (fmt4 < 0) throw new Error("No usable character map")
  const segs = cmap.readUInt16BE(fmt4 + 6) / 2
  const ends = fmt4 + 14
  const starts = ends + segs * 2 + 2
  const deltas = starts + segs * 2
  const ranges = deltas + segs * 2
  return (code) => {
    for (let s = 0; s < segs; s++) {
      if (code > cmap.readUInt16BE(ends + s * 2)) continue
      const start = cmap.readUInt16BE(starts + s * 2)
      if (code < start) return 0
      const delta = cmap.readUInt16BE(deltas + s * 2)
      const range = cmap.readUInt16BE(ranges + s * 2)
      if (range === 0) return (code + delta) & 0xffff
      const g = cmap.readUInt16BE(ranges + s * 2 + range + (code - start) * 2)
      return g === 0 ? 0 : (g + delta) & 0xffff
    }
    return 0
  }
}

interface Axis {
  tag: string
  min: number
  def: number
  max: number
  /** The avar map for the axis: pairs of normalised from and to. */
  map: [number, number][]
}

function axesOf(t: Map<string, Buffer>): Axis[] {
  const fvar = t.get("fvar")
  if (!fvar) return []
  const start = fvar.readUInt16BE(4)
  const count = fvar.readUInt16BE(8)
  const size = fvar.readUInt16BE(10)
  const axes: Axis[] = []
  for (let i = 0; i < count; i++) {
    const o = start + i * size
    axes.push({
      tag: fvar.toString("latin1", o, o + 4),
      min: fvar.readInt32BE(o + 4) / 65536,
      def: fvar.readInt32BE(o + 8) / 65536,
      max: fvar.readInt32BE(o + 12) / 65536,
      map: [],
    })
  }
  const avar = t.get("avar")
  if (avar) {
    let p = 8
    for (const axis of axes) {
      const pairs = avar.readUInt16BE(p)
      p += 2
      for (let i = 0; i < pairs; i++, p += 4)
        axis.map.push([avar.readInt16BE(p) / 16384, avar.readInt16BE(p + 2) / 16384])
    }
  }
  return axes
}

function normalise(axis: Axis, value: number): number {
  const v = Math.max(axis.min, Math.min(axis.max, value))
  let n =
    v < axis.def
      ? (v - axis.def) / (axis.def - axis.min || 1)
      : (v - axis.def) / (axis.max - axis.def || 1)
  for (let i = 1; i < axis.map.length; i++) {
    const [a0, b0] = axis.map[i - 1]
    const [a1, b1] = axis.map[i]
    if (n >= a0 && n <= a1) {
      n = a1 === a0 ? b0 : b0 + ((n - a0) * (b1 - b0)) / (a1 - a0)
      break
    }
  }
  return n
}

/** The advance deltas HVAR holds, as a function of the glyph, at `coords`. */
function advanceDeltas(hvar: Buffer, coords: number[]): (glyph: number) => number {
  const store = hvar.readUInt32BE(4)
  const mapAt = hvar.readUInt32BE(8)
  const regionsAt = store + hvar.readUInt32BE(store + 2)
  const axisCount = hvar.readUInt16BE(regionsAt)
  const regionCount = hvar.readUInt16BE(regionsAt + 2)
  const scalars: number[] = []
  for (let r = 0; r < regionCount; r++) {
    let s = 1
    for (let a = 0; a < axisCount; a++) {
      const o = regionsAt + 4 + (r * axisCount + a) * 6
      const start = hvar.readInt16BE(o) / 16384
      const peak = hvar.readInt16BE(o + 2) / 16384
      const end = hvar.readInt16BE(o + 4) / 16384
      const c = coords[a] ?? 0
      if (peak === 0 || c === peak) continue
      if (c <= start || c >= end) s = 0
      else s *= c < peak ? (c - start) / (peak - start) : (end - c) / (end - peak)
    }
    scalars.push(s)
  }
  const dataCount = hvar.readUInt16BE(store + 6)
  const delta = (outer: number, inner: number): number => {
    if (outer >= dataCount) return 0
    const d = store + hvar.readUInt32BE(store + 8 + outer * 4)
    const items = hvar.readUInt16BE(d)
    if (inner >= items) return 0
    const wordField = hvar.readUInt16BE(d + 2)
    const long = (wordField & 0x8000) !== 0
    const words = wordField & 0x7fff
    const regions = hvar.readUInt16BE(d + 4)
    const [big, small] = long ? [4, 2] : [2, 1]
    const row = d + 6 + regions * 2 + inner * (words * big + (regions - words) * small)
    let sum = 0
    let p = row
    for (let r = 0; r < regions; r++) {
      const wide = r < words
      const v = wide
        ? long
          ? hvar.readInt32BE(p)
          : hvar.readInt16BE(p)
        : long
          ? hvar.readInt16BE(p)
          : hvar.readInt8(p)
      p += wide ? big : small
      sum += v * scalars[hvar.readUInt16BE(d + 6 + r * 2)]
    }
    return sum
  }
  if (!mapAt) return (glyph) => delta(0, glyph)
  const format = hvar[mapAt]
  const entryFormat = hvar[mapAt + 1]
  const mapCount = format === 1 ? hvar.readUInt32BE(mapAt + 2) : hvar.readUInt16BE(mapAt + 2)
  const data = mapAt + (format === 1 ? 6 : 4)
  const entrySize = ((entryFormat & 0x30) >> 4) + 1
  const innerBits = (entryFormat & 0x0f) + 1
  return (glyph) => {
    const i = Math.min(glyph, mapCount - 1)
    const entry = hvar.readUIntBE(data + i * entrySize, entrySize)
    return delta(Math.floor(entry / 2 ** innerBits), entry % 2 ** innerBits)
  }
}

interface Face {
  tables: Map<string, Buffer>
  unitsPerEm: number
  glyph: (code: number) => number
  base: (glyph: number) => number
  axes: Axis[]
  /** Advance functions per instance, so the deltas are worked out once. */
  instances: Map<string, (glyph: number) => number>
  widths: Map<string, number>
}

const faces = new Map<string, Face>()

function faceOf(path: string): Face {
  let face = faces.get(path)
  if (face) return face
  const tables = tablesOf(readFileSync(join(ROOT, path)))
  const hmtx = tables.get("hmtx")!
  const metrics = tables.get("hhea")!.readUInt16BE(34)
  face = {
    tables,
    unitsPerEm: tables.get("head")!.readUInt16BE(18),
    glyph: glyphMap(tables.get("cmap")!),
    base: (g) => hmtx.readUInt16BE(Math.min(g, metrics - 1) * 4),
    axes: axesOf(tables),
    instances: new Map(),
    widths: new Map(),
  }
  faces.set(path, face)
  return face
}

/** The advance of one glyph in font units, at this weight and size. */
function advanceFor(face: Face, f: Font): (glyph: number) => number {
  const hvar = face.tables.get("HVAR")
  if (!hvar || !face.axes.length) return face.base
  // A browser sets the optical size to the font size, held to the axis range.
  const want: Record<string, number> = { wght: f.weight, opsz: f.size }
  const coords = face.axes.map((a) => normalise(a, want[a.tag] ?? a.def))
  const key = coords.join(",")
  let fn = face.instances.get(key)
  if (!fn) {
    const delta = advanceDeltas(hvar, coords)
    fn = (g) => face.base(g) + delta(g)
    face.instances.set(key, fn)
  }
  return fn
}

/**
 * Widths from the shipped font files. A face with no file, or a character the
 * Latin subset lacks, throws, so a test never passes on a guess.
 */
export const fontMeter: Meter = (text, f) => {
  const path = fileFor(f)
  if (!path) throw new Error(`No font file for ${f.family}`)
  const face = faceOf(path)
  const advance = advanceFor(face, f)
  const variable = face.axes.length > 0
  let units = 0
  for (const ch of text) {
    const key = variable ? `${f.weight}/${Math.min(f.size, 200)}/${ch}` : ch
    let w = face.widths.get(key)
    if (w === undefined) {
      const g = face.glyph(ch.codePointAt(0)!)
      if (g === 0) throw new Error(`${f.family} has no glyph for "${ch}"`)
      w = advance(g)
      face.widths.set(key, w)
    }
    units += w
  }
  return (units * f.size) / face.unitsPerEm + f.letterSpacing * [...text].length
}
