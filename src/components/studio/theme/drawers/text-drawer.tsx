/** Text: how the verse and its reference are set. */
import { useBroadcastStore } from "@/stores"
import { logoOf, setReference, edit, addLabel, pickLogo, placeLogo } from "../actions"
import { Section, Chip } from "../../shell"
import { RoleRow } from "../role-row"
import { SwitchRow } from "../../fields"
import { Button } from "@/components/ui/button"
import { TagIcon, ImagePlusIcon } from "lucide-react"
import { focusAdded } from "../focus"
import { themeUi } from "../studio-ui"
import { FONT_PAIRS } from "../fonts"
import { cn } from "@/lib/utils"

// Text

/** The reference is "Smaller" at this share of the verse size. */
const SMALLER = 0.6

export function TextDrawer() {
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
              const src = await pickLogo()
              if (src) {
                placeLogo(src)
                themeUi.set({ sel: "logo" })
                focusAdded()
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
