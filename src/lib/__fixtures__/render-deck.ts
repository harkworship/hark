import type {
  ChartElement,
  Presentation,
  ShapeElement,
  Slide,
  SlideElement,
  TableCell,
  TextBody,
  TextParagraph,
} from "@/types/presentation"

const PIXEL =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#e8a33d"/><circle cx="20" cy="15" r="9" fill="#2b6cb0"/></svg>',
  )

const body = (over: Partial<TextBody> = {}): TextBody => ({
  text: "",
  fontFamily: "Calibri",
  fontSize: 32,
  fontWeight: 400,
  color: "#111111",
  italic: false,
  underline: false,
  align: "left",
  vAlign: "top",
  lineHeight: 1.2,
  letterSpacing: 0,
  ...over,
})

const para = (text: string, over: Partial<TextParagraph> = {}): TextParagraph => ({
  runs: [{ text }],
  ...over,
})

const base = (id: string, x: number, y: number, w: number, h: number, zIndex: number) => ({
  id,
  x,
  y,
  w,
  h,
  rotation: 0,
  opacity: 1,
  zIndex,
})

const cell = (text: string, fill?: string, span?: TableCell["span"]): TableCell => ({
  text: body({ text, fontSize: 24, color: fill === "#2b6cb0" ? "#ffffff" : "#111111" }),
  fill,
  span,
  borders: { b: { color: "#888888", width: 2, dash: "dash" } },
})

const chart = (
  id: string,
  x: number,
  y: number,
  kind: ChartElement["kind"],
  stacked: ChartElement["stacked"] = "none",
): ChartElement => ({
  ...base(id, x, y, 560, 340, 5),
  type: "chart",
  kind,
  stacked,
  title: kind,
  legend: "bottom",
  categories: ["Q1", "Q2", "Q3", "Q4"],
  series: [
    { name: "North", values: [12, 19, 8, 24], color: "#2b6cb0", labels: true },
    { name: "South", values: [7, 11, 15, 9], color: "#e8a33d" },
  ],
  font: { family: "Calibri", size: 18, color: "#222222" },
})

