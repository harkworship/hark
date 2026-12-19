import { describe, expect, it } from "vitest"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import type { BroadcastTheme } from "@/types/broadcast"
import type { ShapeElement, TextElement } from "@/types/presentation"
import {
  adaptThemeToScreen,
  fitScreen,
  isNonWide,
  reflowSlideElements,
  screenFitNote,
  screenShape,
  screenSize,
  stageResolution,
  WIDE,
} from "./screen-geometry"
import { isHardwareId } from "./screens"

describe("screen geometry", () => {
  it("fits a stage with definite container-query width and height", () => {
    expect(fitScreen()).toEqual({
      width: `min(100cqw, ${(100 * 16) / 9}cqh)`,
      height: `min(100cqh, ${(100 * 9) / 16}cqw)`,
    })
    expect(fitScreen({ width: 1080, height: 1080 })).toEqual({
      width: "min(100cqw, 100cqh)",
      height: "min(100cqh, 100cqw)",
    })
    expect(fitScreen({ width: 0, height: 0 })).toEqual(fitScreen(WIDE))
  })

  it("formats standard, near-standard, square and ultrawide resolutions", () => {
    expect(screenSize({ width: 1920, height: 1080 })).toBe("1920×1080 · 16:9")
    expect(screenSize({ width: 1366, height: 768 })).toBe("1366×768 · 16:9")
    expect(screenSize({ width: 1360, height: 768 })).toBe("1360×768 · 16:9")
    expect(screenSize({ width: 1080, height: 1080 })).toBe("1080×1080 · 1:1")
    expect(screenSize({ width: 1024, height: 768 })).toBe("1024×768 · 4:3")
    expect(screenSize({ width: 2560, height: 1080 })).toBe("2560×1080 · 2.37:1")
    expect(screenSize({ width: 0, height: 1080 })).toBe("Size unknown")
    expect(screenShape({ width: 1080, height: 1920 })).toBe("9:16")
  })

  it("explains native non-widescreen fill on square, 4:3 and ultrawide displays", () => {
    expect(isNonWide({ width: 1920, height: 1080 })).toBe(false)
    expect(isNonWide({ width: 1366, height: 768 })).toBe(false)
    expect(isNonWide({ width: 1080, height: 1080 })).toBe(true)
    expect(screenFitNote({ width: 1920, height: 1080 })).toBeNull()
    expect(screenFitNote({ width: 1080, height: 1080 })).toContain("Square display")
    expect(screenFitNote({ width: 1080, height: 1080 })).toContain("fill the screen")
    expect(screenFitNote({ width: 1024, height: 768 })).toContain("4:3 display")
    expect(screenFitNote({ width: 1024, height: 768 })).toContain("fill the screen")
    expect(screenFitNote({ width: 2560, height: 1080 })).toContain("2.37:1 display")
  })

  it("computes proportional design resolutions for every display shape", () => {
    expect(stageResolution()).toEqual(WIDE)
    expect(stageResolution({ width: 1920, height: 1080 })).toEqual(WIDE)
    expect(stageResolution({ width: 1366, height: 768 })).toEqual(WIDE)
    expect(stageResolution({ width: 1024, height: 768 })).toEqual({ width: 1440, height: 1080 })
    expect(stageResolution({ width: 1280, height: 1024 })).toEqual({ width: 1350, height: 1080 })
    expect(stageResolution({ width: 900, height: 900 })).toEqual({ width: 1080, height: 1080 })
    expect(stageResolution({ width: 1080, height: 1920 })).toEqual({ width: 1080, height: 1920 })
    expect(stageResolution({ width: 0, height: 0 })).toEqual(WIDE)
  })

  it("adapts themes natively to square screens while keeping widescreen identical", () => {
    const base: BroadcastTheme = {
      ...BUILTIN_THEMES[0],
      layout: {
        ...BUILTIN_THEMES[0].layout,
        offsetX: 160,
        offsetY: 40,
        padding: { top: 80, right: 160, bottom: 80, left: 160 },
      },
      label: {
        text: "LIVE",
        x: 1700,
        y: 60,
        fontFamily: "Inter, sans-serif",
        fontSize: 32,
        fontWeight: 600,
        color: "#ffffff",
      },
      overlays: [
        // Top-right square church logo (should keep 1:1 ratio and stay inside 1080px).
        {
          id: "logo",
          type: "image",
          x: 1680,
          y: 60,
          w: 160,
          h: 160,
          rotation: 0,
          opacity: 1,
          layer: "front",
          zIndex: 1,
          src: "logo.png",
          fit: "contain",
        },
        // Full-width decorative bar (should stretch horizontally to the 1080px frame).
        {
          id: "bar",
          type: "shape",
          x: 0,
          y: 980,
          w: 1920,
          h: 20,
          rotation: 0,
          opacity: 1,
          layer: "front",
          zIndex: 2,
          shape: "rect",
          fill: "#ffffff",
          stroke: "transparent",
          strokeWidth: 0,
          radius: 0,
        },
      ],
    }

    // 16:9 returns the same object reference with zero allocation.
    expect(adaptThemeToScreen(base, { width: 1920, height: 1080 })).toBe(base)
    expect(adaptThemeToScreen(base, { width: 1366, height: 768 })).toBe(base)

    const sq = adaptThemeToScreen(base, { width: 900, height: 900 })
    expect(sq.resolution).toEqual({ width: 1080, height: 1080 })
    expect(sq.layout.padding.left).toBe(90)
    expect(sq.layout.padding.right).toBe(90)
    expect(sq.layout.padding.top).toBe(80)
    expect(sq.layout.offsetX).toBe(90)
    expect(sq.layout.offsetY).toBe(40)
    expect(sq.label?.x).toBeLessThan(1080)

    const logo = sq.overlays!.find((o) => o.id === "logo")!
    expect(logo.w).toBe(logo.h)
    expect(logo.x + logo.w).toBeLessThanOrEqual(1080)
    expect(logo.x).toBeGreaterThan(700)

    const bar = sq.overlays!.find((o) => o.id === "bar")!
    expect(bar.x).toBe(0)
    expect(bar.w).toBe(1080)
  })

  it("reflows slide elements cleanly between 16:9, 4:3 and 1:1 without distortion", () => {
    const title: TextElement = {
      id: "t1",
      type: "text",
      x: 160,
      y: 360,
      w: 1600,
      h: 200,
      rotation: 0,
      opacity: 1,
      zIndex: 1,
      text: "Welcome",
      fontFamily: "Inter, sans-serif",
      fontSize: 120,
      fontWeight: 700,
      color: "#ffffff",
      italic: false,
      underline: false,
      align: "center",
      vAlign: "middle",
      lineHeight: 1.2,
      letterSpacing: 0,
      list: "none",
      shadow: null,
      outline: null,
    }
    const line: ShapeElement = {
      id: "s1",
      type: "shape",
      shape: "rect",
      x: 160,
      y: 600,
      w: 1600,
      h: 16,
      rotation: 0,
      opacity: 1,
      zIndex: 2,
      fill: "#ffffff",
      fillType: "solid",
      fillGradient: null,
      stroke: "#ffffff",
      strokeWidth: 8,
      radius: 8,
      shadow: null,
      startAngle: 0,
      endAngle: 360,
      lineCap: "round",
    }

    const same = reflowSlideElements([title, line], { w: 1920, h: 1080 }, { w: 1920, h: 1080 })
    expect(same).toEqual([title, line])

    const square = reflowSlideElements([title, line], { w: 1920, h: 1080 }, { w: 1080, h: 1080 })
    const sqTitle = square[0] as TextElement
    const sqLine = square[1] as ShapeElement
    expect(sqTitle.x).toBeGreaterThanOrEqual(0)
    expect(sqTitle.x + sqTitle.w).toBeLessThanOrEqual(1080)
    expect(sqTitle.y).toBeGreaterThanOrEqual(0)
    expect(sqTitle.y + sqTitle.h).toBeLessThanOrEqual(1080)
    expect(sqTitle.fontSize).toBeLessThan(title.fontSize)
    expect(sqTitle.fontSize).toBeGreaterThanOrEqual(16)
    expect(sqLine.strokeWidth).toBeLessThan(line.strokeWidth)
    expect(sqLine.x + sqLine.w).toBeLessThanOrEqual(1080)
  })

  it("redraws a path shape for the new slide size", () => {
    const star = { type: "shape", shape: "path", x: 0, y: 0, w: 192, h: 108, strokeWidth: 0 }
    const [half] = reflowSlideElements(
      [{ ...star, path: "M0 0 L192 108 Z" } as ShapeElement],
      { w: 1920, h: 1080 },
      { w: 960, h: 540 },
    )
    expect((half as ShapeElement).path).toBe("M0 0 L96 54 Z")
  })

  it("recognises hex hardware display IDs without matching normal names", () => {
    expect(isHardwareId("0x1394")).toBe(true)
    expect(isHardwareId("0X00AF")).toBe(true)
    expect(isHardwareId("Samsung TV")).toBe(false)
    expect(isHardwareId("HDMI-1")).toBe(false)
    expect(isHardwareId(null)).toBe(false)
  })
})
