import { memo, useContext } from "react"
import type { AudioElement, SlideElement } from "@/types/presentation"
import { frameRadius, imageCropStyle, imageFilter, vignetteBackground } from "@/lib/element-look"
import { fileUrl, mediaUrl } from "@/lib/media-ref"
import { loopProps, playable } from "@/lib/playable"
import { loadLater } from "@/components/load-later"
import { ShapeView } from "./shape-view"
import { PlaysAudio, videoProps, type SlideVideos } from "./slide-media"
import { TableView } from "./table-view"
import { TextBlock, type ParagraphBuild } from "./text-body"

const ChartView = loadLater(() => import("./chart-view").then((m) => m.ChartView))

/** The sound of a slide: a hidden player on the main screen, plus an optional speaker icon. */
function AudioView({ el }: { el: AudioElement }) {
  const play = useContext(PlaysAudio)
  const src = el.path ? fileUrl(el.path) : (el.src ?? "")
  return (
    <>
      {/* A click-started sound stays silent for now, so it isn't loaded either. */}
      {play && src && el.autoplay && (
        <audio src={playable(src)} autoPlay {...loopProps(el.loop)} preload="auto" />
      )}
      {el.visible && (
        <svg
          data-audio-icon
          width="100%"
          height="100%"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#ffffff"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ display: "block", filter: "drop-shadow(0 0 3px rgba(0,0,0,0.6))" }}
        >
          <path d="M11 5 6 9H3v6h3l5 4V5Z" fill="#ffffff" />
          <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
        </svg>
      )}
    </>
  )
}

/**
 * The visual of one element, filling its parent box without positioning it.
 * `SlideView` and the editor canvas both use it, so the editor matches what
 * airs pixel for pixel. Memoized so editing one element doesn't repaint the
 * others.
 */
export const ElementContent = memo(function ElementContent({
  el,
  videos,
  build,
  eager = false,
}: {
  el: SlideElement
  videos: SlideVideos
  build?: ParagraphBuild
  /** Draw a picture the moment it mounts, not when the browser finds the time. */
  eager?: boolean
}) {
  if (el.type === "text") return <TextBlock body={el} build={build} />

  if (el.type === "image") {
    const radius = frameRadius(el.frame)
    const vignette = vignetteBackground(el.adjust)
    return (
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: radius,
        }}
      >
        <img
          src={mediaUrl(el.src)}
          alt={el.alt ?? ""}
          draggable={false}
          loading={eager ? undefined : "lazy"}
          decoding={eager ? "sync" : "async"}
          style={{ ...imageCropStyle(el), filter: imageFilter(el) }}
        />
        {vignette && (
          <div
            style={{ position: "absolute", inset: 0, background: vignette, pointerEvents: "none" }}
          />
        )}
      </div>
    )
  }

  if (el.type === "video") {
    // Prefer `path` because asset URLs change between sessions.
    const src = el.path ? fileUrl(el.path) : (el.src ?? "")
    return (
      <video
        src={playable(src)}
        {...videoProps(videos, el)}
        style={{ width: "100%", height: "100%", objectFit: el.fit === "stretch" ? "fill" : el.fit }}
      />
    )
  }

  if (el.type === "shape") return <ShapeView el={el} />
  if (el.type === "table") return <TableView el={el} />
  if (el.type === "chart") return <ChartView el={el} />
  if (el.type === "audio") return <AudioView el={el} />
  if (el.type === "preview") {
    return (
      <img
        src={mediaUrl(el.src)}
        alt={el.alt ?? ""}
        draggable={false}
        decoding="async"
        style={{ width: "100%", height: "100%", objectFit: "fill", display: "block" }}
      />
    )
  }
  return null
})
