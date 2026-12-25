/**
 * The Song designer's hymn picker: a pill with the hymn on show that opens a
 * searchable list of the operator's hymns from every loaded hymnal. Picking
 * one shows its slides on the stage and in the strip.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Popover } from "radix-ui"
import { ChevronDownIcon, SearchIcon } from "lucide-react"
import { notify } from "@/engine/notify"
import { retrySong, songOf } from "@/search/data"
import { cn } from "@/lib/utils"
import type { SongSummary } from "@/types"
import { themeUi, useThemeUi } from "./studio-ui"
import { showHymn } from "./actions"

/** How many hymns the list shows before a search narrows it. */
const LIST_LIMIT = 300
const SEARCH_LIMIT = 100
/** A pause in typing before the search runs. */
const SEARCH_DELAY = 150

/** `query` is what the rows were found for. */
type ListState =
  | { kind: "loading" }
  | { kind: "rows"; rows: SongSummary[]; query: string }
  | { kind: "error" }

/** Fetch hymns from all loaded hymnals. An empty query lists them in order. */
async function fetchHymns(query: string): Promise<SongSummary[]> {
  const q = query.trim()
  const rows = q
    ? await invoke<SongSummary[] | undefined>("search_songs", {
        query: q,
        hymnal: null,
        limit: SEARCH_LIMIT,
      })
    : await invoke<SongSummary[] | undefined>("list_songs", { hymnal: null, limit: LIST_LIMIT })
  return rows ?? []
}

function rowName(r: SongSummary): string {
  return r.number != null ? `${r.number} ${r.title}` : r.title
}

export function HymnPicker() {
  const hymn = useThemeUi((s) => s.hymn)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [list, setList] = useState<ListState>({ kind: "loading" })
  const [active, setActive] = useState(0)
  // Only the latest request may fill the list.
  const ticket = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Only the hymn picked last may show.
  const picks = useRef(0)
  const listId = useId()

  // Nothing still being read may answer once the Studio is closed.
  useEffect(
    () => () => {
      picks.current++
      ticket.current++
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const load = (q: string) => {
    const mine = ++ticket.current
    fetchHymns(q).then(
      (rows) => {
        if (mine !== ticket.current) return
        setList({ kind: "rows", rows, query: q })
        setActive(0)
      },
      () => {
        if (mine === ticket.current) setList({ kind: "error" })
      },
    )
  }

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    themeUi.set({ menuOpen: next })
    if (timer.current) clearTimeout(timer.current)
    if (next) {
      setQuery("")
      setList({ kind: "loading" })
      load("")
    } else {
      ticket.current++
    }
  }

  const onType = (q: string) => {
    setQuery(q)
    if (timer.current) clearTimeout(timer.current)
    // The rows on show and any search under way are for the old words. Drop them.
    ticket.current++
    setList({ kind: "loading" })
    timer.current = setTimeout(() => load(q), SEARCH_DELAY)
  }

  const rows = list.kind === "rows" ? list.rows : []

  const pick = async (row: SongSummary | undefined) => {
    if (!row) return
    onOpenChange(false)
    const mine = ++picks.current
    // A failed read is remembered for a while, so ask again now.
    const song = (await songOf(row.hymnalSlug, row.id)) ?? (await retrySong(row.hymnalSlug, row.id))
    if (mine !== picks.current) return
    if (!song) {
      notify.warn(`Hark couldn't read ${row.title}. Try again.`, { id: "hymn-pick" })
    } else if (!song.sections.length) {
      notify.warn(`${row.title} has no verses to show`, { id: "hymn-pick" })
    } else {
      notify.clear("hymn-pick")
      showHymn(song)
    }
  }

  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      if (!rows.length) return
      const step = e.key === "ArrowDown" ? 1 : -1
      const next = (active + step + rows.length) % rows.length
      setActive(next)
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" })
    } else if (e.key === "Enter") {
      e.preventDefault()
      // Only a row found for the words in the box.
      if (list.kind === "rows" && list.query === query) void pick(rows[active])
    }
  }

  if (!hymn) return null
  const name = hymn.number != null ? `${hymn.number} ${hymn.title}` : hymn.title

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Hymn on show: ${hymn.sample ? "sample, " : ""}${name}. Pick a hymn`}
          data-testid="hymn-picker"
          className="flex h-10 max-w-full min-w-0 shrink-0 items-center gap-2.5 rounded-full bg-control pr-3 pl-4 text-[14px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
        >
          {hymn.number != null && (
            <span className="shrink-0 font-semibold tabular-nums">{hymn.number}</span>
          )}
          {hymn.sample && (
            <span
              className="shrink-0 text-text-2"
              title="No hymnal could be read, so a public domain sample hymn is shown"
            >
              Sample
            </span>
          )}
          <span className="min-w-0 truncate font-medium" data-testid="hymn-name">
            {hymn.title}
          </span>
          <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Pick a hymn"
          data-studio-keep-text
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-[60] flex max-h-[min(480px,var(--radix-popover-content-available-height))] w-[360px] flex-col rounded-lg border border-hairline bg-control p-2 text-text shadow-lifted outline-none"
        >
          <label className="flex h-10 shrink-0 items-center gap-2 rounded-sm border border-control-line px-3 focus-within:border-transparent focus-within:shadow-focus">
            <SearchIcon aria-hidden className="size-4 shrink-0 text-text-2" />
            <input
              role="combobox"
              aria-label="Search hymns by number or title"
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={rows.length ? `${listId}-${active}` : undefined}
              placeholder="Number or title"
              value={query}
              onChange={(e) => onType(e.target.value)}
              onKeyDown={onKey}
              className="min-w-0 flex-1 bg-transparent text-[14px] text-text shadow-none outline-none placeholder:text-text-2"
            />
          </label>
          <div
            id={listId}
            role="listbox"
            aria-label="Hymns"
            className="mt-2 min-h-0 flex-1 overflow-y-auto"
          >
            {rows.map((r, i) => (
              <div
                key={`${r.hymnalSlug}:${r.id}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                onPointerMove={() => i !== active && setActive(i)}
                onClick={() => void pick(r)}
                className={cn(
                  "flex h-10 cursor-default items-center gap-3 rounded-sm px-3 text-[14px]",
                  i === active && "bg-control-hover",
                )}
              >
                <span className="w-10 shrink-0 font-semibold tabular-nums">{r.number ?? ""}</span>
                <span className="min-w-0 flex-1 truncate" title={rowName(r)}>
                  {r.title}
                </span>
                <span className="max-w-[96px] shrink-0 truncate text-xs text-text-2">
                  {r.collection}
                </span>
              </div>
            ))}
          </div>
          {list.kind !== "rows" || !rows.length ? (
            <p role="status" className="px-3 py-3 text-compact text-text-2">
              {list.kind === "loading"
                ? "Loading hymns"
                : list.kind === "error"
                  ? "No hymnal could be read. The sample hymn stays."
                  : query.trim()
                    ? `No hymn matches “${query.trim()}”`
                    : "No hymns found."}
            </p>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
