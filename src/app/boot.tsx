import { StrictMode } from "react"
import { flushSync } from "react-dom"
import type { Root } from "react-dom/client"
import { getCurrentWindow } from "@tauri-apps/api/window"
import App from "@/app/App"
import { CrashCard } from "@/components/crash-card"
import { ErrorBoundary } from "@/components/error-boundary"
import { TooltipProvider } from "@/components/ui/tooltip"
import { startEngine } from "@/engine"
import { notify } from "@/engine/notify"
import { transcription } from "@/engine/transcription"
import { announceKeyChanges } from "@/lib/key-notice"
import { reducedMotion } from "@/lib/motion"
import { readBibleNames, retryBibleNames } from "@/app/bible-names"
import { announceLibraryFault } from "@/app/library-notice"
import { loadSavedData } from "@/app/startup"
import { saveOnClose } from "@/components/studio/save-on-close"
import { takeKeyNotice, useSettingsStore } from "@/stores/settings-store"

/**
 * Stop whatever the backend still runs. The engine gives up on a stop that
 * goes unanswered and shows the notice with its retry, so this never hangs.
 */
function stopOldSession(): Promise<void> {
  return transcription.stopAll().catch((e: unknown) => {
    console.error("[startup] stopping the old session failed", e)
  })
}

/** "“Easter”, “Harvest” and 2 more": at most three names. "It" or "They" when none is known. */
function nameDecks(decks: (string | null)[]): string {
  const names = decks.filter((name) => name !== null).slice(0, 3)
  if (names.length === 0) return decks.length === 1 ? "It" : "They"
  const more = decks.length - names.length
  const list = names.map((name) => `“${name}”`)
  if (more > 0) list.push(`${more} more`)
  return new Intl.ListFormat("en-GB").format(list)
}

/** How long the startup logo takes to ease out, matching index.html. */
const BOOT_EXIT_MS = 200
const RISE_MS = 420
/** Opacity is done a third of the way into the rise, so a black piece spends
 *  little time grey on the canvas; the movement carries the rest. */
const FADE_MS = 147
const EASE_ENTER = "cubic-bezier(0, 0, 0, 1)"

/**
 * The top bar and the island (portaled out of the bar, so named here), then
 * each piece, rise a few pixels into place. Only the elements on screen at
 * handover animate, each to its own end: a piece that mounts again partway
 * through just appears, instead of restarting from invisible. Less motion: a
 * fade with no movement.
 */
function riseIn() {
  const still = reducedMotion()
  const parts = document.querySelectorAll<HTMLElement>(
    '[data-slot="top-bar"], [data-slot="island"], [data-piece], [data-slot="first-launch"] > *',
  )
  let piece = 0
  for (const el of parts) {
    if (typeof el.animate !== "function") return
    const delay = el.matches("[data-piece]") ? Math.min(40 + 30 * piece++, 160) : 0
    el.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: still ? RISE_MS : FADE_MS,
      delay,
      easing: EASE_ENTER,
      fill: "backwards",
    })
    if (!still) {
      el.animate([{ transform: "translateY(10px) scale(0.98)" }, { transform: "none" }], {
        duration: RISE_MS,
        delay,
        easing: EASE_ENTER,
        fill: "backwards",
      })
    }
  }
}

/**
 * Hand over from the startup loader in index.html to the app. Once the app
 * has been drawn under the loader, the logo eases out on the plain canvas,
 * then the screen goes and the app rises in. The canvas never fades over the
 * pieces, which turned them grey. If the app is ready before the logo has
 * shown (300 ms), the logo has nothing to leave and the pieces come in at
 * once. A timer, not transitionend, because reduced motion skips the
 * transition.
 */
function hideBootScreen() {
  const screen = document.getElementById("boot")
  if (!screen) return
  const enter = () => {
    screen.remove()
    riseIn()
  }
  if (performance.now() < 300) return enter()
  afterDrawn(() => {
    screen.dataset.leaving = ""
    setTimeout(enter, BOOT_EXIT_MS)
  })
}

