/**
 * The twelve layouts as boxes on the 1920x1080 slide. A box says where, how big
 * the type starts, and which look colour and font it takes. Sizes start at or
 * above the readable floor (title 88, body 64), and every box sits inside the
 * slide with a margin, so the builder can't put anything off the edge.
 */
import type { ElementRole } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import type { Layout, Slot } from "./look-plan"

export const MARGIN = 120
/** Smallest sizes, px. The words are split over more slides before they go under these. */
export const TITLE_FLOOR = 88
export const BODY_FLOOR = 64

export interface Box {
  slot: Slot
  x: number
  y: number
  w: number
  h: number
  role: ElementRole
  /** Starting font size, px. Never below the floor for its role. */
  size: number
  weight: number
  align: "left" | "center" | "right"
  vAlign: "top" | "middle" | "bottom"
  font: "heading" | "body"
  colour: "text" | "muted" | "accent"
  italic?: boolean
  /** Bullet markers on the paragraphs. */
  list?: boolean
}

/** A plain rectangle behind or beside the text. */
export interface Decor {
  x: number
  y: number
  w: number
  h: number
  /** `accent`, or the look's background at some opacity for a band over a photo. */
  fill: "accent" | "background"
  opacity: number
}

export interface LayoutSpec {
  boxes: Box[]
  decor: Decor[]
}

const CONTENT_W = SLIDE_W - 2 * MARGIN
const TITLE_TOP = 80
const TITLE_H = 168
const BODY_TOP = 288
const BODY_H = SLIDE_H - BODY_TOP - 80

const title = (over: Partial<Box> = {}): Box => ({
  slot: "title",
  x: MARGIN,
  y: TITLE_TOP,
  w: CONTENT_W,
  h: TITLE_H,
  role: "title",
  size: TITLE_FLOOR,
  weight: 700,
  align: "left",
  vAlign: "middle",
  font: "heading",
  colour: "text",
  ...over,
})

const body = (over: Partial<Box> = {}): Box => ({
  slot: "body",
  x: MARGIN,
  y: BODY_TOP,
  w: CONTENT_W,
  h: BODY_H,
  role: "body",
  size: BODY_FLOOR,
  weight: 400,
  align: "left",
  vAlign: "top",
  font: "body",
  colour: "text",
  list: true,
  ...over,
})

const HALF = (CONTENT_W - 60) / 2
const SIDE = 780

