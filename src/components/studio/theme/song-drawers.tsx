/**
 * The Song designer's own drawers and bar: Layouts (where the words sit and
 * how long verses fit), Sections (verses, chorus and title), the song Text
 * drawer, and the layout bar over the slide.
 */
import { useId, useMemo, useState } from "react"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ImagePlusIcon,
  RotateCcwIcon,
  TagIcon,
} from "lucide-react"
import type {
  BroadcastTheme,
  SongLayoutId,
  TextEffectKind,
  ThemeSongDesign,
} from "@/types/broadcast"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useBroadcastStore } from "@/stores"
import { useBrandStore } from "@/stores/brand-store"
import { pickThemeBackgroundImage } from "@/lib/theme-designer-files"
import { makeEffect } from "@/lib/text-effects"
import { bilingualRenderData } from "@/lib/hymn-pairing"
import { LINES_PER_SLIDE, slideSettingsLine } from "@/lib/song-slides"
import {
  fitChip,
  LETTER_CASES,
  layoutName,
  letterCaseOf,
  SONG_LAYOUTS,
  SONG_MIN_PT,
  songDesignOf,
  type SongLetterCase,
} from "@/lib/song-style"
import { Chip, Helper, Section } from "../shell"
import { SliderRow, SwitchRow } from "../fields"
import { Swatch } from "../colour-picker"
import { chorusOnShow, themeUi, useThemeUi } from "./studio-ui"
import { FONT_PAIRS } from "./fonts"
import { ThemeThumb } from "./thumb"
import { RoleRow } from "./role-row"
import { firstSlide, SAMPLE_HYMN } from "./hymn"
import {
  addLabel,
  edit,
  hoverWith,
  logoOf,
  placeLogo,
  resetChorus,
  setAdjust,
  setChorus,
  setIncludeChoruses,
  setLetterCase,
  setSameAsVerses,
  setSong,
  setSongLayout,
  showPart,
  step,
  unhoverLook,
  withSongLayout,
  type SongPart,
} from "./actions"

/** One field of the song look. Each value is a primitive or a stored object, so it is stable. */
function useSong<K extends keyof ThemeSongDesign>(key: K): ThemeSongDesign[K] | null {
  return useBroadcastStore((s) => (s.draftTheme ? songDesignOf(s.draftTheme)[key] : null))
}

/** True when the hymn on show has a chorus or refrain. */
function useHasChorus(): boolean {
  return useThemeUi((s) => firstSlide(s.samples, true) >= 0)
}

/** "Editing: verses in all hymns", or with choruses when they follow the verses. */
function scopeLine(withChoruses: boolean): string {
  return withChoruses ? "Editing: verses and choruses in all hymns" : "Editing: verses in all hymns"
}

// The layout bar over the slide

/** Over the slide on the Layouts tab: the layout, what an edit changes, and Include choruses. */
export function LayoutBar() {
  const show = useThemeUi((s) => s.mode === "song" && s.tab === "layouts")
  const layout = useSong("layout")
  const chorusLayout = useSong("chorusLayout")
  const id = useId()
  if (!show || !layout) return null
  const withChoruses = chorusLayout === null
  return (
    <div
      role="group"
      aria-label="Layout"
      data-studio-keep-text
      className="pointer-events-auto flex h-14 items-center gap-4 rounded-full border border-hairline bg-control py-1.5 pr-4 pl-5 text-text shadow-lifted"
    >
      <span className="flex flex-col leading-5">
        <span className="text-[14px] font-semibold">{layoutName(layout)}</span>
        <span className="text-[13px] text-text-2" data-testid="layout-scope">
          {scopeLine(withChoruses)}
        </span>
      </span>
      <span className="flex items-center gap-2">
        <Switch id={id} checked={withChoruses} onCheckedChange={setIncludeChoruses} />
        <label htmlFor={id} className="text-[14px]">
          Include choruses
        </label>
      </span>
    </div>
  )
}

// Layouts

/**
 * The draft with only its look, for the layout tiles. Moving the words makes
 * a new layout object and nothing else, and the tiles reset the move anyway,
 * so a drag on the slide keeps the same theme here and redraws no tile.
 */
