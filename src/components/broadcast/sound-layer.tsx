import { AnimatePresence } from "motion/react"
import { loadLater } from "@/components/load-later"
import { MotionDiv } from "@/components/ui/motion-div"
import type { SoundLight } from "@/types/sound-background"

const SoundCanvas = loadLater<{ light: SoundLight }>(() =>
  import("./sound-canvas").then((m) => m.SoundCanvas),
)

/**
 * The light on the room screen. It stays up as the words change, comes in
 * slowly and leaves fast, since Blank must not wait for it. A window that
 * opens with the light on has it at once.
 */
export function SoundLayer({ light }: { light: SoundLight | null }) {
  return (
    <AnimatePresence initial={false}>
      {light && (
        <MotionDiv
          key="sound"
          className="absolute inset-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.6 } }}
          exit={{ opacity: 0, transition: { duration: 0.25 } }}
        >
          <SoundCanvas light={light} />
        </MotionDiv>
      )}
    </AnimatePresence>
  )
}
