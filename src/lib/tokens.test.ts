/// <reference types="node" />
// Read from disk: Vitest replaces imported CSS, even ?raw, with an empty string.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const css = readFileSync(new URL("../index.css", import.meta.url), "utf8")

/** The body of the first block that opens with `head {`. */
function block(head: string): string {
  const start = css.indexOf(`${head} {`)
  if (start < 0) throw new Error(`no ${head} block`)
  return css.slice(start, css.indexOf("\n}", start))
}

const blocks = {
  theme: block("@theme inline"),
  light: block("\n:root"),
  booth: block(':root[data-mode="booth"]'),
}

type Mode = "light" | "booth"

/** A token's colour in a mode, following var() links. Booth overrides Light. */
function token(name: string, mode: Mode): string {
  const order =
    mode === "booth" ? [blocks.booth, blocks.light, blocks.theme] : [blocks.light, blocks.theme]
  for (const b of order) {
    const m = b.match(new RegExp(`--${name}:\\s*([^;]+);`))
    if (!m) continue
    const value = m[1]!.trim()
    const link = value.match(/^var\(--([\w-]+)\)$/)
    return link ? token(link[1]!, mode) : value
  }
  throw new Error(`--${name} is not set`)
}

function rgb(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255
  return [n(1), n(3), n(5), hex.length === 9 ? n(7) : 1]
}

/** Lay a colour that may have alpha over a solid one. */
function over(top: string, under: string): [number, number, number] {
  const [r, g, b, a] = rgb(top)
  const [R, G, B] = rgb(under)
  return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)]
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** Contrast of a token on another, in one mode. The back must be solid. */
function contrast(front: string, back: string, mode: Mode): number {
  const bg = token(back, mode)
  const a = luminance(over(token(front, mode), bg))
  const b = luminance(over(bg, bg))
  const [hi, lo] = a > b ? [a, b] : [b, a]
  return (hi + 0.05) / (lo + 0.05)
}

/** Text that must reach 4.5:1, as [text, background]. */
const TEXT: [string, string][] = [
  ["color-on-canvas", "mono-canvas"],
  ["color-on-canvas-muted", "mono-canvas"],
  ...["color-text", "color-text-2", "color-text-3", "color-text-dim"].flatMap(
    (t): [string, string][] => [
      [t, "mono-surface-card"],
      [t, "mono-surface-raised"],
      [t, "mono-control-dark"],
      [t, "popover"],
    ],
  ),
  ["color-text", "mono-control-dark-hover"],
  ["color-sel-text", "mono-selection-fill"],
  ["color-sel-muted", "mono-selection-fill"],
  ["color-on-action", "color-action"],
  ["color-on-action", "color-action-hover"],
  ["color-on-action", "color-action-pressed"],
  ["color-on-live", "color-live"],
  ["color-on-live", "color-live-hover"],
  ["color-on-live", "color-live-pressed"],
  ["color-live", "mono-surface-card"],
  ["color-hear", "mono-surface-card"],
  ["color-warning", "mono-surface-card"],
  ["color-warning", "popover"],
]

/** Control edges that must reach 3:1, as [edge, background]. */
const EDGES: [string, string][] = [
  ["color-control-line", "mono-surface-card"],
  ["color-control-line", "mono-control-dark"],
  ["color-control-line", "popover"],
  ["color-field-edge", "mono-control-dark"],
  ["color-action", "mono-surface-card"],
  ["mono-selection-fill", "mono-surface-card"],
]

describe.each(["light", "booth"] as const)("Mono tokens in %s", (mode) => {
  it.each(TEXT)("puts %s on %s at 4.5:1 or more", (front, back) => {
    expect(contrast(front, back, mode)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(EDGES)("draws %s on %s at 3:1 or more", (front, back) => {
    expect(contrast(front, back, mode)).toBeGreaterThanOrEqual(3)
  })

  it.each(["mono-canvas", "mono-surface-card", "mono-control-dark", "popover"])(
    "shows the focus ring at 3:1 or more on %s",
    (back) => {
      // The ring is an ink gap and a chalk ring. One of them must stand out.
      const best = Math.max(contrast("ring", back, mode), contrast("color-ink", back, mode))
      expect(best).toBeGreaterThanOrEqual(3)
    },
  )
})

describe("Mono focus", () => {
  it("draws one chalk everywhere: --ring, shadow-focus and the fallback outline", () => {
    const chalk = token("ring", "light")
    expect(blocks.theme).toMatch(
      new RegExp(`--shadow-focus: 0 0 0 2px #0b0b0b, 0 0 0 4px ${chalk};`),
    )
    expect(css).toMatch(
      /:focus-visible \{\s*outline: 2px solid var\(--ring\);\s*outline-offset: 2px;\s*box-shadow: 0 0 0 2px var\(--color-ink\);/,
    )
  })
})

describe("Mono motion", () => {
  it("has the Figma durations and easings", () => {
    expect(token("duration-fast", "light")).toBe("140ms")
    expect(token("duration-base", "light")).toBe("220ms")
    expect(token("ease-standard", "light")).toBe("cubic-bezier(0.2, 0, 0, 1)")
  })

  it("stops pulses and entrances under reduced motion", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"))
    expect(reduced).toMatch(/\.animate-pulse,[\s\S]*?animation: none !important/)
  })
})
