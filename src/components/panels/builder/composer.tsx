import { FileTextIcon, ImageIcon, PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { BuilderGlyph } from "@/components/ui/marks"
import { useBuilderBlock } from "@/engine/ai-deck/cloud"
import { canBuild, draft, useDraft } from "@/engine/ai-deck/draft"
import { cn } from "@/lib/utils"
import { AttachChips } from "./attach"
import { useAttach } from "./use-attach"
import { buildNow, useBuilding } from "./build"
import { BuilderOptions } from "./builder-options"

const EXAMPLES = ["Easter welcome", "Sermon on Psalm 23", "Youth night notices"]

/**
 * What the Presentations tab shows with no presentations: a big place to say
 * what the first one is for, and two ways to bring one that already exists.
 */
export function Composer({
  onStartBlank,
  onImport,
}: {
  onStartBlank: () => void
  onImport: () => void
}) {
  const brief = useDraft((s) => s.brief)
  const ready = useDraft(canBuild)
  const building = useBuilding()
  const block = useBuilderBlock()
  const { addPhotos, addNotes, picker } = useAttach()

  return (
    <div className="flex min-h-0 grow basis-12 flex-col gap-4 overflow-y-auto p-4">
      <div>
        <h2 className="font-display text-2xl leading-[1.1] text-text">
          Make your first presentation
        </h2>
        <p className="mt-1 text-sm text-text-2">
          Tell Hark Builder what it is for and it drafts the slides. Or bring one you already have.
        </p>
      </div>

      <section
        aria-label="Hark Builder"
        className="flex flex-col gap-3 rounded-lg border border-action/35 bg-raised p-3.5"
      >
        <span className="flex items-center gap-2 text-compact font-semibold text-action">
          <BuilderGlyph size={16} />
          Hark Builder
        </span>
        <textarea
          value={brief}
          onChange={(e) => draft.setBrief(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void buildNow()
            }
          }}
          aria-label="What's this presentation for?"
          placeholder="What's this presentation for? For example, “Sermon on Psalm 23, about 8 slides”. Or drop Word, PDF, plain text or Markdown notes here."
          rows={3}
          className="min-h-24 w-full resize-none rounded-md border border-transparent bg-inset px-3 py-2.5 text-sm text-text outline-none placeholder:text-text-3 focus-visible:shadow-focus"
        />
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-compact text-text-3">Try</span>
          {EXAMPLES.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => draft.setBrief(e)}
              className="relative h-8 rounded-full bg-control px-3 text-compact text-text outline-none after:absolute after:inset-x-0 after:-inset-y-0.5 hover:bg-control-hover focus-visible:shadow-focus"
            >
              {e}
            </button>
          ))}
        </div>
        <AttachChips />
        <div className="flex flex-wrap items-center gap-2">
          <BuilderOptions disabled={block !== null} />
          <Button variant="outline" size="sm" onClick={addPhotos}>
            <ImageIcon />
            Add photos
          </Button>
          <Button variant="outline" size="sm" onClick={addNotes}>
            <FileTextIcon />
            Add notes
          </Button>
          <span role="status" className="ml-auto text-2xs text-text-3">
            {block ?? "Your notes and photos are sent online to build the deck"}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!ready || building || block !== null}
            onClick={() => void buildNow()}
            className="h-9 border-action bg-action/14 px-4 font-medium text-action hover:bg-action/22 disabled:border-field-edge disabled:bg-transparent disabled:font-normal disabled:text-off"
          >
            {building ? "Building one presentation" : "Build"}
          </Button>
        </div>
        {picker}
      </section>

      <div className="grid gap-3 sm:grid-cols-2">
        <Tile
          icon={<PlusIcon />}
          title="Start blank"
          detail="An empty deck that opens in the Studio, so you design every slide yourself."
          onClick={onStartBlank}
          className="border-field-edge"
        />
        <Tile
          icon={<FileTextIcon />}
          title="Import a deck"
          detail="Drop PowerPoint or .harkpres files here, or choose them. Nothing leaves this computer."
          onClick={onImport}
          className="border-dashed border-field-edge"
        />
      </div>
    </div>
  )
}

function Tile({
  icon,
  title,
  detail,
  onClick,
  className,
}: {
  icon: React.ReactNode
  title: string
  detail: string
  onClick: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-center gap-3 rounded-lg border p-3 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus",
        className,
      )}
    >
      <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-control text-text [&_svg]:size-5">
        {icon}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-sm font-semibold text-text">{title}</span>
        <span className="text-compact text-text-2">{detail}</span>
      </span>
    </button>
  )
}
