/**
 * The lockup: a series title set as big words with a small connector between
 * them, like "Jesus / the / Creator". The designer drew one title in each
 * kit's title frames. This reads that drawing for its rhythm (how far the
 * connector sits from the line above, how far it is indented, how tight the
 * lines are) and sets any title the same way.
 */
import type { Box, Frame, Kit, ShapeLayer, TextLayer } from "./types"
import type { Font, Meter } from "./meter"
import { defaultMeter, wrap, parseMarked } from "./meter"

export const CONNECTORS: ReadonlySet<string> = new Set([
  "the",
  "of",
  "and",
  "in",
  "on",
  "at",
  "by",
  "a",
  "an",
  "as",
  "is",
  "for",
  "to",
  "our",
  "my",
  "his",
  "with",
  "from",
  "into",
  "upon",
  "over",
  "through",
])

/** The size a lockup aims for. A frame that cannot hold it is a poor home for the title. */
export const LOCKUP_FLOOR = 120

/** Below this the connectors leave the lockup and become ordinary words of the title. */
export const CONNECTOR_DROP = 100

/**
 * The least a main word may be set at when any title frame of the kit can do
 * better. `chooseTitleFrame` never settles for less than this while another
 * frame reaches it.
 */
export const MAIN_FLOOR = 100

/**
 * Line top to the next line's top, as a multiple of the line's size, at the
 * least. The designer's wide Collage frame packs two lines at 0.78, which is
 * fine for "Jesus / Creator" and puts a descender of one line into the cap
 * height of the next when the words change.
 */
export const MIN_PITCH = 0.95

const stripWord = (w: string) => w.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, "")
export const isConnector = (w: string) => CONNECTORS.has(stripWord(w))

// ─── Reading the designer's lockup ──────────────────────────────────────────

export interface LockupDesign {
  mains: TextLayer[]
  connector: TextLayer | null
  /** Where the connector sits: between two lines, or after the end of the line above. */
  mode: "between" | "beside"
  align: "left" | "center"
  /** Left edge of the lines, or the middle of them when centred. */
  anchor: number
  /** The width the main lines fill. */
  fill: number
  /** The biggest size a line may take. */
  maxSize: number
  /** Distance from one line's top to the next, as a multiple of the size. */
  pitch: number
  /** Distance from a line's top to the connector's top, as a multiple of the size. */
  connectorTop: number
  /** Connector indent from the anchor, as a multiple of the fill. */
  indent: number
  /** Gap before a beside connector, as a multiple of the size. */
  gap: number
  /** From a connector's top to the line after it, as a multiple of the connector's height. */
  after: number
  /** Flanking rules, when the frame has them. */
  rules: { left: ShapeLayer; right: ShapeLayer } | null
  /** The box all the lockup layers cover. */
  box: Box
  /**
   * How wide a line may be at a height of the slide, from the designer's own
   * lines (the art is drawn around them). Sorted by y, widths from the anchor.
   */
  profile: { y: number; w: number }[]
}

const union = (boxes: Box[]): Box => {
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  }
}

export function lockupLayers(frame: Frame): TextLayer[] {
  return frame.layers.filter((l): l is TextLayer => l.type === "text" && l.slot === "lockup")
}

