/** The side panels: Fonts, Effects, Filters, Adjust photo and Background colour. */
import { useState } from "react"
import { SearchIcon } from "lucide-react"
import type { TextEffectKind, ThemeTextEffect } from "@/types/broadcast"
import type { SlideGradient } from "@/types/presentation"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { useBrandStore } from "@/stores/brand-store"
import { useFonts } from "@/hooks/use-fonts"
import { NO_ADJUST } from "@/lib/background-adjust"
import { FILTER_NAMES, filterCss } from "@/lib/element-look"
import {
  EFFECT_CONTROLS,
  EFFECT_KINDS,
  EFFECT_LABELS,
  effectKindOf,
  makeEffect,
} from "@/lib/text-effects"
import { Chip, Helper, Section, SidePanel } from "../shell"
import { SliderRow, SwitchRow } from "../fields"
import { ColourPicker, Swatch } from "../colour-picker"
import { GradientEditor } from "../gradient-editor"
import { gradientFrom, withStops } from "../gradient"
import { themeUi, useThemeUi } from "./studio-ui"
import { BUNDLED_FONTS, fontKind, type FontInfo } from "./fonts"
import { EffectThumb } from "./thumb"
import { MoreColours } from "./more-colours"
import {
  colourEdit,
  draft,
  edit,
  editorGradient,
  editWords,
  setAdjust,
  setBackground,
  setBackgroundGradient,
  setFilter,
  setRole,
  step,
  themeColours,
  type TextRole,
} from "./actions"
import { useSongMode, useTextEffect, useVerseName, useVerseText } from "./words"

const close = () => themeUi.set({ panel: null })

/** The text role the panel works on: the picked one, or the verse. */
function useRole(): TextRole {
  return useThemeUi((s) => (s.sel === "reference" ? "reference" : "verse"))
}

function RoleSwitch({ role }: { role: TextRole }) {
  const song = useSongMode()
  const verseName = useVerseName()
  return (
    <div className="mb-3 flex gap-2" role="group" aria-label="Text role">
      <Chip on={role === "verse"} onClick={() => themeUi.set({ sel: "verse" })}>
        {verseName}
      </Chip>
      <Chip on={role === "reference"} onClick={() => themeUi.set({ sel: "reference" })}>
        {song ? "Title" : "Reference"}
      </Chip>
    </div>
  )
}

// Fonts

type FontFilter = "all" | "serif" | "sans"

function FontRow({ family, on, onPick }: { family: string; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={on}
      onClick={onPick}
      className={cn(
        "flex h-11 w-full items-center rounded-sm px-3 text-left text-[17px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
        on && "bg-chalk text-ink hover:bg-chalk",
      )}
      style={{ fontFamily: `"${family}"` }}
    >
      <span className="truncate">{family}</span>
    </button>
  )
}

/** The most system fonts listed before a search narrows them. */
const SYSTEM_LIMIT = 150

