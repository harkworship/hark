import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { island } from "@/engine/island"
import type { Presentation } from "@/types/presentation"
// Loaded up front, where there is no time limit. A job asks for it as it runs.
import "./build-kit"
import {
  cancelJob,
  dismissJob,
  resetJobs,
  retryJob,
  startJob,
  useJobStore,
  type BuilderSpec,
  type JobSpec,
} from "./run"
import type { Deps } from "./job-deps"
import { jobError } from "./job-errors"
import { fakeMeasurer } from "./look-test-helpers"
import { messyDeck, sermonDeck } from "./test-decks"

const slideOf = (over: Record<string, unknown> = {}) => ({
  role: "title",
  title: "Hope",
  sub: "",
  kicker: "",
  lyric: "",
  reference: "",
  what: "",
  when: "",
  where: "",
  picture: "",
  notes: "",
  ...over,
})
const NEW_LOOK_REPLY = JSON.stringify({
  look: {},
  slides: [
    {
      layout: "bullets",
      title: ["P1"],
      body: [],
      second: [],
      picture: [],
      table: [],
      chart: [],
      notes: [],
    },
  ],
})

const builderReply = (...slides: Record<string, unknown>[]) =>
  JSON.stringify({ kit: "linocut", series: "Hope", slides })

function defer<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}

type Event = { kind: string; slides?: number }

function harness(over: Partial<Deps> = {}) {
  const gate = defer<string>()
  const saved: Presentation[] = []
  let onEvent: (e: Event) => void = () => {}
  let n = 0
  const deps: Deps = {
    design: vi.fn((_req, _id, cb) => {
      onEvent = cb
      return gate.promise
    }),
    cancel: vi.fn(async () => {}),
    verses: vi.fn(async () => ({ verses: {}, missing: [] })),
    kitFonts: vi.fn(async () => {}),
    finish: vi.fn(async (deck: Presentation) => deck),
    save: vi.fn((d: Presentation) => void saved.push(d)),
    flush: vi.fn(async () => true),
    now: () => 1000,
    newId: () => `id-${++n}`,
    ...over,
  }
  return { deps, gate, saved, send: (e: Event) => onEvent(e) }
}

/** New look loads its own code before it asks for the plan. */
const asked = (h: { deps: Deps }) => vi.waitFor(() => expect(h.deps.design).toHaveBeenCalled())

const measure = () => Promise.resolve(fakeMeasurer)
const newLook = (): JobSpec => ({ kind: "newLook", deck: sermonDeck(), measure })
const builder = (over: Partial<BuilderSpec> = {}): BuilderSpec => ({
  kind: "builder",
  brief: "Easter morning",
  pictures: [],
  ...over,
})

/** Every line the job showed, in order, without repeats. */
function watchLines() {
  const lines: string[] = []
  const stop = useJobStore.subscribe((s) => {
    if (s.line && lines.at(-1) !== s.line) lines.push(s.line)
  })
  return { lines, stop }
}

const notice = () => island.get().notice
const failedNotice = () => island.get().errors[0]

beforeEach(() => {
  vi.useFakeTimers()
  island.reset()
  resetJobs()
})
afterEach(() => {
  resetJobs()
  island.reset()
  vi.useRealTimers()
})

