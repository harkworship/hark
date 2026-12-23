/**
 * What the Theme Studio does to the draft: one undo step per change, the look
 * on trial, saving, the brand kit and the readability check. Components call
 * these instead of the store, so every change lands in the history.
 */
import type {
  BroadcastTheme,
  SongChorusStyle,
  SongLayoutId,
  ThemeSongDesign,
  ThemeBackgroundAdjust,
  ThemeBackgroundFilter,
  ThemeBackgroundFocus,
  ThemeImageOverlay,
  ThemeLabel,
  ThemeLayerState,
  ThemeTextEffect,
} from "@/types/broadcast"
import type { Song } from "@/types"
import type { SlideGradient } from "@/types/presentation"
import type { TransitionSpec } from "@/types/transition"
import { useBroadcastStore } from "@/stores"
import { saveBroadcastThemes } from "@/stores/broadcast-store"
import { notify } from "@/engine/notify"
import { useSettingsStore } from "@/stores/settings-store"
import { brandKit, isKitEmpty, useBrandStore } from "@/stores/brand-store"
import { NO_ADJUST } from "@/lib/background-adjust"
import { gradientCss } from "@/lib/slide-style"
import {
  animatePresenceMode,
  FOREGROUND_DELAY_RATIO,
  reduceMotionSpec,
  resolveTransition,
  transitionDurationSeconds,
} from "@/lib/transition"
import { measureReadability } from "@/lib/readability"
import { collectThemeImageUrls, dropUnusedImages, ensureThemeImages } from "@/lib/theme-images"
import { pickThemeBackgroundImage, pickThemeBackgroundVideo } from "@/lib/theme-designer-files"
import { songDesignOf, type SongLetterCase } from "@/lib/song-style"
import { documentColours } from "../colour"
import type { ColourStep } from "../colour-picker"
import { applyLook, applySongLook, type Look } from "./looks"
import { chorusOnShow, previewSize, sampleOf, themeUi } from "./studio-ui"
import { firstSlide, hymnSlides, SAMPLE_HYMN } from "./hymn"
import { createSave } from "../theme-session"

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

