/**
 * The plan the model returns for the Hark Builder, and how it is cleaned
 * before anything is built. The model is never trusted: unknown roles and
 * kits, words in fields a role doesn't show and slides with nothing to show
 * are all repaired or dropped here, so the builder only sees a plan it can use.
 */
import { isKitId, type KitId } from "@/lib/kits"

/** Thrown when the reply has no slides at all to work with, so the caller shows "the answer didn't make sense". */
export class PlanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PlanError"
  }
}

/** What the operator picks for the series look: the model's choice, or one kit. */
export type KitChoice = "auto" | KitId

/**
 * The roles the model may give a slide. They are kit frame roles, plus `blank`
 * for a plain held slide and `picture` for an operator's photo with the kit's
 * type. The title-2, notes and thirds frames are chosen by the code, not the model.
 */
export const BUILDER_ROLES = [
  "title",
  "point",
  "point-sub",
  "scripture",
  "statement",
  "lyrics",
  "announcement",
  "closing",
  "blank",
  "picture",
] as const
export type BuilderRole = (typeof BUILDER_ROLES)[number]

const isRole = (r: unknown): r is BuilderRole => (BUILDER_ROLES as readonly unknown[]).includes(r)

/** One slide of a deck made from a brief. Fields hold the words themselves. */
export interface BuilderSlide {
  role: BuilderRole
  title: string
  sub: string
  kicker: string
  /** Song lines, one per line. */
  lyric: string
  /** A reference like "John 3:16-18". On a scripture slide the text comes from the Bible, not the model. */
  reference: string
  what: string
  when: string
  where: string
  /** One of the picture ids Hark listed, on a picture slide. Otherwise empty. */
  picture: string
  notes: string
}

export interface BuilderPlan {
  kit: KitId
  /** The series title, for the deck's name and the corner bug. */
  series: string
  slides: BuilderSlide[]
}

/** The most slides a brief can make. */
export const MAX_BUILDER_SLIDES = 60

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

export interface BuilderOptions {
  /** The picture ids Hark listed, `Y1, Y2, …`. */
  pictures: string[]
  /** The slide count the operator asked for. Absent means the model's choice. */
  slides?: number
  /** The operator's kit. Absent or `auto` lets the model choose. */
  kit?: KitChoice
}

/** The kit used when the model names none and the operator picked none. */
export const DEFAULT_KIT: KitId = "linocut"

/** Fields each role shows. What the model puts in the others is dropped. */
const ROLE_FIELDS: Record<BuilderRole, readonly (keyof BuilderSlide)[]> = {
  title: ["title", "sub", "reference"],
  point: ["kicker", "title"],
  "point-sub": ["title", "sub"],
  scripture: ["reference"],
  statement: ["title"],
  lyrics: ["lyric"],
  announcement: ["kicker", "what", "when", "where", "title"],
  closing: ["title", "sub"],
  blank: [],
  picture: ["sub", "title", "picture"],
}

/** The words that must be there for a role to be worth a slide. */
const NEEDS: Partial<Record<BuilderRole, readonly (keyof BuilderSlide)[]>> = {
  title: ["title"],
  point: ["title"],
  "point-sub": ["title", "sub"],
  scripture: ["reference"],
  statement: ["title"],
  lyrics: ["lyric"],
  announcement: ["what", "title"],
  closing: ["title", "sub"],
  picture: ["picture"],
}

/**
 * Cleans a Hark Builder reply. An unknown kit becomes the operator's pick or the
 * default. Words in a field the role does not show are dropped. A picture id
 * Hark didn't list is dropped, and a picture slide without one becomes a point
 * slide if it has words. A scripture slide without a reference goes, since
 * words the model put there would show as scripture no Bible gave. A slide
 * with nothing in it is dropped, and so are slides past the limit.
 */
export function cleanBuilderPlan(reply: unknown, opts: BuilderOptions): BuilderPlan {
  if (
    !reply ||
    typeof reply !== "object" ||
    !Array.isArray((reply as { slides?: unknown }).slides)
  ) {
    throw new PlanError("The reply has no slides.")
  }
  const raw = reply as { kit?: unknown; series?: unknown; slides: unknown[] }
  const kit: KitId =
    opts.kit && opts.kit !== "auto" && isKitId(opts.kit)
      ? opts.kit
      : isKitId(raw.kit)
        ? raw.kit
        : DEFAULT_KIT
  const known = new Set(opts.pictures)
  const limit = Math.min(MAX_BUILDER_SLIDES, Math.max(1, opts.slides ?? MAX_BUILDER_SLIDES))

  const slides: BuilderSlide[] = []
  for (const item of raw.slides) {
    if (!item || typeof item !== "object") continue
    const r = item as Record<string, unknown>
    let role: BuilderRole = isRole(r.role) ? r.role : "point"
    const all: BuilderSlide = {
      role,
      title: str(r.title),
      sub: str(r.sub),
      kicker: str(r.kicker),
      lyric: str(r.lyric),
      reference: str(r.reference),
      what: str(r.what),
      when: str(r.when),
      where: str(r.where),
      picture: known.has(str(r.picture)) ? str(r.picture) : "",
      notes: str(r.notes),
    }
    // A picture slide with no picture to show is a point slide, if it has words.
    if (role === "picture" && !all.picture) {
      role = "point"
      all.role = role
      all.title ||= all.sub
      all.sub = ""
    }
    // A heading with nothing under it, or only itself again, reads better
    // centred than above a gap or a copy.
    const same = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase()
    if (role === "point-sub" && same(all.title, all.sub)) all.sub = ""
    if (role === "point-sub" && all.title && !all.sub) {
      role = "point"
      all.role = role
    }
    // A song slide may arrive as a title and lines.
    if (role === "lyrics" && !all.lyric) all.lyric = [all.title, all.sub].filter(Boolean).join("\n")
    // An announcement takes its event from the title when `what` is empty.
    if (role === "announcement" && !all.what) all.what = all.title
    const keep = new Set<string>(ROLE_FIELDS[role])
    const s = { ...all } as Record<string, string>
    for (const f of [
      "title",
      "sub",
      "kicker",
      "lyric",
      "reference",
      "what",
      "when",
      "where",
      "picture",
    ])
      if (!keep.has(f)) s[f] = ""
    const need = NEEDS[role]
    if (need && !need.some((f) => s[f])) continue
    if (role === "scripture" && !s.reference) continue
    slides.push(s as unknown as BuilderSlide)
    if (slides.length >= limit) break
  }
  const series = str(raw.series) || slides.find((s) => s.role === "title")?.title || ""
  return { kit, series, slides }
}
