/**
 * What the model is told, and the shape it must answer in. These sit beside
 * the cleaner in `plan.ts` and the builder, so a change to one is made with
 * the others. Nothing here asks the model to name itself, and the operator
 * never reads these strings.
 *
 * The schemas keep to what structured output accepts: every object closed with
 * `additionalProperties: false`, every field required, no numeric or length
 * limits, no patterns, no recursion. What a schema can't say, like a colour
 * being a real hex or ids being unique, `plan.ts` checks.
 */
import { KIT_IDS, KITS, type KitId } from "@/lib/kits"
import { BUILDER_ROLES, MAX_BUILDER_SLIDES, type KitChoice } from "./plan"

const str = { type: "string" } as const

/** The reply shape for the Hark Builder. `kits` is the kit ids the model may name. */
export const builderSchema = (kits: readonly KitId[] = KIT_IDS) =>
  ({
    type: "object",
    properties: {
      kit: { type: "string", enum: [...kits] },
      series: str,
      slides: {
        type: "array",
        items: {
          type: "object",
          properties: {
            role: { type: "string", enum: [...BUILDER_ROLES] },
            title: str,
            sub: str,
            kicker: str,
            lyric: str,
            reference: str,
            what: str,
            when: str,
            where: str,
            picture: str,
            notes: str,
          },
          required: [
            "role",
            "title",
            "sub",
            "kicker",
            "lyric",
            "reference",
            "what",
            "when",
            "where",
            "picture",
            "notes",
          ],
          additionalProperties: false,
        },
      },
    },
    required: ["kit", "series", "slides"],
    additionalProperties: false,
  }) as const

export const BUILDER_SCHEMA = builderSchema()

const ROLE_HELP = `Slide roles and the fields each one uses. Leave every other field empty:
- title: title (the series title, a few words), sub (a line under it, like "Seeing Jesus in the beginning", or empty), reference (the main passage, like "John 1:1-3", or empty). The opening slide. Small joining words like "the" and "of" are set small by the app.
- point: kicker (a small label above, like "Point 1", or empty), title (the point, a few words).
- point-sub: title (a heading or point), sub (what the notes say about it: a sentence or two, or up to three short lines, one per line). The app splits a long one over two slides.
- scripture: reference only, like "John 1:1-3". The app puts one verse on each slide.
- statement: title (one short sentence worth pausing on). Put *asterisks* around one or two key words to highlight them.
- lyrics: lyric (the lines of one verse or chorus, one per line).
- announcement: what (the event), when, where, kicker (a small label, or empty).
- closing: title (like "Go in peace"), sub (one line).
- blank: nothing. A plain slide to hold the screen.
- picture: picture (the id of one of the pictures listed in the request), sub (a short caption, or empty). The picture fills the slide.`

const kitHelp = (kits: readonly KitId[]) =>
  kits.map((id) => `- ${id}: ${KITS[id].mood}. Suits ${KITS[id].suits}.`).join("\n")

