/** Choosing the logo from the Library, or bringing a file in for it. */
import { memo, useCallback, useMemo, useState, type KeyboardEvent, type ReactNode } from "react"
import { CheckIcon, FolderIcon, SearchIcon, TriangleAlertIcon } from "lucide-react"
import { RadioGroup as RadioGroupPrimitive } from "radix-ui"
import { fmtTime } from "@/components/panels/media-time"
import { Choice } from "@/components/search/parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DialogClose } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Loader } from "@/components/ui/loader"
import { importDecks } from "@/engine/deck-import"
import { chooseLogo, idOf, nameOf, type LogoItem } from "@/engine/logo"
import { pickFile } from "@/engine/pick"
import { IMAGE_EXTS, importMediaPaths, VIDEO_EXTS } from "@/hooks/use-media"
import { overOrUnder } from "@/lib/over-or-under"
import { visibleSlides } from "@/lib/presentation-migrate"
import { fold } from "@/lib/reference-parser"
import { cn } from "@/lib/utils"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { LogoPicture } from "./logo-picture"

type Kind = "all" | "image" | "video" | "deck"

const KINDS: { value: Kind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
  { value: "deck", label: "Presentations" },
]
const NONE: Record<Kind, string> = {
  all: "Nothing in your Library yet",
  image: "No images yet",
  video: "No videos yet",
  deck: "No presentations yet",
}
const KIND_NAMES = { image: "Picture", video: "Video", deck: "Presentation" }

const kindOf = (item: LogoItem) => (item.deck ? "deck" : item.media.kind)
const addedAt = (item: LogoItem) => (item.deck ? item.deck.createdAt : (item.media.addedAt ?? 0))

const DECK_EXTS = ["pptx", "harkpres"]

/** The tile of a file on its way in. No id in the Library looks like it. */
const ADDING = "adding"

/** Bring one file into the Library. Null when it didn't come in, which a notice says. */
async function importOne(path: string): Promise<LogoItem | null> {
  if (DECK_EXTS.some((ext) => path.toLowerCase().endsWith(`.${ext}`))) {
    const [deck] = await importDecks([path])
    return deck ? { deck } : null
  }
  const [media] = await importMediaPaths([path])
  return media ? { media } : null
}

/** Everything in the Library that can be the logo, newest first. */
function useCandidates(): LogoItem[] {
  const decks = usePresentationStore((s) => s.items)
  const media = useMediaStore((s) => s.items)
  return useMemo(
    () =>
      [...decks.map((deck) => ({ deck })), ...media.map((m) => ({ media: m }))].sort(
        (a: LogoItem, b: LogoItem) => addedAt(b) - addedAt(a),
      ),
    [decks, media],
  )
}

export function LogoPicker({
  inUse,
  onDone,
}: {
  /** The logo now, when there is one. */
  inUse: string | null
  onDone: () => void
}) {
  const items = useCandidates()
  const [picked, setPicked] = useState(inUse)
  const [kind, setKind] = useState<Kind>("all")
  const [query, setQuery] = useState("")
  const [adding, setAdding] = useState<string | null>(null)
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set())
  const markBroken = useCallback((id: string) => setBroken((was) => new Set(was).add(id)), [])

  const shown = useMemo(() => {
    const words = fold(query.trim())
    return items.filter(
      (item) => (kind === "all" || kindOf(item) === kind) && fold(nameOf(item)).includes(words),
    )
  }, [items, kind, query])

  const item = items.find((i) => idOf(i) === picked)
  const problem = !item
    ? null
    : broken.has(idOf(item))
      ? `Hark can't show ${nameOf(item)}.`
      : item.deck && visibleSlides(item.deck.slides).length === 0
        ? `${nameOf(item)} has no slides to show.`
        : null

  const addFile = async () => {
    const path = await pickFile([
      {
        name: "Pictures, videos and presentations",
        extensions: [...IMAGE_EXTS, ...VIDEO_EXTS, ...DECK_EXTS],
      },
    ])
    if (!path) return
    const before = picked
    setAdding(path.replace(/.*[\\/]/, "").replace(/\.[^.]+$/, ""))
    setPicked(ADDING)
    setKind("all")
    setQuery("")
    const added = await importOne(path)
    setAdding(null)
    // One picked meanwhile stays picked.
    setPicked((now) => (now !== ADDING ? now : added ? idOf(added) : before))
  }

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3 pb-2 short:pt-2">
        <Choice
          label="What to show"
          value={kind}
          options={KINDS}
          onChange={setKind}
          className="h-10 flex-nowrap rounded-full bg-control px-1"
        />
        <label className="flex h-10 min-w-40 flex-1 items-center gap-2 rounded-full bg-control px-3.5 has-focus-visible:shadow-focus">
          <SearchIcon aria-hidden className="size-4 shrink-0 text-text-2" />
          <input
            autoFocus
            type="text"
            aria-label="Search your Library"
            placeholder="Search your Library"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-text-dim"
          />
        </label>
        <Button variant="outline" disabled={adding !== null} onClick={() => void addFile()}>
          <FolderIcon />
          Import
        </Button>
      </div>
      {shown.length === 0 && adding === null ? (
        <Nothing
          title={query.trim() ? `Nothing matches "${query.trim()}"` : NONE[kind]}
          searched={query.trim() !== ""}
          onClear={() => setQuery("")}
        />
      ) : (
        <Tiles picked={picked} onPick={setPicked}>
          {adding !== null && <AddingTile name={adding} />}
          {shown.map((i) => (
            <Tile
              key={idOf(i)}
              {...i}
              inUse={idOf(i) === inUse}
              broken={broken.has(idOf(i))}
              onBroken={markBroken}
            />
          ))}
        </Tiles>
      )}
      <footer className="flex shrink-0 items-center gap-2 border-t border-card-edge py-3 pr-4 pl-6 short:py-2 tight:py-1.5">
        <p role="status" className="min-w-0 flex-1 truncate text-sm">
          {adding !== null && picked === ADDING ? (
            `Adding ${adding} to your Library`
          ) : problem ? (
            <span className="text-warning">{problem}</span>
          ) : item ? (
            `${nameOf(item)} · ${KIND_NAMES[kindOf(item)]}`
          ) : (
            "Nothing picked yet"
          )}
        </p>
        {inUse ? (
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        ) : (
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
        )}
        <Button
          disabled={!item || problem !== null}
          onClick={() => {
            if (!item) return
            chooseLogo(item)
            onDone()
          }}
        >
          <CheckIcon />
          Use as logo
        </Button>
      </footer>
    </>
  )
}

