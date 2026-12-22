/** Watches listening and the transcript, and asks for a rewrite when one is due. */
import { useTranscriptStore } from "@/stores/transcript-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { transcription } from "../transcription"
import { sermonTimer, followSermon, type Hearing } from "../sermon-timer"
import { notify } from "../notify"
import { useAudioStore } from "@/stores/audio-store"
import { serviceRestart, restartingService } from "../mic"
import { useCloudStore, isSignedIn } from "@/stores/cloud-store"
import { sermonState } from "./state"
import { summarize } from "./rewrite"
import { LONG_ID, SIGN_IN_ID, cancelRetry } from "./cards"
import { sermon } from "./controls"
import { beginSermon, endSermon, sermonOnWhileListening, sermonOffAfterStop } from "./start-end"
import { resumeAfterReload } from "./reload"
import { refuse } from "./resume"

/** How often the rolling loop checks whether a refresh is due. */
const POLL_INTERVAL_MS = 4000
/** The sermon has run this long before the card asks if it is over. */
export const LONG_SERMON_MS = 3 * 60 * 60_000

/**
 * The rolling summary loop. The timer only exists while the toggle is on and
 * speech is being transcribed for the service. The sermon timer is told
 * whether the service is really heard: connected, or carrying on after an
 * error once it had connected, with the mic not lost, and whether the
 * operator stopped it. A new sermon clears the old summary, but listening
 * again after a mic change carries on the same sermon. Test mic in Settings
 * is not the service, so it does none of this.
 */
