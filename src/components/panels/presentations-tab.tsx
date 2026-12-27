import { useMemo, useState } from "react"
import { ArrowUpRightIcon, WandSparklesIcon } from "lucide-react"
import { loadLater } from "@/components/load-later"
import { Button } from "@/components/ui/button"
import { useJobStore } from "@/engine/ai-deck/job-store"
import { backTo, openNewLook } from "@/engine/ai-deck/new-look-ui"
import { usePresentations } from "@/hooks/use-presentations"
import { addDeck } from "@/search/actions"
import type { Presentation } from "@/types"
import { DeckBar, PILL } from "./deck-bar"
import { DeckDrop } from "./deck-drop"
import { DeckList } from "./deck-list"
import { useDeckLook } from "./deck-look"
import { inOrder } from "./library-look"

// The Hark Builder's parts load the first time the Slides tab shows them, so
// the main window doesn't carry them for operators who never open it.
const Composer = loadLater(() =>
  import("@/components/panels/builder/composer").then((m) => m.Composer),
)
const BuilderBar = loadLater(() =>
  import("@/components/panels/builder/builder-bar").then((m) => m.BuilderBar),
)

/**
 * Presentation library tab. The Hark Builder sits above the grid. Click a
 * deck to stage its first slide in Preview and select it, so the action bar
 * can add it to the schedule or open it in the Studio. A deck the Builder
 * finishes is selected without going to Preview. Double-click takes it live.
 * Drop a deck to import it or a notes file to attach it to the Builder.
 */
export function PresentationsTab() {
  const { items, present, createAndEdit, edit, importPptx, importDroppedPptx, editInPowerPoint } =
    usePresentations()
  const phase = useJobStore((s) => s.phase)
  const doneId = useJobStore((s) => s.deckId)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [seenDone, setSeenDone] = useState<string | null>(null)
  const look = useDeckLook()

  // A deck the Builder just finished is picked, so it is the one in view.
  if (phase === "done" && doneId && doneId !== seenDone) {
    setSeenDone(doneId)
    setSelectedId(doneId)
  }

  const shown = useMemo(
    () =>
      inOrder(
        items,
        look.sort,
        (deck) => deck.title,
        (deck) => deck.createdAt,
      ),
    [items, look.sort],
  )

  const selected = items.find((p) => p.id === selectedId) ?? null

  const jobShowing = phase === "running" || phase === "failed"
  const empty = items.length === 0 && !jobShowing

  return (
    <DeckDrop onDecks={(files) => void importDroppedPptx(files)}>
      {empty ? (
        <Composer onStartBlank={createAndEdit} onImport={() => void importPptx()} />
      ) : (
        <>
          {/* The list keeps room for a row of decks. When the piece is too
              short for that, the bar, header and list scroll together. */}
          <div className="flex min-h-0 flex-auto flex-col overflow-y-auto">
            <BuilderBar />
            <DeckBar look={look} onStartBlank={createAndEdit} onImport={() => void importPptx()} />
            <DeckList
              shown={shown}
              view={look.view}
              selectedId={selectedId}
              onSelect={setSelectedId}
              jobShowing={jobShowing}
            />
          </div>

          {selected && (
            <ActionBar
              presentation={selected}
              onPreview={() => present(selected)}
              onAdd={() => addDeck(selected)}
              onEdit={() =>
                selected.source?.kind === "pptx" ? editInPowerPoint(selected) : edit(selected.id)
              }
            />
          )}
        </>
      )}
    </DeckDrop>
  )
}

/**
 * The selected deck's actions, all plain. A click on the deck already sends
 * it to Preview, so the button here is for a deck the Builder selected, and
 * Build stays the view's one Glacier action.
 */
function ActionBar({
  presentation,
  onPreview,
  onAdd,
  onEdit,
}: {
  presentation: Presentation
  onPreview: () => void
  onAdd: () => void
  onEdit: () => void
}) {
  const n = presentation.slides.length
  return (
    <div
      role="toolbar"
      aria-label={`${presentation.title} actions`}
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline px-3 py-2.5"
    >
      <div className="flex min-w-0 flex-1 basis-24 flex-col">
        <span className="truncate text-compact font-semibold text-text">{presentation.title}</span>
        <span className="text-2xs text-text-3">
          {n} {n === 1 ? "slide" : "slides"}
        </span>
      </div>
      <Button variant="outline" size="sm" className={PILL} onClick={onAdd}>
        Add to schedule
      </Button>
      {presentation.source?.kind !== "pptx" && (
        <Button
          variant="outline"
          size="sm"
          className={PILL}
          onClick={(e) => openNewLook(presentation.id, backTo(e.currentTarget))}
          disabled={n === 0}
        >
          <WandSparklesIcon />
          New look
        </Button>
      )}
      <Button variant="outline" size="sm" className={PILL} onClick={onEdit}>
        {presentation.source?.kind === "pptx" ? "Edit in PowerPoint" : "Open in Studio"}
      </Button>
      <Button variant="outline" size="sm" className={PILL} onClick={onPreview} disabled={n === 0}>
        <ArrowUpRightIcon />
        Send first slide to Preview
      </Button>
    </div>
  )
}
