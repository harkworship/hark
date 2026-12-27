import { useEffect, useRef, type CSSProperties } from "react"
import { cssFamily } from "@/lib/rich-text"
import { ALERT_WEIGHT, acrossAt, DESIGN_HEIGHT, SIDE_SPACE, type AlertUp } from "@/lib/alert"
import { cn } from "@/lib/utils"

const STEP_MS = 1000 / 30
const SIDE = `${SIDE_SPACE * 100}cqw`

/**
 * An alert drawn over whatever fills the box it is in. Only `moving` moves the
 * words, so the operator's small pictures cost nothing. A timer moves them: a
 * CSS or per-frame animation redraws twice as often, for twice the work.
 */
export function AlertBand({
  alert,
  moving = false,
}: {
  alert: Pick<AlertUp, "words" | "look" | "passMs" | "start">
  moving?: boolean
}) {
  const track = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLSpanElement>(null)
  const { look, passMs, start } = alert
  const runs = moving && passMs !== null

  useEffect(() => {
    const [box, line] = [track.current, words.current]
    if (!runs || !box || !line) return
    const place = () => {
      const [width, reach] = [box.clientWidth, line.offsetWidth]
      const x = width - acrossAt({ passMs, start }, Date.now()) * (width + reach)
      line.style.transform = `translateX(${Math.round(x)}px)`
    }
    place()
    const timer = setInterval(place, STEP_MS)
    return () => {
      clearInterval(timer)
      line.style.transform = ""
    }
  }, [runs, passMs, start])

  const box = look.shape === "box"
  const long = passMs !== null
  const edge = box ? "4cqh" : 0
  const band: CSSProperties = {
    [look.place]: edge,
    left: box ? SIDE : 0,
    right: box ? SIDE : 0,
    width: box && !long ? "max-content" : undefined,
    marginInline: box ? "auto" : undefined,
    maxWidth: box ? `calc(100cqw - 2 * ${SIDE})` : undefined,
    borderRadius: box ? "0.18em" : undefined,
    padding: long ? "0.32em 0" : box ? "0.3em 0.6em" : `0.32em ${SIDE}`,
    backgroundColor: `${look.band}${Math.round(look.strength * 2.55)
      .toString(16)
      .padStart(2, "0")}`,
    color: look.colour,
    fontFamily: cssFamily(look.font),
    fontSize: `${(look.size / DESIGN_HEIGHT) * 100}cqh`,
    fontWeight: ALERT_WEIGHT,
    lineHeight: 1.18,
  }

  return (
    <div className="[container-type:size] pointer-events-none absolute inset-0 overflow-hidden forced-color-adjust-none">
      <div
        ref={track}
        data-alert-band
        className="absolute overflow-hidden text-center text-balance [contain:paint]"
        style={band}
      >
        <span
          ref={words}
          className={cn(long && "block w-max whitespace-nowrap", runs && "will-change-transform")}
          style={long && !runs ? { paddingLeft: SIDE } : undefined}
        >
          {alert.words}
        </span>
      </div>
    </div>
  )
}
