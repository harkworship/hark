/** One deck in the library, as a card or as a row. */
import { memo, useMemo } from "react"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Button } from "@/components/ui/button"
import { CardName } from "@/components/ui/rename-field"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { LogoTag } from "@/components/logo/logo-tag"
import { cn, REVEAL_IN_ROW, ROOM_IN_ROW, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import type { Presentation } from "@/types"
import { deckActions, REMOVE, type DeckActs } from "./deck-actions"
import { rowButtonProps, rowProps } from "./library-rows"

/** "6 slides · Hark · 17 Nov", with PowerPoint for a deck that was imported. */
function meta(p: Presentation): string {
  const n = p.slides.length
  const from = p.source?.kind === "pptx" ? "PowerPoint" : "Hark"
  const date = new Date(p.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
  return `${n} ${n === 1 ? "slide" : "slides"} · ${from} · ${date}`
}

interface DeckProps {
  deck: Presentation
  acts: DeckActs
  selected: boolean
  /** It is the logo. */
  isLogo: boolean
  /** Its name is a field now. */
  renaming: boolean
  /** The one deck Tab goes to. */
  tabStop: boolean
}

/** What a card and a row have in common: how the deck is dragged, clicked and reached. */
const deckProps = ({ deck, acts, selected, tabStop }: DeckProps) => ({
  ...rowProps({
    id: deck.id,
    name: deck.title,
    tabStop,
    drag: { kind: "presentation", id: deck.id },
    cue: () => acts.cue(deck),
    show: () => acts.show(deck),
  }),
  "aria-current": selected || undefined,
})

/** The picture of a deck. */
export const DeckThumb = memo(function DeckThumb({ deck }: { deck: Presentation }) {
  // The first slide the room would see. With every slide hidden, the first there is.
  const first = deck.slides.find((s) => !s.hidden) ?? deck.slides[0]
  // ScaledSlideView is memoized, so a stable flattened slide keeps it from repainting.
  const slide = useMemo(
    () => (first ? flattenForDisplay(first, deck.master, deck.size) : null),
    [first, deck.master, deck.size],
  )
  return slide ? (
    <ScaledSlideView slide={slide} videos="still" className={SKIP_OUT_OF_VIEW} />
  ) : (
    <div className="flex h-full items-center justify-center text-xs text-text-3">Empty</div>
  )
})

/**
 * A deck's buttons. Hidden until the card is hovered, but shown whenever one
 * of them has keyboard focus, so tabbing onto one never lands on something
 * invisible.
 */
function DeckButtons({ deck, acts, selected, tabStop }: DeckProps) {
  return deckActions(deck, acts).map(({ label, icon: Icon, run }) => (
    <Button
      key={label}
      variant="ghost"
      size="icon-xs"
      className={cn(
        // Pressed over 36 px of height, in the space around it.
        "relative size-5 shrink-0 after:absolute after:-inset-x-0.5 after:-inset-y-2 focus-visible:opacity-100",
        REVEAL_IN_ROW,
        // The selected card is white in both themes.
        selected && "text-sel-text hover:bg-sel-text/10 hover:text-sel-text",
        label === REMOVE && "hover:text-warning",
      )}
      title={label}
      aria-label={label}
      {...rowButtonProps(tabStop, (row) => run(deck, row))}
    >
      <Icon className="size-3" />
    </Button>
  ))
}

/** Card for the large, medium and small views. `dense` shows the slide count and no title bar. */
export const DeckCard = memo(function DeckCard({
  dense,
  ...props
}: DeckProps & { dense?: boolean }) {
  const { deck, acts, selected, isLogo, renaming } = props
  const name = (className?: string) => (
    <CardName
      name={deck.title}
      editing={renaming}
      onRename={(title) => acts.rename(deck, title)}
      onDone={acts.endRename}
      className={className}
    />
  )
  return (
    <div
      {...deckProps(props)}
      className={cn(
        "group cursor-pointer rounded-lg p-1.5 transition-colors outline-none focus-visible:shadow-focus",
        selected ? "bg-sel text-sel-text" : "hover:bg-control-hover",
      )}
    >
      <div className="relative aspect-video overflow-hidden rounded-md bg-black">
        <DeckThumb deck={deck} />
        {isLogo && <LogoTag className="absolute top-1.5 right-1.5" />}
        {dense && deck.slides.length > 0 && (
          <span className="absolute right-1.5 bottom-1.5 rounded bg-black/60 px-1.5 py-0.5 text-2xs text-white">
            {deck.slides.length}
          </span>
        )}
        {/* No title bar here, so the name is changed over the picture. */}
        {dense && renaming && (
          <div className="absolute inset-x-1 bottom-1 flex">{name("text-2xs")}</div>
        )}
      </div>
      {!dense && (
        <div className="flex flex-col px-1 pt-1.5 pb-0.5">
          <div className="flex items-center gap-1">
            {name(
              cn(
                "flex-1 truncate text-compact font-semibold",
                selected ? "text-sel-text" : "text-text",
              ),
            )}
            <div className={cn(ROOM_IN_ROW, "gap-1")}>
              <DeckButtons {...props} />
            </div>
          </div>
          <span className={cn("truncate text-2xs", selected ? "text-sel-muted" : "text-text-3")}>
            {meta(deck)}
          </span>
        </div>
      )}
    </div>
  )
})

/** Row for the list and tiles views. Tiles use a larger thumbnail beside the title. */
export const DeckRow = memo(function DeckRow({ big, ...props }: DeckProps & { big?: boolean }) {
  const { deck, acts, selected, isLogo, renaming } = props
  return (
    <div
      {...deckProps(props)}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 rounded-lg p-1.5 transition-colors outline-none focus-visible:shadow-focus",
        selected ? "bg-sel text-sel-text" : "hover:bg-control-hover",
      )}
    >
      <div
        className={cn(
          "shrink-0 overflow-hidden rounded-md bg-black",
          big ? "h-14 w-24" : "h-9 w-16",
        )}
      >
        <DeckThumb deck={deck} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2">
          <CardName
            name={deck.title}
            editing={renaming}
            onRename={(title) => acts.rename(deck, title)}
            onDone={acts.endRename}
            className={cn(
              "truncate text-compact font-semibold",
              selected ? "text-sel-text" : "text-text",
            )}
          />
          {isLogo && <LogoTag />}
        </div>
        <span className={cn("truncate text-2xs", selected ? "text-sel-muted" : "text-text-3")}>
          {meta(deck)}
        </span>
      </div>
      <div className={ROOM_IN_ROW}>
        <DeckButtons {...props} />
      </div>
    </div>
  )
})
