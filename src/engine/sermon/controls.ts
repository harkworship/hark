/** What the interface, the keys and the phone remote can do with Sermon. */
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { transcription } from "../transcription"
import { serviceRestart } from "../mic"
import { isSignedIn } from "@/stores/cloud-store"
import { summarize } from "./rewrite"
import { setDidntStart, refuse } from "./resume"
import { summariesOn, sermonState } from "./state"
import { askToSignIn } from "./cloud-trouble"
import { exportSummary } from "./save"
import { saveEarlier, dismissEarlier } from "./earlier"

export const sermon = {
  refresh: () => summarize(true),

  /** One click listens, transcribes and summarizes. */
  toggle(): void {
    const { enabled, setEnabled } = useSermonSummaryStore.getState()
    const listening = transcription.listening()
    const restart = serviceRestart()
    if (!enabled) {
      setDidntStart(false)
      // A failed stop may have left the mic on, so nothing starts until a stop goes through.
      if (transcription.unconfirmed()) {
        transcription.stopFailed()
        return
      }
      setEnabled(true)
      // The summary needs a Hark Cloud account, so ask now, not 150 words in.
      // With summaries off Sermon only runs the timer, so there is nothing to sign in for.
      if (summariesOn() && !isSignedIn()) {
        sermonState.askedToSignIn = "toggle"
        askToSignIn()
      }
      // A start already on its way belongs to whoever began it, and so does
      // the service a mic change is starting again. A mic change restarting
      // Test mic may start nothing, so it does not count.
      if (listening) return
      const started = restart ?? transcription.start()
      if (!restart) sermonState.owned = transcription.origin()
      // Sermon goes back off rather than stay on with nothing listening, so
      // the next click tries again: when the backend refuses the start, or
      // when a stop still out fails and the start never goes out.
      void started.then((result) => {
        if (result === "sent" || (result === "held" && !transcription.unconfirmed())) return
        refuse()
      })
      return
    }
    // Stop the session Sermon started, even while it is still connecting or a
    // mic change is starting it again, or the late start would leave the
    // microphone on with Sermon off. A mic change keeps the origin. Once that
    // session has ended, any transcription running now was started by hand.
    const live = listening || restart !== null
    const stopping =
      live && sermonState.owned !== null && sermonState.owned === transcription.origin()
    // The sermon ends as Sermon goes off. Tell it the mic is going too, so it
    // can wait a moment for the words still being finalised.
    sermonState.stoppingBySermon = stopping
    try {
      setEnabled(false)
    } finally {
      sermonState.stoppingBySermon = false
    }
    if (stopping) void transcription.stop()
    sermonState.owned = null
  },

  exportSummary: (): Promise<boolean> => exportSummary(),
  saveEarlier: (id: string): Promise<boolean> => saveEarlier(id),
  dismissEarlier: (id: string): Promise<boolean> => dismissEarlier(id),
}
