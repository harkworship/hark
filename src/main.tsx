import { StrictMode } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"

import "./index.css"
import App from "./App"
import { CrashCard } from "@/components/crash-card"
import { ErrorBoundary } from "@/components/error-boundary"
import { TooltipProvider } from "@/components/ui/tooltip"
import { hydrateSettings } from "@/stores/settings-store"
import { hydrateBibleStore, initBiblePersistence } from "@/stores/bible-store"
import { hydrateBroadcastThemes } from "@/stores/broadcast-store"
import { hydrateSchedule } from "@/stores/schedule-store"
import { hydrateMedia } from "@/stores/media-store"
import { hydratePresentations, hydratePresentationThemes } from "@/stores/presentation-store"
import { hydrateNdi } from "@/stores/ndi-store"
import { hydrateOutput } from "@/stores/output-store"
import { hydrateSongPrefs } from "@/stores/song-store"
import { hydrateDesks } from "@/desks/store"
import { bibleActions } from "@/hooks/use-bible"
import { initStageSync } from "@/lib/stage-sync"
import { startEngine } from "@/engine"
import { notify } from "@/engine/notify"
import { applyMode } from "@/lib/mode"
import { saveOnClose } from "@/lib/save-on-close"

applyMode()

// Dev builds expose key stores on window for automated drives over CDP. The
// stores are module-scoped, so headless tests can't reach them through the DOM.
// This lets a driver seed state such as fake transcript segments. The DEV guard
// strips it from production builds.
if (import.meta.env.DEV) {
  void Promise.all([
    import("@/stores/transcript-store"),
    import("@/stores/settings-store"),
    import("@/stores/sermon-summary-store"),
    import("@/stores/schedule-store"),
  ]).then(([transcript, settings, sermon, schedule]) => {
    ;(window as unknown as Record<string, unknown>).__harkDevStores = {
      transcript: transcript.useTranscriptStore,
      settings: settings.useSettingsStore,
      sermon: sermon.useSermonSummaryStore,
      schedule: schedule.useScheduleStore,
    }
  })
}

const root = createRoot(document.getElementById("root")!)

// A webview reload doesn't restart the Rust backend, so an STT pipeline left
// running from the previous webview session still has `stt_active = true`.
// Reset the backend to a clean state on boot, then hydrate persisted state.
invoke("stop_transcription")
  .catch(() => {})
  .then(() =>
    Promise.all([
      hydrateSettings(),
      hydrateBibleStore(),
      hydrateBroadcastThemes(),
      hydrateSchedule(),
      hydrateMedia(),
      hydratePresentations(),
      hydratePresentationThemes(),
      hydrateNdi(),
      hydrateOutput(),
      hydrateSongPrefs(),
      hydrateDesks(),
    ]),
  )
  .then(() => {
    // Only the main window holds the Studio, so only it waits to save on close.
    void saveOnClose(getCurrentWindow()).catch(console.error)
    return initBiblePersistence()
  })
  .then(() => initStageSync())
  .finally(() => {
    // Rendered synchronously, so the window paints before the engine starts.
    // A part that fails to start is reported on the island.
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
    startEngine((part, e) => {
      console.error(`[engine] ${part} did not start`, e)
      notify.error(`Hark's ${part} did not start`, { detail: String(e) })
    })
  })
