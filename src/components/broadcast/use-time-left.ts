import { useEffect, useState } from "react"
import { timeLeft, type AlertUp } from "@/lib/alert"

/** How long the alert has left, or how long it has been up, counted each second. */
export function useTimeLeft(alert: Pick<AlertUp, "start" | "end">): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return timeLeft(alert, now)
}