let tileLook: BroadcastTheme | null = null
function lookOf(t: BroadcastTheme): BroadcastTheme {
  const p = tileLook
  if (
    p &&
    p.background === t.background &&
    p.verseText === t.verseText &&
    p.reference === t.reference &&
    p.textBox === t.textBox &&
    p.textEffect === t.textEffect &&
    p.song === t.song &&
    p.overlays === t.overlays &&
    p.label === t.label &&
    p.layers === t.layers &&
    p.resolution === t.resolution &&
    p.layout.anchor === t.layout.anchor
  )
    return p
  tileLook = t
  return t
}

/** The words every layout tile shows, short enough to read at tile size. */
const TILE_LINE = "Sing the wondrous love of Jesus,"
const TILE_HYMN = { ...SAMPLE_HYMN, sections: [] }
const tileVerse = (lines: string) =>
  bilingualRenderData(
    TILE_HYMN,
    { position: 1, label: "Verse 1", kind: "verse", text: lines },
    "primary",
    null,
  )
const TILE_ONE = tileVerse(TILE_LINE)
const TILE_TWO = tileVerse(`${TILE_LINE}\nIn the mansions bright and blessed`)

/**
 * A layout tile's theme: the look with big words on a dark patch, so the
 * line reads at tile size. The words shrink to fit their box.
 */
function tileTheme(t: BroadcastTheme): BroadcastTheme {
  return {
    ...t,
    verseText: { ...t.verseText, fontSize: 150 },
    textBox: t.textBox.enabled
      ? { ...t.textBox, opacity: Math.max(t.textBox.opacity, 0.45) }
      : { enabled: true, color: "#000000", opacity: 0.45, borderRadius: 24, padding: 36 },
    song: { ...songDesignOf(t), autoFit: true },
  }
}

function LayoutTile({
  id,
  name,
  look,
  on,
}: {
  id: SongLayoutId
  name: string
  look: BroadcastTheme
  on: boolean
}) {
  const theme = useMemo(() => tileTheme(withSongLayout(look, id)), [look, id])
  const key = `layout:${id}`
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={name}
      onClick={() => {
        unhoverLook(key)
        themeUi.set({ sel: null })
        setSongLayout(id)
      }}
      onPointerEnter={() => hoverWith(key, (d) => withSongLayout(d, id))}
      onPointerLeave={() => unhoverLook(key)}
      onFocus={() => hoverWith(key, (d) => withSongLayout(d, id))}
      onBlur={() => unhoverLook(key)}
      className="group flex flex-col gap-1.5 rounded-tile text-left outline-none focus-visible:shadow-focus"
    >
      <span
        className={cn(
          "relative block overflow-hidden rounded-[14px] ring-offset-2 ring-offset-surface group-hover:ring-1 group-hover:ring-text-3",
          on && "ring-2 ring-chalk group-hover:ring-2 group-hover:ring-chalk",
        )}
      >
        <ThemeThumb theme={theme} verse={id === "two-columns" ? TILE_TWO : TILE_ONE} width={136} />
      </span>
      <span className={cn("text-[14px] leading-5 text-text-2", on && "font-semibold text-text")}>
        {name}
      </span>
    </button>
  )
}

function fitLine(fit: ReturnType<typeof themeUi.get>["fit"]): string {
  if (!fit) return "This slide: no shrink needed."
  if (fit.overflow) return `This slide: too long even at ${fit.size} pt. Try a shorter layout.`
  if (fit.size < fit.layout) return `This slide: fitted to ${fit.size} pt.`
  return "This slide: no shrink needed."
}

