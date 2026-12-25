import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { on } from "@/engine/tauri"
import { notify } from "@/engine/notify"

/**
 * Speech on this computer needs Whisper's model, which installers don't
 * carry. Setup and Settings > Speech to text download it on request. Before
 * that, a speed check says how late the words would be on this computer, so one
 * that can't keep up is pointed at Deepgram instead of an 874 MB download.
 */

/** How well speech on this computer would go, from the backend's speed check. */
export type SpeedVerdict = "good" | "slow" | "too_slow" | "old_processor" | "low_memory"

export interface SpeedCheck {
  verdict: SpeedVerdict
  /** Seconds from the end of a phrase to its words, when measured. */
  phraseSeconds: number | null
}

interface ModelStatus {
  ready: boolean
  /** Downloaded, so Hark can remove it. One that came with Hark stays. */
  removable: boolean
  downloading: boolean
  bytes: number
  /** Bytes of a download that stopped part way, which the next one picks up from, or of a
   *  model damaged since. */
  partial: number
}

interface SpeechModelState {
  /** Null until the backend has answered. */
  status: ModelStatus | null
  /** Bytes so far while downloading, null otherwise. */
  received: number | null
  /** The download is being compared with the original. */
  verifying: boolean
  /** Cancel was pressed and the download hasn't stopped yet. */
  cancelling: boolean
  removing: boolean
  checking: boolean
  check: SpeedCheck | null
  /** Why the last download, removal or speed check failed. */
  error: string | null
}

const START: SpeechModelState = {
  status: null,
  received: null,
  verifying: false,
  cancelling: false,
  removing: false,
  checking: false,
  check: null,
  error: null,
}

export const useSpeechModel = create<SpeechModelState>(() => START)

/** The backend's reply when the operator cancels. Not a failure to report. */
const CANCELLED = "Download cancelled"

const NOTICE = "speech-model"

function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** "312 MB", in the decimal megabytes a download size is usually given in. */
export function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`
}

/** The verdict in words, with the measured delay where there is one. */
export function verdictWords(check: SpeedCheck): string {
  const s = check.phraseSeconds === null ? "" : seconds(check.phraseSeconds)
  switch (check.verdict) {
    case "good":
      return `This computer is fast enough. Words show up about ${s} after each phrase.`
    case "slow":
      return `It keeps up, but words land about ${s} after each phrase. Deepgram is quicker.`
    case "too_slow":
      return `Too slow here. Words would land about ${s} behind the preacher.`
    case "old_processor":
      return "This processor is too old for speech on this computer. Use Deepgram instead."
    case "low_memory":
      return "Not enough free memory right now. Close some apps to free 1.5 GB, then check again."
  }
}

function seconds(n: number): string {
  if (n < 1) return "under a second"
  if (n < 10) return `${n.toFixed(1)} seconds`
  return `${Math.round(n)} seconds`
}

/** Whether a download is worth offering. An old processor can't run it at all. */
export function canRun(check: SpeedCheck | null): boolean {
  return check?.verdict !== "old_processor"
}

export const speechModel = {
  /** Ask the backend whether the model is here. */
  async refresh(): Promise<void> {
    try {
      const status = await invoke<ModelStatus>("whisper_model_status")
      useSpeechModel.setState({ status })
    } catch (e) {
      useSpeechModel.setState({ error: reason(e) })
    }
  },

  /** Time this computer at Whisper's work. Takes a few seconds. */
  async checkSpeed(): Promise<void> {
    if (useSpeechModel.getState().checking) return
    useSpeechModel.setState({ checking: true, error: null })
    try {
      const check = await invoke<SpeedCheck>("check_whisper_speed")
      useSpeechModel.setState({ check, checking: false })
    } catch (e) {
      useSpeechModel.setState({ checking: false, error: reason(e) })
    }
  },

  /** Download the model. A download that broke picks up where it stopped. */
  async download(): Promise<void> {
    const s = useSpeechModel.getState()
    if (s.received !== null || s.removing || s.status?.ready) return
    useSpeechModel.setState({ received: 0, verifying: false, cancelling: false, error: null })
    notify.clear(NOTICE)
    const off = on<{ received: number; stage: "download" | "check" }>("whisper_download", (p) =>
      useSpeechModel.setState({ received: p.received, verifying: p.stage === "check" }),
    )
    try {
      const status = await invoke<ModelStatus>("download_whisper_model")
      useSpeechModel.setState({ status, received: null, verifying: false, cancelling: false })
      notify.success("Speech on this computer is ready", { id: NOTICE })
    } catch (e) {
      const why = reason(e)
      const cancelled = why === CANCELLED
      useSpeechModel.setState({
        received: null,
        verifying: false,
        cancelling: false,
        error: cancelled ? null : why,
      })
      if (!cancelled) {
        notify.error("The speech model didn't download", { id: NOTICE, detail: why })
        // A broken download keeps what arrived, and Settings offers to remove it.
        // The reason above stays, so a failed look here says nothing.
        invoke<ModelStatus>("whisper_model_status").then(
          (status) => useSpeechModel.setState({ status }),
          () => {},
        )
      }
    } finally {
      off()
    }
  },

  /** Stop the download. What arrived is thrown away. */
  cancel(): void {
    const s = useSpeechModel.getState()
    if (s.received === null || s.cancelling) return
    useSpeechModel.setState({ cancelling: true })
    invoke("cancel_whisper_download").catch((e: unknown) =>
      useSpeechModel.setState({ cancelling: false, error: reason(e) }),
    )
  },

  /** Remove a downloaded model or a part of one, to free the disk. */
  async remove(): Promise<void> {
    const s = useSpeechModel.getState()
    if (s.removing || s.received !== null) return
    useSpeechModel.setState({ removing: true, error: null })
    try {
      const status = await invoke<ModelStatus>("delete_whisper_model")
      useSpeechModel.setState({ status, removing: false })
    } catch (e) {
      useSpeechModel.setState({ removing: false, error: reason(e) })
    }
  },

  /** For tests. */
  reset(): void {
    useSpeechModel.setState(START)
  },
}
