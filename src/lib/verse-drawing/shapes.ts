/** The background, and the shapes and pictures over it. */
import type { SlideGradient } from "@/types/presentation"
import type {
  ThemeShapeOverlay,
  ThemeImageOverlay,
  ThemeOverlay,
  BroadcastTheme,
} from "@/types/broadcast"
import { isLayerHidden } from "./layout"
import {
  adjustOf,
  imageFilter,
  filterOf,
  placePicture,
  focusOf,
  drawAdjustFills,
} from "../background-adjust"
import { drawFiltered } from "./filtered-photo"
import { pixelsPerUnit } from "./scale"

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + width - radius, y)
  ctx.arcTo(x + width, y, x + width, y + radius, radius)
  ctx.lineTo(x + width, y + height - radius)
  ctx.arcTo(x + width, y + height, x + width - radius, y + height, radius)
  ctx.lineTo(x + radius, y + height)
  ctx.arcTo(x, y + height, x, y + height - radius, radius)
  ctx.lineTo(x, y + radius)
  ctx.arcTo(x, y, x + radius, y, radius)
  ctx.closePath()
}

/** Build a canvas gradient from a SlideGradient within the box [x,y,w,h]. */
function overlayGradient(
  ctx: CanvasRenderingContext2D,
  g: SlideGradient,
  x: number,
  y: number,
  w: number,
  h: number,
): CanvasGradient {
  let grad: CanvasGradient
  if (g.type === "radial") {
    const cx = x + ((g.cx ?? 50) / 100) * w
    const cy = y + ((g.cy ?? 50) / 100) * h
    const r = Math.max(1, (Math.max(w, h) / 2) * ((g.radius ?? 50) / 50))
    grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
  } else {
    const angle = ((g.angle ?? 0) * Math.PI) / 180
    const cx = x + w / 2
    const cy = y + h / 2
    const len = Math.sqrt(w * w + h * h) / 2
    grad = ctx.createLinearGradient(
      cx - Math.cos(angle) * len,
      cy - Math.sin(angle) * len,
      cx + Math.cos(angle) * len,
      cy + Math.sin(angle) * len,
    )
  }
  for (const s of g.stops ?? []) addStop(grad, s.position, s.color)
  return grad
}

/**
 * Add a stop at a 0 to 100 position. A colour the canvas cannot read, which
 * only a hand-edited theme file has, is skipped rather than failing the frame.
 */
function addStop(grad: CanvasGradient, position: number, color: string): void {
  try {
    grad.addColorStop(Math.min(1, Math.max(0, position / 100)), color)
  } catch {
    // Skip it. The other stops still draw.
  }
}

function drawOverlayShape(ctx: CanvasRenderingContext2D, o: ThemeShapeOverlay): void {
  const fillStyle =
    o.fillType === "gradient" && o.fillGradient
      ? overlayGradient(ctx, o.fillGradient, o.x, o.y, o.w, o.h)
      : o.fill

  ctx.save()
  if (o.shadow) {
    const px = pixelsPerUnit(ctx)
    ctx.shadowColor = o.shadow.color
    ctx.shadowBlur = o.shadow.blur * px
    ctx.shadowOffsetX = o.shadow.x * px
    ctx.shadowOffsetY = o.shadow.y * px
  }

  if (o.shape === "line") {
    ctx.strokeStyle = o.stroke
    ctx.lineWidth = Math.max(1, o.strokeWidth)
    ctx.lineCap = o.lineCap ?? "round"
    ctx.beginPath()
    ctx.moveTo(o.x, o.y + o.h / 2)
    ctx.lineTo(o.x + o.w, o.y + o.h / 2)
    ctx.stroke()
    ctx.restore()
    return
  }

  if (o.shape === "ellipse") {
    ctx.beginPath()
    ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, o.h / 2, 0, 0, Math.PI * 2)
  } else {
    roundRect(ctx, o.x, o.y, o.w, o.h, o.radius)
  }
  ctx.fillStyle = fillStyle
  ctx.fill()
  if (o.strokeWidth > 0) {
    ctx.shadowColor = "transparent" // shadow already cast by the fill
    ctx.strokeStyle = o.stroke
    ctx.lineWidth = o.strokeWidth
    ctx.stroke()
  }
  ctx.restore()
}

function drawOverlayImage(
  ctx: CanvasRenderingContext2D,
  o: ThemeImageOverlay,
  imageCache?: Map<string, HTMLImageElement>,
): void {
  const img = imageCache?.get(o.src)
  if (!img || !img.complete || img.naturalWidth === 0) return
  let dx = o.x
  let dy = o.y
  let dw = o.w
  let dh = o.h
  const imgRatio = img.naturalWidth / img.naturalHeight
  const boxRatio = o.w / o.h
  if (o.fit === "cover") {
    if (imgRatio > boxRatio) {
      dh = o.h
      dw = o.h * imgRatio
      dx = o.x + (o.w - dw) / 2
    } else {
      dw = o.w
      dh = o.w / imgRatio
      dy = o.y + (o.h - dh) / 2
    }
  } else if (o.fit === "contain") {
    if (imgRatio > boxRatio) {
      dw = o.w
      dh = o.w / imgRatio
      dy = o.y + (o.h - dh) / 2
    } else {
      dh = o.h
      dw = o.h * imgRatio
      dx = o.x + (o.w - dw) / 2
    }
  }
  ctx.save()
  if (o.fit === "cover") {
    ctx.beginPath()
    ctx.rect(o.x, o.y, o.w, o.h)
    ctx.clip()
  }
  if (o.flip) {
    ctx.translate(o.x * 2 + o.w, 0)
    ctx.scale(-1, 1)
  }
  ctx.drawImage(img, dx, dy, dw, dh)
  ctx.restore()
}

