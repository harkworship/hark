/**
 * The library drawers: Looks, Text, Background, Brand and Layers. The Song
 * designer adds Layouts and Sections from ./song-drawers.
 */
import { useMemo, useState, type ReactNode } from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  FilmIcon,
  FolderOpenIcon,
  ImagePlusIcon,
  LockIcon,
  LockOpenIcon,
  PlusIcon,
  SearchIcon,
  TagIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UndoIcon,
  UploadIcon,
  WandSparklesIcon,
  XIcon,
} from "lucide-react"
import type { BroadcastTheme } from "@/types/broadcast"
import type { SlideGradient } from "@/types/presentation"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { isKitEmpty, useBrandStore } from "@/stores/brand-store"
import { pickThemeBackgroundImage, pickThemeBackgroundVideo } from "@/lib/theme-designer-files"
import { Chip, Helper, Section, StudioDrawer, StudioMenu, StudioPopover, Tip } from "../shell"
import { SliderRow, SwitchRow } from "../fields"
import { ColourPicker } from "../colour-picker"
import { DEFAULT_SWATCHES } from "../colour"
import { gradientFrom, sameGradient } from "../gradient"
import { themeUi, useThemeUi, type ThemeTab } from "./studio-ui"
import { draftLookKey, lookKey, ownLooks, STOCK_LOOKS, type Look, type LookFeel } from "./looks"
import { SONG_LOOKS } from "./song-looks"
import { LayoutsDrawer, SectionsDrawer, SongTextDrawer } from "./song-drawers"
import { BUNDLED_FONTS, FONT_PAIRS } from "./fonts"
import { SAMPLES } from "./samples"
import { ThemeThumb } from "./thumb"
import { lookChorusTileTheme, lookTileTheme, TILE_CHORUS, TILE_ONE } from "./tiles"
import { RoleRow } from "./role-row"
import {
  applyBrandKit,
  colourEdit,
  editorGradient,
  setBackgroundGradient,
  themeGradientCss,
  pickPhoto,
  setPhoto,
  themeColours,
  draft,
  edit,
  logoOf,
  placeLogo,
  addLabel,
  askToLeave,
  hoverLook,
  newTheme,
  openTheme,
  removeOverlay,
  setBackground,
  setLayer,
  setReference,
  step,
  tryLook,
  undo,
  unhoverLook,
  updateOverlay,
} from "./actions"

const TITLES: Record<ThemeTab, string> = {
  looks: "Looks",
  layouts: "Layouts",
  sections: "Sections",
  text: "Text",
  background: "Background",
  brand: "Brand",
  layers: "Layers",
}

const menuOpen = (o: boolean) => themeUi.set({ menuOpen: o })

// Looks

const LOOK_CHIPS: { id: LookFeel | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "calm", label: "Calm" },
  { id: "bold", label: "Bold" },
  { id: "classic", label: "Classic" },
]

/** The slide a look tile shows: a verse, or a hymn's first slide in the Song designer. */
const tileVerse = (s: ReturnType<typeof themeUi.get>) =>
  s.mode === "song" ? s.samples[0].verse : SAMPLES[0].verse