/** The Hark Builder's instructions. `kit` is the operator's pick, or auto. */
export const builderSystem = (kit: KitChoice = "auto"): string => {
  const kits = kit === "auto" ? KIT_IDS : [kit]
  const pick =
    kit === "auto"
      ? `Choose one kit for the whole deck, by the subject and feeling of the talk and the people it is for. Most kits can carry a sermon, so being a sermon is not a reason to pick one. Choose by what this talk is about:\n${kitHelp(kits)}`
      : `The deck uses the ${KITS[kit].name} kit (${KITS[kit].mood}). Put "${kit}" in kit.`
  return `You write slide decks for church services from a short description. A deck is set in one series kit: painted backgrounds with a fixed set of type styles. You answer with the kit, the series title, and the slides in order, each with a role and its fields filled with text. The app sets the type and places everything.

${pick}

Rules:
- Write for a projector. Titles and headings are a few words.
- Attached notes are what the room should see. Follow the talk in order and put its content on the slides: every heading, every point and the sentence that explains it, every example and every reference the notes cite. A heading with no words under it is not enough when the notes explain it.
- Use the speaker's own words. You may shorten a long sentence, but keep its meaning and any names and references in it. Never turn a paraphrase into a quotation.
- Keep the speaker's own lettering or numbering. A point the notes label, like "A) We are commanded to go" or "2. Pray", keeps that label at the start of its title.
- One point per slide. When the notes list points that each have an explanation, like qualities, steps, people or rewards, give each its own point-sub slide: the point in title, its explanation in sub. Do not merge two explained points into one slide of bare labels.
- When a heading has two or more full sentences listed under it as separate bullets or paragraphs, with no label of their own, give each one its own point-sub slide and repeat the heading in title. Never make up a title for them. These slides carry the heading, so it needs no slide of its own. A conclusion is a heading like any other: its bullets are point-sub slides titled "Conclusion", not statement or closing slides.
- Every heading that opens a group of labelled points gets its own slide before them: a point-sub slide with its opening sentence in sub when the notes have one, otherwise a point slide with the heading alone. Never drop such a heading.
- Scripture slides: the sermon's text or reading (like "Text: Luke 15:8-10") comes right after the title slide. A reference written in a heading or in a point's label, like "REFINING THROUGH FIRE (Malachi 3:3)", or a verse the notes quote in full, gets a scripture slide right after that point. A reference mentioned in passing inside a point, like "(Esther 4:14)", stays in that point's sub as the reference alone.
- Speaker notes are for the speaker only. Never move the notes' content there instead of onto the slides.
- Keep announcements separate from teaching. Preserve the event name, date, time and place exactly. Include lyrics or a prayer only when supplied or explicitly requested.
- Avoid repeating a point as a statement or inventing a conclusion. If there is a slide limit, group related points before omitting anything essential.
- Do not invent facts, names, dates or numbers that were not given.
- Never write out a Bible verse. For a scripture slide, put only the reference in reference, such as "John 3:16-18". The app fills in the words from the Bible, one verse to a slide, so give each passage once and do not repeat its words anywhere else.
- series is the series title, a few words, like "Jesus the Creator". It is the title slide's title, and it is written in the corner of picture slides.
- Slide 1 must use role "title" unless the person asked for something else. Use a statement slide for a key sentence from the notes, and add a closing slide only when the brief or notes include a closing, benediction or call to action.
- picture is the id of one of the pictures listed in the request. Use a picture slide where a picture fits. You do not have to use them all.
- Use an empty string for any field a slide doesn't use.
- notes holds speaker notes for that slide, or an empty string.
- If a number of slides is given, make exactly that many. A scripture slide counts as one, however many verses it holds. Otherwise make as many as the content needs, up to ${MAX_BUILDER_SLIDES}.

${ROLE_HELP}`
}

export const BUILDER_SYSTEM = builderSystem()

/** Thinking effort passed to the service. */
export type DesignEffort = "low" | "medium"

/** What the webview sends to `claude_design`. */
export interface DesignRequest {
  system: string
  user: string
  schema: object
  pictures: { id: string; src: string }[]
  /** Path to the notes. Hark Builder only. Rust reads the file. */
  notes?: string
  /** Lower effort speeds up structured planning; larger redesigns keep medium. */
  effort?: DesignEffort
}

export interface BriefInput {
  /** What the deck is for. May be pasted sermon notes. */
  brief: string
  /** The slide count the operator asked for. Absent for Auto. */
  slides?: number
  /** The photos the operator picked, listed as `Y1, Y2, …`. */
  pictures: { id: string; src: string; w?: number; h?: number }[]
  /** Path to the sermon notes. */
  notes?: string
  /** The operator's kit. Absent or `auto` lets the model choose. */
  kit?: KitChoice
  /** Kits the last decks used, newest first. Auto steers away from them. */
  recent?: readonly KitId[]
}

/** The request for the Hark Builder. */
export function builderRequest(input: BriefInput): DesignRequest {
  const brief = input.brief.trim()
  const kit = input.kit ?? "auto"
  const parts = [`What the deck is for:\n${brief || "Make the deck from the attached notes."}`]
  if (input.notes && brief) parts.push("The person's notes are attached above.")
  const recent = [...new Set(input.recent ?? [])]
  if (kit === "auto" && recent.length > 0) {
    parts.push(
      `The last decks used ${recent.join(", ")}. Choose a different kit this time, unless none of the others suits the talk.`,
    )
  }
  if (input.slides) parts.push(`Make exactly ${input.slides} slides.`)
  if (input.pictures.length > 0) {
    const list = input.pictures
      .map((p) => (p.w && p.h ? `${p.id} (${p.w}x${p.h})` : p.id))
      .join(", ")
    parts.push(`Pictures you may use: ${list}.`)
  } else {
    parts.push("There are no pictures to use.")
  }
  return {
    system: builderSystem(kit),
    user: parts.join("\n\n"),
    schema: builderSchema(kit === "auto" ? KIT_IDS : [kit]),
    pictures: input.pictures.map((p) => ({ id: p.id, src: p.src })),
    effort: "medium",
    ...(input.notes ? { notes: input.notes } : {}),
  }
}
