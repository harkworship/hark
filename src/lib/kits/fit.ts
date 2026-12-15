/**
 * Floors and natural breaks for the kit layouts. A text shrinks in 4 px steps
 * down to its floor. If it still does not fit, it splits onto another slide
 * at the best break near the middle.
 */
import type { SlotName } from "./types"
import type { Marked } from "./meter"
import { sliceMarked } from "./meter"

/** Smallest sizes, px: verse and lyric 64, point and heading 80, labels and references 36. */
export const FLOORS: Record<SlotName, number> = {
  lockup: 120,
  verse: 64,
  lyric: 64,
  title: 80,
  heading: 80,
  what: 80,
  line: 64,
  when: 64,
  where: 64,
  sub: 36,
  kicker: 36,
  reference: 36,
  label: 36,
}

export const SHRINK_STEP = 4

/** A slot's floor. A design that starts below it keeps its own size. */
export const floorFor = (slot: SlotName, start: number): number => Math.min(start, FLOORS[slot])

/** Slots whose words are long enough to split. The others repeat on each slide. */
export const SPLITTABLE: readonly SlotName[] = [
  "verse",
  "lyric",
  "line",
  "title",
  "heading",
  "what",
  "when",
  "where",
  "sub",
]

type Rank = 1 | 2 | 3 | 4 | 5 | 6

interface Break {
  /** Cut before this character index. */
  at: number
  rank: Rank
}

/** Where a text can break, best first by rank: line, sentence, semicolon, colon, comma, word. */
export function breaks(text: string): Break[] {
  const out: Break[] = []
  const re = /\s+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index === 0 || m.index + m[0].length >= text.length) continue
    const before = text[m.index - 1]
    let rank: Rank = 1
    if (m[0].includes("\n")) rank = 6
    else if (/[.?!…]["”’)]?$/.test(text.slice(Math.max(0, m.index - 2), m.index))) rank = 5
    else if (before === ";") rank = 4
    else if (before === ":") rank = 3
    else if (before === "," || before === "—" || before === "–") rank = 2
    out.push({ at: m.index, rank })
  }
  return out
}

/**
 * Cut `m` once, near `target` (0 to 1) of the way through. A better break wins
 * over a closer one inside the middle band, and the nearest word wins when the
 * band has nothing natural.
 */
export function cutOnce(m: Marked, target = 0.5): [Marked, Marked] | null {
  const all = breaks(m.text)
  if (!all.length) return null
  const len = m.text.length
  const dist = (b: Break) => Math.abs(b.at / len - target)
  const pick = (lo: number, hi: number): Break | null => {
    const inBand = all.filter((b) => b.at / len >= lo && b.at / len <= hi)
    if (!inBand.length) return null
    return inBand.reduce((best, b) =>
      b.rank > best.rank || (b.rank === best.rank && dist(b) < dist(best)) ? b : best,
    )
  }
  const chosen =
    pick(target - 0.2, target + 0.2) ??
    pick(target - 0.35, target + 0.35) ??
    all.reduce((best, b) => (dist(b) < dist(best) ? b : best))
  return [sliceMarked(m, 0, chosen.at), sliceMarked(m, chosen.at, len)]
}
