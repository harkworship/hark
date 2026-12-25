import type { DragEvent } from "react"
import { describe, expect, it } from "vitest"
import { dragged, startDrag, startMove } from "./dragged"

/** A drag as the page sees it: what one side sets, the other reads. */
function drag() {
  const carried = new Map<string, string>()
  const dataTransfer = {
    effectAllowed: "uninitialized",
    setData: (type: string, data: string) => void carried.set(type, data),
    getData: (type: string) => carried.get(type) ?? "",
  }
  return { carried, e: { dataTransfer } as unknown as DragEvent }
}

describe("what a drag carries", () => {
  it("brings the schedule what was picked up", () => {
    const { e } = drag()
    startDrag(e, { kind: "presentation", id: "easter" })
    expect(dragged(e)).toEqual({ kind: "presentation", id: "easter" })
    expect(e.dataTransfer.effectAllowed).toBe("copy")
  })

  it("lets a schedule row only move", () => {
    const { e } = drag()
    startDrag(e, { kind: "row", id: "1" })
    expect(e.dataTransfer.effectAllowed).toBe("move")
  })

  it("carries something for a move within a list, but nothing the schedule takes", () => {
    const { e, carried } = drag()
    startMove(e)
    expect(carried.size).toBe(1)
    // Words would be put into any field they are let go over.
    expect(carried.has("text/plain")).toBe(false)
    expect(dragged(e)).toBeNull()
    expect(e.dataTransfer.effectAllowed).toBe("move")
  })

  it("takes nothing from a drag that isn't Hark's", () => {
    const { e } = drag()
    expect(dragged(e)).toBeNull()
    e.dataTransfer.setData("application/json", '{"kind":"folder"}')
    expect(dragged(e)).toBeNull()
  })
})
