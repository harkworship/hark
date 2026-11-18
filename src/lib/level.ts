/** How many of a meter's bars to light. RMS of 0.25 fills it, and the curve lifts quiet speech. */
export function litBars(rms: number, bars: number): number {
  return Math.round(Math.pow(Math.min(rms / 0.25, 1), 0.4) * bars)
}
