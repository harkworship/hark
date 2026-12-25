/** Setup: add Bibles and hymnals. */
import { bibleActions } from "@/search/bible"
import { useBibleStore } from "@/stores/bible-store"
import { useSongStore } from "@/stores/song-store"
import { visibleHymnals } from "@/lib/hymnal-visibility"
import { songActions } from "@/search/songs"
import { useSetup, setup } from "@/engine/first-launch"
import { usePacks } from "@/engine/packs"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { CheckIcon } from "lucide-react"
import { AddPackTiles } from "@/components/settings/add-packs"
import { useLoad } from "./use-load"
import { Layout, CARD, Glow, CardHead } from "./layout"
import { Problem } from "./parts"

const loadBibles = () =>
  bibleActions.loadTranslations().then(
    () => true,
    (e: unknown) => (console.error(e), false),
  )

export function LibraryStep() {
  const translations = useBibleStore((s) => s.translations)
  const active = useBibleStore((s) => s.activeTranslationId)
  const hymnals = useSongStore((s) => s.hymnals)
  const bibles = translations.filter((t) => t.is_downloaded || t.id === active)
  const books = visibleHymnals(hymnals)
  const [biblesLoad, reloadBibles] = useLoad(translations.length > 0, loadBibles)
  const [hymnalsLoad, reloadHymnals] = useLoad(hymnals.length > 0, songActions.loadHymnals)
  // The Bible being switched to, and one that wouldn't switch, with why.
  const switching = useSetup((s) => s.switchingBible)
  const failed = useSetup((s) => s.bibleFailed)
  const choose = (id: number) => void setup.chooseBible(id)
  const failedName = translations.find((t) => t.id === failed?.id)?.abbreviation ?? "that Bible"
  const adding = usePacks((s) => Object.keys(s.adding).length > 0)
  return (
    <Layout
      n={3}
      title="Your Bibles and hymnals"
      intro="These came with Hark and work without internet. Pick the Bible Hark finds verses in. Add more Bibles and hymnals with one press, now or later."
      back="speech"
      hint={adding ? "What you add keeps downloading while you carry on." : null}
      action={
        // Not before Hark has the Bible the operator picked.
        <Button
          size="lg"
          className="short:h-10"
          disabled={switching !== null}
          onClick={() => setup.goto("keys")}
        >
          Continue
        </Button>
      }
      card={
        <section data-slot="first-launch-card" className={cn(CARD, "p-0 short:p-0 tight:p-0")}>
          <Glow />
          {/* The list scrolls inside the card, held in from its edge so the
              scrollbar and a half-scrolled tile stay clear of the round corners. */}
          <div
            data-library-scroll
            className="m-3 flex min-h-0 flex-col gap-6 overflow-y-auto p-5 short:gap-4 short:p-3 tight:p-2"
          >
            <div className="flex flex-col gap-3">
              <CardHead title="Bibles" count={bibles.length} />
              <div role="status" data-slot="bibles-problem" className="empty:hidden">
                {failed && (
                  <Problem
                    text={`Hark couldn't switch to ${failedName}, so it still uses the one ticked. ${failed.why}`}
                    onRetry={() => choose(failed.id)}
                  />
                )}
                {biblesLoad === "failed" && bibles.length === 0 && (
                  <Problem text="The Bibles on this computer didn't load." onRetry={reloadBibles} />
                )}
              </div>
              {bibles.length > 0 ? (
                <RadioGroup
                  aria-label="Bible Hark finds verses in"
                  value={String(switching ?? active)}
                  onValueChange={(v) => choose(Number(v))}
                  className="grid grid-cols-3 gap-2.5 p-0.5"
                >
                  {bibles.map((t) => {
                    const chosen = t.id === (switching ?? active)
                    return (
                      <label
                        key={t.id}
                        htmlFor={`bible-${t.id}`}
                        data-chosen={chosen}
                        className={cn(
                          "flex min-w-0 cursor-pointer flex-col gap-1 rounded-tile bg-raised p-4 tight:p-3",
                          chosen && "ring-[1.5px] ring-sel-edge",
                        )}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-display text-3xl leading-none font-semibold short:text-2xl">
                            {t.abbreviation}
                          </span>
                          <RadioGroupItem id={`bible-${t.id}`} value={String(t.id)} />
                        </span>
                        <span className="truncate text-compact text-text-2">{t.title}</span>
                        <span className="mt-2 text-compact text-text-3 tight:mt-1">
                          {t.id === switching
                            ? "Switching…"
                            : t.id === active
                              ? "Hark uses this one"
                              : t.built_in
                                ? "Built in"
                                : "Added"}
                        </span>
                      </label>
                    )
                  })}
                </RadioGroup>
              ) : biblesLoad === "loading" ? (
                <p className="text-sm text-text-2">Looking for the Bibles on this computer…</p>
              ) : biblesLoad === "done" ? (
                <p className="text-sm text-text-2">
                  Hark found no Bibles on this computer. Reinstalling Hark brings back the ones it
                  comes with.
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-3">
              <CardHead title="Hymnals" count={books.length} />
              {books.length > 0 ? (
                <ul className="grid grid-cols-2 gap-2.5">
                  {books.map((h) => (
                    <li
                      key={h.slug}
                      className="flex min-w-0 flex-col gap-1 rounded-tile bg-raised p-4 tight:p-3"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-display text-2xl leading-tight font-semibold">
                          {h.name}
                        </span>
                        <CheckIcon aria-hidden className="size-4 shrink-0 text-text-2" />
                      </span>
                      <span className="text-compact text-text-2">
                        {h.songCount === 1 ? "1 hymn" : `${h.songCount} hymns`}
                      </span>
                      <span className="mt-2 text-compact text-text-3 tight:mt-1">
                        {h.builtin ? "Built in" : "Added"}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : hymnalsLoad === "loading" ? (
                <p className="text-sm text-text-2">Looking for the hymnals on this computer…</p>
              ) : hymnalsLoad === "failed" ? (
                <div role="status">
                  <Problem
                    text="The hymnals on this computer didn't load."
                    onRetry={reloadHymnals}
                  />
                </div>
              ) : (
                <p className="text-sm text-text-2">
                  No hymnals yet. Add one below, or import your own later with Manage hymnals in
                  Library &gt; Songs.
                </p>
              )}
            </div>
            <div className="border-t border-hairline pt-6 short:pt-4">
              <AddPackTiles />
            </div>
          </div>
        </section>
      }
    />
  )
}