describe("a New look job", () => {
  it("shows progress in the store and the island, then saves the deck and records its id", async () => {
    const h = harness()
    const done = startJob(newLook(), h.deps)

    expect(useJobStore.getState()).toMatchObject({
      phase: "running",
      kind: "newLook",
      title: "Why We Give",
      stage: "plan",
      line: "Planning the slides",
    })
    expect(notice()).toMatchObject({
      tone: "busy",
      title: "Hark Builder is redesigning Why We Give",
      detail: "Planning the slides",
      action: { label: "Cancel" },
    })

    await asked(h)
    h.send({ kind: "progress", slides: 2 })
    const mid = useJobStore.getState()
    expect(mid.line).toBe("Planning the slides, 2 of 4")
    expect(mid.progress).toBeGreaterThan(0)
    expect(mid.progress).toBeLessThan(1)
    expect(notice()).toMatchObject({
      detail: "Planning the slides, 2 of 4",
      progress: mid.progress,
    })

    h.gate.resolve(NEW_LOOK_REPLY)
    await done

    expect(h.saved).toHaveLength(1)
    const deck = h.saved[0]
    expect(deck.origin).toMatchObject({ kind: "claude", from: "sermon", at: 1000 })
    expect(useJobStore.getState()).toMatchObject({ phase: "done", deckId: deck.id })
    expect(notice()).toMatchObject({
      tone: "success",
      title: `${deck.title} is ready`,
      detail: "The original is unchanged.",
      action: { label: "Show in Presentations" },
    })
    expect(h.deps.cancel).not.toHaveBeenCalled()
  })

  it("keeps a progress count above the expected one from reading past it", async () => {
    const h = harness()
    void startJob(newLook(), h.deps)
    await asked(h)
    h.send({ kind: "progress", slides: 9 })
    expect(useJobStore.getState().line).toBe("Planning the slides, 4 of 4")
    expect(useJobStore.getState().progress).toBeLessThan(1)
  })

  it("does not read out every new slide count, only a new stage", async () => {
    const h = harness()
    void startJob(newLook(), h.deps)
    await asked(h)
    const said = island.get().said
    expect(said).toContain("Hark Builder is redesigning Why We Give")
    h.send({ kind: "progress", slides: 1 })
    h.send({ kind: "progress", slides: 2 })
    h.send({ kind: "progress", slides: 3 })
    expect(island.get().said).toBe(said)
    expect(notice()?.detail).toBe("Planning the slides, 3 of 4")
  })

  it("leaves the original deck as it was", async () => {
    const source = sermonDeck()
    const before = JSON.stringify(source)
    const h = harness()
    const done = startJob({ kind: "newLook", deck: source, feel: "warm", measure }, h.deps)
    h.gate.resolve(NEW_LOOK_REPLY)
    await done
    expect(JSON.stringify(source)).toBe(before)
    expect(h.saved[0].id).not.toBe(source.id)
  })

  it("says there is nothing to redesign when every slide is hidden", async () => {
    const deck = messyDeck()
    deck.slides = deck.slides.map((s) => ({ ...s, hidden: true }))
    const h = harness()
    await startJob({ kind: "newLook", deck, measure }, h.deps)
    expect(h.deps.design).not.toHaveBeenCalled()
    expect(failedNotice()).toMatchObject({
      title: "Hark Builder couldn't redesign Messy",
      detail: "Every slide in this deck is hidden or empty, so there is nothing to redesign.",
    })
  })

  it("leaves no deck when Cancel comes while the words are being fitted", async () => {
    const fitting = defer<Presentation | null>()
    const h = harness({ finish: vi.fn(() => fitting.promise) })
    const done = startJob(newLook(), h.deps)
    await asked(h)
    h.gate.resolve(NEW_LOOK_REPLY)
    await vi.waitFor(() => expect(h.deps.finish).toHaveBeenCalled())
    cancelJob()
    fitting.resolve(null)
    await done
    expect(h.saved).toEqual([])
    expect(useJobStore.getState().phase).toBe("idle")
  })
})

