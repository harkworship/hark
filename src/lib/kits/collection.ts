import { kitArtRef } from "../kit-art"
import type {
  Box,
  DesignerKitId,
  Frame,
  FrameRole,
  Kit,
  KitId,
  Layer,
  SlotName,
  TextLayer,
} from "./types"

type CollectionId = Exclude<KitId, DesignerKitId>
type Face = [family: string, weight: number, italic?: boolean]
type Art = "hero" | "notes" | "verse"

interface Design {
  name: string
  mood: string
  suits: string
  ground: string
  ink: string
  accent: string
  display: Face
  body: Face
  connector: Face
  upper?: boolean
  centred?: boolean
  /** Width of the clear text column in each background. */
  widths: [number, number, number]
}

const sans: Face = ["Inter Variable", 600]
const bold: Face = ["Archivo Black", 400]
const condensed: Face = ["Barlow Condensed", 600]
const serif: Face = ["Source Serif 4 Variable", 500]
const italic: Face = ["Instrument Serif", 400, true]

const designs: Record<CollectionId, Design> = {
  minimal: {
    name: "Modern Minimal",
    mood: "teal arches, clean sans serif type, warm white space",
    suits: "practical teaching, welcome and church updates",
    ground: "#F4F5EE",
    ink: "#103B38",
    accent: "#07685D",
    display: sans,
    body: sans,
    connector: ["Source Serif 4 Variable", 400, true],
    widths: [1000, 1330, 1490],
  },
  cinematic: {
    name: "Cinematic",
    mood: "wide film stills, deep blue shadows and condensed capitals",
    suits: "testimony, journeys, courage, epic Bible narratives",
    ground: "#081322",
    ink: "#FFFAE9",
    accent: "#FFDA98",
    display: condensed,
    body: serif,
    connector: italic,
    upper: true,
    widths: [1000, 1420, 1570],
  },
  luxury: {
    name: "Dark Luxury",
    mood: "gold filigree and formal serif type on deep emerald",
    suits: "weddings, anniversaries, Christmas Eve, formal services",
    ground: "#102627",
    ink: "#FFF6E2",
    accent: "#F2CF92",
    display: ["Cormorant Garamond", 700],
    body: ["Libre Caslon Text", 400],
    connector: ["Cormorant Garamond", 700, true],
    centred: true,
    widths: [1110, 1390, 1560],
  },
  editorial: {
    name: "Editorial",
    mood: "oversized magazine headlines with a rust duotone landscape",
    suits: "Bible study, cultural questions, interviews and teaching",
    ground: "#F3EDE3",
    ink: "#301322",
    accent: "#872E3E",
    display: ["Instrument Serif", 400],
    body: serif,
    connector: ["Libre Caslon Text", 400, true],
    widths: [960, 1270, 1550],
  },
  gradient: {
    name: "Abstract Gradient",
    mood: "flowing ribbons of lilac and cyan on indigo",
    suits: "young adults, new beginnings, creative series",
    ground: "#191046",
    ink: "#FFFFFF",
    accent: "#A2F7FF",
    display: ["Inter Variable", 800],
    body: sans,
    connector: sans,
    widths: [1010, 1240, 1380],
  },
  nature: {
    name: "Nature Photography",
    mood: "sunlit woodland and mountain photography with soft ivory type",
    suits: "creation, renewal, retreats, peace and thanksgiving",
    ground: "#052821",
    ink: "#FFFCED",
    accent: "#DCF9AD",
    display: ["Libre Caslon Text", 700],
    body: serif,
    connector: italic,
    widths: [980, 1400, 1550],
  },
  worship: {
    name: "Modern Worship",
    mood: "violet stage lights and strong centred capitals",
    suits: "worship nights, congregational lyrics, praise and celebration",
    ground: "#18103D",
    ink: "#FFFDF4",
    accent: "#FFF0AB",
    display: condensed,
    body: sans,
    connector: ["Source Serif 4 Variable", 400, true],
    centred: true,
    upper: true,
    widths: [1080, 1440, 1550],
  },
  kids: {
    name: "Kids Ministry",
    mood: "smiling sun, rainbow and chunky blue type on butter yellow",
    suits: "children's church, Sunday school, memory verses and family activities",
    ground: "#FFF3CE",
    ink: "#202453",
    accent: "#5340A9",
    display: bold,
    body: sans,
    connector: bold,
    widths: [1000, 1300, 1470],
  },
}

