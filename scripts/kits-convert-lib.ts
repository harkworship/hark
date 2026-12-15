/**
 * Turns the designer's dump of a series kit into the kit data the app reads.
 * `scripts/kits-convert.ts` runs it and writes `src/lib/kits/<kit>.ts`. It
 * runs under plain node (type stripping), so it imports types only.
 */
import type {
  ArtInfo,
  Background,
  Box,
  Frame,
  FrameRole,
  ImageLayer,
  Kit,
  DesignerKitId,
  KeyStyle,
  Layer,
  ShapeLayer,
  Shadow,
  SampleSlide,
  SlotName,
  StyleRun,
  TextLayer,
  TextStyle,
} from "../src/lib/kits/types.ts"

// ─── The dump ───────────────────────────────────────────────────────────────

interface DumpRun {
  start: number
  end: number
  family: string
  weight: number
  italic: boolean
  size: number
  color: string
}

interface DumpLayer {
  type: "text" | "shape" | "image"
  name?: string
  slot?: string | null
  box: Box
  opacity?: number
  // text
  characters?: string
  align?: "left" | "center" | "right"
  autoResize?: string
  family?: string
  weight?: number
  italic?: boolean
  size?: number
  color?: string
  letterSpacing?: { unit: string; value: number } | null
  lineHeight?: { unit: string; value: number } | null
  textCase?: string
  shadow?: { x: number; y: number; blur: number; color: string } | null
  runs?: DumpRun[]
  // shape
  shape?: string
  fill?: string
  // image
  file?: string
  crop?: Box | null
  flip?: string | null
}

interface DumpBackground {
  kind: "image" | "solid" | "transparent"
  file?: string
  color?: string
  flip?: string | null
  crop?: Box | null
  fallbackColor?: string
}

export interface DumpFrame {
  name: string
  role: string
  sample?: number
  background: DumpBackground
  layers: DumpLayer[]
  calm: Box | null
}

export interface FrameDump {
  kit: string
  frames: DumpFrame[]
}

export interface KitDump {
  kit: string
  colors: { name: string; hex: string; role: string }[]
  fontsByRole: Record<
    string,
    { family: string; weight: number; italic: boolean; size: [number, number] }
  >
  shadow: { x: number; y: number; blur: number; color: string } | null
  cornerBug: { layers: DumpLayer[] }
  calmByBackground: Record<string, Box | null>
}

// ─── What the dump does not say ─────────────────────────────────────────────

const KIT_INFO: Record<DesignerKitId, { name: string; mood: string; suits: string }> = {
  linocut: {
    name: "Linocut",
    mood: "bold hand-cut prints, vermilion on warm paper, strong and plain",
    suits: "teaching series on Scripture, discipleship, the gospels, mission",
  },
  collage: {
    name: "Collage",
    mood: "bright cut-paper shapes, cobalt and orange, playful and loud",
    suits: "youth, family and outreach series, Easter and Christmas, energetic themes",
  },
  luminist: {
    name: "Luminist",
    mood: "soft painted light, amber and gold, calm and warm",
    suits: "hope, comfort, rest, prayer, Psalms, Advent",
  },
  engraving: {
    name: "Engraving",
    mood: "fine black ink on cream, classic and serious",
    suits: "doctrine, church history, the Reformation, communion, weighty themes",
  },
}

const ROLES: readonly FrameRole[] = [
  "title",
  "title-2",
  "notes-bg",
  "blank-bg",
  "point",
  "point-sub",
  "scripture",
  "scripture-long",
  "statement",
  "lyrics",
  "announcement",
  "closing",
  "lower-third-scripture",
  "lower-third-lyric",
  "side-third-scripture",
  "side-third-lyric",
]

const SLOTS: readonly string[] = [
  "lockup",
  "sub",
  "reference",
  "label",
  "kicker",
  "title",
  "heading",
  "line",
  "verse",
  "lyric",
  "what",
  "when",
  "where",
]

