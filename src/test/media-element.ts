/**
 * jsdom's media element never plays, so tests set its playback state by hand.
 * `ended` follows Chrome and WebKitGTK: it reads false while `loop` is set,
 * even at the real end.
 */
export function setMediaState(v: HTMLMediaElement, state: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(state)) {
    if (key === "ended")
      Object.defineProperty(v, key, { get: () => value === true && !v.loop, configurable: true })
    else Object.defineProperty(v, key, { value, configurable: true })
  }
}
