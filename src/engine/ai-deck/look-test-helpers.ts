/** Small slide parts for the New look tests, and a measurer that lays text out by arithmetic. */
import type {
  ImageElement,
  Presentation,
  ShapeElement,
  Slide,
  TextBody,
  TableElement,
  TextElement,
  TextParagraph,
} from "@/types/presentation"
import type { Measurer } from "./measure"

const CHAR_W = 0.5

/** Lays text out by arithmetic: half a font size per character, a line height (multiple or px) per line. */
export const fakeMeasurer: Measurer = {
  text: (queries) =>
    queries.map(({ body, width }) => {
      const paragraphs: TextParagraph[] =
        body.paragraphs && body.paragraphs.length > 0
          ? body.paragraphs
          : body.text.split("\n").map((line) => ({ runs: [{ text: line }] }))
      let h = 0
      for (const p of paragraphs) {
        const size = Math.max(...p.runs.map((r) => r.fontSize ?? body.fontSize))
        const chars = p.runs.reduce((a, r) => a + r.text.length, 0)
        const indent = (p.level ?? 0) * 40
        const perLine = Math.max(1, Math.floor((width - indent) / (size * CHAR_W)))
        const lines = Math.max(1, Math.ceil(chars / perLine))
        const line =
          p.lineHeight === undefined
            ? size * body.lineHeight
            : typeof p.lineHeight === "number"
              ? size * p.lineHeight
              : p.lineHeight.px
        h += lines * line + (p.spaceBefore ?? 0) + (p.spaceAfter ?? 0)
      }
      return { w: width, h }
    }),
}

export function text(id: string, over: Partial<TextElement> = {}): TextElement {
  return {
    id,
    type: "text",
    x: 100,
    y: 100,
    w: 800,
    h: 300,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    text: "Hello",
    fontFamily: "Inter",
    fontSize: 64,
    fontWeight: 400,
    color: "#000000",
    italic: false,
    underline: false,
    align: "left",
    vAlign: "top",
    lineHeight: 1.2,
    letterSpacing: 0,
    ...over,
  }
}

export function bullets(
  id: string,
  lines: (string | [string, number])[],
  over: Partial<TextElement> = {},
) {
  const paragraphs = lines.map((l) => {
    const [t, level] = typeof l === "string" ? [l, 0] : l
    return { runs: [{ text: t }], level }
  })
  return text(id, {
    text: lines.map((l) => (typeof l === "string" ? l : l[0])).join("\n"),
    paragraphs,
    ...over,
  })
}

export function shape(id: string, over: Partial<ShapeElement> = {}): ShapeElement {
  return {
    id,
    type: "shape",
    shape: "rect",
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    rotation: 0,
    opacity: 1,
    zIndex: 0,
    fill: "#ffffff",
    stroke: "transparent",
    strokeWidth: 0,
    radius: 0,
    ...over,
  }
}

export function image(id: string, over: Partial<ImageElement> = {}): ImageElement {
  return {
    id,
    type: "image",
    src: "deck-media/photo.png",
    fit: "cover",
    x: 0,
    y: 0,
    w: 1920,
    h: 1080,
    rotation: 0,
    opacity: 1,
    zIndex: 0,
    ...over,
  }
}

function bodyOf(el: TextElement): TextBody {
  const {
    id: _id,
    type: _type,
    x: _x,
    y: _y,
    w: _w,
    h: _h,
    rotation: _rotation,
    opacity: _opacity,
    zIndex: _zIndex,
    ...body
  } = el
  void [_id, _type, _x, _y, _w, _h, _rotation, _opacity, _zIndex]
  return body
}

export function table(
  id: string,
  rows: string[][],
  fontSize = 26,
  over: Partial<TableElement> = {},
) {
  const cols = rows[0]!.map(() => 400)
  const heights = rows.map(() => fontSize * 1.2 + 14.4)
  const body = bodyOf(text("b", { fontSize }))
  const el: TableElement = {
    id,
    type: "table",
    x: 100,
    y: 300,
    w: cols.reduce((a, b) => a + b, 0),
    h: heights.reduce((a, b) => a + b, 0),
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    cols,
    rows: heights,
    cells: rows.map((r) => r.map((t) => ({ text: { ...body, text: t } }))),
    style: { firstRow: true },
    ...over,
  }
  return el
}

export function slide(id: string, elements: Slide["elements"], over: Partial<Slide> = {}): Slide {
  return { id, background: { type: "solid", color: "#ffffff" }, elements, ...over }
}

export function deck(slides: Slide[], over: Partial<Presentation> = {}): Presentation {
  return {
    id: "deck",
    title: "Deck",
    size: { w: 1920, h: 1080 },
    master: {
      background: { type: "solid", color: "#ffffff" },
      elements: [],
      textDefaults: {},
      shapeDefaults: {},
    },
    slides,
    createdAt: 1,
    updatedAt: 1,
    version: 3,
    ...over,
  }
}
