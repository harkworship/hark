import { Suspense, useEffect, useState } from "react"
import { ArrowUpRightIcon, CornerDownLeftIcon, SearchIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { isTab, MOD } from "@/lib/keys"
import { pressed, useKeyLabel } from "@/lib/hotkeys-live"
import { retryBooks } from "@/search/data"
import { countLabel } from "@/search/rows"
import { search, searchesByMeaning, useSearch, type Scope } from "@/search/store"
import type { SongHit } from "@/types"
import {
  canAdd,
  opens,
  rowActions,
  useFinderList,
  useRowDoes,
  type Cursor,
  type FinderRows,
  type RowActions,
} from "./finder-list"
import { FinderRow } from "./finder-row"
import { SongVerses } from "./finder-song"
import { sendLabel } from "./finder-words"
import { focusTheField } from "./focus-field"
import { Choice, Hints, TryAgain } from "./parts"
import { onSearchBox, typeInFinder, watchSearchBox } from "./search-box-press"
import { Loader } from "@/components/ui/loader"

const SCOPES: { value: Scope; label: string }[] = [
  { value: "all", label: "All" },
  { value: "songs", label: "Songs" },
  { value: "bible", label: "Bible" },
  { value: "media", label: "Media" },
  { value: "slides", label: "Slides" },
]

/** Spotlight for everything the operator can put on screen. ⌘K opens it on songs. */
export function Finder() {
  const open = useSearch((s) => s.open === "finder")
  // A press on the Search box starts again from the list, even from a song's verses.
  const [starts, setStarts] = useState(0)
  useEffect(watchSearchBox, [])
  return (
    <Dialog open={open} onOpenChange={(o) => !o && search.close()}>
      <DialogContent
        flush
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={focusTheField}
        onCloseAutoFocus={search.returnFocus}
        onPointerDownOutside={(e) => {
          if (!onSearchBox(e.detail.originalEvent)) return
          e.preventDefault()
          search.openFinder()
          setStarts((n) => n + 1)
          typeInFinder()
        }}
        // Pinned near the top, so the box doesn't jump as results come and go.
        // It starts below the top bar, so it never cuts through the island.
        className="top-[max(9vh,5rem)] flex max-h-[min(82vh,calc(100dvh-6rem))] translate-y-0 flex-col sm:max-w-[920px]"
      >
        <DialogTitle className="sr-only">Find</DialogTitle>
        <Suspense fallback={<div className="h-40" />}>
          <FinderBody key={starts} />
        </Suspense>
      </DialogContent>
    </Dialog>
  )
}

function FinderBody() {
  const [cursor, setCursor] = useState<Cursor>({ key: "", row: "", i: 0 })
  const [detail, setDetail] = useState<SongHit | null>(null)
  // A send started in one view must not land after the operator moved to the other.
  const show = (hit: SongHit | null) => {
    search.drop()
    setDetail(hit)
  }
  if (detail) {
    return (
      <Suspense fallback={<div className="h-80" />}>
        <SongVerses hit={detail} onBack={() => show(null)} />
      </Suspense>
    )
  }
  return <FinderList cursor={cursor} setCursor={setCursor} onVerses={show} />
}

function FinderList({
  cursor,
  setCursor,
  onVerses,
}: {
  cursor: Cursor
  setCursor: (c: Cursor) => void
  onVerses: (hit: SongHit) => void
}) {
  const list = useFinderList(cursor, setCursor)
  const { query, rows, loading, failed } = list
  const actions = rowActions(list, onVerses)
  const does = useRowDoes(list, actions)
  const nothing = query.trim() !== "" && rows.length === 0 && !loading && !failed

  return (
    <>
      <FinderField list={list} actions={actions} />
      {nothing && <NothingFound list={list} />}
      <div hidden={nothing} className="min-h-0 flex-1 overflow-y-auto p-2">
        <FinderNotices list={list} />
        <div id="finder-list" role="listbox" aria-label="Results" hidden={nothing}>
          {rows.map((r, i) => (
            <FinderRow
              key={r.key}
              row={r}
              on={i === list.at}
              translation={list.translation}
              scheduled={list.scheduled}
              does={does}
            />
          ))}
        </div>
      </div>

      <FinderFooter list={list} send={actions.send} />
    </>
  )
}

/** The text field, how many rows it found, and where to look. */
function FinderField({ list, actions }: { list: FinderRows; actions: RowActions }) {
  const { query, scope, rows, at, row, loading, failed, move } = list
  const { open, enter } = actions
  return (
    <div className="flex flex-col gap-4 border-b border-hairline px-6 pt-5 pb-4">
      <div className="flex items-center gap-3">
        <SearchIcon aria-hidden className="size-6 shrink-0 text-text-2" />
        <input
          autoFocus
          role="combobox"
          aria-label="Find a song, a verse, media or slides"
          aria-expanded
          aria-controls="finder-list"
          aria-activedescendant={row ? `finder-${row.key}` : undefined}
          aria-autocomplete="list"
          value={query}
          placeholder="Find a hymn, a verse, media or slides"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => search.setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault()
              if (rows.length === 0) return
              const d = e.key === "ArrowDown" ? 1 : -1
              move(Math.min(Math.max(at + d, 0), rows.length - 1))
            } else if (e.key === "Enter") {
              e.preventDefault()
              void enter(e.metaKey || e.ctrlKey)
            } else if (isTab(e) && !e.shiftKey && opens(row)) {
              e.preventDefault()
              open(row!)
            } else if (pressed("findSong", e.nativeEvent)) {
              // The key that opened the finder on songs widens it to All,
              // and narrows it back to songs.
              e.preventDefault()
              search.setScope(scope === "songs" ? "all" : "songs")
            }
          }}
          className="min-w-0 flex-1 bg-transparent font-display text-[32px] leading-tight font-semibold text-text outline-none placeholder:text-text-3"
        />
        <span aria-live="polite" className="shrink-0 text-compact text-text-2">
          {query.trim() || scope !== "all" ? (
            loading ? (
              <span className="flex items-center gap-2">
                <Loader />
                Searching…
              </span>
            ) : failed ? (
              ""
            ) : (
              countLabel(scope, rows)
            )
          ) : (
            ""
          )}
        </span>
      </div>
      <Choice label="Look in" value={scope} options={SCOPES} onChange={search.setScope} keepFocus />
    </div>
  )
}

