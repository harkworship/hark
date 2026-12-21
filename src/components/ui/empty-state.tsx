import type { ReactNode } from "react"
import emptyUrl from "@/assets/brand/object-empty.svg"
import foundUrl from "@/assets/brand/object-found.svg"
import mediaUrl from "@/assets/brand/object-media.svg"
import scheduleUrl from "@/assets/brand/object-schedule.svg"
import screenUrl from "@/assets/brand/object-screen.svg"
import slidesUrl from "@/assets/brand/object-slides.svg"
import songUrl from "@/assets/brand/object-song.svg"
import soundUrl from "@/assets/brand/object-sound.svg"
import { cn } from "@/lib/utils"

/** The chrome objects from the Objects board in Figma. */
const OBJECTS = {
  empty: emptyUrl,
  found: foundUrl,
  media: mediaUrl,
  schedule: scheduleUrl,
  screen: screenUrl,
  slides: slidesUrl,
  song: songUrl,
  sound: soundUrl,
} as const

export type ObjectName = keyof typeof OBJECTS

/** One chrome object. It is decoration, so screen readers skip it. */
export function EmptyObject({ name, className }: { name: ObjectName; className?: string }) {
  return (
    <img
      src={OBJECTS[name]}
      alt=""
      aria-hidden
      draggable={false}
      data-object={name}
      className={cn("pointer-events-none shrink-0 object-contain select-none", className)}
    />
  )
}

/**
 * What a panel shows when it has nothing yet: a chrome object, what is missing
 * and what to do next. A view gets one Glacier button at most, so any action
 * here is passed in by the panel that knows whether it already has one.
 */
export function EmptyState({
  object,
  title,
  detail,
  children,
  compact = false,
  side = false,
  className,
}: {
  object: ObjectName
  title: string
  detail: string
  children?: ReactNode
  /** Short panels like Preview. The object drops to 64px. */
  compact?: boolean
  /** Panels too short to stack, like Transcript: object on the left, text beside it. */
  side?: boolean
  className?: string
}) {
  // A short room can't stack the object over the words, so a compact state
  // puts them side by side there, as Transcript always does.
  const besideWhenLow = compact && !side
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-1 items-center justify-center",
        side ? "flex-row gap-4 text-left short:gap-3" : "flex-col text-center",
        !side && (compact ? "gap-1.5 p-3 short:p-2" : "gap-2 p-4"),
        side && "p-3 short:p-2",
        // A side column already has the piece's padding and needs every pixel.
        !side && "[@container_piece_(max-width:160px)]:px-0",
        // Just over strip height, the title and action need the padding.
        !side && "[@container_piece_(176px<height<=208px)]:py-2",
        besideWhenLow && "room-low:flex-row room-low:gap-4 room-low:text-left",
        // A piece at strip height has one line: no object, the words and any
        // action in a row.
        "piece-strip:flex-row piece-strip:justify-start piece-strip:p-0 piece-strip:text-left",
        className,
      )}
    >
      <EmptyObject
        name={object}
        className={cn(
          compact || side ? "size-16" : "size-24 tight:size-16",
          "room-short:hidden",
          // Beside the words it takes their width, so a short room drops it
          // and the detail gets the whole line.
          side && "room-tight:hidden",
          "piece-strip:hidden",
          // A full empty state in a short piece drops it too, so the action
          // stays in view. Narrow pieces wrap the detail onto more lines, so
          // they need more height before it fits.
          !compact &&
            !side &&
            "[@container_piece_(max-height:320px)]:hidden [@container_piece_(max-height:352px)_and_(max-width:240px)]:hidden [@container_piece_(max-height:384px)]:size-16 [@container_piece_(max-height:512px)_and_(max-width:160px)]:hidden",
        )}
      />
      <div
        className={cn(
          "flex max-w-full min-w-0 flex-col gap-1",
          !side && "items-center",
          besideWhenLow && "room-low:items-start",
          "piece-strip:flex-row piece-strip:items-center piece-strip:gap-4",
        )}
      >
        <p
          className={cn(
            "font-display leading-tight font-semibold text-text piece-strip:min-w-0 piece-strip:truncate",
            // A strip under 416px wide keeps the action and drops the title,
            // which would only fit a letter or two beside it.
            // A narrow box barely taller than a strip has no room for it either.
            children &&
              "[@container_piece_(max-height:176px)_and_(max-width:416px)]:hidden [@container_piece_(max-height:208px)_and_(max-width:240px)]:hidden",
            compact ? "text-base" : "text-lg",
          )}
        >
          {title}
        </p>
        <p
          className={cn(
            "max-w-72 text-compact leading-snug text-text-2 piece-strip:max-w-none piece-strip:min-w-0 piece-strip:truncate room-short:hidden",
            // A strip under 640px wide, or a full empty state under 248px tall
            // (320px when narrow, where the detail wraps to four lines), has no
            // room for the detail, so it goes rather than push the action out.
            "[@container_piece_(max-height:176px)_and_(max-width:640px)]:hidden",
            !compact &&
              !side &&
              "[@container_piece_(max-height:248px)]:hidden [@container_piece_(max-height:320px)_and_(max-width:240px)]:hidden",
          )}
        >
          {detail}
        </p>
        {children && (
          <div
            className={cn(
              "mt-2 flex flex-col gap-2 piece-strip:mt-0 piece-strip:shrink-0",
              // In a side column an action keeps its words and drops its icon.
              "[@container_piece_(max-width:160px)]:[&_button]:px-4! [@container_piece_(max-width:160px)]:[&_button>svg]:hidden",
              !side && "items-center",
            )}
          >
            {children}
          </div>
        )}
      </div>
    </div>
  )
}
