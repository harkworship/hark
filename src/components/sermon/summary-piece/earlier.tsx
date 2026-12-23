import { useId } from "react"
import { Button } from "@/components/ui/button"
import { holdFocus } from "../summary-editing"
import type { EarlierSummary } from "@/stores/sermon-summary-store"
import { plural } from "./shared"

/**
 * The points of a sermon that ended before the one now. They stay here until
 * the operator saves or dismisses them, since the island's offer goes after
 * 20 seconds and a reload would take them away.
 */
export function EarlierSection({
  summary,
  save,
  dismiss,
}: {
  summary: EarlierSummary
  save: (id: string) => Promise<boolean>
  dismiss: (id: string) => Promise<boolean>
}) {
  const when = new Date(summary.startedAt).toLocaleString([], {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  })
  const n = summary.paragraphs.length
  const headingId = useId()
  return (
    <section
      ref={holdFocus}
      aria-labelledby={headingId}
      data-part="earlier"
      className="shrink-0 border-b border-hairline bg-inset px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-text">
            Earlier sermon summary
          </h3>
          <p className="text-xs text-text-2">
            {when} · {plural(n, "point", "points")} · Not saved to a file
            {summary.draft && <span className="text-warning"> · Misses the end</span>}
          </p>
        </div>
        <Button variant="outline" size="xs" onClick={() => void save(summary.id)}>
          Save earlier summary
        </Button>
        <Button variant="outline" size="xs" onClick={() => void dismiss(summary.id)}>
          Dismiss
        </Button>
      </div>
      <details className="mt-2 text-xs text-text-2">
        <summary className="w-fit cursor-pointer rounded-sm outline-none focus-visible:shadow-focus">
          Show the points
        </summary>
        <ol className="mt-2 flex max-h-40 flex-col gap-1.5 overflow-y-auto">
          {summary.paragraphs.map((text, i) => (
            <li key={summary.ids[i] ?? i} className="leading-relaxed">
              {i + 1}. {text}
            </li>
          ))}
        </ol>
      </details>
    </section>
  )
}
