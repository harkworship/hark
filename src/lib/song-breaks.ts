/** Where a hymn's words break: a line into rows, and a section into slides. */
import { breakCost, cheapestCuts, UNEVEN } from "./passage-reflow"

/** Small words that belong with the words after them. */
const LEANS =
  /^\W*(an?|the|my|thy|his|her|our|your|their|its|o|and|but|n?or|for|of|to|in|on|at|by|with|from|as|that|than|when|while|till|if|so|i|s?he|we|they|thou|who|which|is|are|was|were|shall|will|how)$/i

/** What {@link breakCost} asks for a break in the middle of a phrase. */
const MID_PHRASE = breakCost("")

/** What a break saves by moving from the middle of a phrase to a comma. */
export const WHOLE_PHRASE = MID_PHRASE - breakCost(",")

/**
 * The best cuts of a row of words or lines into the fewest runs that fit, or
 * one more where that saves over `spare`. The runs stay close in size and end
 * where a break costs least. The run ends, from 0 to the last. One that runs
 * over by itself gets its own run.
 */
export function fewestCuts(
  things: string[],
  sizeOf: (thing: string) => number,
  fits: (from: number, to: number, size: number) => boolean,
  { costAfter = breakCost, alone = 0, spare = Infinity } = {},
): number[] {
  const n = things.length
  // How far along each one starts, so a run's size is one sum.
  const at = [0]
  for (const thing of things) at.push(at[at.length - 1]! + sizeOf(thing))
  // The furthest a run can go from each. More never fits where less doesn't,
  // so this asks about twice for each.
  const reach: number[] = []
  let most = 0
  for (let from = 0; from < n; from++) {
    let to = Math.max(from + 1, reach[from - 1] ?? 0)
    while (to < n && fits(from, to + 1, at[to + 1]! - at[from]!)) to++
    reach.push(to)
    most = Math.max(most, to - from)
  }
  let runs = 0
  for (let from = 0; from < n; from = reach[from]!) runs++
  const into = (count: number) => {
    const even = at[n]! / count
    const cost = (from: number, to: number) => {
      if (to > reach[from]!) return Infinity
      const off = (at[to]! - at[from]! - even) / even
      const end = to < n ? costAfter(things[to - 1]!) : 0
      const lone = to - from === 1 && (to === n || end >= MID_PHRASE) ? alone : 0
      // On a tie the earlier run takes the extra one.
      return UNEVEN * off * off + end + lone - to * 1e-6
    }
    const cuts = cheapestCuts(n, count, most, cost)
    return { cuts, cost: cuts.slice(1).reduce((sum, to, i) => sum + cost(cuts[i]!, to), 0) }
  }
  const best = into(runs)
  if (spare === Infinity || runs === n) return best.cuts
  const more = into(runs + 1)
  return best.cost - more.cost > spare ? more.cuts : best.cuts
}

/**
 * One line of a hymn on as many rows as `rows`, broken where a singer would
 * pause: after a comma or a clause where that leaves the rows close in length,
 * never after "the" when it can help it, and with no word on its own row
 * unless it is a phrase itself: "Saints, / before the altar bending".
 */
export function phraseRows(
  line: string,
  rows: string[],
  maxWidth: number,
  width: (text: string) => number,
): string[] {
  const words = line.split(" ")
  const space = width(" ")
  const cuts = fewestCuts(
    words,
    (word) => width(word) + space,
    (_from, _to, size) => size - space <= maxWidth,
    { costAfter: (word) => breakCost(word) + (LEANS.test(word) ? 2 : 0), alone: 4 },
  )
  const out = cuts.slice(1).map((to, i) => words.slice(cuts[i], to).join(" "))
  // Words measured one by one can be a hair off the row they make.
  return out.length === rows.length && out.every((row) => width(row) <= maxWidth) ? out : rows
}