const scopeName = (scope: Scope) => SCOPES.find((s) => s.value === scope)!.label

// The empty state's buttons go away once pressed, so typing carries on in the field.
const focusField = () =>
  document.querySelector<HTMLElement>('[aria-controls="finder-list"]')?.focus()

function NothingFound({ list: { query, scope } }: { list: FinderRows }) {
  const q = query.trim()
  // Where to look next: a narrowed scope widens to All, and All, which matches
  // words only, hands a paraphrase to the Bible scope, which also looks by meaning.
  const wider: { scope: Scope; label: string } | undefined =
    scope !== "all"
      ? { scope: "all", label: "Look in All" }
      : searchesByMeaning(q)
        ? { scope: "bible", label: "Look in the Bible" }
        : undefined
  return (
    <EmptyState
      object="found"
      title={`Nothing found for “${q}”`}
      detail={
        scope !== "all"
          ? `This looked in ${scopeName(scope)} only. Check the spelling, or look in All.`
          : wider
            ? "All looks for these exact words. The Bible search also finds a verse by its meaning."
            : "Check the spelling or try another search."
      }
      className="min-h-0 overflow-y-auto"
    >
      {/* The search may still find it somewhere else, so looking there comes first. */}
      <div className="flex flex-wrap justify-center gap-2">
        {wider && (
          <Button
            onClick={() => {
              search.setScope(wider.scope)
              focusField()
            }}
          >
            {wider.label}
          </Button>
        )}
        <Button
          variant={wider ? "secondary" : "default"}
          onClick={() => {
            search.setQuery("")
            focusField()
          }}
        >
          Clear search
        </Button>
      </div>
    </EmptyState>
  )
}

/** What went wrong, and what to type while there is nothing to show. */
function FinderNotices({ list }: { list: FinderRows }) {
  const { query, scope, translation, namesIn, booksFailed, rows, loading, failed } = list
  const q = query.trim()
  return (
    <>
      {booksFailed && (
        <div className="flex items-center gap-3 px-4 pt-3 pb-2 text-sm text-warning">
          <span>{`Hark couldn't read the book names for ${translation || "this Bible"}, so a typed reference won't be found. Try again.`}</span>
          <TryAgain onRetry={() => retryBooks(namesIn)} />
        </div>
      )}
      {failed && (
        <div className="flex items-center gap-3 px-4 pt-3 pb-2 text-sm text-warning">
          <span>Hark couldn&apos;t search. Try again.</span>
          <Button variant="secondary" disabled={loading} onClick={() => search.retry()}>
            {loading ? (
              <>
                <Loader />
                Trying…
              </>
            ) : (
              "Try again"
            )}
          </Button>
        </div>
      )}
      {!q && scope === "all" && (
        <p className="px-4 pt-3 pb-2 text-sm text-text-2">
          Type a hymn number or title, a reference like John 3:16, or words from a verse.
        </p>
      )}
      {rows.length === 0 && !loading && !q && (
        <p className="px-4 py-6 text-center text-sm text-text-2">
          {scope === "songs"
            ? "Type a hymn number, a title or a line."
            : `No ${scopeName(scope).toLowerCase()} yet.`}
        </p>
      )}
    </>
  )
}

function FinderFooter({
  list: { row, scope },
  send,
}: {
  list: FinderRows
  send: RowActions["send"]
}) {
  const findKey = useKeyLabel("findSong")
  return (
    <div className="flex items-center gap-3 border-t border-hairline px-6 py-3.5">
      <Hints
        items={[
          ["↑↓", "Move"],
          ...(row?.kind === "song" ? [["Tab", "Verses"] as [string, string]] : []),
          ...(row?.kind === "reference" || row?.kind === "verse"
            ? [["Tab", "Open in the Bible"] as [string, string]]
            : []),
          ...(row && canAdd(row) ? [[`${MOD}↵`, "Add"] as [string, string]] : []),
          [findKey, scope === "songs" ? "All" : "Songs"],
          ["Esc", "Close"],
        ]}
      />
      <span className="flex-1" />
      <Button variant="secondary" onClick={() => search.close()}>
        Cancel
      </Button>
      <Button disabled={!row} onClick={() => row && void send(row)}>
        <ArrowUpRightIcon />
        {sendLabel(row)}
        <CornerDownLeftIcon aria-hidden className="size-4" />
      </Button>
    </div>
  )
}
