import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import type { BroadcastTheme, VerseRenderData, CountdownState } from "@/types/broadcast"
import type { MediaItem, Slide } from "@/types"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type { TransitionSpec } from "@/types/transition"
import { buildStartDelaySeconds } from "@/lib/transition"
import { objectFitOf } from "@/types/media"
import { nativeLoop, reachedOut, seekToStart, trimStart } from "@/lib/media-trim"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { CountdownView } from "@/components/broadcast/countdown-view"
import {
  LayeredTransition,
  CanvasFrame,
  BackgroundMotionLayer,
} from "@/components/broadcast/transition-compositor"
import { NdiCanvasCapturer } from "@/lib/ndi-capture"
import { getNdiStatus, NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "@/lib/ndi-lifecycle"

interface LivePayload {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media?: MediaItem | null
  slide?: Slide | null
  countdown?: CountdownState | null
  /** Frame identities (bg + optional fg) that drive the transition + the resolved spec. */
  backgroundKey?: string
  foregroundKey?: string | null
  transition?: TransitionSpec
  /** Click-to-build cursor for the live slide's click builds. */
  buildStep?: number
}

/** True when the verse canvas layer is the live content (the only thing NDI captures). */
function isVerseLive(p: LivePayload | null): boolean {
  return !!p?.theme && !!p.verse && !p.slide && !p.media && !p.countdown
}

/**
 * Fullscreen projector/live-output view.
 *
 * Renders inside the SAME app entry (`index.html?view=output`) and gets its
 * content from the Rust backend (the single source of truth): it PULLs the
 * current payload via `get_live_output`, then subscribes to `live-output-changed`.
 *
 * Each payload is rendered as ONE keyed frame inside {@link TransitionCompositor};
 * when the content key changes, the old frame animates out (keeping its painted
 * pixels) while the new one animates in, per the payload's resolved transition.
 * A frame is: presentation slide > media > countdown > verse canvas > black.
 *
 * A separate, hidden canvas mirrors the verse layer purely so the existing NDI
 * capturer (which downscales a `<canvas>`) keeps streaming the verse/lyrics — the
 * visible transition uses GPU compositing, which a 2D capturer can't read.
 */
export function LiveOutputView() {
  const [payload, setPayload] = useState<LivePayload | null>(null)
  const payloadRef = useRef<LivePayload | null>(null)
  const ndiCanvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())

  // Paint the current verse into the hidden NDI canvas (NDI captures the verse
  // layer only; slides/media are DOM). Cleared to black when no verse is live.
  const drawNdi = useCallback((p: LivePayload | null) => {
    const canvas = ndiCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    canvas.width = p?.theme?.resolution.width ?? 1920
    canvas.height = p?.theme?.resolution.height ?? 1080
    if (!isVerseLive(p) || !p?.theme) {
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      return
    }
    const result = renderVerse(ctx, p.theme, p.verse, { scale: 1, imageCache: imageCacheRef.current })
    if (!result) {
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
  }, [])

  const apply = useCallback(
    (p: LivePayload | null) => {
      payloadRef.current = p
      setPayload(p)
      if (p?.theme) ensureThemeImages(p.theme, imageCacheRef.current, () => drawNdi(payloadRef.current))
      drawNdi(p)
    },
    [drawNdi],
  )

  useEffect(() => {
    // Pull current state immediately so the window never starts blank.
    void invoke<LivePayload | null>("get_live_output")
      .then((p) => apply(p ?? null))
      .catch(() => {})

    // Subscribe to updates.
    const unlisten = listen<LivePayload>("live-output-changed", (e) => {
      apply(e.payload ?? null)
    })

    // Esc hides the output (handy when it covers the operator's only screen).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void invoke("hide_live_output").catch(() => {})
    }
    window.addEventListener("keydown", onKey)

    return () => {
      void unlisten.then((fn) => fn())
      window.removeEventListener("keydown", onKey)
    }
  }, [apply])

  // Stream the verse/lyrics canvas to the "audience" NDI output while its session
  // is live. The Rust NdiRuntime is the source of truth: re-check on mount and on
  // ndi-config-changed. The source getter returns the hidden canvas only while a
  // verse is live (null otherwise), matching the prior "follows the canvas" behavior.
  useEffect(() => {
    const capturer = new NdiCanvasCapturer()
    let cancelled = false
    const reconcile = async () => {
      const status = await getNdiStatus(NDI_OUTPUT_IDS.audience)
      if (cancelled) return
      if (status?.active) {
        capturer.start(() => (isVerseLive(payloadRef.current) ? ndiCanvasRef.current : null), {
          outputId: NDI_OUTPUT_IDS.audience,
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

  const frame = renderFrame(payload)
  return (
    <div style={{ position: "fixed", inset: 0, background: "#000", overflow: "hidden" }}>
      {/* Hidden verse canvas captured by NDI (drawImage reads the backing store,
          so opacity:0 is fine). Not part of the visible transition. */}
      <canvas
        ref={ndiCanvasRef}
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "contain",
          opacity: 0,
          pointerEvents: "none",
        }}
      />
      <LayeredTransition
        transition={payload?.transition ?? DEFAULT_TRANSITION}
        backgroundKey={payload?.backgroundKey ?? "__black__"}
        background={frame.background}
        foregroundKey={payload?.foregroundKey ?? null}
        foreground={frame.foreground}
      />
    </div>
  )
}

/**
 * One live frame split into background + foreground layers (the foreground
 * animates in after the background). Precedence: slide > media > countdown >
 * verse > black. Media / countdown / black have no separate foreground.
 */
function renderFrame(payload: LivePayload | null): {
  background: ReactNode
  foreground: ReactNode | null
} {
  if (!payload?.theme) return { background: <BlackFrame />, foreground: null }
  const { theme, verse, media, slide, countdown } = payload
  if (slide) {
    const transition = payload.transition ?? DEFAULT_TRANSITION
    return {
      background: (
        <BackgroundMotionLayer motion={slide.background.motion}>
          <ScaledSlideView slide={slide} layer="background" />
        </BackgroundMotionLayer>
      ),
      foreground: (
        <ScaledSlideView
          slide={slide}
          layer="foreground"
          animateBuilds
          buildDelaySeconds={buildStartDelaySeconds(transition)}
          buildStep={payload.buildStep ?? 0}
        />
      ),
    }
  }
  if (media) return { background: <OutputMedia media={media} />, foreground: null }
  if (countdown) {
    return {
      background: <CountdownView countdown={countdown} theme={theme} className="h-full w-full" />,
      foreground: null,
    }
  }
  if (verse) {
    const transition = payload.transition ?? DEFAULT_TRANSITION
    return {
      background: (
        <BackgroundMotionLayer motion={theme.background.motion}>
          <CanvasFrame theme={theme} verse={verse} layer="background" />
        </BackgroundMotionLayer>
      ),
      foreground: (
        <CanvasFrame
          theme={theme}
          verse={verse}
          layer="foreground"
          revealDelaySeconds={buildStartDelaySeconds(transition)}
        />
      ),
    }
  }
  return { background: <BlackFrame />, foreground: null }
}

function BlackFrame() {
  return <div style={{ position: "absolute", inset: 0, background: "#000" }} />
}

/**
 * Fullscreen image/video layer. Drives playback imperatively from the media
 * settings: `paused` toggles play/pause and `restartToken` seeks back to 0, so
 * the operator's media controls steer the live video without remounting it.
 */
function OutputMedia({ media }: { media: MediaItem }) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    if (media.paused) v.pause()
    else void v.play().catch(() => {})
  }, [media.paused])

  useEffect(() => {
    const v = videoRef.current
    if (!v || media.restartToken === undefined) return
    v.currentTime = trimStart(media)
    if (!media.paused) void v.play().catch(() => {})
  }, [media.restartToken, media.paused, media])

  useEffect(() => {
    const v = videoRef.current
    if (!v || media.seekToken === undefined) return
    v.currentTime = media.seekTime ?? 0
  }, [media.seekToken, media.seekTime])

  useEffect(() => {
    const v = videoRef.current
    if (v) v.volume = media.volume ?? 1
  }, [media.volume])

  // Keep playback within [inPoint, outPoint]; loop the trimmed segment ourselves.
  const onTimeUpdate = () => {
    const v = videoRef.current
    if (!v || !reachedOut(v, media)) return
    if (media.loop) v.currentTime = trimStart(media)
    else {
      v.pause()
      if (media.outPoint != null) v.currentTime = media.outPoint
    }
  }

  const style = {
    width: "100vw",
    height: "100vh",
    objectFit: objectFitOf(media.fit),
    display: "block",
  } as const

  if (media.kind === "image") {
    return <img src={media.src} alt="" style={style} />
  }
  return (
    <video
      ref={videoRef}
      src={media.src}
      autoPlay
      loop={nativeLoop(media)}
      muted={media.mute}
      playsInline
      onLoadedMetadata={(e) => seekToStart(e.currentTarget, media)}
      onTimeUpdate={onTimeUpdate}
      style={style}
    />
  )
}
