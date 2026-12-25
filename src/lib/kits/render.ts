/**
 * Putting words into a kit frame.
 *
 * `renderFrame` takes a frame and the words for its slots and returns slide
 * elements and a background in Hark's slide model. Every text goes in the
 * frame's style inside the frame's box. When the words do not fit, they shrink
 * in 4 px steps to a floor and then split: what fits is drawn, the rest comes
 * back as `rest` for the next slide with the same frame.
 */
import type {
  ImageElement,
  ShapeElement,
  SlideBackground,
  SlideElement,
  TextElement,
  TextParagraph,
  TextRun,
} from "@/types/presentation"
import { kitArtRef } from "@/lib/kit-art"
import { SHRINK_STEP, SPLITTABLE, cutOnce, floorFor } from "./fit"
import { buildLockup, lockupLayers } from "./lockup"
import type { LockupLayout } from "./lockup"
import { defaultMeter, markedString, parseMarked, upperMarked, wrap } from "./meter"
import type { Font, Marked, Meter } from "./meter"
import type {
  Box,
  Frame,
  ImageLayer,
  Kit,
  ShapeLayer,
  SlotName,
  TextLayer,
  TextStyle,
} from "./types"

/** The words for a frame: one string per slot. `*word*` marks a key word. `lockup` is the whole series title. */
export type FrameContent = Partial<Record<SlotName, string>>

export interface RenderOptions {
  meter?: Meter
  newId?: () => string
}

export interface Rendered {
  elements: SlideElement[]
  background: SlideBackground
  /** Words that did not fit. Render them in the same frame on the next slide. Null when everything fit. */
  rest: FrameContent | null
  /** The size each slot settled at, px. For tests and reports. */
  sizes: Partial<Record<SlotName, number>>
}

const W = 1920
const H = 1080
const MARGIN = 48
const MAX_GAP = 48

let counter = 0
const defaultId = () => `kit-${Date.now().toString(36)}-${(counter++).toString(36)}`
const round = (n: number) => Math.round(n * 10) / 10

// ─── Items ──────────────────────────────────────────────────────────────────

interface TextItem {
  kind: "text"
  slot: SlotName
  layers: TextLayer[]
  style: TextStyle
  words: Marked
  /** Where the design drew it. */
  design: Box
  /** The box the words wrap in. */
  box: Box
  floor: number
  size: number
  lines: number
  h: number
  widest: number
}

interface ShapeItem {
  kind: "shape"
  layer: ShapeLayer
  design: Box
}

interface LockupItem {
  kind: "lockup"
  layout: LockupLayout
  design: Box
}

type FlowItem = TextItem | ShapeItem | LockupItem

const unionOf = (boxes: Box[]): Box => {
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  }
}

const fontOf = (style: TextStyle, size: number, key: boolean, keyStyle: TextLayer["key"]): Font => {
  const k = key ? (keyStyle ?? {}) : {}
  const s = k.size ?? size
  return {
    family: k.family ?? style.family,
    weight: k.weight ?? style.weight,
    italic: k.italic ?? style.italic,
    size: s,
    letterSpacing: style.letterSpacing * s,
  }
}

/** The words the way the frame wants them: key marks parsed and capitals applied. */
function prepare(layer: TextLayer, text: string): Marked {
  const m = parseMarked(text)
  return layer.style.upper ? upperMarked(m) : m
}

/** A tight box was as wide as one line of the sample, so it may grow to the margin. */
function widen(layer: TextLayer, design: Box): Box {
  if (!layer.tight) return design
  const a = layer.style.align
  if (a === "center") {
    const c = design.x + design.w / 2
    const half = Math.min(c - MARGIN * 2, W - MARGIN * 2 - c)
    return { x: c - half, y: design.y, w: half * 2, h: design.h }
  }
  if (a === "right") {
    const right = design.x + design.w
    return { x: MARGIN * 2, y: design.y, w: right - MARGIN * 2, h: design.h }
  }
  return { x: design.x, y: design.y, w: W - MARGIN * 2 - design.x, h: design.h }
}

