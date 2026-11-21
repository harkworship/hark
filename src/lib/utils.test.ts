import { describe, expect, it } from "vitest"
import { cn } from "./utils"

describe("cn", () => {
  it("keeps text-compact next to a text colour", () => {
    expect(cn("text-compact text-text-3")).toBe("text-compact text-text-3")
  })

  it("lets a later size replace text-sm", () => {
    expect(cn("text-sm", "text-compact")).toBe("text-compact")
  })

  it("keeps text-2xs next to a text colour", () => {
    expect(cn("text-2xs text-text-3")).toBe("text-2xs text-text-3")
  })

  it("lets a later radius replace rounded-card", () => {
    expect(cn("rounded-card", "rounded-sm")).toBe("rounded-sm")
  })
})