export function LayoutsDrawer() {
  const look = useBroadcastStore((s) => (s.draftTheme ? lookOf(s.draftTheme) : null))
  const layout = useSong("layout")
  const autoFit = useSong("autoFit")
  const footer = useSong("footer")
  const chorusLayout = useSong("chorusLayout")
  const titleSlide = useSong("titleSlide")
  const linesPerSlide = useSong("linesPerSlide")
  const fit = useThemeUi((s) => s.fit)
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  const [settings, setSettings] = useState(false)
  if (!look || !layout) return null
  return (
    <>
      <Section title={chorusLayout === null ? "Verse and chorus layouts" : "Verse layouts"}>
        <p className="mb-3 text-[13px] text-text-2">Title slide keeps its own layout.</p>
        <div className="grid grid-cols-2 gap-x-3 gap-y-4" role="group" aria-label="Layouts">
          {SONG_LAYOUTS.map((l) => (
            <LayoutTile key={l.id} id={l.id} name={l.name} look={look} on={l.id === layout} />
          ))}
        </div>
        {chorusLayout !== null && <Helper>Choruses keep {layoutName(chorusLayout)}.</Helper>}
      </Section>
      <div className="mt-5 border-t border-hairline" />
      <Section title="Text fitting">
        <SwitchRow
          label="Auto-fit long lines"
          checked={!!autoFit}
          onChange={(on) => setSong({ autoFit: on })}
        />
        <p className="mt-1.5 text-[13px] text-text-2">
          Long lines shrink, never below {SONG_MIN_PT} pt.
        </p>
        <p
          className={cn("mt-1 text-[13px] text-text-2", fit?.overflow && "text-warning")}
          data-testid="fit-line"
        >
          {fitLine(fit)}
        </p>
        {fitChip(fit) && <span className="sr-only">{fitChip(fit)}</span>}
      </Section>
      <div className="mt-5 border-t border-hairline" />
      <button
        type="button"
        aria-expanded={settings}
        onClick={() => setSettings((o) => !o)}
        className="mt-3 flex w-full items-center gap-2 rounded-[12px] px-1 py-2 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus"
      >
        <span className="flex flex-1 flex-col">
          <span className="text-[14px] font-semibold text-text">Slide settings</span>
          <span className="text-[13px] text-text-2" data-testid="slide-settings-line">
            {slideSettingsLine(!!titleSlide, !!footer, linesPerSlide)}
          </span>
        </span>
        {settings ? (
          <ChevronDownIcon className="size-4 text-text-2" aria-hidden />
        ) : (
          <ChevronRightIcon className="size-4 text-text-2" aria-hidden />
        )}
      </button>
      {settings && (
        <div className="px-1">
          <SwitchRow
            label="Title slide"
            checked={!!titleSlide}
            onChange={(on) => setSong({ titleSlide: on })}
            helper="A first slide with the hymn number and title. Title slide keeps its own layout."
          />
          <SwitchRow
            label="Footer"
            checked={!!footer}
            onChange={(on) => setSong({ footer: on })}
            helper="The hymn's title and number along the bottom."
          />
          <div className="mt-3">
            <p className="text-[14px] text-text" id="lines-per-slide">
              Lines per slide
            </p>
            <div className="mt-2 flex gap-2" role="group" aria-labelledby="lines-per-slide">
              {LINES_PER_SLIDE.map((n) => (
                <Chip
                  key={n ?? "none"}
                  on={linesPerSlide === n}
                  onClick={() => setSong({ linesPerSlide: n })}
                >
                  {n ? `${n} lines` : "No limit"}
                </Chip>
              ))}
            </div>
            <p className="mt-1.5 text-[13px] text-text-2">
              Longer verses and choruses split at line breaks, as Verse 1a and Verse 1b.
            </p>
          </div>
          <SwitchRow
            label="Screen edge guide"
            checked={edgeGuide}
            onChange={(on) => themeUi.set({ edgeGuide: on })}
            helper="Only in the studio. It never shows on air."
          />
        </div>
      )}
    </>
  )
}

// Sections

const PARTS: { id: SongPart; label: string }[] = [
  { id: "verses", label: "Verses" },
  { id: "chorus", label: "Chorus" },
  { id: "title", label: "Title" },
]

const CHORUS_EFFECTS: TextEffectKind[] = ["none", "shadow", "box", "outline"]
const EFFECT_NAMES: Record<string, string> = {
  none: "None",
  shadow: "Shadow",
  box: "Box",
  outline: "Outline",
}

/** The part the Sections drawer edits: the title when it is picked, else the slide on show. */
function partOf(s: ReturnType<typeof themeUi.get>): SongPart {
  if (s.sel === "reference") return "title"
  return chorusOnShow(s) ? "chorus" : "verses"
}

function pickPart(part: SongPart) {
  if (part === "title") {
    themeUi.set({ sel: "reference" })
    return
  }
  showPart(part === "chorus")
  themeUi.set({ sel: "verse" })
}

