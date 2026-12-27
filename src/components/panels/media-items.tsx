/** One picture or video in the library, as a tile or as a row. */
import { memo } from "react"
import { FilmIcon, ListPlusIcon, Trash2Icon, PencilIcon, AlertTriangleIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ROOM_OFF_WHY, RoomOffTag } from "@/components/ui/monitor"
import { CardName } from "@/components/ui/rename-field"
import { VideoThumb } from "@/components/ui/video-thumb"
import { LogoTag } from "@/components/logo/logo-tag"
import { cn, REVEAL_IN_ROW, ROOM_IN_ROW } from "@/lib/utils"
import type { MediaItem } from "@/types"
import { rowButtonProps, rowProps } from "./library-rows"

/** Why a tile shows no picture: the file is gone, or it is there and won't play. */
export type Broken = "missing" | "unplayable"

/** What can be done to an item. One object for the whole list, so an item only redraws for itself. */
export interface MediaActs {
  cue: (media: MediaItem) => void
  show: (media: MediaItem) => void
  add: (media: MediaItem) => void
  /** Turn the name into a field. */
  edit: (media: MediaItem, row: HTMLElement) => void
  rename: (media: MediaItem, name: string) => void
  endEdit: (byKey: boolean) => void
  remove: (media: MediaItem, row: HTMLElement) => void
  /** Its file didn't load. */
  fail: (media: MediaItem) => void
}

interface ItemProps {
  media: MediaItem
  acts: MediaActs
  isLive: boolean
  isLogo: boolean
  /** Live, while no screen is on, so it is amber and not red. */
  roomOff: boolean
  broken: Broken | undefined
  /** Its name is a field now. */
  editing: boolean
  /** The one item Tab goes to. */
  tabStop: boolean
}

const mediaProps = ({ media, acts, isLive, roomOff, tabStop }: ItemProps) => ({
  ...rowProps({
    id: media.id,
    name: media.name,
    tabStop,
    drag: { kind: "media", media },
    cue: () => acts.cue(media),
    show: () => acts.show(media),
  }),
  "data-live": (isLive && !roomOff) || undefined,
})

/** What is wrong with a file that won't show. */
const troubleWith = (media: MediaItem, broken: Broken) =>
  broken === "missing"
    ? "File missing"
    : media.kind === "image"
      ? "Can't show this picture"
      : "Can't play this file"

/** Image or muted video thumbnail. Videos get a film badge. `small` leaves the words to the row. */
function MediaThumb({
  media,
  broken,
  onBroken,
  small,
  className,
}: {
  media: MediaItem
  broken?: Broken
  onBroken?: () => void
  small?: boolean
  className?: string
}) {
  if (broken) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-control/40 text-center">
        <AlertTriangleIcon className="size-4 text-warning" />
        {!small && <span className="px-1 text-2xs text-text-3">{troubleWith(media, broken)}</span>}
      </div>
    )
  }
  return (
    <>
      {media.kind === "image" ? (
        <img
          src={media.src}
          alt={media.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={onBroken}
          className={cn("h-full w-full object-cover", className)}
        />
      ) : (
        <VideoThumb
          src={media.src}
          onError={onBroken}
          className={cn("h-full w-full object-cover", className)}
        />
      )}
      {media.kind === "video" && (
        <FilmIcon className="absolute top-1.5 left-1.5 size-3.5 text-white/80 drop-shadow" />
      )}
    </>
  )
}

/** The mark on the item that is on screen: a red dot, or "Screen off" while no screen is on. */
function LiveMark({
  roomOff,
  dotOnly,
  className,
}: {
  roomOff: boolean
  /** A small icon has no room for the words. */
  dotOnly?: boolean
  /** The dot's size. */
  className: string
}) {
  if (!roomOff) {
    return (
      <span
        data-slot="live-dot"
        className={cn("shrink-0 animate-pulse rounded-full bg-live", className)}
      />
    )
  }
  // On the dark fill, since a picture can be behind it.
  if (!dotOnly) return <RoomOffTag brief className="bg-control" />
  return (
    <span title={ROOM_OFF_WHY} className={cn("shrink-0 rounded-full bg-warning", className)}>
      <span className="sr-only">Screen off</span>
    </span>
  )
}

/**
 * A 20 px button. The space around it presses it too, and `className` says how
 * far up and down: to the edge of a tile's name bar, or 36 px in a row.
 */
const ACTION = "relative size-5 shrink-0 after:absolute after:-inset-x-0.5"