/** One item per slot. Layers of one slot, like Luminist's three title lines, are one item. */
function textItems(frame: Frame, content: FrameContent): TextItem[] {
  const out: TextItem[] = []
  const layers = frame.layers.filter(
    (l): l is TextLayer => l.type === "text" && l.slot !== null && l.slot !== "lockup",
  )
  const seen = new Set<SlotName>()
  for (const l of layers) {
    const slot = l.slot as SlotName
    if (seen.has(slot)) continue
    seen.add(slot)
    const text = content[slot]
    if (!text || !text.trim()) continue
    const group = layers.filter((o) => o.slot === slot)
    const design = unionOf(group.map((g) => g.box))
    out.push({
      kind: "text",
      slot,
      layers: group,
      style: l.style,
      words: prepare(l, text),
      design,
      box: widen(l, design),
      floor: floorFor(slot, l.style.size),
      size: l.style.size,
      lines: 1,
      h: 0,
      widest: 0,
    })
  }
  return out
}

function measure(item: TextItem, meter: Meter): void {
  const key = item.layers[0]!.key
  const r = wrap(item.words, item.box.w, (k) => fontOf(item.style, item.size, k, key), meter)
  item.lines = r.lines
  item.widest = r.widest
  item.h = Math.ceil(r.lines * item.size * item.style.lineHeight)
}

// ─── Flow ───────────────────────────────────────────────────────────────────

interface Row {
  items: FlowItem[]
  top: number
  bottom: number
  h: number
}

const heightOf = (it: FlowItem): number =>
  it.kind === "text" ? it.h : it.kind === "lockup" ? it.layout.height : it.design.h

function rowsOf(items: FlowItem[]): Row[] {
  const sorted = [...items].sort((a, b) => a.design.y - b.design.y)
  const rows: Row[] = []
  for (const it of sorted) {
    const last = rows.at(-1)
    const bottom = it.design.y + it.design.h
    if (last) {
      const overlap = Math.min(last.bottom, bottom) - Math.max(last.top, it.design.y)
      const small = Math.min(it.design.h, last.bottom - last.top)
      if (small > 0 && overlap > small * 0.5) {
        last.items.push(it)
        last.top = Math.min(last.top, it.design.y)
        last.bottom = Math.max(last.bottom, bottom)
        continue
      }
    }
    rows.push({ items: [it], top: it.design.y, bottom, h: 0 })
  }
  return rows
}

interface Placed {
  item: FlowItem
  y: number
}

interface Flow {
  placed: Placed[]
  total: number
}

/** Stack the rows with the design's gaps, centred if the design was, else fixed at its nearer edge. */
function flow(items: FlowItem[], area: Box): Flow {
  const rows = rowsOf(items)
  for (const r of rows) r.h = Math.max(...r.items.map(heightOf))
  const gaps = rows.map((r, i) =>
    i === 0 ? 0 : Math.max(0, Math.min(MAX_GAP, r.top - rows[i - 1]!.bottom)),
  )
  const total = rows.reduce((s, r, i) => s + r.h + gaps[i]!, 0)
  const designTop = rows[0]!.top
  const designBottom = Math.max(...rows.map((r) => r.bottom))
  const areaMid = area.y + area.h / 2
  let start: number
  if (Math.abs((designTop + designBottom) / 2 - areaMid) < 60) start = areaMid - total / 2
  else if (designTop - area.y <= area.y + area.h - designBottom) start = designTop
  else start = designBottom - total
  start = total > area.h ? area.y : Math.max(area.y, Math.min(start, area.y + area.h - total))
  const placed: Placed[] = []
  let y = start
  rows.forEach((r, i) => {
    y += gaps[i]!
    for (const it of r.items) {
      const off = it.design.y - r.top
      placed.push({ item: it, y: y + Math.max(0, Math.min(off, r.h - heightOf(it))) })
    }
    y += r.h
  })
  return { placed, total }
}

/** The vertical space the words may use: the art's calm area, or the design's own spread. */
function areaOf(frame: Frame, design: Box): Box {
  const calm = frame.calm
  // The design's own spread always fits, even where a large line box reaches past the margin.
  const y0 = Math.min(design.y, Math.max(MARGIN, Math.min(design.y, calm?.y ?? design.y)))
  const y1 = Math.max(
    design.y + design.h,
    Math.min(H - MARGIN, Math.max(design.y + design.h, calm ? calm.y + calm.h : 0)),
  )
  return { x: design.x, y: y0, w: design.w, h: y1 - y0 }
}

// ─── Fitting ────────────────────────────────────────────────────────────────

interface Fit {
  items: FlowItem[]
  flow: Flow
  ok: boolean
}

