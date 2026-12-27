/**
 * Runs one Hark Builder job: a deck from a brief or sermon notes, or a New look
 * for a deck the operator already has. The job's state is a small store that the island and the Presentations grid
 * both read. A finished deck is saved and its id kept, and nothing here opens
 * the Studio or touches Preview, On screen or Blank.
 */
import { island, type Notice } from "@/engine/island"
import type { Measurer } from "./measure"
import type { Presentation } from "@/types/presentation"
import { builderRequest, type BriefInput, type DesignRequest } from "./prompts"
import { PlanError, cleanBuilderPlan, type BuilderPlan, type KitChoice } from "./plan"
import { IDLE, useJobStore, type JobKind, type JobState, type Stage } from "./job-store"
import { realDeps, type Deps } from "./job-deps"
import { failure } from "./job-errors"
import type { VerseResult } from "./verse"
import { recentKits, rememberKit } from "./recent-kits"

export { useJobStore }

export interface BuilderSpec {
  kind: "builder"
  /** What the deck is for. May be empty when notes are attached. */
  brief: string
  /** Absent for Auto. */
  slides?: number
  pictures: BriefInput["pictures"]
  /** Path to the sermon notes. */
  notes?: string
  /** What the island calls the deck while it is made. */
  title?: string
  /** The operator's kit, or `auto` (the default) to let the model choose. */
  kit?: KitChoice
  onSaved?: () => void
}

/** Redesign a deck that is already in the library. The result is a new deck. */
export interface NewLookSpec {
  kind: "newLook"
  deck: Presentation
  /** How it should feel, in the operator's words. */
  feel?: string
  /** Makes the ruler for the words. The slide renderer is it, and the engine can't reach that. */
  measure: () => Promise<Measurer>
}

export type JobSpec = BuilderSpec | NewLookSpec

const NOTICE = "hark-builder"

/** Where the notes live, as the operator knows them: the file name without its extension. */
function notesName(path: string): string {
  const file = path.split(/[\\/]/).at(-1) ?? path
  return file.replace(/\.[^.]*$/, "") || file
}

const LINES: Record<Stage, string> = {
  notes: "Reading your notes",
  plan: "Planning the slides",
  layout: "Laying out slides",
  verses: "Adding the verses",
  save: "Saving the presentation",
}

function words(kind: JobKind, title: string, how: "working" | "failed"): string {
  if (kind === "newLook") {
    return how === "working"
      ? `Hark Builder is redesigning ${title}`
      : `Hark Builder couldn't redesign ${title}`
  }
  return how === "working"
    ? `Hark Builder is making ${title}`
    : `Hark Builder couldn't make ${title}`
}

// ─── The store and the island ─────────────────────────────────────────────

let last: JobSpec | null = null
let running: { id: string; cancelled: boolean; announced: string } | null = null
/** The deps of the job running or last run, so Cancel and Try again use the same ones. */
let current: Deps | null = null

function put(patch: Partial<JobState>) {
  useJobStore.setState(patch)
}

/** Show the job in the island. Updates that change no words are not read out again. */
function announce() {
  const s = useJobStore.getState()
  if (s.phase === "idle" || !s.kind) return island.clearNotice(NOTICE)
  const base = { id: NOTICE }
  let notice: Omit<Notice, "id">
  if (s.phase === "running") {
    // A new count of slides changes the line often. Only a new stage is read out.
    const spoken = `${s.title}|${s.stage}|${s.cancelling}`
    notice = {
      tone: "busy",
      title: words(s.kind, s.title, "working"),
      detail: s.cancelling ? "Cancelling" : s.line,
      progress: s.progress,
      quiet: running?.announced === spoken,
      ...(s.cancelling || s.stage === "save"
        ? {}
        : { action: { label: "Cancel", run: cancelJob } }),
    }
    if (running) running.announced = spoken
  } else if (s.phase === "done") {
    notice = {
      tone: s.missing.length ? "warn" : "success",
      title: s.missing.length ? `Check the verses in ${s.title}` : `${s.title} is ready`,
      detail:
        s.kind === "newLook" ? "The original is unchanged." : s.missing.join(" ") || undefined,
      ms: 20_000,
      action: { label: "Show in Presentations", run: showInPresentations },
    }
  } else {
    const failed = s.error
    notice = {
      tone: "error",
      title:
        failed?.kind === "save"
          ? `Hark couldn't save ${s.title}`
          : words(s.kind, s.title, "failed"),
      detail: failed?.message,
      amberIcon: true,
      // Without a key, trying again can't work.
      ...(failed?.kind === "noKey"
        ? {}
        : {
            action: { label: failed?.kind === "save" ? "Retry save" : "Try again", run: retryJob },
          }),
    }
  }
  island.notify({ ...base, ...notice })
}

