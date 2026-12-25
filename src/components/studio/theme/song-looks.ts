/**
 * Looks for hymn slides. A song look sets the background, the fonts, the
 * colours, the effect and how choruses look. Where the words sit stays with
 * the Layouts tab. Every look is drawn from colours and gradients, so none
 * needs a photo that isn't on the computer.
 */
import type { BroadcastTheme, SongChorusStyle, ThemeSongDesign } from "@/types/broadcast"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { defaultSongDesign } from "@/lib/song-style"
import { makeEffect } from "@/lib/text-effects"
import type { Look } from "./looks"

const SERIF = "Source Serif 4 Variable"
const SANS = "Inter Variable"
const GEIST = "Geist Variable"
const CONDENSED = "Barlow Condensed"
/** A hand-drawn face that ships in src/assets/fonts, under the OFL. */
const HAND = "Caveat"

const base = BUILTIN_THEMES[0]!

/** Song lyrics start smaller than scripture verses: four lines must fit. */
const LYRIC_SIZE = 64
const TITLE_SIZE = 44

function gradient(
  type: "linear" | "radial",
  angle: number,
  from: string,
  to: string,
): BroadcastTheme["background"] {
  return {
    type: "gradient",
    color: to,
    gradient: {
      type,
      angle,
      stops: [
        { color: from, position: 0 },
        { color: to, position: 100 },
      ],
    },
    image: null,
  }
}

/**
 * An evening sky from top to bottom: deep blue overhead, through dusk purple,
 * to burnt orange at the horizon. The orange stays dark enough for the white
 * words and the gold chorus, so the footer reads at the very bottom too.
 */
const SUNSET_SKY: BroadcastTheme["background"] = {
  type: "gradient",
  color: "#9c431b",
  gradient: {
    type: "linear",
    angle: 90,
    stops: [
      { color: "#0b1736", position: 0 },
      { color: "#2a2a5c", position: 50 },
      { color: "#7a3a5e", position: 78 },
      { color: "#9c431b", position: 100 },
    ],
  },
  image: null,
}

function solid(color: string): BroadcastTheme["background"] {
  return { type: "solid", color, gradient: null, image: null }
}

interface Spec {
  id: string
  name: string
  feel: string
  tags: Look["tags"]
  background: BroadcastTheme["background"]
  font: string
  weight: number
  colour: string
  titleFont: string
  titleColour: string
  effect?: BroadcastTheme["textEffect"]
  /** A chorus style, for looks whose choruses stand out. */
  chorus?: (verse: BroadcastTheme["verseText"]) => SongChorusStyle
  transform?: "uppercase"
}

function songLook(s: Spec): Look {
  const verseText: BroadcastTheme["verseText"] = {
    ...base.verseText,
    fontFamily: s.font,
    fontWeight: s.weight,
    fontSize: LYRIC_SIZE,
    color: s.colour,
    lineHeight: 1.3,
    textTransform: s.transform ?? "none",
    shadow: null,
    outline: null,
  }
  const song: ThemeSongDesign = {
    ...defaultSongDesign(base),
    chorus: s.chorus ? s.chorus(verseText) : null,
  }
  const source: BroadcastTheme = {
    ...base,
    id: `song-look-${s.id}`,
    name: s.name,
    builtin: true,
    background: s.background,
    textBox: { ...base.textBox, enabled: false },
    verseText,
    reference: {
      ...base.reference,
      fontFamily: s.titleFont,
      fontSize: TITLE_SIZE,
      fontWeight: 500,
      color: s.titleColour,
      uppercase: false,
    },
    verseNumbers: { ...base.verseNumbers, color: s.titleColour },
    textEffect: s.effect ?? null,
    song,
  }
  return { id: source.id, name: s.name, feel: s.feel, tags: s.tags, source }
}

