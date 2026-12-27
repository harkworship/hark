/** The media bar, in place of a list, when a side holds a picture or a video. */
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { useSettingsStore } from "@/stores/settings-store"
import { LiveMediaBar } from "@/components/panels/live-media-bar"
import { MediaControls } from "@/components/panels/media-controls"
import { useState, useCallback } from "react"

/**
 * The bar of the image or video on this side. A roomy half shows every
 * setting under the bar, so trim, fit and framing need no popover.
 */
export function StagedMedia({ stage }: { stage: "program" | "preview" }) {
  const media = useBroadcastStore((s) => (stage === "program" ? s.programMedia : s.previewMedia))
  const roomOff = !useReachesRoom()
  const [roomy, roomyRef] = useRoomy()
  if (!media) return null
  if (media.kind === "sound") return <SoundLine />
  const store = useBroadcastStore.getState()
  const onPatch = stage === "program" ? store.setProgramMedia : store.setPreviewMedia
  return (
    // A new clip starts with no trim drag in progress.
    <div
      key={media.id}
      ref={roomyRef}
      data-live={(stage === "program" && !roomOff) || undefined}
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto"
    >
      <LiveMediaBar
        media={media}
        onPatch={onPatch}
        stage={stage}
        roomOff={roomOff}
        allControls={!roomy}
      />
      {roomy && (
        <div data-slot="inline-media-controls">
          <MediaControls media={media} onPatch={onPatch} stage={stage} noTransport />
        </div>
      )}
    </div>
  )
}

/** The sound background has nothing to trim or frame. */
function SoundLine() {
  const on = useSettingsStore((s) => s.soundBackground)
  return (
    <p className="text-sm text-text-2">
      {on
        ? "It fills the screen and moves with the music."
        : "It is off in Settings, so it can't go on screen."}
    </p>
  )
}

/** The least room, in rem, for the media's full controls under its bar. */
const ROOMY = { width: 36, height: 16 }

/**
 * Whether the half has room for the media's full controls under its bar.
 * Measured, not a container query, so the controls only mount when they show.
 */
function useRoomy(): [boolean, (el: HTMLDivElement | null) => (() => void) | undefined] {
  const [roomy, setRoomy] = useState(false)
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return
    const check = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      setRoomy(el.clientWidth >= ROOMY.width * rem && el.clientHeight >= ROOMY.height * rem)
    }
    const sized = new ResizeObserver(check)
    sized.observe(el)
    return () => sized.disconnect()
  }, [])
  return [roomy, ref]
}
