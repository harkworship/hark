/** A pointer that moved this lately is taken to be on its way to something. */
const AIM_MS = 2000

/** What the pointer was over when it last moved or pressed, inside out, and when. */
let aim = { over: [] as EventTarget[], at: -AIM_MS }

if (typeof window !== "undefined") {
  let spot = ""
  const note = (e: PointerEvent) => {
    // A webview also says so when the page moves under a pointer at rest.
    const now = `${e.screenX},${e.screenY}`
    if (e.type === "pointermove" && now === spot) return
    spot = now
    aim = { over: e.composedPath(), at: performance.now() }
  }
  window.addEventListener("pointermove", note, { capture: true, passive: true })
  window.addEventListener("pointerdown", note, { capture: true, passive: true })
}

/**
 * Do something nobody pressed for that moves the rows of `box`, such as a
 * scroll to a verse just heard, once the pointer is no longer on its way to
 * one of them: at once, when it leaves, or when it has rested a while. Without
 * this the press lands on whichever row slid under it. Returns how to call it
 * off.
 */
export function afterAim(box: Element, move: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const callOff = () => {
    clearTimeout(timer)
    box.removeEventListener("pointerleave", go)
  }
  const go = () => {
    callOff()
    move()
  }
  const check = () => {
    const wait = aim.over.includes(box) ? aim.at + AIM_MS - performance.now() : 0
    if (wait > 0) timer = setTimeout(check, wait)
    else go()
  }
  box.addEventListener("pointerleave", go)
  check()
  return callOff
}