function LookTile({
  look,
  on,
  trying,
  menu,
}: {
  look: Look
  on: boolean
  trying: boolean
  /** A menu button beside the name, for your own themes. */
  menu?: ReactNode
}) {
  const verse = useThemeUi(tileVerse)
  const song = useThemeUi((s) => s.mode === "song")
  // A song look tile shows one hymn line big enough to read, and its chorus line.
  const theme = useMemo(() => (song ? lookTileTheme(look.source) : look.source), [song, look])
  const chorus = useMemo(
    () => (song ? { theme: lookChorusTileTheme(look.source), verse: TILE_CHORUS } : undefined),
    [song, look],
  )
  const picked = on || trying
  // A button sizes to its content unless told otherwise. Inside the box with
  // the menu it would grow to the whole name, so it fills its column instead.
  const tile = (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={`${look.name}, ${look.feel}`}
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
        {picked && (
          <span
            data-testid="look-check"
            className={cn(
              "absolute flex items-center justify-center rounded-full bg-chalk text-ink",
              // In the Song designer the badge sits on the corner, clear of the words.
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

/** Open, make the default or delete one of your own themes. */
function OwnThemeMenu({ look }: { look: Look }) {
  const song = useThemeUi((s) => s.mode === "song")
  const kind = song ? "song" : "scripture"
  return (
    <StudioMenu
      align="end"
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
        return [
          {
            label: "Open in the studio",
            icon: FolderOpenIcon,
            onSelect: () => askToLeave(() => openTheme(look.id)),
          },
          {
            label: song ? "Use for all hymns" : "Use for Scripture",
            checked: isDefault,
            onSelect: () => !isDefault && s.setDefaultTheme(kind, look.id),
          },
          "separator",
          {
            label: "Delete theme",
            icon: Trash2Icon,
            onSelect: () => themeUi.set({ deleting: look.id }),
          },
        ]
      }}
    />
  )
}

/** The look the draft wears, as an id. Each look's key is made once per list. */
function useCurrentLook(looks: Look[], song: boolean): string | null {
  const keys = useMemo(
    () => looks.map((l) => [l.id, lookKey(l.source, song)] as const),
    [looks, song],
  )
  return useBroadcastStore((s) => {
    if (!s.draftTheme) return null
    const key = draftLookKey(s.draftTheme, song)
    return keys.find(([, k]) => k === key)?.[0] ?? null
  })
}

function LooksDrawer() {
  const themes = useBroadcastStore((s) => s.themes)
  const editingId = useBroadcastStore((s) => s.editingThemeId)
  const trialId = useThemeUi((s) => s.trial?.id ?? null)
  const song = useThemeUi((s) => s.mode === "song")
  const [query, setQuery] = useState("")
  const [chip, setChip] = useState<LookFeel | "all">("all")
  const stock = song ? SONG_LOOKS : STOCK_LOOKS
  const own = useMemo(() => ownLooks(themes, editingId), [themes, editingId])
  const all = useMemo(() => [...own, ...stock], [own, stock])
  const current = useCurrentLook(all, song)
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
                trying={l.id === trialId}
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
              <LookTile key={l.id} look={l} on={l.id === current} trying={l.id === trialId} />
            ))}
          </div>
        </Section>
      )}
      {mine.length === 0 && theirs.length === 0 && <Helper>No look matches.</Helper>}
    </>
  )
}

// Text

/** The reference is "Smaller" at this share of the verse size. */
const SMALLER = 0.6

