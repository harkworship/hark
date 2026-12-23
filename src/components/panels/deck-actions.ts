/** What can be done to a deck in the Library, from its buttons and from its menu. */
import {
  DownloadIcon,
  ListPlusIcon,
  PaletteIcon,
  PencilIcon,
  PencilLineIcon,
  RefreshCwIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react"
import type { Presentation } from "@/types"

/** One object for the whole list, so a card only redraws for itself. */
export interface DeckActs {
  /** Pick it, and put its first slide in Preview. */
  cue: (deck: Presentation) => void
  show: (deck: Presentation) => void
  add: (deck: Presentation) => void
  /** Open it in the Studio, or in PowerPoint for a deck that came from there. */
  edit: (deck: Presentation) => void
  /** Draw a PowerPoint deck's slides again. */
  refresh: (deck: Presentation) => void
  exportDeck: (deck: Presentation) => void
  /** Turn the name into a field. */
  startRename: (deck: Presentation, row: HTMLElement) => void
  rename: (deck: Presentation, title: string) => void
  endRename: (byKey: boolean) => void
  remove: (deck: Presentation, row: HTMLElement) => void
}

interface DeckAction {
  label: string
  icon: LucideIcon
  run: (deck: Presentation, row: HTMLElement) => void
}

export const REMOVE = "Remove from library"

/** What a card's buttons and its menu both offer. Remove is last. */
export function deckActions(deck: Presentation, acts: DeckActs): DeckAction[] {
  const isPptx = deck.source?.kind === "pptx"
  return [
    ...(isPptx
      ? [
          { label: "Edit in PowerPoint", icon: PencilIcon, run: acts.edit },
          { label: "Refresh slides from PowerPoint", icon: RefreshCwIcon, run: acts.refresh },
        ]
      : // The palette reads as "open the designer", unlike Rename's pencil.
        [{ label: "Edit slides", icon: PaletteIcon, run: acts.edit }]),
    { label: "Add to schedule", icon: ListPlusIcon, run: acts.add },
    { label: "Rename", icon: PencilLineIcon, run: acts.startRename },
    ...(isPptx ? [] : [{ label: "Export as .harkpres", icon: DownloadIcon, run: acts.exportDeck }]),
    { label: REMOVE, icon: Trash2Icon, run: acts.remove },
  ]
}
