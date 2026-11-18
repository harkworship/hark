import { useCallback, useEffect, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import type { BroadcastTheme, CountdownState, VerseRenderData } from "@/types/broadcast"
import type { MediaItem, Slide, TextElement } from "@/types"
import { wrapText } from "@/lib/verse-renderer"
import { NdiCanvasCapturer } from "@/lib/ndi-capture"
import { getNdiStatus, NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "@/lib/ndi-lifecycle"
import type { StageData } from "@/lib/stage-sync"

interface LivePayload {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media?: MediaItem | null
  slide?: Slide | null
  countdown?: CountdownState | null
}

interface StageCurrent {
  label: string
  text: string
}

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

/** Reduce the live payload to what the presenter needs to read. */
function currentOf(p: LivePayload | null, now: number): StageCurrent {
  if (!p?.theme) return { label: "", text: "" }
  if (p.slide) {
    const texts = p.slide.elements
      .filter((e): e is TextElement => e.type === "text")
      .map((e) => e.text)
      .filter(Boolean)
    return { label: "Slide", text: texts.join("   ") }
  }
  if (p.media) return { label: "Media", text: p.media.name }
  if (p.countdown) {
    return {
      label: "Countdown",
      text: `${formatRemaining(p.countdown.endsAtEpochMs - now)}  ${p.countdown.message ?? ""}`.trim(),
    }
  }
  if (p.verse) {
    return {
      label: p.verse.reference,
      text: p.verse.segments.map((s) => s.text).join(" "),
    }
  }
  return { label: "", text: "" }
}

const clockText = (now: number) =>
  new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })

/**
 * Stage display (confidence monitor): the current content BIG, the next slide
 * preview, a live clock, and an operator message. Loads as `?view=stage` in its
 * own pre-declared window; pulls current state from the Rust backend
 * (`get_live_output` + `get_stage_data`), then follows the change events.
 *
 * A hidden canvas mirrors the same text so the existing NDI capturer can stream
 * it as the "stage" NDI source (the DOM itself isn't capturable).
 */
