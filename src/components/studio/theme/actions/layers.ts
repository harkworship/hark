/** The label, the logo and the other layers of a theme. */
import type {
  ThemeLayerState,
  ThemeImageOverlay,
  BroadcastTheme,
  ThemeLabel,
} from "@/types/broadcast"
import { focusAdded, refocusIfLost } from "../focus"
import { themeUi } from "../studio-ui"
import { edit, draft } from "./edit"

export function setLayer(id: string, patch: ThemeLayerState): void {
  edit((t) => ({ ...t, layers: { ...t.layers, [id]: { ...t.layers?.[id], ...patch } } }))
}

export function updateOverlay(id: string, patch: Partial<ThemeImageOverlay>, record = true): void {
  edit(
    (t) => ({
      ...t,
      overlays: (t.overlays ?? []).map((o) => (o.id === id ? ({ ...o, ...patch } as typeof o) : o)),
    }),
    record,
  )
}

// Label

/** A new label sits at the top left, inside the screen edge guide. */
export function newLabel(t: BroadcastTheme): ThemeLabel {
  return {
    text: "Series title",
    fontFamily: t.reference.fontFamily,
    fontSize: 40,
    fontWeight: 600,
    color: t.reference.color,
    x: Math.round(t.resolution.width * 0.05) + 16,
    y: Math.round(t.resolution.height * 0.05) + 16,
  }
}

/** Adds the label, or picks it when the theme has one. */
export function addLabel(): void {
  if (!draft()?.label) edit((t) => ({ ...t, label: newLabel(t) }))
  themeUi.set({ sel: "label" })
  focusAdded()
}

export function setLabel(patch: Partial<ThemeLabel>, record = true): void {
  edit((t) => (t.label ? { ...t, label: { ...t.label, ...patch } } : t), record)
}

export function removeLabel(): void {
  edit((t) => ({ ...t, label: null }))
  if (themeUi.get().sel === "label") themeUi.set({ sel: null })
  // The label's toolbar goes with it.
  refocusIfLost()
}

// Logo

/** The logo overlay: the one marked as the logo, or else the first picture. */
export function logoOf(t: BroadcastTheme | null): ThemeImageOverlay | null {
  const pics = (t?.overlays ?? []).filter((o): o is ThemeImageOverlay => o.type === "image")
  return pics.find((o) => o.role === "logo") ?? pics[0] ?? null
}

/** Logo size on the 1920 x 1080 design, from the top right corner. */
const LOGO = { w: 220, h: 220, margin: 64 }

/** The theme with `src` as its logo, replacing the one already there. */
export function withLogo(t: BroadcastTheme, src: string): BroadcastTheme {
  const current = logoOf(t)
  if (current) {
    return {
      ...t,
      overlays: (t.overlays ?? []).map((o) =>
        o.id === current.id ? { ...current, src, role: "logo" as const } : o,
      ),
    }
  }
  const logo: ThemeImageOverlay = {
    id: crypto.randomUUID(),
    type: "image",
    role: "logo",
    src,
    fit: "contain",
    x: t.resolution.width - LOGO.w - LOGO.margin,
    y: LOGO.margin,
    w: LOGO.w,
    h: LOGO.h,
    rotation: 0,
    opacity: 1,
    layer: "front",
    zIndex: (t.overlays ?? []).length,
  }
  return { ...t, overlays: [...(t.overlays ?? []), logo] }
}

export function placeLogo(src: string): void {
  edit((t) => withLogo(t, src))
}

export function removeOverlay(id: string): void {
  const picked = themeUi.get().sel === "logo" && logoOf(draft())?.id === id
  edit((t) => ({ ...t, overlays: (t.overlays ?? []).filter((o) => o.id !== id) }))
  if (picked) themeUi.set({ sel: null })
  refocusIfLost()
}
