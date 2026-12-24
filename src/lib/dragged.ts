/**
 * What is being dragged onto the schedule: a row on its way up or down, or
 * something from the Library. The drag carries it, so a drag let go elsewhere
 * leaves nothing behind.
 */
import type { DragEvent } from "react"
import type { MediaItem } from "@/types"

export type Dragged =
  | { kind: "row"; id: string }
  | { kind: "media"; media: MediaItem }
  | { kind: "song"; hymnal: string; id: number }
  | { kind: "presentation"; id: string }

const TYPE = "application/json"
const KINDS: readonly string[] = [
  "row",
  "media",
  "song",
  "presentation",
] satisfies Dragged["kind"][]

export function startDrag(e: DragEvent, what: Dragged) {
  e.dataTransfer.setData(TYPE, JSON.stringify(what))
  e.dataTransfer.effectAllowed = what.kind === "row" ? "move" : "copy"
}

/**
 * A move within one list, which keeps for itself what is moving. The drag still
 * has to carry something: WebKitGTK offers an empty one to nothing.
 */
export function startMove(e: DragEvent) {
  e.dataTransfer.setData(TYPE, "null")
  e.dataTransfer.effectAllowed = "move"
}

/** What a drop brought, or null when it is not one of ours. */
export function dragged(e: DragEvent): Dragged | null {
  try {
    const what = JSON.parse(e.dataTransfer.getData(TYPE)) as Dragged | null
    return what && KINDS.includes(what.kind) ? what : null
  } catch {
    return null
  }
}