function FontsPanel() {
  const role = useRole()
  const verseFont = useVerseText()?.fontFamily
  const referenceFont = useBroadcastStore((s) => s.draftTheme?.reference.fontFamily)
  const current = role === "verse" ? verseFont : referenceFont
  const recent = useThemeUi((s) => s.recentFonts)
  const brand = useBrandStore((s) => s.fonts)
  const listed = useFonts()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<FontFilter>("all")
  const bundledNames = BUNDLED_FONTS.map((f) => f.family)
  // Curated entries with CSS fallbacks can't be drawn by the canvas, so only bare families count.
  const system: FontInfo[] = listed
    .filter((f) => !f.includes(",") && !bundledNames.includes(f))
    .map((family) => ({ family, kind: fontKind(family) }))
  const q = query.trim().toLowerCase()
  const keep = (f: FontInfo) =>
    (!q || f.family.toLowerCase().includes(q)) && (filter === "all" || f.kind === filter)
  const pick = (family: string) => {
    setRole(role, { fontFamily: family })
    const prev = themeUi.get().recentFonts.filter((f) => f !== family)
    themeUi.set({ recentFonts: [family, ...prev].slice(0, 5) })
  }
  const brandFonts = [brand.verse, brand.reference].filter(
    (f, i, all): f is string => !!f && all.indexOf(f) === i,
  )
  const sections: { title: string; fonts: FontInfo[]; action?: React.ReactNode }[] = [
    {
      title: "Brand fonts",
      fonts: brandFonts.map((family) => ({ family, kind: fontKind(family) })).filter(keep),
      action: (
        <Button variant="link" size="sm" onClick={() => themeUi.openTab("brand")}>
          Edit
        </Button>
      ),
    },
    {
      title: "Recently used",
      fonts: recent.map((family) => ({ family, kind: fontKind(family) })).filter(keep),
    },
    { title: "In Hark", fonts: BUNDLED_FONTS.filter(keep) },
    { title: "On this computer", fonts: system.filter(keep) },
  ]
  const total = sections.reduce((n, s) => n + s.fonts.length, 0)
  return (
    <SidePanel title="Fonts" onClose={close}>
      <RoleSwitch role={role} />
      <label className="flex h-10 items-center gap-2 rounded-full bg-inset px-3 focus-within:shadow-focus">
        <SearchIcon className="size-4 text-text-3" aria-hidden />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder="Search fonts"
          aria-label="Search fonts"
          className="min-w-0 flex-1 bg-transparent text-[14px] text-text outline-none placeholder:text-text-3"
        />
      </label>
      <div className="mt-3 flex gap-2" role="group" aria-label="Font kind">
        {(
          [
            ["all", "All"],
            ["serif", "Serif"],
            ["sans", "Sans serif"],
          ] as const
        ).map(([id, label]) => (
          <Chip key={id} on={filter === id} onClick={() => setFilter(id)}>
            {label}
          </Chip>
        ))}
      </div>
      <div role="listbox" aria-label="Fonts">
        {sections
          .filter((s) => s.fonts.length > 0)
          .map((s) => (
            <Section key={s.title} title={s.title} action={s.action}>
              {s.fonts
                .slice(0, s.title === "On this computer" ? SYSTEM_LIMIT : undefined)
                .map((f) => (
                  <FontRow
                    key={s.title + f.family}
                    family={f.family}
                    on={f.family === current}
                    onPick={() => pick(f.family)}
                  />
                ))}
              {s.title === "On this computer" && s.fonts.length > SYSTEM_LIMIT && (
                <Helper>Search to find the other {s.fonts.length - SYSTEM_LIMIT} fonts.</Helper>
              )}
            </Section>
          ))}
      </div>
      {total === 0 && <Helper>No font matches “{query}”.</Helper>}
    </SidePanel>
  )
}

// Effects

const SHADOW_COLOURS: { name: string; hex: string }[] = [
  { name: "Black", hex: "#000000" },
  { name: "Charcoal", hex: "#2b2b2b" },
  { name: "Grey", hex: "#808080" },
  { name: "White", hex: "#ffffff" },
]

/** The effect on the words the tools edit: the verses, or a chorus styled apart. */
function setEffect(patch: Partial<ThemeTextEffect>, record = true) {
  editWords((w, t) => {
    const fx = w.textEffect ?? makeEffect(effectKindOf({ ...t, ...w }))
    return { textEffect: { ...fx, ...patch } }
  }, record)
}

/** Each effect at its defaults, made once so the thumbs keep the same object between renders. */
const STOCK_EFFECTS = Object.fromEntries(EFFECT_KINDS.map((k) => [k, makeEffect(k)])) as Record<
  TextEffectKind,
  ThemeTextEffect
>