function layoutFor(frame: Frame, kit: Kit, content: FrameContent, meter: Meter): Fit {
  const items: FlowItem[] = textItems(frame, content)
  const llayers = lockupLayers(frame)
  let lockupBox: Box | null = null
  if (content.lockup && llayers.length) {
    lockupBox = unionOf(llayers.map((l) => l.box))
    // Side text blocks inside the lockup's vertical span collide when titles
    // change shape; stack them cleanly below the lockup in its own column.
    const trapped = items
      .filter(
        (i): i is TextItem =>
          i.kind === "text" &&
          i.design.y < lockupBox!.y + lockupBox!.h &&
          i.design.y + i.design.h > lockupBox!.y,
      )
      .sort((a, b) => a.design.y - b.design.y)
    let reserve = 0
    if (trapped.length) {
      let nextY = lockupBox.y + lockupBox.h + 24
      for (const t of trapped) {
        t.box = { ...t.box, x: lockupBox.x, w: Math.max(t.design.w, lockupBox.w) }
        measure(t, meter)
        t.design = { x: lockupBox.x, y: nextY, w: t.box.w, h: t.h }
        nextY += t.h + 18
        reserve += t.h + 18
      }
      reserve += 24
    }
    const maxHeight =
      reserve > 0 && frame.calm
        ? Math.max(260, Math.min(lockupBox.h, frame.calm.h - reserve))
        : undefined
    const layout = buildLockup(kit, frame, content.lockup, { meter, maxHeight })
    if (layout) {
      items.push({ kind: "lockup", layout, design: lockupBox })
    }
  }
  const design = items.length ? unionOf(items.map((i) => i.design)) : { x: 0, y: 0, w: W, h: H }
  // Small shapes (rules, dots) inside the text's spread stay between the texts.
  for (const l of frame.layers) {
    if (l.type !== "shape" || (lockupBox && /^rule (left|right)$/.test(l.name))) continue
    const small = l.box.w <= 80 || l.box.h <= 40
    const inside = l.box.y >= design.y - 4 && l.box.y + l.box.h <= design.y + design.h + 4
    if (small && inside && items.length) items.push({ kind: "shape", layer: l, design: l.box })
  }
  for (const i of items) if (i.kind === "text") measure(i, meter)
  const area = areaOf(frame, design)
  const overflowX = () => items.some((i) => i.kind === "text" && i.widest > i.box.w + 0.5)
  let f = items.length ? flow(items, area) : { placed: [], total: 0 }
  const fits = () => f.total <= area.h + 0.5 && !overflowX()
  for (let guard = 400; items.length && !fits() && guard > 0; guard--) {
    const shrinkable = items.filter((i): i is TextItem => i.kind === "text" && i.size > i.floor)
    if (!shrinkable.length) break
    const pick = shrinkable.reduce((a, b) => (b.h >= a.h ? b : a))
    pick.size = Math.max(pick.floor, pick.size - SHRINK_STEP)
    measure(pick, meter)
    f = flow(items, area)
  }
  return { items, flow: f, ok: fits() }
}

/** Cut the longest splittable text near 1/n, with n growing until the head fits. */
function split(
  frame: Frame,
  kit: Kit,
  content: FrameContent,
  meter: Meter,
): { head: FrameContent; rest: FrameContent } | null {
  const has = (s: SlotName) => frame.layers.some((l) => l.type === "text" && l.slot === s)
  const words = (s: SlotName) => parseMarked(content[s] ?? "").text
  const candidates = SPLITTABLE.filter(
    (s) => has(s) && words(s).split(/\s+/).filter(Boolean).length > 1,
  )
  if (!candidates.length) return null
  const slot = candidates.reduce((a, b) => (words(b).length > words(a).length ? b : a))
  const full = parseMarked(content[slot] ?? "")
  for (let n = 2; n <= 12; n++) {
    const cut = cutOnce(full, 1 / n)
    if (!cut) return null
    const head: FrameContent = { ...content, [slot]: markedString(cut[0]) }
    if (n === 12 || layoutFor(frame, kit, head, meter).ok) {
      const rest: FrameContent = { ...content, [slot]: markedString(cut[1]) }
      delete rest.lockup
      return { head, rest }
    }
  }
  return null
}

// ─── Elements ───────────────────────────────────────────────────────────────

const artSrc = (kit: Kit, art: string) => kitArtRef(kit.id, art)

