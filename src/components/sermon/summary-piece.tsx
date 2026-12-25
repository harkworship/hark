import { useRef } from "react"
import { useHeardAny, useSermonSummary } from "@/hooks/use-sermon-summary"
import { useDeckMarks } from "@/hooks/use-summary-deck"
import { cn } from "@/lib/utils"
import { usePointEditing } from "./summary-editing"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { SummaryHeader } from "./summary-piece/header"
import { SummaryNotices } from "./summary-piece/notices"
import { EarlierSection } from "./summary-piece/earlier"
import { SummaryPoints } from "./summary-piece/points"
import { SummaryFooter } from "./summary-piece/footer"

/**
 * The Sermon summary piece: the points Hark writes as the preacher speaks.
 * The operator can reword or drop a point, save the summary to a file and
 * send the points to Preview as slides.
 */
export function SummaryPiece() {
  const sermon = useSermonSummary()
  const heardAny = useHeardAny()
  const earlier = useSermonSummaryStore((s) => s.earlier)
  const dropped = useSermonSummaryStore((s) => s.dropped.length)
  const count = sermon.paragraphs.length
  const heading = useRef<HTMLHeadingElement>(null)
  const marks = useDeckMarks()
  const edit = usePointEditing(heading, sermon)

  // With nothing in it, Sermon off and no words heard, the footer holds only
  // disabled buttons, so a short card drops it, and one under 104px tall is a
  // single row: the name and Turn on Sermon side by side. Once words are heard
  // Rewrite now works, so the footer stays.
  const lone =
    !sermon.enabled &&
    !heardAny &&
    count === 0 &&
    !edit.gone &&
    earlier.length === 0 &&
    dropped === 0 &&
    sermon.status !== "error"

  // The card is a size container. When it is short, as it can be at the
  // smallest desk size, the whole card scrolls, so no point and no action is
  // cut off. Taller, only the points scroll, between a fixed header and footer.
  return (
    <div
      data-slot="summary-piece"
      className="[container-type:size] relative min-h-0 overflow-hidden rounded-card bg-surface shadow-card inset-ring-1 inset-ring-card-edge"
    >
      <div
        data-part="body"
        className={cn(
          "flex h-full flex-col [@container(height<320px)]:overflow-y-auto",
          lone && "[@container(height<104px)]:flex-row [@container(height<104px)]:items-center",
        )}
      >
        <SummaryHeader heading={heading} sermon={sermon} lone={lone} />

        {earlier.length > 0 && (
          <div data-part="earlier-list" className="max-h-[40%] shrink-0 overflow-y-auto">
            {earlier.map((e) => (
              <EarlierSection
                key={e.id}
                summary={e}
                save={sermon.saveEarlier}
                dismiss={sermon.dismissEarlier}
              />
            ))}
          </div>
        )}

        <SummaryNotices sermon={sermon} />

        {sermon.title && count > 0 && (
          <p
            data-part="title"
            className="shrink-0 truncate px-4 pt-3 text-base font-semibold text-text"
            title={sermon.title}
          >
            {sermon.title}
          </p>
        )}

        <SummaryPoints heading={heading} sermon={sermon} edit={edit} marks={marks} lone={lone} />
        <SummaryFooter sermon={sermon} heardAny={heardAny} marks={marks} lone={lone} />
      </div>
    </div>
  )
}
