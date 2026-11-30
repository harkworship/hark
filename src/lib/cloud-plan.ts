/** "Free plan, 42 minutes left this month". The minutes are left out until Hark Cloud has said. */
export function planLine(minutesLeft: number | null): string {
  if (minutesLeft === null) return "Free plan"
  return `Free plan, ${minutesLeft} ${minutesLeft === 1 ? "minute" : "minutes"} left this month`
}
