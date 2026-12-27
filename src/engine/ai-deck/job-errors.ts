/** What the operator is told when a Hark Builder job fails. */
import type { JobError, JobKind } from "./job-store"
import { PlanError } from "./plan"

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
export function jobError(raw: unknown, kind: JobKind = "builder"): JobError | "cancelled" | "busy" {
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
    case "nothingToShow":
      return {
        kind: "invalid",
        message: "Every slide in this deck is hidden or empty, so there is nothing to redesign.",
      }
    case "noKey":
      return { kind: "noKey", message: NO_KEY }
    case "offline":
      return { kind: "offline", message: OFFLINE }
    case "rateLimited":
      return { kind: "limit", message: limitMessage(e.retryAfter) }
    case "refused":
      return {
        kind: "refused",
        message:
          kind === "newLook"
            ? "Hark Builder wouldn't work on this deck. Try it with a different feel."
            : "Hark Builder wouldn't work on this. Try describing it another way.",
      }
    case "tooLong":
      return {
        kind: "tooLong",
        message:
          kind === "newLook"
            ? "This deck is too long for one go. Try a shorter one, or split it."
            : "That is too much for one go. Ask for fewer slides, or give it less to work from.",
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

const INVALID: JobError = { kind: "invalid", message: "The answer didn't make sense. Try again." }

/** What to tell the operator about a failure, or null when it was a Cancel. */
export function failure(
  raw: unknown,
  planned: boolean,
  kind: JobKind = "builder",
): JobError | null {
  // A reply that isn't JSON, or has no slides in it.
  if (raw instanceof PlanError || raw instanceof SyntaxError) return INVALID
  // The plan came back, so the trouble is on this computer, not at the service.
  if (planned) return { kind: "invalid", message: "Hark couldn't lay out the slides. Try again." }
  const mapped = jobError(raw, kind)
  if (mapped === "cancelled") return null
  if (mapped === "busy") {
    return {
      kind: "unavailable",
      message: "Hark Builder is already working on a deck. Try again once it is done.",
    }
  }
  return mapped
}
