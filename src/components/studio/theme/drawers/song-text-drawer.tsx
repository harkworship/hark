/** The Song designer's Text drawer: the lyrics and title, the label and logo, and font pairs. */
import { ImagePlusIcon, TagIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { songDesignOf } from "@/lib/song-style"
import { Section } from "../../shell"
import { focusAdded } from "../focus"
import { themeUi } from "../studio-ui"
import { FONT_PAIRS } from "../fonts"
import { RoleRow } from "../role-row"
import { addLabel, edit, logoOf, pickLogo, placeLogo } from "../actions"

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