/** The wrapped box fallback when a slot has no hard line break. */
const round = (n: number, digits = 3) => {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

const artName = (file: string, kit: string): string => {
  const m = /^([a-z]+)\/([a-z0-9-]+)\.png$/.exec(file)
  if (!m || m[1] !== kit) throw new Error(`Art path outside the kit ${kit}: ${file}`)
  return m[2]
}

/**
 * CSS families the app bundles: the dump names the design font, the app the
 * file. Source Serif 4 maps to the optical size cut the kits were drawn with,
 * not the one themes use.
 */
export const cssFamily = (family: string): string =>
  family === "Inter"
    ? "Inter Variable"
    : family === "Source Serif 4"
      ? "Source Serif 4 Display"
      : family

const box = (b: Box): Box => ({
  x: round(b.x, 1),
  y: round(b.y, 1),
  w: round(b.w, 1),
  h: round(b.h, 1),
})

function textStyle(l: DumpLayer): TextStyle {
  const size = l.size ?? 40
  const ls = l.letterSpacing
  const lh = l.lineHeight
  const letterSpacing = !ls ? 0 : ls.unit === "percent" ? ls.value / 100 : ls.value / size
  const lineHeight = !lh ? 1.2 : lh.unit === "px" ? lh.value / size : lh.value / 100
  return {
    family: cssFamily(l.family ?? "Inter"),
    weight: l.weight ?? 400,
    italic: !!l.italic,
    size,
    colour: l.color ?? "#000000",
    letterSpacing: round(letterSpacing, 4),
    lineHeight: round(lineHeight, 4),
    align: l.align ?? "left",
    upper: false,
  }
}

const same = (a: DumpRun, b: DumpRun) =>
  a.family === b.family &&
  a.weight === b.weight &&
  a.italic === b.italic &&
  a.size === b.size &&
  a.color === b.color

/**
 * The words of a text layer and the style a key word takes. The base style is
 * the run that covers the most letters, and the first other run is the key.
 */
function runsOf(l: DumpLayer, style: TextStyle): Pick<TextLayer, "runs" | "key"> {
  const runs = l.runs
  if (!runs || runs.length < 2) return {}
  const cover = new Map<number, number>()
  runs.forEach((r, i) => cover.set(i, (cover.get(i) ?? 0) + (r.end - r.start)))
  let baseIdx = 0
  for (const [i, n] of cover) if (n > (cover.get(baseIdx) ?? 0)) baseIdx = i
  const base = runs[baseIdx]
  // A layer's own style may be one run's. Move the base style to the covering run.
  style.family = cssFamily(base.family)
  style.weight = base.weight
  style.italic = base.italic
  style.size = base.size
  style.colour = base.color
  const out: StyleRun[] = []
  let key: KeyStyle | undefined
  for (const r of runs) {
    if (same(r, base)) continue
    const diff: StyleRun = { from: r.start, to: r.end }
    const k: KeyStyle = {}
    if (r.color !== base.color) diff.colour = k.colour = r.color
    if (r.family !== base.family) diff.family = k.family = cssFamily(r.family)
    if (r.weight !== base.weight) diff.weight = k.weight = r.weight
    if (r.italic !== base.italic) diff.italic = k.italic = r.italic
    if (r.size !== base.size) diff.size = k.size = r.size
    out.push(diff)
    key ??= k
  }
  return out.length ? { runs: out, ...(key ? { key } : {}) } : {}
}

function textLayer(l: DumpLayer, sample: boolean): TextLayer {
  const slot = l.slot ?? null
  if (slot !== null && !SLOTS.includes(slot)) throw new Error(`Unknown slot "${slot}"`)
  const style = textStyle(l)
  const text = l.characters ?? ""
  // The designer stored capitals as typed. Remember it so new words follow.
  if (text.length > 1 && text === text.toUpperCase() && /[A-Z]/.test(text)) style.upper = true
  if (l.textCase === "upper") style.upper = true
  const out: TextLayer = {
    type: "text",
    slot: slot as SlotName | null,
    text,
    box: box(l.box),
    style,
    ...runsOf(l, style),
  }
  if (l.shadow) {
    const s: Shadow = { x: l.shadow.x, y: l.shadow.y, blur: l.shadow.blur, colour: l.shadow.color }
    out.shadow = s
  }
  if (l.autoResize === "width_and_height") out.tight = true
  void sample
  return out
}

function layerOf(l: DumpLayer, kit: string, sample: boolean): Layer {
  if (l.type === "text") return textLayer(l, sample)
  if (l.type === "shape") {
    if (l.shape !== "rect" && l.shape !== "ellipse")
      throw new Error(`Shape "${l.shape}" is not in the kit model`)
    const s: ShapeLayer = {
      type: "shape",
      shape: l.shape,
      name: l.name ?? "shape",
      box: box(l.box),
      fill: l.fill ?? "#000000",
    }
    if (l.opacity !== undefined && l.opacity !== 1) s.opacity = l.opacity
    return s
  }
  const img: ImageLayer = { type: "image", art: artName(l.file ?? "", kit), box: box(l.box) }
  if (l.crop)
    img.crop = { x: round(l.crop.x), y: round(l.crop.y), w: round(l.crop.w), h: round(l.crop.h) }
  if (l.flip === "x" || l.flip === "xy") img.flipX = true
  if (l.flip === "y" || l.flip === "xy") img.flipY = true
  if (l.opacity !== undefined && l.opacity !== 1) img.opacity = l.opacity
  return img
}

function backgroundOf(b: DumpBackground, kit: string): Background {
  if (b.kind === "transparent") return { kind: "none" }
  if (b.kind === "solid") return { kind: "solid", colour: b.color ?? "#FFFFFF" }
  if (b.crop) throw new Error("A cropped background is not in the kit model")
  const out: Background = {
    kind: "art",
    art: artName(b.file ?? "", kit),
    fallback: b.fallbackColor ?? "#FFFFFF",
  }
  if (b.flip === "x") out.flipX = true
  return out
}

/** What makes two frames the same frame: the words and the size they ended at do not count. */
function shapeKey(f: Frame): string {
  return JSON.stringify([
    f.role,
    f.background,
    f.calm,
    f.layers.map((l) =>
      l.type === "text"
        ? [
            l.slot,
            l.box.x,
            l.box.w,
            Math.round(l.box.y / 60),
            l.style.align,
            l.style.colour,
            l.style.family,
            l.style.weight,
          ]
        : l,
    ),
  ])
}

/** The sample's words per slot. Key words are marked with asterisks. */
function sampleWords(d: DumpFrame): SampleSlide["slots"] {
  const slots: SampleSlide["slots"] = {}
  const lockup: string[] = []
  for (const l of d.layers) {
    if (l.type !== "text" || !l.slot) continue
    const layer = textLayer(l, true)
    let text = layer.text
    if (layer.runs) {
      let marked = ""
      let at = 0
      for (const r of layer.runs) {
        marked += `${text.slice(at, r.from)}*${text.slice(r.from, r.to)}*`
        at = r.to
      }
      text = marked + text.slice(at)
    }
    if (l.slot === "lockup") lockup.push(text)
    else {
      // Layers of one slot, like three title lines, are one slot with a line each.
      const key = l.slot as SlotName
      slots[key] = slots[key] === undefined ? text : `${slots[key]}\n${text}`
    }
  }
  if (lockup.length) slots.lockup = lockup.join(" ")
  return slots
}

export interface Converted {
  kit: Kit
  samples: SampleSlide[]
}

export function convertKit(frames: FrameDump, info: KitDump): Converted {
  const kit = frames.kit as DesignerKitId
  if (!(kit in KIT_INFO)) throw new Error(`Unknown kit ${frames.kit}`)
  const out: Frame[] = []
  const byKey = new Map<string, Frame>()
  const samples: SampleSlide[] = []
  const count: Record<string, number> = {}
  // Base frames first, then the sample variants, so a base frame wins a tie.
  const ordered = [...frames.frames].sort((a, b) => (a.sample ? 1 : 0) - (b.sample ? 1 : 0))
  for (const d of ordered) {
    if (!ROLES.includes(d.role as FrameRole)) throw new Error(`Unknown role ${d.role}`)
    const role = d.role as FrameRole
    const frame: Frame = {
      id: role,
      role,
      background: backgroundOf(d.background, kit),
      layers: d.layers.map((l) => layerOf(l, kit, !!d.sample)),
      calm: d.calm ? box(d.calm) : null,
    }
    const key = shapeKey(frame)
    let kept = byKey.get(key)
    if (!kept) {
      kept = frame
      byKey.set(key, frame)
      count[role] = (count[role] ?? 0) + 1
      frame.id = count[role] === 1 ? role : `${role}.${count[role]}`
      out.push(frame)
    }
    if (d.sample) {
      kept.samples = [...(kept.samples ?? []), d.sample]
      samples.push({ n: d.sample, frame: kept.id, role, slots: sampleWords(d) })
    }
  }
  samples.sort((a, b) => a.n - b.n)
  const art: Record<string, ArtInfo> = {}
  for (const [file, calm] of Object.entries(info.calmByBackground)) {
    const name = artName(file, kit)
    art[name] = { ref: `kit:${kit}/${name}`, calm: calm ? box(calm) : null }
  }
  return {
    samples,
    kit: {
      id: kit,
      ...KIT_INFO[kit],
      art,
      colours: info.colors.map((c) => ({ name: c.name, hex: c.hex, use: c.role })),
      fonts: Object.fromEntries(
        Object.entries(info.fontsByRole).map(([role, f]) => [
          role,
          { family: cssFamily(f.family), weight: f.weight, italic: !!f.italic, size: f.size },
        ]),
      ),
      shadow: info.shadow
        ? { x: info.shadow.x, y: info.shadow.y, blur: info.shadow.blur, colour: info.shadow.color }
        : null,
      bug: info.cornerBug.layers.map((l) => layerOf(l, kit, false)),
      frames: out,
    },
  }
}

const BANNER =
  "// Generated by scripts/kits-convert.ts from the designer's dump. Do not edit by hand."

/** The text of a generated kit file. Prettier runs on it afterwards. */
export function kitSource(kit: Kit): string {
  return [
    BANNER,
    `import type { Kit } from "./types"`,
    "",
    `export const ${kit.id}: Kit = ${JSON.stringify(kit)}`,
    "",
  ].join("\n")
}

/** The text of the generated sample services file. */
export function samplesSource(all: Record<string, SampleSlide[]>): string {
  return [
    BANNER,
    `import type { DesignerKitId, SampleSlide } from "./types"`,
    "",
    "/** The designer's sample service for each kit, as words. */",
    `export const SAMPLE_SERVICES: Record<DesignerKitId, SampleSlide[]> = ${JSON.stringify(all)}`,
    "",
  ].join("\n")
}
