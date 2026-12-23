/** The bar over the deck library: Start blank, Import, the order and the view. */
import { CheckIcon, ChevronDownIcon, FolderOpenIcon, PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SORTS, VIEWS, type useDeckLook } from "./deck-look"

/** The pill the buttons over and under the decks share. */
export const PILL =
  "h-9 gap-2 rounded-full border border-field-edge bg-transparent px-3.5 text-compact font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus aria-expanded:bg-control-hover"

export function DeckBar({
  look,
  onStartBlank,
  onImport,
}: {
  look: ReturnType<typeof useDeckLook>
  onStartBlank: () => void
  onImport: () => void
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3 pb-2">
      <h2 className="mr-auto text-compact font-semibold text-text">Your presentations</h2>
      <Button variant="outline" size="sm" className={PILL} onClick={onStartBlank}>
        <PlusIcon />
        Start blank
      </Button>
      <Button
        variant="outline"
        size="sm"
        className={PILL}
        onClick={onImport}
        title="Import PowerPoint (.pptx) or Hark (.harkpres) files"
      >
        <FolderOpenIcon />
        Import a deck
      </Button>
      <Pick name="Sort" value={look.sort} options={SORTS} onPick={look.setSort} />
      <Pick name="View" value={look.view} options={VIEWS} onPick={look.setView} />
    </div>
  )
}

/** A pill that opens a short menu: "Sort: Newest", "View: Medium". */
function Pick<T extends string>({
  name,
  value,
  options,
  onPick,
}: {
  name: string
  value: T
  options: { value: T; label: string }[]
  onPick: (v: T) => void
}) {
  const label = options.find((o) => o.value === value)?.label
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className={PILL} title={name}>
          {name}: {label}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {options.map((o) => (
          <DropdownMenuItem
            key={o.value}
            role="menuitemradio"
            aria-checked={o.value === value}
            onSelect={() => onPick(o.value)}
          >
            <span className="flex-1">{o.label}</span>
            {o.value === value && <CheckIcon />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
