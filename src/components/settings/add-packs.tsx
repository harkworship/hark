import { useEffect, type ReactNode } from "react"
import { PlusIcon, RotateCcwIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  bibleKey,
  fromPack,
  hymnalKey,
  languageName,
  packs,
  packSize,
  usePacks,
  watchList,
  type CatalogueBible,
  type CatalogueHymnal,
} from "@/engine/packs"
import { useBibleStore } from "@/stores/bible-store"
import { useSongStore } from "@/stores/song-store"

/**
 * Bibles and hymnals from the hark-packs list that aren't on this computer
 * yet, each one press to add. Setup shows them as tiles, Settings > Bible
 * version and Manage hymnals as rows. An added pack moves to the installed
 * ones as soon as it lands.
 */

/** The Bibles not here yet, keeping one that is still going in. */
function useAddableBibles(): CatalogueBible[] {
  const list = usePacks((s) => s.bibles)
  const adding = usePacks((s) => s.adding)
  const here = useBibleStore((s) => s.translations)
  const have = new Set(here.map((t) => t.abbreviation.toLowerCase()))
  return list.filter(
    (b) => adding[bibleKey(b.abbreviation)] || !have.has(b.abbreviation.toLowerCase()),
  )
}

/**
 * The hymnals not all here yet, keeping one that is still going in. A pack
 * with a language deleted shows again, and Add puts back only what's missing.
 */
function useAddableHymnals(): CatalogueHymnal[] {
  const list = usePacks((s) => s.hymnals)
  const adding = usePacks((s) => s.adding)
  const here = useSongStore((s) => s.hymnals)
  return list.filter(
    (h) =>
      adding[hymnalKey(h.id)] ||
      here.filter((x) => fromPack(x.slug, h.id)).length < h.languages.length,
  )
}

/** While shown, fetch the list, and ask again while offline. */
function useWatchList() {
  useEffect(() => watchList(), [])
}

/** "850 hymns · Twi, English" */
function hymnalLine(h: CatalogueHymnal): string {
  const hymns = h.songs === 1 ? "1 hymn" : `${h.songs} hymns`
  return [hymns, [...new Set(h.languages)].map(languageName).join(", ")].join(" · ")
}

/** Add, how far it has got, or why it stopped. */
function PackAction({
  packKey,
  name,
  bytes,
  onAdd,
}: {
  packKey: string
  /** What the progress bar and Add button are read out as. */
  name: string
  bytes: number
  onAdd: () => void
}) {
  const progress = usePacks((s) => s.adding[packKey])
  const stopped = usePacks((s) => s.stopped[packKey])
  const offline = usePacks((s) => s.listState === "offline")

  if (progress) {
    const total = progress.total || bytes
    const pct = total > 0 ? Math.min(100, Math.round((progress.received / total) * 100)) : 0
    return (
      <div className="flex w-full flex-col gap-2" data-slot="pack-adding">
        <span className="text-compact font-semibold text-text">
          {progress.stage === "install"
            ? "Adding to Hark…"
            : `Adding · ${(progress.received / 1_000_000).toFixed(1)} of ${packSize(total)}`}
        </span>
        <div
          role="progressbar"
          aria-label={`${name} download`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress.stage === "install" ? 100 : pct}
          className="h-1 overflow-hidden rounded-full bg-control-hover"
        >
          <div
            className="h-full bg-action transition-[width]"
            style={{ width: `${progress.stage === "install" ? 100 : pct}%` }}
          />
        </div>
      </div>
    )
  }

  if (stopped) {
    return (
      <div className="flex w-full flex-col items-start gap-1.5" data-slot="pack-stopped">
        <span className="flex items-start gap-1.5 text-compact text-warning" title={stopped}>
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="line-clamp-2">{stopped.replace(/\s*Try again\.$/, "")}</span>
        </span>
        <Button
          variant="link"
          size="xs"
          className="px-0 has-[>svg:first-child]:pl-0"
          disabled={offline}
          onClick={onAdd}
        >
          <RotateCcwIcon aria-hidden />
          Try again
        </Button>
      </div>
    )
  }

  return (
    <Button
      variant="link"
      size="xs"
      className="px-0 text-compact has-[>svg:first-child]:pl-0"
      disabled={offline}
      aria-label={`Add ${name}, ${packSize(bytes)}`}
      onClick={onAdd}
    >
      <PlusIcon aria-hidden />
      Add · {packSize(bytes)}
    </Button>
  )
}

function BibleAction({ bible }: { bible: CatalogueBible }) {
  return (
    <PackAction
      packKey={bibleKey(bible.abbreviation)}
      name={bible.title}
      bytes={bible.bytes}
      onAdd={() => void packs.addBible(bible.abbreviation)}
    />
  )
}

function HymnalAction({ hymnal }: { hymnal: CatalogueHymnal }) {
  return (
    <PackAction
      packKey={hymnalKey(hymnal.id)}
      name={hymnal.name}
      bytes={hymnal.bytes}
      onAdd={() => void packs.addHymnal(hymnal.id)}
    />
  )
}

