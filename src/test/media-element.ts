import { vi } from "vitest"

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

/** jsdom never loads a clip, so its players take no seek. This makes them all say they have loaded, or not. */
export function clipsLoaded(loaded = true): void {
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(loaded ? 4 : 0)
}
