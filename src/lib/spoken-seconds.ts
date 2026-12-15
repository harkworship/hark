/** A silence longer than this counts as this long, so a break in the service is not speech. */
export const MAX_GAP_MS = 30_000

/**
 * How many seconds of speaking a list of transcript segments covers, from the
 * times they arrived. Segments carry no length, so this adds up the gaps
 * between them, each at most `MAX_GAP_MS`. Hark Cloud counts these seconds
 * against the free minutes, and a guess that runs low never costs the operator.
 * Anything spoken is at least a second.
 */
export function spokenSeconds(arrivals: readonly number[]): number {
  if (arrivals.length === 0) return 0
  let ms = 0
  for (let i = 1; i < arrivals.length; i++) {
    ms += Math.min(Math.max(arrivals[i]! - arrivals[i - 1]!, 0), MAX_GAP_MS)
  }
  return Math.max(1, Math.round(ms / 1000))
}