function TextDrawer() {
  const verse = useBroadcastStore((s) => s.draftTheme?.verseText)
  const reference = useBroadcastStore((s) => s.draftTheme?.reference)
  const numbers = useBroadcastStore((s) => s.draftTheme?.verseNumbers.visible ?? true)
  const hasLogo = useBroadcastStore((s) => !!logoOf(s.draftTheme))
  const hasLabel = useBroadcastStore((s) => !!s.draftTheme?.label)
  if (!verse || !reference) return null
  const same = reference.fontSize === verse.fontSize
  return (
    <>
      <Section title="Scripture text">
        <div className="flex flex-col gap-2">
          <RoleRow role="verse" title="Verse text" style={verse} />
          <RoleRow role="reference" title="Reference" style={reference}>
            <div className="flex items-center gap-2 px-3 pt-1 pb-2" role="group" aria-label="Size">
              <span className="mr-auto text-compact text-text-2">Size</span>
              <Chip
                on={same}
                onClick={() => setReference({ fontSize: verse.fontSize })}
                className="h-8"
              >
                Same as verse
              </Chip>
              <Chip
                on={!same}
                onClick={() =>
                  setReference({ fontSize: Math.max(12, Math.round(verse.fontSize * SMALLER)) })
                }
                className="h-8"
              >
                Smaller
              </Chip>
            </div>
          </RoleRow>
        </div>
        <SwitchRow
          label="Verse numbers"
          checked={numbers}
          onChange={(visible) =>
            edit((t) => ({ ...t, verseNumbers: { ...t.verseNumbers, visible } }))
          }
        />
        {/* Both show on every scripture slide. */}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button variant="outline" className="min-w-0 px-2" onClick={addLabel}>
            <TagIcon />
            {hasLabel ? "Pick label" : "Add a label"}
          </Button>
          <Button
            variant="outline"
            className="min-w-0 px-2"
            onClick={async () => {
              const src = await pickThemeBackgroundImage()
              if (src) {
                placeLogo(src)
                themeUi.set({ sel: "logo" })
              }
            }}
          >
            <ImagePlusIcon />
            {hasLogo ? "Replace logo" : "Add the logo"}
          </Button>
        </div>
      </Section>
      <Section title="Font combinations">
        <div className="grid grid-cols-2 gap-3">
          {FONT_PAIRS.map((p) => {
            const on = verse.fontFamily === p.verse && reference.fontFamily === p.reference
            return (
              <button
                key={p.name}
                type="button"
                aria-pressed={on}
                aria-label={`${p.name}: ${p.verse} with ${p.reference}`}
                onClick={() =>
                  edit((t) => ({
                    ...t,
                    verseText: { ...t.verseText, fontFamily: p.verse },
                    reference: { ...t.reference, fontFamily: p.reference },
                  }))
                }
                className={cn(
                  "flex h-24 flex-col justify-center rounded-md bg-control px-3 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus",
                  on && "ring-2 ring-chalk",
                )}
              >
                <span
                  className="text-[26px] leading-8 text-text"
                  style={{ fontFamily: `"${p.verse}"` }}
                >
                  {p.name}
                </span>
                <span
                  className="text-compact text-text-2"
                  style={{ fontFamily: `"${p.reference}"` }}
                >
                  John 3:16
                </span>
              </button>
            )
          })}
        </div>
      </Section>
    </>
  )
}

// Background

const twoStops = (
  type: SlideGradient["type"],
  angle: number,
  from: string,
  to: string,
): SlideGradient => ({
  type,
  angle,
  stops: [
    { color: from, position: 0 },
    { color: to, position: 100 },
  ],
})

/** Gradients in the editor's terms: the angle turns from the top, as in CSS. */
const GRADIENTS: { name: string; gradient: SlideGradient }[] = [
  { name: "Midnight", gradient: twoStops("radial", 0, "#1a1a3e", "#0a0a1a") },
  { name: "Ember", gradient: twoStops("linear", 180, "#3a1c12", "#0d0806") },
  { name: "Deep sea", gradient: twoStops("linear", 160, "#0f3d3e", "#05121a") },
  { name: "Dawn", gradient: twoStops("linear", 180, "#f6efdf", "#e2c9a6") },
  { name: "Plum", gradient: twoStops("radial", 0, "#3b2257", "#0e0716") },
  { name: "Slate", gradient: twoStops("linear", 180, "#2b3440", "#0c0f13") },
]

function setVideo(path: string) {
  edit((t) => ({
    ...t,
    background: {
      ...t.background,
      type: "video",
      video: { path, fit: "cover", loop: true, mute: true },
    },
  }))
}

