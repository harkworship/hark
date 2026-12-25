import { useEffect, useRef, type RefObject } from "react"
import { useIsPresent } from "motion/react"
import { animate } from "motion"

/**
 * Draws a frame's words, line by line when they first come up. `shownRef` is how
 * much of them `draw` shows, from 0 to 1. The reveal belongs to the words: a
 * new `draw` for the same frame, as a live theme edit brings, draws in place
 * and never takes back what the room can already read. Words that come back
 * before they have gone count as new.
 */
export function useTextReveal(
  draw: () => void,
  shownRef: RefObject<number>,
  {
    active,
    seconds,
    delaySeconds,
  }: {
    /** Whether these words build in at all. */
    active: boolean
    seconds: number
    delaySeconds: number
  },
): void {
  const present = useIsPresent()
  const latest = useRef(draw)
  const up = useRef(false)
  const reveal = useRef<{ stop: () => void } | null>(null)

  useEffect(() => {
    // Words on their way out keep what they show.
    if (!present) {
      up.current = false
      return
    }
    latest.current = draw
    if (!active || !up.current) reveal.current?.stop()
    if (!active) shownRef.current = 1
    else if (!up.current) {
      shownRef.current = 0
      reveal.current = animate(0, 1, {
        duration: seconds,
        ease: "linear",
        delay: delaySeconds,
        onUpdate: (p) => {
          shownRef.current = p
          latest.current()
        },
      })
    }
    up.current = true
    draw()
  }, [draw, shownRef, active, seconds, delaySeconds, present])

  useEffect(
    () => () => {
      reveal.current?.stop()
      up.current = false
    },
    [],
  )
}
