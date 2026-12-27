/**
 * What the model is told for New look, and the shape it must answer in. The
 * rules for schemas in `prompts.ts` hold here too: what a schema can't say,
 * like a colour being a real hex or ids being unique, `look-plan.ts` checks.
 */
import { describe, pictureRefs, type Extracted } from "./extract"
import { BACKDROPS, FONTS, LAYOUTS } from "./look-plan"
import type { DesignRequest } from "./prompts"

const str = { type: "string" } as const
const strList = { type: "array", items: str } as const

const LOOK_SCHEMA = {
  type: "object",
  properties: {
    background: str,
    surface: str,
    text: str,
    muted: str,
    accent: str,
    heading_font: { type: "string", enum: [...FONTS] },
    body_font: { type: "string", enum: [...FONTS] },
    backdrop: { type: "string", enum: [...BACKDROPS] },
  },
  required: [
    "background",
    "surface",
    "text",
    "muted",
    "accent",
    "heading_font",
    "body_font",
    "backdrop",
  ],
  additionalProperties: false,
} as const

export const NEW_LOOK_SCHEMA = {
  type: "object",
  properties: {
    look: LOOK_SCHEMA,
    slides: {
      type: "array",
      items: {
        type: "object",
        properties: {
          layout: { type: "string", enum: [...LAYOUTS] },
          title: strList,
          body: strList,
          second: strList,
          picture: strList,
          table: strList,
          chart: strList,
          notes: strList,
        },
        required: ["layout", "title", "body", "second", "picture", "table", "chart", "notes"],
        additionalProperties: false,
      },
    },
  },
  required: ["look", "slides"],
  additionalProperties: false,
} as const

const LAYOUT_HELP = `Layouts and the slots each one has:
- title: title, body (a subtitle), picture. The opening slide.
- section: title, picture. A divider between parts.
- statement: body. One short line, big.
- bullets: title, body.
- two-columns: title, body (left), second (right).
- picture-left, picture-right: picture, title, body. The picture fills half the slide.
- full-picture: picture, body (a short caption, or empty). The picture fills the slide.
- quote: body (the quote), second (who said it).
- verse: body (the verse), second (the reference).`

const LOOK_HELP = `The look:
- background, surface, text, muted, accent: six-digit hex colours like #0E1A2B. The text colour must read clearly on both the background and the surface. Muted is for captions and references and must still be easy to read. This is a projector in a lit room, so favour strong contrast and plain, calm colours. No busy textures.
- heading_font and body_font come from the list in the schema.
- backdrop: solid, gradient (background to surface) or photo. With photo, a title or section slide shows its picture full bleed under a dark overlay. Otherwise its picture sits beside the words.`

export const NEW_LOOK_SYSTEM = `You redesign slide decks for church services. You are given the pieces of an existing deck, each with an id, grouped by the slide it came from. You answer with a design plan: a look, and the new slides in order, each with a layout and its slots filled with piece ids. The app builds the slides from your plan.

Ids start with P for a paragraph, I for a picture or video, T for a table, C for a chart and N for speaker notes.

Rules:
- Use every id exactly once. Nothing may be left out or repeated. The one exception: when you split a slide, the next part may repeat the title id of the part before.
- You never write words. Slots hold ids only.
- Short pieces count too: labels like "PART 1 OF 3", times, and a footer line that repeats on each slide. Put a label in body before the rest, and a footer at the end of body.
- Keep the order of the talk. You may merge two thin slides, or split a crowded one into two.
- Put each kind of id in its own kind of slot: paragraphs in title, body or second, pictures in picture, tables in table, charts in chart, notes in notes.
- Put speaker notes on the slide whose content they talk about.
- Choose layouts that suit the content. Use a picture layout only when there is a picture for it, a table layout only for a table and a chart layout only for a chart. A slide holds one picture, one table or one chart.
- Keep the text on a slide short enough to read from the back of a room. Split long lists over more slides.
- If the person gave a feeling for the deck, let it guide the look. Otherwise pick a look that suits the deck's subject.

${LAYOUT_HELP}
- table: title, table. The table fills the slide below the title.
- chart: title, chart. The chart fills the slide below the title.

${LOOK_HELP}`

/** The request for New look. `feel` is the operator's optional line, like "warm, for Easter". */
export function newLookRequest(ex: Extracted, feel: string): DesignRequest {
  const hint = feel.trim()
  const user = [
    hint ? `How the deck should feel: ${hint}` : "",
    `The deck has ${ex.shown} slides. Its pieces:`,
    describe(ex),
  ]
    .filter(Boolean)
    .join("\n\n")
  return {
    system: NEW_LOOK_SYSTEM,
    user,
    schema: NEW_LOOK_SCHEMA,
    pictures: pictureRefs(ex),
    effort: "medium",
  }
}
