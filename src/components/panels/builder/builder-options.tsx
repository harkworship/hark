import type { KeyboardEvent } from "react"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { draft, SLIDE_COUNTS, useDraft } from "@/engine/ai-deck/draft"
import { KITS, KIT_IDS, type KitId } from "@/lib/kits"

/** The pill that every control in the bar shares. */
const PILL =
  "flex h-9 items-center gap-2 whitespace-nowrap disabled:text-off rounded-full border border-field-edge bg-transparent px-3.5 text-compact text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"

// Auto spans the first row. The previews wrap into two or four columns.
function moveInGrid(event: KeyboardEvent<HTMLDivElement>) {
  if (!event.key.startsWith("Arrow") || event.altKey || event.ctrlKey || event.metaKey) return
  const menu = event.currentTarget
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
  const at = items.findIndex((item) => item === document.activeElement)
  if (at < 0) return
  const columns = items.slice(1).filter((item) => item.offsetTop === items[1]!.offsetTop).length
  const step = {
    ArrowDown: at === 0 ? 1 : columns,
    ArrowUp: -columns,
    ArrowRight: 1,
    ArrowLeft: -1,
  }[event.key]
  if (!step) return
  event.preventDefault()
  event.stopPropagation()
  items[Math.max(0, Math.min(items.length - 1, at + step))]!.focus()
}

export function BuilderOptions({ disabled }: { disabled: boolean }) {
  const kit = useDraft((s) => s.kit)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" disabled={disabled} className={PILL}>
            Style: {kit === "auto" ? "Auto" : KITS[kit].name}
            <ChevronDownIcon className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          collisionPadding={8}
          aria-label="Style"
          className="w-[min(42rem,calc(100vw-1.5rem))] bg-popup p-2.5"
          onKeyDownCapture={moveInGrid}
        >
          <Choose label="Auto" on={kit === "auto"} onSelect={() => draft.setKit("auto")} />
          <p className="px-2.5 pb-1 text-2xs text-text-3">
            Auto picks a style to match your notes, or choose one below.
          </p>
          <DropdownMenuSeparator />
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {KIT_IDS.map((id) => (
              <Choose
                key={id}
                preview={id}
                label={KITS[id].name}
                on={kit === id}
                onSelect={() => draft.setKit(id)}
              />
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <SlidesMenu disabled={disabled} />
    </>
  )
}

/** Slides: Auto, or a count. */
function SlidesMenu({ disabled }: { disabled: boolean }) {
  const slides = useDraft((s) => s.slides)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" disabled={disabled} className={PILL}>
          Slides: {slides ?? "Auto"}
          <ChevronDownIcon className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <Choose label="Auto" on={slides === null} onSelect={() => draft.setSlides(null)} />
        <DropdownMenuSeparator />
        {SLIDE_COUNTS.map((n) => (
          <Choose key={n} label={String(n)} on={slides === n} onSelect={() => draft.setSlides(n)} />
        ))}
        <p className="px-2 py-1.5 text-2xs text-text-3">Long passages can add slides.</p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Choose({
  label,
  on,
  onSelect,
  preview,
}: {
  label: string
  on: boolean
  onSelect: () => void
  preview?: KitId
}) {
  return (
    <DropdownMenuItem
      className={
        preview
          ? `flex-col gap-1.5 rounded-md p-1.5 text-center text-compact ${on ? "bg-control ring-1 ring-sel" : ""}`
          : "min-h-9 rounded-md px-2.5"
      }
      onSelect={onSelect}
      aria-checked={on}
      role="menuitemradio"
    >
      {preview && (
        <img
          alt=""
          width={240}
          height={135}
          className="aspect-video h-auto max-h-[clamp(3.25rem,calc((var(--radix-dropdown-menu-content-available-height)-12rem)/3),5.25rem)] w-auto max-w-full rounded-sm ring-1 ring-card-edge"
          src={`/kit-previews/${preview}.webp`}
        />
      )}
      <span className={preview ? "flex-1 font-medium" : "flex-1"}>{label}</span>
      {on &&
        (preview ? (
          <span className="absolute top-3 right-3 grid size-6 place-items-center rounded-full bg-sel text-sel-text shadow-sm">
            <CheckIcon />
          </span>
        ) : (
          <CheckIcon />
        ))}
    </DropdownMenuItem>
  )
}
