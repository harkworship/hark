/** The decks in the library, with their menu and the question before one is removed. */
import { useState } from "react"
import { EyeIcon, WandSparklesIcon } from "lucide-react"
import { loadLater } from "@/components/load-later"
import { openNewLook } from "@/engine/ai-deck/new-look-ui"
import { inUse } from "@/engine/in-use"
import { wayBack } from "@/engine/key-focus"
import { usePresentations } from "@/hooks/use-presentations"
import { cn } from "@/lib/utils"
import { addDeck } from "@/search/actions"
import { scheduleActions } from "@/stores"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types"
import { deckActions, type DeckActs } from "./deck-actions"
import { DeckCard, DeckRow } from "./deck-items"
import type { LibraryView } from "./library-look"
import { useRowRename } from "./library-rows"
import { RemoveAsk, type Removal } from "./remove-ask"
import { RowList } from "./row-list"

// Part of the Hark Builder, so it loads with the first deck Hark builds.
const JobCard = loadLater(() =>
  import("@/components/panels/builder/job-card").then((m) => m.JobCard),
)

const GRID_COLS: Record<"large" | "medium" | "small" | "tiles", string> = {
  large: "grid-cols-1 sm:grid-cols-2",
  medium: "grid-cols-2 sm:grid-cols-3",
  small: "grid-cols-3 sm:grid-cols-4 lg:grid-cols-5",
  tiles: "grid-cols-1 sm:grid-cols-2",
}

/** The decks as cards, or as rows for the list and tiles views, after the card of a job in hand. */
export function DeckList({
  shown,
  view,
  selectedId,
  onSelect,
  jobShowing,
}: {
  shown: Presentation[]
  view: LibraryView
  selectedId: string | null
  /** A state setter, so it is always the same function. */
  onSelect: (id: string) => void
  jobShowing: boolean
}) {
  const { present, remove, edit, editInPowerPoint, rerender, exportDeck } = usePresentations()
  const [removal, setRemoval] = useState<Removal | null>(null)
  const { renaming, startRename, endRename } = useRowRename()

  // Made once, so the cards that didn't change aren't drawn again.
  const [acts] = useState<DeckActs>(() => ({
    cue: (deck) => {
      onSelect(deck.id)
      present(deck)
    },
    show: (deck) => {
      present(deck)
      scheduleActions.commitLive()
    },
    add: addDeck,
    edit: (deck) => (deck.source?.kind === "pptx" ? editInPowerPoint(deck) : edit(deck.id)),
    refresh: (deck) => void rerender(deck),
    exportDeck,
    startRename: (deck, row) => startRename(deck.id, row),
    rename: (deck, title) => usePresentationStore.getState().renameDeck(deck.id, title),
    endRename,
    remove: (deck, row) => {
      const used = inUse(
        (i) => i.kind === "presentation" && i.presentationId === deck.id,
        deck.source?.kind === "pptx",
      )
      setRemoval({
        name: deck.title,
        body: `${used} You can't undo this.`.trimStart(),
        remove: () => void remove(deck.id),
        back: wayBack(row),
      })
    },
  }))

  const menu = (id: string, row: HTMLElement) => {
    const deck = shown.find((d) => d.id === id)
    if (!deck) return null
    const entries = deckActions(deck, acts).map(({ label, icon, run }) => ({
      label,
      icon,
      onSelect: () => run(deck, row),
    }))
    return {
      title: deck.title,
      spec: [
        {
          label: "Send to Preview",
          icon: EyeIcon,
          disabled: deck.slides.length === 0,
          onSelect: () => acts.cue(deck),
        },
        ...entries.slice(0, 1),
        // The Builder works on Hark's own slides, not on pictures of PowerPoint's.
        ...(deck.source?.kind === "pptx"
          ? []
          : [
              {
                label: "New look",
                icon: WandSparklesIcon,
                disabled: deck.slides.length === 0,
                onSelect: () => {
                  const back = wayBack(row)
                  openNewLook(deck.id, () => {
                    back(false)
                    // In the Library focus would drop to the page behind it.
                    if (document.activeElement === document.body) row.focus()
                  })
                },
              },
            ]),
        ...entries.slice(1, -1),
        "separator" as const,
        ...entries.slice(-1),
      ],
    }
  }

  const rows = view === "list" || view === "tiles"
  return (
    <div className="min-h-32 grow basis-12 overflow-y-auto px-2 pb-2">
      <RowList
        ids={shown.map((d) => d.id)}
        picked={selectedId}
        grid={view !== "list"}
        menu={menu}
        className={cn(
          "grid",
          rows ? "gap-1.5" : "gap-2",
          view === "list" ? "grid-cols-1" : GRID_COLS[view],
        )}
      >
        {(stop) => (
          <>
            {jobShowing && <JobCard wide={rows} />}
            {shown.map((deck) => {
              const item = {
                deck,
                acts,
                selected: deck.id === selectedId,
                renaming: deck.id === renaming,
                tabStop: deck.id === stop,
              }
              return rows ? (
                <DeckRow key={deck.id} big={view === "tiles"} {...item} />
              ) : (
                <DeckCard key={deck.id} dense={view === "small"} {...item} />
              )
            })}
          </>
        )}
      </RowList>
      <RemoveAsk removal={removal} onClose={() => setRemoval(null)} />
    </div>
  )
}
