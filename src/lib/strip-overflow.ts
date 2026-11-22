/** A stretch along the strip's scroll axis, in pixels. */
export interface Span {
  start: number
  end: number
}

/** How many tiles sit off each end of the strip's view. */
export interface Hidden {
  before: number
  after: number
}

export const NONE_HIDDEN: Hidden = { before: 0, after: 0 }

// A tile a pixel or two over the edge still counts as in view.
const SLACK = 2

/**
 * Count the tiles that are not wholly in view on each side. A tile cut by the
 * edge counts, since the operator has to scroll to read it.
 */
export function hiddenTiles(view: Span, tiles: Span[]): Hidden {
  let before = 0
  let after = 0
  for (const t of tiles) {
    if (t.start < view.start - SLACK) before++
    else if (t.end > view.end + SLACK) after++
  }
  return { before, after }
}
