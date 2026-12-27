import { useEffect, useState } from "react"
import { AnimatePresence, useReducedMotion } from "motion/react"
import { AlertBand } from "@/components/broadcast/alert-band"
import { MotionDiv } from "@/components/ui/motion-div"
import { reportListenFailures } from "@/engine/tauri"
import { FADE_MS, isOver, readAlert, type AlertUp } from "@/lib/alert"
import { followState, tellOperator } from "@/lib/screens"

/**
 * The alert over the room's screen. It takes itself off when its time is up,
 * so an alert never outstays a main window that has stopped.
 */
export function AlertLayer() {
  const [sent, setSent] = useState<AlertUp | null>(null)
  const still = useReducedMotion()

  useEffect(
    () =>
      reportListenFailures(
        (e) => tellOperator({ screen: "live", what: "content" }, e),
        () =>
          followState("alert-changed", "get_alert", (value) => {
            const alert = readAlert(value)
            setSent(alert && !isOver(alert, Date.now()) ? alert : null)
          }),
      ),
    [],
  )

  const end = sent?.end ?? null
  useEffect(() => {
    if (end === null) return
    const timer = setTimeout(() => setSent(null), Math.max(0, end - Date.now()))
    return () => clearTimeout(timer)
  }, [end])

  const alert = sent?.hidden ? null : sent
  const fades = !still && sent?.look.enter !== "cut"
  const fade = { duration: fades ? FADE_MS / 1000 : 0 }
  return (
    // Blank hides an alert at once. Only one that ends or is removed fades.
    <AnimatePresence custom={sent?.hidden || still}>
      {alert && (
        <MotionDiv
          key={alert.id}
          data-slot="room-alert"
          className="absolute inset-0"
          variants={{
            out: { opacity: 0 },
            in: { opacity: 1, transition: fade },
            gone: (now: boolean) => ({
              opacity: 0,
              transition: { duration: now || alert.look.enter === "cut" ? 0 : FADE_MS / 1000 },
            }),
          }}
          initial="out"
          animate="in"
          exit="gone"
        >
          <AlertBand alert={alert} moving />
        </MotionDiv>
      )}
    </AnimatePresence>
  )
}