/** Frames further apart than this mean the window is still busy drawing. */
const SLOW_FRAME_MS = 50
/** The longest the logo waits for the app to be drawn. */
const DRAW_WAIT_MS = 2000

/**
 * Wait until the app under the loader has been drawn, which shows as frames
 * coming quickly again. On a first start the GPU spends a second or more
 * getting ready for the new screen, and a logo that left on a timer uncovered
 * a bare canvas for that long. The timer covers a window where frames stop.
 */
function afterDrawn(go: () => void) {
  let done = false
  const finish = () => {
    if (done) return
    done = true
    go()
  }
  let last: number | null = null
  let quick = 0
  const tick = (at: number) => {
    if (done) return
    quick = last !== null && at - last < SLOW_FRAME_MS ? quick + 1 : 0
    last = at
    if (quick >= 2) return finish()
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  setTimeout(finish, DRAW_WAIT_MS)
}

/**
 * Start the main window. A webview reload doesn't restart the Rust backend,
 * so an STT pipeline left running from the previous webview session still has
 * `stt_active = true`. Stop it first, then hydrate persisted state. Until
 * that stop is confirmed, Start and Test mic stay locked and the island
 * offers the stop again. A stop that hangs or fails doesn't hold the window
 * black: the engine gives up on it after a few seconds and boot goes on.
 */
export function boot(root: Root): Promise<void> {
  return stopOldSession()
    .then(() =>
      Promise.all([
        loadSavedData().catch((e: unknown) => {
          console.error("[startup] saved data did not finish loading", e)
          return null
        }),
        // Before the first paint, so no verse is seen without its Bible's name.
        readBibleNames(),
      ]),
    )
    .then(([loaded, named]) => {
      // Only the main window holds the Studio, so only it waits to save on close.
      // The save leaves out a part that didn't load by itself.
      void saveOnClose(getCurrentWindow()).catch(console.error)
      // Rendered synchronously, so the window paints before the engine starts.
      // A part that fails to start is reported on screen.
      flushSync(() =>
        root.render(
          <StrictMode>
            <ErrorBoundary
              fallback={(error, stack) => <CrashCard error={error} componentStack={stack} />}
            >
              <TooltipProvider>
                <App />
              </TooltipProvider>
            </ErrorBoundary>
          </StrictMode>,
        ),
      )
      hideBootScreen()
      if (!loaded) {
        notify.error("Hark did not finish loading saved data")
      } else if (loaded.failed.length > 0) {
        notify.error("Some saved data did not load", {
          detail: `Not loaded: ${loaded.failed.join(", ")}. These start empty or at their defaults, and changes to them are not saved this session, so the saved copy is kept.`,
        })
      }
      const decks = loaded?.unopenedDecks ?? []
      if (decks.length > 0) {
        const one = decks.length === 1
        notify.error(`${decks.length} presentation${one ? "" : "s"} couldn't be opened`, {
          detail: `${nameDecks(decks)} ${one ? "stays on disk as it is" : "stay on disk as they are"}.`,
        })
      }
      const leftOut = loaded?.leftOut ?? []
      const items = leftOut.reduce((n, l) => n + l.count, 0)
      if (items > 0) {
        notify.error(`${items} saved item${items === 1 ? "" : "s"} couldn't be opened`, {
          detail: `Left out: ${leftOut.map((l) => `${l.count} from the ${l.part}`).join(", ")}. Add ${items === 1 ? "it" : "them"} again if you need to. A copy of the old file is kept.`,
        })
      }
      void announceLibraryFault().then((opened) => {
        if (opened && !named) return retryBibleNames()
      })
      announceKeyChanges(takeKeyNotice(), useSettingsStore.getState().hotkeys)
      startEngine((part, e) => {
        console.error(`[engine] ${part} did not start`, e)
        notify.error(`Hark's ${part} did not start`, { detail: String(e) })
      })
    })
}
