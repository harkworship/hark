/**
 * What the Theme Studio does to the draft: one undo step per change, the look
 * on trial, saving, the brand kit and the readability check. Components call
 * these instead of the store, so every change lands in the history.
 */
import type {
  BroadcastTheme,
  ThemeBackgroundAdjust,
  ThemeImageOverlay,
  ThemeLayerState,
} from "@/types/broadcast"
import { useBroadcastStore } from "@/stores"
import { brandKit, isKitEmpty, useBrandStore } from "@/stores/brand-store"
import { NO_ADJUST } from "@/lib/background-adjust"
import { measureReadability } from "@/lib/readability"
import { ensureThemeImages } from "@/lib/theme-images"
import { pickThemeBackgroundImage } from "@/lib/theme-designer-files"
import { documentColours } from "../colour"
import { applyLook, type Look } from "./looks"
import { SAMPLES } from "./samples"
import { themeUi } from "./studio-ui"

const bs = () => useBroadcastStore.getState()

/** Undo keeps this many steps. */
const HISTORY_LIMIT = 100

/** The theme being edited. Null only before the studio has a draft. */
export function draft(): BroadcastTheme | null {
  return bs().draftTheme
}

/** The theme the canvas shows: the look on trial, or the draft. */
export function shown(): BroadcastTheme | null {
  return themeUi.get().trial?.theme ?? draft()
}

/** Take one undo step before a change. */
export function step(): void {
  const d = draft()
  if (!d) return
  const past = [...themeUi.get().past, d].slice(-HISTORY_LIMIT)
  themeUi.set({ past, future: [], brandApplied: false })
}

/**
 * Change the draft. With `record` it is its own undo step. Without it the
 * change joins the step a slider or drag took when it started.
 */
export function edit(recipe: (t: BroadcastTheme) => BroadcastTheme, record = true): void {
  const d = draft()
  if (!d) return
  // An edit ends a look on trial, so the canvas never hides the change.
  if (themeUi.get().trial) themeUi.set({ trial: null })
  if (record) step()
  bs().replaceDraft({ ...recipe(d), updatedAt: Date.now() })
}

export function undo(): void {
  const { past, future } = themeUi.get()
  const d = draft()
  const prev = past.at(-1)
  if (!d || !prev) return
  themeUi.set({ past: past.slice(0, -1), future: [d, ...future], brandApplied: false })
  bs().replaceDraft(prev)
}

export function redo(): void {
  const { past, future } = themeUi.get()
  const d = draft()
  const next = future[0]
  if (!d || !next) return
  themeUi.set({ past: [...past, d], future: future.slice(1), brandApplied: false })
  bs().replaceDraft(next)
}

// Field helpers

export type TextRole = "verse" | "reference"

export function setVerse(patch: Partial<BroadcastTheme["verseText"]>, record = true): void {
  edit((t) => ({ ...t, verseText: { ...t.verseText, ...patch } }), record)
}

export function setReference(patch: Partial<BroadcastTheme["reference"]>, record = true): void {
  edit((t) => ({ ...t, reference: { ...t.reference, ...patch } }), record)
}

/** Patch the fields both text roles share. */
export function setRole(
  role: TextRole,
  patch: Partial<BroadcastTheme["verseText"] & BroadcastTheme["reference"]>,
  record = true,
): void {
  if (role === "verse") setVerse(patch, record)
  else setReference(patch, record)
}

