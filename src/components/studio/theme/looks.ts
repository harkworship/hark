/**
 * Looks: whole visual styles the operator can try on the theme. A look sets
 * the background, the shade, both text roles, the verse numbers, the layout
 * and the text effect. It keeps the theme's name, logo, layers and transition.
 */
import type { BroadcastTheme } from "@/types/broadcast"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { makeEffect } from "@/lib/text-effects"
import { songDesignOf } from "@/lib/song-style"

export type LookFeel = "calm" | "bold" | "classic"

export interface Look {
  id: string
  name: string
  /** The second caption line, such as "Dark, soft serif". */
  feel: string
  tags: LookFeel[]
  /** A theme carrying the look's visual fields. */
  source: BroadcastTheme
  /** True for the operator's own saved themes. */
  own?: boolean
}

const SERIF = "Source Serif 4 Variable"
const SANS = "Inter Variable"
const GEIST = "Geist Variable"
const CONDENSED = "Barlow Condensed"

const base = BUILTIN_THEMES[0]!

function preset(id: string, name: string, patch: Partial<BroadcastTheme>): BroadcastTheme {
  return { ...base, id: `look-${id}`, name, builtin: true, ...patch }
}

const EVENING = preset("evening", "Evening", {
  background: {
    type: "gradient",
    color: "#14110f",
    gradient: {
      type: "linear",
      angle: 180,
      stops: [
        { color: "#2a211b", position: 0 },
        { color: "#0e0b09", position: 100 },
      ],
    },
    image: null,
  },
  verseText: { ...base.verseText, fontFamily: SERIF, fontWeight: 400, color: "#f6efe6" },
  reference: { ...base.reference, fontFamily: SERIF, fontWeight: 600, color: "#d9b38c" },
  verseNumbers: { ...base.verseNumbers, color: "#d9b38c" },
  textEffect: makeEffect("shadow"),
})

const PARCHMENT = preset("parchment", "Parchment", {
  background: {
    type: "gradient",
    color: "#efe6d2",
    gradient: {
      type: "radial",
      angle: 0,
      stops: [
        { color: "#f6efdf", position: 0 },
        { color: "#e2d3b4", position: 100 },
      ],
    },
    image: null,
  },
  verseText: { ...base.verseText, fontFamily: SERIF, fontWeight: 400, color: "#2b2118" },
  reference: { ...base.reference, fontFamily: SERIF, fontWeight: 600, color: "#7a4e2a" },
  verseNumbers: { ...base.verseNumbers, color: "#7a4e2a" },
  textEffect: null,
})

const BOLD_SANS = preset("bold-sans", "Bold sans", {
  background: { type: "solid", color: "#000000", gradient: null, image: null },
  verseText: {
    ...base.verseText,
    fontFamily: CONDENSED,
    fontWeight: 600,
    color: "#ffffff",
    textTransform: "uppercase",
    lineHeight: 1.25,
    letterSpacing: 1,
  },
  reference: {
    ...base.reference,
    fontFamily: SANS,
    fontWeight: 600,
    color: "#ffffff",
    uppercase: true,
    letterSpacing: 4,
  },
  verseNumbers: { ...base.verseNumbers, color: "#bdbdbd" },
  textEffect: null,
})

const NIGHT_SKY = preset("night-sky", "Night sky", {
  background: {
    type: "gradient",
    color: "#0b1530",
    gradient: {
      type: "radial",
      angle: 0,
      stops: [
        { color: "#1d2f5e", position: 0 },
        { color: "#060b1a", position: 100 },
      ],
    },
    image: null,
  },
  verseText: { ...base.verseText, fontFamily: GEIST, fontWeight: 400, color: "#eef3ff" },
  reference: { ...base.reference, fontFamily: GEIST, fontWeight: 500, color: "#a9c1ff" },
  verseNumbers: { ...base.verseNumbers, color: "#a9c1ff" },
  textEffect: { ...makeEffect("glow"), color: "#7fa6ff", intensity: 45 },
})