function BackgroundDrawer() {
  const bg = useBroadcastStore((s) => s.draftTheme?.background)
  const uploads = useThemeUi((s) => s.uploads)
  const brandColours = useBrandStore((s) => s.colours)
  if (!bg) return null
  const picture = bg.type === "image" || bg.type === "video"
  const gradient = bg.type === "gradient" && bg.gradient ? editorGradient(bg.gradient) : null
  // The photo already on the theme counts as an upload, so it can be put back.
  const photos = [
    ...(bg.image?.url ? [{ kind: "image" as const, src: bg.image.url }] : []),
    ...(bg.video?.path ? [{ kind: "video" as const, src: bg.video.path }] : []),
    ...uploads,
  ].filter((u, i, all) => all.findIndex((x) => x.src === u.src) === i)
  const colours = [...brandColours, ...DEFAULT_SWATCHES.slice(0, 18)].filter(
    (c, i, all) => all.indexOf(c) === i,
  )
  return (
    <>
      <Section title="Your photos and videos">
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            onClick={async () => {
              const src = await pickPhoto()
              if (src) setPhoto(src)
            }}
          >
            <UploadIcon />
            Photo
          </Button>
          <Button
            variant="outline"
            onClick={async () => {
              const path = await pickThemeBackgroundVideo()
              if (!path) return
              const { uploads: list } = themeUi.get()
              themeUi.set({
                uploads: [{ kind: "video" as const, src: path }, ...list].slice(0, 24),
              })
              setVideo(path)
            }}
          >
            <FilmIcon />
            Video
          </Button>
        </div>
        {photos.length > 0 && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            {photos.map((u) => {
              const on =
                (u.kind === "image" && bg.type === "image" && bg.image?.url === u.src) ||
                (u.kind === "video" && bg.type === "video" && bg.video?.path === u.src)
              const name = u.kind === "video" ? (u.src.split(/[\\/]/).pop() ?? "Video") : "Photo"
              return (
                <button
                  key={u.src.slice(0, 64) + u.src.length}
                  type="button"
                  aria-pressed={on}
                  aria-label={u.kind === "video" ? `Video ${name}` : "Uploaded photo"}
                  onClick={() => (u.kind === "image" ? setPhoto(u.src) : setVideo(u.src))}
                  className={cn(
                    "flex aspect-video items-center justify-center overflow-hidden rounded-sm bg-control outline-none hover:ring-1 hover:ring-text-3 focus-visible:shadow-focus",
                    on && "ring-2 ring-chalk hover:ring-2 hover:ring-chalk",
                  )}
                >
                  {u.kind === "image" ? (
                    <img src={u.src} alt="" className="size-full object-cover" />
                  ) : (
                    <span className="flex flex-col items-center gap-1 px-2 text-compact text-text-2">
                      <FilmIcon className="size-5" aria-hidden />
                      <span className="max-w-full truncate">{name}</span>
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        {picture && (
          <Button
            variant="secondary"
            className="mt-3 w-full"
            onClick={() => themeUi.set({ sel: "background", panel: "adjust" })}
          >
            <SlidersHorizontalIcon />
            Adjust photo
          </Button>
        )}
      </Section>
      <Section title="Colours">
        <div className="grid grid-cols-6 gap-2">
          {colours.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Colour ${c}`}
              aria-pressed={bg.type === "solid" && bg.color.toLowerCase() === c}
              onClick={() => setBackground({ type: "solid", color: c })}
              className={cn(
                "size-9 rounded-full border border-control-line outline-none focus-visible:shadow-focus",
                bg.type === "solid" &&
                  bg.color.toLowerCase() === c &&
                  "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
              )}
              style={{ background: c }}
            />
          ))}
          <StudioPopover
            label="More colours"
            className="w-80"
            onOpenChange={menuOpen}
            trigger={
              <Button
                type="button"
                aria-label="More colours"
                variant="outline"
                size="icon"
                className="size-9 border-field-edge"
              >
                <PlusIcon className="size-4" />
              </Button>
            }
          >
            <ColourPicker
              value={bg.type === "solid" ? bg.color : "#000000"}
              onChange={colourEdit((color) => setBackground({ type: "solid", color }, false))}
              documentColours={themeColours(draft())}
            />
          </StudioPopover>
        </div>
      </Section>
      <Section
        title="Gradients"
        action={
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              if (!gradient) setBackgroundGradient(gradientFrom(bg.color))
              themeUi.set({ sel: "background", panel: "colour" })
            }}
          >
            {gradient ? <SlidersHorizontalIcon /> : <PlusIcon />}
            {gradient ? "Edit" : "Make your own"}
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-2">
          {GRADIENTS.map((g) => {
            // Before the editor, presets were saved with the angle as written here.
            const on =
              !!gradient &&
              (sameGradient(gradient, g.gradient) || sameGradient(bg.gradient!, g.gradient))
            return (
              <button
                key={g.name}
                type="button"
                aria-label={`Gradient ${g.name}`}
                aria-pressed={on}
                onClick={() => setBackgroundGradient(g.gradient)}
                className={cn(
                  "flex aspect-video items-end rounded-sm border border-control-line p-1.5 outline-none focus-visible:shadow-focus",
                  on && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
                )}
                style={{ background: themeGradientCss(g.gradient) }}
              >
                <span className="rounded-chip bg-ink/70 px-1.5 text-compact text-text">
                  {g.name}
                </span>
              </button>
            )
          })}
        </div>
      </Section>
      <Section title="Over the camera">
        <Button
          variant="outline"
          aria-pressed={bg.type === "transparent"}
          className={cn("w-full", bg.type === "transparent" && "ring-2 ring-chalk")}
          onClick={() => setBackground({ type: "transparent" })}
        >
          No background
        </Button>
        <Helper>Leaves the screen see-through so the words sit over the camera.</Helper>
      </Section>
    </>
  )
}

// Brand

function BrandFontMenu({ role, value }: { role: "verse" | "reference"; value: string | null }) {
  const label = role === "verse" ? "Verse font" : "Reference font"
  return (
    <StudioMenu
      onOpenChange={menuOpen}
      title={label}
      trigger={
        <button
          type="button"
          aria-label={`${label}: ${value ?? "Not set"}`}
          className="flex h-11 w-full items-center justify-between rounded-sm bg-control px-3 text-left text-[14px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
        >
          <span className="text-text-2">{label}</span>
          <span style={value ? { fontFamily: `"${value}"` } : undefined}>{value ?? "Not set"}</span>
        </button>
      }
      spec={() => {
        const t = draft()
        const fonts = useBrandStore.getState().fonts
        const set = (f: string | null) => useBrandStore.getState().setFonts({ ...fonts, [role]: f })
        const themeFont = role === "verse" ? t?.verseText.fontFamily : t?.reference.fontFamily
        return [
          ...BUNDLED_FONTS.map((f) => ({
            label: f.family,
            checked: f.family === value,
            onSelect: () => set(f.family),
          })),
          ...(themeFont && !BUNDLED_FONTS.some((f) => f.family === themeFont)
            ? [{ label: `${themeFont} (this theme)`, onSelect: () => set(themeFont) }]
            : []),
          "separator" as const,
          { label: "Not set", checked: value === null, onSelect: () => set(null) },
        ]
      }}
    />
  )
}

function BrandDrawer() {
  const logo = useBrandStore((s) => s.logo)
  const colours = useBrandStore((s) => s.colours)
  const fonts = useBrandStore((s) => s.fonts)
  const applied = useThemeUi((s) => s.brandApplied)
  const empty = isKitEmpty({ logo, colours, fonts })
  const [adding, setAdding] = useState("#d9b38c")
  return (
    <>
      <Section
        title="Logo"
        action={
          <Button
            variant="link"
            size="sm"
            onClick={async () => {
              const src = await pickThemeBackgroundImage()
              if (src) useBrandStore.getState().setLogo(src)
            }}
          >
            Upload
          </Button>
        }
      >
        {logo ? (
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Put the logo on this theme"
              onClick={() => {
                placeLogo(logo)
                themeUi.set({ sel: "logo" })
              }}
              className="flex size-20 items-center justify-center rounded-sm bg-control p-2 outline-none hover:ring-1 hover:ring-text-3 focus-visible:shadow-focus"
            >
              <img src={logo} alt="" className="max-h-full max-w-full object-contain" />
            </button>
            <div className="flex flex-col items-start gap-1">
              <span className="text-compact text-text-2">Click to put it on this theme.</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => useBrandStore.getState().setLogo(null)}
              >
                <Trash2Icon />
                Remove from kit
              </Button>
            </div>
          </div>
        ) : (
          <Helper>Upload the church logo once and use it on any theme.</Helper>
        )}
      </Section>
      <Section title="Church colours">
        <div className="flex flex-wrap gap-2">
          {colours.map((c) => (
            <span key={c} className="group relative">
              <span
                className="block size-9 rounded-full border border-control-line"
                style={{ background: c }}
                aria-hidden
              />
              <Tip label={`Remove ${c}`}>
                <button
                  type="button"
                  aria-label={`Remove ${c}`}
                  onClick={() => useBrandStore.getState().removeColour(c)}
                  className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full bg-chalk text-ink outline-none focus-visible:shadow-focus"
                >
                  <XIcon className="size-3" />
                </button>
              </Tip>
            </span>
          ))}
          <StudioPopover
            label="Add a church colour"
            className="w-80"
            onOpenChange={menuOpen}
            trigger={
              <Button
                type="button"
                aria-label="Add a church colour"
                variant="outline"
                size="icon"
                className="size-9 border-field-edge"
              >
                <PlusIcon className="size-4" />
              </Button>
            }
          >
            <ColourPicker
              value={adding}
              onChange={(hex) => setAdding(hex)}
              documentColours={themeColours(draft())}
            />
            <Button
              className="mt-3 w-full"
              onClick={() => useBrandStore.getState().addColour(adding)}
            >
              Add {adding}
            </Button>
          </StudioPopover>
        </div>
      </Section>
      <Section title="Fonts">
        <div className="flex flex-col gap-2">
          <BrandFontMenu role="verse" value={fonts.verse} />
          <BrandFontMenu role="reference" value={fonts.reference} />
        </div>
      </Section>
      <div className="mt-6">
        {applied ? (
          <div className="flex items-center justify-between gap-2 rounded-md bg-control px-3 py-2">
            <span className="text-[14px] text-text">Brand kit applied.</span>
            <Button variant="secondary" size="sm" onClick={undo}>
              <UndoIcon />
              Undo
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            className="w-full"
            disabled={empty}
            onClick={() => applyBrandKit()}
          >
            <WandSparklesIcon />
            Apply brand kit to this theme
          </Button>
        )}
        <Helper>
          {empty
            ? "Add a logo, a colour or a font first."
            : "Sets the fonts, the reference colour and the logo in one go. Undo puts it back."}
        </Helper>
      </div>
    </>
  )
}

// Layers

interface LayerRow {
  id: string
  /** The key in theme.layers. */
  layer: string
  /** What a click on the row picks, or null for a row that can't be picked. */
  sel: string | null
  name: string
  fixed?: boolean
  /** Set on the logo row: true when it sits in front of the words. */
  front?: boolean
  /** A shape or a second picture from an older theme. It can be hidden or removed. */
  extra?: boolean
}

const SHAPE_NAMES = { rect: "Rectangle", ellipse: "Ellipse", line: "Line" } as const

/** Rows for the overlays that are not the logo, top first, numbered when names repeat. */
function extraRows(t: BroadcastTheme, logoId: string | null): { row: LayerRow; front: boolean }[] {
  const others = (t.overlays ?? []).filter((o) => o.id !== logoId)
  const seen = new Map<string, number>()
  return [...others]
    .sort((a, b) => b.zIndex - a.zIndex)
    .map((o) => {
      const base = o.type === "shape" ? SHAPE_NAMES[o.shape] : "Picture"
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      const count = others.filter((x) =>
        x.type === "shape" ? SHAPE_NAMES[x.shape] === base : base === "Picture",
      ).length
      return {
        row: {
          id: o.id,
          layer: o.id,
          sel: null,
          name: count > 1 ? `${base} ${n}` : base,
          extra: true,
        },
        front: o.layer === "front",
      }
    })
}

function layerRows(t: BroadcastTheme, song: boolean): LayerRow[] {
  const logo = logoOf(t)
  const front = logo?.layer !== "behind"
  const logoRow: LayerRow[] = logo
    ? [{ id: "logo", layer: logo.id, sel: "logo", name: "Logo", front }]
    : []
  const extras = extraRows(t, logo?.id ?? null)
  const words: LayerRow[] = [
    ...(t.label
      ? [{ id: "label", layer: "label", sel: "label", name: t.label.text || "Label", fixed: true }]
      : []),
    {
      id: "reference",
      layer: "reference",
      sel: "reference",
      name: song ? "Title" : "Reference",
      fixed: true,
    },
    {
      id: "verse",
      layer: "verse",
      sel: "verse",
      name: song ? "Lyrics" : "Verse text",
      fixed: true,
    },
  ]
  const under: LayerRow[] = [
    { id: "shade", layer: "shade", sel: "shade", name: "Shade" },
    { id: "background", layer: "background", sel: "background", name: "Background" },
  ]
  // Overlays behind the words still sit over the shade, as the output draws them.
  return [
    ...(front ? logoRow : []),
    ...extras.filter((e) => e.front).map((e) => e.row),
    ...words,
    ...(front ? [] : logoRow),
    ...extras.filter((e) => !e.front).map((e) => e.row),
    ...under,
  ]
}

/**
 * What the layer rows show, as a string. A drag moves an overlay or the label
 * without changing it, so the drawer does not render on each pointer move.
 */
function rowsSignature(t: BroadcastTheme): string {
  return JSON.stringify([
    (t.overlays ?? []).map((o) => [
      o.id,
      o.type,
      o.type === "shape" ? o.shape : (o.role ?? ""),
      o.layer,
      o.zIndex,
    ]),
    t.label ? t.label.text : null,
  ])
}

const ROW_BUTTON = "size-9 text-text-2"

function LayersDrawer() {
  const signature = useBroadcastStore((s) => (s.draftTheme ? rowsSignature(s.draftTheme) : null))
  const states = useBroadcastStore((s) => s.draftTheme?.layers)
  const logoOpacity = useBroadcastStore((s) => logoOf(s.draftTheme)?.opacity ?? null)
  const sel = useThemeUi((s) => s.sel)
  const song = useThemeUi((s) => s.mode === "song")
  const rows = useMemo(() => {
    const t = draft()
    return signature && t ? layerRows(t, song) : []
  }, [signature, song])
  if (!signature) return null
  const logoRow = rows.find((r) => r.id === "logo")
  const hidden = rows.filter((r) => states?.[r.layer]?.hidden)
  return (
    <>
      <p className="text-compact text-text-2">
        Top sits in front. The logo can go in front of the words or behind them.
      </p>
      <ul className="mt-3 flex flex-col gap-1.5" aria-label="Layers">
        {rows.map((r) => {
          const state = states?.[r.layer] ?? {}
          const on = r.sel !== null && sel === r.sel
          const moveLabel = r.front ? "Move behind the words" : "Move in front of the words"
          return (
            <li
              key={r.id}
              className={cn(
                "flex h-14 items-center gap-1 rounded-md bg-control pr-1 pl-1",
                on && "ring-2 ring-chalk",
                state.hidden && "opacity-60",
              )}
            >
              {r.sel !== null ? (
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => themeUi.set({ sel: r.sel })}
                  className="flex h-12 min-w-0 flex-1 items-center rounded-sm px-3 text-left text-[14px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
                >
                  <span className="truncate">{r.name}</span>
                  {state.locked && (
                    <LockIcon className="ml-2 size-3.5 text-text-3" aria-label="Locked" />
                  )}
                </button>
              ) : (
                <span className="flex h-12 min-w-0 flex-1 items-center px-3 text-[14px] text-text">
                  <span className="truncate">{r.name}</span>
                </span>
              )}
              {r.id === "logo" && (
                <Tip label={moveLabel}>
                  <Button
                    type="button"
                    aria-label={moveLabel}
                    onClick={() => updateOverlay(r.layer, { layer: r.front ? "behind" : "front" })}
                    variant="ghost"
                    size="icon"
                    className={ROW_BUTTON}
                  >
                    {r.front ? (
                      <ArrowDownIcon className="size-4" />
                    ) : (
                      <ArrowUpIcon className="size-4" />
                    )}
                  </Button>
                </Tip>
              )}
              <Tip label={state.hidden ? `Show ${r.name}` : `Hide ${r.name}`}>
                <Button
                  type="button"
                  aria-label={state.hidden ? `Show ${r.name}` : `Hide ${r.name}`}
                  onClick={() => setLayer(r.layer, { hidden: !state.hidden })}
                  variant="ghost"
                  size="icon"
                  className={ROW_BUTTON}
                >
                  {state.hidden ? (
                    <EyeOffIcon className="size-4" />
                  ) : (
                    <EyeIcon className="size-4" />
                  )}
                </Button>
              </Tip>
              {!r.extra && (
                <Tip label={state.locked ? `Unlock ${r.name}` : `Lock ${r.name}`}>
                  <Button
                    type="button"
                    aria-label={state.locked ? `Unlock ${r.name}` : `Lock ${r.name}`}
                    aria-pressed={!!state.locked}
                    onClick={() => setLayer(r.layer, { locked: !state.locked })}
                    variant="ghost"
                    size="icon"
                    className={ROW_BUTTON}
                  >
                    {state.locked ? (
                      <LockIcon className="size-4" />
                    ) : (
                      <LockOpenIcon className="size-4" />
                    )}
                  </Button>
                </Tip>
              )}
              {(r.id === "logo" || r.extra) && (
                <Tip label={`Remove ${r.id === "logo" ? "logo" : r.name}`}>
                  <Button
                    type="button"
                    aria-label={`Remove ${r.id === "logo" ? "logo" : r.name}`}
                    onClick={() => removeOverlay(r.layer)}
                    variant="ghost"
                    size="icon"
                    className={ROW_BUTTON}
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                </Tip>
              )}
            </li>
          )
        })}
      </ul>
      <div className="mt-4 rounded-md border border-hairline px-3 py-2.5">
        {song ? (
          <>
            <p className="text-[14px] font-semibold text-text">
              Lyrics and Title come from the hymn
            </p>
            <p className="text-compact text-text-2">
              Each slide fills these from the hymnal. They can be hidden, not removed.
            </p>
          </>
        ) : (
          <>
            <p className="text-[14px] font-semibold text-text">
              Verse text and Reference fill in live
            </p>
            <p className="text-compact text-text-2">
              Hark fills these as it hears. They can be hidden, not removed.
            </p>
          </>
        )}
      </div>
      {logoRow && logoOpacity !== null && (
        <SliderRow
          label="Logo see-through"
          value={Math.round((1 - logoOpacity) * 100)}
          min={0}
          max={90}
          unit="%"
          onStart={step}
          onChange={(v) => updateOverlay(logoRow.layer, { opacity: 1 - v / 100 }, false)}
        />
      )}
      {hidden.length > 0 && (
        <Section title="Hidden layers">
          <div className="flex flex-wrap gap-2">
            {hidden.map((r) => (
              <Button
                key={r.id}
                variant="secondary"
                size="sm"
                onClick={() => setLayer(r.layer, { hidden: false })}
              >
                <EyeIcon />
                Show {r.name}
              </Button>
            ))}
          </div>
          <Helper>Hidden layers stay off the screen.</Helper>
        </Section>
      )}
    </>
  )
}

export function ThemeDrawer() {
  const tab = useThemeUi((s) => s.tab)
  const song = useThemeUi((s) => s.mode === "song")
  return (
    <StudioDrawer title={TITLES[tab]} onCollapse={() => themeUi.set({ drawerOpen: false })}>
      {tab === "looks" && <LooksDrawer />}
      {tab === "layouts" && <LayoutsDrawer />}
      {tab === "sections" && <SectionsDrawer />}
      {tab === "text" && (song ? <SongTextDrawer /> : <TextDrawer />)}
      {tab === "background" && <BackgroundDrawer />}
      {tab === "brand" && <BrandDrawer />}
      {tab === "layers" && <LayersDrawer />}
    </StudioDrawer>
  )
}
