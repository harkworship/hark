/** The Song designer's Sections: the letter case, darkness, label and chorus style of each part of a hymn. */
import { useMemo } from "react"
import { RotateCcwIcon } from "lucide-react"
import type { TextEffectKind, ThemeSongDesign } from "@/types/broadcast"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { useBrandStore } from "@/stores/brand-store"
import { makeEffect } from "@/lib/text-effects"
import { LETTER_CASES, letterCaseOf, songDesignOf, type SongLetterCase } from "@/lib/song-style"
import { Chip, Helper, Section } from "../../shell"
import { SliderRow, SwitchRow } from "../../fields"
import { Swatch } from "../../colour-picker"
import { chorusOnShow, themeUi, useThemeUi } from "../studio-ui"
import { firstSlide } from "../hymn"
import { MoreColours } from "../more-colours"
import {
  colourEdit,
  draft,
  pictureWord,
  resetChorus,
  setAdjust,
  setChorus,
  setLetterCase,
  setSameAsVerses,
  setSong,
  showPart,
  step,
  type SongPart,
} from "../actions"
import { useSong } from "../words"

/** True when the hymn on show has a chorus or refrain. */
function useHasChorus(): boolean {
  return useThemeUi((s) => firstSlide(s.samples, true) >= 0)
}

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

/** Colour the chorus words, reading the chorus fresh so a drag keeps its other changes. */
function setChorusColour(color: string): void {
  const t = draft()
  const chorus = t ? songDesignOf(t).chorus : null
  if (chorus) setChorus({ text: { ...chorus.text, color } }, false)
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
  const word = useBroadcastStore((s) => pictureWord(s.draftTheme))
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
                "h-9 flex-1 rounded-full text-compact font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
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
                label={onChorus && chorus ? `Darken ${word} on choruses` : `Darken ${word}`}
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
                <p className="mb-2 text-compact text-text-2">In theme colours</p>
                <div className="flex flex-wrap gap-3">
                  {colours.map((c) => (
                    <Swatch
                      key={c}
                      colour={c}
                      label={`Chorus colour ${c}`}
                      on={chorus.text.color.toLowerCase() === c}
                      onPick={() => setChorus({ text: { ...chorus.text, color: c } })}
                    />
                  ))}
                  <MoreColours
                    label="More chorus colours"
                    value={chorus.text.color}
                    listed={colours}
                    onChange={colourEdit(setChorusColour)}
                  />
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