const FEEL: Record<string, { feel: string; tags: LookFeel[] }> = {
  "builtin-classic-dark": { feel: "Deep blue, serif", tags: ["classic", "calm"] },
  "builtin-modern-light": { feel: "Light and clean", tags: ["calm"] },
  "builtin-broadcast-overlay": { feel: "Over the camera", tags: ["bold"] },
}

/** The looks Hark ships, built-in themes first. */
export const STOCK_LOOKS: Look[] = [
  {
    id: EVENING.id,
    name: "Evening",
    feel: "Dark, soft serif",
    tags: ["calm", "classic"],
    source: EVENING,
  },
  {
    id: PARCHMENT.id,
    name: "Parchment",
    feel: "Paper and ink",
    tags: ["classic"],
    source: PARCHMENT,
  },
  {
    id: BOLD_SANS.id,
    name: "Bold sans",
    feel: "Black and bold",
    tags: ["bold"],
    source: BOLD_SANS,
  },
  {
    id: NIGHT_SKY.id,
    name: "Night sky",
    feel: "Deep blue, soft glow",
    tags: ["calm"],
    source: NIGHT_SKY,
  },
  ...BUILTIN_THEMES.map((t) => ({
    id: t.id,
    name: t.name,
    feel: FEEL[t.id]?.feel ?? "Built in",
    tags: FEEL[t.id]?.tags ?? [],
    source: t,
  })),
]

/** The operator's saved themes as looks, leaving out the one being edited. */
export function ownLooks(themes: BroadcastTheme[], editingId: string | null): Look[] {
  return themes
    .filter((t) => !t.builtin && t.id !== editingId)
    .map((t) => ({ id: t.id, name: t.name, feel: "Your theme", tags: [], source: t, own: true }))
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

/** The draft wearing a look. Name, logo, layers, transition and size stay. */
export function applyLook(draft: BroadcastTheme, look: BroadcastTheme): BroadcastTheme {
  return {
    ...draft,
    background: clone(look.background),
    textBox: { ...look.textBox },
    verseText: clone(look.verseText),
    verseNumbers: { ...look.verseNumbers },
    reference: { ...look.reference },
    layout: clone(look.layout),
    textEffect: look.textEffect ? { ...look.textEffect } : null,
  }
}

/**
 * A song theme wearing a look. Placement stays with the Layouts tab, so the
 * theme keeps its layout and song layout. The chorus style comes with the
 * look: a look without one makes choruses look like verses again.
 */
export function applySongLook(draft: BroadcastTheme, look: BroadcastTheme): BroadcastTheme {
  const chorus = look.song?.chorus ?? null
  return {
    ...applyLook(draft, look),
    layout: clone(draft.layout),
    song: { ...songDesignOf(draft), chorus: chorus ? clone(chorus) : null },
  }
}

/**
 * The fields a look sets, as a string, for telling which look the draft
 * wears. A song look leaves the layout to the theme and brings its chorus
 * style. A scripture look sets the layout and leaves the chorus alone.
 */
export function lookKey(t: BroadcastTheme, song: boolean): string {
  return JSON.stringify([
    t.background,
    t.textBox,
    t.verseText,
    t.verseNumbers,
    t.reference,
    song ? null : t.layout,
    t.textEffect ?? null,
    song ? (t.song?.chorus ?? null) : null,
  ])
}

let last: { fields: unknown[]; key: string } = { fields: [], key: "" }

/**
 * `lookKey` for the draft. It is made again only when a field a look sets is
 * a new object, so a drag that moves the logo or the label costs a few
 * compares, not a string of the whole look.
 */
export function draftLookKey(t: BroadcastTheme, song: boolean): string {
  const fields = [
    song,
    t.background,
    t.textBox,
    t.verseText,
    t.verseNumbers,
    t.reference,
    song ? null : t.layout,
    t.textEffect,
    song ? t.song?.chorus : null,
  ]
  if (fields.some((f, i) => f !== last.fields[i])) last = { fields, key: lookKey(t, song) }
  return last.key
}