describe("a Hark Builder job", () => {
  it("shows the notes stage first when notes are attached, then planning, verses and layout", async () => {
    const h = harness({
      verses: vi.fn(async () => ({
        verses: { 1: [{ text: "For God so loved the world", reference: "John 3:16" }] },
        missing: [],
      })),
    })
    const { lines, stop } = watchLines()
    const done = startJob(
      builder({ notes: "/home/me/Easter Sermon.docx", title: "Easter" }),
      h.deps,
    )
    expect(notice()).toMatchObject({
      title: "Hark Builder is making Easter",
      detail: "Reading your notes",
    })
    expect(h.deps.design).toHaveBeenCalledWith(
      expect.objectContaining({ notes: "/home/me/Easter Sermon.docx" }),
      expect.any(String),
      expect.any(Function),
    )

    h.send({ kind: "progress", slides: 1 })
    h.gate.resolve(
      builderReply(slideOf(), slideOf({ role: "scripture", title: "", reference: "John 3:16" })),
    )
    await done
    stop()

    expect(lines).toEqual([
      "Reading your notes",
      "Planning the slides, 1 so far",
      "Adding the verses",
      "Laying out slides",
      "Saving the presentation",
    ])
    expect(h.deps.verses).toHaveBeenCalledTimes(1)
    expect(h.saved).toHaveLength(1)
    expect(h.saved[0].origin).toMatchObject({ kind: "claude" })
    expect(h.saved[0].origin).not.toHaveProperty("from")
    expect(useJobStore.getState().deckId).toBe(h.saved[0].id)
  })

  it("leaves the notes stage out when there are no notes, and the verses stage when there are none", async () => {
    const h = harness()
    const { lines, stop } = watchLines()
    const done = startJob(builder(), h.deps)
    h.gate.resolve(builderReply(slideOf(), slideOf({ title: "Grace" })))
    await done
    stop()
    expect(lines).toEqual(["Planning the slides", "Laying out slides", "Saving the presentation"])
    expect(h.deps.verses).not.toHaveBeenCalled()
  })

  it("counts toward the number the operator asked for", () => {
    const h = harness()
    void startJob(builder({ slides: 8 }), h.deps)
    h.send({ kind: "progress", slides: 3 })
    expect(useJobStore.getState().line).toBe("Planning the slides, 3 of 8")
    expect(h.deps.design).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.stringContaining("Make exactly 8 slides.") }),
      expect.any(String),
      expect.any(Function),
    )
  })

  it("keeps a progress count above the asked-for one from reading past it", () => {
    const h = harness()
    void startJob(builder({ slides: 4 }), h.deps)
    h.send({ kind: "progress", slides: 9 })
    expect(useJobStore.getState().line).toBe("Planning the slides, 4 of 4")
    expect(useJobStore.getState().progress).toBeLessThan(1)
  })

  it("does not read out every new slide count, only a new stage", () => {
    const h = harness()
    void startJob(builder({ brief: "Easter", slides: 4 }), h.deps)
    const said = island.get().said
    expect(said).toContain("Hark Builder is making Easter")
    h.send({ kind: "progress", slides: 1 })
    h.send({ kind: "progress", slides: 2 })
    h.send({ kind: "progress", slides: 3 })
    expect(island.get().said).toBe(said)
    expect(notice()).toMatchObject({
      detail: "Planning the slides, 3 of 4",
      action: { label: "Cancel" },
    })
  })

  it("names the job from the first line of the brief, or from the notes file, or neutrally", () => {
    const names: string[] = []
    for (const spec of [
      builder({ brief: "Welcome slides for a baptism service\nWarm and simple" }),
      builder({ brief: "", notes: "C:\\Users\\me\\Luke 15.pdf" }),
      builder({ brief: "", pictures: [{ id: "Y1", src: "deck-media/000000000000000a.jpg" }] }),
      builder({ brief: "An extremely long description of a sermon that goes on and on and on" }),
    ]) {
      resetJobs()
      void startJob(spec, harness().deps)
      names.push(useJobStore.getState().title)
    }
    expect(names).toEqual([
      "Welcome slides for a baptism service",
      "Luke 15",
      "your deck",
      "An extremely long description of a serm…",
    ])
  })

  it("keeps the reference and warns if the Bible cannot be opened", async () => {
    const h = harness({ verses: vi.fn().mockRejectedValue(new Error("Bible unavailable")) })
    const done = startJob(builder(), h.deps)
    h.gate.resolve(builderReply(slideOf({ role: "scripture", reference: "John 3:16" })))
    await done
    expect(h.saved).toHaveLength(1)
    expect(JSON.stringify(h.saved[0].slides)).toMatch(/John 3:16/i)
    expect(notice()).toMatchObject({ tone: "warn", detail: expect.stringContaining("Bible") })
  })

  it("puts the verses Hark couldn't find on the done notice", async () => {
    const h = harness({
      verses: vi.fn(async () => ({
        verses: {},
        missing: [
          "Hark couldn't find Hezekiah 4:2 in the KJV, so that slide shows only the reference.",
        ],
      })),
    })
    const done = startJob(builder(), h.deps)
    h.gate.resolve(
      builderReply(slideOf(), slideOf({ role: "scripture", title: "", reference: "Hezekiah 4:2" })),
    )
    await done
    expect(notice()?.detail).toContain("Hezekiah 4:2")
    expect(notice()?.detail).not.toContain("original")
  })
})

