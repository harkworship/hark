import type { TextEffectKind, ThemeTextEffect } from "@/types/broadcast"
import { cn } from "@/lib/utils"
import {
  EFFECT_CONTROLS,
  EFFECT_KINDS,
  EFFECT_LABELS,
  effectKindOf,
  makeEffect,
} from "@/lib/text-effects"
import { Section, SidePanel } from "../../shell"
import { SliderRow, SwitchRow } from "../../fields"
import { Swatch } from "../../colour-picker"
import { themeUi } from "../studio-ui"
import { EffectThumb } from "../thumb"
import { MoreColours } from "../more-colours"
import { colourEdit, editWords, step } from "../actions"
import { useSongMode, useTextEffect, useVerseText } from "../words"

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

export function EffectsPanel() {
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
    <SidePanel title="Effects" onClose={themeUi.closePanel}>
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