/** Draw the overlays of one layer ("behind" or "front"), ordered by zIndex. */
export function drawOverlays(
  ctx: CanvasRenderingContext2D,
  overlays: ThemeOverlay[] | undefined,
  layer: "behind" | "front",
  imageCache?: Map<string, HTMLImageElement>,
  baseOpacity = 1,
  layers?: BroadcastTheme["layers"],
): void {
  if (!overlays || overlays.length === 0) return
  const items = overlays
    .filter((o) => o.layer === layer && !layers?.[o.id]?.hidden)
    .sort((a, b) => a.zIndex - b.zIndex)
  for (const o of items) {
    ctx.save()
    ctx.globalAlpha = baseOpacity * o.opacity
    if (o.rotation) {
      const cx = o.x + o.w / 2
      const cy = o.y + o.h / 2
      ctx.translate(cx, cy)
      ctx.rotate((o.rotation * Math.PI) / 180)
      ctx.translate(-cx, -cy)
    }
    if (o.type === "image") drawOverlayImage(ctx, o, imageCache)
    else drawOverlayShape(ctx, o)
    ctx.restore()
  }
}

export function drawBackground(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  imageCache?: Map<string, HTMLImageElement>,
): void {
  const { width, height } = theme.resolution
  const bg = theme.background
  if (isLayerHidden(theme, "background")) {
    ctx.clearRect(0, 0, width, height)
    return
  }
  const adjust = adjustOf(theme)

  switch (bg.type) {
    case "solid":
      ctx.fillStyle = bg.color
      ctx.fillRect(0, 0, width, height)
      break

    case "gradient": {
      if (!bg.gradient) break
      let grad: CanvasGradient

      if (bg.gradient.type === "linear") {
        const angle = (bg.gradient.angle * Math.PI) / 180
        const cx = width / 2
        const cy = height / 2
        const len = Math.sqrt(width * width + height * height) / 2
        grad = ctx.createLinearGradient(
          cx - Math.cos(angle) * len,
          cy - Math.sin(angle) * len,
          cx + Math.cos(angle) * len,
          cy + Math.sin(angle) * len,
        )
      } else {
        grad = ctx.createRadialGradient(
          width / 2,
          height / 2,
          0,
          width / 2,
          height / 2,
          Math.max(width, height) / 2,
        )
      }

      for (const stop of bg.gradient.stops) addStop(grad, stop.position, stop.color)

      ctx.fillStyle = grad
      ctx.fillRect(0, 0, width, height)
      break
    }

    case "image": {
      if (!bg.image) {
        ctx.fillStyle = "#000"
        ctx.fillRect(0, 0, width, height)
        break
      }
      const img = imageCache?.get(bg.image.url)
      if (!img || !img.complete || img.naturalWidth === 0) {
        // Use a deterministic fallback while image is still loading.
        ctx.fillStyle = bg.image.tint ?? "#000"
        ctx.fillRect(0, 0, width, height)
        break
      }

      ctx.save()

      // Setting a filter a canvas doesn't have would make it look as if it did.
      const own = "filter" in ctx
      const filter = imageFilter(
        bg.image.blur,
        bg.image.brightness,
        adjust,
        own ? pixelsPerUnit(ctx) : 1,
        filterOf(theme),
      )
      const at = placePicture(
        img.naturalWidth,
        img.naturalHeight,
        width,
        height,
        bg.image.fit,
        focusOf(theme),
      )

      if (filter && own) ctx.filter = filter
      if (!filter || own || !drawFiltered(ctx, img, bg.image.url, at, filter))
        ctx.drawImage(img, at.x, at.y, at.w, at.h)
      ctx.restore()

      if (bg.image.tint) {
        ctx.fillStyle = bg.image.tint
        ctx.fillRect(0, 0, width, height)
      }
      drawAdjustFills(ctx, adjust, width, height)
      break
    }

    case "transparent":
      ctx.clearRect(0, 0, width, height)
      break
    case "video":
      // Video plays in a DOM <video> sibling behind the canvas (see
      // ThemeVideoBackground). Clear so it shows through. Darken, vignette
      // and warmth draw over it here; its filters are set on the element.
      ctx.clearRect(0, 0, width, height)
      drawAdjustFills(ctx, adjust, width, height)
      break
  }
}
