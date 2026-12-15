import {
  colourLuminance,
  contrastRatio,
  judgeReadability,
  luminance,
  parseColour,
  verdict,
  type PixelImage,
  type Readability,
  type TextArea,
} from "./readability"
import { fillRoles, type SummaryFill } from "./summary-theme"
import type { SlideElement, SlideMaster } from "@/types"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"

export const SHADE_ID = "sum-shade"
const SHADE_STEP = 0.2
const SHADE_MAX = 0.8

/** A full-slide black rectangle the master draws behind the words. */
const isShade = (e: SlideElement): boolean =>
  e.type === "shape" &&
  e.shape === "rect" &&
  !e.hidden &&
  e.w >= SLIDE_W * 0.9 &&
  e.h >= SLIDE_H * 0.9 &&
  colourLuminance(e.fill) < 0.02

/** How much black the master lays over its background, 0 to 1. */
export function shadeOf(master: SlideMaster): number {
  let clear = 1
  for (const e of master.elements) if (isShade(e)) clear *= 1 - e.opacity
  return 1 - clear
}

/** Lay a black shade over the background, or make the one there darker. */
export function darkenSummary(master: SlideMaster): SlideMaster {
  const own = master.elements.find((e) => e.id === SHADE_ID)
  if (own) {
    return {
      ...master,
      elements: master.elements.map((e) =>
        e.id === SHADE_ID
          ? {
              ...e,
              hidden: false,
              opacity: Math.min(SHADE_MAX, Math.round((e.opacity + SHADE_STEP) * 100) / 100),
            }
          : e,
      ),
    }
  }
  const low = Math.min(0, ...master.elements.map((e) => e.zIndex))
  const shade: SlideElement = {
    id: SHADE_ID,
    type: "shape",
    shape: "rect",
    name: "Shade",
    x: 0,
    y: 0,
    w: SLIDE_W,
    h: SLIDE_H,
    rotation: 0,
    opacity: SHADE_STEP + (shadeOf(master) > 0 ? 0 : 0.1),
    zIndex: low - 1,
    fill: "#000000",
    stroke: "transparent",
    strokeWidth: 0,
    radius: 0,
    locked: true,
  }
  return { ...master, elements: [shade, ...master.elements] }
}

/** Whether the background is a picture, so the check needs its pixels. */
export const hasPhoto = (master: SlideMaster): boolean => master.background.type === "image"

/** The colours behind the words when the background is a solid or a gradient. Null for a picture or a video. */
function backdrop(master: SlideMaster): string[] | null {
  const bg = master.background
  if (bg.type === "image" || bg.type === "video") return null
  if (bg.type === "none") return ["#000000"]
  if (bg.type === "gradient" && bg.gradient?.stops.length)
    return bg.gradient.stops.map((s) => s.color)
  return [bg.color]
}

function areasOf(master: SlideMaster, fill: SummaryFill): TextArea[] {
  return fillRoles(master, "r", fill)
    .filter((e) => e.role !== "summaryNumber")
    .map((e) => ({
      rect: { x: e.x, y: e.y, width: e.w, height: e.h },
      colour: e.color,
    }))
}

const shaded = (colour: string, shade: number): number => {
  const [r, g, b] = parseColour(colour)
  const k = 1 - shade
  return luminance(r * k, g * k, b * k)
}

/**
 * How readable the point and the title are over the master's background and
 * shade. A solid or gradient is read from its colours, the worst stop. A
 * picture is read from `photo`, a small copy of it. Null when it can't be
 * judged: a video, or a picture that has not loaded.
 */
export function judgeSummary(
  master: SlideMaster,
  fill: SummaryFill,
  photo?: PixelImage | null,
): Readability | null {
  const shade = shadeOf(master)
  const colours = backdrop(master)
  const areas = areasOf(master, fill)
  if (colours) {
    let worst = 21
    for (const a of areas) {
      const text = colourLuminance(a.colour)
      for (const c of colours) worst = Math.min(worst, contrastRatio(text, shaded(c, shade)))
    }
    return verdict(worst)
  }
  if (!photo || master.background.type !== "image") return null
  const k = photo.width / SLIDE_W
  const data = Array.from(photo.data, (v, i) => (i % 4 === 3 ? v : v * (1 - shade)))
  return judgeReadability(
    { data, width: photo.width, height: photo.height },
    areas.map((a) => ({
      colour: a.colour,
      rect: {
        x: a.rect.x * k,
        y: a.rect.y * k,
        width: a.rect.width * k,
        height: a.rect.height * k,
      },
    })),
  )
}

/** The three samples a theme is judged on: a long point is the hardest, with the most text. */
export const READ_SAMPLES = ["short", "long", "first"] as const
