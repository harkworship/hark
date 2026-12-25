import { useEffect, useRef, type RefObject } from "react"
import { useWordsHeard } from "@/hooks/use-sermon-summary"
import { updatedAgo } from "@/lib/summary-points"
import { cn } from "@/lib/utils"
import type { Sermon } from "../summary-editing"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { Loader } from "@/components/ui/loader"
import { plural, isSignedOut } from "./shared"

/**
 * Say when a rewrite lands. The status line changes with every word heard,
 * so it is not a live region itself. Stable, so it subscribes once.
 */
function announceRewrites(el: HTMLElement | null) {
  if (!el) return
  return useSermonSummaryStore.subscribe((s, prev) => {
    if (s.lastUpdatedAt === null || s.lastUpdatedAt === prev.lastUpdatedAt) return
    const text =
      s.paragraphs === prev.paragraphs
        ? "Summary checked. No change."
        : `Summary updated. ${plural(s.paragraphs.length, "point", "points")}.`
    // A screen reader skips the same words again, so a space tells them apart.
    el.textContent = el.textContent === text ? `${text}\u00a0` : text
  })
}

/** The name of the piece and what the summary is doing. */
export function SummaryHeader({
  heading,
  sermon,
  lone,
}: {
  heading: RefObject<HTMLHeadingElement | null>
  sermon: Sermon
  lone: boolean
}) {
  const listening = useTranscriptStore((s) => s.isTranscribing)
  const updating = sermon.status === "updating"
  const signedOut = isSignedOut(sermon)
  return (
    // Too narrow for the status beside the name, it goes under it. The smallest
    // square drops it so the button under it stays in view, unless it says why
    // the summary stopped.
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-hairline px-4 py-3 [@container(height<320px)]:py-2",
        lone &&
          "[@container(height<104px)]:min-w-0 [@container(height<104px)]:flex-1 [@container(height<104px)]:flex-nowrap [@container(height<104px)]:border-b-0",
      )}
    >
      <h2
        ref={heading}
        data-part="heading"
        tabIndex={-1}
        className="max-w-full min-w-0 truncate rounded-sm text-sm font-semibold text-text outline-none focus-visible:shadow-focus"
      >
        Sermon summary
      </h2>
      <p ref={announceRewrites} data-part="announce" role="status" className="sr-only" />
      <p
        className={cn(
          "flex min-w-0 flex-1 basis-24 items-center gap-1.5 text-xs text-text-2",
          // As StatusText reads: a problem shows only while Sermon is on.
          !(sermon.enabled && !updating && (signedOut || sermon.capped)) &&
            "[@container_piece_(max-height:88px)_and_(max-width:240px)]:hidden",
          lone && "[@container(height<104px)_and_(width<352px)]:hidden",
        )}
      >
        {updating && <Loader />}
        <span className="truncate">
          <StatusText
            enabled={sermon.enabled}
            updating={updating}
            listening={listening}
            lastUpdatedAt={sermon.lastUpdatedAt}
            signedOut={signedOut}
            capped={sermon.capped}
          />
        </span>
      </p>
      <p
        className={cn(
          "hidden shrink-0 text-xs text-text-3 @[576px]:block",
          lone && "[@container(height<104px)]:hidden",
        )}
      >
        Rewrites at most once a minute as new words come in.
      </p>
    </div>
  )
}

function StatusText({
  enabled,
  updating,
  listening,
  lastUpdatedAt,
  signedOut,
  capped,
}: {
  enabled: boolean
  updating: boolean
  listening: boolean
  lastUpdatedAt: number | null
  signedOut: boolean
  capped: boolean
}) {
  // Read here, so a final segment renders only this text, not the points.
  const words = useWordsHeard()
  const heard = plural(words, "word heard", "words heard")
  if (updating) return `Updating · ${heard}`
  if (!enabled) return "Sermon is off"
  if (signedOut) return `Signed out of Hark Cloud · ${heard}`
  if (capped) return `Summary stopped for this sermon · ${heard}`
  if (lastUpdatedAt !== null) return <UpdatedText at={lastUpdatedAt} heard={heard} />
  if (listening) return `Listening · ${heard}`
  return "Not listening"
}

/**
 * "Updated 40 s ago", kept current by writing the text node every few
 * seconds, so the piece does not render for a clock.
 */
function UpdatedText({ at, heard }: { at: number; heard: string }) {
  const el = useRef<HTMLSpanElement>(null)
  const text = (now: number) => `${updatedAgo(at, now)} · ${heard}`
  useEffect(() => {
    const tick = () => {
      if (el.current) el.current.textContent = text(Date.now())
    }
    tick()
    const timer = setInterval(tick, 5_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the words read only these two
  }, [at, heard])
  return <span ref={el}>{text(Date.now())}</span>
}
