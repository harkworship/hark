/** The card for what Hark just heard. */
import { useIsland, island, HEARD_MS } from "@/engine/island"
import { useKeyLabel } from "@/lib/hotkeys-live"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { ChevronLeftIcon, ChevronRightIcon, ArrowUpRightIcon } from "lucide-react"
import { ARIA_OFF, onPressKey, onPressPointer, onPressClick } from "./press"

/** `below` puts a rule between it and the problem card above. */
export function HeardCard({ below }: { below: boolean }) {
  const heard = useIsland((s) => s.heard)
  const page = useIsland((s) => s.page)
  const hidesAt = useIsland((s) => s.hidesAt)
  const showKey = useKeyLabel("showHeard")
  const item = heard[page]
  if (!item) return null
  const word = item.maybe ? "Maybe" : "Heard"

  return (
    <div
      role="group"
      aria-label={`${word} ${item.title}`}
      className={cn(
        "mx-4 grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-x-6 px-1 pt-1 pb-4",
        below && "border-t border-hairline pt-4",
      )}
    >
      <div className="flex min-w-0 flex-col justify-center gap-1">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-hear">
          {heard.length > 1 ? (
            <>
              <span>
                {word} · {page + 1} of {heard.length}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Newer"
                aria-disabled={page === 0}
                className={ARIA_OFF}
                onClick={() => island.turn(-1)}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Older"
                aria-disabled={page === heard.length - 1}
                className={ARIA_OFF}
                onClick={() => island.turn(1)}
              >
                <ChevronRightIcon />
              </Button>
            </>
          ) : item.maybe ? (
            "Maybe · heard just now"
          ) : (
            "Heard just now"
          )}
        </div>
        <p className="line-clamp-2 font-display text-[28px] leading-tight font-semibold break-words">
          {item.title}
        </p>
        {item.tag && <p className="truncate text-xs font-semibold text-text-2">{item.tag}</p>}
      </div>
      <p className="line-clamp-3 self-center text-[15px] leading-snug whitespace-pre-line text-text-2">
        {item.text}
      </p>
      <div
        className="col-span-2 mt-3 flex items-center gap-2"
        onKeyDown={onPressKey}
        onPointerDown={onPressPointer}
        onClickCapture={onPressClick}
      >
        <HidesIn key={hidesAt} at={hidesAt} />
        <Button variant="secondary" size="sm" className="ml-auto" onClick={island.dismissHeard}>
          Not now
        </Button>
        <Button variant="secondary" size="sm" onClick={() => void island.previewHeard()}>
          Preview
        </Button>
        <Button size="sm" onClick={() => void island.showHeard()}>
          <ArrowUpRightIcon />
          Show
          <kbd className="font-sans text-xs font-semibold">{showKey}</kbd>
        </Button>
      </div>
    </div>
  )
}

/**
 * A draining bar and a seconds count until the heard card hides. The bar
 * keeps running under reduced motion (see index.css), because it carries
 * information. It starts from the time left, not from full.
 */
function HidesIn({ at }: { at: number }) {
  const bindBar = (el: HTMLElement | null) => {
    if (!el) return
    el.style.animation = `hark-countdown ${HEARD_MS}ms linear ${at - HEARD_MS - Date.now()}ms forwards`
  }
  const bindCount = (el: HTMLElement | null) => {
    if (!el) return
    const paint = () => {
      el.textContent = `Hides in ${Math.max(0, Math.ceil((at - Date.now()) / 1000))} s`
    }
    paint()
    const timer = setInterval(paint, 1000)
    return () => clearInterval(timer)
  }

  return (
    <span className="flex items-center gap-2 text-sm whitespace-nowrap text-text-2">
      <span aria-hidden className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-wash">
        <span ref={bindBar} className="block h-full origin-left rounded-full bg-hear" />
      </span>
      <span ref={bindCount} className="tabular-nums" />
    </span>
  )
}
