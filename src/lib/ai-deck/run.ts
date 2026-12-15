/**
 * Runs one Hark Builder job: a deck from a brief or sermon notes. The
 * job's state is a small store that the island and the Presentations grid
 * both read. A finished deck is saved and its id kept, and nothing here opens
 * the Studio or touches Preview, On screen or Blank.
 */
import { Channel, invoke } from "@tauri-apps/api/core"
import { island, type Notice } from "@/engine/island"
import { flushPresentations, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types/presentation"
import { builderRequest, type BriefInput, type DesignRequest } from "./prompts"
import { PlanError, cleanBuilderPlan, type BuilderPlan, type KitChoice } from "./plan"
import {
  IDLE,
  useJobStore,
  type JobError,
  type JobErrorKind,
  type JobKind,
  type JobState,
  type Stage,
} from "./job-store"
import type { VerseResult } from "./verse"
import { recentKits, rememberKit } from "./recent-kits"

export { useJobStore }
export type { JobError, JobErrorKind, JobKind, JobState, Stage }

export interface JobSpec {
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

/** Everything a job needs from outside, so tests can stand in for it. */
export interface Deps {
  /** Ask for the plan. Rejects with `{ kind, retryAfter? }`, or whatever the call threw. */
  design(
    request: DesignRequest,
    jobId: string,
    onEvent: (e: { kind: string; slides?: number }) => void,
  ): Promise<string>
  cancel(jobId: string): Promise<void>
  /** Look up the verse slides in the Bible Hark has open. */
  verses(plan: BuilderPlan): Promise<VerseResult>
  /** Loads the faces the kit draws with, so text is measured in them. */
  kitFonts(kit?: import("@/lib/kits").KitId): Promise<void>
  /** Put the deck in the Presentations list. */
  save(deck: Presentation): void
  /** Null when the operator removed the deck during the write. */
  flush(deckId: string): Promise<boolean | null>
  now(): number
  newId(): string
}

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

function words(title: string, how: "working" | "failed"): string {
  return how === "working"
    ? `Hark Builder is making ${title}`
    : `Hark Builder couldn't make ${title}`
}

// ─── Errors ────────────────────────────────────────────────────────────────

const OFFLINE = "Check the internet connection and try again."
const UNAVAILABLE = "Hark Cloud isn't answering right now. Try again in a minute."
const NO_KEY = "This copy of Hark was built without the Hark Builder."
// A refused key or a request the service won't take (an empty credit balance
// answers that way too). Waiting a minute won't fix either.
const DOWN = "Hark Cloud can't build right now. Try again later."

function limitMessage(retryAfter: number | undefined): string {
  const lead = "Hark Cloud has reached its limit for now."
  if (retryAfter === undefined) return `${lead} Try again in a few minutes.`
  const minutes = Math.ceil(retryAfter / 60)
  return minutes <= 1
    ? `${lead} Try again in a minute.`
    : `${lead} Try again in about ${minutes} minutes.`
}

/** Turn what `claude_design` rejected with into the operator's words. */
export function jobError(raw: unknown): JobError | "cancelled" | "busy" {
  const e = (raw && typeof raw === "object" ? raw : {}) as {
    kind?: string
    retryAfter?: number
    name?: string
  }
  const name = e.name ?? "The notes file"
  switch (e.kind) {
    case "cancelled":
      return "cancelled"
    case "busy":
      return "busy"
    case "noKey":
      return { kind: "noKey", message: NO_KEY }
    case "offline":
      return { kind: "offline", message: OFFLINE }
    case "rateLimited":
      return { kind: "limit", message: limitMessage(e.retryAfter) }
    case "refused":
      return {
        kind: "refused",
        message: "Hark Builder wouldn't work on this. Try describing it another way.",
      }
    case "tooLong":
      return {
        kind: "tooLong",
        message: "That is too much for one go. Ask for fewer slides, or give it less to work from.",
      }
    case "badReply":
      return { kind: "invalid", message: "The answer didn't make sense. Try again." }
    case "failed":
      return { kind: "invalid", message: "The Hark Builder stopped before it finished. Try again." }
    case "auth":
    case "badRequest":
      return { kind: "unavailable", message: DOWN }
    case "notesTooBig":
      return {
        kind: "notes",
        message: `${name} is too big to read. Use a smaller file, or paste the notes in instead.`,
      }
    case "notesEmpty":
      return {
        kind: "notes",
        message: `${name} has no text in it. Check the file, or paste the notes in instead.`,
      }
    case "notesUnreadable":
      return {
        kind: "notes",
        message: `Hark can't read ${name}. Save it as UTF-8 text or paste the notes in instead.`,
      }
    case "notesRejected":
      return {
        kind: "notes",
        message: `Hark Cloud couldn't read ${name}. Save it again, or paste the notes in instead.`,
      }
    default:
      // Stalled or ran long, trouble at the service, or something Hark didn't expect.
      return { kind: "unavailable", message: UNAVAILABLE }
  }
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
      title: words(s.title, "working"),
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
      detail: s.missing.join(" ") || undefined,
      ms: 20_000,
      action: { label: "Show in Presentations", run: showInPresentations },
    }
  } else {
    const failed = s.error
    notice = {
      tone: "error",
      title: failed?.kind === "save" ? `Hark couldn't save ${s.title}` : words(s.title, "failed"),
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

async function run(
  spec: JobSpec,
  deps: Deps,
  job: { id: string; cancelled: boolean },
): Promise<void> {
  const stopped = () => job.cancelled
  let planned = false
  try {
    const expected = spec.slides
    const request = builderRequest({
      brief: spec.brief,
      slides: spec.slides,
      pictures: spec.pictures,
      notes: spec.notes,
      kit: spec.kit,
      recent: recentKits(),
    })

    setStage(spec.notes ? "notes" : "plan", null)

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

    const now = deps.now()
    let deck: Presentation
    {
      const reply = parse(text)
      const plan = cleanBuilderPlan(reply, {
        pictures: spec.pictures.map((p) => p.id),
        slides: spec.slides,
        kit: spec.kit,
      })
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
      let verses: VerseResult["verses"] = {}
      let refs: VerseResult["refs"] = {}
      let missing: string[] = []
      if (hasRefs) {
        const found = await deps.verses(plan).catch(() => ({
          verses: {},
          refs: {},
          missing: hasVerses
            ? ["Hark couldn't open the Bible. Scripture slides show only references."]
            : [],
        }))
        verses = found.verses
        refs = found.refs ?? {}
        missing = found.missing
      }
      if (stopped()) return clearJob()
      const fontErr = await fontsReady
      if (fontErr) throw fontErr
      if (hasVerses) setStage("layout", 0.93)
      const built = await buildFromBriefInSteps(
        plan,
        {
          now,
          newId: deps.newId,
          verses,
          refs,
          pictures: Object.fromEntries(
            spec.pictures.map((p) => [
              p.id,
              { src: p.src, ...(p.w && p.h ? { natural: { w: p.w, h: p.h } } : {}) },
            ]),
          ),
        },
        undefined,
        stopped,
      )
      put({ missing })
      // Cancel after the plan came back still leaves no deck.
      if (!built || stopped()) return clearJob()
      deck = built
      rememberKit(plan.kit)
    }

    if (!deck.slides.length) throw new PlanError("The deck has no slides.")
    deps.save(deck)
    put({ title: deck.title })
    await finishSave(deps, deck.id)
  } catch (raw) {
    if (stopped()) return clearJob()
    const error = failure(raw, planned)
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
    last?.onSaved?.()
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

const INVALID: JobError = { kind: "invalid", message: "The answer didn't make sense. Try again." }

/** What to tell the operator about a failure, or null when it was a Cancel. */
function failure(raw: unknown, planned: boolean): JobError | null {
  // A reply that isn't JSON, or has no slides in it.
  if (raw instanceof PlanError || raw instanceof SyntaxError) return INVALID
  // The plan came back, so the trouble is on this computer, not at the service.
  if (planned) return { kind: "invalid", message: "Hark couldn't lay out the slides. Try again." }
  const mapped = jobError(raw)
  if (mapped === "cancelled") return null
  if (mapped === "busy") {
    return {
      kind: "unavailable",
      message: "Hark Builder is already working on a deck. Try again once it is done.",
    }
  }
  return mapped
}

const parse = (text: string): unknown => JSON.parse(text)

// ─── The real thing ────────────────────────────────────────────────────────

const realDeps: Deps = {
  async design(request, jobId, onEvent) {
    const channel = new Channel<{ kind: string; slides?: number }>()
    channel.onmessage = onEvent
    return invoke<string>("claude_design", { jobId, request, onEvent: channel })
  },
  async cancel(jobId) {
    await invoke("claude_cancel", { jobId })
  },
  async verses(plan) {
    const [{ useBibleStore }, { fillVerses }, { fetchChapter }] = await Promise.all([
      import("@/stores/bible-store"),
      import("./verse"),
      import("@/lib/chapters"),
    ])
    const { activeTranslationId, translations } = useBibleStore.getState()
    const books = await invoke<import("@/types/bible").Book[]>("list_books", {
      translationId: activeTranslationId,
    })
    const translation =
      translations.find((t) => t.id === activeTranslationId)?.abbreviation ?? "this Bible"
    return fillVerses(plan, {
      books,
      translation,
      getChapter: (book, chapter) => fetchChapter(activeTranslationId, book, chapter),
    })
  },
  async kitFonts(kit) {
    const { loadKitFonts } = await import("@/lib/kit-fonts")
    await loadKitFonts(kit)
  },
  save: (deck) => usePresentationStore.getState().upsert(deck),
  async flush(deckId) {
    const saved = await flushPresentations()
    return usePresentationStore.getState().items.some((deck) => deck.id === deckId) ? saved : null
  },
  now: () => Date.now(),
  newId: () => crypto.randomUUID(),
}

/** For tests: forget everything, including a job left running. */
export function resetJobs() {
  running = null
  clearJob()
}