/**
 * The Library as tiles. The arrows move the pick, as in any radio group, and
 * up and down go by where the tiles are rather than by their order.
 */
function Tiles({
  picked,
  onPick,
  children,
}: {
  picked: string | null
  onPick: (id: string) => void
  children: ReactNode
}) {
  const upOrDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : null
    const from = (e.target as HTMLElement).closest<HTMLElement>("[role=radio]")
    if (!by || !from) return
    e.preventDefault()
    e.stopPropagation()
    const to = overOrUnder(
      [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")],
      from,
      by,
    )
    to.focus()
    onPick(to.dataset.id!)
  }
  return (
    <RadioGroupPrimitive.Root
      aria-label="Your Library"
      value={picked}
      onValueChange={onPick}
      onKeyDownCapture={upOrDown}
      className="relative grid min-h-0 flex-1 auto-rows-max grid-cols-4 gap-3 overflow-y-auto px-4 pt-1 pb-4"
    >
      {children}
    </RadioGroupPrimitive.Root>
  )
}

const TILE =
  "flex min-w-0 flex-col overflow-hidden rounded-xl bg-control text-left outline-none focus-visible:shadow-focus data-[state=checked]:ring-3 data-[state=checked]:ring-chalk"
const TILE_NAME = "truncate px-3 py-1 text-compact font-semibold"
const TILE_TAG = "absolute top-2 h-6 bg-black/60 px-2 text-compact font-medium text-white"

const Tile = memo(function Tile({
  inUse,
  broken,
  onBroken,
  ...item
}: LogoItem & { inUse: boolean; broken: boolean; onBroken: (id: string) => void }) {
  const [length, setLength] = useState<number>()
  const id = idOf(item)
  const slides = item.deck ? visibleSlides(item.deck.slides).length : 0
  const tag = slides > 1 ? `${slides} slides` : length ? fmtTime(length) : null
  return (
    <RadioGroupPrimitive.Item value={id} data-id={id} aria-label={nameOf(item)} className={TILE}>
      <span className="relative block h-[86px] overflow-hidden bg-black">
        {broken ? (
          <span className="grid size-full place-items-center bg-inset">
            <TriangleAlertIcon aria-hidden className="size-6 text-warning" />
          </span>
        ) : (
          <span className="absolute inset-x-0 top-1/2 block aspect-video -translate-y-1/2">
            <LogoPicture {...item} onLength={setLength} onBroken={() => onBroken(id)} />
          </span>
        )}
        {inUse && <Badge className={cn(TILE_TAG, "left-2")}>In use</Badge>}
        {tag && !broken && <Badge className={cn(TILE_TAG, "right-2")}>{tag}</Badge>}
      </span>
      <span className={TILE_NAME}>{nameOf(item)}</span>
    </RadioGroupPrimitive.Item>
  )
})

/** Hark can't say how far along an import is, so the tile doesn't pretend to. */
function AddingTile({ name }: { name: string }) {
  return (
    <RadioGroupPrimitive.Item value={ADDING} data-id={ADDING} aria-label={name} className={TILE}>
      <span className="flex h-[86px] flex-col items-center justify-center gap-2 bg-inset">
        <span className="font-display text-lg leading-none font-semibold">Adding…</span>
        <Loader size={24} />
      </span>
      <span className={TILE_NAME}>{name}</span>
    </RadioGroupPrimitive.Item>
  )
}

function Nothing({
  title,
  searched,
  onClear,
}: {
  title: string
  searched: boolean
  onClear: () => void
}) {
  return (
    <EmptyState
      object={searched ? "found" : "media"}
      title={title}
      detail={
        searched
          ? "Try fewer letters, or import the file."
          : "Import a picture, a video or a presentation to use as your logo."
      }
    >
      {searched && (
        <Button variant="secondary" onClick={onClear}>
          Clear search
        </Button>
      )}
    </EmptyState>
  )
}
