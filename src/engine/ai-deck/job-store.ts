/**
 * The state of the one Hark Builder job. It lives apart from the runner so the
 * Presentations grid can read it without loading the runner, which only the
 * Builder's own parts need.
 */
import { create } from "zustand"

export type JobKind = "builder" | "newLook"

/** The stages a job passes through, in order. A job shows only those that apply. */
export type Stage = "notes" | "plan" | "layout" | "verses" | "save"

export type JobErrorKind =
  | "save"
  | "noKey"
  | "offline"
  | "unavailable"
  | "limit"
  | "refused"
  | "tooLong"
  | "invalid"
  | "notes"

export interface JobError {
  kind: JobErrorKind
  message: string
}

export interface JobState {
  phase: "idle" | "running" | "done" | "failed"
  kind: JobKind | null
  /** The deck's name, or what the operator typed, as the island says it. */
  title: string
  stage: Stage | null
  /** The stage in words, with how far along it is when that is known. */
  line: string
  /** 0 to 1 when the size of the work is known, else null. */
  progress: number | null
  /** The saved deck, once the job is done. */
  deckId: string | null
  error: JobError | null
  /** Verse slides Hark couldn't fill, one line each, for the done notice. */
  missing: string[]
  /** Cancel was pressed and the job is stopping. */
  cancelling: boolean
}

export const IDLE: JobState = {
  phase: "idle",
  kind: null,
  title: "",
  stage: null,
  line: "",
  progress: null,
  deckId: null,
  error: null,
  missing: [],
  cancelling: false,
}

export const useJobStore = create<JobState>(() => IDLE)
