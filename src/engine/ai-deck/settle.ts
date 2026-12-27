/**
 * Makes room for long titles on a deck Hark built. The layouts give a title a
 * box for two lines or so, so a longer one would run out of it. Here a title that needs more height takes it: upward first when it sits on the
 * text below it, then downward, moving what's under it down to match.
 * `fit.ts` then splits any body text that no longer fits.
 *
 * It works the other way too. A short title that sits on the words under it
 * lends them the height it doesn't use, so a subtitle or a list beside a
 * picture gets more lines before anything has to move to a new slide.
 */
import type { Slide, SlideElement, TextElement } from "@/types/presentation"
import { SLIDE_H } from "@/types/presentation"
import { naturalSize, type Measurer } from "./measure"

/** How close to the top or bottom edge text may grow. */
const EDGE = 60
/** The least a box under a title keeps, so it still holds a line. */
const LEAST = 100

const across = (a: SlideElement, b: SlideElement) => a.x < b.x + b.w && b.x < a.x + a.w

/** Gives a slide's title the height its words need. */
export function settleSlide(slide: Slide, m: Measurer): Slide {
  const title = slide.elements.find(
    (el): el is TextElement => el.type === "text" && el.role === "title" && !el.hidden,
  )
  if (!title) return slide
  const extra = Math.ceil(naturalSize(m, title).h - title.h)
  const under = (el: SlideElement) =>
    el.id !== title.id && !el.hidden && el.y >= title.y + title.h - 1 && across(el, title)
  const settled = extra > 0 ? grow(slide, title, extra, under) : slide
  return room(settled, title, extra < 0 && title.vAlign === "bottom" ? -extra : 0, under, m)
}

/** The title takes `extra` more height, from above when it sits on the words below, then from what's under it. */
function grow(
  slide: Slide,
  title: TextElement,
  extra: number,
  under: (el: SlideElement) => boolean,
): Slide {
  let { y, h } = title
  if (title.vAlign === "bottom") {
    const up = Math.min(extra, Math.max(0, y - EDGE))
    y -= up
    h += up
    extra -= up
  }
  const elements = slide.elements.map((el) => {
    if (el.id === title.id) return { ...el, y, h: h + extra }
    if (extra <= 0 || !under(el)) return el
    // Text and objects under the title move down and give up the same height.
    // Rules and bars only move.
    const moved = Math.min(el.y + extra, SLIDE_H - LEAST)
    const shrinks = el.type !== "shape" || el.text !== undefined
    return shrinks
      ? { ...el, y: moved, h: Math.max(LEAST, el.h - (moved - el.y)) }
      : { ...el, y: moved }
  })
  return { ...slide, elements }
}

/**
 * The one box of words under the title gets what room there is: `spare` from
 * the title above it, then down to the bottom edge.
 */
function room(
  slide: Slide,
  title: TextElement,
  spare: number,
  under: (el: SlideElement) => boolean,
  m: Measurer,
): Slide {
  const placed = slide.elements.find((el) => el.id === title.id) as TextElement
  const below = slide.elements.filter(under)
  const words = below.filter((el): el is TextElement => el.type === "text")
  const t = words[0]
  if (!t || words.length > 1) return slide
  const need = Math.ceil(naturalSize(m, t).h)
  if (need <= t.h) return slide

  const up = Math.min(need - t.h, spare)
  const last = !slide.elements.some(
    (el) => el !== t && !el.hidden && el.y >= t.y + t.h - 1 && across(el, t),
  )
  const down = last ? Math.max(0, Math.min(need - t.h - up, SLIDE_H - EDGE - (t.y + t.h))) : 0
  const h = t.h + up + down
  const elements = slide.elements.map((el) => {
    if (el.id === title.id) return { ...el, h: placed.h - up }
    if (el.id === t.id) return { ...t, y: t.y - up, h }
    return below.includes(el) ? { ...el, y: el.y - up } : el
  })
  return { ...slide, elements }
}
