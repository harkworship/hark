import { useCallback } from "react"
import { focusOf } from "@/lib/background-adjust"
import { useBroadcastStore } from "@/stores"
import { useThemeUi } from "../studio-ui"
import { draft, pictureWord, setFocus } from "../actions"
import { startPhotoDrag } from "./draw"

/** Arrow keys nudge the photo while it is ready to move. */
function onPhotoKey(e: React.KeyboardEvent<HTMLElement>) {
  const dir: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const d = dir[e.key]
  const t = draft()
  if (!d || !t) return
  e.preventDefault()
  const f = focusOf(t)
  const n = e.shiftKey ? 0.1 : 0.01
  // Arrows move the picture, so the visible part slides the other way.
  setFocus({ x: f.x - d[0] * n, y: f.y - d[1] * n })
}

/** Covers the slide while the photo is ready to move. */
export function PhotoMover({ k }: { k: number }) {
  const on = useThemeUi((s) => s.movePhoto)
  const word = useBroadcastStore((s) => pictureWord(s.draftTheme))
  const focusRef = useCallback((node: HTMLDivElement | null) => {
    node?.focus()
  }, [])
  if (!on) return null
  return (
    <div
      ref={focusRef}
      role="application"
      aria-label={`Move the ${word}`}
      aria-roledescription={word === "video" ? "Video position" : "Photo position"}
      tabIndex={0}
      onPointerDown={(e) => startPhotoDrag(e, k)}
      onKeyDown={onPhotoKey}
      className="absolute inset-0 z-10 cursor-grab ring-2 ring-action ring-inset outline-none focus-visible:shadow-focus active:cursor-grabbing"
    />
  )
}
