/** The list of fonts, with a search. */
import { useFonts } from "@/hooks/use-fonts"
import { useState } from "react"
import { StudioPopover, ToolButton } from "../../shell"
import { useListKeys } from "../../use-list-keys"
import { studioUi } from "../studio-ui"
import { TypeIcon, ChevronDownIcon, SearchIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { cssFamily } from "@/lib/rich-text"

const FONT_LIMIT = 120

/** Fonts listed in their own face, with a search box for long system lists. */
export function FontPicker({
  value,
  onPick,
  block,
}: {
  value: string
  onPick: (f: string) => void
  /** A full-width row with the font name always showing, for a side panel. */
  block?: boolean
}) {
  const fonts = useFonts()
  const [query, setQuery] = useState("")
  const q = query.trim().toLowerCase()
  const matches = q ? fonts.filter((f) => f.toLowerCase().includes(q)) : fonts
  const shown = matches.slice(0, FONT_LIMIT)
  const name = (f: string) => f.split(",")[0]!.replace(/["']/g, "")
  // A deck can name a font without its fallbacks, as an imported one does.
  const inUse = shown.find((f) => f === value) ?? shown.find((f) => name(f) === name(value))
  const keys = useListKeys(shown, inUse)

  return (
    <StudioPopover
      label="Fonts"
      align="start"
      className="w-80 p-2"
      onOpenChange={(o) => {
        if (!o) setQuery("")
        studioUi.set({ menuOpen: o })
      }}
      trigger={
        <ToolButton
          label={`Font: ${name(value)}`}
          tip="Font"
          className={
            block
              ? "w-full justify-between bg-control px-3"
              : "w-10 px-0 @min-[640px]/stage:w-28 @min-[640px]/stage:justify-between @min-[640px]/stage:px-3 @min-[1200px]/stage:w-40"
          }
        >
          {!block && <TypeIcon className="size-[18px] @min-[640px]/stage:hidden" aria-hidden />}
          <span
            className={cn("truncate", !block && "hidden @min-[640px]/stage:block")}
            style={{ fontFamily: value }}
          >
            {name(value)}
          </span>
          <ChevronDownIcon
            className={cn(
              "size-4 shrink-0 text-text-3",
              !block && "hidden @min-[640px]/stage:block",
            )}
            aria-hidden
          />
        </ToolButton>
      }
    >
      <label className="flex h-10 items-center gap-2 rounded-sm bg-inset px-3 focus-within:shadow-focus">
        <SearchIcon className="size-4 text-text-3" aria-hidden />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search fonts"
          aria-label="Search fonts"
          {...keys.search}
          className="min-w-0 flex-1 bg-transparent text-[14px] text-text outline-none placeholder:text-text-3"
        />
      </label>
      <div
        role="listbox"
        aria-label="Fonts"
        {...keys.list}
        className="mt-2 max-h-80 overflow-y-auto"
      >
        {shown.map((f) => (
          <button
            key={f}
            type="button"
            role="option"
            aria-selected={f === inUse}
            {...keys.option(f)}
            onClick={() => onPick(f)}
            className={cn(
              "flex h-10 w-full items-center rounded-sm px-3 text-left text-[16px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
              f === inUse && "bg-control-hover",
            )}
            style={{ fontFamily: cssFamily(f) }}
          >
            <span className="truncate">{name(f)}</span>
          </button>
        ))}
        {shown.length === 0 && (
          <p className="px-3 py-4 text-compact text-text-3">No font matches “{query}”.</p>
        )}
        {matches.length > shown.length && (
          <p className="px-3 py-2 text-compact text-text-3">
            Type to find the other {matches.length - shown.length} fonts.
          </p>
        )}
      </div>
    </StudioPopover>
  )
}
