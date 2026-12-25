/** The bar over the media library: which kind to show, the order, the view and Import. */
import { useMemo, type RefObject } from "react"
import { ChevronDownIcon, ImagePlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn, TALL_HIT } from "@/lib/utils"
import type { MediaItem } from "@/types"
import { SORTS, VIEWS, type MediaFilter, type MediaSort, type useMediaLook } from "./media-look"

const FILTERS: { value: MediaFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
]

export function MediaBar({
  items,
  filter,
  onFilter,
  look,
  onImport,
  allFilter,
}: {
  items: MediaItem[]
  filter: MediaFilter
  onFilter: (f: MediaFilter) => void
  look: ReturnType<typeof useMediaLook>
  onImport: () => void
  /** The All button, for the empty state to hand focus to. */
  allFilter: RefObject<HTMLButtonElement | null>
}) {
  const { view, sort, setView, setSort } = look
  const counts = useMemo(
    () => ({
      all: items.length,
      image: items.filter((i) => i.kind === "image").length,
      video: items.filter((i) => i.kind === "video").length,
    }),
    [items],
  )

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline px-3 py-2">
      <div className="flex items-center gap-1">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            ref={f.value === "all" ? allFilter : undefined}
            aria-pressed={filter === f.value}
            onClick={() => onFilter(f.value)}
            className={cn(
              TALL_HIT,
              "rounded-md border px-2 py-1 text-2xs font-medium transition-colors",
              filter === f.value
                ? "border-sel-edge bg-sel text-sel-text"
                : "border-control-line text-text-3 hover:text-text",
            )}
          >
            {f.label}
            <span
              className={cn(
                "ml-1 tabular-nums",
                filter === f.value ? "text-sel-muted" : "text-text-3",
              )}
            >
              {counts[f.value]}
            </span>
          </button>
        ))}
      </div>

      <div className="flex items-center gap-2">
        {/* The list is taller than the box drawn around it, so it can be
            pressed over 36 px like the buttons beside it. */}
        <span className="relative flex h-7 items-center rounded-md border border-control-line bg-control hover:border-field-edge has-focus-visible:shadow-focus">
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as MediaSort)}
            title="Sort"
            // Linux draws its own taller grey box for a list unless told not to.
            className="h-9 shrink-0 appearance-none rounded-md bg-transparent pr-6 pl-2 text-2xs text-text outline-none *:bg-control focus-visible:shadow-none"
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <ChevronDownIcon
            aria-hidden
            className="pointer-events-none absolute right-1.5 size-3.5 text-text-3"
          />
        </span>
        <div className="flex items-center gap-0.5 rounded-md border border-hairline p-0.5">
          {VIEWS.map(({ value, label, Icon }) => (
            <button
              key={value}
              title={label}
              aria-pressed={view === value}
              onClick={() => setView(value)}
              className={cn(
                TALL_HIT,
                "flex size-6 items-center justify-center rounded transition-colors",
                view === value ? "bg-sel text-sel-text" : "text-text-3 hover:text-text",
              )}
            >
              <Icon className="size-3.5" />
            </button>
          ))}
        </div>
        <Button
          variant="outline"
          size="sm"
          className={cn(TALL_HIT, "h-7 gap-1.5 text-xs")}
          onClick={onImport}
        >
          <ImagePlusIcon className="size-3.5" />
          Import
        </Button>
      </div>
    </div>
  )
}
