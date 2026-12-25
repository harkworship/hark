/** Looks: the built-in and own themes to start from. */
import type { LookFeel, Look } from "../looks"
import { themeUi, useThemeUi } from "../studio-ui"
import { SAMPLES } from "../samples"
import type { ReactNode } from "react"
import { useMemo, useState } from "react"
import { lookTileTheme, lookChorusTileTheme, TILE_CHORUS, TILE_ONE } from "../tiles"
import { tryLook, hoverLook, unhoverLook, askToLeave, openTheme, newTheme } from "../actions"
import { cn } from "@/lib/utils"
import { ThemeThumb } from "../thumb"
import {
  CheckIcon,
  EllipsisIcon,
  FolderOpenIcon,
  Trash2Icon,
  SearchIcon,
  PlusIcon,
} from "lucide-react"
import { StudioMenu, Chip, Section, Helper } from "../../shell"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { lookKey, draftLookKey, STOCK_LOOKS, ownLooks } from "../looks"
import { SONG_LOOKS } from "../song-looks"
import { menuOpen } from "./menu"

// Looks

const LOOK_CHIPS: { id: LookFeel | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "calm", label: "Calm" },
  { id: "bold", label: "Bold" },
  { id: "classic", label: "Classic" },
]

/** The slide a look tile shows: a verse, or a hymn's first slide in the Song designer. */
const tileVerse = (s: ReturnType<typeof themeUi.get>) =>
  s.mode === "song" ? s.samples[0]!.verse : SAMPLES[0]!.verse

function LookTile({
  look,
  on,
  picked,
  menu,
}: {
  look: Look
  /** The look the open theme wears, which has the tick. */
  on: boolean
  /** The look on the stage, which has the ring: the one being tried, or else the ticked one. */
  picked: boolean
  /** A menu button beside the name, for your own themes. */
  menu?: ReactNode
}) {
  const verse = useThemeUi(tileVerse)
  const song = useThemeUi((s) => s.mode === "song")
  // The theme all verses or all hymns use now, whichever one is open.
  const isDefault = useBroadcastStore(
    (s) => (song ? s.songThemeId : s.scriptureThemeId) === look.id,
  )
  // A song look tile shows one hymn line big enough to read, and its chorus line.
  const theme = useMemo(() => (song ? lookTileTheme(look.source) : look.source), [song, look])
  const chorus = useMemo(
    () => (song ? { theme: lookChorusTileTheme(look.source), verse: TILE_CHORUS } : undefined),
    [song, look],
  )
  // A button sizes to its content unless told otherwise. Inside the box with
  // the menu it would grow to the whole name, so it fills its column instead.
  const tile = (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={`${look.name}, ${look.feel}${isDefault ? ", default" : ""}${on && !picked ? ", in use" : ""}`}
      onClick={() => {
        if (on && !themeUi.get().trial) return
        tryLook(look)
      }}
      // Resting on a tile previews it on the stage. One change in, one out.
      onPointerEnter={() => hoverLook(look)}
      onPointerLeave={() => unhoverLook(look.id)}
      onFocus={() => hoverLook(look)}
      onBlur={() => unhoverLook(look.id)}
      className="group flex w-full min-w-0 flex-col gap-1.5 rounded-tile text-left outline-none focus-visible:shadow-focus"
    >
      <span className="relative block">
        <span
          className={cn(
            "block overflow-hidden rounded-md ring-offset-2 ring-offset-surface group-hover:ring-1 group-hover:ring-text-3",
            picked && "ring-2 ring-chalk group-hover:ring-2 group-hover:ring-chalk",
          )}
        >
          <ThemeThumb theme={theme} verse={song ? TILE_ONE : verse} over={chorus} width={136} />
        </span>
        {isDefault && (
          <span
            className={cn(
              "absolute rounded-full bg-chalk px-2 py-0.5 text-2xs font-semibold text-ink",
              song ? "-top-2 -left-2 shadow-[0_0_0_2px_var(--color-surface)]" : "top-1.5 left-1.5",
            )}
          >
            Default
          </span>
        )}
        {on && (
          <span
            data-testid="look-check"
            className={cn(
              "absolute flex items-center justify-center rounded-full bg-chalk text-ink",
              // In the Song designer both badges sit on the corners, clear of the words.
              song
                ? "-top-2 -right-2 size-5 shadow-[0_0_0_2px_var(--color-surface)]"
                : "top-1.5 right-1.5 size-6",
            )}
          >
            <CheckIcon className={song ? "size-3.5" : "size-4"} aria-hidden />
          </span>
        )}
      </span>
      {/* A long name is cut short. Its tooltip and the tile's label keep all of it. */}
      <span
        data-tile-name
        title={look.name}
        className={cn("truncate text-[14px] leading-5 font-semibold text-text", menu && "pr-9")}
      >
        {look.name}
      </span>
      <span className={cn("-mt-1.5 text-compact leading-5 text-text-2", menu && "pr-9")}>
        {look.feel}
      </span>
    </button>
  )
  if (!menu) return tile
  return (
    <div className="relative min-w-0">
      {tile}
      <span className="absolute right-0 bottom-1">{menu}</span>
    </div>
  )
}

