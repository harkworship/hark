import { describe, expect, it } from "vitest"
import type { Slide, SlideElement, TextElement } from "@/types"
import type { BroadcastTheme } from "@/types/broadcast"
import { currentOf, type LivePayload } from "./stage-text"

const text = (id: string, value: string, role?: TextElement["role"]): TextElement =>
  ({ id, type: "text", text: value, role }) as TextElement
const shape = (id: string, value?: string): SlideElement =>
  ({ id, type: "shape", text: value === undefined ? undefined : { text: value } }) as SlideElement
/** A table by its rows of words. A cell another one covers is null. */
const table = (id: string, ...rows: (string | null)[][]): SlideElement =>
  ({
    id,
    type: "table",
    cells: rows.map((r) => r.map((t) => (t === null ? null : { text: { text: t } }))),
  }) as SlideElement
const slide = (...elements: SlideElement[]): Slide =>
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

  it("reads the words in filled shapes, tables and chart titles, in the slide's order", () => {
    const s = slide(
      shape("line"),
      text("a", "Order of service"),
      shape("b", "Please stand"),
      table("c", ["9:00", "Prayer"], ["Hymn 108", null, ""]),
      { id: "d", type: "chart", title: "Giving", font: { size: 20 } } as SlideElement,
    )
    expect(currentOf(payload(s), 0).text).toBe(
      "Order of service   Please stand   9:00   Prayer   Hymn 108   Giving",
    )
  })

  it("leaves out words hidden in the Studio, as the room does", () => {
    const s = slide(
      text("a", "Welcome"),
      { ...text("b", "Private note"), hidden: true },
      { ...shape("c", "Not yet"), hidden: true },
      { ...table("d", ["Draft"]), hidden: true },
    )
    expect(currentOf(payload(s), 0).text).toBe("Welcome")
  })

  it("keeps the words the room has had cleared, and says they are", () => {
    const s = payload(slide(text("a", "Welcome")))
    expect(currentOf({ ...s, cleared: true }, 0)).toEqual({
      label: "Slide",
      text: "Welcome",
      room: "Room: words cleared",
    })
    expect(currentOf(s, 0).room).toBeUndefined()
  })
})
