/** One half of the Slides piece: its header, keys and list. */
import type { ActionId } from "@/lib/hotkeys"
import { scheduleActions } from "@/stores"
import { useBindings } from "@/lib/hotkeys-live"
import { cn, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import { afterPresses, doublePress } from "@/lib/double-click"
import { fadedBelow, fadeEdges } from "@/lib/fade-edges"
import { formatBinding } from "@/lib/hotkeys"
import type { ReactNode, KeyboardEvent } from "react"
import { ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, ArrowDownIcon } from "lucide-react"
import { PieceMore } from "@/components/ui/panel-header"
import { RoomOffTag } from "@/components/ui/monitor"
import { Reference } from "@/components/ui/reference"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { useRef, useLayoutEffect, memo } from "react"
import { keepFocus, focusHoldsKeys } from "@/engine/key-focus"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { useReachesRoom } from "@/stores/reaches-room"
import type { Side, SideView, Part } from "./side"
import { StagedMedia } from "./staged-media"
import { PIECE_TITLE } from "./side"

/** The step actions and keys of each side. */
const STEPS: Record<Side, { back: ActionId; on: ActionId; move: (d: number) => void }> = {
  preview: { back: "prevSlide", on: "nextSlide", move: scheduleActions.previewAdvance },
  screen: { back: "livePrev", on: "liveNext", move: scheduleActions.liveAdvance },
}

/**
 * "Romans 8" is short and says which passage is up, so the words beside it are
 * cut first. A song's long title shares the room with them.
 */
const beside = (title: string) => (/ \d+$/.test(title) ? "shrink-[9999]" : "")

/** One half of the bar: its header, then its list or its media bar. */
export function Half({
  side,
  view,
  alone,
  status,
  enter,
}: {
  side: Side
  view: SideView
  alone: boolean
  /** What the other side says, when this one fills the bar. */
  status: string | null
  /** Just came in beside the other side. */
  enter: boolean
}) {
  const bindings = useBindings()
  const roomOff = !useReachesRoom() && side === "screen"
  const steps = STEPS[side]
  const name = side === "preview" ? "In Preview" : "On screen"
  const place = alone ? [name, view.place].filter(Boolean).join(" · ") : view.place
  // ⋯ sits at the right end of the bar: on the screen side, or on a side alone.
  const more = alone || side === "screen"
  return (
    <section
      data-slot="slide-half"
      data-side={side}
      aria-label={name}
      className={cn(
        // With room for one row only, the list sits beside the name.
        "@container/half flex min-h-0 min-w-0 flex-1 flex-col gap-2 piece-row:flex-row piece-row:items-center piece-row:gap-4",
        enter && "split-animate-in motion-reduce:animate-none",
        side === "preview" && !alone && "piece-mini:hidden",
      )}
    >
      {/* In one row the name comes first. A strip two side columns wide or
          less, or a half under 256px, gives it all the room the list leaves. */}
      <div
        data-slot="slide-half-header"
        className="flex h-8 shrink-0 items-center gap-2 whitespace-nowrap piece-row:max-w-[60%] piece-row:@max-[256px]/half:max-w-none piece-row:@max-[256px]/half:min-w-0 piece-row:@max-[256px]/half:flex-1 [@container_piece_(max-height:176px)_and_(max-width:240px)]:max-w-none [@container_piece_(max-height:176px)_and_(max-width:240px)]:min-w-0 [@container_piece_(max-height:176px)_and_(max-width:240px)]:flex-1"
      >
        <span
          aria-hidden
          data-dot={view.heard ? "heard" : side}
          // Contrast Themes keep the red of a dot over words on screen.
          data-slot={
            side === "screen" && !roomOff && !view.cleared && view.kind === "list"
              ? "live-dot"
              : undefined
          }
          className={cn(
            "size-2 shrink-0 rounded-full",
            view.heard
              ? "bg-hear"
              : side === "preview"
                ? "bg-chalk"
                : roomOff
                  ? "bg-warning"
                  : view.cleared
                    ? "bg-off"
                    : "bg-live",
          )}
        />
        <h3 className="min-w-0 shrink font-display text-xl leading-tight font-medium text-text">
          <Reference name={view.title} />
        </h3>
        <span
          data-slot="slide-place"
          className={cn(
            "min-w-0 truncate text-sm leading-[1.3] text-text-3 tabular-nums @max-[352px]/half:hidden piece-row:@max-[640px]/half:hidden",
            beside(view.title),
          )}
        >
          {place}
        </span>
        {roomOff && (
          <RoomOffTag className="@max-[352px]/half:hidden piece-row:@max-[640px]/half:hidden" />
        )}
        <span className="flex-1" />
        {status && (
          <span
            data-slot="slide-status"
            className={cn(
              "min-w-0 truncate text-sm leading-[1.3] text-text-3 @max-[544px]/half:hidden",
              beside(view.title),
            )}
          >
            {status}
          </span>
        )}
        {view.kind === "list" && (
          <span
            data-slot="slide-keys"
            className="flex shrink-0 items-center gap-1 @max-[256px]/half:hidden piece-row:@max-[448px]/half:hidden"
          >
            <KeyChip side={side} label={formatBinding(bindings[steps.back])} back />
            <KeyChip side={side} label={formatBinding(bindings[steps.on])} />
          </span>
        )}
        {more && <SlidesMore />}
      </div>
      {view.kind === "media" ? (
        <StagedMedia stage={side === "preview" ? "preview" : "program"} />
      ) : (
        <PartList side={side} view={view} roomOff={roomOff} />
      )}
    </section>
  )
}

/** The arrows Hark draws for the default keys. Another key shows as text. */
const ARROWS: Record<string, ReactNode> = {
  "←": <ArrowLeftIcon className="size-3.5" />,
  "→": <ArrowRightIcon className="size-3.5" />,
  "↑": <ArrowUpIcon className="size-3.5" />,
  "↓": <ArrowDownIcon className="size-3.5" />,
}

/** A key that steps this side, as the keyboard sheet draws it. */
function KeyChip({ side, label, back }: { side: Side; label: string; back?: boolean }) {
  const what = side === "preview" ? "in Preview" : "on screen"
  return (
    <kbd
      title={`${back ? "Previous" : "Next"} part ${what} (${label})`}
      className="flex h-7 min-w-7 items-center justify-center rounded-sm border border-ghost px-1.5 font-sans text-sm leading-none font-medium text-text"
    >
      {ARROWS[label] ?? label}
      {ARROWS[label] && <span className="sr-only">{label}</span>}
    </kbd>
  )
}

/** ⋯: step Preview and step the screen, as the arrow keys do. */
export function SlidesMore() {
  const bindings = useBindings()
  const key = (id: ActionId) => formatBinding(bindings[id])
  const items: [ActionId, string, () => void][] = [
    ["prevSlide", "Previous part in Preview", () => scheduleActions.previewAdvance(-1)],
    ["nextSlide", "Next part in Preview", () => scheduleActions.previewAdvance(1)],
    ["livePrev", "Previous part on screen", () => scheduleActions.liveAdvance(-1)],
    ["liveNext", "Next part on screen", () => scheduleActions.liveAdvance(1)],
  ]
  return (
    <PieceMore title={PIECE_TITLE}>
      {items.map(([id, label, run]) => (
        <DropdownMenuItem key={id} onSelect={run}>
          {label}
          <span className="ml-auto text-text-3">{key(id)}</span>
        </DropdownMenuItem>
      ))}
    </PieceMore>
  )
}

/** The rows of one side. Only the outlined row is a Tab stop. */
function PartList({ side, view, roomOff }: { side: Side; view: SideView; roomOff: boolean }) {
  const listRef = useRef<HTMLUListElement>(null)
  const { at, parts } = view
  useLayoutEffect(() => fadeEdges(listRef.current), [])
  // Keep the outlined row in view, with one row above it to read from when
  // there is room for two (a short strip has room for one). When a
  // row of this list has focus, focus follows the outline, so Enter shows the
  // part the arrows stepped to. A row reached with Tab passes its hold on
  // Space and Enter along, so Enter presses the new row and never Takes.
  useLayoutEffect(() => {
    const list = listRef.current
    const row = list?.children[at] as HTMLElement | undefined
    if (!list || !row) return
    const button = row.firstElementChild as HTMLElement | null
    if (list.contains(document.activeElement) && document.activeElement !== button) {
      if (button) keepFocus(button, focusHoldsKeys(), { preventScroll: true })
    }
    return afterPresses(list, () => {
      const height = row.offsetHeight
      const top = row.offsetTop - list.offsetTop
      const above = top - height
      // The outline never sits under the fade, which would dim the red one.
      const room = list.clientHeight - fadedBelow(list)
      if (above < list.scrollTop || top + height > list.scrollTop + room) {
        list.scrollTop = Math.max(0, room < height * 2 ? top : above)
      }
    })
  }, [at, parts])
  const where =
    side === "preview"
      ? "in Preview"
      : roomOff
        ? "on screen, room screen off"
        : view.cleared
          ? "cleared from the screen"
          : "on screen"
  // The dim column is as wide as its longest label, so the words line up
  // when verse 9 is followed by verse 10.
  const labelWidth = Math.max(0, ...parts.map((part) => part.label.length))
  return (
    // A strip two side columns wide or less, or a half under 256px in a
    // one-row strip, keeps the name and drops the list.
    <div className="flex min-h-0 flex-1 flex-col piece-row:min-w-0 piece-row:justify-center piece-row:self-stretch piece-row:@max-[256px]/half:hidden piece-tiny:hidden [@container_piece_(max-height:176px)_and_(max-width:240px)]:hidden">
      <ul
        ref={listRef}
        role="list"
        data-slot="slide-list"
        data-side={side}
        aria-label={side === "preview" ? "Parts in Preview" : "Parts on screen"}
        // The margin and padding leave room for the ring around a focused row. In
        // one row they stay off the top and bottom, where the next row would show.
        className="-m-1 flex min-h-0 shrink fade-edges flex-col overflow-y-auto p-1 [--fade-top:0px] piece-row:my-0 piece-row:max-h-7.5 piece-row:py-0"
      >
        {parts.map((part, i) => (
          <PartRow
            key={part.key}
            part={part}
            side={side}
            state={i === at ? (side === "preview" ? "in-preview" : "on-screen") : "default"}
            past={at >= 0 && i < at}
            tabStop={i === Math.max(at, 0)}
            roomOff={roomOff && i === at}
            cleared={!!view.cleared && i === at}
            builds={i === at ? view.builds : null}
            pageWords={i === at ? view.pageWords : undefined}
            pageLabel={i === at ? view.pageLabel : undefined}
            where={where}
            labelWidth={labelWidth}
          />
        ))}
      </ul>
      {view.ending && (
        <p
          data-slot="slide-ending"
          className="px-3 pt-1 text-sm leading-[1.3] text-text-3 piece-row:hidden"
        >
          {view.ending}
        </p>
      )}
    </div>
  )
}

type RowState = "default" | "in-preview" | "on-screen"

/**
 * A row (30 px): the dim column, then the words on one line. The ring is
 * drawn inside, so the outline never moves a row: chalk for the part Preview
 * holds, red for the part the room sees, amber for the part it would see if a
 * screen were on, grey for the part whose words are cleared. Past rows are dimmer than the ones
 * to come. On the Preview side Enter shows the row, and is kept from the
 * global keys so it never Takes twice.
 */
const PartRow = memo(function PartRow({
  part,
  side,
  state,
  past,
  tabStop,
  roomOff,
  cleared,
  builds,
  pageWords,
  pageLabel,
  where,
  labelWidth,
}: {
  part: Part
  side: Side
  state: RowState
  past: boolean
  tabStop: boolean
  roomOff: boolean
  cleared: boolean
  builds: string | null
  pageWords?: string
  pageLabel?: string
  where: string
  /** The longest label of the list, in characters. */
  labelWidth: number
}) {
  const current = state !== "default"
  const words = pageWords ?? part.words
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!part.show || e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    if (!e.repeat) part.show()
  }
  return (
    <li className="shrink-0">
      <button
        type="button"
        tabIndex={tabStop ? 0 : -1}
        data-state={state}
        data-cursor={current || undefined}
        data-live={(state === "on-screen" && !roomOff && !cleared) || undefined}
        aria-current={current ? "true" : undefined}
        aria-label={`${part.label}, ${words}${pageLabel ? `, ${pageLabel}` : ""}${current ? `, ${where}` : ""}`}
        onClick={part.go}
        onDoubleClick={side === "preview" && part.show ? doublePress(part.show) : undefined}
        onKeyDown={onKeyDown}
        className={cn(
          "flex h-7.5 w-full min-w-0 items-center gap-3 rounded-sm px-3 text-left text-sm leading-none outline-none focus-visible:shadow-focus",
          SKIP_OUT_OF_VIEW,
          state === "on-screen"
            ? cn(
                "inset-ring-2",
                roomOff ? "inset-ring-warning" : cleared ? "inset-ring-off" : "inset-ring-live",
              )
            : state === "in-preview"
              ? "inset-ring-2 inset-ring-chalk"
              : "hover:bg-control",
        )}
      >
        {part.thumb && (
          <span
            aria-hidden
            className="relative h-4.5 w-8 shrink-0 overflow-hidden rounded-xs bg-[#050508] inset-ring-1 inset-ring-hairline"
          >
            <ScaledSlideView slide={part.thumb} videos="still" />
          </span>
        )}
        <span
          data-slot="slide-label"
          style={{ minWidth: `${labelWidth}ch` }}
          className={cn(
            "shrink-0 tabular-nums",
            current ? "font-semibold text-text" : "text-text-dim",
          )}
        >
          {part.label}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate leading-5",
            current ? "text-text" : past ? "text-text-3" : "text-text-2",
          )}
        >
          {words}
        </span>
        {builds && <span className="shrink-0 text-text-2 tabular-nums">{builds}</span>}
      </button>
    </li>
  )
})