export function startSermonLoop(): () => void {
  sermonState.looping = true
  let timer: ReturnType<typeof setInterval> | undefined
  let hearing: Hearing = "off"
  let longTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * The session listening now has connected, or sent words. A new start or a
   * drop clears it. Deepgram's REST fallback sends "connected" when a request
   * works and "disconnected" when one fails, so a failing fallback is a drop.
   */
  let connected = false

  const sync = () => {
    const t = useTranscriptStore.getState()
    const enabled = useSermonSummaryStore.getState().enabled
    const want =
      enabled && t.isTranscribing && !transcription.testOnly() && !transcription.isPractice()
    if (want && !timer) timer = setInterval(() => void summarize(false), POLL_INTERVAL_MS)
    if (!want && timer) {
      clearInterval(timer)
      timer = undefined
    }
    // Ask once a sermon whether a three-hour one is over. If the clock was
    // paused and has not reached it, the next change of hearing sets the wait again.
    const generation = useSermonSummaryStore.getState().generation
    if (want && !longTimer && sermonState.longAsked !== generation) {
      longTimer = setTimeout(
        () => {
          longTimer = undefined
          if (sermonTimer.elapsed() >= LONG_SERMON_MS) {
            sermonState.longAsked = generation
            notify.info("The sermon has run for 3 hours", {
              id: LONG_ID,
              detail: "If the service is over, end it to finish the summary.",
              action: { label: "End sermon", run: () => sermon.toggle() },
              ms: 0,
            })
          }
        },
        Math.max(1000, LONG_SERMON_MS - sermonTimer.elapsed()),
      )
    }
    if (!want && longTimer) {
      clearTimeout(longTimer)
      longTimer = undefined
    }
    // A start can succeed while the mic still can't open, so listening alone
    // is not hearing. An error after the session connected is not a drop:
    // Whisper carries on sending words after one, and Deepgram's fallback says
    // itself whether it works. One before it, as from a key that fails, is.
    const linked =
      t.connectionStatus === "connected" || (t.connectionStatus === "error" && connected)
    const heard = want && linked && !useAudioStore.getState().sourceLost
    const next: Hearing = heard
      ? "heard"
      : !enabled
        ? "off"
        : !t.isTranscribing && transcription.stoppedByHand()
          ? "stopped"
          : "dropped"
    if (next !== hearing) {
      hearing = next
      followSermon(next, useSermonSummaryStore.getState().generation)
    }
  }

  // Whether the session now listening is the service, not Test mic. By the
  // time a stop lands the session count has moved on, so it is noted at the start.
  let service = false
  // Whether a sermon has begun and not ended. Listening by hand begins one.
  // Sermon off ends it even when the mic stays on, and Sermon on begins one
  // again, so the ten-minute rule runs from Sermon's own stop.
  let open = false
  // Sermon off ended it, or went off after a mic stop ended it, so a mic start
  // while Sermon is still off does not carry it on. Sermon on does, after the
  // ten-minute check.
  let endedBySermon = false
  const begin = () => {
    if (open) return
    open = true
    endedBySermon = false
    beginSermon()
  }
  const end = (bySermon: boolean) => {
    if (!open) return
    open = false
    endedBySermon = bySermon
    endSermon(bySermon)
  }
  let alive = true
  // A mic change stops the service to start it again, which is not the end of
  // the sermon. It ends only if that start leaves nothing listening: held,
  // refused or replaced by a stop. `service` stays set meanwhile, so Sermon
  // off in that time still ends it.
  const endAfterRestart = () => {
    queueMicrotask(() => {
      const restart = serviceRestart()
      if (!restart) {
        service = false
        end(false)
        return
      }
      void restart.then(() => {
        if (!alive || !service || transcription.listening()) return
        service = false
        end(false)
      })
    })
  }
  const stopResume = resumeAfterReload()
  const offTranscript = useTranscriptStore.subscribe((s, prev) => {
    // A start the backend turned down before it began, or a stop that failed,
    // leaves nothing listening for the service, for example when a mic change
    // starts it again. Sermon goes back off, as it does when its own start
    // ends that way, so it does not stay pressed and the next click tries
    // again. A provider that ends mid-service is not a refusal: Sermon stays
    // on, as it does after a stop by hand, and carries on when listening starts.
    const refused =
      s.connectionStatus === "error" &&
      prev.connectionStatus === "connecting" &&
      !transcription.testOnly() &&
      !transcription.isPractice()
    // A failed stop holds Sermon off until a stop goes through.
    const stopFailed = s.stopError !== null
    if ((refused || stopFailed) && !s.isTranscribing && useSermonSummaryStore.getState().enabled) {
      if (refused) refuse()
      else {
        sermonState.owned = null
        useSermonSummaryStore.getState().setEnabled(false)
      }
    }
    const was = connected
    if (s.connectionStatus === "connected") connected = true
    else if (
      s.connectionStatus === "connecting" ||
      s.connectionStatus === "disconnected" ||
      !s.isTranscribing
    )
      connected = false
    else if (s.segments.length > prev.segments.length) connected = true
    if (s.isTranscribing === prev.isTranscribing) {
      if (s.connectionStatus !== prev.connectionStatus || connected !== was) sync()
      return
    }
    if (s.isTranscribing) {
      service = !transcription.testOnly() && !transcription.isPractice()
      if (service && (useSermonSummaryStore.getState().enabled || !endedBySermon)) begin()
    } else if (service) {
      if (restartingService()) endAfterRestart()
      else {
        service = false
        end(false)
      }
    }
    sync()
  })
  const offSermon = useSermonSummaryStore.subscribe((s, prev) => {
    if (s.enabled === prev.enabled) return
    if (service) {
      // A refused restart turns Sermon off, but the stop of the mic change is
      // what ended it, as a stop that failed or was held would have.
      if (!s.enabled) end(!sermonState.refusedOff)
      else if (open) sermonOnWhileListening()
      else begin()
    } else if (!s.enabled && !open && !sermonState.refusedOff && sermonOffAfterStop()) {
      // A mic start before Sermon is back on does not carry it on.
      endedBySermon = true
    }
    sync()
  })
  const offAudio = useAudioStore.subscribe((s, prev) => {
    if (s.sourceLost !== prev.sourceLost) sync()
  })
  // Signing in answers the sign-in card.
  const offCloud = useCloudStore.subscribe(() => {
    if (isSignedIn()) notify.clear(SIGN_IN_ID)
  })
  sync()

  return () => {
    alive = false
    sermonState.looping = false
    stopResume()
    clearTimeout(sermonState.graceTimer)
    for (const e of sermonState.ended.values()) cancelRetry(e)
    offTranscript()
    offSermon()
    offAudio()
    if (timer) clearInterval(timer)
    clearTimeout(longTimer)
    offCloud()
  }
}
