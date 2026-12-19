import type { BroadcastTheme, ThemeOverlay } from "@/types/broadcast"
import { SLIDE_H, SLIDE_W, type SlideElement } from "@/types/presentation"
import { fitShapePath } from "./shape-path"

export const WIDE = { width: SLIDE_W, height: SLIDE_H }
export const EDGE_INSET = 0.05

export type ScreenSize = typeof WIDE

export const SCREEN_SHAPES: readonly { label: string; hint: string; size: ScreenSize }[] = [
  { label: "16:9", hint: "1920×1080", size: { width: 1920, height: 1080 } },
  { label: "4:3", hint: "1024×768", size: { width: 1440, height: 1080 } },
  { label: "5:4", hint: "1280×1024", size: { width: 1350, height: 1080 } },
  { label: "1:1", hint: "1080×1080", size: { width: 1080, height: 1080 } },
]

const WIDE_RATIO = WIDE.width / WIDE.height

const COMMON_RATIOS: readonly [number, number][] = [
  [16, 9],
  [16, 10],
  [4, 3],
  [5, 4],
  [1, 1],
  [3, 2],
  [9, 16],
  [3, 4],
]

/** Largest undistorted rectangle inside a CSS size container. */
export function fitScreen({ width, height }: ScreenSize = WIDE) {
  const ratio = width > 0 && height > 0 ? width / height : WIDE_RATIO
  return {
    width: `min(100cqw, ${100 * ratio}cqh)`,
    height: `min(100cqh, ${100 / ratio}cqw)`,
  }
}

export function screenShape({ width, height }: ScreenSize): string {
  if (width <= 0 || height <= 0) return ""
  const ratio = width / height
  // Round near-standard modes such as 1366×768 and 1360×768 to the familiar ratio.
  const pair = COMMON_RATIOS.find(([w, h]) => Math.abs(ratio - w / h) < 0.01)
  return pair ? pair.join(":") : `${Number(ratio.toFixed(2))}:1`
}

export function screenSize(size: ScreenSize): string {
  if (size.width <= 0 || size.height <= 0) return "Size unknown"
  return `${size.width}×${size.height} · ${screenShape(size)}`
}

export function isNonWide(size?: ScreenSize): boolean {
  if (!size || size.width <= 0 || size.height <= 0) return false
  return Math.abs(size.width / size.height - WIDE_RATIO) >= 0.02
}

/**
 * Design-space canvas resolution for a projector of `size`. Keeps the shorter
 * axis at 1080 design pixels so font sizes and spacing stay proportional across
 * 16:9 (1920×1080), 4:3 (1440×1080), 5:4 (1350×1080), 1:1 (1080×1080) and
 * portrait displays without distorting text.
 */
export function stageResolution(size?: ScreenSize): ScreenSize {
  if (!size || size.width <= 0 || size.height <= 0 || !isNonWide(size)) return WIDE
  const ratio = size.width / size.height
  return ratio >= 1
    ? { width: Math.round(SLIDE_H * ratio), height: SLIDE_H }
    : { width: SLIDE_H, height: Math.round(SLIDE_H / ratio) }
}

/** One key per design canvas, so two screens of the same shape share it. */
export function stageKey(size?: ScreenSize): string {
  const { width, height } = stageResolution(size)
  return `${width}x${height}`
}

/** Plain-English explanation when the chosen display isn't 16:9. */
export function screenFitNote(size?: ScreenSize): string | null {
  if (!size || !isNonWide(size)) return null
  const ratio = size.width / size.height
  if (Math.abs(ratio - 1) < 0.01) {
    return "Square display · Verses, songs, countdowns and media fill the screen."
  }
  const shape = screenShape(size)
  return `${shape} display · Verses, songs, countdowns and media fill the screen.`
}

