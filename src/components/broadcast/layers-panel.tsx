import {
  SquareIcon,
  CircleIcon,
  MinusIcon,
  ImageIcon,
  TypeIcon,
  QuoteIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  ArrowUpDownIcon,
  Trash2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useBroadcastStore, selectedOverlayId } from "@/stores/broadcast-store"
import type { ThemeOverlay } from "@/types/broadcast"
import { cn } from "@/lib/utils"

function OverlayIcon({ o, className }: { o: ThemeOverlay; className?: string }) {
  if (o.type === "image") return <ImageIcon className={className} />
  if (o.shape === "ellipse") return <CircleIcon className={className} />
  if (o.shape === "line") return <MinusIcon className={className} />
  return <SquareIcon className={className} />
}

function overlayLabel(o: ThemeOverlay): string {
  if (o.type === "image") return "Image"
  return o.shape === "ellipse" ? "Ellipse" : o.shape === "line" ? "Line" : "Rectangle"
}

function OverlayRow({
  o,
  selected,
  isTop,
  isBottom,
}: {
  o: ThemeOverlay
  selected: boolean
  isTop: boolean
  isBottom: boolean
}) {
  const store = () => useBroadcastStore.getState()
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => store().setSelectedElement({ overlayId: o.id })}
      className={cn(
        "group flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors",
        selected ? "bg-primary/15 ring-1 ring-primary/40" : "hover:bg-muted/60",
      )}
    >
      <OverlayIcon o={o} className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{overlayLabel(o)}</span>
      <div
        className={cn(
          "flex items-center gap-0.5 transition-opacity",
          selected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
        )}
      >
        <Button
          variant="ghost"
          size="icon-xs"
          title="Bring forward"
          disabled={isTop}
          onClick={stop(() => store().reorderOverlay(o.id, "forward"))}
        >
          <ChevronUpIcon className="size-3" />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          title="Send backward"
          disabled={isBottom}
          onClick={stop(() => store().reorderOverlay(o.id, "backward"))}
        >
          <ChevronDownIcon className="size-3" />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          title={o.layer === "front" ? "Send behind text" : "Bring in front of text"}
          onClick={stop(() =>
            store().updateOverlay(o.id, { layer: o.layer === "front" ? "behind" : "front" }),
          )}
        >
          <ArrowUpDownIcon className="size-3" />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          title="Delete"
          className="text-muted-foreground hover:text-destructive"
          onClick={stop(() => store().deleteOverlay(o.id))}
        >
          <Trash2Icon className="size-3" />
        </Button>
      </div>
    </div>
  )
}

function TextRow({
  label,
  Icon,
  selected,
  onClick,
}: {
  label: string
  Icon: typeof TypeIcon
  selected: boolean
  onClick: () => void
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors",
        selected ? "bg-primary/15 ring-1 ring-primary/40" : "hover:bg-muted/60",
      )}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
    </div>
  )
}

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-1 pt-1.5 pb-0.5 text-[0.625rem] font-semibold tracking-wider text-muted-foreground/80 uppercase">
      {children}
    </p>
  )
}

/** Elements in draw order for the Scripture and Song designer. Front overlays, then text, then behind. */
export function LayersPanel() {
  const draftTheme = useBroadcastStore((s) => s.draftTheme)
  const selectedElement = useBroadcastStore((s) => s.selectedElement)
  if (!draftTheme) return null

  const selId = selectedOverlayId(selectedElement)
  const overlays = draftTheme.overlays ?? []
  // The top of the list is drawn last and sits in front, so sort each group by zIndex descending.
  const front = overlays.filter((o) => o.layer === "front").sort((a, b) => b.zIndex - a.zIndex)
  const behind = overlays.filter((o) => o.layer === "behind").sort((a, b) => b.zIndex - a.zIndex)

  const renderRows = (group: ThemeOverlay[]) =>
    group.map((o, i) => (
      <OverlayRow
        key={o.id}
        o={o}
        selected={o.id === selId}
        isTop={i === 0}
        isBottom={i === group.length - 1}
      />
    ))

  return (
    <div className="flex max-h-[42%] shrink-0 flex-col border-b border-border bg-card">
      <div className="flex h-9 shrink-0 items-center border-b border-border/60 px-3">
        <span className="text-xs font-semibold tracking-wide text-foreground">Layers</span>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-0.5 p-2">
          <GroupLabel>In front of text</GroupLabel>
          {front.length > 0 ? (
            renderRows(front)
          ) : (
            <p className="px-2 py-0.5 text-[0.625rem] text-muted-foreground/60">Nothing in front</p>
          )}

          <GroupLabel>Text</GroupLabel>
          <TextRow
            label="Reference"
            Icon={QuoteIcon}
            selected={selectedElement === "reference"}
            onClick={() => useBroadcastStore.getState().setSelectedElement("reference")}
          />
          <TextRow
            label="Verse"
            Icon={TypeIcon}
            selected={selectedElement === "verse"}
            onClick={() => useBroadcastStore.getState().setSelectedElement("verse")}
          />

          <GroupLabel>Behind text</GroupLabel>
          {behind.length > 0 ? (
            renderRows(behind)
          ) : (
            <p className="px-2 py-0.5 text-[0.625rem] text-muted-foreground/60">Nothing behind</p>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
