/**
 * Fixes to the generated kit files, measured against each kit's art.
 *
 * The designer's dump left room for words where the art has birds, a sun or
 * torn paper. Long words grew into that room and ran over the picture. The
 * kit files are generated and the dump is gone, so the fixes live here.
 */
import type { Box, Frame, Kit, KitId } from "./types"

interface FrameFix {
  /** Where the words may grow, in place of the dump's calm area. */
  calm?: Box
  /** The right edge no text box may pass. */
  right?: number
}

/** Linocut's wave art: the birds start at y 580 and the sun at y 650 across the text column. */
const ABOVE_WAVES: FrameFix = { calm: { x: 0, y: 0, w: 1920, h: 560 } }

/** Linocut's moon corner: its rays and stars reach down to y 230 at the left of the text column. */
const BELOW_MOON: FrameFix = { calm: { x: 440, y: 250, w: 1120, h: 750 } }

/** Collage's torn paper reaches down to y 382 over the text column. */
const BELOW_PAPER: FrameFix = { calm: { x: 0, y: 400, w: 1920, h: 560 } }

const FIXES: Partial<Record<KitId, Record<string, FrameFix>>> = {
  linocut: {
    point: { calm: { x: 136, y: 176, w: 1630, h: 384 } },
    "scripture.3": ABOVE_WAVES,
    "scripture.4": ABOVE_WAVES,
    "scripture.5": ABOVE_WAVES,
    "scripture.6": ABOVE_WAVES,
    "point-sub.3": ABOVE_WAVES,
    "point-sub.4": ABOVE_WAVES,
    "statement.2": ABOVE_WAVES,
    "point.2": ABOVE_WAVES,
    "point-sub.2": BELOW_MOON,
    "scripture.2": BELOW_MOON,
    "scripture.7": BELOW_MOON,
  },
  collage: {
    "scripture.2": BELOW_PAPER,
    "point-sub.3": BELOW_PAPER,
    "point-sub.4": BELOW_PAPER,
    // Flipped, the leaves come in from x 1614 beside the explanation.
    "point-sub.2": { right: 1590 },
  },
}

function fixFrame(frame: Frame, fix: FrameFix): Frame {
  const layers = frame.layers.map((l) =>
    l.type === "text" && fix.right !== undefined && l.box.x + l.box.w > fix.right
      ? { ...l, box: { ...l.box, w: fix.right - l.box.x } }
      : l,
  )
  return { ...frame, layers, calm: fix.calm ?? frame.calm }
}

export function withArtFixes(kit: Kit): Kit {
  const fixes = FIXES[kit.id]
  if (!fixes) return kit
  return { ...kit, frames: kit.frames.map((f) => (fixes[f.id] ? fixFrame(f, fixes[f.id]!) : f)) }
}
