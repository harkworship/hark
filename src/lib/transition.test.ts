import { describe, it, expect } from "vitest"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type { TransitionDirection, TransitionSpec, TransitionType } from "@/types/transition"
import {
  animatePresenceMode,
  buildStartDelaySeconds,
  buildVariants,
  directionMatters,
  easingToCubic,
  normalizeLegacyTransition,
  reduceMotionSpec,
  resolveTransition,
  transitionDurationSeconds,
} from "@/lib/transition"

describe("normalizeLegacyTransition", () => {
  it("maps the legacy 'scale' type to 'zoom' and 'duration' to 'durationMs'", () => {
    expect(
      normalizeLegacyTransition({
        type: "scale",
        duration: 500,
        easing: "ease-out",
        direction: "left",
      }),
    ).toEqual({ type: "zoom", durationMs: 500, easing: "ease-out", direction: "left" })
  })

  it("passes through a valid modern spec unchanged", () => {
    const spec = { type: "crossfade", durationMs: 300, easing: "linear", direction: "up" } as const
    expect(normalizeLegacyTransition(spec)).toEqual(spec)
  })

  it("prefers durationMs over the legacy duration when both are present", () => {
    expect(
      normalizeLegacyTransition({ type: "fade", durationMs: 200, duration: 999 }).durationMs,
    ).toBe(200)
  })

  it("fills defaults for missing or invalid fields", () => {
    expect(normalizeLegacyTransition({ type: "bogus" })).toEqual({ ...DEFAULT_TRANSITION })
    expect(normalizeLegacyTransition({})).toEqual({ ...DEFAULT_TRANSITION })
  })

  it("clamps out-of-range and non-finite durations", () => {
    expect(normalizeLegacyTransition({ duration: -50 }).durationMs).toBe(0)
    expect(normalizeLegacyTransition({ duration: 99999 }).durationMs).toBe(5000)
    expect(normalizeLegacyTransition({ duration: Number.NaN }).durationMs).toBe(
      DEFAULT_TRANSITION.durationMs,
    )
  })

  it("returns the default on null or garbage input", () => {
    expect(normalizeLegacyTransition(null)).toEqual({ ...DEFAULT_TRANSITION })
    expect(normalizeLegacyTransition(undefined)).toEqual({ ...DEFAULT_TRANSITION })
    expect(normalizeLegacyTransition(42)).toEqual({ ...DEFAULT_TRANSITION })
  })
})

describe("resolveTransition", () => {
  const slide = { type: "fade", durationMs: 1, easing: "linear", direction: "up" } as const
  const master = { type: "slide", durationMs: 2, easing: "linear", direction: "up" } as const
  const theme = { type: "zoom", durationMs: 3, easing: "linear", direction: "up" } as const
  const global = { type: "crossfade", durationMs: 4, easing: "linear", direction: "up" } as const

  it("prefers slide → master → theme → global", () => {
    expect(resolveTransition({ slide, master, theme, global })).toBe(slide)
    expect(resolveTransition({ master, theme, global })).toBe(master)
    expect(resolveTransition({ theme, global })).toBe(theme)
    expect(resolveTransition({ global })).toBe(global)
  })

  it("falls back to DEFAULT_TRANSITION when nothing resolves", () => {
    expect(resolveTransition({})).toEqual(DEFAULT_TRANSITION)
    expect(resolveTransition({ slide: null, theme: undefined })).toEqual(DEFAULT_TRANSITION)
  })
})

describe("buildVariants", () => {
  it("is fully opaque (instant) for 'none'", () => {
    expect(buildVariants({ ...DEFAULT_TRANSITION, type: "none" })).toEqual({
      enter: { opacity: 1 },
      center: { opacity: 1 },
      exit: { opacity: 1 },
    })
  })

  it("ramps opacity for fade and crossfade", () => {
    for (const type of ["fade", "crossfade"] as const) {
      const v = buildVariants({ ...DEFAULT_TRANSITION, type })
      expect(v.enter).toEqual({ opacity: 0 })
      expect(v.center).toEqual({ opacity: 1 })
      expect(v.exit).toEqual({ opacity: 0 })
    }
  })

  it("scales for zoom", () => {
    const v = buildVariants({ ...DEFAULT_TRANSITION, type: "zoom" })
    expect(v.enter).toMatchObject({ scale: 1.08, opacity: 0 })
    expect(v.center).toMatchObject({ scale: 1, opacity: 1 })
    expect(v.exit).toMatchObject({ scale: 0.96, opacity: 0 })
  })

  it("offsets along the correct axis for slide, by direction", () => {
    expect(
      buildVariants({ ...DEFAULT_TRANSITION, type: "slide", direction: "up" }).enter,
    ).toMatchObject({ y: "100%" })
    expect(
      buildVariants({ ...DEFAULT_TRANSITION, type: "slide", direction: "down" }).exit,
    ).toMatchObject({ y: "100%" })
    expect(
      buildVariants({ ...DEFAULT_TRANSITION, type: "slide", direction: "left" }).enter,
    ).toMatchObject({ x: "100%" })
    expect(
      buildVariants({ ...DEFAULT_TRANSITION, type: "slide", direction: "right" }).enter,
    ).toMatchObject({ x: "-100%" })
  })
})

