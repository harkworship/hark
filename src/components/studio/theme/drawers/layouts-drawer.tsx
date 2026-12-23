/** The Song designer's Layouts: where the words sit, how long verses fit, and the slide settings. */
import { useMemo, useState } from "react"
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react"
import type { BroadcastTheme, SongLayoutId } from "@/types/broadcast"
import { cn } from "@/lib/utils"
import { useBroadcastStore } from "@/stores"
import { WORD_SIZE_MIN, useSettingsStore } from "@/stores/settings-store"
import { LINES_PER_SLIDE, slideSettingsLine } from "@/lib/song-slides"
import { fitChip, layoutName, SONG_LAYOUTS, SONG_MIN_PT } from "@/lib/song-style"
import { Chip, Helper, Section } from "../../shell"
import { SwitchRow } from "../../fields"
import { themeUi, useThemeUi } from "../studio-ui"
import { ThemeThumb } from "../thumb"
import { layoutTileTheme, TILE_ONE, TILE_TWO } from "../tiles"
import { hoverWith, setSong, setSongLayout, unhoverLook, withSongLayout } from "../actions"
import { useSong } from "../words"

/**
 * The draft with only what a layout tile shows. The tiles leave out logos,
 * shapes and the label and reset any move, so a drag on the slide or a new
 * label keeps the same theme here and redraws no tile.
 */
let tileLook: BroadcastTheme | null = null
function lookOf(t: BroadcastTheme): BroadcastTheme {
  const p = tileLook
  if (
    p &&
    p.background === t.background &&
    p.verseText === t.verseText &&
    p.verseNumbers === t.verseNumbers &&
    p.reference === t.reference &&
    p.textBox === t.textBox &&
    p.textEffect === t.textEffect &&
    p.song === t.song &&
    p.resolution === t.resolution &&
    p.layout.anchor === t.layout.anchor
  )
    return p
  tileLook = t
  return t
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
  const theme = useMemo(() => layoutTileTheme(withSongLayout(look, id)), [look, id])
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
          "relative block overflow-hidden rounded-md ring-offset-2 ring-offset-surface group-hover:ring-1 group-hover:ring-text-3",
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
  const ownArea = useSong("ownArea")
  const autoFit = useSong("autoFit")
  const footer = useSong("footer")
  const chorusLayout = useSong("chorusLayout")
  const titleSlide = useSong("titleSlide")
  const linesPerSlide = useSong("linesPerSlide")
  const large = useSettingsStore((s) => s.keepWordsLarge)
  const wordSize = useSettingsStore((s) => s.wordSize)
  const fit = useThemeUi((s) => s.fit)
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  const [settings, setSettings] = useState(false)
  if (!look || !layout) return null
  return (
    <>
      <Section title={chorusLayout === null ? "Verse and chorus layouts" : "Verse layouts"}>
        <p className="mb-3 text-compact text-text-2">Title slide keeps its own layout.</p>
        <div className="grid grid-cols-2 gap-x-3 gap-y-4" role="group" aria-label="Layouts">
          {SONG_LAYOUTS.map((l) => (
            <LayoutTile
              key={l.id}
              id={l.id}
              name={l.name}
              look={look}
              on={!ownArea && l.id === layout}
            />
          ))}
        </div>
        {ownArea && (
          <Helper>Hymns use this theme's own text area. Pick a layout to use it instead.</Helper>
        )}
        {chorusLayout !== null && <Helper>Choruses keep {layoutName(chorusLayout)}.</Helper>}
      </Section>
      <div className="mt-5 border-t border-hairline" />
      <Section title="Text fitting">
        <SwitchRow
          label="Auto-fit long lines"
          checked={!!autoFit}
          onChange={(on) => setSong({ autoFit: on })}
        />
        <p className="mt-1.5 text-compact text-text-2">
          Long lines shrink, never below {SONG_MIN_PT} pt.
        </p>
        <p
          className={cn("mt-1 text-compact text-text-2", fit?.overflow && "text-warning")}
          data-testid="fit-line"
        >
          {fitLine(fit)}
        </p>
        {wordSize !== WORD_SIZE_MIN && (
          <Helper>
            Word size in Settings is {wordSize}%, so the screens show these words bigger than here
            and split them into more slides.
          </Helper>
        )}
        {fitChip(fit) && <span className="sr-only">{fitChip(fit)}</span>}
      </Section>
      <div className="mt-5 border-t border-hairline" />
      <button
        type="button"
        aria-expanded={settings}
        onClick={() => setSettings((o) => !o)}
        className="mt-3 flex w-full items-center gap-2 rounded-sm px-1 py-2 text-left outline-none hover:bg-control-hover focus-visible:shadow-focus"
      >
        <span className="flex flex-1 flex-col">
          <span className="text-[14px] font-semibold text-text">Slide settings</span>
          <span className="text-compact text-text-2" data-testid="slide-settings-line">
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
                  {n ? `${n} lines` : "Auto"}
                </Chip>
              ))}
            </div>
            <p className="mt-1.5 text-compact text-text-2">
              Longer verses and choruses split at line breaks, as Verse 1a and Verse 1b.{" "}
              {large
                ? "Keep words large is on in Settings, so a part that would shrink splits again."
                : "Keep words large is off in Settings, so a part shrinks to three quarters of its size before it splits again."}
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
