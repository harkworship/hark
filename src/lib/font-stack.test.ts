import { describe, expect, it } from "vitest"
import { fontStack } from "./font-stack"

describe("fontStack", () => {
  it("falls back to the metric-compatible fonts", () => {
    expect(fontStack("Calibri")).toBe('"Calibri", Carlito, sans-serif')
    expect(fontStack("Cambria")).toBe('"Cambria", Caladea, serif')
    expect(fontStack("arial")).toContain("Liberation Sans")
    expect(fontStack("Times New Roman")).toContain("Tinos")
    expect(fontStack("Bookman Old Style")).toBe(
      '"Bookman Old Style", "URW Bookman", "TeX Gyre Bonum", serif',
    )
  })

  it("adds a generic family guessed from the name", () => {
    expect(fontStack("Space Grotesk")).toBe('"Space Grotesk", sans-serif')
    expect(fontStack("Young Serif")).toBe('"Young Serif", serif')
    expect(fontStack("Nunito Sans")).toBe('"Nunito Sans", sans-serif')
    expect(fontStack("Rockwell")).toBe('"Rockwell", serif')
    expect(fontStack("JetBrains Mono")).toBe('"JetBrains Mono", monospace')
  })

  it("knows serif faces whose names don't say so", () => {
    expect(fontStack("Perpetua")).toBe('"Perpetua", serif')
    expect(fontStack("Californian FB")).toBe('"Californian FB", serif')
    expect(fontStack("Roboto Slab")).toBe('"Roboto Slab", serif')
    expect(fontStack("Alegreya Sans")).toBe('"Alegreya Sans", sans-serif')
  })

  it("keeps the generic a PowerPoint file declared over the name's guess", () => {
    expect(fontStack('"Playfair Display Bold", sans-serif')).toBe(
      '"Playfair Display Bold", sans-serif',
    )
    expect(fontStack('"Calibri", sans-serif')).toBe('"Calibri", Carlito, sans-serif')
    expect(fontStack('"Perpetua", serif')).toBe('"Perpetua", serif')
  })

  it("leaves lists alone", () => {
    expect(fontStack("Calibri, Helvetica")).toBe("Calibri, Helvetica")
    expect(fontStack("Inter, Arial, sans-serif")).toBe("Inter, Arial, sans-serif")
  })

  it("drops quotes and backslashes a deck font name could close the CSS string with", () => {
    expect(fontStack('Evil" ; color: red')).toBe('"Evil ; color: red", sans-serif')
    expect(fontStack("Back\\slash")).toBe('"Backslash", sans-serif')
  })
})
