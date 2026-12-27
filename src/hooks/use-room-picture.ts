import { useMemo } from "react"
import { useBroadcastStore } from "@/stores"
import { isCleared, logoFrame, programTheme } from "@/stores/broadcast-store"

/** What a monitor draws to show what the room sees: what is on screen, or the logo over it. */
export function useRoomPicture() {
  const theme = useBroadcastStore(programTheme)
  const verse = useBroadcastStore((s) => s.program)
  const media = useBroadcastStore((s) => s.programMedia)
  const slide = useBroadcastStore((s) => s.programSlide)
  const countdown = useBroadcastStore((s) => s.programCountdown)
  const cleared = useBroadcastStore(isCleared)
  const buildStep = useBroadcastStore((s) => s.programBuildStep)
  const logo = useBroadcastStore((s) => s.logoUp)
  return useMemo(() => {
    if (!logo) return { theme, verse, media, slide, countdown, cleared, buildStep }
    const { media: picture, slide: page, buildStep: builds } = logoFrame(logo)
    return {
      theme,
      verse: null,
      media: picture,
      slide: page,
      countdown: null,
      cleared: false,
      buildStep: builds,
    }
  }, [theme, verse, media, slide, countdown, cleared, buildStep, logo])
}
