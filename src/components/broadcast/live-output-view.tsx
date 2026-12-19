import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { emit, listen } from "@tauri-apps/api/event"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { ensureThemeFonts } from "@/lib/theme-fonts"
import type { BroadcastTheme, VerseRenderData, CountdownState } from "@/types/broadcast"
import type { MediaItem, Slide } from "@/types"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type { TransitionSpec } from "@/types/transition"
import { adaptThemeToScreen, WIDE, type ScreenSize } from "@/lib/screen-geometry"
import { mediaStyle } from "@/lib/media-frame"
import {
  atEnd,
  loopFromStart,
  nativeLoop,
  reachedOut,
  seekToStart,
  syncVideo,
  trimStart,
} from "@/lib/media-trim"
import {
  FRAME_APPLIED,
  followState,
  hideSelf,
  MEDIA_ENDED,
  MEDIA_STARTED,
  type MediaEnded,
  type MediaStarted,
} from "@/lib/screens"
import { slideLayers } from "@/components/broadcast/slide-layers"
import { CountdownView } from "@/components/broadcast/countdown-view"
import { IdentifyBadge } from "@/components/broadcast/identify-badge"
import { LayeredTransition, BlackFrame } from "@/components/broadcast/transition-compositor"
import { verseFrames } from "@/components/broadcast/verse-frames"
import { NdiCanvasCapturer } from "@/lib/ndi-capture"
import { getNdiStatus, NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "@/lib/ndi-status"
import { playable } from "@/lib/playable"

interface LivePayload {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media?: MediaItem | null
  /** Counts each new media sent to the output. Echoed back when a clip starts. */
  mediaTake?: number
  /** The live clip's playback revision. Echoed back when a clip starts or ends. */
  mediaRev?: number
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

/** The key of the frame's foreground layer, or null when it has none. */
function foregroundOf(p: LivePayload | null): string | null {
  return p?.foregroundKey != null && renderFrame(p).foreground != null ? p.foregroundKey : null
}

/**
 * True when `root` holds the frame for `p` and nothing else: one background
 * layer with its key, its foreground layer if it has one, and no layer still
 * going out. This reads what is mounted, so it holds whichever way the
 * frames before it went.
 */
function showsOnly(root: HTMLElement | null, p: LivePayload | null): boolean {
  if (!root) return false
  const mounted = [...root.querySelectorAll<HTMLElement>("[data-frame-layer]")].map(
    (el) => `${el.dataset.frameLayer} ${el.dataset.frameKey}`,
  )
  const want = [`background ${p?.backgroundKey ?? "__black__"}`]
  const fg = foregroundOf(p)
  if (fg !== null) want.push(`foreground ${fg}`)
  return mounted.length === want.length && want.every((w) => mounted.includes(w))
}

/** True when the verse canvas is live. NDI shows nothing else. */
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
  const [viewport, setViewport] = useState<ScreenSize>(WIDE)
  const rootRef = useRef<HTMLDivElement>(null)
  const payloadRef = useRef<LivePayload | null>(null)
  const ndiCanvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  /** Bumped on every NDI canvas draw, so a still picture is read only once. */
  const ndiVersionRef = useRef(0)
  /** See-through NDI: the verse goes out keyed, with no theme background. */
  const seeThroughRef = useRef(false)

  // Paint the current verse into the hidden NDI canvas, or clear it when no
  // verse is live. Clear goes out black on an opaque feed and fully keyed out
  // on an alpha feed. A see-through feed gets the words and their box without
  // the theme background, for keying over a camera. Slides and media are DOM,
  // so NDI only gets the verse layer.
  const drawNdi = useCallback((p: LivePayload | null) => {
    const canvas = ndiCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    ndiVersionRef.current += 1
    canvas.width = p?.theme?.resolution.width ?? 1920
    canvas.height = p?.theme?.resolution.height ?? 1080
    if (!isVerseLive(p) || !p?.theme) return
    const result = renderVerse(ctx, p.theme, p.verse, {
      scale: 1,
      imageCache: imageCacheRef.current,
      layer: seeThroughRef.current ? "foreground" : "all",
    })
    if (!result) ctx.clearRect(0, 0, canvas.width, canvas.height)
  }, [])

  const apply = useCallback(
    (p: LivePayload | null) => {
      payloadRef.current = p
      const cut = p?.cut
      if (cut !== undefined) {
        // A cut to the frame already up alone keeps it mounted, so a video on
        // air plays on rather than restart from its in-point. With anything
        // else up, or going out, it mounts the frame alone.
        const keep = showsOnly(rootRef.current, p)
        flushSync(() => {
          setPayload(p)
          if (!keep) setCuts((n) => n + 1)
        })
        void emit(FRAME_APPLIED, cut).catch(() => {})
      } else {
        setPayload(p)
      }
      if (p?.theme) {
        const redraw = () => drawNdi(payloadRef.current)
        ensureThemeImages(p.theme, imageCacheRef.current, redraw)
        ensureThemeFonts(p.theme, redraw)
      }
      drawNdi(p)
    },
    [drawNdi],
  )

  useEffect(() => {
    const unfollow = followState<LivePayload>("live-output-changed", "get_live_output", apply)

    // Esc hides the output, for when it covers the operator's only screen.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hideSelf("live")
    }
    window.addEventListener("keydown", onKey)

    // Follow the projector window's real shape so verses and songs fill square
    // or 4:3 displays without letterboxing.
    const node = rootRef.current
    const updateSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return
      const w = Math.round(width)
      const h = Math.round(height)
      setViewport((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h },
      )
    }
    if (node) updateSize(node.clientWidth, node.clientHeight)
    const ro =
      node && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(([entry]) => {
            updateSize(entry.contentRect.width, entry.contentRect.height)
          })
        : null
    if (node) ro?.observe(node)

    return () => {
      unfollow()
      window.removeEventListener("keydown", onKey)
      ro?.disconnect()
    }
  }, [apply])

  // Stream the verse canvas to the audience NDI output while its session is
  // live. The Rust NdiRuntime decides that, so check on mount and on every
  // ndi-config-changed. Frames keep going when nothing is live, so receivers
  // see the clear canvas instead of holding the last verse.
  useEffect(() => {
    const capturer = new NdiCanvasCapturer()
    let cancelled = false
    const reconcile = async () => {
      const status = await getNdiStatus(NDI_OUTPUT_IDS.audience)
      if (cancelled) return
      if (status?.active) {
        if (seeThroughRef.current !== status.seeThrough) {
          seeThroughRef.current = status.seeThrough
          drawNdi(payloadRef.current)
        }
        capturer.start(() => ndiCanvasRef.current, {
          outputId: NDI_OUTPUT_IDS.audience,
          width: status.width,
          height: status.height,
          fps: status.fps,
          version: () => ndiVersionRef.current,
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
  }, [drawNdi])

  const frame = renderFrame(payload, viewport)
  return (
    <div
      ref={rootRef}
      style={{
        position: "fixed",
        inset: 0,
        background: "#000",
        overflow: "hidden",
      }}
    >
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
      />
      <IdentifyBadge
        screen="live"
        hide={
          !!(
            payload?.theme &&
            (payload.slide || payload.media || payload.countdown || payload.verse)
          )
        }
      />
    </div>
  )
}

/**
 * Splits one live frame into a background and a foreground that animates in
 * after it. The frame shows the first of slide, media, countdown, verse or
 * black. Media, countdown and black have no separate foreground.
 */
function renderFrame(
  payload: LivePayload | null,
  viewport: ScreenSize = WIDE,
): {
  background: ReactNode
  foreground: ReactNode | null
} {
  if (!payload?.theme) return { background: <BlackFrame />, foreground: null }
  const { theme, verse, media, slide, countdown } = payload
  if (slide) {
    return slideLayers(slide, payload.transition ?? DEFAULT_TRANSITION, payload.buildStep ?? 0, {
      playAudio: true,
    })
  }
  if (media) {
    return {
      background: <OutputMedia media={media} take={payload.mediaTake} rev={payload.mediaRev} />,
      foreground: null,
    }
  }
  if (countdown) {
    return {
      background: <CountdownView countdown={countdown} theme={theme} className="h-full w-full" />,
      foreground: null,
    }
  }
  if (verse) {
    return verseFrames(
      adaptThemeToScreen(theme, viewport),
      verse,
      payload.transition ?? DEFAULT_TRANSITION,
    )
  }
  return { background: <BlackFrame />, foreground: null }
}

/** Tell the main window this take of a clip has started, once per take. */
function tellStarted(
  told: { current: number | null },
  id: string,
  take: number | undefined,
  rev: number,
  at: number,
) {
  if (take === undefined || told.current === take) return
  told.current = take
  void emit<MediaStarted>(MEDIA_STARTED, { id, take, rev, at }).catch(() => {})
}

/** Tell the main window this take of a clip has played to its end. */
function tellEnded(id: string, take: number | undefined, rev: number) {
  if (take === undefined) return
  void emit<MediaEnded>(MEDIA_ENDED, { id, take, rev }).catch(() => {})
}

/**
 * Put a player that has just loaded its clip where the take is. A seek that
 * reached the output is always this take's (the store strips older ones), and
 * a webview may drop a seek set before the clip loaded, so set it again here.
 */
function startAt(v: HTMLVideoElement, media: MediaItem): void {
  if (media.seekToken !== undefined && media.seekTime !== undefined) v.currentTime = media.seekTime
  else seekToStart(v, media)
}

/**
 * Fullscreen image or video layer. The media settings drive playback
 * imperatively. `paused` toggles playback and `restartToken` seeks to 0, so
 * the operator's controls steer the live video without remounting it.
 *
 * When a take of a clip first plays, it tells the main window, whose copy of
 * the clip waits for that to stay in step with the room. A seek the operator
 * made before this player mounted belongs to this take, so it is applied at
 * mount. When the clip plays to its end it tells the main window again, which
 * runs the end behavior then.
 *
 * A clip taken again while its last take is still leaving, or holding its last
 * frame, comes back to this same player. It goes back to the start, and the
 * take counts as started once that seek has landed and the player is playing:
 * on `seeked` if it plays on from there, or on `playing` if it had to buffer.
 *
 * Both events carry the playback revision this player has applied, so the
 * main window drops one sent before a seek or restart that has not reached
 * this player yet.
 */
function OutputMedia({ media, take, rev = 0 }: { media: MediaItem; take?: number; rev?: number }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const startedTake = useRef<number | null>(null)
  const applied = useRef<ReturnType<typeof syncVideo> | null>(null)
  const syncedTake = useRef(take)
  const syncedRev = useRef(rev)

  /** Report the take once the player is playing where it was put. */
  const report = (v: HTMLVideoElement, playing: boolean) => {
    if (v.seeking) return
    if (!playing && (v.paused || v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)) return
    tellStarted(startedTake, media.id, take, syncedRev.current, v.currentTime)
  }

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    if (take !== syncedTake.current) {
      syncedTake.current = take
      applied.current = null
      v.currentTime = trimStart(media)
      // `ended` can stay true until the rewind lands, and syncVideo does not
      // play a player at its end.
      if (!media.paused) void v.play().catch(() => {})
    }
    const seeked = media.seekToken !== undefined && media.seekToken !== applied.current?.seekToken
    const restarted =
      media.restartToken !== undefined && media.restartToken !== applied.current?.restartToken
    const resumed = applied.current?.paused === true && !media.paused
    applied.current = syncVideo(v, media, applied.current, true, true)
    syncedRev.current = rev
    // A clip that held its last frame paused itself there. A seek back plays
    // it again unless the operator paused it.
    if (seeked && !media.paused && v.paused) void v.play().catch(() => {})
    // Resumed at its end or out-point, the player stays there with nothing
    // left to play, so this is its end. A seek or restart moves it, though
    // `ended` can stay true until that seek lands.
    else if (resumed && !seeked && !restarted && !media.loop && atEnd(v, media))
      tellEnded(media.id, take, rev)
    // Loop is on and this player stopped at its end, for example it got there
    // just before the Loop frame did. Wrap it, as the main window's copy does.
    // A clip the operator paused stays put until Play.
    else if (media.loop && !media.paused && !resumed && !restarted && atEnd(v, media)) {
      v.currentTime = trimStart(media)
      void v.play().catch(() => {})
    }
  }, [media, take, rev])

  // Keep playback inside [inPoint, outPoint] and loop the trimmed segment by hand.
  // A seek past the out-point while paused lands on it too, so the room never
  // sees trimmed footage. Only a player that was playing has reached the end.
  const onTimeUpdate = () => {
    const v = videoRef.current
    if (!v || !reachedOut(v, media)) return
    if (media.loop) {
      v.currentTime = trimStart(media)
      return
    }
    const playing = !v.paused
    v.pause()
    if (media.outPoint != null && v.currentTime > media.outPoint) v.currentTime = media.outPoint
    if (playing) tellEnded(media.id, take, syncedRev.current)
  }

  const style = {
    width: "100%",
    height: "100%",
    ...mediaStyle(media),
    display: "block",
  } as const

  if (media.kind === "image") {
    return <img src={media.src} alt="" style={style} />
  }
  return (
    <video
      ref={videoRef}
      src={playable(media.src)}
      autoPlay
      loop={nativeLoop(media)}
      muted={media.mute}
      playsInline
      onLoadedMetadata={(e) => startAt(e.currentTarget, media)}
      onTimeUpdate={onTimeUpdate}
      onPlaying={(e) => report(e.currentTarget, true)}
      onSeeked={(e) => report(e.currentTarget, false)}
      onEnded={(e) => {
        if (!loopFromStart(e.currentTarget, media)) tellEnded(media.id, take, syncedRev.current)
      }}
      style={style}
    />
  )
}