function EffectsPanel() {
  const verseText = useVerseText()
  const textEffect = useTextEffect()
  const song = useSongMode()
  if (!verseText) return null
  const kind = effectKindOf({ verseText, textEffect })
  const fx = textEffect ?? STOCK_EFFECTS[kind]
  const controls = EFFECT_CONTROLS[kind]
  const pick = (k: TextEffectKind) => {
    if (k === kind && textEffect) return
    editWords((w) => ({ textEffect: makeEffect(k, w.textEffect) }))
  }
  return (
    <SidePanel title="Effects" onClose={close}>
      <div className="grid grid-cols-3 gap-3" role="group" aria-label="Text effect">
        {EFFECT_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={k === kind}
            onClick={() => pick(k)}
            className="group flex flex-col items-center gap-1.5 rounded-tile outline-none focus-visible:shadow-focus"
          >
            <span
              className={cn(
                "overflow-hidden rounded-md ring-offset-2 ring-offset-surface group-hover:ring-1 group-hover:ring-text-3",
                k === kind && "ring-2 ring-chalk group-hover:ring-2 group-hover:ring-chalk",
              )}
            >
              <EffectThumb
                effect={k === kind ? fx : STOCK_EFFECTS[k]}
                size={84}
                font={verseText.fontFamily}
                colour="#ffffff"
              />
            </span>
            <span
              className={cn("text-compact text-text-2", k === kind && "font-semibold text-text")}
            >
              {EFFECT_LABELS[k]}
            </span>
          </button>
        ))}
      </div>
      {kind !== "none" && (
        <Section title={EFFECT_LABELS[kind]}>
          {controls.intensity && (
            <SliderRow
              label="Intensity"
              value={fx.intensity}
              min={0}
              max={100}
              unit="%"
              onStart={step}
              onChange={(intensity) => setEffect({ intensity }, false)}
            />
          )}
          {controls.softness && (
            <SliderRow
              label={controls.softness}
              value={fx.softness}
              min={0}
              max={controls.softness === "Thickness" ? 20 : 60}
              unit=" px"
              onStart={step}
              onChange={(softness) => setEffect({ softness }, false)}
            />
          )}
          {controls.distance && (
            <SliderRow
              label="Distance"
              value={fx.distance}
              min={0}
              max={40}
              unit=" px"
              onStart={step}
              onChange={(distance) => setEffect({ distance }, false)}
            />
          )}
          {controls.color && (
            <div className="mt-4">
              <p className="mb-2 text-[14px] text-text-2">
                {kind === "highlight" || kind === "box"
                  ? "Plate colour"
                  : `${EFFECT_LABELS[kind]} colour`}
              </p>
              <div className="flex flex-wrap gap-3">
                {SHADOW_COLOURS.map((c) => (
                  <Swatch
                    key={c.hex}
                    colour={c.hex}
                    label={c.name}
                    on={fx.color.toLowerCase() === c.hex}
                    onPick={() => setEffect({ color: c.hex })}
                  />
                ))}
                <MoreColours
                  value={fx.color}
                  listed={SHADOW_COLOURS.map((c) => c.hex)}
                  onChange={colourEdit((color) => setEffect({ color }, false))}
                />
              </div>
            </div>
          )}
        </Section>
      )}
      {kind !== "none" && (
        <Section title={song ? "Title" : "Reference"}>
          <SwitchRow
            label={song ? "Apply to title too" : "Apply to reference too"}
            checked={fx.reference}
            onChange={(reference) => setEffect({ reference })}
            helper="Same effect, a little lighter."
          />
        </Section>
      )}
    </SidePanel>
  )
}

// Filters

/**
 * Filter presets for the photo or video. They are CSS filters, worked out by
 * hand where the canvas has none, so the stage and the outputs look the same.
 */
function FiltersPanel() {
  const filter = useBroadcastStore((s) => s.draftTheme?.background.filter ?? null)
  const bg = useBroadcastStore((s) => s.draftTheme?.background)
  const picture = bg?.type === "image" || bg?.type === "video"
  const photo = bg?.type === "image" ? (bg.image?.url ?? null) : null
  const type = filter?.type ?? "none"
  return (
    <SidePanel title="Filters" onClose={close}>
      {!picture ? (
        <Helper>Add a photo or video to the background to use a filter.</Helper>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3" role="group" aria-label="Filter">
            {FILTER_NAMES.map((n) => (
              <button
                key={n.id}
                type="button"
                aria-pressed={type === n.id}
                onClick={() =>
                  setFilter(
                    n.id === "none" ? null : { type: n.id, strength: filter?.strength ?? 100 },
                  )
                }
                className="flex flex-col gap-1.5 rounded-sm text-left outline-none focus-visible:shadow-focus"
              >
                <span
                  aria-hidden
                  className={cn(
                    "block aspect-video overflow-hidden rounded-sm bg-gradient-to-br from-[#3b4a6b] via-[#a9765a] to-[#e8d3a8]",
                    type === n.id && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
                  )}
                  style={{
                    filter: n.id === "none" ? undefined : filterCss(n.id, 100),
                    backgroundImage: photo ? `url("${photo}")` : undefined,
                    backgroundSize: "cover",
                    backgroundPosition: "center",
                  }}
                />
                <span className="text-compact font-medium text-text">{n.label}</span>
              </button>
            ))}
          </div>
          {filter && (
            <SliderRow
              label="Strength"
              value={filter.strength}
              min={0}
              max={100}
              unit="%"
              onStart={step}
              onChange={(strength) => setFilter({ ...filter, strength }, false)}
            />
          )}
          <Helper>The output shows the same filter. Adjust photo sits on top of it.</Helper>
        </>
      )}
    </SidePanel>
  )
}

