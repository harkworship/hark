import { useEffect, useRef, useState } from "react"
import { convertFileSrc } from "@tauri-apps/api/core"
import { formatRemaining } from "@/lib/countdown"
import type { BroadcastTheme, CountdownState } from "@/types"

/**
 * A pre-service countdown that ticks locally (requestAnimationFrame) from a
 * target end-time — no per-second IPC. Font size scales with the container width
 * so the same component fills the projector and the small Program monitor. When
 * it hits zero it fires `onReachZero` once (the Program monitor uses that to run
 * the configured on-zero behavior); the projector instance just renders.
 */
export function CountdownView({
  countdown,
  theme,
  onReachZero,
  className,
}: {
  countdown: CountdownState
  theme: BroadcastTheme | null
  onReachZero?: () => void
  className?: string
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const firedRef = useRef(false)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const obs = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0
      if (w > 0) setWidth(w)
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    let raf = 0
    const tick = () => {
      setNow(Date.now())
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  const remaining = countdown.endsAtEpochMs - now
  const atZero = remaining <= 0

  useEffect(() => {
    if (atZero && !firedRef.current) {
      firedRef.current = true
      onReachZero?.()
    }
    if (!atZero) firedRef.current = false
  }, [atZero, onReachZero])

  const color = theme?.verseText.color ?? "#ffffff"
  const fontFamily = theme?.verseText.fontFamily ?? "Inter, system-ui, sans-serif"
  const timeFont = Math.max(12, width * 0.18)
  const msgFont = Math.max(8, width * 0.05)

  const showEndMessage = atZero && countdown.onZero === "message"
  const bgPath = countdown.backgroundVideoPath

  return (
    <div
      ref={containerRef}
      className={className}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: "#000",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {bgPath && (
        <video
          src={convertFileSrc(bgPath)}
          autoPlay
          loop
          muted
          playsInline
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
        />
      )}
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          fontFamily,
          color,
          textAlign: "center",
          textShadow: "0 2px 12px rgba(0,0,0,0.6)",
        }}
      >
        {showEndMessage ? (
          <span style={{ fontSize: timeFont * 0.6, fontWeight: 700, lineHeight: 1.1 }}>
            {countdown.endMessage || "Starting now"}
          </span>
        ) : (
          <>
            {countdown.message && (
              <span style={{ fontSize: msgFont, opacity: 0.9, marginBottom: msgFont * 0.4 }}>
                {countdown.message}
              </span>
            )}
            <span style={{ fontSize: timeFont, fontWeight: 700, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>
              {formatRemaining(remaining)}
            </span>
          </>
        )}
      </div>
    </div>
  )
}
