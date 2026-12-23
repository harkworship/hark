import { describe, expect, it } from "vitest"
import type { Slide, TextElement } from "@/types"
import type { BroadcastTheme } from "@/types/broadcast"
import { currentOf, type LivePayload } from "./stage-text"

const text = (id: string, value: string, role?: TextElement["role"]): TextElement =>
  ({ id, type: "text", text: value, role }) as TextElement
const slide = (...elements: TextElement[]): Slide =>
  ({ id: "s", background: { type: "solid", color: "#000" }, elements }) as Slide
const payload = (s: Slide): LivePayload => ({ theme: {} as BroadcastTheme, verse: null, slide: s })

describe("stage display text", () => {
  it("shows only the point on a summary slide, not the title line or the big number", () => {
    const s = slide(
      text("n", "3", "summaryNumber"),
      text("p", "Grace comes first.", "summaryPoint"),
      text("t", "Rest · Point 3", "summaryTitle"),
    )
    expect(currentOf(payload(s), 0).text).toBe("Grace comes first.")
  })

  it("joins every text box on an ordinary slide", () => {
    const s = slide(text("a", "Welcome"), text("b", "Please stand"))
    expect(currentOf(payload(s), 0).text).toBe("Welcome   Please stand")
  })

  it("leaves out text hidden in the Studio, as the room does", () => {
    const s = slide(text("a", "Welcome"), { ...text("b", "Private note"), hidden: true })
    expect(currentOf(payload(s), 0).text).toBe("Welcome")
  })
})