// Adjust photo

function AdjustPanel() {
  const adjust = useBroadcastStore((s) => s.draftTheme?.background.adjust) ?? NO_ADJUST
  const type = useBroadcastStore((s) => s.draftTheme?.background.type)
  const compare = useThemeUi((s) => s.compare)
  const picture = type === "image" || type === "video"
  const row = (
    key: keyof typeof NO_ADJUST,
    label: string,
    range: [number, number],
    centre?: number,
  ) => (
    <SliderRow
      key={key}
      label={label}
      value={adjust[key]}
      min={range[0]}
      max={range[1]}
      unit={centre === undefined ? "%" : ""}
      centre={centre}
      onStart={step}
      onChange={(v) => setAdjust({ [key]: v }, false)}
    />
  )
  return (
    <SidePanel title="Adjust photo" onClose={close}>
      {!picture ? (
        <Helper>Add a photo or video to the background to adjust it.</Helper>
      ) : (
        <>
          <p className="text-[14px] text-text-2">
            Soften and darken the photo so the words stay easy to read.
          </p>
          <Section title="Keep words readable">
            {row("blur", "Blur", [0, 100])}
            {row("darken", "Darken", [0, 90])}
            {row("vignette", "Vignette", [0, 100])}
          </Section>
          <Section
            title="Photo"
            action={
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  edit((t) => ({ ...t, background: { ...t.background, adjust: null } }))
                }
              >
                Reset photo
              </Button>
            }
          >
            {row("brightness", "Brightness", [-100, 100], 0)}
            {row("contrast", "Contrast", [-100, 100], 0)}
            {row("warmth", "Warmth", [-100, 100], 0)}
          </Section>
          {type === "image" && (
            <SwitchRow
              label="Compare before and after"
              checked={compare}
              onChange={(v) => themeUi.set({ compare: v })}
              helper="Drag the line on the slide to move the split."
            />
          )}
        </>
      )}
    </SidePanel>
  )
}

// Background colour

/** A plain colour or a gradient you can edit, for the background. */
function ColourPanel() {
  const bg = useBroadcastStore((s) => s.draftTheme?.background)
  if (!bg) return null
  const gradient =
    bg.type === "gradient" && bg.gradient ? withStops(editorGradient(bg.gradient), bg.color) : null
  const picture = bg.type === "image" || bg.type === "video"
  return (
    <SidePanel title="Background" onClose={close}>
      <div className="mb-1 flex gap-2" role="group" aria-label="Fill">
        <Chip
          on={bg.type === "solid"}
          onClick={() => {
            if (bg.type !== "solid")
              setBackground({ type: "solid", color: gradient?.stops[0]!.color ?? bg.color })
          }}
        >
          Solid
        </Chip>
        <Chip
          on={!!gradient}
          onClick={() => {
            if (!gradient) setBackgroundGradient(gradientFrom(bg.color))
          }}
        >
          Gradient
        </Chip>
      </div>
      {(picture || bg.type === "transparent") && (
        <Helper>
          {picture
            ? "A colour or gradient takes the place of the photo. Undo puts it back."
            : "A colour or gradient covers the camera. Undo puts it back."}
        </Helper>
      )}
      {gradient ? (
        <GradientEditor
          value={gradient}
          onChange={colourEdit<SlideGradient>((g) => setBackgroundGradient(g, false))}
          documentColours={themeColours(draft())}
        />
      ) : (
        <Section title="Colour">
          <ColourPicker
            value={bg.color}
            onChange={colourEdit((color) => setBackground({ type: "solid", color }, false))}
            documentColours={themeColours(draft())}
          />
        </Section>
      )}
    </SidePanel>
  )
}

export function ThemeSidePanel() {
  const panel = useThemeUi((s) => s.panel)
  if (panel === "fonts") return <FontsPanel />
  if (panel === "effects") return <EffectsPanel />
  if (panel === "adjust") return <AdjustPanel />
  if (panel === "filters") return <FiltersPanel />
  if (panel === "colour") return <ColourPanel />
  return null
}
