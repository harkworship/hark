/**
 * Hark hears the sermon: Sermon is on, the transcript is connected and the mic
 * is there. The island's Sermon button and the phone's chip read it the same way.
 */
export function sermonHearing(i: {
  on: boolean
  transcribing: boolean
  connected: boolean
  sourceLost: boolean
}) {
  return i.on && i.transcribing && i.connected && !i.sourceLost
}
