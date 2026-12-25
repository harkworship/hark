import {
  BookOpenIcon,
  CheckIcon,
  LayersIcon,
  ListIcon,
  MicIcon,
  SearchIcon,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { chooseTranslation } from "@/engine/translation"
import { languageName, packs, usePacks } from "@/engine/packs"
import { cn } from "@/lib/utils"
import { useBibleStore } from "@/stores/bible-store"
import { AddBibleRows } from "./add-packs"
import { Card, CardHead, SectionHead } from "./parts"
import { RemoveDownload } from "./remove-download"

const EFFECTS: [LucideIcon, string][] = [
  [MicIcon, "Newly detected verses use this version."],
  [SearchIcon, "Search and the Bible picker show this Bible."],
  [LayersIcon, "The verse on screen keeps its version."],
  [ListIcon, "Verses already in the schedule keep theirs."],
]

export function BibleSection() {
  const translations = useBibleStore((s) => s.translations)
  const active = useBibleStore((s) => s.activeTranslationId)
  const count = translations.length
  const removing = usePacks((s) => s.removing)

  return (
    <>
      <SectionHead
        title="Bible version"
        intro="Choose the Bible Hark uses for verses it hears and verses you search."
      />
      <Card>
        <CardHead
          id="installed-bibles"
          title="Installed Bibles"
          aside={<span className="text-compact text-text-2">{count} on this computer</span>}
        />
        <ul aria-labelledby="installed-bibles" className="flex flex-col gap-2">
          {translations.map((t) => {
            const inUse = t.id === active
            return (
              <li
                key={t.id}
                className={cn(
                  "flex items-center gap-4 rounded-tile px-4 py-3",
                  inUse ? "bg-chalk text-ink" : "bg-inset text-text",
                )}
              >
                <BookOpenIcon
                  className={cn("size-[18px] shrink-0", inUse ? "text-ink/70" : "text-text-3")}
                  aria-hidden
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-semibold">{t.title}</span>
                  <span className={cn("text-compact", inUse ? "text-ink/70" : "text-text-2")}>
                    {t.abbreviation} · {languageName(t.language)}
                  </span>
                </div>
                {inUse ? (
                  <span className="flex items-center gap-1.5 text-compact font-semibold">
                    <CheckIcon className="size-4" aria-hidden />
                    In use
                  </span>
                ) : (
                  <div className="flex shrink-0 items-center gap-1">
                    {!t.built_in && (
                      <RemoveDownload
                        size="sm"
                        aria-label={`Remove ${t.abbreviation}`}
                        ask={`Remove ${t.abbreviation} from this computer?`}
                        body="To use it again, Hark has to download it again, which needs the internet."
                        disabled={removing !== null}
                        removing={removing === t.id}
                        onRemove={() => void packs.remove(t)}
                      />
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Use ${t.abbreviation}`}
                      onClick={() => void chooseTranslation(t.id)}
                    >
                      Use this Bible
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </Card>
      <Card>
        <CardHead
          id="add-bibles"
          title="Add a Bible"
          aside={<span className="text-compact text-text-2">Free to download</span>}
        />
        <AddBibleRows />
      </Card>
      <Card>
        <CardHead title="When you change the Bible version" />
        <ul className="flex flex-col gap-3">
          {EFFECTS.map(([Icon, text]) => (
            <li key={text} className="flex items-center gap-3 text-sm text-text-2">
              <Icon className="size-[18px] shrink-0 text-text-3" aria-hidden />
              {text}
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}
