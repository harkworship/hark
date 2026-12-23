import { useState, type ReactNode } from "react"
import { FileTextIcon, ImageIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useMediaStore } from "@/stores/media-store"
import { draft, MAX_PHOTOS, useDraft, type DraftPhoto } from "@/engine/ai-deck/draft"
import { notify } from "@/engine/notify"
import { cn } from "@/lib/utils"

/** The message that no more photos fit. */
const FULL = "builder-photos-full"

/** Pick photos from Your photos, the images in the Media library. */
export function PhotoPicker({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const items = useMediaStore((s) => s.items)
  const photos = items.filter((m) => m.kind === "image")
  const chosen = useDraft((s) => s.photos)
  const [picked, setPicked] = useState<DraftPhoto[]>([])

  // Start from what is already attached each time the picker opens.
  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setPicked(chosen)
  }

  const toggle = (p: DraftPhoto) => {
    const on = picked.some((n) => n.id === p.id)
    if (!on && picked.length >= MAX_PHOTOS) {
      notify.info(`Hark Builder can use up to ${MAX_PHOTOS} photos`, {
        id: FULL,
        detail: "Take one out, then pick this one.",
      })
      return
    }
    notify.clear(FULL)
    setPicked(on ? picked.filter((n) => n.id !== p.id) : [...picked, p])
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display text-xl leading-[1.1]">Your photos</DialogTitle>
          <DialogDescription>
            Pick up to {MAX_PHOTOS} for Hark Builder to use. They are sent online to build the deck.
          </DialogDescription>
        </DialogHeader>
        {photos.length === 0 ? (
          <p className="rounded-md border border-hairline p-4 text-sm text-text-3">
            There are no photos yet. Add some in the Media tab, then come back.
          </p>
        ) : (
          <ul className="grid max-h-72 grid-cols-4 gap-2 overflow-y-auto p-1">
            {photos.map((m) => {
              const on = picked.some((p) => p.id === m.id)
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    title={m.name}
                    onClick={() => toggle({ id: m.id, src: m.src, path: m.path, name: m.name })}
                    className={cn(
                      "block aspect-video w-full overflow-hidden rounded-sm bg-black outline-none focus-visible:shadow-focus",
                      on ? "ring-2 ring-sel" : "ring-1 ring-card-edge hover:ring-field-edge",
                    )}
                  >
                    <img
                      src={m.src}
                      alt={m.name}
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover"
                    />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              draft.setPhotos(picked)
              onOpenChange(false)
            }}
          >
            {picked.length === 0
              ? "Use no photos"
              : `Use ${picked.length} ${picked.length === 1 ? "photo" : "photos"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Removable chips for what is attached. Nothing renders when nothing is. */
export function AttachChips({
  className,
  showUploadHint,
}: {
  className?: string
  showUploadHint?: boolean
}) {
  const photos = useDraft((s) => s.photos.length)
  const notes = useDraft((s) => s.notes)
  if (photos === 0 && !notes) return null
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {photos > 0 && (
        <Chip
          icon={<ImageIcon />}
          label={`${photos} ${photos === 1 ? "photo" : "photos"}`}
          remove="Remove the photos"
          onRemove={draft.removePhotos}
        />
      )}
      {notes && (
        <Chip
          icon={<FileTextIcon />}
          label={notes.name}
          remove="Remove the notes"
          onRemove={() => draft.setNotes(null)}
        />
      )}
      {showUploadHint && (
        <span className="text-2xs text-text-3">Build sends attachments online.</span>
      )}
    </div>
  )
}

function Chip({
  icon,
  label,
  remove,
  onRemove,
}: {
  icon: ReactNode
  label: string
  remove: string
  onRemove: () => void
}) {
  return (
    <span className="flex h-8 max-w-full items-center gap-2 rounded-full border border-control-line bg-control pr-1 pl-3 text-compact text-text [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      <button
        type="button"
        aria-label={remove}
        title={remove}
        onClick={onRemove}
        className="relative flex size-6 shrink-0 items-center justify-center rounded-full text-text-2 outline-none after:absolute after:-inset-1.5 hover:bg-control-hover hover:text-text focus-visible:shadow-focus"
      >
        <XIcon className="size-3.5" />
      </button>
    </span>
  )
}
