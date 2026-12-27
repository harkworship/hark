import { useEffect, useRef } from "react"
import { emit } from "@tauri-apps/api/event"
import { useReducedMotion } from "motion/react"
import { on } from "@/engine/tauri"
import { SOUND_LEVEL, SOUND_STUCK, type SoundStuck } from "@/lib/sound-background"
import { soundDrawer } from "@/lib/sound-drawer"
import { soundMotion, type SoundMotion } from "@/lib/sound-motion"
import type { SoundLevel, SoundLight } from "@/types/sound-background"

const tellStuck = (why: SoundStuck) => void emit<SoundStuck>(SOUND_STUCK, why).catch(() => {})

/** The light as it moves with the music on the room screen. */
export function SoundCanvas({ light }: { light: SoundLight }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const motionRef = useRef<SoundMotion | null>(null)
  const lightRef = useRef(light)
  const still = !!useReducedMotion()

  useEffect(() => {
    lightRef.current = light
    motionRef.current?.show(light)
  }, [light])

  useEffect(() => {
    const canvas = canvasRef.current!
    let fit = () => {}
    const start = () => {
      const drawer = soundDrawer(canvas)
      if (!drawer) return tellStuck("graphics")
      fit = () => drawer.fit(canvas.clientWidth, canvas.clientHeight)
      fit()
      motionRef.current = soundMotion(drawer, lightRef.current, {
        still,
        onBehind: () => tellStuck("busy"),
      })
    }
    const stop = () => {
      motionRef.current?.stop()
      motionRef.current = null
    }
    // The graphics can restart, as when a laptop changes card. Ask for them back.
    const onLost = (e: Event) => {
      e.preventDefault()
      stop()
    }
    canvas.addEventListener("webglcontextlost", onLost)
    canvas.addEventListener("webglcontextrestored", start)
    const shape = new ResizeObserver(() => {
      fit()
      motionRef.current?.redraw()
    })
    shape.observe(canvas)
    const off = on<SoundLevel>(SOUND_LEVEL, (level) => motionRef.current?.hear(level))
    start()
    return () => {
      off()
      shape.disconnect()
      canvas.removeEventListener("webglcontextlost", onLost)
      canvas.removeEventListener("webglcontextrestored", start)
      stop()
    }
  }, [still])

  return <canvas ref={canvasRef} className="block size-full" />
}
