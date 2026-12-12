import { useState } from "react"
import { convertFileSrc } from "@tauri-apps/api/core"
import { formatRemaining } from "@/lib/countdown"
import { loopProps, playable } from "@/lib/playable"
import type { BroadcastTheme, CountdownState } from "@/types"

/**
 * A pre-service countdown that runs locally from its end time, so there is no
 * IPC per second. Text sizes use container units, so one component fills both
 * the projector and the small Program monitor. The engine handles expiry.
 */
export function CountdownView({
  countdown,
  theme,
  className,
}: {
  countdown: CountdownState
  theme: BroadcastTheme | null
  className?: string
}) {
  const { endsAtEpochMs, onZero } = countdown
  // Only the end message needs a re-render. The digits are written straight
  // to the DOM once a second.
  const [endedAt, setEndedAt] = useState<number | null>(null)

  const bindClock = (el: HTMLSpanElement | null) => {
    if (!el) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const remaining = endsAtEpochMs - Date.now()
      el.textContent = formatRemaining(remaining)
      if (remaining <= 0) {
        if (onZero === "message") setEndedAt(endsAtEpochMs)
        return
      }
      // Wake just after the next whole second flips, matching formatRemaining's ceil.
      timer = setTimeout(tick, (remaining % 1000 || 1000) + 5)
    }
    tick()
    return () => clearTimeout(timer)
  }

  const color = theme?.verseText.color ?? "#ffffff"
  const fontFamily = theme?.verseText.fontFamily ?? "Inter, system-ui, sans-serif"
  const showEndMessage = onZero === "message" && endedAt === endsAtEpochMs
  const bgPath = countdown.backgroundVideoPath

  return (
    <div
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
        containerType: "inline-size",
      }}
    >
      {bgPath && (
        <video
          src={playable(convertFileSrc(bgPath))}
          autoPlay
          {...loopProps(true)}
          muted
          playsInline
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
          }}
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
          <span style={{ fontSize: "max(7px, 10.8cqw)", fontWeight: 700, lineHeight: 1.1 }}>
            {countdown.endMessage || "Starting now"}
          </span>
        ) : (
          <>
            {countdown.message && (
              <span
                style={{ fontSize: "max(8px, 5cqw)", opacity: 0.9, marginBottom: "max(3px, 2cqw)" }}
              >
                {countdown.message}
              </span>
            )}
            <span
              key={endsAtEpochMs}
              ref={bindClock}
              style={{
                fontSize: "max(12px, 18cqw)",
                fontWeight: 700,
                lineHeight: 1,
                fontVariantNumeric: "tabular-nums",
              }}
            />
          </>
        )}
      </div>
    </div>
  )
}