function ActionButtons({
  media,
  acts,
  tabStop,
  noName,
  className,
}: {
  media: MediaItem
  acts: MediaActs
  tabStop: boolean
  /** The item shows no name, so there is nothing to rename. */
  noName?: boolean
  className?: string
}) {
  const on = (act: (media: MediaItem, row: HTMLElement) => void) =>
    rowButtonProps(tabStop, (row) => act(media, row))
  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn(ACTION, className)}
        title="Add to schedule"
        {...on(acts.add)}
      >
        <ListPlusIcon className="size-3" />
      </Button>
      {!noName && (
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn(ACTION, className)}
          title="Rename"
          {...on(acts.edit)}
        >
          <PencilIcon className="size-3" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn(ACTION, className)}
        title="Remove from library"
        {...on(acts.remove)}
      >
        <Trash2Icon className="size-3" />
      </Button>
    </>
  )
}

/** Tile for the large, medium and small icon views. `dense` hides the name for small icons. */
export const MediaTile = memo(function MediaTile({
  dense,
  ...props
}: ItemProps & { dense?: boolean }) {
  const { media, acts, isLive, isLogo, roomOff, broken, editing, tabStop } = props
  return (
    <div
      {...mediaProps(props)}
      className={cn(
        "group relative aspect-video cursor-pointer overflow-hidden rounded-md border bg-black transition-colors outline-none focus-visible:shadow-focus",
        !isLive
          ? "border-hairline hover:border-action/50"
          : roomOff
            ? "border-warning"
            : "border-live",
      )}
    >
      <MediaThumb media={media} broken={broken} onBroken={() => acts.fail(media)} />
      {(isLive || isLogo) && (
        <div className="absolute top-1.5 right-1.5 flex items-center gap-1.5">
          {isLogo && <LogoTag />}
          {isLive && <LiveMark roomOff={roomOff} dotOnly={dense} className="size-2" />}
        </div>
      )}

      {dense ? (
        <div className={cn("absolute right-1 bottom-1 flex gap-0.5", REVEAL_IN_ROW)}>
          <ActionButtons
            media={media}
            acts={acts}
            tabStop={tabStop}
            noName
            className="bg-black/60 text-white after:-inset-y-1 hover:bg-black/80"
          />
        </div>
      ) : (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/80 to-transparent px-1.5 py-1">
          <CardName
            name={media.name}
            editing={editing}
            onRename={(name) => acts.rename(media, name)}
            onDone={acts.endEdit}
            className="flex-1 truncate text-2xs text-white/90"
          />
          <div className={cn(ROOM_IN_ROW, "gap-1", REVEAL_IN_ROW)}>
            <ActionButtons
              media={media}
              acts={acts}
              tabStop={tabStop}
              className="text-white/80 after:-inset-y-1 hover:bg-white/20 hover:text-white"
            />
          </div>
        </div>
      )}
    </div>
  )
})

/** Row for the list and tiles views. Tiles use a larger thumbnail beside the name. */
export const MediaRow = memo(function MediaRow({ big, ...props }: ItemProps & { big?: boolean }) {
  const { media, acts, isLive, isLogo, roomOff, broken, editing, tabStop } = props
  return (
    <div
      {...mediaProps(props)}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 rounded-md border p-1.5 transition-colors outline-none focus-visible:shadow-focus",
        !isLive
          ? "border-hairline hover:bg-control-hover"
          : roomOff
            ? "border-warning bg-warning/10"
            : "border-live bg-live/10",
      )}
    >
      <div
        className={cn(
          "relative shrink-0 overflow-hidden rounded bg-black",
          big ? "h-14 w-24" : "h-9 w-16",
        )}
      >
        <MediaThumb media={media} broken={broken} onBroken={() => acts.fail(media)} small />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2">
          <CardName
            name={media.name}
            editing={editing}
            onRename={(name) => acts.rename(media, name)}
            onDone={acts.endEdit}
            className="truncate text-xs text-text"
          />
          {isLogo && <LogoTag />}
        </div>
        {broken ? (
          <span className="truncate text-2xs text-text-3">{troubleWith(media, broken)}</span>
        ) : (
          <span className="text-2xs tracking-wider text-text-3 uppercase">{media.kind}</span>
        )}
      </div>
      {isLive && <LiveMark roomOff={roomOff} className="size-1.5" />}
      <div className={cn(ROOM_IN_ROW, REVEAL_IN_ROW)}>
        <ActionButtons
          media={media}
          acts={acts}
          tabStop={tabStop}
          className="text-text-3 after:-inset-y-2 hover:text-text"
        />
      </div>
    </div>
  )
})
