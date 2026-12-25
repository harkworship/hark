/** The background of a theme: gradient, photo, video and their filters. */
import type {
  BroadcastTheme,
  ThemeBackgroundAdjust,
  ThemeBackgroundFilter,
  ThemeBackgroundFocus,
} from "@/types/broadcast"
import type { SlideGradient } from "@/types/presentation"
import { gradientCss } from "@/lib/slide-style"
import { NO_ADJUST } from "@/lib/background-adjust"
import { documentColours } from "../../colour"
import { useBrandStore } from "@/stores/brand-store"
import { edit, clamp01, draft } from "./edit"

export function setBackground(patch: Partial<BroadcastTheme["background"]>, record = true): void {
  edit((t) => ({ ...t, background: { ...t.background, ...patch } }), record)
}

type ThemeGradient = NonNullable<BroadcastTheme["background"]["gradient"]>

/*
 * The canvas that draws a theme turns a gradient's angle from the right,
 * clockwise. The gradient editor and CSS turn it from the top, so a theme's 0
 * is the editor's 90.
 */

/** A theme's gradient as the gradient editor and CSS read it. */
export function editorGradient(g: ThemeGradient): SlideGradient {
  // Themes saved from the editor hold -90 to 270, which comes back as 0 to 360,
  // so an angle set to 360 stays 360. Older themes can hold anything.
  const angle = g.angle + 90
  return {
    type: g.type,
    angle: angle < 0 || angle > 360 ? ((angle % 360) + 360) % 360 : angle,
    stops: g.stops,
  }
}

/** A gradient from the editor, in the theme's terms. */
export function themeGradient(g: SlideGradient): ThemeGradient {
  return { type: g.type, angle: g.angle - 90, stops: g.stops }
}

/** CSS that draws a gradient, in the editor's terms, the way the theme canvas does. */
export function themeGradientCss(g: SlideGradient): string {
  if (g.type !== "radial") return gradientCss(g)
  // The canvas draws a centred circle as wide as the slide's longer side.
  const stops = g.stops.map((s) => `${s.color} ${s.position}%`).join(", ")
  return `radial-gradient(circle farthest-side, ${stops})`
}

/** Use a gradient, in the editor's terms, as the background. */
export function setBackgroundGradient(g: SlideGradient, record = true): void {
  setBackground(
    { type: "gradient", gradient: themeGradient(g), color: g.stops[g.stops.length - 1]!.color },
    record,
  )
}

export function setAdjust(patch: Partial<ThemeBackgroundAdjust>, record = true): void {
  edit(
    (t) => ({
      ...t,
      background: { ...t.background, adjust: { ...NO_ADJUST, ...t.background.adjust, ...patch } },
    }),
    record,
  )
}

export function setLayout(patch: Partial<BroadcastTheme["layout"]>, record = true): void {
  edit((t) => ({ ...t, layout: { ...t.layout, ...patch } }), record)
}

// Colours and photos

/** Colours already in the theme and the brand kit, for the picker's first row. */
export function themeColours(t: BroadcastTheme | null): string[] {
  if (!t) return []
  return documentColours([
    ...useBrandStore.getState().colours,
    t.verseText.color,
    t.reference.color,
    t.verseNumbers.color,
    t.background.color,
    t.textBox.color,
    ...(t.background.gradient?.stops.map((s) => s.color) ?? []),
  ])
}

export type Background = BroadcastTheme["background"]

/** Whether both show the same colour, gradient, photo or video, whatever is done to it. */
export function sameBackdrop(a: Background | undefined, b: Background | undefined): boolean {
  return (
    a?.type === b?.type &&
    a?.color === b?.color &&
    a?.gradient === b?.gradient &&
    a?.image?.url === b?.image?.url &&
    a?.video?.path === b?.video?.path
  )
}

/** Use a photo as the background, keeping its fit, filter and adjustments. A new photo starts centred. */
export function setPhoto(url: string) {
  edit((t) => ({
    ...t,
    background: {
      ...t.background,
      type: "image",
      focus: null,
      image: t.background.image
        ? { ...t.background.image, url }
        : { url, fit: "cover", blur: 0, brightness: 100, tint: null },
    },
  }))
}

/** Take the photo or video off, with everything done to it. The colour behind it stays. */
export function removePicture(): void {
  const type = draft()?.background.type
  if (type !== "image" && type !== "video") return
  setBackground({ type: "solid", [type]: null, adjust: null, filter: null, focus: null })
}

/** Put a filter preset on the photo or video. "none" takes it off. */
export function setFilter(filter: ThemeBackgroundFilter | null, record = true): void {
  setBackground({ filter: filter && filter.type !== "none" ? filter : null }, record)
}

/** Where the photo sits in the frame. Null centres it. */
export function setFocus(focus: ThemeBackgroundFocus | null): void {
  const f = focus && { x: clamp01(focus.x), y: clamp01(focus.y) }
  setBackground({ focus: f && f.x === 0.5 && f.y === 0.5 ? null : f })
}

/** Darken the photo one notch, for the Hard to read banner. */
export function darkenPhoto(): void {
  const t = draft()
  if (!t) return
  const now = t.background.adjust?.darken ?? 0
  setAdjust({ darken: Math.min(90, now + 20) })
}

/** What the tools call the picture behind the words. */
export function pictureWord(t: BroadcastTheme | null): "photo" | "video" {
  return t?.background.type === "video" ? "video" : "photo"
}

/** A photo or video sits behind the words, so Darken photo can help. */
export function hasPicture(t: BroadcastTheme | null): boolean {
  return t?.background.type === "image" || t?.background.type === "video"
}
