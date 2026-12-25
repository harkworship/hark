import { useState } from "react"
import { CalendarPlusIcon, DownloadIcon, MonitorUpIcon, RefreshCwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { PieceMore } from "@/components/ui/panel-header"
import { summaryDeck, useSummaryDeck } from "@/engine/summary-deck"
import { SummaryThemeDialog } from "../summary-theme-picker"
import { cn } from "@/lib/utils"
import { holdFocus, type Sermon } from "../summary-editing"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { isSignedOut, plural, type DeckMarks } from "./shared"

/** Two side columns wide or less, the footer buttons are circles that keep their names. */
const NARROW_CIRCLE = "piece-narrow:size-8 piece-narrow:px-0!"

const NARROW_LABEL = "piece-narrow:sr-only"

/** What to do with the points: rewrite, save, send to the schedule, pick a theme. */
export function SummaryFooter({
  sermon,
  heardAny,
  marks,
  lone,
}: {
  sermon: Sermon
  heardAny: boolean
  marks: DeckMarks
  lone: boolean
}) {
  const updating = sermon.status === "updating"
  const canRewrite = heardAny && !updating && !isSignedOut(sermon)
  const count = sermon.paragraphs.length
  const dropped = useSermonSummaryStore((s) => s.dropped.length)
  const [pickTheme, setPickTheme] = useState(false)
  const deckId = useSermonSummaryStore((s) => s.presentationId)
  const deckOwn = useSummaryDeck((s) => s.decks[deckId]?.themeId ?? null)
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline px-4 py-3 [@container(height<320px)]:py-2",
        lone &&
          "[@container(height<320px)]:hidden [@container(height<480px)_and_(width<352px)]:hidden",
      )}
    >
      <p data-part="hint" className="mr-auto text-sm text-text-2">
        {count === 0
          ? "No points yet. Add to schedule works once the first points are in."
          : marks.inSchedule
            ? `${plural(count, "point", "points")}. The deck in the schedule updates with each rewrite.`
            : `${plural(count, "point", "points")}. Add to schedule makes a deck. Nothing goes to the screen.`}
      </p>
      <Button
        ref={canRewrite ? holdFocus : undefined}
        variant="outline"
        size="sm"
        className={NARROW_CIRCLE}
        title="Rewrite now"
        onClick={sermon.refreshNow}
        disabled={!canRewrite}
      >
        <RefreshCwIcon />
        <span className={NARROW_LABEL}>Rewrite now</span>
      </Button>
      <Button
        ref={count === 0 ? undefined : holdFocus}
        variant="outline"
        size="sm"
        className={NARROW_CIRCLE}
        title="Save summary"
        onClick={() => void sermon.exportSummary()}
        disabled={count === 0}
      >
        <DownloadIcon />
        <span className={NARROW_LABEL}>Save summary</span>
      </Button>
      {marks.inSchedule ? (
        <Button
          ref={holdFocus}
          size="sm"
          className={NARROW_CIRCLE}
          title="Cue in Preview"
          onClick={sermon.cueInPreview}
        >
          <MonitorUpIcon />
          <span className={NARROW_LABEL}>Cue in Preview</span>
        </Button>
      ) : (
        <Button
          ref={count === 0 ? undefined : holdFocus}
          size="sm"
          className={NARROW_CIRCLE}
          title="Add to schedule"
          onClick={sermon.addToSchedule}
          disabled={count === 0}
        >
          <CalendarPlusIcon />
          <span className={NARROW_LABEL}>Add to schedule</span>
        </Button>
      )}
      <PieceMore title="Sermon summary">
        <DropdownMenuItem
          disabled={!marks.inSchedule}
          title={marks.inSchedule ? undefined : "Add to schedule first"}
          onSelect={() => setPickTheme(true)}
        >
          Theme…
        </DropdownMenuItem>
        <DropdownMenuItem disabled={dropped === 0} onSelect={sermon.bringBackDropped}>
          Bring back dropped points
        </DropdownMenuItem>
      </PieceMore>
      <SummaryThemeDialog
        open={pickTheme}
        own={deckOwn}
        onOpenChange={setPickTheme}
        onPick={(id) => summaryDeck.setTheme(deckId, id)}
      />
    </div>
  )
}