describe("cancel", () => {
  it("calls claude_cancel with the job's id and leaves no deck", async () => {
    const h = harness()
    const done = startJob(builder(), h.deps)
    const id = vi.mocked(h.deps.design).mock.calls[0][1]

    cancelJob()
    expect(h.deps.cancel).toHaveBeenCalledWith(id)
    expect(useJobStore.getState().cancelling).toBe(true)
    expect(notice()).toMatchObject({ tone: "busy", detail: "Cancelling" })
    expect(notice()?.action).toBeUndefined()

    h.gate.reject({ kind: "cancelled" })
    await done

    expect(h.deps.save).not.toHaveBeenCalled()
    expect(useJobStore.getState()).toMatchObject({ phase: "idle", deckId: null, error: null })
    expect(notice()).toBeNull()
    expect(island.get().errors).toEqual([])
  })

  it("pressing Cancel on the island's button does the same", async () => {
    const h = harness()
    const done = startJob(builder(), h.deps)
    notice()?.action?.run()
    h.gate.reject({ kind: "cancelled" })
    await done
    expect(h.deps.cancel).toHaveBeenCalledTimes(1)
    expect(h.deps.save).not.toHaveBeenCalled()
  })

  it("still leaves no deck when Cancel comes after the plan was back, and has nothing to stop at the service", async () => {
    const loading = defer<void>()
    const h = harness({ kitFonts: vi.fn(() => loading.promise) })
    const done = startJob(builder(), h.deps)
    h.gate.resolve(builderReply(slideOf()))
    await vi.waitFor(() => expect(h.deps.kitFonts).toHaveBeenCalled())

    cancelJob()
    loading.resolve()
    await done

    expect(h.deps.cancel).not.toHaveBeenCalled()
    expect(h.deps.save).not.toHaveBeenCalled()
    expect(useJobStore.getState().phase).toBe("idle")
    expect(notice()).toBeNull()
  })

  it("does nothing when no job is running", () => {
    expect(() => cancelJob()).not.toThrow()
    expect(useJobStore.getState().phase).toBe("idle")
  })

  it("a cancel that the service reports after the reply came back is still a cancel", async () => {
    const h = harness()
    const done = startJob(builder(), h.deps)
    cancelJob()
    h.gate.reject({ kind: "unavailable" })
    await done
    expect(useJobStore.getState().phase).toBe("idle")
    expect(island.get().errors).toEqual([])
  })
})