export const FIXTURE_ELEMENTS: Record<string, SlideElement[]> = {
  text: [
    {
      ...base("t-list", 80, 80, 900, 560, 1),
      type: "text",
      ...body({
        text: "One Two Three Four Five Six",
        inset: { l: 24, t: 16, r: 24, b: 16 },
        paragraphs: [
          para("First point", {
            level: 0,
            indent: 48,
            hanging: -48,
            bullet: { auto: "arabicPeriod" },
          }),
          para("Second point with a long run of words so that it wraps onto a second line", {
            level: 0,
            indent: 48,
            hanging: -48,
            bullet: { auto: "arabicPeriod" },
            lineHeight: { px: 44 },
            spaceBefore: 8,
          }),
          para("Nested a", {
            level: 1,
            indent: 96,
            hanging: -48,
            bullet: { auto: "alphaLcParenR" },
          }),
          para("Nested b", {
            level: 1,
            indent: 96,
            hanging: -48,
            bullet: { auto: "alphaLcParenR" },
          }),
          para("Deep i", {
            level: 2,
            indent: 144,
            hanging: -48,
            bullet: { auto: "romanLcPeriod" },
          }),
          para("Square", {
            indent: 48,
            hanging: -48,
            bullet: { char: "■", color: "#c53030", size: 0.7 },
          }),
          {
            runs: [
              { text: "struck ", strike: true },
              { text: "H" },
              { text: "2", baseline: -25 },
              { text: "O m" },
              { text: "2", baseline: 30 },
              { text: " marked", highlight: "#fff3a0" },
              { text: " link", link: { url: "https://example.org" } },
            ],
          },
        ],
      }),
    },
    {
      ...base("t-cols", 1000, 80, 820, 300, 1),
      type: "text",
      ...body({
        text: "Columns",
        fontSize: 26,
        columns: { count: 2, gap: 30 },
        inset: { l: 12, t: 12, r: 12, b: 12 },
        paragraphs: [
          para(
            "Grace and peace to you from God our Father and the Lord Jesus Christ, who gave himself for our sins.",
          ),
          para("To him be the glory for ever and ever."),
        ],
      }),
    },
    {
      ...base("t-vert", 1000, 400, 120, 360, 1),
      type: "text",
      ...body({ text: "Vertical", vertical: "vert", fontSize: 36 }),
    },
  ],
  shapes: [
    {
      ...base("chev", 80, 80, 360, 200, 1),
      type: "shape",
      shape: "path",
      path: "M0 0 L260 0 L360 100 L260 200 L0 200 L100 100 Z",
      fill: "#2b6cb0",
      fillType: "gradient",
      fillGradient: {
        type: "linear",
        angle: 90,
        stops: [
          { color: "#2b6cb0", position: 0 },
          { color: "#63b3ed", position: 100 },
        ],
      },
      stroke: "#1a365d",
      strokeWidth: 4,
      radius: 0,
      text: body({ text: "Chevron", align: "center", vAlign: "middle", color: "#ffffff" }),
    } satisfies ShapeElement,
    {
      ...base("open", 500, 80, 400, 200, 2),
      type: "shape",
      shape: "path",
      path: "M0 180 C100 0 300 0 400 180",
      fill: "none",
      stroke: "#c53030",
      strokeWidth: 8,
      radius: 0,
      lineCap: "round",
      head: { type: "triangle", w: "med", len: "med" },
      tail: { type: "stealth", w: "lg", len: "lg" },
    } satisfies ShapeElement,
    {
      ...base("dashed", 80, 360, 800, 40, 3),
      type: "shape",
      shape: "line",
      fill: "none",
      stroke: "#222222",
      strokeWidth: 6,
      radius: 0,
      dash: "dash",
      head: { type: "oval", w: "med", len: "med" },
      tail: { type: "diamond", w: "med", len: "med" },
    } satisfies ShapeElement,
    {
      ...base("photo", 960, 400, 360, 300, 4),
      type: "shape",
      shape: "ellipse",
      fill: "#cccccc",
      stroke: "#222222",
      strokeWidth: 4,
      radius: 0,
      imageFill: { src: PIXEL, fit: "cover" },
    } satisfies ShapeElement,
  ],
  table: [
    {
      ...base("tbl", 80, 80, 1200, 400, 1),
      type: "table",
      cols: [400, 400, 400],
      rows: [80, 80, 80, 80],
      style: { firstRow: true, bandRows: true },
      cells: [
        [cell("Header spanning two", "#2b6cb0", { cols: 2 }), null, cell("Third", "#2b6cb0")],
        [cell("a1", "#ebf4ff"), cell("a2", "#ebf4ff"), cell("a3", "#ebf4ff")],
        [
          cell("b1"),
          cell("b2 has a much longer cell text that should push this row taller than its minimum"),
          cell("b3"),
        ],
        [cell("c1", "#ebf4ff"), cell("c2", "#ebf4ff"), cell("c3", "#ebf4ff")],
      ],
    },
  ],
  charts: [
    chart("c-col", 40, 40, "column"),
    chart("c-stack", 640, 40, "bar", "stacked"),
    chart("c-pie", 1240, 40, "pie"),
    chart("c-dough", 40, 460, "doughnut"),
    chart("c-line", 640, 460, "line"),
    {
      ...chart("c-scatter", 1240, 460, "scatter"),
      series: [{ name: "Dots", values: [2, 5, 3, 8], x: [1, 2, 3, 4], color: "#2b6cb0" }],
    },
  ],
  media: [
    {
      ...base("prev", 80, 80, 500, 300, 1),
      type: "preview",
      src: PIXEL,
      what: "equation",
    },
    {
      ...base("aud", 700, 80, 80, 80, 2),
      type: "audio",
      path: "deck-media/aaaaaaaaaaaaaaaa.mp3",
      autoplay: true,
      loop: true,
      visible: true,
    },
    {
      ...base("aud-hidden", 800, 80, 80, 80, 2),
      type: "audio",
      path: "deck-media/bbbbbbbbbbbbbbbb.mp3",
    },
    {
      ...base("vid", 700, 200, 400, 240, 3),
      type: "video",
      path: "deck-media/cccccccccccccccc.mp4",
      fit: "cover",
      loop: false,
      mute: true,
    },
  ],
}

const plain = (id: string, elements: SlideElement[], extra: Partial<Slide> = {}): Slide => ({
  id,
  background: { type: "solid", color: "#ffffff", gradient: null, image: null },
  elements,
  ...extra,
})

export const FIXTURE_DECK: Presentation = {
  id: "render-fixture",
  title: "Render fixture",
  size: { w: 1920, h: 1080 },
  createdAt: 0,
  updatedAt: 0,
  version: 2,
  master: {
    background: { type: "solid", color: "#ffffff", gradient: null, image: null },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  },
  slides: [
    plain("fx-text", FIXTURE_ELEMENTS.text!),
    plain("fx-shapes", FIXTURE_ELEMENTS.shapes!),
    plain("fx-table", FIXTURE_ELEMENTS.table!),
    plain("fx-charts", FIXTURE_ELEMENTS.charts!),
    plain("fx-media", FIXTURE_ELEMENTS.media!),
  ],
}
