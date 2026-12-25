/**
 * Builds a Hark Builder deck from a cleaned plan and a series kit. The model
 * wrote the words and chose a role for each slide. The kit places everything:
 * the frame, the type, the lockup and the fitting. A scripture slide is filled
 * from the Bible, one verse per slide.
 */
import { PRESENTATION_VERSION, SLIDE_H, SLIDE_W } from "@/types/presentation"
import type { Presentation, Slide } from "@/types/presentation"
import { Rotation, kitMaster, kitSlide, pictureSlide } from "@/lib/kits/deck"
import type { KitOptions, SlideWords } from "@/lib/kits/deck"
import { KITS } from "@/lib/kits"
import type { FrameRole } from "@/lib/kits"
import type { BuilderPlan, BuilderSlide } from "./plan"

/** The model the Rust side asks (`hark_claude::MODEL`), recorded in the deck's origin. */
export const MODEL = "claude-sonnet-5-5"

/** A photo the operator picked, by the id Hark listed it under. */
export interface BriefPicture {
  src: string
  natural?: { w: number; h: number }
}

/** What `verse.ts` found for a scripture slide: one entry per slide the reference makes. */
export interface VerseFill {
  /** The verse, or part of one. */
  text: string
  /** The reference to show: the Bible's own form for this verse. */
  reference: string
}

export interface BriefOptions {
  now: number
  /** Makes ids. Defaults to random UUIDs. Tests pass a counter. */
  newId?: () => string
  pictures: Record<string, BriefPicture>
  /** By slide number in the plan, 0-based. */
  verses?: Record<number, VerseFill[]>
  /** Normalized references for non-scripture slides, by 0-based slide index. */
  refs?: Record<number, string>
  /** Text measuring for fitting. Defaults to the canvas where there is one. */
  meter?: KitOptions["meter"]
}

const ROLE_OF: Record<string, FrameRole | undefined> = {
  title: "title",
  point: "point",
  "point-sub": "point-sub",
  scripture: "scripture",
  statement: "statement",
  lyrics: "lyrics",
  announcement: "announcement",
  closing: "closing",
  blank: "blank-bg",
}

function wordsOf(s: BuilderSlide): SlideWords {
  return {
    title: s.title,
    sub: s.sub,
    kicker: s.kicker,
    lyric: s.lyric,
    reference: s.reference,
    what: s.what,
    when: s.when,
    where: s.where,
  }
}

/** A deck from a typed brief. Slots hold words, which are copied in as written. */
export function buildFromBrief(plan: BuilderPlan, opts: BriefOptions): Presentation {
  const steps = briefSteps(plan, opts)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/**
 * The same deck, giving the main thread back about every frame. Laying out a
 * long notes deck takes a second or more on a slow laptop, and a Show pressed
 * meanwhile must not wait for it. Null when `stopped` says so after a pause,
 * so a Cancel stops the layout too.
 */
export async function buildFromBriefInSteps(
  plan: BuilderPlan,
  opts: BriefOptions,
  pause: () => Promise<void> = () => new Promise((r) => setTimeout(r, 0)),
  stopped: () => boolean = () => false,
): Promise<Presentation | null> {
  const steps = briefSteps(plan, opts)
  let since = performance.now()
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() - since > STEP_MS) {
      await pause()
      if (stopped()) return null
      since = performance.now()
    }
  }
}

/** How long the stepped build works before it gives the main thread back. */
const STEP_MS = 12

/** Lays out one plan slide per step and returns the deck at the end. */
function* briefSteps(plan: BuilderPlan, opts: BriefOptions): Generator<void, Presentation> {
  const newId = opts.newId ?? (() => crypto.randomUUID())
  const kit = KITS[plan.kit]
  const rotation = new Rotation()
  const base: KitOptions = { rotation, newId, series: plan.series, meter: opts.meter }
  const slides: Slide[] = []
  const add = (made: Slide[], notes: string) => {
    if (notes && made.length) made[0] = { ...made[0]!, notes: [notes, ...(made[0]!.notes ?? [])] }
    slides.push(...made)
  }

  for (const [i, s] of plan.slides.entries()) {
    yield
    if (s.role === "picture") {
      const pic = opts.pictures[s.picture]
      if (pic) {
        add(
          [
            pictureSlide(plan.kit, pic.src, s.sub || s.title, {
              ...base,
              rotation: undefined,
              natural: pic.natural,
            }),
          ],
          s.notes,
        )
        continue
      }
    }
    const role = ROLE_OF[s.role] ?? "point"
    if (s.role === "scripture") {
      // The model never writes Bible text. The slide shows what the Bible holds, or the reference alone.
      const parts = opts.verses?.[i]
      if (parts?.length) {
        // A long range is many slides, so each verse is its own step.
        const made: Slide[] = []
        for (const p of parts) {
          made.push(
            ...kitSlide(plan.kit, "scripture", { verse: p.text, reference: p.reference }, base),
          )
          yield
        }
        add(made, s.notes)
      } else {
        add(kitSlide(plan.kit, "scripture", { reference: s.reference }, base), s.notes)
      }
      continue
    }
    const words = opts.refs?.[i] ? { ...wordsOf(s), reference: opts.refs[i] } : wordsOf(s)
    add(kitSlide(plan.kit, role, words, base), s.notes)
  }

  const title = plan.series || plan.slides.find((s) => s.role === "title")?.title || "New deck"
  return {
    id: newId(),
    title,
    size: { w: SLIDE_W, h: SLIDE_H },
    master: kitMaster(kit),
    slides,
    createdAt: opts.now,
    updatedAt: opts.now,
    version: PRESENTATION_VERSION,
    origin: { kind: "claude", model: MODEL, at: opts.now },
  }
}