/** What the stage canvas draws: a hovered look, else the look on trial, else the draft. */
export function onStage(): BroadcastTheme | null {
  return themeUi.get().hover?.theme ?? shown()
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

/**
 * A history step's look with the current draft's identity. Saving a built-in
 * makes a copy with a new id, and a rename changes the name. Undo and redo
 * change the look only, so they never undo either.
 */
function restoreLook(look: BroadcastTheme, d: BroadcastTheme): BroadcastTheme {
  const same =
    look.id === d.id &&
    look.name === d.name &&
    look.builtin === d.builtin &&
    look.createdAt === d.createdAt
  // The same object when nothing changes, so undoing back to the save is clean.
  return same
    ? look
    : { ...look, id: d.id, name: d.name, builtin: d.builtin, createdAt: d.createdAt }
}

export function undo(): void {
  // During a trial, undo only ends it. The draft under it stays as it is.
  if (themeUi.get().trial) return leaveLook()
  const { past, future } = themeUi.get()
  const d = draft()
  const prev = past.at(-1)
  if (!d || !prev) return
  themeUi.set({ past: past.slice(0, -1), future: [d, ...future], brandApplied: false })
  bs().replaceDraft(restoreLook(prev, d))
}

export function redo(): void {
  leaveLook()
  const { past, future } = themeUi.get()
  const d = draft()
  const next = future[0]
  if (!d || !next) return
  themeUi.set({ past: [...past, d], future: future.slice(1), brandApplied: false })
  bs().replaceDraft(restoreLook(next, d))
}

/**
 * Take an undo step for a drag, and a way to take it back. Esc on a drag puts
 * the draft, the steps and the redo steps back as they were.
 */
export function stepForDrag(): () => void {
  const d = draft()
  const { past, future, brandApplied } = themeUi.get()
  step()
  return () => {
    themeUi.set({ past, future, brandApplied })
    if (d) bs().replaceDraft(d)
  }
}

// Field helpers

export type TextRole = "verse" | "reference"

/** The verse text and its effect: what the text tools work on. */
export interface Words {
  verseText: BroadcastTheme["verseText"]
  textEffect: ThemeTextEffect | null
}

/**
 * True when the text tools edit the chorus style: the Song designer shows a
 * chorus and choruses are styled apart from verses.
 */
export function editsChorus(t: BroadcastTheme | null = draft()): boolean {
  return chorusOnShow(themeUi.get()) && !!t?.song?.chorus
}

/** The words the text tools see: the chorus style on a chorus styled apart. */
export function wordsOf(t: BroadcastTheme, chorus = editsChorus(t)): Words {
  const c = chorus ? t.song?.chorus : null
  if (c) return { verseText: c.text, textEffect: c.effect }
  return { verseText: t.verseText, textEffect: t.textEffect ?? null }
}

/** Change the words, landing on the chorus style when that is what the tools edit. */
export function editWords(
  recipe: (w: Words, t: BroadcastTheme) => Partial<Words>,
  record = true,
): void {
  const chorus = editsChorus()
  edit((t) => {
    const c = chorus ? t.song?.chorus : null
    if (!c) return { ...t, ...recipe(wordsOf(t, false), t) }
    const w = { verseText: c.text, textEffect: c.effect, ...recipe(wordsOf(t, true), t) }
    return {
      ...t,
      song: { ...songDesignOf(t), chorus: { ...c, text: w.verseText, effect: w.textEffect } },
    }
  }, record)
}

export function setVerse(patch: Partial<BroadcastTheme["verseText"]>, record = true): void {
  editWords((w) => ({ verseText: { ...w.verseText, ...patch } }), record)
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

/** The undo step the colour drag going on took, if one is. */
let colourDrag: unknown = null

/**
 * A change handler for ColourPicker or GradientEditor that takes one undo
 * step per drag, not one per pointer move. A drag's end only closes its
 * step: its value is already on show.
 */
export function colourEdit<T = string>(apply: (value: T) => void) {
  return (value: T, final: ColourStep) => {
    // A move after an undo took the drag's step starts a new one.
    const open = !!colourDrag && themeUi.get().past.at(-1) === colourDrag
    if (final === "end" || final === "once") colourDrag = null
    if (final === "end") return
    if (final === "once" || final === "start" || !open) step()
    if (final !== "once") colourDrag = themeUi.get().past.at(-1) ?? null
    apply(value)
  }
}

/** The theme each pick still going on is for. A save can move it to a copy with a new id. */
const picks = new Set<{ theme: string | null }>()

/** A save gave the open theme a new id, or a failed one gave the old id back. */
function followPicks(from: string | null, to: string | null) {
  for (const pick of picks) if (pick.theme === from) pick.theme = to
}

/**
 * The theme was left: for another one, for another kind of theme, or because
 * the editor closed. What was picked in it no longer lands by itself, even
 * when the same theme opens again. It can be on air, where each edit shows.
 */
export function dropPicks(): void {
  for (const pick of picks) pick.theme = "closed"
}

/**
 * Pick a file for the theme that is open. A long video takes a while to copy,
 * and by then another theme can be open, even the one on air. The file must
 * not land on that one, so it is held back and `late` says where it went.
 */
async function forOpenTheme(
  pick: () => Promise<string | null>,
  late: { title: string; detail: string },
): Promise<string | null> {
  const going = { theme: bs().editingThemeId }
  picks.add(going)
  const src = await pick().finally(() => picks.delete(going))
  if (!src || bs().editingThemeId === going.theme) return src
  notify.info(late.title, { id: "background-pick", detail: late.detail })
  return null
}

type Background = BroadcastTheme["background"]

/** Whether both show the same colour, gradient, photo or video, whatever is done to it. */
function sameBackdrop(a: Background | undefined, b: Background | undefined): boolean {
  return (
    a?.type === b?.type &&
    a?.color === b?.color &&
    a?.gradient === b?.gradient &&
    a?.image?.url === b?.image?.url &&
    a?.video?.path === b?.video?.path
  )
}

/** The uploads still going on, oldest first, each with the files older ones put up meanwhile. */
const uploading: { landed: string[] }[] = []

/** Take an upload that ended out of the list, and return the ones asked for after it. */
function endUpload(going: (typeof uploading)[number]) {
  const at = uploading.indexOf(going)
  uploading.splice(at, 1)
  return uploading.slice(at)
}

/** The photo or video a background shows. */
function fileOf(b: Background | undefined): string | undefined {
  return b?.type === "video" ? b.video?.path : b?.type === "image" ? b.image?.url : undefined
}

/**
 * Pick a file for the background, and keep it in this session's uploads,
 * whichever theme is open by then. A background chosen while it copied is
 * newer, and can be on air, so it stays. A file asked for before this one and
 * ready first is older, so it gives way.
 */
async function pickUpload(kind: "image" | "video"): Promise<string | null> {
  const title = `Your ${kind === "video" ? "video" : "photo"} is ready`
  const before = draft()?.background
  const going = { landed: [] as string[] }
  uploading.push(going)
  let newer: typeof uploading = []
  const src = await forOpenTheme(
    async () => {
      const src = await (kind === "video" ? pickThemeBackgroundVideo : pickThemeBackgroundImage)()
      if (src) {
        const { uploads } = themeUi.get()
        themeUi.set({ uploads: [{ kind, src }, ...uploads].slice(0, 24) })
      }
      return src
    },
    {
      title,
      detail:
        "You left the theme before it was. Find it in Background, under Your photos and videos.",
    },
  ).finally(() => (newer = endUpload(going)))
  if (!src) return null
  const now = draft()?.background
  if (sameBackdrop(before, now) || going.landed.includes(fileOf(now) ?? "")) {
    for (const upload of newer) upload.landed.push(src)
    return src
  }
  notify.info(title, {
    id: "background-pick",
    detail:
      "You chose another background since. Find this one in Background, under Your photos and videos.",
  })
  return null
}

/** Pick a photo from disk for the open theme. */
export const pickPhoto = () => pickUpload("image")

/** Pick a video from disk for the open theme, and copy it into Hark. */
export const pickVideo = () => pickUpload("video")

/** Pick a logo from disk for the open theme. */
export function pickLogo(): Promise<string | null> {
  return forOpenTheme(pickThemeBackgroundImage, {
    title: "The logo wasn't added",
    detail: "You left the theme before it was ready. Open the theme and add the logo again.",
  })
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

/** Put a filter preset on the photo or video. "none" takes it off. */
export function setFilter(filter: ThemeBackgroundFilter | null, record = true): void {
  setBackground({ filter: filter && filter.type !== "none" ? filter : null }, record)
}

/** Where the photo sits in the frame. Null centres it. */
export function setFocus(focus: ThemeBackgroundFocus | null): void {
  const f = focus && { x: clamp01(focus.x), y: clamp01(focus.y) }
  setBackground({ focus: f && f.x === 0.5 && f.y === 0.5 ? null : f })
}

function clamp01(n: number): number {
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000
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
}

export function setLabel(patch: Partial<ThemeLabel>, record = true): void {
  edit((t) => (t.label ? { ...t, label: { ...t.label, ...patch } } : t), record)
}

export function removeLabel(): void {
  edit((t) => ({ ...t, label: null }))
  if (themeUi.get().sel === "label") themeUi.set({ sel: null })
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

/** The draft wearing a look. A song look keeps the layout, which the Layouts tab sets. */
export function wearLook(d: BroadcastTheme, look: BroadcastTheme): BroadcastTheme {
  return themeUi.get().mode === "song" ? applySongLook(d, look) : applyLook(d, look)
}

/** Try a look on the canvas only. The draft and the live output stay as they are. */
export function tryLook(look: Look): void {
  const d = draft()
  if (!d) return
  cancelHover()
  themeUi.set({
    trial: { id: look.id, name: look.name, theme: wearLook(d, look.source) },
    hover: null,
  })
}

/** How long the pointer or focus rests on a look before the stage shows it. */
export const HOVER_DELAY_MS = 250

let hoverTimer: ReturnType<typeof setTimeout> | null = null

function cancelHover() {
  if (hoverTimer) clearTimeout(hoverTimer)
  hoverTimer = null
}

/** Show a look on the stage after a short rest. No bar, and the draft stays as it is. */
export function hoverLook(look: Look): void {
  hoverWith(look.id, (d) => wearLook(d, look.source))
}

/** Show the draft with a change on the stage after a short rest, without making it. */
export function hoverWith(id: string, make: (d: BroadcastTheme) => BroadcastTheme): void {
  cancelHover()
  hoverTimer = setTimeout(() => {
    hoverTimer = null
    const d = draft()
    if (d) themeUi.set({ hover: { id, theme: make(d) } })
  }, HOVER_DELAY_MS)
}

/** Stop showing a hovered look. With an id, only that look. */
export function unhoverLook(id?: string): void {
  cancelHover()
  const h = themeUi.get().hover
  if (h && (id === undefined || h.id === id)) themeUi.set({ hover: null })
}

/** Keep the look on trial as one undo step. */
export function keepLook(): void {
  const trial = themeUi.get().trial
  if (!trial) return
  themeUi.set({ trial: null })
  edit((t) => wearLook(t, trial.theme))
}

export function leaveLook(): void {
  if (themeUi.get().trial) themeUi.set({ trial: null })
}

// Play transition

/** Time after the transition before the stage goes back to the editor. */
const PLAY_HOLD_MS = 700

let playTimer: ReturnType<typeof setTimeout> | null = null
let playRuns = 0

function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
}

/** The transition this theme airs with, the same way the output resolves it. */
export function playSpec(t: BroadcastTheme): TransitionSpec {
  return resolveTransition({
    theme: t.transition,
    global: useSettingsStore.getState().defaultTransition,
  })
}

/**
 * How long a run lasts: the background, the words that start a little later,
 * any line by line reveal, then a short hold. A fade waits for black to leave
 * before the theme comes in, so it takes twice as long.
 */
export function playLength(t: BroadcastTheme, reduced = reducedMotion()): number {
  const spec = reduced ? reduceMotionSpec(playSpec(t)) : playSpec(t)
  const s = transitionDurationSeconds(spec)
  const legs = animatePresenceMode(spec) === "wait" ? 2 : 1
  const late = reduced ? 0 : s * FOREGROUND_DELAY_RATIO
  const reveal =
    !reduced && (t.textReveal?.unit ?? "none") !== "none" ? (t.textReveal?.durationMs ?? 0) : 0
  return Math.round((s * legs + late) * 1000 + reveal + PLAY_HOLD_MS)
}

/** Run the theme's transition on the stage, from black to the sample on show. */
export function playTransition(): void {
  const t = onStage()
  if (!t) return
  stopPlay()
  const verse = sampleOf(themeUi.get())
  if (!verse) return
  playRuns += 1
  themeUi.set({ play: { id: playRuns, theme: t, verse, on: false } })
}

/** The stage calls this once the black frame is on screen, so the change animates. */
export function startPlay(): void {
  const run = themeUi.get().play
  if (!run || run.on) return
  themeUi.set({ play: { ...run, on: true } })
  playTimer = setTimeout(stopPlay, playLength(run.theme))
}

export function stopPlay(): void {
  if (playTimer) clearTimeout(playTimer)
  playTimer = null
  if (themeUi.get().play) themeUi.set({ play: null })
}

// Saving

/** Unsaved when the draft is not the copy that was opened or last saved. */
export function isDirty(): boolean {
  const d = draft()
  return !!d && d !== themeUi.get().savedDraft
}

/** Run `go` now, or once the leave question is answered when there are unsaved changes. */
export function askToLeave(go: () => void): void {
  if (isDirty()) themeUi.set({ confirm: "leave", afterLeave: go })
  else go()
}

/**
 * Open a saved theme in the studio. Its defaults stay as they are. The
 * history starts again, since its steps belong to the theme left behind.
 */
export function openTheme(id: string): void {
  dropPicks()
  leaveLook()
  unhoverLook()
  stopPlay()
  bs().startEditing(id)
  themeUi.set({
    savedDraft: draft(),
    past: [],
    future: [],
    sel: null,
    panel: null,
    compare: false,
    movePhoto: false,
    brandApplied: false,
  })
  // An unsaved draft may have been on the output. Put the saved theme back.
  void bs().syncProgramToOutput()
}

/** A free name for a new theme: "New theme", then "New theme 2" and on. */
function newThemeName(themes: readonly BroadcastTheme[]): string {
  const taken = new Set(themes.map((t) => t.name))
  let name = "New theme"
  for (let n = 2; taken.has(name); n++) name = `New theme ${n}`
  return name
}

/**
 * Save a copy of the look on show as a new theme of your own, and open it.
 * The copy takes the draft as it is now, unsaved changes and all.
 */
export function newTheme(): void {
  const look = draft()
  if (!look) return
  leaveLook()
  askToLeave(() => {
    const now = Date.now()
    const theme: BroadcastTheme = {
      ...look,
      id: crypto.randomUUID(),
      name: newThemeName(bs().themes),
      builtin: false,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    }
    bs().saveTheme(theme)
    openTheme(theme.id)
  })
}

/**
 * Delete one of your themes. A default it held goes back to the first
 * built-in theme. The theme open here has no tile, so it is never this one.
 */
export function deleteTheme(id: string): void {
  themeUi.set({ deleting: null })
  bs().deleteTheme(id)
}

/**
 * Save the draft through the store and write it to disk. A look on trial is
 * never saved. Like the Save button, it does nothing when there is nothing new
 * to save. The draft counts as saved only once the write lands. When the write
 * fails, the changes stay unsaved and the top bar says so.
 */
export const save = createSave({
  ready: () => !themeUi.get().trial && !!draft(),
  isDirty,
  write: () => write(),
})

async function write(): Promise<boolean> {
  const { themes, scriptureThemeId, songThemeId, editingThemeId, draftTheme: unsaved } = bs()
  bs().saveDraft()
  const saved = draft()
  // A built-in saves as a copy with a new id, so this is the id that was saved.
  const assigned = bs().editingThemeId
  const isCopy = assigned !== editingThemeId
  if (isCopy) followPicks(editingThemeId, assigned)
  const before = themes.find((t) => t.id === assigned)
  themeUi.set({ saving: "saving" })
  try {
    await saveBroadcastThemes()
  } catch (e) {
    // The store took the save before the disk did. Put back only what this
    // save changed, so a theme deleted or added while the write was out stays
    // that way. The draft goes back only if this theme is still the one open.
    useBroadcastStore.setState((s) => {
      const open = s.editingThemeId === assigned
      return {
        themes: before
          ? s.themes.map((t) => (t.id === assigned ? before : t))
          : s.themes.filter((t) => t.id !== assigned),
        scriptureThemeId:
          isCopy && s.scriptureThemeId === assigned ? scriptureThemeId : s.scriptureThemeId,
        songThemeId: isCopy && s.songThemeId === assigned ? songThemeId : s.songThemeId,
        ...(open && {
          editingThemeId,
          draftTheme:
            s.draftTheme === saved
              ? unsaved
              : s.draftTheme && unsaved
                ? { ...s.draftTheme, id: unsaved.id, builtin: unsaved.builtin }
                : s.draftTheme,
        }),
      }
    })
    if (isCopy) followPicks(assigned, editingThemeId)
    themeUi.set({ saving: "failed" })
    notify.error("Theme not saved", {
      id: "theme-save",
      detail: `Hark could not write it to disk. Your changes are still here. ${String(e)}`,
    })
    return false
  }
  // A theme opened while the write was out has its own saved state.
  if (bs().editingThemeId !== assigned) {
    themeUi.set({ saving: null })
    return true
  }
  themeUi.set({ saving: null, savedDraft: saved })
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
export const readCache = new Map<string, HTMLImageElement>()

/** Forget readability photos that no saved theme uses. */
export function trimReadCache(themes: readonly BroadcastTheme[]): void {
  dropUnusedImages(readCache, themes)
}

/** Measure every sample against the theme on show. */
export function measureAll(): void {
  const t = shown()
  if (!t) return
  const { samples } = themeUi.get()
  // The check draws the theme without its video, so a verdict would be about
  // black, not the video. Say it was not checked instead.
  if (t.background.type === "video") {
    themeUi.set({ readability: samples.map(() => null), readSkipped: true })
    return
  }
  const ready = ensureThemeImages(t, readCache, () => scheduleMeasure())
  // An image still loading would read as black and pass. Wait for it. One that
  // failed is done: the output draws the fallback, so measure that.
  if (!ready && collectThemeImageUrls(t).some((u) => !readCache.get(u)?.complete)) return
  themeUi.set({
    readability: samples.map((s) => measureReadability(t, s.verse, readCache)),
    readSkipped: false,
  })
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

let rebuildTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Split the hymn again once edits settle. A bigger size or a smaller box can
 * make a section too long to read on one slide, and measuring every section
 * on each step of a drag would slow it.
 */
export function scheduleRebuild(delay = 120): void {
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = setTimeout(rebuildHymn, delay)
}

export function cancelRebuild(): void {
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = null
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

// Songs

/** Change the song look. Themes saved before the Song designer start from the defaults. */
export function setSong(patch: Partial<ThemeSongDesign>, record = true): void {
  edit((t) => ({ ...t, song: { ...songDesignOf(t), ...patch } }), record)
}

/**
 * Place the words with a layout. With choruses kept apart, only verses move.
 * The layout sets where the words sit, so a moved block and a forced
 * alignment go back to the layout's own.
 */
export function setSongLayout(layout: SongLayoutId): void {
  edit((t) => withSongLayout(t, layout))
}

export function withSongLayout(t: BroadcastTheme, layout: SongLayoutId): BroadcastTheme {
  const d = songDesignOf(t)
  const chorus = d.chorus && {
    ...d.chorus,
    text: { ...d.chorus.text, horizontalAlign: undefined },
  }
  return {
    ...t,
    song: { ...d, layout, chorus, ownArea: undefined },
    layout: { ...t.layout, anchor: "center", offsetX: 0, offsetY: 0 },
    verseText: { ...t.verseText, horizontalAlign: undefined },
  }
}

/** On: choruses follow the verse layout. Off: choruses stay on the layout they have now. */
export function setIncludeChoruses(on: boolean): void {
  edit((t) => {
    const d = songDesignOf(t)
    return { ...t, song: { ...d, chorusLayout: on ? null : (d.chorusLayout ?? d.layout) } }
  })
}

/** A chorus style that starts as a copy of the verse style. */
function chorusFrom(t: BroadcastTheme): SongChorusStyle {
  return {
    text: { ...t.verseText },
    effect: t.textEffect ? { ...t.textEffect } : null,
    darkness: null,
  }
}

/** On: choruses look like verses. Off: the chorus gets its own style, starting from the verses. */
export function setSameAsVerses(same: boolean): void {
  edit((t) => ({ ...t, song: { ...songDesignOf(t), chorus: same ? null : chorusFrom(t) } }))
}

/** Put the chorus style back to a copy of the verses, still styled apart. */
export function resetChorus(): void {
  setSameAsVerses(false)
}

export function setChorus(patch: Partial<SongChorusStyle>, record = true): void {
  edit((t) => {
    const d = songDesignOf(t)
    return { ...t, song: { ...d, chorus: { ...(d.chorus ?? chorusFrom(t)), ...patch } } }
  }, record)
}

export type SongPart = "verses" | "chorus" | "title"

/** As written, CAPITALS or Title Case, for the verses, the chorus or the title. */
export function setLetterCase(part: SongPart, letterCase: SongLetterCase): void {
  if (part === "title") {
    setReference({ textTransform: letterCase, uppercase: false })
  } else if (part === "chorus") {
    edit((t) => {
      const d = songDesignOf(t)
      const c = d.chorus ?? chorusFrom(t)
      return {
        ...t,
        song: { ...d, chorus: { ...c, text: { ...c.text, textTransform: letterCase } } },
      }
    })
  } else {
    edit((t) => ({ ...t, verseText: { ...t.verseText, textTransform: letterCase } }))
  }
}

/** Show a slide of the hymn on the stage. */
export function showSlide(index: number): void {
  const { samples } = themeUi.get()
  if (index < 0 || index >= samples.length) return
  themeUi.set({ sample: index })
}

/** Step to the next or previous slide, wrapping round. */
export function stepSlide(dir: 1 | -1): void {
  const { samples, sample } = themeUi.get()
  if (!samples.length) return
  themeUi.set({ sample: (sample + dir + samples.length) % samples.length })
}

/** Show the first verse, or the first chorus. False when the hymn has none. */
export function showPart(chorus: boolean): boolean {
  const i = firstSlide(themeUi.get().samples, chorus)
  if (i < 0) return false
  themeUi.set({ sample: i })
  return true
}

/** Show a hymn's slides on the stage. Without a song, the built-in sample. */
export function showHymn(song: Song | null): void {
  const sample = !song || !song.sections.length
  const s = sample ? SAMPLE_HYMN : song
  const samples = hymnSlides(s, sample, draft(), previewSize())
  themeUi.set({
    samples,
    hymn: { title: s.title, number: s.number, sample, song: s },
    // The first verse, not the title slide: that is what most edits are for.
    sample: Math.max(0, firstSlide(samples, false)),
    readability: samples.map(() => null),
    fit: null,
  })
  scheduleMeasure(0)
}

/**
 * Build the hymn's slides again after the slide settings, the size or the
 * screen changed. The stage stays on the same section, or the title slide
 * when it was on that. Slides that come out the same are kept.
 */
export function rebuildHymn(): void {
  cancelRebuild()
  const { hymn, samples, sample } = themeUi.get()
  if (!hymn) return
  const next = hymnSlides(hymn.song, hymn.sample, draft(), previewSize())
  if (next.length === samples.length && next.every((s, i) => s.id === samples[i]!.id)) return
  const was = samples[sample]
  const same = next.findIndex((s) => s.id === was?.id)
  const section = next.findIndex((s) => s.section === was?.section)
  themeUi.set({
    samples: next,
    sample: Math.max(0, same >= 0 ? same : section),
    readability: next.map(() => null),
  })
}