function makeKit(id: CollectionId, d: Design): Kit {
  const { ink, accent, ground, display, body, centred, widths } = d
  const area = (w: number): Box => ({ x: centred ? (1920 - w) / 2 : 134, y: 140, w, h: 800 })
  const hero = area(widths[0])
  const notes = area(widths[1])
  const verse = area(widths[2])
  const text = (
    slot: SlotName,
    box: Box,
    face: Face,
    size: number,
    colour = ink,
    sample = "",
  ): TextLayer => ({
    type: "text",
    slot,
    box,
    text: sample,
    style: {
      family: face[0],
      weight: face[1],
      italic: face[2] ?? false,
      size,
      colour,
      align: centred ? "center" : "left",
      lineHeight: slot === "lockup" ? 1 : 1.16,
      letterSpacing: slot === "kicker" ? 0.08 : face === display ? -0.02 : 0,
      upper: slot === "kicker" || (face === display && !!d.upper),
    },
    key: { colour: accent },
  })
  const row = (box: Box, y: number, h: number) => ({ ...box, y, h })
  const frame = (role: FrameRole, art: Art, layers: Layer[], variant = false): Frame => ({
    id: variant ? role + ".2" : role,
    role,
    layers,
    background: { kind: "art", art, fallback: ground },
    calm: { hero, notes, verse }[art],
  })
  const rule = (box: Box, y: number, w = 88, name = "accent rule"): Layer => ({
    type: "shape",
    name,
    shape: "rect",
    fill: accent,
    box: { x: centred ? (1920 - w) / 2 : box.x, y, w, h: 4 },
  })
  const title: Layer[] = [
    text("lockup", row(hero, 190, 270), display, 270, ink, "Grace"),
    text(
      "lockup",
      { x: centred ? 850 : hero.x + 24, y: 460, w: 220, h: 110 },
      d.connector,
      110,
      accent,
      "and",
    ),
    text("lockup", row(hero, 570, 270), display, 270, ink, "Truth"),
    text("sub", row(hero, 862, 58), body, 48),
    text("reference", row(hero, 936, 52), sans, 44, accent),
  ]
  if (centred) {
    for (const side of ["left", "right"]) {
      title.push({
        type: "shape",
        name: "rule " + side,
        shape: "rect",
        fill: accent,
        box: { x: side === "left" ? 600 : 1100, y: 526, w: 220, h: 4 },
      })
    }
  }
  const bug = [text("label", { x: 96, y: 76, w: 1200, h: 72 }, sans, 50)]
  bug[0].style.align = "left"
  const point = (box: Box) => [
    rule(box, 356, 72),
    text("kicker", row(box, 384, 68), sans, 54, accent),
    text("title", row(box, 483, 204), display, 172),
  ]
  const passage = (box: Box, size: number) => [
    text("verse", row(box, 326, 287), body, size),
    rule(box, 646, 96),
    text("reference", row(box, 676, 65), sans, 54, accent),
  ]
  const frames = [
    frame("title", "hero", title),
    frame("notes-bg", "notes", bug),
    frame("blank-bg", "notes", []),
    frame("point", "notes", point(notes)),
    frame("point", "hero", point(hero), true),
    frame("point-sub", "notes", [
      text("heading", row(notes, 304, 176), display, 140),
      rule(notes, 502, 84),
      text("line", row(notes, 534, 244), body, 76),
    ]),
    frame("scripture", "verse", passage(verse, 94)),
    frame("scripture", "notes", passage(notes, 84), true),
    frame("scripture-long", "verse", passage(verse, 76)),
    frame("statement", "verse", [text("title", row(verse, 370, 340), display, 132)]),
    // Leave room for a typical song line before wrapping onto a second one.
    frame("lyrics", "verse", [text("lyric", row(verse, 280, 520), body, Math.floor(verse.w / 19))]),
    frame("announcement", "notes", [
      rule(notes, 228, 72),
      text("kicker", row(notes, 253, 64), sans, 50, accent),
      text("what", row(notes, 348, 184), display, 146),
      text("when", row(notes, 581, 100), body, 80),
      text("where", row(notes, 703, 90), body, 72),
    ]),
    frame("closing", "hero", [
      text("heading", row(hero, 358, 186), display, 154),
      rule(hero, 566, 84),
      text("sub", row(hero, 596, 112), body, 72, accent),
    ]),
  ]
  return {
    id,
    name: d.name,
    mood: d.mood,
    suits: d.suits,
    art: {
      hero: { ref: kitArtRef(id, "hero"), calm: hero },
      notes: { ref: kitArtRef(id, "notes"), calm: notes },
      verse: { ref: kitArtRef(id, "verse"), calm: verse },
    },
    colours: [
      { name: "ink", hex: ink, use: "text" },
      { name: "accent", hex: accent, use: "references and emphasis" },
      { name: "ground", hex: ground, use: "background" },
    ],
    fonts: {
      line: { family: body[0], weight: body[1], italic: body[2] ?? false, size: [64, 76] },
      lockup: {
        family: display[0],
        weight: display[1],
        italic: display[2] ?? false,
        size: [120, 270],
      },
    },
    shadow: null,
    bug,
    frames,
  }
}

export const collection = Object.fromEntries(
  (Object.keys(designs) as CollectionId[]).map((id) => [id, makeKit(id, designs[id])]),
) as Record<CollectionId, Kit>
