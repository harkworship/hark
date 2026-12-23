import { useEffect, useRef, useState, type ComponentProps } from "react"
import { playable } from "@/lib/playable"

/** Starts a little before it scrolls in, where the web view can. Others wait until it shows. */
const NEAR = { scrollMargin: "200px" }

/**
 * A still from a video in the library. Each one is a player, so it loads only
 * once it comes near the view, and stays loaded after that.
 */
export function VideoThumb({ src, ...rest }: Omit<ComponentProps<"video">, "ref">) {
  const ref = useRef<HTMLVideoElement>(null)
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined")

  useEffect(() => {
    const node = ref.current
    if (near || !node) return
    const io = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setNear(true),
      NEAR,
    )
    io.observe(node)
    return () => io.disconnect()
  }, [near])

  return (
    <video
      ref={ref}
      src={near ? playable(src) : undefined}
      draggable={false}
      muted
      playsInline
      preload="metadata"
      // Seek just past 0 so a real frame shows as the poster.
      onLoadedMetadata={(e) => {
        e.currentTarget.currentTime = 0.1
      }}
      {...rest}
    />
  )
}