/** Open, make the default or delete one of your own themes. The open one can't be deleted, and the menu says so. */
function OwnThemeMenu({ look }: { look: Look }) {
  const song = useThemeUi((s) => s.mode === "song")
  const isOpen = useBroadcastStore((s) => s.editingThemeId === look.id)
  const kind = song ? "song" : "scripture"
  return (
    <StudioMenu
      align="end"
      title={isOpen ? "Open another theme to delete this one" : undefined}
      onOpenChange={menuOpen}
      trigger={
        <Button
          type="button"
          aria-label={`${look.name} options`}
          variant="ghost"
          size="icon-sm"
          className="text-text-2 hover:text-text"
        >
          <EllipsisIcon className="size-4" aria-hidden />
        </Button>
      }
      spec={() => {
        const s = useBroadcastStore.getState()
        const isDefault = (song ? s.songThemeId : s.scriptureThemeId) === look.id
        const use = {
          label: song ? "Use for all hymns" : "Use for Scripture",
          checked: isDefault,
          onSelect: () => !isDefault && s.setDefaultTheme(kind, look.id),
        }
        const bin = {
          label: "Delete theme",
          icon: Trash2Icon,
          onSelect: () => themeUi.set({ deleting: look.id }),
          disabled: isOpen,
        }
        if (isOpen) return [use, "separator", bin]
        return [
          {
            label: "Open in the studio",
            icon: FolderOpenIcon,
            onSelect: () => askToLeave(() => openTheme(look.id)),
          },
          use,
          "separator",
          bin,
        ]
      }}
    />
  )
}

/**
 * The look the draft wears, as an id. Each look's key is made once per list.
 * A new theme starts as a copy, so when two look the same it is the open one.
 */
function useCurrentLook(looks: Look[], song: boolean): string | null {
  const keys = useMemo(
    () => looks.map((l) => [l.id, lookKey(l.source, song)] as const),
    [looks, song],
  )
  return useBroadcastStore((s) => {
    if (!s.draftTheme) return null
    const key = draftLookKey(s.draftTheme, song)
    const same = keys.filter(([, k]) => k === key).map(([id]) => id)
    return same.find((id) => id === s.editingThemeId) ?? same[0] ?? null
  })
}

export function LooksDrawer() {
  const themes = useBroadcastStore((s) => s.themes)
  const trialId = useThemeUi((s) => s.trial?.id ?? null)
  const song = useThemeUi((s) => s.mode === "song")
  const [query, setQuery] = useState("")
  const [chip, setChip] = useState<LookFeel | "all">("all")
  const stock = song ? SONG_LOOKS : STOCK_LOOKS
  const own = useMemo(() => ownLooks(themes), [themes])
  const all = useMemo(() => [...own, ...stock], [own, stock])
  const current = useCurrentLook(all, song)
  const stage = trialId ?? current
  const q = query.trim().toLowerCase()
  const keep = (l: Look) =>
    (!q || `${l.name} ${l.feel}`.toLowerCase().includes(q)) &&
    (chip === "all" || l.tags.includes(chip))
  const mine = own.filter(keep)
  const theirs = stock.filter(keep)
  return (
    <>
      {song && (
        <p className="mb-3 text-compact leading-[18px] text-text-2">
          A look sets background, fonts and colours. Layouts set placement.
        </p>
      )}
      <label className="flex h-10 items-center gap-2 rounded-full bg-inset px-3 focus-within:shadow-focus">
        <SearchIcon className="size-4 text-text-3" aria-hidden />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder="Search looks"
          aria-label="Search looks"
          className="min-w-0 flex-1 bg-transparent text-[14px] text-text shadow-none outline-none placeholder:text-text-3"
        />
      </label>
      <div className="mt-3 flex gap-2" role="group" aria-label="Feel">
        {LOOK_CHIPS.map((c) => (
          <Chip key={c.id} on={chip === c.id} onClick={() => setChip(c.id)}>
            {c.label}
          </Chip>
        ))}
      </div>
      <Section
        title="Your themes"
        action={
          <Button variant="secondary" size="sm" onClick={newTheme}>
            <PlusIcon />
            New theme
          </Button>
        }
      >
        {mine.length > 0 ? (
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            {mine.map((l) => (
              <LookTile
                key={l.id}
                look={l}
                on={l.id === current}
                picked={l.id === stage}
                menu={<OwnThemeMenu look={l} />}
              />
            ))}
          </div>
        ) : (
          <Helper>
            {own.length > 0
              ? "None of your themes match."
              : "New theme saves a copy of this look as your own."}
          </Helper>
        )}
      </Section>
      {theirs.length > 0 && (
        <Section title={song ? "Song looks" : "All looks"}>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            {theirs.map((l) => (
              <LookTile key={l.id} look={l} on={l.id === current} picked={l.id === stage} />
            ))}
          </div>
        </Section>
      )}
      {mine.length === 0 && theirs.length === 0 && <Helper>No look matches.</Helper>}
    </>
  )
}