describe("errors", () => {
  const cases: [string, unknown, string, JobSpec][] = [
    ["offline", { kind: "offline" }, "Check the internet connection and try again.", builder()],
    [
      "timed out",
      { kind: "timedOut" },
      "Hark Cloud isn't answering right now. Try again in a minute.",
      builder(),
    ],
    [
      "refused key",
      { kind: "auth" },
      "Hark Cloud can't build right now. Try again later.",
      builder(),
    ],
    [
      "server trouble",
      { kind: "unavailable" },
      "Hark Cloud isn't answering right now. Try again in a minute.",
      builder(),
    ],
    [
      "something unexpected",
      "boom",
      "Hark Cloud isn't answering right now. Try again in a minute.",
      builder(),
    ],
    [
      "limit with a wait",
      { kind: "rateLimited", retryAfter: 290 },
      "Hark Cloud has reached its limit for now. Try again in about 5 minutes.",
      builder(),
    ],
    [
      "limit with a short wait",
      { kind: "rateLimited", retryAfter: 20 },
      "Hark Cloud has reached its limit for now. Try again in a minute.",
      builder(),
    ],
    [
      "limit with no wait given",
      { kind: "rateLimited" },
      "Hark Cloud has reached its limit for now. Try again in a few minutes.",
      builder(),
    ],
    [
      "no key",
      { kind: "noKey" },
      "This copy of Hark was built without the Hark Builder.",
      builder(),
    ],
    [
      "refused, builder",
      { kind: "refused" },
      "Hark Builder wouldn't work on this. Try describing it another way.",
      builder(),
    ],
    [
      "refused, new look",
      { kind: "refused" },
      "Hark Builder wouldn't work on this deck. Try it with a different feel.",
      newLook(),
    ],
    [
      "too long, new look",
      { kind: "tooLong" },
      "This deck is too long for one go. Try a shorter one, or split it.",
      newLook(),
    ],
    [
      "too long",
      { kind: "tooLong" },
      "That is too much for one go. Ask for fewer slides, or give it less to work from.",
      builder(),
    ],
    ["bad reply", { kind: "badReply" }, "The answer didn't make sense. Try again.", builder()],
    [
      "notes too big",
      { kind: "notesTooBig", name: "Sermon.docx" },
      "Sermon.docx is too big to read. Use a smaller file, or paste the notes in instead.",
      builder({ notes: "/x/Sermon.docx" }),
    ],
    [
      "notes empty",
      { kind: "notesEmpty", name: "Sermon.docx" },
      "Sermon.docx has no text in it. Check the file, or paste the notes in instead.",
      builder({ notes: "/x/Sermon.docx" }),
    ],
    [
      "notes unreadable",
      { kind: "notesUnreadable", name: "Sermon.txt" },
      "Hark can't read Sermon.txt. Save it as UTF-8 text or paste the notes in instead.",
      builder({ notes: "/x/Sermon.txt" }),
    ],
    [
      "notes rejected",
      { kind: "notesRejected", name: "Sermon.pdf" },
      "Hark Cloud couldn't read Sermon.pdf. Save it again, or paste the notes in instead.",
      builder({ notes: "/x/Sermon.pdf" }),
    ],
  ]

  it.each(cases)("%s", async (_, rejection, message, spec) => {
    const h = harness()
    const done = startJob(spec, h.deps)
    await asked(h)
    h.gate.reject(rejection)
    await done

    expect(useJobStore.getState().phase).toBe("failed")
    expect(useJobStore.getState().error?.message).toBe(message)
    expect(h.deps.save).not.toHaveBeenCalled()
    expect(failedNotice()).toMatchObject({
      tone: "error",
      detail: message,
      amberIcon: true,
    })
    expect(failedNotice().title).toMatch(
      spec.kind === "newLook"
        ? /^Hark Builder couldn't redesign Why We Give$/
        : /^Hark Builder couldn't make /,
    )
  })

  it("offers Try again, except when this copy of Hark has no key", async () => {
    for (const [rejection, offered] of [
      [{ kind: "offline" }, true],
      [{ kind: "noKey" }, false],
    ] as const) {
      resetJobs()
      island.reset()
      const h = harness()
      const done = startJob(builder(), h.deps)
      h.gate.reject(rejection)
      await done
      expect(failedNotice().action?.label).toBe(offered ? "Try again" : undefined)
    }
  })

  it("treats a reply that isn't JSON, or has no slides, as an answer that made no sense", async () => {
    for (const reply of [
      "not json at all",
      "{}",
      JSON.stringify({ slides: "none" }),
      builderReply(),
      builderReply(slideOf({ role: "scripture", reference: "" })),
    ]) {
      resetJobs()
      const h = harness()
      const done = startJob(builder(), h.deps)
      h.gate.resolve(reply)
      await done
      expect(h.saved).toHaveLength(0)
      expect(useJobStore.getState().error).toEqual({
        kind: "invalid",
        message: "The answer didn't make sense. Try again.",
      })
    }
  })

  it("tells trouble laying out the slides as its own, not as the service being down", async () => {
    const h = harness({ kitFonts: vi.fn(async () => Promise.reject(new Error("measure failed"))) })
    const done = startJob(builder(), h.deps)
    h.gate.resolve(builderReply(slideOf()))
    await done
    expect(h.deps.save).not.toHaveBeenCalled()
    expect(useJobStore.getState()).toMatchObject({
      phase: "failed",
      error: { message: "Hark couldn't lay out the slides. Try again." },
    })
  })

  it("never says the name of the model in any message", () => {
    const kinds = [
      "noKey",
      "offline",
      "timedOut",
      "auth",
      "rateLimited",
      "unavailable",
      "refused",
      "tooLong",
      "badReply",
      "badRequest",
      "notesTooBig",
      "notesEmpty",
      "notesUnreadable",
      "notesRejected",
      "failed",
    ]
    for (const k of kinds) {
      const m = jobError({ kind: k, name: "Sermon.pdf", retryAfter: 120 })
      const text = typeof m === "string" ? m : m.message
      expect(text).not.toMatch(/claude|anthropic|—|–/i)
    }
  })

  it("doesn't promise a refused key or request will work in a minute", () => {
    // An account with no credit answers 400. Waiting won't fix it, so it must
    // not read like a passing outage, which does say "in a minute".
    for (const k of ["auth", "badRequest"]) {
      const m = jobError({ kind: k })
      expect(m).toEqual({
        kind: "unavailable",
        message: "Hark Cloud can't build right now. Try again later.",
      })
    }
    const outage = jobError({ kind: "unavailable" })
    expect(typeof outage === "string" ? outage : outage.message).toMatch(/in a minute/)
  })

  it("maps a busy reply from the service to a message, not a crash", () => {
    expect(jobError({ kind: "busy" })).toBe("busy")
    expect(jobError({ kind: "cancelled" })).toBe("cancelled")
  })

  it("says the build stopped when the job crashed, rather than closing quietly", () => {
    expect(jobError({ kind: "failed" })).toEqual({
      kind: "invalid",
      message: "The Hark Builder stopped before it finished. Try again.",
    })
  })
})

