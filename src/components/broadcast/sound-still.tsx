import { useEffect, useRef } from "react"
import { useSoundLight } from "@/hooks/use-sound-light"
import { paintStill } from "@/lib/sound-drawer"
import { behindItem } from "@/stores/broadcast-store"
import type { SoundLight } from "@/types/sound-background"

/** A still picture of the light, for the operator's screen, where nothing may move all service. */
export function SoundStill({ light }: { light: SoundLight }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Each push makes a new light, so it is painted again only when it differs.
  const drawn = JSON.stringify(light)
  useEffect(() => {
    paintStill(canvasRef.current!, JSON.parse(drawn) as SoundLight)
  }, [drawn])
  return <canvas ref={canvasRef} aria-hidden className="absolute inset-0 size-full" />
}

/** The same for the schedule's own sound background, as it would go up now. */
export function SoundItemStill() {
  return <SoundStill light={useSoundLight(behindItem)} />
}
