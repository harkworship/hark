/// <reference types="node" />
// Read from disk: Vitest replaces imported CSS, even ?raw, with an empty string.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const css = readFileSync(new URL("../index.css", import.meta.url), "utf8")

/** The literal hex a Mono token is set to in index.css. */
function token(name: string): string {
  const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "i"))
  if (!m) throw new Error(`--${name} is not a plain hex colour`)
  return m[1]
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe("Mono tokens", () => {
  it("puts text on live red at 4.5:1 or more", () => {
    expect(contrast(token("color-on-live"), token("color-live"))).toBeGreaterThanOrEqual(4.5)
  })

  it("puts text on Glacier at 4.5:1 or more", () => {
    expect(contrast(token("color-on-action"), token("color-action"))).toBeGreaterThanOrEqual(4.5)
  })

  it("draws control edges at 3:1 or more on cards and dark controls", () => {
    const line = token("color-control-line")
    expect(contrast(line, token("mono-surface-card"))).toBeGreaterThanOrEqual(3)
    expect(contrast(line, token("mono-control-dark"))).toBeGreaterThanOrEqual(3)
  })

  it("draws the focus ring in chalk, the same as shadow-focus", () => {
    expect(token("ring")).toBe("#f5f5f5")
    expect(css).toMatch(/--shadow-focus:[^;]*#f5f5f5/)
    expect(css).toMatch(/:focus-visible \{\s*outline: 2px solid var\(--color-chalk\)/)
  })
})
