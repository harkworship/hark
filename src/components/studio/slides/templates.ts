/**
 * Starting layouts, text styles and elements for the library. Templates take
 * the deck's master so a layout picks up the deck's font and background.
 */
import type {
  ShapeElement,
  Slide,
  SlideBackground,
  SlideElement,
  SlideMaster,
  TextElement,
} from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { colourLuminance, contrastRatio } from "@/lib/readability"
import { reflowSlideElements } from "@/lib/screen-geometry"

const id = () => crypto.randomUUID()

const WHITE = "#ffffff"
const SOFT = "#c9c9c9"

/** What the starting colours turn into on a light slide, where they would vanish. */
const ON_LIGHT: Record<string, string> = { [WHITE]: "#111111", [SOFT]: "#4a4a4a" }

/** The WCAG floor for large text. White stays on any slide where it reads this well. */
const LARGE_TEXT_RATIO = 3

/**
 * Whether white words would vanish in the middle of a slide. A photo or video
 * can't be judged from its settings, and neither can a picture or shape
 * sitting behind the words, so those keep white.
 */
function isLight(
  bg: SlideBackground,
  behind: SlideElement[],
  size: { w: number; h: number },
): boolean {
  const covered = behind.some(
    (e) =>
      e.type !== "text" &&
      e.x <= size.w / 2 &&
      e.x + e.w >= size.w / 2 &&
      e.y <= size.h / 2 &&
      e.y + e.h >= size.h / 2,
  )
  if (covered || (bg.type !== "solid" && bg.type !== "gradient")) return false
  const stops = bg.type === "gradient" ? (bg.gradient?.stops ?? []) : []
  // A colour from PowerPoint can carry its opacity as two extra digits.
  const colours = (stops.length > 0 ? stops.map((s) => s.color) : [bg.color]).map((c) =>
    c.replace(/^(#[0-9a-f]{6})[0-9a-f]{2}$/i, "$1"),
  )
  const mean = colours.reduce((sum, c) => sum + colourLuminance(c), 0) / colours.length
  return contrastRatio(1, mean) < LARGE_TEXT_RATIO
}

export function textEl(
  p: Partial<TextElement> & Pick<TextElement, "text" | "x" | "y" | "w" | "h">,
  z = 1,
): TextElement {
  return {
    id: id(),
    type: "text",
    rotation: 0,
    opacity: 1,
    zIndex: z,
    fontFamily: "Inter, sans-serif",
    fontSize: 64,
    fontWeight: 600,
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
    ...p,
  }
}

export function shapeEl(
  p: Partial<ShapeElement> & Pick<ShapeElement, "shape" | "x" | "y" | "w" | "h">,
  z = 1,
): ShapeElement {
  return {
    id: id(),
    type: "shape",
    rotation: 0,
    opacity: 1,
    zIndex: z,
    fill: "#ffffff",
    fillType: "solid",
    fillGradient: null,
    stroke: "#ffffff",
    strokeWidth: 0,
    radius: 0,
    shadow: null,
    startAngle: 0,
    endAngle: 360,
    lineCap: "round",
    ...p,
  }
}

export interface SlideTemplate {
  id: string
  name: string
  elements: (font: string) => SlideElement[]
  /** The words sit on the template's own dark bar, so they stay white on any slide. */
  ownBar?: boolean
}

export const TEMPLATES: SlideTemplate[] = [
  {
    id: "title",
    name: "Title",
    elements: (f) => [
      textEl(
        {
          text: "Sunday gathering",
          x: 160,
          y: 360,
          w: 1600,
          h: 200,
          fontSize: 128,
          fontWeight: 700,
          fontFamily: f,
        },
        1,
      ),
      textEl(
        {
          text: "Welcome home",
          x: 160,
          y: 580,
          w: 1600,
          h: 90,
          fontSize: 52,
          fontWeight: 400,
          color: SOFT,
          fontFamily: f,
        },
        2,
      ),
    ],
  },
  {
    id: "title-text",
    name: "Title and text",
    elements: (f) => [
      textEl(
        {
          text: "This week",
          x: 160,
          y: 120,
          w: 1600,
          h: 150,
          fontSize: 88,
          fontWeight: 700,
          align: "left",
          fontFamily: f,
        },
        1,
      ),
      textEl(
        {
          text: "Prayer meeting on Wednesday\nYouth night on Friday\nBaptisms next Sunday",
          x: 160,
          y: 320,
          w: 1600,
          h: 600,
          fontSize: 52,
          fontWeight: 400,
          align: "left",
          vAlign: "top",
          lineHeight: 1.5,
          list: "bullet",
          fontFamily: f,
        },
        2,
      ),
    ],
  },
  {
    id: "verse",
    name: "Verse",
    elements: (f) => [
      textEl(
        {
          text: "The Lord is my shepherd; I shall not want.",
          x: 200,
          y: 300,
          w: 1520,
          h: 400,
          fontSize: 76,
          fontWeight: 500,
          lineHeight: 1.35,
          fontFamily: f,
        },
        1,
      ),
      textEl(
        {
          text: "Psalm 23:1",
          x: 200,
          y: 740,
          w: 1520,
          h: 80,
          fontSize: 44,
          fontWeight: 600,
          color: SOFT,
          fontFamily: f,
        },
        2,
      ),
    ],
  },
  {
    id: "announcement",
    name: "Announcement",
    elements: (f) => [
      shapeEl({ shape: "rect", x: 160, y: 300, w: 16, h: 480 }, 1),
      textEl(
        {
          text: "Church picnic",
          x: 230,
          y: 300,
          w: 1500,
          h: 180,
          fontSize: 112,
          fontWeight: 700,
          align: "left",
          fontFamily: f,
        },
        2,
      ),
      textEl(
        {
          text: "Saturday at noon in the park.\nBring a dish to share.",
          x: 230,
          y: 500,
          w: 1500,
          h: 280,
          fontSize: 52,
          fontWeight: 400,
          color: SOFT,
          align: "left",
          vAlign: "top",
          lineHeight: 1.4,
          fontFamily: f,
        },
        3,
      ),
    ],
  },
  {
    id: "section",
    name: "Section",
    elements: (f) => [
      textEl(
        {
          text: "01",
          x: 160,
          y: 300,
          w: 1600,
          h: 200,
          fontSize: 160,
          fontWeight: 300,
          color: SOFT,
          fontFamily: f,
        },
        1,
      ),
      textEl(
        {
          text: "Worship",
          x: 160,
          y: 520,
          w: 1600,
          h: 200,
          fontSize: 120,
          fontWeight: 700,
          fontFamily: f,
        },
        2,
      ),
    ],
  },
  {
    id: "quote",
    name: "Quote",
    elements: (f) => [
      textEl(
        {
          text: "“",
          x: 160,
          y: 120,
          w: 300,
          h: 260,
          fontSize: 280,
          fontWeight: 700,
          color: SOFT,
          align: "left",
          fontFamily: f,
        },
        1,
      ),
      textEl(
        {
          text: "Faith is taking the first step even when you don't see the whole staircase.",
          x: 260,
          y: 340,
          w: 1400,
          h: 360,
          fontSize: 68,
          fontWeight: 500,
          italic: true,
          align: "left",
          lineHeight: 1.3,
          fontFamily: f,
        },
        2,
      ),
      textEl(
        {
          text: "Speaker name",
          x: 260,
          y: 740,
          w: 1400,
          h: 80,
          fontSize: 40,
          fontWeight: 600,
          color: SOFT,
          align: "left",
          fontFamily: f,
        },
        3,
      ),
    ],
  },
  {
    id: "two-columns",
    name: "Two columns",
    elements: (f) => [
      textEl(
        {
          text: "Before and after",
          x: 160,
          y: 120,
          w: 1600,
          h: 150,
          fontSize: 88,
          fontWeight: 700,
          align: "left",
          fontFamily: f,
        },
        1,
      ),
      textEl(
        {
          text: "First point goes here.",
          x: 160,
          y: 340,
          w: 760,
          h: 560,
          fontSize: 48,
          fontWeight: 400,
          align: "left",
          vAlign: "top",
          fontFamily: f,
        },
        2,
      ),
      textEl(
        {
          text: "Second point goes here.",
          x: 1000,
          y: 340,
          w: 760,
          h: 560,
          fontSize: 48,
          fontWeight: 400,
          align: "left",
          vAlign: "top",
          fontFamily: f,
        },
        3,
      ),
    ],
  },
  {
    id: "lower-third",
    name: "Lower third",
    ownBar: true,
    elements: (f) => [
      shapeEl(
        {
          shape: "rect",
          x: 120,
          y: 800,
          w: 1000,
          h: 170,
          radius: 24,
          fill: "#000000",
          opacity: 0.7,
        },
        1,
      ),
      textEl(
        {
          text: "Pastor Name",
          x: 170,
          y: 818,
          w: 900,
          h: 80,
          fontSize: 56,
          fontWeight: 700,
          align: "left",
          fontFamily: f,
        },
        2,
      ),
      textEl(
        {
          text: "Senior pastor",
          x: 170,
          y: 892,
          w: 900,
          h: 56,
          fontSize: 36,
          fontWeight: 400,
          color: SOFT,
          align: "left",
          fontFamily: f,
        },
        3,
      ),
    ],
  },
  { id: "blank", name: "Blank", elements: () => [] },
]

function fontOf(master: SlideMaster): string {
  return master.textDefaults.fontFamily ?? "Inter, sans-serif"
}

const BASE_SIZE = { w: SLIDE_W, h: SLIDE_H }

/** The starting whites as dark twins. Any other colour is left alone. */
function darkened(e: SlideElement): SlideElement {
  if (e.type === "text") return { ...e, color: ON_LIGHT[e.color] ?? e.color }
  if (e.type === "shape") return { ...e, fill: ON_LIGHT[e.fill] ?? e.fill }
  return e
}

/** A template laid out with the deck's font, background and slide shape, in colours that show on it. */
export function buildTemplate(
  t: SlideTemplate,
  master: SlideMaster,
  size: { w: number; h: number } = BASE_SIZE,
): Pick<Slide, "background" | "elements"> {
  const elements = reflowSlideElements(t.elements(fontOf(master)), BASE_SIZE, size)
  const dark = !t.ownBar && isLight(master.background, master.elements, size)
  return {
    background: structuredClone(master.background),
    elements: dark ? elements.map(darkened) : elements,
  }
}

/** A whole new slide from a template. */
export function templateSlide(
  t: SlideTemplate,
  master: SlideMaster,
  size: { w: number; h: number } = BASE_SIZE,
): Slide {
  return { id: id(), ...buildTemplate(t, master, size) }
}

/** The fields of `d` that are set, for the listed keys only. */
function only<T extends object, K extends keyof T>(d: Partial<T>, keys: K[]): Partial<T> {
  const out: Partial<T> = {}
  for (const k of keys) if (d[k] !== undefined) out[k] = d[k]
  return out
}

export interface TextStyle {
  id: string
  label: string
  /** Size the library list shows it at. */
  preview: number
  /** Builds the box. `d` is the master's text defaults. */
  make: (d: Partial<TextElement>) => TextElement
}

const centred = (w: number, h: number) => ({
  x: Math.round((SLIDE_W - w) / 2),
  y: Math.round((SLIDE_H - h) / 2),
  w,
  h,
})

/** What every text preset takes from the theme when it is set. */
const LOOK: (keyof TextElement)[] = ["fontFamily", "color", "align"]

export const TEXT_STYLES: TextStyle[] = [
  {
    id: "heading",
    label: "Add a heading",
    preview: 26,
    make: (d) =>
      textEl({
        text: "Heading",
        ...centred(1400, 180),
        fontSize: 120,
        fontWeight: 700,
        ...only(d, LOOK),
      }),
  },
  {
    id: "subheading",
    label: "Add a subheading",
    preview: 19,
    make: (d) =>
      textEl({
        text: "Subheading",
        ...centred(1200, 120),
        fontSize: 72,
        fontWeight: 600,
        ...only(d, LOOK),
      }),
  },
  {
    id: "body",
    label: "Add body text",
    preview: 15,
    // The only preset that also takes the theme's size and weight.
    make: (d) =>
      textEl({
        text: "Body text",
        ...centred(1200, 200),
        fontSize: 48,
        fontWeight: 400,
        lineHeight: 1.4,
        ...only(d, [...LOOK, "fontSize", "fontWeight"]),
      }),
  },
  {
    id: "reference",
    label: "Scripture reference",
    preview: 14,
    make: (d) =>
      textEl({
        text: "John 3:16",
        ...centred(800, 90),
        fontSize: 44,
        fontWeight: 600,
        color: SOFT,
        letterSpacing: 2,
        ...only(d, LOOK),
      }),
  },
  {
    id: "caption",
    label: "Small caption",
    preview: 12,
    make: (d) =>
      textEl({
        text: "CAPTION",
        ...centred(800, 70),
        fontSize: 32,
        fontWeight: 600,
        letterSpacing: 6,
        color: SOFT,
        ...only(d, LOOK),
      }),
  },
  {
    id: "number",
    label: "Big number",
    preview: 28,
    make: (d) =>
      textEl({
        text: "3",
        ...centred(500, 360),
        fontSize: 300,
        fontWeight: 800,
        ...only(d, LOOK),
      }),
  },
]

/** A text style for `slide`, or for the master itself. The theme's own text colour always wins. */
export function textStyleEl(
  s: TextStyle,
  master: SlideMaster,
  size: { w: number; h: number } = BASE_SIZE,
  slide?: Pick<Slide, "background" | "elements">,
): TextElement {
  const el = reflowSlideElements([s.make(master.textDefaults)], BASE_SIZE, size)[0] as TextElement
  const behind = slide ? [...master.elements, ...slide.elements] : master.elements
  const dark =
    master.textDefaults.color === undefined && isLight((slide ?? master).background, behind, size)
  return dark ? (darkened(el) as TextElement) : el
}

/** What a new body text box gets with no theme defaults set. */
export const BODY_START = TEXT_STYLES.find((t) => t.id === "body")!.make({})

export interface ElementPreset {
  id: string
  label: string
  /** Builds the shape. `d` is the master's shape defaults, which sit under the preset's own choices. */
  make: (d: Partial<ShapeElement>) => ShapeElement
}

const SHAPE_LOOK: (keyof ShapeElement)[] = ["fill", "stroke", "strokeWidth", "radius"]

/** A shape: the base look, then the theme's defaults, then the preset's own props. */
function themed(
  d: Partial<ShapeElement>,
  p: Partial<ShapeElement> & Pick<ShapeElement, "shape" | "x" | "y" | "w" | "h">,
): ShapeElement {
  return shapeEl({ ...only(d, SHAPE_LOOK), ...p })
}

/** What a new square gets with no theme defaults set. */
export const SHAPE_START = shapeEl({ shape: "rect", x: 0, y: 0, w: 0, h: 0 })

export const ELEMENTS: ElementPreset[] = [
  {
    id: "square",
    label: "Square",
    make: (d) => themed(d, { shape: "rect", ...centred(400, 400) }),
  },
  {
    id: "rounded",
    label: "Rounded square",
    make: (d) => themed(d, { shape: "rect", ...centred(400, 400), radius: 60 }),
  },
  {
    id: "circle",
    label: "Circle",
    make: (d) => themed(d, { shape: "ellipse", ...centred(400, 400) }),
  },
  {
    id: "line",
    label: "Line",
    make: (d) => themed(d, { shape: "line", ...centred(600, 40), strokeWidth: 8 }),
  },
  {
    id: "bar",
    label: "Bar",
    make: (d) => themed(d, { shape: "rect", ...centred(1200, 24), radius: 12 }),
  },
  {
    id: "card",
    label: "Card",
    make: (d) =>
      themed(d, {
        shape: "rect",
        ...centred(1200, 600),
        radius: 40,
        fill: "#000000",
        opacity: 0.6,
      }),
  },
  {
    id: "outline",
    label: "Outline box",
    make: (d) =>
      themed(d, {
        shape: "rect",
        ...centred(800, 500),
        radius: 24,
        fill: "transparent",
        strokeWidth: 6,
      }),
  },
  {
    id: "ring",
    label: "Ring",
    make: (d) =>
      themed(d, {
        shape: "ellipse",
        ...centred(400, 400),
        fill: "transparent",
        strokeWidth: 10,
      }),
  },
]
