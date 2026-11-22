/// <reference lib="webworker" />

/**
 * Frame clock for the NDI capturer. A hidden or minimized window stops
 * `requestAnimationFrame` and throttles its own timers, but a worker's timers
 * keep running, so NDI keeps sending while the screen window is off.
 *
 * Ticks land on a fixed schedule from the start time, so 29.97 fps comes out
 * as 29.97 on average instead of drifting with timer rounding.
 */

let timer: ReturnType<typeof setTimeout> | null = null

function stop() {
  if (timer !== null) clearTimeout(timer)
  timer = null
}

self.onmessage = (e: MessageEvent<{ fps: number } | null>) => {
  stop()
  const fps = e.data?.fps
  if (!fps || fps <= 0) return
  const period = 1000 / fps
  const start = performance.now()
  let n = 0
  const next = () => {
    n += 1
    const due = start + n * period
    timer = setTimeout(
      () => {
        self.postMessage(null)
        next()
      },
      Math.max(0, due - performance.now()),
    )
  }
  self.postMessage(null)
  next()
}