function backgroundOf(
  kit: Kit,
  frame: Frame,
  id: () => string,
  out: SlideElement[],
): SlideBackground {
  const b = frame.background
  if (b.kind === "none") return { type: "none", color: "#000000" }
  if (b.kind === "solid") return { type: "solid", color: b.colour }
  if (b.flipX) {
    const el: ImageElement = {
      id: id(),
      type: "image",
      x: 0,
      y: 0,
      w: W,
      h: H,
      rotation: 0,
      opacity: 1,
      zIndex: 0,
      src: artSrc(kit, b.art),
      fit: "cover",
      flipX: true,
      role: "decor",
      name: "Background",
    }
    out.push(el)
    return { type: "solid", color: b.fallback }
  }
  return { type: "image", color: b.fallback, image: { src: artSrc(kit, b.art), fit: "cover" } }
}

/** One paragraph per line, with the key style on the key words. */
function paragraphsOf(m: Marked, key: TextLayer["key"]): TextParagraph[] {
  const out: TextParagraph[] = []
  let offset = 0
  for (const line of m.text.split("\n")) {
    const runs: TextRun[] = []
    const push = (text: string, isKey: boolean) => {
      if (!text) return
      const run: TextRun = { text }
      if (isKey && key) {
        if (key.colour) run.color = key.colour
        if (key.family) run.fontFamily = key.family
        if (key.weight) run.fontWeight = key.weight
        if (key.italic !== undefined) run.italic = key.italic
        if (key.size) run.fontSize = key.size
      }
      runs.push(run)
    }
    let at = 0
    for (const [a, b] of m.keys) {
      const s = Math.max(a, offset) - offset
      const e = Math.min(b, offset + line.length) - offset
      if (e <= s) continue
      push(line.slice(at, s), false)
      push(line.slice(s, e), true)
      at = e
    }
    push(line.slice(at), false)
    out.push({ runs: runs.length ? runs : [{ text: "" }] })
    offset += line.length + 1
  }
  return out
}

const ROLE_OF_SLOT: Partial<Record<SlotName, TextElement["role"]>> = {
  title: "title",
  heading: "title",
  what: "title",
  verse: "body",
  lyric: "body",
  line: "body",
  sub: "subtitle",
  kicker: "subtitle",
  reference: "caption",
  label: "caption",
  when: "caption",
  where: "caption",
}

interface TextSpec {
  id: string
  box: Box
  style: TextStyle
  words: Marked
  size: number
  floor: number
  z: number
  role: TextElement["role"]
  key?: TextLayer["key"]
  shadow?: TextLayer["shadow"]
  name: string
}

function textElement(t: TextSpec): TextElement {
  return {
    id: t.id,
    type: "text",
    x: round(t.box.x),
    y: round(t.box.y),
    w: round(t.box.w),
    h: round(t.box.h),
    rotation: 0,
    opacity: 1,
    zIndex: t.z,
    name: t.name,
    role: t.role,
    text: t.words.text,
    paragraphs: paragraphsOf(t.words, t.key),
    fontFamily: t.style.family,
    fontSize: t.size,
    fontWeight: t.style.weight,
    color: t.style.colour,
    italic: t.style.italic,
    underline: false,
    align: t.style.align,
    vAlign: "top",
    lineHeight: t.style.lineHeight,
    letterSpacing: round(t.style.letterSpacing * t.size * 100) / 100,
    shadow: t.shadow
      ? { color: t.shadow.colour, blur: t.shadow.blur, x: t.shadow.x, y: t.shadow.y }
      : null,
    outline: null,
  }
}

function imageElement(kit: Kit, l: ImageLayer, id: string, z: number): ImageElement {
  return {
    id,
    type: "image",
    x: l.box.x,
    y: l.box.y,
    w: l.box.w,
    h: l.box.h,
    rotation: 0,
    opacity: l.opacity ?? 1,
    zIndex: z,
    src: artSrc(kit, l.art),
    fit: "cover",
    crop: l.crop ?? null,
    flipX: l.flipX,
    flipY: l.flipY,
    role: "decor",
    name: l.art,
  }
}

function shapeElement(l: ShapeLayer, box: Box, id: string, z: number): ShapeElement {
  return {
    id,
    type: "shape",
    shape: l.shape,
    x: round(box.x),
    y: round(box.y),
    w: round(box.w),
    h: round(box.h),
    rotation: 0,
    opacity: l.opacity ?? 1,
    zIndex: z,
    fill: l.fill,
    stroke: "transparent",
    strokeWidth: 0,
    radius: 0,
    role: "decor",
    name: l.name,
  }
}

