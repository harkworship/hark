import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { emit, listen } from "@tauri-apps/api/event"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import type { BroadcastTheme, VerseRenderData, CountdownState } from "@/types/broadcast"
import type { MediaItem, Slide } from "@/types"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type { TransitionSpec } from "@/types/transition"
import { buildStartDelaySeconds } from "@/lib/transition"
import { objectFitOf } from "@/types/media"
import { loopFromStart, nativeLoop, reachedOut, seekToStart, trimStart } from "@/lib/media-trim"
import { useVideoSync } from "@/hooks/use-video-sync"
import { FRAME_APPLIED, followState, hideSelf } from "@/lib/screens"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { CountdownView } from "@/components/broadcast/countdown-view"
import {
  LayeredTransition,
  CanvasFrame,
  BackgroundMotionLayer,
  type Layer,
} from "@/components/broadcast/transition-compositor"
import { NdiCanvasCapturer } from "@/lib/ndi-capture"
import { getNdiStatus, NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "@/lib/ndi-status"

interface LivePayload {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media?: MediaItem | null
  slide?: Slide | null
  countdown?: CountdownState | null
  /** Keys for the background and optional foreground frames, plus the resolved transition. */
  backgroundKey?: string
  foregroundKey?: string | null
  transition?: TransitionSpec
  /** How many of the live slide's click builds are revealed. */
  buildStep?: number
  /**
   * Set when the control window is about to show this window from hidden.
   * The frame replaces the one held here at once, with no transition, and
   * the window says so with `FRAME_APPLIED`, so no old frame shows.
   */
  cut?: number
}

/** The keys `LayeredTransition` gets for a payload, as one string. */
function frameKeys(p: LivePayload | null): string {
  return JSON.stringify([p?.backgroundKey ?? "__black__", p?.foregroundKey ?? null])
}

/** The key of the frame's foreground layer, or null when it has none. */
function foregroundOf(p: LivePayload | null): string | null {
  return p?.foregroundKey != null && renderFrame(p).foreground != null ? p.foregroundKey : null
}

/** True when the verse canvas is live. NDI captures nothing else. */
function isVerseLive(p: LivePayload | null): boolean {
  return !!p?.theme && !!p.verse && !p.slide && !p.media && !p.countdown
}

/**
 * Fullscreen projector output.
 *
 * Loads from its own entry, `output.html`. The Rust backend owns the content.
 * The view pulls the current payload with `get_live_output`, then follows
 * `live-output-changed`.
 *
 * Each payload renders as one keyed frame inside {@link TransitionCompositor}.
 * When the content key changes, the old frame animates out with its painted
 * pixels while the new one animates in, using the payload's transition. A
 * frame shows the first of slide, media, countdown, verse canvas or black.
 *
 * A hidden canvas mirrors the verse layer for the NDI capturer, which
 * downscales a `<canvas>`. The visible transition runs on the GPU compositor,
 * and a 2D capturer can't read that.
 */
export function LiveOutputView() {
  const [payload, setPayload] = useState<LivePayload | null>(null)
  /** Bumped by a cut, so the old frame is dropped rather than animated out. */
  const [cuts, setCuts] = useState(0)
  /**
   * Which layers still have a frame going out after a push without a cut,
   * for the mount numbered `cuts`. A cut can keep the frame mounted only when
   * nothing is going out, or the old frame would still be up when it answers.
   */
  const leavingRef = useRef({ cuts: 0, background: false, foreground: false })
  const payloadRef = useRef<LivePayload | null>(null)
  const ndiCanvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())

  // Paint the current verse into the hidden NDI canvas, or black when no verse
  // is live. Slides and media are DOM, so NDI only gets the verse layer.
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
    const result = renderVerse(ctx, p.theme, p.verse, {
      scale: 1,
      imageCache: imageCacheRef.current,
    })
    if (!result) {
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
  }, [])

  const apply = useCallback(
    (p: LivePayload | null) => {
      const held = payloadRef.current
      payloadRef.current = p
      const leaving = leavingRef.current
      const cut = p?.cut
      if (cut !== undefined) {
        // A cut to the frame already up, with nothing going out, keeps it
        // mounted, so a video on air plays on rather than restart from its
        // in-point. Otherwise it mounts the frame alone.
        const keep = frameKeys(held) === frameKeys(p) && !leaving.background && !leaving.foreground
        if (!keep) {
          leavingRef.current = { cuts: leaving.cuts + 1, background: false, foreground: false }
        }
        flushSync(() => {
          setPayload(p)
          if (!keep) setCuts(leavingRef.current.cuts)
        })
        void emit(FRAME_APPLIED, cut).catch(() => {})
      } else {
        if ((held?.backgroundKey ?? "__black__") !== (p?.backgroundKey ?? "__black__")) {
          leaving.background = true
        }
        // A foreground layer that goes away unmounts, and nothing of it is left going out.
        const from = foregroundOf(held)
        const to = foregroundOf(p)
        leaving.foreground = to !== null && (leaving.foreground || (from !== null && from !== to))
        setPayload(p)
      }
      if (p?.theme)
        ensureThemeImages(p.theme, imageCacheRef.current, () => drawNdi(payloadRef.current))
      drawNdi(p)
    },
    [drawNdi],
  )

  /** A layer of the mount numbered `mount` has nothing left going out. */
  const settled = useCallback((mount: number, layer: Layer) => {
    if (leavingRef.current.cuts === mount) leavingRef.current[layer] = false
  }, [])

  useEffect(() => {
    const unfollow = followState<LivePayload>("live-output-changed", "get_live_output", apply)

    // Esc hides the output, for when it covers the operator's only screen.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hideSelf("live")
    }
    window.addEventListener("keydown", onKey)

    return () => {
      unfollow()
      window.removeEventListener("keydown", onKey)
    }
  }, [apply])

  // Stream the verse canvas to the audience NDI output while its session is
  // live. The Rust NdiRuntime decides that, so check on mount and on every
  // ndi-config-changed. The source getter returns the hidden canvas only while
  // a verse is live and null otherwise.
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
      {/* NDI reads this canvas with drawImage, which uses the backing store,
          so opacity 0 still captures. It takes no part in the transition. */}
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
        key={cuts}
        transition={payload?.transition ?? DEFAULT_TRANSITION}
        backgroundKey={payload?.backgroundKey ?? "__black__"}
        background={frame.background}
        foregroundKey={payload?.foregroundKey ?? null}
        foreground={frame.foreground}
        onExitComplete={(layer) => settled(cuts, layer)}
      />
    </div>
  )
}

/**
 * Splits one live frame into a background and a foreground that animates in
 * after it. The frame shows the first of slide, media, countdown, verse or
 * black. Media, countdown and black have no separate foreground.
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
 * Fullscreen image or video layer. The media settings drive playback
 * imperatively. `paused` toggles playback and `restartToken` seeks to 0, so
 * the operator's controls steer the live video without remounting it.
 */
function OutputMedia({ media }: { media: MediaItem }) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useVideoSync(videoRef, media, true)

  // Keep playback inside [inPoint, outPoint] and loop the trimmed segment by hand.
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
      onEnded={(e) => loopFromStart(e.currentTarget, media)}
      style={style}
    />
  )
}
