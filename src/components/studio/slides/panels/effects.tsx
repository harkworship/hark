import type { TextEffectType, TextElement } from "@/types/presentation"
import { TEXT_EFFECTS, textEffectStyle } from "@/lib/element-look"
import { Chip, Helper, Section } from "../../shell"
import { SliderRow, Tile } from "../../fields"
import { Swatch } from "../../colour-picker"
import { patchSelected } from "../actions"
import { sliderStart } from "../toolbars/panels-behind"

const EFFECT_COLOURS = ["#000000", "#ffffff", "#38d6ff", "#ffb020", "#ff6b4a", "#a58cff"]

export function EffectsPanel({ el }: { el: TextElement }) {
  const effect = el.effect ?? { type: "none" as TextEffectType, intensity: 50 }
  const set = (type: TextEffectType) =>
    patchSelected((e) =>
      e.type === "text"
        ? {
            effect:
              type === "none" ? null : { type, intensity: effect.intensity, color: effect.color },
          }
        : null,
    )
  return (
    <>
      <Section title="Style">
        <div className="grid grid-cols-3 gap-3">
          {TEXT_EFFECTS.map((t) => (
            <Tile key={t.id} label={t.label} on={effect.type === t.id} onClick={() => set(t.id)}>
              <span
                aria-hidden
                className="font-display text-[34px] font-bold text-text"
                style={textEffectStyle(
                  t.id === "none" ? null : { type: t.id, intensity: 60 },
                  "#f5f5f5",
                  34,
                )}
              >
                Ag
              </span>
            </Tile>
          ))}
        </div>
      </Section>
      {effect.type !== "none" && (
        <>
          <SliderRow
            label="Intensity"
            value={effect.intensity}
            min={0}
            max={100}
            onStart={sliderStart}
            onChange={(intensity) =>
              patchSelected(
                (e) =>
                  e.type === "text" && e.effect ? { effect: { ...e.effect, intensity } } : null,
                false,
              )
            }
          />
          {effect.type !== "lift" && (
            <Section title="Effect colour">
              <div className="flex flex-wrap gap-2">
                <Chip
                  on={!effect.color}
                  onClick={() =>
                    patchSelected((e) =>
                      e.type === "text" && e.effect
                        ? { effect: { ...e.effect, color: undefined } }
                        : null,
                    )
                  }
                >
                  Auto
                </Chip>
                {EFFECT_COLOURS.map((c) => (
                  <Swatch
                    key={c}
                    colour={c}
                    on={effect.color === c}
                    onPick={(color) =>
                      patchSelected((e) =>
                        e.type === "text" && e.effect ? { effect: { ...e.effect, color } } : null,
                      )
                    }
                  />
                ))}
              </div>
            </Section>
          )}
        </>
      )}
      <Helper>Effects show on the projector exactly as they show here.</Helper>
    </>
  )
}