// ─── renderFrame ────────────────────────────────────────────────────────────

export function renderFrame(
  kit: Kit,
  frame: Frame,
  content: FrameContent,
  options: RenderOptions = {},
): Rendered {
  const meter = options.meter ?? defaultMeter
  const id = options.newId ?? defaultId
  let rest: FrameContent | null = null
  let fit = layoutFor(frame, kit, content, meter)
  if (!fit.ok) {
    const s = split(frame, kit, content, meter)
    if (s) {
      rest = s.rest
      fit = layoutFor(frame, kit, s.head, meter)
    }
  }
  const elements: SlideElement[] = []
  const background = backgroundOf(kit, frame, id, elements)
  let z = elements.length
  const sizes: Rendered["sizes"] = {}
  const yOf = new Map<FlowItem, number>(fit.flow.placed.map((p) => [p.item, p.y]))
  const textFor = new Map<TextLayer, TextItem>()
  const shapeFor = new Map<ShapeLayer, ShapeItem>()
  let lockup: LockupItem | null = null
  for (const it of fit.items) {
    if (it.kind === "text") for (const l of it.layers) textFor.set(l, it)
    else if (it.kind === "shape") shapeFor.set(it.layer, it)
    else lockup = it
  }
  const drawn = new Set<TextItem>()
  let lockupDrawn = false

  const drawLockup = () => {
    if (lockupDrawn || !lockup) return
    lockupDrawn = true
    const oy = yOf.get(lockup) ?? lockup.design.y
    sizes.lockup = Math.min(...lockup.layout.sizes)
    for (const r of lockup.layout.rules)
      elements.push(shapeElement(r.layer, { ...r.box, y: r.box.y + oy }, id(), z++))
    for (const p of lockup.layout.pieces) {
      elements.push(
        textElement({
          id: id(),
          box: { x: p.x, y: p.y + oy, w: p.w + 8, h: p.h },
          style: { ...p.layer.style, align: "left" },
          words: parseMarked(p.text),
          size: p.size,
          floor: p.size,
          z: z++,
          role: "title",
          shadow: p.layer.shadow,
          name: p.kind === "main" ? "Series title" : "Series title connector",
        }),
      )
    }
  }

  for (const layer of frame.layers) {
    if (layer.type === "image") {
      elements.push(imageElement(kit, layer, id(), z++))
    } else if (layer.type === "shape") {
      const it = shapeFor.get(layer)
      if (it)
        elements.push(
          shapeElement(layer, { ...layer.box, y: yOf.get(it) ?? layer.box.y }, id(), z++),
        )
      else if (!(lockup && /^rule (left|right)$/.test(layer.name)))
        elements.push(shapeElement(layer, layer.box, id(), z++))
    } else if (layer.slot === "lockup") {
      drawLockup()
    } else if (layer.slot === null) {
      elements.push(
        textElement({
          id: id(),
          box: layer.box,
          style: layer.style,
          words: prepare(layer, layer.text),
          size: layer.style.size,
          floor: layer.style.size,
          z: z++,
          role: "footer",
          key: layer.key,
          shadow: layer.shadow,
          name: "Corner bug",
        }),
      )
    } else {
      const it = textFor.get(layer)
      if (!it || drawn.has(it)) continue
      drawn.add(it)
      sizes[it.slot] = it.size
      elements.push(
        textElement({
          id: id(),
          box: { x: it.box.x, y: yOf.get(it) ?? it.design.y, w: it.box.w, h: it.h },
          style: it.style,
          words: it.words,
          size: it.size,
          floor: it.floor,
          z: z++,
          role: ROLE_OF_SLOT[it.slot],
          key: it.layers[0]!.key,
          shadow: it.layers[0]!.shadow,
          name: it.slot,
        }),
      )
    }
  }
  return { elements, background, rest, sizes }
}

/** Render a frame as many slides as its words need. */
export function renderAll(
  kit: Kit,
  frame: Frame,
  content: FrameContent,
  options: RenderOptions = {},
  limit = 12,
): Rendered[] {
  const out: Rendered[] = []
  let next: FrameContent | null = content
  while (next && out.length < limit) {
    const r = renderFrame(kit, frame, next, options)
    out.push(r)
    next = r.rest
  }
  return out
}