export function readLockup(frame: Frame): LockupDesign | null {
  const all = lockupLayers(frame)
  if (!all.length) return null
  const connector = all.find((l) => isConnector(l.text)) ?? null
  const mains = all.filter((l) => l !== connector).sort((a, b) => a.box.y - b.box.y)
  if (!mains.length) return null
  const first = mains[0]!
  const rules = frame.layers.filter(
    (l): l is ShapeLayer => l.type === "shape" && /^rule (left|right)$/.test(l.name),
  )
  const left = rules.find((r) => r.name === "rule left")
  const right = rules.find((r) => r.name === "rule right")
  const x0 = Math.min(...mains.map((m) => m.box.x))
  const fill = mains.reduce((s, m) => s + m.box.w, 0) / mains.length
  const mode: "between" | "beside" =
    connector &&
    connector.box.y < first.box.y + first.box.h * 0.75 &&
    connector.box.x > first.box.x + first.box.w * 0.7
      ? "beside"
      : "between"
  const size = first.style.size
  return {
    mains,
    connector,
    mode,
    align: left && right ? "center" : "left",
    anchor:
      left && right ? mains.reduce((s, m) => s + m.box.x + m.box.w / 2, 0) / mains.length : x0,
    fill,
    maxSize: Math.max(...mains.map((m) => m.style.size)),
    pitch: mains.length > 1 ? (mains[1]!.box.y - first.box.y) / size : first.style.lineHeight,
    connectorTop: connector ? (connector.box.y - first.box.y) / size : 0.85,
    indent: connector ? (connector.box.x - x0) / fill : 0.2,
    gap: connector ? (connector.box.x - (first.box.x + first.box.w)) / size : 0.07,
    after:
      connector && mains.length > 1 ? (mains[1]!.box.y - connector.box.y) / connector.box.h : 0.625,
    rules: left && right ? { left, right } : null,
    box: union(all.map((l) => l.box)),
    profile: mains.map((m) => ({
      y: m.box.y + m.box.h / 2,
      w: left && right ? m.box.w : m.box.x + m.box.w - x0,
    })),
  }
}

/** The widest a line may be when its middle sits at `y`. */
export function limitAt(design: LockupDesign, y: number): number {
  const p = design.profile
  if (y <= p[0]!.y) return p[0]!.w
  for (let i = 1; i < p.length; i++) {
    if (y <= p[i]!.y) {
      const t = (y - p[i - 1]!.y) / (p[i]!.y - p[i - 1]!.y)
      return p[i - 1]!.w + (p[i]!.w - p[i - 1]!.w) * t
    }
  }
  return p[p.length - 1]!.w
}

// ─── Setting a title ────────────────────────────────────────────────────────

export interface Piece {
  kind: "main" | "connector"
  text: string
  layer: TextLayer
  size: number
  x: number
  /** From the top of the lockup. */
  y: number
  w: number
  h: number
}

export interface LockupLayout {
  pieces: Piece[]
  /** Flanking rules as boxes from the top of the lockup, with the layer they copy. */
  rules: { box: Box; layer: ShapeLayer }[]
  width: number
  height: number
  /** The first connector's box, which a side block hangs from. */
  connector: Box | null
  /** Line sizes, px, for tests and the report. */
  sizes: number[]
}

interface Line {
  text: string
  /** A connector that comes before this line, or null. */
  before: string | null
}

/** The title as lines groups: mains in order, each with the connector before it. */
export function parseTitle(title: string): {
  words: { text: string; before: string | null }[]
  trailing: string | null
} {
  const tokens = title.trim().split(/\s+/).filter(Boolean)
  // A title of nothing but connectors, or one word, has no connector to speak of.
  const hasMain = tokens.some((t) => !isConnector(t))
  const words: { text: string; before: string | null }[] = []
  let pending: string[] = []
  for (const t of tokens) {
    if (hasMain && isConnector(t)) pending.push(t.toLowerCase())
    else {
      words.push({ text: t, before: pending.length ? pending.join(" ") : null })
      pending = []
    }
  }
  return { words, trailing: pending.length ? pending.join(" ") : null }
}

const fontOf = (l: TextLayer, size: number): Font => ({
  family: l.style.family,
  weight: l.style.weight,
  italic: l.style.italic,
  size,
  letterSpacing: l.style.letterSpacing * size,
})

