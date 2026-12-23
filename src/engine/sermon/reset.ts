/** Puts Sermon back as at load, for tests. */
import { sermonState } from "./state"
import { cancelRetry } from "./cards"
import { setDidntStart, setResume } from "./resume"

/** Put every field back as at load. */
export function resetSermonState(): void {
  clearTimeout(sermonState.graceTimer)
  for (const e of sermonState.ended.values()) cancelRetry(e)
  sermonState.inFlight = null
  sermonState.skipOnFail = null
  sermonState.askedToSignIn = null
  sermonState.owned = null
  sermonState.refusedOff = false
  sermonState.carriedOn = false
  setDidntStart(false)
  sermonState.graceTimer = undefined
  sermonState.stoppingBySermon = false
  sermonState.looping = false
  sermonState.ended.clear()
  sermonState.saved.clear()
  sermonState.files.clear()
  sermonState.saving = Promise.resolve()
  sermonState.warnedLow = null
  sermonState.longAsked = null
  setResume(null)
}