function remapOverlay(
  overlay: ThemeOverlay,
  origW: number,
  origH: number,
  targetW: number,
  targetH: number,
): ThemeOverlay {
  const sx = targetW / origW
  const sy = targetH / origH
  // Wide decorative shapes stretch across the canvas; logos and small marks
  // keep their aspect ratio and stay anchored near their original edge/corner.
  const keepRatio = overlay.type === "image" || overlay.w / origW <= 0.45
  const k = Math.min(sx, sy)
  const w = Math.max(1, Math.round(overlay.w * (keepRatio ? k : sx)))
  const h = Math.max(1, Math.round(overlay.h * (keepRatio ? k : sy)))
  const cx = (overlay.x + overlay.w / 2) * sx
  const cy = (overlay.y + overlay.h / 2) * sy
  const x = Math.round(Math.min(Math.max(0, cx - w / 2), Math.max(0, targetW - w)))
  const y = Math.round(Math.min(Math.max(0, cy - h / 2), Math.max(0, targetH - h)))
  return { ...overlay, x, y, w, h }
}

/**
 * Adapt a theme authored at `theme.resolution` (usually 1920×1080) to fill a
 * display of `targetSize` (such as a 1:1 or 4:3 projector). Returns `theme`
 * unchanged when the screen already matches the theme's shape.
 */
export function adaptThemeToScreen(theme: BroadcastTheme, targetSize?: ScreenSize): BroadcastTheme {
  const target = stageResolution(targetSize)
  const origW = theme.resolution.width || WIDE.width
  const origH = theme.resolution.height || WIDE.height
  if (Math.abs(target.width / target.height - origW / origH) < 0.01) return theme
  const sx = target.width / origW
  const sy = target.height / origH
  return {
    ...theme,
    resolution: target,
    layout: {
      ...theme.layout,
      offsetX: Math.round(theme.layout.offsetX * sx),
      offsetY: Math.round(theme.layout.offsetY * sy),
      padding: {
        top: Math.round(theme.layout.padding.top * sy),
        right: Math.round(theme.layout.padding.right * sx),
        bottom: Math.round(theme.layout.padding.bottom * sy),
        left: Math.round(theme.layout.padding.left * sx),
      },
    },
    label: theme.label
      ? {
          ...theme.label,
          x: Math.round(theme.label.x * sx),
          y: Math.round(theme.label.y * sy),
        }
      : theme.label,
    overlays: theme.overlays?.map((o) =>
      remapOverlay(o, origW, origH, target.width, target.height),
    ),
  }
}

/**
 * Reflow slide elements when a deck changes canvas size (e.g. 16:9 to 4:3 or
 * 1:1 square). Scales uniformly to fit inside the new frame and centres it so
 * no element is distorted or pushed off-canvas.
 */
export function reflowSlideElements(
  elements: SlideElement[],
  from: { w: number; h: number },
  to: { w: number; h: number },
): SlideElement[] {
  if (from.w === to.w && from.h === to.h) return elements
  const scale = Math.min(to.w / from.w, to.h / from.h)
  const ox = (to.w - from.w * scale) / 2
  const oy = (to.h - from.h * scale) / 2
  return elements.map((el) => {
    const base = fitShapePath(el, {
      ...el,
      x: Math.round(el.x * scale + ox),
      y: Math.round(el.y * scale + oy),
      w: Math.max(1, Math.round(el.w * scale)),
      h: Math.max(1, Math.round(el.h * scale)),
    })
    if (base.type === "text") {
      return {
        ...base,
        fontSize: Math.max(12, Math.round(base.fontSize * scale)),
        paragraphs: base.paragraphs?.map((p) => ({
          ...p,
          runs: p.runs.map((r) =>
            r.fontSize ? { ...r, fontSize: Math.max(12, Math.round(r.fontSize * scale)) } : r,
          ),
        })),
      }
    }
    if (base.type === "shape" && base.strokeWidth > 0) {
      return { ...base, strokeWidth: Math.max(1, Math.round(base.strokeWidth * scale)) }
    }
    return base
  })
}
