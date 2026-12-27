/**
 * How big text comes out. The measurer that does the work draws with the slide
 * renderer, so it lives beside it, in components/presentation/measure-text.ts.
 */
import { DEFAULT_INSET, type TextBody, type TextElement } from "@/types/presentation"

export interface Size {
  w: number
  h: number
}

/** One block of text to lay out: `width` is the room for the words, inside the inset. */
export interface TextQuery {
  body: TextBody
  width: number
}

/**
 * Lays text out and says how big it came out. A word too long for the width
 * isn't broken, so `w` comes out wider than the width. Every query in one call
 * is measured in a single round of writes and then reads.
 */
export interface Measurer {
  text(queries: TextQuery[]): Size[]
  dispose?(): void
}

/** The size each text needs in a box `w` wide, its inset included. */
export function naturalSizes(m: Measurer, jobs: { body: TextBody; w: number }[]): Size[] {
  const insets = jobs.map((j) => j.body.inset ?? DEFAULT_INSET)
  const queries = jobs.map(({ body, w }, i) => ({
    body,
    width: Math.max(1, w - insets[i]!.l - insets[i]!.r),
  }))
  return m.text(queries).map((s, i) => ({
    w: s.w + insets[i]!.l + insets[i]!.r,
    h: s.h + insets[i]!.t + insets[i]!.b,
  }))
}

export const naturalSize = (m: Measurer, el: TextElement): Size =>
  naturalSizes(m, [{ body: el, w: el.w }])[0]!
