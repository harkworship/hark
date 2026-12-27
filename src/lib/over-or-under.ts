/**
 * The tile over or under `row`: the last one on that line that starts no
 * further right, or the first one there. Read from where the tiles are, since
 * a grid can hold cells that aren't rows, such as the card of a deck being built.
 */
export function overOrUnder(rows: HTMLElement[], row: HTMLElement, by: 1 | -1): HTMLElement {
  const past = rows.filter((r) => (r.offsetTop - row.offsetTop) * by > 0)
  const top = past.at(by === 1 ? 0 : -1)?.offsetTop
  const line = past.filter((r) => r.offsetTop === top)
  return line.filter((r) => r.offsetLeft <= row.offsetLeft).at(-1) ?? line[0] ?? row
}