describe("one job at a time", () => {
  it("refuses a second start while one runs, says so, and keeps the first going", async () => {
    const h = harness()
    const first = startJob(builder({ brief: "First" }), h.deps)
    const other = harness()

    expect(startJob(builder({ brief: "Second" }), other.deps)).toBeNull()
    expect(other.deps.design).not.toHaveBeenCalled()
    expect(useJobStore.getState()).toMatchObject({ phase: "running", title: "First" })
    // The refusal is a short notice and shows over the job's. The job's shows again when it goes.
    expect(island.get().notice).toMatchObject({
      title: "Hark Builder is already working on a deck",
    })
    island.clearNotice("hark-builder-busy")
    expect(island.get().notice).toMatchObject({ title: "Hark Builder is making First" })

    h.gate.resolve(builderReply(slideOf()))
    await first
    expect(useJobStore.getState().phase).toBe("done")
  })

  it("says why in the island when the second start is refused", () => {
    const h = harness()
    void startJob(builder(), h.deps)
    startJob(builder(), harness().deps)
    expect(island.get().said).toBe(
      "Hark Builder is already working on a deck. Wait for it to finish, or cancel it first.",
    )
  })

  it("allows the next job once the last has failed, been cancelled or finished", async () => {
    const a = harness()
    const first = startJob(builder(), a.deps)
    a.gate.reject({ kind: "offline" })
    await first

    const b = harness()
    const second = startJob(builder(), b.deps)
    expect(second).not.toBeNull()
    expect(useJobStore.getState()).toMatchObject({ phase: "running", error: null })
    b.gate.resolve(builderReply(slideOf()))
    await second
    expect(useJobStore.getState().phase).toBe("done")
  })
})

