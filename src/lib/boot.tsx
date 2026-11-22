import { StrictMode } from "react"
import { flushSync } from "react-dom"
import type { Root } from "react-dom/client"
import { getCurrentWindow } from "@tauri-apps/api/window"
import App from "@/App"
import { CrashCard } from "@/components/crash-card"
import { ErrorBoundary } from "@/components/error-boundary"
import { TooltipProvider } from "@/components/ui/tooltip"
import { bibleActions } from "@/hooks/use-bible"
import { startEngine } from "@/engine"
import { notify } from "@/engine/notify"
import { transcription } from "@/engine/transcription"
import { announceKeyChanges } from "@/lib/key-notice"
import { loadSavedData, PRESENTATIONS } from "@/lib/startup"
import { saveOnClose } from "@/lib/save-on-close"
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
    .then(() => loadSavedData())
    .catch((e: unknown) => {
      console.error("[startup] saved data did not finish loading", e)
      return null
    })
    .then((failed) => {
      // Only the main window holds the Studio, so only it waits to save on close.
      // A library that did not load is never written this session, and the
      // notice below says so, so a quit doesn't ask about it again.
      if (failed && !failed.includes(PRESENTATIONS)) {
        void saveOnClose(getCurrentWindow()).catch(console.error)
      }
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
      // The finder and the Bible picker name translations by abbreviation.
      bibleActions.loadTranslations().catch(console.error)
      if (!failed) {
        notify.error("Hark did not finish loading saved data")
      } else if (failed.length > 0) {
        notify.error("Some saved data did not load", {
          detail: `Not loaded: ${failed.join(", ")}. These start empty or at their defaults, and changes to them are not saved this session, so the saved copy is kept.`,
        })
      }
      announceKeyChanges(takeKeyNotice(), useSettingsStore.getState().hotkeys)
      startEngine((part, e) => {
        console.error(`[engine] ${part} did not start`, e)
        notify.error(`Hark's ${part} did not start`, { detail: String(e) })
      })
    })
}
