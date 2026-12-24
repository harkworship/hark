import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { isChorusSlide } from "@/lib/song-style"
import { chorusOnShow, useThemeUi } from "../studio-ui"
import { useSongMode } from "../words"
import { keepLook, leaveLook, showPart } from "../actions"
import { refocusIfLost } from "../focus"

/** Both buttons go with the bar, so the keys move to the slide. */
function endTrial(end: () => void): void {
  end()
  refocusIfLost()
}

/** Replaces the toolbar while a look is on trial. */
export function LookBar() {
  const trial = useThemeUi((s) => s.trial)
  const song = useSongMode()
  const hasChorus = useThemeUi((s) => s.samples.some((x) => isChorusSlide(x.verse)))
  const onChorus = useThemeUi(chorusOnShow)
  if (!trial) return null
  return (
    <div
      role="toolbar"
      aria-label="Look preview"
      className="pointer-events-auto flex h-14 min-w-0 items-center gap-2 rounded-full bg-control py-1.5 pr-1.5 pl-5 shadow-lifted"
    >
      {/* A long name gives way to the buttons, and on a narrow stage so does
          "Previewing". The tooltip has all of the name. */}
      <span className="flex min-w-0 text-[14px] whitespace-nowrap text-text">
        <span className="shrink-0 @max-[700px]/stage:sr-only">Previewing ·&nbsp;</span>
        <span data-look-name title={trial.name} className="min-w-0 truncate font-semibold">
          {trial.name}
        </span>
      </span>
      <Button className="ml-3" onClick={() => endTrial(keepLook)}>
        Use this look
      </Button>
      <Button variant="ghost" onClick={() => endTrial(leaveLook)}>
        Go back
      </Button>
      {song && hasChorus && (
        <div
          role="group"
          aria-label="See the look on"
          className="ml-1 flex shrink-0 rounded-full bg-inset p-1"
        >
          {(
            [
              [false, "Verse"],
              [true, "Chorus"],
            ] as const
          ).map(([chorus, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={onChorus === chorus}
              onClick={() => showPart(chorus)}
              className={cn(
                "h-9 rounded-full px-3.5 text-compact font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
                onChorus === chorus && "bg-chalk text-ink hover:bg-chalk",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
