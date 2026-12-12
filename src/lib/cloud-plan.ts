const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function read(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? null : at
}

/** "Fri 1 Jan 2027" in the computer's time zone, or null when the server sent no date. */
export function longDate(iso: string | null | undefined): string | null {
  const at = read(iso)
  if (!at) return null
  return `${DAYS[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()}`
}

/** "1 Jan", for the short badge and the invite line. */
export function shortDate(iso: string | null | undefined): string | null {
  const at = read(iso)
  if (!at) return null
  return `${at.getDate()} ${MONTHS[at.getMonth()]}`
}

/** "09:12" in the computer's time zone. */
export function clockTime(iso: string | null | undefined): string | null {
  const at = read(iso)
  if (!at) return null
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`
}

/** "35m", "1h" or "10h 20m". */
export function hoursAndMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  const h = Math.floor(m / 60)
  const rest = m % 60
  if (h === 0) return `${rest}m`
  return rest === 0 ? `${h}h` : `${h}h ${rest}m`
}
