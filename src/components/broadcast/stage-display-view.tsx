import { useCallback, useEffect, useRef, useState } from "react"
import { all, reportListenFailures } from "@/engine/tauri"
import { followState, ndiDrawing, tellOperator } from "@/lib/screens"
import { StageLayout } from "./stage-layout"
import { fitFontSize } from "@/lib/song-style"
import { wrapText } from "@/lib/verse-renderer"
import { useNdiCapture } from "@/hooks/use-ndi-capture"
import { IdentifyBadge } from "@/components/broadcast/identify-badge"
import { NDI_OUTPUT_IDS } from "@/lib/ndi-status"
import { currentOf, nextLine, type LivePayload, type StageData } from "@/lib/stage-text"

const clockText = (now: number) =>
  new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })

/** The biggest the current words go out to the stage feed, in pixels. */
const WORDS_SIZE = 88
const wordsFont = (size: number) => `600 ${size}px system-ui, sans-serif`
const lineHeight = (size: number) => Math.round(size * 1.22)

/** Words wrapped at the size that fits them. The picture is drawn every second, mostly with the same ones. */
interface Fitted {
  text: string
  room: number
  size: number
  lines: string[]
}

/** Wrap the words at the biggest size that keeps them all within `room`, so none are cut off. */
function fitWords(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  room: number,
  last: { current: Fitted | null },
): Fitted {
  if (last.current?.text === text && last.current.room === room) return last.current
  const wrap = (size: number) => {
    ctx.font = wordsFont(size)
    return wrapText(ctx, text, width)
  }
  const { size } = fitFontSize(WORDS_SIZE, 1, (at) => wrap(at).length * lineHeight(at) <= room)
  return (last.current = { text, room, size, lines: wrap(size) })
}

/**
 * Stage display, the confidence monitor. Shows the current content large, the
 * next slide, a clock and an operator message. Loads from `stage.html` in its
 * own pre-declared window, pulls state with `get_live_output` and
 * `get_stage_data`, then follows the change events.
 *
 * The NDI capturer can't read the DOM, so a hidden canvas draws the same text
 * for the "stage" NDI source.
 */
export function StageDisplayView() {
  const [payload, setPayload] = useState<LivePayload | null>(null)
  const [stageData, setStageData] = useState<StageData | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const payloadRef = useRef<LivePayload | null>(null)
  const stageDataRef = useRef<StageData | null>(null)
  const ndiCanvasRef = useRef<HTMLCanvasElement>(null)
  /** Bumped on every draw. The clock redraws each second, so NDI reads the
   *  canvas about once a second and sends that frame again in between. */
  const ndiVersionRef = useRef(0)
  const fittedRef = useRef<Fitted | null>(null)
  /** See-through NDI: leave the canvas clear so only the words go out. */
  const seeThroughRef = useRef(false)

  const [ndi] = useState(() => ndiDrawing("stage"))

  // Draws the hidden 1920×1080 canvas for the stage NDI source.
  const paintStage = useCallback(() => {
    const canvas = ndiCanvasRef.current
    if (!canvas || !ndi.feedOn()) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    ndiVersionRef.current += 1
    const W = 1920
    const H = 1080
    canvas.width = W
    canvas.height = H
    const t = Date.now()
    const current = currentOf(payloadRef.current, t)
    const data = stageDataRef.current

    if (!seeThroughRef.current) {
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, W, H)
    }

    // Clock, top right.
    ctx.fillStyle = "#fff"
    ctx.font = "700 104px system-ui, sans-serif"
    ctx.textAlign = "right"
    ctx.textBaseline = "top"
    ctx.fillText(clockText(t), W - 80, 56)

    // Current label, top left.
    ctx.textAlign = "left"
    ctx.fillStyle = "rgba(255,255,255,0.55)"
    ctx.font = "600 44px system-ui, sans-serif"
    ctx.fillText(current.label.toUpperCase(), 80, current.room ? 122 : 84, W - 760)
    if (current.room) {
      ctx.fillStyle = "#ff3b30"
      ctx.beginPath()
      ctx.arc(92, 84, 12, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = "#fff"
      ctx.fillText(current.room.toUpperCase(), 120, 62, W - 800)
    }

    let y = 210
    if (data?.message) {
      ctx.fillStyle = "#f59e0b"
      ctx.fillRect(80, y, W - 160, 112)
      ctx.fillStyle = "#000"
      ctx.font = "700 62px system-ui, sans-serif"
      ctx.fillText(data.message, 112, y + 28, W - 224)
      y += 152
    }

    // The words, as big as they can be with all of them above the next item.
    const nextY = H - 250
    const { size, lines } = fitWords(ctx, current.text, W - 160, nextY - y, fittedRef)
    ctx.fillStyle = "#fff"
    ctx.font = wordsFont(size)
    for (const line of lines) {
      ctx.fillText(line, 80, y, W - 160)
      y += lineHeight(size)
    }

    // Next item, along the bottom.
    const line = nextLine(data)
    if (!line) return
    ctx.strokeStyle = "rgba(255,255,255,0.2)"
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(80, nextY)
    ctx.lineTo(W - 80, nextY)
    ctx.stroke()
    ctx.fillStyle = "rgba(255,255,255,0.45)"
    ctx.font = "600 36px system-ui, sans-serif"
    ctx.fillText(line.toUpperCase(), 80, nextY + 26)
    if (data?.next) {
      ctx.fillStyle = "rgba(255,255,255,0.75)"
      ctx.font = "500 54px system-ui, sans-serif"
      let ny = nextY + 92
      for (const line of wrapText(ctx, data.next.text, W - 160).slice(0, 2)) {
        ctx.fillText(line, 80, ny, W - 160)
        ny += 66
      }
    }
  }, [ndi])

  const drawStage = useCallback(() => ndi.run(paintStage), [ndi, paintStage])

  // The live payload gives the current item. Stage data gives the next item and message.
  useEffect(() => {
    return reportListenFailures(
      (e) => tellOperator({ screen: "stage", what: "content" }, e),
      () =>
        all([
          followState<LivePayload>("live-output-changed", "get_live_output", (p) => {
            payloadRef.current = p
            setPayload(p)
            drawStage()
          }),
          followState<StageData>("stage-data-changed", "get_stage_data", (d) => {
            stageDataRef.current = d
            setStageData(d)
            // The clock may have rested until now.
            setNow(Date.now())
            drawStage()
          }),
        ]),
    )
  }, [drawStage])

  // Refresh the clock and the NDI canvas every second. While the window is
  // hidden nobody sees its clock, so only a running NDI feed is drawn.
  useEffect(() => {
    const t = setInterval(() => {
      if (stageDataRef.current?.shown !== false) setNow(Date.now())
      drawStage()
    }, 1000)
    return () => clearInterval(t)
  }, [drawStage])

  useNdiCapture(NDI_OUTPUT_IDS.stage, {
    canvas: ndiCanvasRef,
    version: ndiVersionRef,
    seeThrough: seeThroughRef,
    drawing: ndi,
    redraw: drawStage,
  })

  const current = currentOf(payload, now)
  const message = stageData?.message ?? ""

  return (
    <div className="[container-type:size] fixed inset-0 bg-black">
      <IdentifyBadge screen="stage" />
      {/* Hidden canvas for the stage NDI source. */}
      <canvas
        ref={ndiCanvasRef}
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          opacity: 0,
          pointerEvents: "none",
        }}
      />

      <StageLayout current={current} clock={clockText(now)} message={message} coming={stageData} />
    </div>
  )
}