/** Offline, or the list failed to load. Hark keeps asking either way. */
function ListProblem({ what }: { what: string }) {
  const state = usePacks((s) => s.listState)
  const error = usePacks((s) => s.listError)
  if (state !== "offline" && state !== "failed") return null
  return (
    <div
      role="status"
      data-slot="packs-problem"
      className="flex items-start gap-3 rounded-tile bg-raised px-4 py-3"
    >
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold text-warning">
          {state === "offline" ? "This computer is offline" : `The list of ${what} didn't load`}
        </span>
        <span className="text-compact text-text-2">
          {state === "offline"
            ? `Hark keeps checking. The ${what} you can add show up as soon as it is online.`
            : error}
        </span>
      </div>
      {state === "failed" && (
        <Button variant="secondary" size="sm" onClick={() => void packs.loadList()}>
          <RotateCcwIcon />
          Try again
        </Button>
      )}
    </div>
  )
}

/** Nothing to show yet, or nothing left to add. */
function ListNote({ count, what, every }: { count: number; what: string; every: string }) {
  const state = usePacks((s) => s.listState)
  if (count > 0) return null
  if (state === "loading" || state === "idle") {
    return <p className="text-sm text-text-2">Looking for {what} you can add…</p>
  }
  if (state === "done") {
    return <p className="text-sm text-text-2">Every {every} Hark offers is on this computer.</p>
  }
  return null
}

function Tile({ children }: { children: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-tile bg-raised p-4 tight:p-3">{children}</li>
  )
}

/**
 * Setup's Bibles and hymnals step: Bibles four to a row, hymnals two, like
 * the installed ones above them.
 */
export function AddPackTiles() {
  useWatchList()
  const bibles = useAddableBibles()
  const hymnals = useAddableHymnals()
  const state = usePacks((s) => s.listState)
  const nothing = bibles.length === 0 && hymnals.length === 0
  return (
    <div className="flex flex-col gap-3" data-slot="add-packs">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold">Add more</h3>
        <span className="text-compact text-text-2">One press each</span>
      </div>
      <ListProblem what="Bibles and hymnals" />
      {nothing && <ListNote count={0} what="Bibles and hymnals" every="Bible and hymnal" />}
      {bibles.length > 0 && (
        <ul
          aria-label="Bibles you can add"
          className="grid grid-cols-4 gap-2.5 p-0.5 tight:grid-cols-3"
        >
          {bibles.map((b) => (
            <Tile key={b.abbreviation}>
              <span
                className="truncate font-display text-2xl leading-none font-semibold"
                title={b.abbreviation}
              >
                {b.abbreviation}
              </span>
              <span className="line-clamp-2 text-compact text-text-2">{b.title}</span>
              <div className="mt-auto flex pt-2">
                <BibleAction bible={b} />
              </div>
            </Tile>
          ))}
        </ul>
      )}
      {hymnals.length > 0 && (
        <ul aria-label="Hymnals you can add" className="grid grid-cols-2 gap-2.5 p-0.5">
          {hymnals.map((h) => (
            <Tile key={h.id}>
              <span
                className="truncate font-display text-xl leading-tight font-semibold"
                title={h.name}
              >
                {h.name}
              </span>
              <span className="truncate text-compact text-text-2">{hymnalLine(h)}</span>
              <div className="mt-auto flex pt-2">
                <HymnalAction hymnal={h} />
              </div>
            </Tile>
          ))}
        </ul>
      )}
      {state === "done" && !nothing && (bibles.length === 0 || hymnals.length === 0) && (
        <p className="text-compact text-text-2">
          Every {bibles.length === 0 ? "Bible" : "hymnal"} Hark offers is on this computer.
        </p>
      )}
    </div>
  )
}

function Row({
  title,
  detail,
  note,
  action,
}: {
  title: string
  detail: string
  /** A line under the detail, such as who holds the rights. */
  note?: string
  action: ReactNode
}) {
  return (
    <li className="flex items-center gap-4 rounded-tile bg-inset px-4 py-3 text-text">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold">{title}</span>
        <span className="truncate text-compact text-text-2" title={detail}>
          {detail}
        </span>
        {note && (
          <span className="line-clamp-2 text-compact text-text-2" title={note}>
            {note}
          </span>
        )}
      </div>
      <div className="flex w-44 shrink-0 justify-end">{action}</div>
    </li>
  )
}

/** Settings > Bible version: one row each, with its language and licence. */
export function AddBibleRows() {
  useWatchList()
  const bibles = useAddableBibles()
  return (
    <div className="flex flex-col gap-2" data-slot="add-bibles">
      <ListProblem what="Bibles" />
      <ListNote count={bibles.length} what="Bibles" every="Bible" />
      {bibles.length > 0 && (
        <ul aria-label="Bibles you can add" className="flex flex-col gap-2">
          {bibles.map((b) => (
            <Row
              key={b.abbreviation}
              title={b.title}
              detail={`${b.abbreviation} · ${languageName(b.language)} · ${b.license}`}
              action={<BibleAction bible={b} />}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

/** Manage hymnals: one row each, with its size, languages and licence. */
export function AddHymnalRows() {
  useWatchList()
  const hymnals = useAddableHymnals()
  return (
    <div className="flex flex-col gap-2" data-slot="add-hymnals">
      <ListProblem what="hymnals" />
      <ListNote count={hymnals.length} what="hymnals" every="hymnal" />
      {hymnals.length > 0 && (
        <ul aria-label="Hymnals you can add" className="flex flex-col gap-2">
          {hymnals.map((h) => (
            <Row
              key={h.id}
              title={h.name}
              detail={hymnalLine(h)}
              note={h.license}
              action={<HymnalAction hymnal={h} />}
            />
          ))}
        </ul>
      )}
    </div>
  )
}
