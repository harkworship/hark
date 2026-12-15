import type { PresentationTheme, SlideMaster, SummaryRoles, TextElement } from "@/types"

function master(background: SlideMaster["background"]): SlideMaster {
  return { background, elements: [], textDefaults: {}, shapeDefaults: {} }
}

/**
 * Built-in presentation themes. They only set backgrounds. Users add overlay
 * elements and logos by editing the master and saving it again. They always
 * show in the theme selector and are never persisted.
 */
export const BUILTIN_PRESENTATION_THEMES: PresentationTheme[] = [
  {
    id: "builtin-pres-black",
    name: "Black",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({ type: "solid", color: "#000000", gradient: null, image: null }),
  },
  {
    id: "builtin-pres-white",
    name: "White",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({ type: "solid", color: "#ffffff", gradient: null, image: null }),
  },
  {
    id: "builtin-pres-midnight",
    name: "Midnight",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({
      type: "gradient",
      color: "#0b1220",
      gradient: {
        type: "linear",
        angle: 135,
        stops: [
          { color: "#0f172a", position: 0 },
          { color: "#1e3a5f", position: 100 },
        ],
      },
      image: null,
    }),
  },
  {
    id: "builtin-pres-ember",
    name: "Ember",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({
      type: "gradient",
      color: "#1a1410",
      gradient: {
        type: "linear",
        angle: 120,
        stops: [
          { color: "#1c1917", position: 0 },
          { color: "#7c2d12", position: 100 },
        ],
      },
      image: null,
    }),
  },
]

type Box = { x: number; y: number; w: number; h: number }

interface RoleLook {
  box: Box
  fontFamily: string
  fontSize: number
  fontWeight?: number
  color: string
  align?: TextElement["align"]
  letterSpacing?: number
  opacity?: number
  zIndex?: number
  text: string
}

function roleText(
  id: string,
  role: "summaryPoint" | "summaryTitle" | "summaryNumber",
  look: RoleLook,
): TextElement {
  return {
    id,
    type: "text",
    role,
    name:
      role === "summaryPoint"
        ? "Point text"
        : role === "summaryTitle"
          ? "Sermon title"
          : "Point number",
    ...look.box,
    rotation: 0,
    opacity: look.opacity ?? 1,
    zIndex: look.zIndex ?? 2,
    text: look.text,
    fontFamily: look.fontFamily,
    fontSize: look.fontSize,
    fontWeight: look.fontWeight ?? 400,
    color: look.color,
    italic: false,
    underline: false,
    align: look.align ?? "left",
    vAlign: "middle",
    lineHeight: role === "summaryPoint" ? 1.25 : 1.1,
    letterSpacing: look.letterSpacing ?? 0,
    list: "none",
    shadow: null,
    outline: null,
  }
}

/**
 * A sermon summary master. The three role boxes are text elements with a summary
 * role, and each holds sample words the Studio shows. A slide fills them from
 * the point and the sermon title.
 */
export function summaryMaster(o: {
  background: SlideMaster["background"]
  roles: SummaryRoles
  point: RoleLook
  title: RoleLook
  number: RoleLook
  transition?: SlideMaster["transition"]
}): SlideMaster {
  return {
    background: o.background,
    elements: [
      roleText("sum-number", "summaryNumber", o.number),
      roleText("sum-point", "summaryPoint", o.point),
      roleText("sum-title", "summaryTitle", o.title),
    ],
    textDefaults: {},
    shapeDefaults: {},
    summary: o.roles,
    transition: o.transition ?? {
      type: "fade",
      durationMs: 500,
      easing: "ease-in-out",
      direction: "up",
    },
  }
}

const SAMPLE_POINT = "Love is something we receive before it is something we give."

function summaryTheme(id: string, name: string, master: SlideMaster): PresentationTheme {
  return {
    id,
    name,
    kind: "summary",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master,
  }
}

const SERIF = "Source Serif 4 Variable"
const SANS = "Inter Variable"

/**
 * Built-in sermon summary themes. Like the others they are never edited in
 * place: Edit in Studio saves a copy of your own.
 */
export const BUILTIN_SUMMARY_THEMES: PresentationTheme[] = [
  summaryTheme(
    "builtin-sum-quiet",
    "Quiet",
    summaryMaster({
      background: {
        type: "gradient",
        color: "#0b0d12",
        gradient: {
          type: "linear",
          angle: 180,
          stops: [
            { color: "#1b1f2a", position: 0 },
            { color: "#07080b", position: 100 },
          ],
        },
        image: null,
      },
      roles: { title: "off", number: "off" },
      point: {
        box: { x: 260, y: 240, w: 1400, h: 600 },
        fontFamily: "Instrument Serif",
        fontSize: 76,
        color: "#ffffff",
        align: "center",
        text: SAMPLE_POINT,
      },
      title: {
        box: { x: 260, y: 880, w: 1400, h: 44 },
        fontFamily: SANS,
        fontSize: 26,
        color: "#9aa0ad",
        align: "center",
        text: "Loved first",
      },
      number: {
        box: { x: 140, y: 140, w: 700, h: 800 },
        fontFamily: SANS,
        fontSize: 800,
        fontWeight: 700,
        color: "#ffffff",
        zIndex: 1,
        text: "2",
      },
    }),
  ),
  summaryTheme(
    "builtin-sum-notes",
    "Notes",
    summaryMaster({
      background: { type: "solid", color: "#f1e9d8", gradient: null, image: null },
      roles: { title: "top", number: "with-title", caps: true },
      point: {
        box: { x: 240, y: 280, w: 1300, h: 560 },
        fontFamily: SERIF,
        fontSize: 64,
        color: "#2a211a",
        text: SAMPLE_POINT,
      },
      title: {
        box: { x: 240, y: 190, w: 1440, h: 46 },
        fontFamily: SANS,
        fontSize: 26,
        fontWeight: 600,
        color: "#6b5c46",
        letterSpacing: 3,
        text: "Loved first",
      },
      number: {
        box: { x: 140, y: 140, w: 700, h: 800 },
        fontFamily: SANS,
        fontSize: 800,
        fontWeight: 700,
        color: "#2a211a",
        zIndex: 1,
        text: "2",
      },
    }),
  ),
  summaryTheme(
    "builtin-sum-headline",
    "Headline",
    summaryMaster({
      background: { type: "solid", color: "#0a0a0a", gradient: null, image: null },
      roles: { title: "bottom", number: "big" },
      transition: { type: "none", durationMs: 0, easing: "ease-in-out", direction: "up" },
      point: {
        box: { x: 640, y: 170, w: 1200, h: 640 },
        fontFamily: "Barlow Condensed",
        fontSize: 88,
        fontWeight: 700,
        color: "#ffffff",
        text: SAMPLE_POINT,
      },
      title: {
        box: { x: 640, y: 834, w: 1200, h: 46 },
        fontFamily: SANS,
        fontSize: 30,
        color: "#9a9a9a",
        text: "Loved first",
      },
      number: {
        box: { x: 110, y: 140, w: 760, h: 800 },
        fontFamily: "Barlow Condensed",
        fontSize: 800,
        fontWeight: 700,
        color: "#ffffff",
        zIndex: 1,
        text: "2",
      },
    }),
  ),
]

/** Every built-in theme, for presentations and for sermon summaries. */
export const ALL_BUILTIN_THEMES: PresentationTheme[] = [
  ...BUILTIN_PRESENTATION_THEMES,
  ...BUILTIN_SUMMARY_THEMES,
]
