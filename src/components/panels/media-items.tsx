/** One picture or video in the library, as a tile or as a row. */
import { useState } from "react"
import { FilmIcon, ListPlusIcon, Trash2Icon, PencilIcon, AlertTriangleIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ROOM_OFF_WHY, RoomOffTag } from "@/components/ui/monitor"
import { CardName } from "@/components/ui/rename-field"
import { unlessOnControl } from "@/lib/double-click"
import { startDrag } from "@/lib/dragged"
import { playable, stillProps } from "@/lib/playable"
import { cn, REVEAL_IN_ROW } from "@/lib/utils"
import type { MediaItem } from "@/types"

/** Why a tile shows no picture: the file is gone, or it is there and won't play. */
export type Broken = "missing" | "unplayable"

interface ItemProps {
  media: MediaItem
  isLive: boolean
  /** No screen is on, so what is live is amber and not red. */
  roomOff: boolean
  broken: Broken | undefined
  onPresent: () => void
  onTake: () => void
  onAdd: () => void
  onRename: (name: string) => void
  onRemove: () => void
  onBroken: () => void
}

/** Image or muted video thumbnail. Videos get a film badge. */
function MediaThumb({
  media,
  broken,
  onBroken,
  className,
}: {
  media: MediaItem
  broken?: Broken
  onBroken?: () => void
  className?: string
}) {
  if (broken) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-control/40 text-center">
        <AlertTriangleIcon className="size-4 text-warning" />
        <span className="px-1 text-2xs text-text-3">
          {broken === "missing" ? "File missing" : "Can't play this file"}
        </span>
      </div>
    )
  }
  return (
    <>
      {media.kind === "image" ? (
        <img
          src={media.src}
          alt={media.name}
          draggable={false}
          onError={onBroken}
          className={cn("h-full w-full object-cover", className)}
        />
      ) : (
        <video
          src={playable(media.src)}
          draggable={false}
          {...stillProps}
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

function ActionButtons({
  onAdd,
  onRename,
  onRemove,
  className,
}: {
  onAdd: () => void
  onRename?: () => void
  onRemove: () => void
  className?: string
}) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn("size-5 shrink-0", className)}
        title="Add to schedule"
        onClick={(e) => {
          e.stopPropagation()
          onAdd()
        }}
      >
        <ListPlusIcon className="size-3" />
      </Button>
      {onRename && (
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn("size-5 shrink-0", className)}
          title="Rename"
          onClick={(e) => {
            e.stopPropagation()
            onRename()
          }}
        >
          <PencilIcon className="size-3" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn("size-5 shrink-0", className)}
        title="Remove from library"
        onClick={(e) => {
          e.stopPropagation()
          onRemove()
        }}
      >
        <Trash2Icon className="size-3" />
      </Button>
    </>
  )
}

/** Tile for the large, medium and small icon views. `dense` hides the name for small icons. */
export function MediaTile({
  media,
  isLive,
  roomOff,
  broken,
  onPresent,
  onTake,
  onAdd,
  onRename,
  onRemove,
  onBroken,
  dense,
}: ItemProps & { dense?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={(e) => startDrag(e, { kind: "media", media })}
      onClick={onPresent}
      onDoubleClick={unlessOnControl(onTake)}
      data-live={(isLive && !roomOff) || undefined}
      className={cn(
        "group relative aspect-video cursor-pointer overflow-hidden rounded-md border bg-black transition-colors",
        !isLive
          ? "border-hairline hover:border-action/50"
          : roomOff
            ? "border-warning"
            : "border-live",
      )}
    >
      <MediaThumb media={media} broken={broken} onBroken={onBroken} />
      {isLive && (
        <div className="absolute top-1.5 right-1.5 flex">
          <LiveMark roomOff={roomOff} dotOnly={dense} className="size-2" />
        </div>
      )}

      {dense ? (
        <div className={cn("absolute right-1 bottom-1 flex gap-0.5", REVEAL_IN_ROW)}>
          <ActionButtons
            onAdd={onAdd}
            onRemove={onRemove}
            className="bg-black/60 text-white hover:bg-black/80"
          />
        </div>
      ) : (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/80 to-transparent px-1.5 py-1">
          <CardName
            name={media.name}
            editing={editing}
            onRename={onRename}
            onDone={() => setEditing(false)}
            className="flex-1 truncate text-2xs text-white/90"
          />
          <ActionButtons
            onAdd={onAdd}
            onRename={() => setEditing(true)}
            onRemove={onRemove}
            className={cn("text-white/80 hover:bg-white/20 hover:text-white", REVEAL_IN_ROW)}
          />
        </div>
      )}
    </div>
  )
}

/** Row for the list and tiles views. Tiles use a larger thumbnail beside the name. */
export function MediaRow({
  media,
  isLive,
  roomOff,
  broken,
  onPresent,
  onTake,
  onAdd,
  onRename,
  onRemove,
  onBroken,
  big,
}: ItemProps & { big?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={(e) => startDrag(e, { kind: "media", media })}
      onClick={onPresent}
      onDoubleClick={unlessOnControl(onTake)}
      data-live={(isLive && !roomOff) || undefined}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 rounded-md border p-1.5 transition-colors",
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
        <MediaThumb media={media} broken={broken} onBroken={onBroken} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <CardName
          name={media.name}
          editing={editing}
          onRename={onRename}
          onDone={() => setEditing(false)}
          className="truncate text-xs text-text"
        />
        <span className="text-2xs tracking-wider text-text-3 uppercase">{media.kind}</span>
      </div>
      {isLive && <LiveMark roomOff={roomOff} className="size-1.5" />}
      <div className={cn("flex shrink-0 items-center gap-0.5", REVEAL_IN_ROW)}>
        <ActionButtons
          onAdd={onAdd}
          onRename={() => setEditing(true)}
          onRemove={onRemove}
          className="text-text-3 hover:text-text"
        />
      </div>
    </div>
  )
}