function LetterCase({
  value,
  disabled,
  onPick,
}: {
  value: SongLetterCase
  disabled?: boolean
  onPick: (c: SongLetterCase) => void
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Letter case">
      {LETTER_CASES.map((c) => (
        <Chip
          key={c.id}
          on={value === c.id}
          disabled={disabled}
          onClick={() => onPick(c.id)}
          className="disabled:cursor-not-allowed disabled:opacity-50"
        >
          {c.label}
        </Chip>
      ))}
    </div>
  )
}

/** Five colours already in the theme or the brand kit, for the chorus. */
function useChorusColours(): string[] {
  const verse = useBroadcastStore((s) => s.draftTheme?.verseText.color)
  const title = useBroadcastStore((s) => s.draftTheme?.reference.color)
  const bg = useBroadcastStore((s) => s.draftTheme?.background.color)
  const brand = useBrandStore((s) => s.colours)
  return useMemo(() => {
    const all = [verse, title, ...brand, "#ffffff", "#f2c86b", "#ffd166", "#9ad1ff", bg]
      .filter((c): c is string => !!c)
      .map((c) => c.toLowerCase())
    return all.filter((c, i) => all.indexOf(c) === i).slice(0, 5)
  }, [verse, title, bg, brand])
}

/** The effect a chorus style shows, read the way the output reads a theme's. */
function chorusEffectKind(c: NonNullable<ThemeSongDesign["chorus"]>): TextEffectKind {
  if (c.effect) return c.effect.kind
  if (c.text.outline) return "outline"
  if (c.text.shadow) return "shadow"
  return "none"
}

