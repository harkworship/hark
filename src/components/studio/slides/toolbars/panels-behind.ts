/** The side panels the toolbars open, and the undo step a slider takes when it starts. */
import { usePresentationStore } from "@/stores/presentation-store"
import type { SidePanel } from "../studio-ui"
import type { LucideIcon } from "lucide-react"
import { SparklesIcon, MoveIcon, WandSparklesIcon } from "lucide-react"

export const ps = () => usePresentationStore.getState()

export interface FoldPanel {
  panel: SidePanel
  label: string
  icon: LucideIcon
}
export const EFFECTS: FoldPanel = { panel: "effects", label: "Effects", icon: SparklesIcon }
export const POSITION: FoldPanel = { panel: "position", label: "Position", icon: MoveIcon }
export const ANIMATE: FoldPanel = { panel: "animate", label: "Animate", icon: WandSparklesIcon }

/** One undo step when a slider starts, then live changes without history. */
export const sliderStart = () => ps().snapshot()
