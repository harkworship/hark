/** The operator's own photos and videos, and the grid the Background tab shows them in too. */
import { useRef } from "react"
import { FilmIcon, UploadIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { VideoThumb } from "@/components/ui/video-thumb"
import { useMedia } from "@/hooks/use-media"
import { cn, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import type { MediaItem } from "@/types"
import { Helper } from "../../shell"
import { focusCanvas } from "../actions"
import { ps } from "../toolbars/panels-behind"
import { forgetUnreadable, readPhoto, sayUnreadable } from "./read-photo"

async function addMedia(m: MediaItem) {
  if (m.kind === "video") {
    ps().addVideo(m.src, m.path)
    focusCanvas()
    return
  }
  // The photo goes where the operator picked it, even if they move on while
  // its size loads. It is dropped when that deck or slide is gone.
  const { draft, masterMode, activeSlideId } = ps()
  if (!draft) return
  const keys = document.activeElement
  const size = await readPhoto(m)
  if (!size || ps().draft?.id !== draft.id) return
  ps().addImage(m.src, size.w, size.h, { masterMode, slideId: activeSlideId })
  // They may be typing a name or picking another slide by now. The keys stay there.
  if (document.activeElement === keys) focusCanvas()
}

export function MediaGrid({
  items,
  onPick,
  label,
}: {
  items: MediaItem[]
  onPick: (m: MediaItem) => void
  label: (m: MediaItem) => string
}) {
  // A video's still shows whether its file can be read, so a press needs no second look.
  const unreadable = useRef(new Set<string>())
  const pick = (m: MediaItem) => {
    if (unreadable.current.has(m.id)) return sayUnreadable(m)
    forgetUnreadable()
    onPick(m)
  }
  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map((m) => (
        <button
          key={m.id}
          type="button"
          onClick={() => pick(m)}
          aria-label={label(m)}
          className={cn(
            "relative aspect-video overflow-hidden rounded-sm bg-ink outline-none focus-visible:shadow-focus",
            SKIP_OUT_OF_VIEW,
          )}
        >
          {m.kind === "image" ? (
            <img
              src={m.src}
              alt=""
              loading="lazy"
              draggable={false}
              className="size-full object-cover"
            />
          ) : (
            <VideoThumb
              src={m.src}
              className="size-full object-cover"
              onError={() => unreadable.current.add(m.id)}
            />
          )}
          {m.kind === "video" && (
            <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-ink/80 px-2 py-0.5 text-xs text-text">
              <FilmIcon className="size-3" aria-hidden /> Video
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

export function UploadsTab() {
  const { items, importFiles } = useMedia()
  return (
    <>
      <Button variant="secondary" className="w-full" onClick={() => void importFiles()}>
        <UploadIcon />
        Add your photos and videos
      </Button>
      {items.length === 0 ? (
        <Helper>
          Your media library is empty. Photos and videos you add show here and in the Media tab.
        </Helper>
      ) : (
        <div className="mt-4">
          <MediaGrid
            items={items}
            onPick={(m) => void addMedia(m)}
            label={(m) => `Add ${m.name} to the slide`}
          />
        </div>
      )}
    </>
  )
}