export function SectionsDrawer() {
  const part = useThemeUi(partOf)
  const hasChorus = useHasChorus()
  const chorus = useSong("chorus")
  const verseTag = useSong("verseTag")
  const chorusTag = useSong("chorusTag")
  const footer = useSong("footer")
  const verseCase = useBroadcastStore((s) => letterCaseOf(s.draftTheme?.verseText.textTransform))
  const titleCase = useBroadcastStore((s) => letterCaseOf(s.draftTheme?.reference.textTransform))
  const titleCaps = useBroadcastStore((s) => !!s.draftTheme?.reference.uppercase)
  const bgType = useBroadcastStore((s) => s.draftTheme?.background.type)
  const darken = useBroadcastStore((s) => s.draftTheme?.background.adjust?.darken ?? 0)
  const colours = useChorusColours()
  const picture = bgType === "image" || bgType === "video"
  const same = !chorus
  const onChorus = part === "chorus"
  const tag = onChorus ? chorusTag : verseTag
  const caseValue: SongLetterCase =
    part === "title"
      ? titleCaps
        ? "uppercase"
        : titleCase
      : onChorus && chorus
        ? letterCaseOf(chorus.text.textTransform)
        : verseCase
  return (
    <>
      <div className="flex rounded-full bg-inset p-1" role="group" aria-label="Part of the hymn">
        {PARTS.map((p) => {
          const off = p.id === "chorus" && !hasChorus
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={part === p.id}
              disabled={off}
              title={off ? "This hymn has no chorus" : undefined}
              onClick={() => pickPart(p.id)}
              className={cn(
                "h-9 flex-1 rounded-full text-[13px] font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
                part === p.id && "bg-chalk text-ink hover:bg-chalk",
              )}
            >
              {p.label}
            </button>
          )
        })}
      </div>
      {!hasChorus && <Helper>This hymn has no chorus or refrain.</Helper>}

      {part === "title" ? (
        <>
          <Section title="Letter case">
            <LetterCase value={caseValue} onPick={(c) => setLetterCase("title", c)} />
          </Section>
          <SwitchRow
            label="Footer"
            checked={!!footer}
            onChange={(on) => setSong({ footer: on })}
            helper="The hymn's title and number along the bottom."
          />
        </>
      ) : (
        <>
          {onChorus && (
            <SwitchRow
              label="Same as verses"
              checked={same}
              onChange={setSameAsVerses}
              helper="Off: style the chorus separately"
            />
          )}
          <Section title="Letter case">
            <LetterCase
              value={caseValue}
              disabled={onChorus && same}
              onPick={(c) => setLetterCase(part, c)}
            />
            {onChorus && same && <Helper>Turn off Same as verses to change it.</Helper>}
          </Section>
          <Section title="Background darkness">
            {picture ? (
              <SliderRow
                label={onChorus && chorus ? "Darken photo on choruses" : "Darken photo"}
                value={onChorus && chorus ? (chorus.darkness ?? darken) : darken}
                min={0}
                max={90}
                unit=" %"
                onStart={step}
                onChange={(v) =>
                  onChorus && chorus
                    ? setChorus({ darkness: v }, false)
                    : setAdjust({ darken: v }, false)
                }
              />
            ) : (
              <Helper>Darkness works on a photo or video background.</Helper>
            )}
            {picture && onChorus && same && (
              <Helper>Choruses use the verse darkness while they match the verses.</Helper>
            )}
          </Section>
          <Section title="Label on slide">
            <div className="flex gap-2" role="group" aria-label="Label on slide">
              <Chip
                on={!tag}
                onClick={() => setSong(onChorus ? { chorusTag: false } : { verseTag: false })}
              >
                Off
              </Chip>
              <Chip
                on={!!tag}
                onClick={() => setSong(onChorus ? { chorusTag: true } : { verseTag: true })}
              >
                Small tag
              </Chip>
            </div>
            <Helper>Small tag shows “{onChorus ? "Chorus" : "Verse 1"}” in the corner.</Helper>
          </Section>
          {onChorus && !same && chorus && (
            <>
              <Section title="Chorus colour">
                <p className="mb-2 text-[13px] text-text-2">In theme colours</p>
                <div className="flex gap-3">
                  {colours.map((c) => (
                    <Swatch
                      key={c}
                      colour={c}
                      label={`Chorus colour ${c}`}
                      on={chorus.text.color.toLowerCase() === c}
                      onPick={() => setChorus({ text: { ...chorus.text, color: c } })}
                    />
                  ))}
                </div>
              </Section>
              <Section title="Chorus effect">
                <div className="flex flex-wrap gap-2" role="group" aria-label="Chorus effect">
                  {CHORUS_EFFECTS.map((k) => {
                    const kind = chorusEffectKind(chorus)
                    return (
                      <Chip
                        key={k}
                        on={kind === k}
                        onClick={() =>
                          setChorus({
                            effect: k === "none" ? null : makeEffect(k, chorus.effect),
                            text: { ...chorus.text, shadow: null, outline: null },
                          })
                        }
                      >
                        {EFFECT_NAMES[k]}
                      </Chip>
                    )
                  })}
                </div>
              </Section>
              <Button variant="outline" className="mt-5 w-full" onClick={resetChorus}>
                <RotateCcwIcon />
                Reset chorus style
              </Button>
            </>
          )}
        </>
      )}
    </>
  )
}

// Text

export function SongTextDrawer() {
  const verse = useBroadcastStore((s) => s.draftTheme?.verseText)
  const reference = useBroadcastStore((s) => s.draftTheme?.reference)
  const hasLogo = useBroadcastStore((s) => !!logoOf(s.draftTheme))
  const hasLabel = useBroadcastStore((s) => !!s.draftTheme?.label)
  if (!verse || !reference) return null
  return (
    <>
      <Section title="Song text">
        <div className="flex flex-col gap-2">
          <RoleRow role="verse" title="Lyrics" style={verse} />
          <RoleRow role="reference" title="Title" style={reference} />
        </div>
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
                  edit((t) => {
                    const d = songDesignOf(t)
                    return {
                      ...t,
                      verseText: { ...t.verseText, fontFamily: p.verse },
                      reference: { ...t.reference, fontFamily: p.reference },
                      // A chorus styled apart takes the pair too, so the hymn reads as one.
                      song: d.chorus
                        ? {
                            ...d,
                            chorus: {
                              ...d.chorus,
                              text: { ...d.chorus.text, fontFamily: p.verse },
                            },
                          }
                        : t.song,
                    }
                  })
                }
                className={cn(
                  "flex h-24 flex-col justify-center rounded-[16px] bg-control px-3 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus",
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
                  className="text-[13px] text-text-2"
                  style={{ fontFamily: `"${p.reference}"` }}
                >
                  Hymn 633
                </span>
              </button>
            )
          })}
        </div>
      </Section>
    </>
  )
}