function showInPresentations() {
  void import("@/search/library").then(({ library }) => library.open("slides"))
}

/** Forget a finished or failed job and take it out of the island. */
export function dismissJob() {
  if (running || useJobStore.getState().phase === "running") return
  clearJob()
}

function clearJob() {
  last = null
  current = null
  put(IDLE)
  island.clearNotice(NOTICE)
}

// ─── The runner ────────────────────────────────────────────────────────────

function derivedTitle(spec: JobSpec): string {
  if (spec.kind === "newLook") return spec.deck.title
  const given = spec.title?.trim()
  if (given) return given
  const line = spec.brief.trim().split(/\n/)[0]?.trim() ?? ""
  if (line) return line.length > 40 ? `${line.slice(0, 39).trimEnd()}…` : line
  return spec.notes ? notesName(spec.notes) : "your deck"
}

function setStage(stage: Stage, progress: number | null, slides = 0, expected?: number) {
  let line = LINES[stage]
  if (stage === "plan" && slides > 0) {
    line =
      expected === undefined
        ? `${line}, ${slides} so far`
        : `${line}, ${Math.min(slides, expected)} of ${expected}`
  }
  put({ stage, line, progress })
  announce()
}

/**
 * Start a job. Returns null when one is already running, after telling the
 * operator. Otherwise it returns a promise that settles when the job is done,
 * failed or cancelled, and never rejects.
 */
export function startJob(spec: JobSpec, deps: Deps = realDeps): Promise<void> | null {
  if (running || useJobStore.getState().phase === "running") {
    island.notify({
      id: "hark-builder-busy",
      tone: "info",
      title: "Hark Builder is already working on a deck",
      detail: "Wait for it to finish, or cancel it first.",
    })
    return null
  }
  last = spec
  current = deps
  const job = { id: deps.newId(), cancelled: false, announced: "" }
  running = job
  put({
    ...IDLE,
    phase: "running",
    kind: spec.kind,
    title: derivedTitle(spec),
  })
  return run(spec, deps, job).finally(() => {
    if (running === job) running = null
  })
}

/** Press Try again on a failed job, with the same inputs. */
export function retryJob(deps?: Deps): Promise<void> | null {
  const s = useJobStore.getState()
  if (s.phase !== "failed" || !last) return null
  const depsToUse = deps ?? current ?? realDeps
  if (s.error?.kind === "save" && s.deckId) return finishSave(depsToUse, s.deckId)
  return startJob(last, depsToUse)
}

/** Stop the running job. Nothing is saved. */
export function cancelJob() {
  const job = running
  if (!job || job.cancelled || useJobStore.getState().stage === "save") return
  job.cancelled = true
  put({ cancelling: true })
  announce()
  const stage = useJobStore.getState().stage
  // Once the plan is back there is nothing left on the service to stop.
  if (stage === "notes" || stage === "plan") {
    void (current ?? realDeps).cancel(job.id).catch(() => {})
  }
}

/** Lay the plan out as a deck, with its verses looked up. Null when the operator cancelled. */
async function layOut(
  plan: BuilderPlan,
  spec: BuilderSpec,
  deps: Deps,
  now: number,
  stopped: () => boolean,
): Promise<Presentation | null> {
  const hasVerses = plan.slides.some((s) => s.role === "scripture" && s.reference)
  const hasRefs = hasVerses || plan.slides.some((s) => s.role === "title" && s.reference)
  // The plan is back, so the stage moves on now. Cancel reads it to know
  // there is nothing left to stop at the service.
  setStage(hasVerses ? "verses" : "layout", 0.88)
  const { buildFromBriefInSteps } = await import("./build-kit")
  const fontsReady = deps.kitFonts(plan.kit).then(
    () => null,
    (err: unknown) => err,
  )
  let found: VerseResult = { verses: {}, missing: [] }
  if (hasRefs) {
    found = await deps.verses(plan).catch(() => ({
      verses: {},
      missing: hasVerses
        ? ["Hark couldn't open the Bible. Scripture slides show only references."]
        : [],
    }))
  }
  if (stopped()) return null
  const fontErr = await fontsReady
  if (fontErr) throw fontErr
  if (hasVerses) setStage("layout", 0.93)
  const pictures = spec.pictures.map(
    (p) => [p.id, { src: p.src, ...(p.w && p.h ? { natural: { w: p.w, h: p.h } } : {}) }] as const,
  )
  const built = await buildFromBriefInSteps(
    plan,
    {
      now,
      newId: deps.newId,
      verses: found.verses,
      refs: found.refs ?? {},
      pictures: Object.fromEntries(pictures),
    },
    undefined,
    stopped,
  )
  put({ missing: found.missing })
  return built
}