describe("animatePresenceMode", () => {
  it("waits for fade and none, syncs for overlap types", () => {
    expect(animatePresenceMode({ ...DEFAULT_TRANSITION, type: "fade" })).toBe("wait")
    expect(animatePresenceMode({ ...DEFAULT_TRANSITION, type: "none" })).toBe("wait")
    expect(animatePresenceMode({ ...DEFAULT_TRANSITION, type: "crossfade" })).toBe("sync")
    expect(animatePresenceMode({ ...DEFAULT_TRANSITION, type: "slide" })).toBe("sync")
    expect(animatePresenceMode({ ...DEFAULT_TRANSITION, type: "zoom" })).toBe("sync")
  })
})

describe("transitionDurationSeconds", () => {
  it("converts ms to seconds, and is 0 for none", () => {
    expect(transitionDurationSeconds({ ...DEFAULT_TRANSITION, durationMs: 400 })).toBeCloseTo(0.4)
    expect(
      transitionDurationSeconds({ ...DEFAULT_TRANSITION, type: "none", durationMs: 400 }),
    ).toBe(0)
  })
})

describe("reduceMotionSpec", () => {
  it("downgrades to a short fade", () => {
    expect(
      reduceMotionSpec({ type: "slide", durationMs: 600, easing: "linear", direction: "up" }),
    ).toMatchObject({ type: "fade", durationMs: 150 })
  })

  it("keeps none as none", () => {
    expect(reduceMotionSpec({ ...DEFAULT_TRANSITION, type: "none" }).type).toBe("none")
  })

  it("does not lengthen an already-short transition", () => {
    expect(
      reduceMotionSpec({ ...DEFAULT_TRANSITION, type: "fade", durationMs: 80 }).durationMs,
    ).toBe(80)
  })
})

describe("easingToCubic", () => {
  it("returns a 4-tuple cubic-bezier", () => {
    expect(easingToCubic("linear")).toHaveLength(4)
    expect(easingToCubic("ease-in-out")).toEqual([0.42, 0, 0.58, 1])
  })
})

describe("expanded transition types", () => {
  const spec = (type: TransitionType, direction: TransitionDirection = "up"): TransitionSpec => ({
    type,
    durationMs: 400,
    easing: "linear",
    direction,
  })

  it("maps modes: flip waits, cover-style types sync", () => {
    expect(animatePresenceMode(spec("flip"))).toBe("wait")
    for (const t of ["wipe", "cover", "uncover", "dissolve", "iris"] as const) {
      expect(animatePresenceMode(spec(t))).toBe("sync")
    }
  })

  it("wipe clips toward the direction with the new frame on top", () => {
    const v = buildVariants(spec("wipe", "right"))
    expect(v.enter).toMatchObject({ clipPath: "inset(0% 100% 0% 0%)", zIndex: 1 })
    expect(v.center).toMatchObject({ clipPath: "inset(0% 0% 0% 0%)" })
    expect(buildVariants(spec("wipe", "up")).enter).toMatchObject({
      clipPath: "inset(100% 0% 0% 0%)",
    })
  })

  it("cover-style exits hold beneath for the enter delay + duration, then pop away", () => {
    const v = buildVariants(spec("wipe"), 0.1)
    expect(v.exit).toMatchObject({
      opacity: 0,
      zIndex: 0,
      transition: { delay: 0.5, duration: 0 },
    })
  })

  it("cover slides the new frame in on top; uncover slides the old away on top", () => {
    const cover = buildVariants(spec("cover", "left"))
    expect(cover.enter).toMatchObject({ x: "100%", zIndex: 1 })
    const uncover = buildVariants(spec("uncover", "left"))
    expect(uncover.enter).toMatchObject({ x: 0, zIndex: 0 })
    expect(uncover.center).toMatchObject({ transition: { duration: 0 } })
    expect(uncover.exit).toMatchObject({ x: "-100%", zIndex: 1 })
  })

  it("flip rotates in 3D; dissolve blurs; iris expands a circle", () => {
    expect(buildVariants(spec("flip")).enter).toMatchObject({
      rotateY: -90,
      transformPerspective: 1200,
    })
    expect(buildVariants(spec("dissolve")).enter).toMatchObject({
      opacity: 0,
      filter: "blur(12px)",
    })
    expect(buildVariants(spec("iris")).enter).toMatchObject({
      clipPath: "circle(0% at 50% 50%)",
      zIndex: 1,
    })
  })

  it("normalizes persisted new types", () => {
    expect(normalizeLegacyTransition({ type: "iris", durationMs: 300 }).type).toBe("iris")
    expect(normalizeLegacyTransition({ type: "uncover", durationMs: 300 }).type).toBe("uncover")
  })
})

describe("directionMatters", () => {
  it("is true only for slide/wipe/cover/uncover", () => {
    expect(directionMatters("slide")).toBe(true)
    expect(directionMatters("wipe")).toBe(true)
    expect(directionMatters("cover")).toBe(true)
    expect(directionMatters("uncover")).toBe(true)
    expect(directionMatters("fade")).toBe(false)
    expect(directionMatters("iris")).toBe(false)
    expect(directionMatters("flip")).toBe(false)
  })
})

describe("buildStartDelaySeconds", () => {
  it("is the foreground delay plus the full duration", () => {
    expect(
      buildStartDelaySeconds({ type: "fade", durationMs: 400, easing: "linear", direction: "up" }),
    ).toBeCloseTo(0.58)
    expect(
      buildStartDelaySeconds({ type: "none", durationMs: 400, easing: "linear", direction: "up" }),
    ).toBe(0)
  })
})
