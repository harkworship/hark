import { describe, expect, it } from "vitest"
import { combineColumnHeights } from "./verse-renderer"

// `combineColumnHeights` is the canvas-free part of verse-height measurement.
// It takes the measured primary block and an optional bilingual secondary
// block, each measured at its column's half-width with equal font size, and
// returns the combined geometry the auto-fit and centering math use. In
// bilingual "Both" mode the stanzas render as side-by-side columns, so the
// combined height is the taller column and the combined extent is the full
// text width. The gap between columns is horizontal, so no vertical gap is
// added. Vitest runs in `node` with no DOM or canvas, so we test the
// arithmetic directly instead of a real CanvasRenderingContext2D.

describe("combineColumnHeights", () => {
  const primary = { height: 200, maxLineWidth: 800 }
  const fullTextWidth = 1000

  it("returns the primary unchanged when there is no secondary block", () => {
    // Single-language rendering must measure the same as the primary block alone.
    const result = combineColumnHeights(primary, null, fullTextWidth)
    expect(result).toEqual(primary)
    // Same object contents and identical fields. Full width is not imposed.
    expect(result.height).toBe(primary.height)
    expect(result.maxLineWidth).toBe(primary.maxLineWidth)
  })

  it("uses the taller column's height and adds no vertical gap", () => {
    const secondary = { height: 120, maxLineWidth: 600 }
    const result = combineColumnHeights(primary, secondary, fullTextWidth)
    // Columns are top-aligned: combined height is just the max of the two, with
    // nothing added between them vertically.
    expect(result.height).toBe(Math.max(primary.height, secondary.height))
    expect(result.height).toBe(200)
    expect(result.height).toBeLessThan(primary.height + secondary.height)
  })

  it("lets the secondary column win when it is the taller one", () => {
    const tallerSecondary = { height: 350, maxLineWidth: 600 }
    expect(
      combineColumnHeights(primary, tallerSecondary, fullTextWidth).height
    ).toBe(350)
  })

  it("reports the full text width as the combined extent (columns span it)", () => {
    // Each column's own line width is at most a half-width; the combined verse
    // rect must still span the full width so centering / hit-boxes are correct.
    const narrowSecondary = { height: 120, maxLineWidth: 300 }
    expect(
      combineColumnHeights(primary, narrowSecondary, fullTextWidth).maxLineWidth
    ).toBe(fullTextWidth)

    const widerSecondary = { height: 120, maxLineWidth: 9999 }
    expect(
      combineColumnHeights(primary, widerSecondary, fullTextWidth).maxLineWidth
    ).toBe(fullTextWidth)
  })

  it("never reports less height than its taller column (monotonic)", () => {
    const shortSecondary = { height: 1, maxLineWidth: 1 }
    const combined = combineColumnHeights(primary, shortSecondary, fullTextWidth)
    // Primary is the taller column here, so the combined height equals it.
    expect(combined.height).toBe(primary.height)
    expect(combined.height).toBeGreaterThanOrEqual(shortSecondary.height)
  })
})