export function StageDisplayView() {
  const [payload, setPayload] = useState<LivePayload | null>(null)
  const [stageData, setStageData] = useState<StageData | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const payloadRef = useRef<LivePayload | null>(null)
  const stageDataRef = useRef<StageData | null>(null)
  const ndiCanvasRef = useRef<HTMLCanvasElement>(null)

  // ── Hidden 1920×1080 canvas mirror for the stage NDI source. ──
  const drawStage = useCallback(() => {
    const canvas = ndiCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    const W = 1920
    const H = 1080
    canvas.width = W
    canvas.height = H
    const t = Date.now()
    const current = currentOf(payloadRef.current, t)
    const data = stageDataRef.current

    ctx.fillStyle = "#000"
    ctx.fillRect(0, 0, W, H)

    // Clock — top right.
    ctx.fillStyle = "#fff"
    ctx.font = "700 104px system-ui, sans-serif"
    ctx.textAlign = "right"
    ctx.textBaseline = "top"
    ctx.fillText(clockText(t), W - 80, 56)

    // Current label — top left.
    ctx.textAlign = "left"
    ctx.fillStyle = "rgba(255,255,255,0.55)"
    ctx.font = "600 44px system-ui, sans-serif"
    ctx.fillText(current.label.toUpperCase(), 80, 84, W - 760)

    let y = 210
    if (data?.message) {
      ctx.fillStyle = "#f59e0b"
      ctx.fillRect(80, y, W - 160, 112)
      ctx.fillStyle = "#000"
      ctx.font = "700 62px system-ui, sans-serif"
      ctx.fillText(data.message, 112, y + 28, W - 224)
      y += 152
    }

    // Current text, wrapped.
    ctx.fillStyle = "#fff"
    const size = current.text.length > 200 ? 64 : 88
    ctx.font = `600 ${size}px system-ui, sans-serif`
    for (const line of wrapText(ctx, current.text, W - 160).slice(0, 6)) {
      ctx.fillText(line, 80, y, W - 160)
      y += Math.round(size * 1.22)
    }

    // Next — bottom block.
    const nextY = H - 250
    ctx.strokeStyle = "rgba(255,255,255,0.2)"
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(80, nextY)
    ctx.lineTo(W - 80, nextY)
    ctx.stroke()
    ctx.fillStyle = "rgba(255,255,255,0.45)"
    ctx.font = "600 36px system-ui, sans-serif"
    ctx.fillText(
      (data?.next ? `Next — ${data.next.label}` : "Next — end of plan").toUpperCase(),
      80,
      nextY + 26,
    )
    if (data?.next) {
      ctx.fillStyle = "rgba(255,255,255,0.75)"
      ctx.font = "500 54px system-ui, sans-serif"
      let ny = nextY + 92
      for (const line of wrapText(ctx, data.next.text, W - 160).slice(0, 2)) {
        ctx.fillText(line, 80, ny, W - 160)
        ny += 66
      }
    }
  }, [])

  // ── Data feeds: live payload (current) + stage data (next/message). ──
  useEffect(() => {
    void invoke<LivePayload | null>("get_live_output")
      .then((p) => {
        payloadRef.current = p ?? null
        setPayload(p ?? null)
        drawStage()
      })
      .catch(() => {})
    void invoke<StageData | null>("get_stage_data")
      .then((d) => {
        stageDataRef.current = d ?? null
        setStageData(d ?? null)
        drawStage()
      })
      .catch(() => {})

    const un1 = listen<LivePayload>("live-output-changed", (e) => {
      payloadRef.current = e.payload ?? null
      setPayload(e.payload ?? null)
      drawStage()
    })
    const un2 = listen<StageData>("stage-data-changed", (e) => {
      stageDataRef.current = e.payload ?? null
      setStageData(e.payload ?? null)
      drawStage()
    })

    // Esc hides the stage display (handy when it covers the operator's screen).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void invoke("hide_stage_display").catch(() => {})
    }
    window.addEventListener("keydown", onKey)

    return () => {
      void un1.then((fn) => fn())
      void un2.then((fn) => fn())
      window.removeEventListener("keydown", onKey)
    }
  }, [drawStage])

  // Clock tick — refresh the DOM clock and the NDI mirror every second.
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now())
      drawStage()
    }, 1000)
    return () => clearInterval(t)
  }, [drawStage])

  // Stage NDI: capture the hidden canvas while the "stage" session is live.
  useEffect(() => {
    const capturer = new NdiCanvasCapturer()
    let cancelled = false
    const reconcile = async () => {
      const status = await getNdiStatus(NDI_OUTPUT_IDS.stage)
      if (cancelled) return
      if (status?.active) {
        capturer.start(() => ndiCanvasRef.current, {
          outputId: NDI_OUTPUT_IDS.stage,
          width: status.width,
          height: status.height,
          fps: status.fps,
        })
      } else {
        capturer.stop()
      }
    }
    void reconcile()
    const unlisten = listen(NDI_CONFIG_EVENT, () => void reconcile())
    return () => {
      cancelled = true
      capturer.stop()
      void unlisten.then((fn) => fn())
    }
  }, [])

  const current = currentOf(payload, now)
  const next = stageData?.next ?? null
  const message = stageData?.message ?? ""

  return (
    <div className="fixed inset-0 flex flex-col bg-black p-[4vmin] font-sans text-white">
      {/* Hidden canvas mirrored to the stage NDI source. */}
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

      <div className="flex items-start justify-between gap-[3vmin]">
        <div className="min-w-0 truncate pt-[1.5vmin] text-[3vmin] font-semibold uppercase tracking-widest text-white/50">
          {current.label}
        </div>
        <div className="shrink-0 text-[7vmin] font-bold leading-none tabular-nums">
          {clockText(now)}
        </div>
      </div>

      {message && (
        <div className="mt-[2vmin] shrink-0 rounded-xl bg-amber-500 px-[3vmin] py-[1.5vmin] text-[4.5vmin] font-bold leading-tight text-black">
          {message}
        </div>
      )}

      <div className="flex min-h-0 flex-1 items-center overflow-hidden">
        <p
          className={`whitespace-pre-wrap font-semibold leading-tight ${
            current.text.length > 200 ? "text-[5vmin]" : "text-[7vmin]"
          }`}
        >
          {current.text}
        </p>
      </div>

      <div className="shrink-0 border-t-2 border-white/20 pt-[2vmin]">
        <div className="text-[2.5vmin] font-semibold uppercase tracking-widest text-white/40">
          {next ? `Next — ${next.label}` : "Next — end of plan"}
        </div>
        <p className="mt-[1vmin] overflow-hidden text-[4vmin] leading-snug text-white/70">
          {next?.text || "—"}
        </p>
      </div>
    </div>
  )
}
