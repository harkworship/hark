/** What a side of the Slides piece is, and what both sides use. */
import type { ScheduleSlide, ScheduleItem } from "@/types"
import type { ActionId } from "@/lib/hotkeys"
import { formatBinding } from "@/lib/hotkeys"
import { useBindings } from "@/lib/hotkeys-live"

export const PIECE_TITLE = "Slides"

/** Which half of the bar: what is in Preview, or what is on screen. */
export type Side = "preview" | "screen"

/**
 * One row of a list. `go` is the click: on the Preview side it cues the part,
 * on the screen side it puts the part on screen. `show` cues and Takes.
 */
export interface Part {
  key: string
  /** The dim column: a number, a stanza's label or a passage page's verses. */
  label: string
  words: string
  thumb?: ScheduleSlide["slide"]
  go: () => void
  show?: () => void
}

export interface SideView {
  kind: "none" | "list" | "media"
  item: ScheduleItem | null
  parts: Part[]
  /** The outlined row, or -1. */
  at: number
  title: string
  /** "Slide 2 of 4" and the like, or "Heard just now". */
  place: string
  pageWords?: string
  pageLabel?: string
  heard: boolean
  /** Build 2 of 3, on the outlined row of a deck on screen. */
  builds: string | null
  /** The last line under the list once the item's last part is on screen. */
  ending: string | null
  /** What this side says about itself in the other side's header when alone. */
  status: string
  /** On screen without its words, so its row is not marked as what the room sees. */
  cleared?: boolean
  /** While Blank or Logo holds the item: which one, and what brings it back. Else null. */
  held: HeldNote | null
  /** Something outside the lists is on screen, such as the countdown. */
  busy?: boolean
}

/** "Screen is blank" or "Your logo is on screen", and "B brings John 3:16 back." */
export interface HeldNote {
  title: string
  back: string
}

/** The live key of an action, as its chip reads. */
export function useBindingLabel(id: ActionId): string {
  return formatBinding(useBindings()[id])
}
