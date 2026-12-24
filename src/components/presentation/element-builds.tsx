/** Elements that come in with a build: on their own as the slide goes on air, or on a click. */
import type { TargetAndTransition } from "motion/react"
import type { ElementAnimation, SlideElement } from "@/types/presentation"
import { MotionDiv } from "@/components/ui/motion-div"
import { elementBoxStyle } from "@/lib/slide-style"
import { easingToCubic, wipeClips } from "@/lib/transition"
import { ElementContent } from "./element-content"
import type { SlideVideos } from "./slide-media"

/** Offset for a fly-in so the element starts past the slide edge. */
function flyOffset(
  el: SlideElement,
  direction: ElementAnimation["direction"],
  slideW: number,
  slideH: number,
): { x?: number; y?: number } {
  switch (direction ?? "up") {
    case "up":
      return { y: slideH - el.y }
    case "down":
      return { y: -(el.y + el.h) }
    case "left":
      return { x: slideW - el.x }
    case "right":
      return { x: -(el.x + el.w) }
  }
}

function elementTargets(
  el: SlideElement,
  a: ElementAnimation,
  slideW: number,
  slideH: number,
): { initial: TargetAndTransition; animate: TargetAndTransition } {
  // Motion owns `transform`, so the element's rotation and opacity go in the
  // animation targets instead of the style.
  const shown: TargetAndTransition = {
    opacity: el.opacity,
    rotate: el.rotation,
    x: 0,
    y: 0,
    scale: 1,
  }
  switch (a.type) {
    case "fly":
      return {
        initial: { ...shown, ...flyOffset(el, a.direction, slideW, slideH) },
        animate: shown,
      }
    case "zoom":
      return { initial: { ...shown, opacity: 0, scale: 0.5 }, animate: shown }
    case "pop":
      return { initial: { ...shown, opacity: 0, scale: 0.3 }, animate: shown }
    case "wipe": {
      const clips = wipeClips(a.direction ?? "right")
      return {
        initial: { ...shown, clipPath: clips.from },
        animate: { ...shown, clipPath: clips.to },
      }
    }
    default: // fade
      return { initial: { ...shown, opacity: 0 }, animate: shown }
  }
}

/**
 * An element whose entrance build plays when its slide goes on air. The motion
 * wrapper is the positioned element box, so zoom and pop scale around the
 * element and fly starts past the slide edge. Text elements with `byParagraph`
 * build line by line through {@link Para}.
 */
export function AnimatedElementView({
  el,
  videos,
  delaySeconds,
  slideW,
  slideH,
}: {
  el: SlideElement
  videos: SlideVideos
  delaySeconds: number
  slideW: number
  slideH: number
}) {
  const a = el.animation!
  if (a.byParagraph && el.type === "text") {
    // The box shows immediately; its paragraphs build in sequence.
    return (
      <div style={{ ...elementBoxStyle(el) }}>
        <ElementContent el={el} videos={videos} build={{ animation: a, delaySeconds }} />
      </div>
    )
  }

  const { initial, animate } = elementTargets(el, a, slideW, slideH)
  return (
    <MotionDiv
      initial={initial}
      animate={animate}
      transition={
        a.type === "pop"
          ? { type: "spring", bounce: 0.4, duration: a.durationMs / 1000, delay: delaySeconds }
          : { duration: a.durationMs / 1000, ease: easingToCubic("ease-out"), delay: delaySeconds }
      }
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.w,
        height: el.h,
        zIndex: el.zIndex,
        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
      }}
    >
      <ElementContent el={el} videos={videos} />
    </MotionDiv>
  )
}

/**
 * A click-driven build. It stays mounted and toggles between hidden and shown
 * as Page Down and Page Up move the build cursor. Stepping back fades it out
 * quickly. With `instant` it snaps both ways but still follows the cursor,
 * because hidden content has to stay hidden. On a slide that comes up already
 * built it is simply there, since the room has seen it come in.
 */
export function ClickBuildElementView({
  el,
  videos,
  revealed,
  instant,
  slideW,
  slideH,
}: {
  el: SlideElement
  videos: SlideVideos
  revealed: boolean
  instant: boolean
  slideW: number
  slideH: number
}) {
  const a = el.animation!
  const { initial, animate } = elementTargets(el, a, slideW, slideH)
  const transition = !revealed
    ? { duration: instant ? 0 : 0.15 }
    : instant
      ? { duration: 0 }
      : a.type === "pop"
        ? {
            type: "spring" as const,
            bounce: 0.4,
            duration: a.durationMs / 1000,
            delay: a.delayMs / 1000,
          }
        : {
            duration: a.durationMs / 1000,
            ease: easingToCubic("ease-out"),
            delay: a.delayMs / 1000,
          }
  return (
    <MotionDiv
      initial={revealed ? animate : initial}
      animate={revealed ? animate : initial}
      transition={transition}
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.w,
        height: el.h,
        zIndex: el.zIndex,
        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
      }}
    >
      <ElementContent el={el} videos={videos} />
    </MotionDiv>
  )
}
