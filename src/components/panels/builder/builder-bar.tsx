import { PaperclipIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { BuilderGlyph, CloudGlyph } from "@/components/ui/marks"
import { useBuilderBlock } from "@/engine/ai-deck/cloud"
import { canBuild, draft, useDraft } from "@/engine/ai-deck/draft"
import { cn } from "@/lib/utils"
import { AttachChips } from "./attach"
import { useAttach } from "./use-attach"
import { buildNow, useBuilding } from "./build"
import { BuilderOptions } from "./builder-options"

/**
 * The Hark Builder above the grid: say what the presentation is for, pick
 * how many slides, attach photos or notes, and Build. Build starts the job at
 * once, and Enter in the field does the same. While a job runs the bar stays
 * and Build is replaced by a line saying so, because one job runs at a time.
 */
export function BuilderBar() {
  const brief = useDraft((s) => s.brief)
  const lines = Math.min(4, brief.split("\n").length)
  const ready = useDraft(canBuild)
  const building = useBuilding()
  const block = useBuilderBlock()
  const { addPhotos, addNotes, picker } = useAttach()

  return (
    <section
      aria-label="Hark Builder"
      className="mx-2 mt-2 flex shrink-0 flex-col gap-2.5 rounded-lg border border-action/35 bg-raised p-3"
    >
      {/* Too narrow for both, the words go under the name. */}
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="flex shrink-0 items-center gap-2 text-compact font-semibold text-action">
          <BuilderGlyph size={16} />
          Hark Builder
        </span>
        {block ? (
          // Offline: say so here, where the words would go.
          <p
            role="status"
            className="flex h-10 min-w-36 flex-1 items-center gap-2 rounded-md border border-field-edge bg-inset px-3 text-sm text-text-2"
          >
            <CloudGlyph size={16} />
            {block}
          </p>
        ) : (
          // A textarea, not an input, so a brief written with line breaks in
          // the Composer keeps them when it is edited here. It grows a row
          // per line, up to four.
          <textarea
            rows={lines}
            value={brief}
            onChange={(e) => draft.setBrief(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void buildNow()
              }
            }}
            aria-label="What's this presentation for?"
            placeholder="What's this presentation for?"
            className={cn(
              lines === 1 && "h-10",
              "min-w-36 flex-1 resize-none rounded-md border border-field-edge bg-inset px-3 py-[9px] text-sm/5 text-text outline-none placeholder:text-text-3 focus-visible:border-action focus-visible:shadow-focus",
            )}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <BuilderOptions disabled={block !== null} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              aria-label="Attach photos or notes"
              title="Attach photos or notes"
              className="h-9 rounded-full border-field-edge px-3.5 text-compact"
            >
              <PaperclipIcon />
              <span>Attach</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-max">
            <DropdownMenuItem onSelect={addPhotos}>Photos from Your photos</DropdownMenuItem>
            <DropdownMenuItem onSelect={addNotes}>
              Notes (Word, PDF, text or Markdown)
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <AttachChips className="min-w-0" />
        <div className="ml-auto flex items-center gap-2">
          {building ? (
            <Button
              variant="outline"
              size="sm"
              disabled
              className="h-9 border-control-line text-text-3"
            >
              Building one presentation
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={!ready || block !== null}
              onClick={() => void buildNow()}
              className="h-9 border-action bg-action/14 px-4 font-medium text-action hover:bg-action/22 disabled:border-field-edge disabled:bg-transparent disabled:font-normal disabled:text-off"
            >
              Build
            </Button>
          )}
        </div>
      </div>
      {picker}
    </section>
  )
}
