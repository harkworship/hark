/** The finder's second view: one song's verses, to send one or several together. */
import { use, useState } from "react"
import { ArrowUpRightIcon, ChevronLeftIcon, CornerDownLeftIcon, PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { MOD } from "@/lib/keys"
import { cn } from "@/lib/utils"
import { addSong, sendSong, songIn } from "@/search/actions"
import { retrySong, songOf, useSongFailed } from "@/search/data"
import { search } from "@/search/store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { SongHit } from "@/types"
import { songMeta } from "./finder-words"
import { Hints, TryAgain } from "./parts"

/** React only autofocuses form controls. Stable, so it runs once on mount. */
const focusOnMount = (el: HTMLElement | null) => el?.focus()

export function SongVerses({ hit, onBack }: { hit: SongHit; onBack: () => void }) {
  const song = use(songOf(hit.hymnalSlug, hit.id))
  const failed = useSongFailed(hit.hymnalSlug, hit.id)
  const scheduled = useScheduleStore((s) => s.items)
  const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set([0]))
  const [at, setAt] = useState(0)
  const sections = song?.sections ?? []
  const again = songIn(scheduled, hit)

  if (!song || sections.length === 0) {
    return (
      <div className="flex flex-col items-start gap-4 p-6">
        <Button variant="secondary" onClick={onBack} autoFocus>
          <ChevronLeftIcon />
          Songs
        </Button>
        {failed ? (
          <div className="flex items-center gap-3 text-sm text-warning">
            <span>{`Hark couldn't read ${hit.title}. Try again.`}</span>
            <TryAgain onRetry={() => retrySong(hit.hymnalSlug, hit.id)} />
          </div>
        ) : (
          <p className="text-sm text-text-2">This song has no verses to show.</p>
        )}
      </div>
    )
  }

  const toggle = (i: number) =>
    setTicked((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  const allTicked = ticked.size === sections.length
  const tickAll = () => setTicked(allTicked ? new Set() : new Set(sections.map((_, i) => i)))
  const picked = [...ticked].sort((a, b) => a - b)
  const send = async () => {
    if (picked.length === 0) return
    if (await sendSong(hit, picked, search.begin(), song)) search.close()
  }
  const add = () => void addSong(hit, again, search.begin())
  const moveTo = (i: number) => {
    setAt(i)
    document.getElementById(`song-part-${i}`)?.scrollIntoView({ block: "nearest" })
  }

  return (
    <>
      <div className="flex items-center gap-4 border-b border-hairline px-4 py-4">
        <Button variant="secondary" onClick={onBack}>
          <ChevronLeftIcon />
          Songs
        </Button>
        <h2 className="truncate font-display text-[28px] leading-tight font-semibold">
          {song.title}
        </h2>
        <span className="min-w-0 truncate text-compact text-text-2">{songMeta(hit, again)}</span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={add}>
          <PlusIcon />
          {again ? "Add again" : "Add to schedule"}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
        <p className="px-3 pt-2 pb-1 text-compact text-text-2">
          <span className="font-semibold text-text">Verses</span> Tick more than one to send them
          together
        </p>
        <button
          type="button"
          role="checkbox"
          aria-checked={allTicked ? true : ticked.size > 0 ? "mixed" : false}
          onClick={tickAll}
          className="flex min-h-14 items-center gap-4 rounded-2xl px-3 text-left outline-none hover:bg-control focus-visible:shadow-focus"
        >
          <Tick state={allTicked ? "on" : ticked.size > 0 ? "some" : "off"} />
          <span>
            <span className="block text-[15px] font-semibold">Select all</span>
            <span className="block text-compact text-text-2">
              {ticked.size} of {sections.length} ticked
            </span>
          </span>
        </button>
        <div
          role="listbox"
          aria-label="Verses"
          aria-multiselectable
          aria-activedescendant={`song-part-${at}`}
          tabIndex={0}
          ref={focusOnMount}
          className="flex flex-col gap-1 outline-none"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            const last = sections.length - 1
            if (e.key === "ArrowDown") moveTo(Math.min(at + 1, last))
            else if (e.key === "ArrowUp") moveTo(Math.max(at - 1, 0))
            else if (e.key === "Home") moveTo(0)
            else if (e.key === "End") moveTo(last)
            else if (e.key === " ") toggle(at)
            else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) add()
            else if (e.key === "Enter") void send()
            else if (e.key === "Backspace" || e.key === "ArrowLeft") onBack()
            else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") tickAll()
            else return
            e.preventDefault()
          }}
        >
          {sections.map((s, i) => {
            const on = ticked.has(i)
            return (
              <div
                key={s.position}
                id={`song-part-${i}`}
                role="option"
                aria-selected={on}
                onClick={() => {
                  setAt(i)
                  toggle(i)
                }}
                className={cn(
                  "flex min-h-15 cursor-default items-center gap-4 rounded-2xl px-3 py-2",
                  i === at ? "bg-sel text-sel-text ring-1 ring-sel-edge" : "hover:bg-control",
                )}
              >
                <Tick state={on ? "on" : "off"} onSel={i === at} />
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold">{s.label}</span>
                  <span
                    className={cn(
                      "block truncate text-compact",
                      i === at ? "text-sel-muted" : "text-text-2",
                    )}
                  >
                    {s.text.split("\n")[0]}
                  </span>
                </span>
              </div>
            )
          })}
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-hairline px-6 py-3.5">
        <Hints
          items={[
            ["Space", "Tick"],
            ["↑↓", "Move"],
            [`${MOD}↵`, "Add song"],
            ["⌫", "Back"],
            ["Esc", "Close"],
          ]}
        />
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => search.close()}>
          Cancel
        </Button>
        <Button disabled={picked.length === 0} onClick={() => void send()}>
          <ArrowUpRightIcon />
          {picked.length === 0
            ? "Tick a verse to send"
            : picked.length === 1
              ? `Send ${sections[picked[0]!]!.label} to Preview`
              : `Send ${picked.length} verses to Preview`}
          <CornerDownLeftIcon aria-hidden className="size-4" />
        </Button>
      </div>
    </>
  )
}

/** A checkbox square. On the white cursor row it takes the dark selection colors. */
function Tick({ state, onSel = false }: { state: "on" | "off" | "some"; onSel?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-[22px] shrink-0 place-items-center rounded border-2",
        state === "off"
          ? onSel
            ? "border-sel-text/50"
            : "border-text-2"
          : onSel
            ? "border-sel-text bg-sel-text text-sel"
            : "border-text bg-text text-ink",
      )}
    >
      {state === "on" && (
        <svg viewBox="0 0 12 12" className="size-3">
          <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      )}
      {state === "some" && <span className="h-0.5 w-2.5 rounded-full bg-current" />}
    </span>
  )
}