/** What a layout looks like on the slide. A title or section slide with a picture uses `besideSpec` or the photo backdrop instead. */
export function layoutSpec(layout: Layout, caption = true): LayoutSpec {
  switch (layout) {
    case "title":
      return {
        boxes: [
          title({
            x: 160,
            y: 300,
            w: SLIDE_W - 320,
            h: 260,
            size: 112,
            align: "center",
            vAlign: "bottom",
          }),
          body({
            slot: "body",
            x: 160,
            y: 660,
            w: SLIDE_W - 320,
            h: 260,
            role: "subtitle",
            align: "center",
            colour: "muted",
            list: false,
          }),
        ],
        decor: [{ x: (SLIDE_W - 160) / 2, y: 588, w: 160, h: 8, fill: "accent", opacity: 1 }],
      }
    case "section":
      return {
        boxes: [
          title({
            x: MARGIN + 70,
            y: 340,
            w: SLIDE_W - 2 * MARGIN - 70,
            h: 400,
            size: 120,
            vAlign: "middle",
          }),
        ],
        decor: [{ x: MARGIN, y: 360, w: 16, h: 360, fill: "accent", opacity: 1 }],
      }
    case "statement":
      return {
        boxes: [
          body({
            x: 160,
            y: 160,
            w: SLIDE_W - 320,
            h: SLIDE_H - 320,
            size: 96,
            weight: 600,
            align: "center",
            vAlign: "middle",
            font: "heading",
            list: false,
          }),
        ],
        decor: [],
      }
    case "bullets":
      return { boxes: [title(), body()], decor: [] }
    case "two-columns":
      return {
        boxes: [
          title(),
          body({ w: HALF }),
          body({ slot: "second", x: MARGIN + HALF + 60, w: HALF }),
        ],
        decor: [],
      }
    case "picture-left":
      return {
        boxes: [
          pictureBox(0, 0, SLIDE_W / 2, SLIDE_H),
          title({ x: SLIDE_W / 2 + 60, y: 120, w: SIDE, h: 300, vAlign: "bottom" }),
          body({ x: SLIDE_W / 2 + 60, y: 460, w: SIDE, h: SLIDE_H - 460 - 80 }),
        ],
        decor: [],
      }
    case "picture-right":
      return {
        boxes: [
          pictureBox(SLIDE_W / 2, 0, SLIDE_W / 2, SLIDE_H),
          title({ x: MARGIN, y: 120, w: SIDE, h: 300, vAlign: "bottom" }),
          body({ x: MARGIN, y: 460, w: SIDE, h: SLIDE_H - 460 - 80 }),
        ],
        decor: [],
      }
    case "full-picture":
      return {
        boxes: [
          pictureBox(0, 0, SLIDE_W, SLIDE_H),
          ...(caption
            ? [
                body({
                  x: MARGIN,
                  y: 868,
                  w: CONTENT_W,
                  h: 164,
                  role: "caption",
                  align: "center",
                  vAlign: "middle",
                  list: false,
                }),
              ]
            : []),
        ],
        decor: caption
          ? [{ x: 0, y: 840, w: SLIDE_W, h: SLIDE_H - 840, fill: "background", opacity: 0.8 }]
          : [],
      }
    case "quote":
      return {
        boxes: [
          body({
            x: 200,
            y: 180,
            w: SLIDE_W - 400,
            h: 560,
            size: 80,
            align: "center",
            vAlign: "middle",
            font: "heading",
            italic: true,
            list: false,
          }),
          body({
            slot: "second",
            x: 200,
            y: 800,
            w: SLIDE_W - 400,
            h: 120,
            role: "caption",
            size: 56,
            align: "center",
            vAlign: "top",
            colour: "muted",
            list: false,
          }),
        ],
        decor: [{ x: (SLIDE_W - 160) / 2, y: 756, w: 160, h: 6, fill: "accent", opacity: 1 }],
      }
    case "verse":
      return {
        boxes: [
          body({
            x: 200,
            y: 140,
            w: SLIDE_W - 400,
            h: 640,
            size: 80,
            align: "center",
            vAlign: "middle",
            font: "heading",
            list: false,
          }),
          body({
            slot: "second",
            x: 200,
            y: 840,
            w: SLIDE_W - 400,
            h: 110,
            role: "caption",
            size: 64,
            weight: 600,
            align: "center",
            vAlign: "top",
            colour: "accent",
            list: false,
          }),
        ],
        decor: [],
      }
    case "table":
      return {
        boxes: [title(), tableBox("table")],
        decor: [],
      }
    case "chart":
      return {
        boxes: [title(), tableBox("chart")],
        decor: [],
      }
  }
}

/**
 * A title or section slide whose picture sits beside the words, for a look
 * whose backdrop isn't a photo. The words keep their opener styling: a large
 * title, the accent, and a subtitle that isn't a list.
 */
export function besideSpec(layout: "title" | "section"): LayoutSpec {
  const picture = pictureBox(SLIDE_W / 2, 0, SLIDE_W / 2, SLIDE_H)
  if (layout === "section") {
    return {
      boxes: [
        picture,
        title({ x: MARGIN + 70, y: 340, w: SIDE - 70, h: 400, size: 104, vAlign: "middle" }),
      ],
      decor: [{ x: MARGIN, y: 360, w: 16, h: 360, fill: "accent", opacity: 1 }],
    }
  }
  return {
    boxes: [
      picture,
      title({ x: MARGIN, y: 120, w: SIDE, h: 420, size: 96, vAlign: "bottom" }),
      body({
        x: MARGIN,
        y: 612,
        w: SIDE,
        h: SLIDE_H - 612 - 80,
        role: "subtitle",
        colour: "muted",
        list: false,
      }),
    ],
    decor: [{ x: MARGIN, y: 572, w: 160, h: 8, fill: "accent", opacity: 1 }],
  }
}

/** The box a picture fills. It carries no text, so the type fields are inert. */
function pictureBox(x: number, y: number, w: number, h: number): Box {
  return {
    slot: "picture",
    x,
    y,
    w,
    h,
    role: "decor",
    size: BODY_FLOOR,
    weight: 400,
    align: "left",
    vAlign: "top",
    font: "body",
    colour: "text",
  }
}

function tableBox(slot: "table" | "chart"): Box {
  return { ...pictureBox(MARGIN, BODY_TOP, CONTENT_W, BODY_H), slot, role: "body" }
}

/** The full-bleed picture on a title or section slide when the look's backdrop is a photo. */
export const PHOTO_BOX = pictureBox(0, 0, SLIDE_W, SLIDE_H)

/** The dark overlay over a photo backdrop, so text on it still reads. */
export const PHOTO_OVERLAY: Decor = {
  x: 0,
  y: 0,
  w: SLIDE_W,
  h: SLIDE_H,
  fill: "background",
  opacity: 0.78,
}
