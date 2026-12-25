import type { ComponentProps } from "react"
import { domMin, LazyMotion } from "motion/react"
import * as m from "motion/react-m"

/**
 * An animated `div`. The library's own `motion.div` brings its dragging, layout and gesture
 * code into every window with it, about 16 KB gzipped that nothing in Hark uses.
 */
export function MotionDiv(props: ComponentProps<typeof m.div>) {
  return (
    <LazyMotion features={domMin}>
      <m.div {...props} />
    </LazyMotion>
  )
}
