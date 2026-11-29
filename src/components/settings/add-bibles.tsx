import { useEffect } from "react"
import { PlusIcon, RotateCcwIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  biblePacks,
  languageName,
  packSize,
  useBiblePacks,
  watchList,
  type CatalogueBible,
} from "@/lib/bible-packs"
import { useBibleStore } from "@/stores/bible-store"

/**
 * Bibles from the hark-packs list that aren't on this computer yet, each one
 * press to add. Setup shows them as tiles, Settings > Bible version as rows.
 * An added Bible moves to the list of installed ones as soon as it lands.
 */

/** The list, without the Bibles already here, but keeping one that is still going in. */
function useAddable(): CatalogueBible[] {
  const list = useBiblePacks((s) => s.list)
  const adding = useBiblePacks((s) => s.adding)
  const here = useBibleStore((s) => s.translations)
  const have = new Set(here.map((t) => t.abbreviation.toLowerCase()))
  return list.filter((b) => adding[b.abbreviation] || !have.has(b.abbreviation.toLowerCase()))
}

/** While shown, fetch the list, and ask again while offline. */
function useWatchList() {
  useEffect(() => watchList(), [])
}

/** Add, how far it has got, or why it stopped. */
function PackAction({ bible }: { bible: CatalogueBible }) {
  const progress = useBiblePacks((s) => s.adding[bible.abbreviation])
  const stopped = useBiblePacks((s) => s.stopped[bible.abbreviation])
  const offline = useBiblePacks((s) => s.listState === "offline")

  if (progress) {
    const total = progress.total || bible.bytes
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
          aria-label={`${bible.abbreviation} download`}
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
          onClick={() => void biblePacks.add(bible.abbreviation)}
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
      aria-label={`Add ${bible.title}, ${packSize(bible.bytes)}`}
      onClick={() => void biblePacks.add(bible.abbreviation)}
    >
      <PlusIcon aria-hidden />
      Add · {packSize(bible.bytes)}
    </Button>
  )
}

/** Offline, or the list failed to load. Hark keeps asking either way. */
function ListProblem() {
  const state = useBiblePacks((s) => s.listState)
  const error = useBiblePacks((s) => s.listError)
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
          {state === "offline" ? "This computer is offline" : "The list of Bibles didn't load"}
        </span>
        <span className="text-compact text-text-2">
          {state === "offline"
            ? "Hark keeps checking. The Bibles you can add show up as soon as it is online."
            : error}
        </span>
      </div>
      {state === "failed" && (
        <Button variant="secondary" size="sm" onClick={() => void biblePacks.loadList()}>
          <RotateCcwIcon />
          Try again
        </Button>
      )}
    </div>
  )
}

/** Nothing to show yet, or nothing left to add. */
function ListNote({ count }: { count: number }) {
  const state = useBiblePacks((s) => s.listState)
  if (count > 0) return null
  if (state === "loading" || state === "idle") {
    return <p className="text-sm text-text-2">Looking for Bibles you can add…</p>
  }
  if (state === "done") {
    return <p className="text-sm text-text-2">Every Bible Hark offers is on this computer.</p>
  }
  return null
}

/** Setup's Bibles and songs step: tiles, four to a row. */
export function AddBibleTiles() {
  useWatchList()
  const bibles = useAddable()
  return (
    <div className="flex flex-col gap-3" data-slot="add-bibles">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold">Add more</h3>
        <span className="text-compact text-text-2">One press each</span>
      </div>
      <ListProblem />
      <ListNote count={bibles.length} />
      {bibles.length > 0 && (
        <ul className="grid grid-cols-4 gap-2.5 p-0.5 tight:grid-cols-3">
          {bibles.map((b) => (
            <li
              key={b.abbreviation}
              className="flex min-w-0 flex-col gap-1 rounded-tile bg-raised p-4 tight:p-3"
            >
              <span
                className="truncate font-display text-2xl leading-none font-semibold"
                title={b.abbreviation}
              >
                {b.abbreviation}
              </span>
              <span className="line-clamp-2 text-compact text-text-2">{b.title}</span>
              <div className="mt-auto flex pt-2">
                <PackAction bible={b} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Settings > Bible version: one row each, with its language and licence. */
export function AddBibleRows() {
  useWatchList()
  const bibles = useAddable()
  return (
    <div className="flex flex-col gap-2" data-slot="add-bibles">
      <ListProblem />
      <ListNote count={bibles.length} />
      {bibles.length > 0 && (
        <ul aria-label="Bibles you can add" className="flex flex-col gap-2">
          {bibles.map((b) => (
            <li
              key={b.abbreviation}
              className="flex items-center gap-4 rounded-tile bg-inset px-4 py-3 text-text"
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold">{b.title}</span>
                <span className="truncate text-compact text-text-2">
                  {b.abbreviation} · {languageName(b.language)} · {b.license}
                </span>
              </div>
              <div className="flex w-44 shrink-0 justify-end">
                <PackAction bible={b} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
