import { invoke } from "@tauri-apps/api/core"
import type { ActiveTranslation } from "@/stores/bible-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { island } from "../island"
import { notify } from "../notify"
import { answerWaiting, failure, STOPPED } from "./failures"
import {
  endMicProblem,
  followTranslation,
  isListening,
  isPractice,
  isTest,
  quietMeter,
  run,
} from "./run"
import { forgetTests, markEnded, practices } from "./words"

/** How long a stop may go unanswered before it counts as failed. */
export const STOP_WAIT_MS = 5000

/** The notice for a failed stop, taken down once a stop goes through. */
const STOP_FAILED = "stop-failed"

/**
 * Stops the backend has not answered yet. A start waits for them, so it
 * reaches the backend after the session it replaces has stopped.
 */
export const stops = new Set<Promise<void>>()

/**
 * The newest session a stop was confirmed for, and the newest a stop failed
 * for. A failed stop can leave the backend listening. A later confirmed stop
 * covers every session before it.
 */
let stoppedThrough = -1
let failedThrough = -1

/**
 * The stop of whatever ran before this webview failed. The backend numbers
 * sessions from the old webview, so only a stop with no session can be sure
 * to reach one, and every stop sends none until one is confirmed.
 */
let unscopedOwed = false

/** A stop failed and no later stop has been confirmed. */
export const unconfirmed = () => unscopedOwed || failedThrough > stoppedThrough

/**
 * Stop listening. See `transcription.stop`. `all` stops whatever the backend
 * runs. `byHand` says the operator pressed stop for the service.
 */
export async function halt({
  all = false,
  byHand: hand = false,
}: {
  all?: boolean
  byHand?: boolean
}) {
  const transcript = useTranscriptStore.getState()
  // Test mic is not the service, so its end says nothing about the service.
  // A stop sent while an earlier one is unconfirmed is a retry. It ends
  // nothing new, so it leaves the flag as the first stop set it.
  if (!isTest() && !isPractice() && !unconfirmed()) run.byHand = hand
  // A start still on its way to the backend is refused when it gets there.
  // Whoever waits on this session being ready hears it was stopped.
  answerWaiting(STOPPED)
  failure.ownedFor = null
  if (failure.own?.id === run.session) failure.own = null
  const running = isListening()
  const stopping = run.session++
  // A stray stop with nothing running must not push a real stopped session out of the kept
  // few. Test mic opening and closing after a stop must not hide that stop's Missed notice.
  if (running) markEnded(stopping)
  if (run.testSession !== stopping && !practices.has(stopping)) island.stopService()
  const unscoped = all || unscopedOwed
  // Sent first, so a mic check that starts when listening ends reaches the
  // backend after it.
  // Rust replies Ok with the active translation even when nothing ran, so an
  // error means the stop did not go through.
  const sent = invoke<ActiveTranslation>(
    "stop_transcription",
    unscoped ? {} : { session: stopping },
  ).then(
    (active) => {
      // A session that ended on its own replies too: its stt_ended is dropped
      // from here on, so this is what brings a voice command's translation.
      followTranslation(active)
      confirmStop(stopping, unscoped)
    },
    (e: unknown) => stopNotConfirmed(stopping, unscoped, String(e)),
  )
  // A stop the backend never answers must not hold every later start. After
  // the limit it counts as failed. A late reply still settles it above.
  let timer: ReturnType<typeof setTimeout> | undefined
  const silent = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      stopNotConfirmed(stopping, unscoped, "It didn't answer within 5 seconds.")
      resolve()
    }, STOP_WAIT_MS)
  })
  const reply = Promise.race([sent, silent]).finally(() => clearTimeout(timer))
  stops.add(reply)
  quietMeter()
  transcript.setTranscribing(false)
  transcript.setStarting(false)
  transcript.setPartial("")
  transcript.setConnectionStatus("disconnected")
  endMicProblem()
  await reply
  stops.delete(reply)
}

/** A stop failed or went unanswered. The backend may still be listening. */
function stopNotConfirmed(stopping: number, unscoped: boolean, msg: string): void {
  if (unscoped) unscopedOwed = true
  failedThrough = Math.max(failedThrough, stopping)
  if (!unconfirmed()) return
  useTranscriptStore.setState({ stopError: msg })
  stopFailed()
}

/** Say a stop failed, while it is still unconfirmed. */
export function stopFailed(): void {
  const why = useTranscriptStore.getState().stopError
  if (why === null) return
  notify.error("Hark couldn't stop listening", {
    detail: `Listening may still be on. ${why}`,
    id: STOP_FAILED,
    action: { label: "Try again", run: () => void halt({}) },
  })
}

/**
 * The backend stopped every session up to `stopped`. A stop with no session
 * stopped whatever ran, from any webview.
 */
function confirmStop(stopped: number, unscoped: boolean): void {
  if (unscoped) unscopedOwed = false
  stoppedThrough = Math.max(stoppedThrough, stopped)
  forgetTests(stopped)
  if (unconfirmed()) return
  useTranscriptStore.setState({ stopError: null })
  island.clearNotice(STOP_FAILED)
}
