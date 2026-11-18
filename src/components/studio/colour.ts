/** Colour maths for the Studio colour picker. Hex in, hex out. */

export interface Hsv {
  h: number
  s: number
  v: number
}

/** A full #rrggbb from #rgb, #rrggbb or #rrggbbaa. Null if it isn't a hex colour. */
export function normalizeHex(input: string): string | null {
  const v = input.trim().replace(/^#/, "").toLowerCase()
  if (/^[0-9a-f]{3}$/.test(v)) return `#${[...v].map((c) => c + c).join("")}`
  if (/^[0-9a-f]{6}$/.test(v)) return `#${v}`
  if (/^[0-9a-f]{8}$/.test(v)) return `#${v.slice(0, 6)}`
  return null
}

export function hexToHsv(hex: string): Hsv {
  const n = normalizeHex(hex) ?? "#000000"
  const r = parseInt(n.slice(1, 3), 16) / 255
  const g = parseInt(n.slice(3, 5), 16) / 255
  const b = parseInt(n.slice(5, 7), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max ? d / max : 0, v: max }
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x]
  const hex = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, "0")
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/** The default swatches, four rows of nine. */
export const DEFAULT_SWATCHES = [
  "#000000",
  "#3a3a3a",
  "#6e6e6e",
  "#a3a3a3",
  "#d4d4d4",
  "#ffffff",
  "#0b1d3a",
  "#1e3a5f",
  "#38d6ff",
  "#7a1f1f",
  "#c0392b",
  "#ff6b4a",
  "#ffb020",
  "#ffd966",
  "#fff2cc",
  "#1f5130",
  "#2e8b57",
  "#8fd19e",
  "#2b1a4f",
  "#5b3fa0",
  "#a58cff",
  "#7a2e5a",
  "#d6609b",
  "#ffc2dc",
  "#4a3426",
  "#8b5e3c",
  "#d9b38c",
  "#0f3d3e",
  "#1f7a7a",
  "#7fd3cf",
  "#14213d",
  "#264653",
  "#e9c46a",
  "#f4a261",
  "#e76f51",
  "#f1faee",
]

/** Distinct colours already used in a deck, most used first, to reuse with one click. */
export function documentColours(colours: (string | undefined | null)[], limit = 12): string[] {
  const count = new Map<string, number>()
  for (const c of colours) {
    const n = c ? normalizeHex(c) : null
    if (n) count.set(n, (count.get(n) ?? 0) + 1)
  }
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([c]) => c)
}
