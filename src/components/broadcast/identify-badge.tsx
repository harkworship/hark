import { useEffect, useState } from "react"
import { on } from "@/engine/tauri"
import { IDENTIFY_EVENT, type IdentifyPayload } from "@/lib/identify-event"

/**
 * A big number over a screen window while Identify runs, so the operator can
 * tell which screen is which. It is a DOM overlay, so it never reaches NDI.
 */
export function IdentifyBadge({ screen }: { screen: "live" | "stage" }) {
  const [shown, setShown] = useState<number | null>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = on<IdentifyPayload>(IDENTIFY_EVENT, (p) => {
      clearTimeout(timer)
      setShown(p[screen])
      if (p[screen] !== null) timer = setTimeout(() => setShown(null), p.ms)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [screen])

  if (shown === null) return null
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[9999] grid animate-in place-items-center duration-(--duration-fast) fade-in-0"
    >
      <div className="grid size-[44vmin] place-items-center rounded-full bg-white font-display text-[28vmin] leading-none font-semibold text-black">
        {shown}
      </div>
    </div>
  )
}
