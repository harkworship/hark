/** The Slides piece, with a half for Preview and one for the screen. */
import { cn } from "@/lib/utils"
import { PIECE_SHELL } from "@/components/ui/piece"
import { useState, useEffect } from "react"
import { EmptyObject } from "@/components/ui/empty-state"
import { usePreviewSide, useScreenSide } from "./sides"
import { Half, SlidesMore } from "./half"
import type { SideView, Side } from "./side"

/**
 * The Slides piece: a bar of two lists. The left half is what is in Preview,
 * with the held part outlined in chalk; Enter shows it. The right half is what
 * is on screen, with the part the room sees outlined in red. A click on the
 * left cues a part, a double-click or Enter on it shows it, and a click on the
 * right puts that part on screen at once. A single verse opens into its
 * chapter, so either side can read on through it.
 *
 * When only one side has anything, its list fills the bar and the other side
 * says why it is missing in the header. An image or video has no parts: its
 * half holds the media bar instead.
 */
export function SlideStrip() {
  const preview = usePreviewSide()
  const screen = useScreenSide()
  const both = preview.kind !== "none" && screen.kind !== "none"
  const arrived = useArrival(preview.kind !== "none", screen.kind !== "none")
  const leaving = useLeaving(preview, screen)

  return (
    <div data-slot="slides-piece" className={cn(PIECE_SHELL, "overflow-hidden")}>
      {preview.kind === "none" && screen.kind === "none" ? (
        <Alone {...aloneLine(screen)} />
      ) : (
        // Two side columns wide or less, or a slim band, the halves stack. A
        // short slim strip has no room for two rows, so the screen side stays
        // and Preview gives way.
        <div className="flex min-h-0 flex-1 overflow-hidden piece-narrow:flex-col piece-band:piece-slim:flex-col">
          {preview.kind !== "none" ? (
            <Half
              side="preview"
              view={preview}
              alone={!both}
              status={both ? null : screen.status}
              enter={arrived === "preview"}
            />
          ) : (
            leaving === "preview" && <Leaving />
          )}
          {(both || leaving) && (
            <div
              aria-hidden
              className="mx-4 w-px shrink-0 bg-hairline piece-narrow:mx-0 piece-narrow:my-2 piece-narrow:h-px piece-narrow:w-auto piece-band:piece-slim:mx-0 piece-band:piece-slim:my-2 piece-band:piece-slim:h-px piece-band:piece-slim:w-auto piece-mini:hidden"
            />
          )}
          {screen.kind !== "none" ? (
            <Half
              side="screen"
              view={screen}
              alone={!both}
              status={both ? null : "Nothing in Preview"}
              enter={arrived === "screen"}
            />
          ) : (
            leaving === "screen" && <Leaving />
          )}
        </div>
      )}
    </div>
  )
}

const PICK = "Pick something from the Schedule, Search or a Heard card."

/** The bar's one line when nothing is cued and no list is on screen. */
function aloneLine(screen: SideView): { title: string; detail: string } {
  if (screen.blankName !== null) {
    // "B brings John 3:16 back. Or pick something…"
    return {
      title: "Screen is blank",
      detail: `${screen.status.replace(/^Screen is blank\. /, "")} Or ${PICK.charAt(0).toLowerCase()}${PICK.slice(1)}`,
    }
  }
  if (screen.busy) return { title: "Nothing cued", detail: `${screen.status} ${PICK}` }
  return { title: "Nothing cued, nothing on screen", detail: `${PICK} Enter puts it on screen.` }
}

/**
 * The side that just came in beside a list that was alone, so it slides in
 * from its own edge. It stays the same until a side comes or goes again, so
 * a render in between does not play it twice.
 */
function useArrival(hasPreview: boolean, hasScreen: boolean): Side | null {
  const [was, setWas] = useState({ hasPreview, hasScreen, arrived: null as Side | null })
  if (was.hasPreview !== hasPreview || was.hasScreen !== hasScreen) {
    const arrived =
      hasPreview && hasScreen && was.hasScreen && !was.hasPreview
        ? "preview"
        : hasPreview && hasScreen && was.hasPreview && !was.hasScreen
          ? "screen"
          : null
    setWas({ hasPreview, hasScreen, arrived })
    return arrived
  }
  return was.arrived
}

/** Whether the system asks for less motion. */
function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
}

/** How long the split takes, as the split-animate classes in index.css. */
const SPLIT_MS = 200

/**
 * The side that just went while the other stays. Its room shrinks back into
 * its edge, so the list that stays widens to fill the bar instead of jumping.
 * Null once the 200 ms are up, or under reduced motion.
 */
function useLeaving(preview: SideView, screen: SideView): Side | null {
  const hasPreview = preview.kind !== "none"
  const hasScreen = screen.kind !== "none"
  const [seen, setSeen] = useState({ hasPreview, hasScreen })
  const [leaving, setLeaving] = useState<Side | null>(null)
  if (seen.hasPreview !== hasPreview || seen.hasScreen !== hasScreen) {
    const wasBoth = seen.hasPreview && seen.hasScreen
    setSeen({ hasPreview, hasScreen })
    const goes = wasBoth && hasPreview !== hasScreen && !reducedMotion()
    setLeaving(goes ? (hasPreview ? "screen" : "preview") : null)
  }
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => setLeaving(null), SPLIT_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  return leaving
}

/** The room of a side that just went, shrinking into its edge. */
function Leaving() {
  return (
    <div
      data-slot="slide-half-leaving"
      aria-hidden
      className="pointer-events-none min-w-0 flex-1 split-animate-out"
    />
  )
}

/** The bar with nothing to list: a title and a line under it. */
function Alone({ title, detail }: { title: string; detail: string }) {
  return (
    // A narrow piece drops the picture and lets the title wrap, so the words
    // keep the room. A strip 384px wide or less drops the picture too. Narrow
    // and strip height, the title alone is left. One side column wide, it
    // loses the dot and steps down a size. The detail needs a band's height,
    // and there it keeps to two lines.
    <div data-slot="slides-alone" className="flex min-h-0 min-w-0 flex-1 items-start gap-4">
      <EmptyObject
        name="slides"
        className="size-16 piece-strip:size-12 piece-narrow:hidden piece-slim:hidden"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-h-8 shrink-0 items-center gap-2 piece-narrow:items-start">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full bg-text-dim piece-narrow:mt-[7px] [@container_piece_(max-width:160px)]:hidden"
          />
          <h3 className="min-w-0 flex-1 truncate font-display text-xl leading-[1.1] font-medium text-text piece-narrow:whitespace-normal piece-tiny:line-clamp-2 [@container_piece_(max-width:160px)]:text-base">
            {title}
          </h3>
          <SlidesMore />
        </div>
        <p className="text-sm leading-[1.4] text-text-3 piece-band:line-clamp-2 piece-tiny:hidden [@container_piece_(max-height:104px)]:hidden [@container_piece_(max-height:176px)_and_(max-width:240px)]:hidden">
          {detail}
        </p>
      </div>
    </div>
  )
}