describe("try again", () => {
  it("waits for the disk and retries only the save after a write fails", async () => {
    const writing = defer<void>()
    const onDisk = defer<boolean>()
    const h = harness({
      flush: vi
        .fn()
        .mockImplementationOnce(() => {
          writing.resolve()
          return onDisk.promise
        })
        .mockResolvedValue(true),
    })
    const onSaved = vi.fn()
    const done = startJob(builder({ onSaved }), h.deps)
    h.gate.resolve(builderReply(slideOf()))
    await Promise.race([done, writing.promise])
    expect(useJobStore.getState()).toMatchObject({ phase: "running", stage: "save" })
    expect(notice()?.action).toBeUndefined()
    cancelJob()
    onDisk.resolve(false)
    await done
    expect(useJobStore.getState()).toMatchObject({ phase: "failed", error: { kind: "save" } })
    expect(failedNotice().action?.label).toBe("Retry save")
    expect(onSaved).not.toHaveBeenCalled()
    await retryJob()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(h.saved).toHaveLength(1)
    expect(h.deps.design).toHaveBeenCalledTimes(1)
    expect(h.deps.flush).toHaveBeenCalledTimes(2)
    expect(useJobStore.getState()).toMatchObject({ phase: "done", deckId: h.saved[0].id })
  })

  it("runs the same job again from the failed notice", async () => {
    const h = harness()
    const first = startJob(builder({ brief: "Easter", slides: 5 }), h.deps)
    h.gate.reject({ kind: "offline" })
    await first
    const firstRequest = vi.mocked(h.deps.design).mock.calls[0][0]

    const again = harness()
    const second = retryJob(again.deps)
    expect(second).not.toBeNull()
    expect(vi.mocked(again.deps.design).mock.calls[0][0]).toEqual(firstRequest)
    again.gate.resolve(builderReply(slideOf()))
    await second
    expect(again.saved).toHaveLength(1)
  })

  it("is what the island's button does, with the deps the job used", async () => {
    const h = harness()
    const first = startJob(builder(), h.deps)
    h.gate.reject({ kind: "offline" })
    await first
    failedNotice().action?.run()
    expect(h.deps.design).toHaveBeenCalledTimes(2)
    expect(useJobStore.getState().phase).toBe("running")
  })

  it("does nothing when there was no job", () => {
    expect(retryJob(harness().deps)).toBeNull()
  })
})

describe("dismissJob", () => {
  it("clears a finished job and its notice", async () => {
    const h = harness()
    const done = startJob(builder(), h.deps)
    h.gate.resolve(builderReply(slideOf()))
    await done
    dismissJob()
    expect(useJobStore.getState().phase).toBe("idle")
    expect(notice()).toBeNull()
  })

  it("leaves a running job alone", () => {
    const h = harness()
    void startJob(builder(), h.deps)
    dismissJob()
    expect(useJobStore.getState().phase).toBe("running")
  })
})

describe("pictures", () => {
  it("passes the photos to the request and their sizes to the deck", async () => {
    const h = harness()
    const done = startJob(
      builder({
        pictures: [{ id: "Y1", src: "deck-media/00000000000000ab.jpg", w: 4000, h: 3000 }],
      }),
      h.deps,
    )
    expect(vi.mocked(h.deps.design).mock.calls[0][0].pictures).toEqual([
      { id: "Y1", src: "deck-media/00000000000000ab.jpg" },
    ])
    h.gate.resolve(builderReply(slideOf({ role: "picture", picture: "Y1", title: "Garden" })))
    await done
    expect(JSON.stringify(h.saved[0])).toContain("deck-media/00000000000000ab.jpg")
  })
})
