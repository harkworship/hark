/** Split a `#RRGGBB` or `#RRGGBBAA` color into a hex + 0–100 opacity. */
export function parseColorOpacity(color: string): { hex: string; opacity: number } {
  if (color.length === 9 && color.startsWith("#")) {
    const alpha = parseInt(color.slice(7, 9), 16) / 255
    return { hex: color.slice(0, 7), opacity: Math.round(alpha * 100) }
  }
  if (color.length === 7 && color.startsWith("#")) {
    return { hex: color, opacity: 100 }
  }
  return { hex: color || "#ffffff", opacity: 100 }
}

/** Build a `#RRGGBB(AA)` color from a hex + 0–100 opacity. */
export function buildColorWithOpacity(hex: string, opacity: number): string {
  if (opacity >= 100) return hex
  const alphaHex = Math.round((opacity / 100) * 255)
    .toString(16)
    .padStart(2, "0")
  return `${hex}${alphaHex}`
}