export function setBackground(patch: Partial<BroadcastTheme["background"]>, record = true): void {
  edit((t) => ({ ...t, background: { ...t.background, ...patch } }), record)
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

let colourDrag = false

/**
 * A colour change handler for ColourPicker that takes one undo step per
 * drag, not one per pointer move.
 */
export function colourEdit(apply: (hex: string) => void) {
  return (hex: string, final: boolean) => {
    if (!colourDrag) step()
    colourDrag = !final
    apply(hex)
  }
}

/** Pick a photo from disk, and keep it in this session's uploads. */
export async function pickPhoto(): Promise<string | null> {
  const src = await pickThemeBackgroundImage()
  if (src) {
    const { uploads } = themeUi.get()
    themeUi.set({ uploads: [{ kind: "image" as const, src }, ...uploads].slice(0, 24) })
  }
  return src
}

/** Use a photo as the background, keeping its fit and adjustments. */
export function setPhoto(url: string) {
  edit((t) => ({
    ...t,
    background: {
      ...t.background,
      type: "image",
      image: t.background.image
        ? { ...t.background.image, url }
        : { url, fit: "cover", blur: 0, brightness: 100, tint: null },
    },
  }))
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
  edit((t) => ({ ...t, overlays: (t.overlays ?? []).filter((o) => o.id !== id) }))
  if (themeUi.get().sel === id) themeUi.set({ sel: null })
}

// Looks

/** Try a look on the canvas only. The draft and the live output stay as they are. */
export function tryLook(look: Look): void {
  const d = draft()
  if (!d) return
  themeUi.set({ trial: { id: look.id, name: look.name, theme: applyLook(d, look.source) } })
}

/** Keep the look on trial as one undo step. */
export function keepLook(): void {
  const trial = themeUi.get().trial
  if (!trial) return
  themeUi.set({ trial: null })
  edit((t) => applyLook(t, trial.theme))
}

export function leaveLook(): void {
  if (themeUi.get().trial) themeUi.set({ trial: null })
}

// Saving

/** Unsaved when the draft is not the copy that was opened or last saved. */
export function isDirty(): boolean {
  const d = draft()
  return !!d && d !== themeUi.get().savedDraft
}

/** Save the draft through the store. A look on trial is never saved. */
export function save(): boolean {
  if (themeUi.get().trial || !draft()) return false
  bs().saveDraft()
  themeUi.set({ savedDraft: draft() })
  return true
}

// Brand

/** Put the brand kit's fonts, first colour and logo on the theme as one step. */
export function applyBrandKit(): boolean {
  const kit = brandKit()
  if (isKitEmpty(kit) || !draft()) return false
  edit((t) => {
    const next: BroadcastTheme = {
      ...t,
      verseText: { ...t.verseText, fontFamily: kit.fonts.verse ?? t.verseText.fontFamily },
      reference: {
        ...t.reference,
        fontFamily: kit.fonts.reference ?? t.reference.fontFamily,
        color: kit.colours[0] ?? t.reference.color,
      },
      verseNumbers: { ...t.verseNumbers, color: kit.colours[0] ?? t.verseNumbers.color },
    }
    return kit.logo ? withLogo(next, kit.logo) : next
  })
  themeUi.set({ brandApplied: true })
  return true
}

// Readability

/** Images the readability check has loaded, shared across measurements. */
const readCache = new Map<string, HTMLImageElement>()

/** Measure every sample against the theme on show. */
export function measureAll(): void {
  const t = shown()
  if (!t) return
  const ready = ensureThemeImages(t, readCache, () => scheduleMeasure())
  // An image still loading would read as black and pass. Wait for it.
  if (!ready) return
  themeUi.set({ readability: SAMPLES.map((s) => measureReadability(t, s.verse, readCache)) })
}

let measureTimer: ReturnType<typeof setTimeout> | null = null

/** Measure soon, once changes settle. */
export function scheduleMeasure(delay = 120): void {
  if (measureTimer) clearTimeout(measureTimer)
  measureTimer = setTimeout(() => {
    measureTimer = null
    measureAll()
  }, delay)
}

export function cancelMeasure(): void {
  if (measureTimer) clearTimeout(measureTimer)
  measureTimer = null
}

/** Darken the photo one notch, for the Hard to read banner. */
export function darkenPhoto(): void {
  const t = draft()
  if (!t) return
  const now = t.background.adjust?.darken ?? 0
  setAdjust({ darken: Math.min(90, now + 20) })
}

/** A photo or video sits behind the words, so Darken photo can help. */
export function hasPicture(t: BroadcastTheme | null): boolean {
  return t?.background.type === "image" || t?.background.type === "video"
}