/** Arrangements of the words into lines: a break wherever a connector sits, and any other gap. */
function arrangements(words: { before: string | null }[]): number[][] {
  const n = words.length
  const forced = new Set<number>()
  const free: number[] = []
  for (let i = 1; i < n; i++) {
    if (words[i]!.before) forced.add(i)
    else free.push(i)
  }
  const out: number[][] = []
  // With many free gaps, try breaking none, all, and each prefix, not every subset.
  const subsets: number[][] = []
  if (free.length <= 9) {
    for (let mask = 0; mask < 1 << free.length; mask++)
      subsets.push(free.filter((_, i) => mask & (1 << i)))
  } else {
    subsets.push([], free)
    for (let k = 1; k < free.length; k++)
      subsets.push(free.filter((_, i) => i % Math.ceil(free.length / k) === 0))
  }
  for (const s of subsets) out.push([...forced, ...s].sort((a, b) => a - b))
  return out
}

export interface LockupOptions {
  meter?: Meter
  /** The tallest the lockup may be. Defaults to what the designer's lockup covered. */
  maxHeight?: number
}

export function buildLockup(
  kit: Kit,
  frame: Frame,
  title: string,
  options: LockupOptions = {},
): LockupLayout | null {
  const design = readLockup(frame)
  if (!design) return null
  void kit
  const meter = options.meter ?? defaultMeter
  const maxHeight = options.maxHeight ?? design.box.h
  const main = design.mains[0]!
  const connLayer = design.connector
  const upper = main.style.upper
  const { words, trailing } = parseTitle(title)
  if (!words.length) return null
  const text = (t: string) => (upper ? t.toUpperCase() : t)
  const conn = (t: string) => t.toLowerCase()

  // Width of a line of words at a size.
  const widthAt = (s: string, size: number) =>
    wrap(parseMarked(s), 1e6, () => fontOf(main, size), meter).widest
  const fitSize = (s: string, limit: number) => {
    const ref = 100
    const w = widthAt(text(s), ref)
    return w > 0 ? Math.floor((limit / w) * ref) : design.maxSize
  }
  const widest = Math.max(...design.profile.map((p) => p.w))
  const pitch = Math.max(design.pitch, MIN_PITCH)
  const connScaleOf = (sizes: number[]) => {
    const avg = sizes.reduce((a, b) => a + b, 0) / sizes.length
    return Math.min(1, Math.max(0.55, avg / design.maxSize))
  }

  const place = (lines: Line[], sizes: number[], trail: string | null): LockupLayout => {
    const pieces: Piece[] = []
    const rules: LockupLayout["rules"] = []
    const cs = connLayer ? connScaleOf(sizes) : 1
    const cSize = connLayer ? Math.round(connLayer.style.size * cs) : 0
    const cH = connLayer ? cSize * connLayer.style.lineHeight : 0
    const lineW = lines.map((l, j) => widthAt(text(l.text), sizes[j]!))
    const lhM = main.style.lineHeight
    const xOf = (w: number) => (design.align === "center" ? design.anchor - w / 2 : design.anchor)
    let top = 0
    let first: Box | null = null
    const addConn = (t: string, x: number, y: number, w?: number) => {
      if (!connLayer) return
      const cw =
        w ??
        widthAt(conn(t), cSize) * 0 +
          wrap(parseMarked(conn(t)), 1e6, () => fontOf(connLayer, cSize), meter).widest
      const box = { x, y, w: cw, h: cH }
      pieces.push({
        kind: "connector",
        text: conn(t),
        layer: connLayer,
        size: cSize,
        x,
        y,
        w: cw,
        h: cH,
      })
      first ??= box
      if (design.rules) {
        const gl = connLayer.box.x - (design.rules.left.box.x + design.rules.left.box.w)
        const gr = design.rules.right.box.x - (connLayer.box.x + connLayer.box.w)
        const dy = (design.rules.left.box.y - connLayer.box.y) * cs
        const half = design.fill / 2 + 33
        const wl = Math.min(design.rules.left.box.w, Math.max(40, x - gl - (design.anchor - half)))
        const wr = Math.min(
          design.rules.right.box.w,
          Math.max(40, design.anchor + half - (x + cw + gr)),
        )
        rules.push({
          box: { x: x - gl - wl, y: y + dy, w: wl, h: design.rules.left.box.h },
          layer: design.rules.left,
        })
        rules.push({
          box: { x: x + cw + gr, y: y + dy, w: wr, h: design.rules.right.box.h },
          layer: design.rules.right,
        })
      }
    }
    const connX = (w: number) =>
      design.align === "center"
        ? design.anchor - w / 2
        : design.anchor + design.indent * design.fill

    lines.forEach((l, j) => {
      if (l.before && (j === 0 || design.mode === "between")) {
        // The connector sits above this line (between lines, or leading).
        const cw = wrap(
          parseMarked(conn(l.before)),
          1e6,
          () => fontOf(connLayer ?? main, cSize),
          meter,
        ).widest
        const y = j === 0 ? 0 : top - sizes[j - 1]! * pitch + sizes[j - 1]! * design.connectorTop
        addConn(l.before, connX(cw), y, cw)
        if (j === 0) top = cH * design.after
        else top = Math.max(top, y + cH * design.after)
      }
      const h = sizes[j]! * lhM
      const x = xOf(lineW[j]!)
      pieces.push({
        kind: "main",
        text: text(l.text),
        layer: main,
        size: sizes[j]!,
        x,
        y: top,
        w: lineW[j]!,
        h,
      })
      const lineTop = top
      const next = lines[j + 1]
      if (next?.before && design.mode === "beside") {
        const cw = wrap(
          parseMarked(conn(next.before)),
          1e6,
          () => fontOf(connLayer ?? main, cSize),
          meter,
        ).widest
        addConn(
          next.before,
          x + lineW[j]! + Math.max(design.gap, 0.14) * sizes[j]!,
          lineTop + design.connectorTop * sizes[j]!,
          cw,
        )
      }
      if (next) {
        // Where the next line starts: a pitch below this one.
        const base = design.mode === "beside" || next.before ? sizes[j]! * pitch : h
        // Clear of the line above: its descenders and the next line's capitals.
        const ns = sizes[j + 1]!
        const clear = Math.max(h, sizes[j]! * (lhM / 2 + 0.6) - ns * (lhM / 2 - 0.37))
        top =
          lineTop +
          Math.max(
            base,
            clear,
            h * 0.6 + (next.before && design.mode === "between" ? cH * design.after : 0),
          )
        // Between mode keeps the connector clear of the line above.
        if (next.before && design.mode === "between")
          top = Math.max(top, lineTop + h * 0.6 + cH * design.after + 0)
      } else {
        top = lineTop + h
      }
    })
    if (trail && connLayer) {
      const cw = wrap(parseMarked(conn(trail)), 1e6, () => fontOf(connLayer, cSize), meter).widest
      const last = pieces.filter((p) => p.kind === "main").at(-1)
      if (last)
        addConn(
          trail,
          design.align === "center" ? design.anchor - cw / 2 : connX(cw),
          last.y + last.h * 0.85,
          cw,
        )
    }
    const width = Math.max(...pieces.map((p) => p.x + p.w)) - Math.min(...pieces.map((p) => p.x))
    const height = Math.max(...pieces.map((p) => p.y + p.h))
    return { pieces, rules, width, height, connector: first, sizes }
  }

  const boxRight = design.box.x + design.box.w
  const boxLeft = design.box.x
  const overflows = (l: LockupLayout) =>
    l.height > maxHeight + 0.5 ||
    l.pieces.some((p) => p.x + p.w > boxRight + 0.5 || p.x < boxLeft - 0.5)

  /**
   * Sizes for these lines: each as big as the room at its own height allows.
   * The room depends on where the line lands, which depends on the sizes
   * above it, so shrink and place again until the sizes hold still.
   */
  const sizesFor = (lines: Line[], trail: string | null): number[] => {
    let sizes = lines.map((l) => Math.min(design.maxSize, fitSize(text(l.text), widest)))
    for (let i = 0; i < 6; i++) {
      const layout = place(lines, sizes, trail)
      const mains = layout.pieces.filter((p) => p.kind === "main")
      const next = sizes.map((s, j) => {
        const m = mains[j]!
        const lim = limitAt(design, design.box.y + m.y + m.h / 2)
        return Math.min(s, fitSize(text(lines[j]!.text), lim))
      })
      if (next.every((s, j) => s === sizes[j])) break
      sizes = next
    }
    return sizes
  }

  // Try every way of breaking the words into lines and keep the one whose
  // smallest line is biggest, as long as it stays inside the lockup's box.
  const search = (
    ws: { text: string; before: string | null }[],
    trail: string | null,
  ): { layout: LockupLayout; min: number; lines: number; ok: boolean } | null => {
    let best: { layout: LockupLayout; min: number; lines: number; ok: boolean } | null = null
    for (const cuts of arrangements(ws)) {
      const bounds = [0, ...cuts, ws.length]
      const lines: Line[] = []
      for (let i = 0; i < bounds.length - 1; i++) {
        const group = ws.slice(bounds[i], bounds[i + 1])
        lines.push({ text: group.map((w) => w.text).join(" "), before: group[0]!.before })
      }
      const sizes = sizesFor(lines, trail)
      const layout = place(lines, sizes, trail)
      if (overflows(layout)) continue
      const min = Math.min(...sizes)
      const ok = min >= LOCKUP_FLOOR
      const better =
        !best ||
        (ok && !best.ok) ||
        (ok === best.ok && (min > best.min || (min === best.min && lines.length < best.lines)))
      if (better) best = { layout, min, lines: lines.length, ok }
    }
    return best
  }

  // When no arrangement fits the box, the fewest lines scaled down to it.
  const squeezed = (
    ws: { text: string; before: string | null }[],
    trail: string | null,
  ): { layout: LockupLayout; min: number } => {
    const lines: Line[] = ws.map((w) => ({ text: w.text, before: w.before }))
    const sizes = sizesFor(lines, trail)
    let scale = 1
    let layout = place(lines, sizes, trail)
    for (let i = 0; i < 40 && overflows(layout); i++) {
      scale *= 0.94
      layout = place(
        lines,
        sizes.map((s) => Math.floor(s * scale)),
        trail,
      )
    }
    return { layout, min: Math.min(...layout.sizes) }
  }

  const withConnectors = search(words, trailing) ?? squeezed(words, trailing)
  if (withConnectors.min >= CONNECTOR_DROP) return withConnectors.layout

  // The connectors cost too much size. Set every word of the title as an
  // ordinary word instead, with no small connector, and keep that if it is
  // bigger. The words keep their order and the way they were typed.
  const hasConnector = words.some((w) => w.before) || trailing !== null
  if (hasConnector) {
    const plain = title
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => ({ text: t, before: null }))
    const dropped = search(plain, null) ?? squeezed(plain, null)
    if (dropped.min > withConnectors.min) return dropped.layout
  }
  return withConnectors.layout
}

/** How big a built lockup is: its smallest line, px. */
export const lockupSize = (l: LockupLayout): number => Math.min(...l.sizes)

/**
 * The title frame that gives a series title the most room. The wanted frame
 * wins when it holds the title at the lockup floor. Otherwise the title frame
 * of the kit with the biggest smallest line wins, so a long title moves from
 * `title-2` to `title`.
 */
export function chooseTitleFrame(
  kit: Kit,
  title: string,
  wanted: Frame,
  options: LockupOptions = {},
): Frame {
  const size = (f: Frame) => {
    const l = buildLockup(kit, f, title, options)
    return l ? lockupSize(l) : 0
  }
  const first = size(wanted)
  if (first >= LOCKUP_FLOOR) return wanted
  let best = wanted
  let bestSize = first
  for (const f of kit.frames) {
    if ((f.role !== "title" && f.role !== "title-2") || f === wanted) continue
    const s = size(f)
    if (s > bestSize) {
      best = f
      bestSize = s
    }
  }
  return best
}