export const SONG_LOOKS: Look[] = [
  songLook({
    id: "sunset",
    name: "Sunset",
    feel: "Warm evening sky",
    tags: ["calm"],
    background: SUNSET_SKY,
    font: SANS,
    weight: 600,
    colour: "#ffffff",
    titleFont: SANS,
    titleColour: "#ffe9d6",
    effect: makeEffect("shadow"),
    chorus: (v) => ({
      text: { ...v, color: "#ffd28a" },
      effect: makeEffect("shadow"),
      darkness: null,
    }),
  }),
  songLook({
    id: "night-sky",
    name: "Night sky",
    feel: "Navy, gold chorus",
    tags: ["calm"],
    background: gradient("radial", 0, "#1b2b55", "#070d1f"),
    font: CONDENSED,
    weight: 500,
    colour: "#f3f6ff",
    titleFont: GEIST,
    titleColour: "#c9d6f5",
    effect: makeEffect("shadow"),
    chorus: (v) => ({
      text: { ...v, color: "#f2c86b", fontWeight: 600 },
      effect: makeEffect("shadow"),
      darkness: null,
    }),
  }),
  songLook({
    id: "paper",
    name: "Paper",
    feel: "Paper and ink",
    tags: ["classic"],
    background: gradient("radial", 0, "#f7f0e1", "#e4d5b7"),
    font: SERIF,
    weight: 400,
    colour: "#2a2019",
    titleFont: SERIF,
    titleColour: "#6e4a2b",
    chorus: (v) => ({ text: { ...v, fontStyle: "italic" }, effect: null, darkness: null }),
  }),
  songLook({
    id: "bold",
    name: "Bold",
    feel: "Black and bold",
    tags: ["bold"],
    background: solid("#000000"),
    font: CONDENSED,
    weight: 700,
    colour: "#ffffff",
    titleFont: SANS,
    titleColour: "#d4d4d4",
    transform: "uppercase",
  }),
  songLook({
    id: "stained-glass",
    name: "Stained glass",
    feel: "Rich jewel colours",
    tags: ["bold", "classic"],
    background: gradient("linear", 135, "#3d0f4f", "#0d3a4a"),
    font: SERIF,
    weight: 600,
    colour: "#fff8ea",
    titleFont: SERIF,
    titleColour: "#f0c987",
    effect: makeEffect("shadow"),
    chorus: (v) => ({
      text: { ...v, color: "#f0c987", fontStyle: "italic" },
      effect: makeEffect("shadow"),
      darkness: null,
    }),
  }),
  songLook({
    id: "minimal",
    name: "Minimal",
    feel: "Quiet grey",
    tags: ["calm"],
    background: solid("#26282b"),
    font: SANS,
    weight: 400,
    colour: "#f2f2f2",
    titleFont: SANS,
    titleColour: "#b5b8bd",
    chorus: (v) => ({
      text: {
        ...v,
        color: "#b5b8bd",
        fontWeight: 500,
        textTransform: "uppercase",
        letterSpacing: 6,
      },
      effect: null,
      darkness: null,
    }),
  }),
  songLook({
    id: "watercolour",
    name: "Watercolour",
    feel: "Soft watercolour",
    tags: ["calm"],
    background: gradient("linear", 160, "#dfeaf3", "#f3e3ec"),
    font: SERIF,
    weight: 500,
    colour: "#23303d",
    titleFont: SANS,
    titleColour: "#4c5d70",
    chorus: (v) => ({
      text: { ...v, color: "#9c3a64", fontStyle: "italic" },
      effect: null,
      darkness: null,
    }),
  }),
  songLook({
    id: "chalkboard",
    name: "Chalkboard",
    feel: "Hand-drawn chalk",
    tags: ["classic"],
    background: gradient("radial", 0, "#2f4a3c", "#1a2a22"),
    font: HAND,
    weight: 600,
    colour: "#f4f1e8",
    titleFont: HAND,
    titleColour: "#cfd8c8",
    chorus: (v) => ({ text: { ...v, color: "#f2df8a" }, effect: null, darkness: null }),
  }),
  songLook({
    id: "gradient",
    name: "Gradient",
    feel: "Bright gradient",
    tags: ["bold"],
    background: gradient("linear", 120, "#5a1fa8", "#c2364f"),
    font: CONDENSED,
    weight: 600,
    colour: "#ffffff",
    titleFont: SANS,
    titleColour: "#fff2f5",
    effect: makeEffect("shadow"),
  }),
]