interface Task {
  request: DesignRequest
  /** How many slides the reply should have, when that is known. */
  expected?: number
  /** Turn the reply into a deck. Null when the operator cancelled. */
  finish(reply: string): Promise<Presentation | null>
}

function builderTask(spec: BuilderSpec, deps: Deps, stopped: () => boolean): Task {
  return {
    request: builderRequest({
      brief: spec.brief,
      slides: spec.slides,
      pictures: spec.pictures,
      notes: spec.notes,
      kit: spec.kit,
      recent: recentKits(),
    }),
    expected: spec.slides,
    async finish(reply) {
      const now = deps.now()
      const plan = cleanBuilderPlan(parse(reply), {
        pictures: spec.pictures.map((p) => p.id),
        slides: spec.slides,
        kit: spec.kit,
      })
      const deck = await layOut(plan, spec, deps, now, stopped)
      if (deck && !stopped()) rememberKit(plan.kit)
      return deck
    },
  }
}

async function newLookTask(spec: NewLookSpec, deps: Deps, stopped: () => boolean): Promise<Task> {
  const [{ extract }, { newLookRequest }] = await Promise.all([
    import("./extract"),
    import("./look-prompts"),
  ])
  const ex = extract(spec.deck)
  if (!ex.shown) throw { kind: "nothingToShow" }
  return {
    request: newLookRequest(ex, spec.feel ?? ""),
    expected: ex.shown,
    async finish(reply) {
      setStage("layout", 0.88)
      const now = deps.now()
      const [{ cleanPlan }, { buildNewLook }] = await Promise.all([
        import("./look-plan"),
        import("./new-look"),
      ])
      const { plan } = cleanPlan(parse(reply), ex)
      if (stopped()) return null
      return deps.finish(
        buildNewLook(spec.deck, ex, plan, { now, newId: deps.newId }),
        spec.measure,
        stopped,
      )
    },
  }
}

async function run(
  spec: JobSpec,
  deps: Deps,
  job: { id: string; cancelled: boolean },
): Promise<void> {
  const stopped = () => job.cancelled
  let planned = false
  try {
    setStage(spec.kind === "builder" && spec.notes ? "notes" : "plan", null)
    const task =
      spec.kind === "newLook"
        ? await newLookTask(spec, deps, stopped)
        : builderTask(spec, deps, stopped)
    if (stopped()) return clearJob()
    const { request, expected } = task

    let slides = 0
    const text = await deps.design(request, job.id, (e) => {
      if (running !== job || planned || stopped() || e.kind !== "progress") return
      slides = e.slides ?? slides
      // The first slide started means the notes are read and the model is planning.
      const share = expected ? Math.min(0.85, 0.05 + 0.8 * (slides / expected)) : null
      setStage("plan", share, slides, expected)
    })
    planned = true
    if (stopped()) return clearJob()

    const deck = await task.finish(text)
    // Cancel after the plan came back still leaves no deck.
    if (!deck || stopped()) return clearJob()
    if (!deck.slides.length) throw new PlanError("The deck has no slides.")
    deps.save(deck)
    put({ title: deck.title })
    await finishSave(deps, deck.id)
  } catch (raw) {
    if (stopped()) return clearJob()
    const error = failure(raw, planned, spec.kind)
    if (!error) return clearJob()
    put({ phase: "failed", error, stage: null, line: "", progress: null })
    announce()
  }
}

async function finishSave(deps: Deps, deckId: string) {
  put({ phase: "running", deckId, error: null })
  setStage("save", 0.98)
  const saved = await deps.flush(deckId).catch(() => false)
  if (saved === null) return clearJob()
  if (saved) {
    put({ phase: "done", stage: null, line: "", progress: 1 })
    if (last?.kind === "builder") last.onSaved?.()
    last = null
    current = null
  } else {
    put({
      phase: "failed",
      stage: null,
      line: "",
      progress: null,
      error: {
        kind: "save",
        message: "The presentation is in memory. Retry saving before closing Hark.",
      },
    })
  }
  announce()
}

const parse = (text: string): unknown => JSON.parse(text)

/** For tests: forget everything, including a job left running. */
export function resetJobs() {
  running = null
  clearJob()
}
