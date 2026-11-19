import { StrictMode } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"

import "./index.css"
import App from "./App"
import { ErrorBoundary } from "@/components/error-boundary"
import { TooltipProvider } from "@/components/ui/tooltip"
import { hydrateSettings } from "@/stores/settings-store"
import { hydrateBibleStore, initBiblePersistence } from "@/stores/bible-store"
import { hydrateBroadcastThemes } from "@/stores/broadcast-store"
import { hydrateSchedule } from "@/stores/schedule-store"
import { hydrateMedia } from "@/stores/media-store"
import { hydratePresentations, hydratePresentationThemes } from "@/stores/presentation-store"
import { hydrateNdi } from "@/stores/ndi-store"
import { readNdiFeeds } from "@/lib/ndi-lifecycle"
import { hydrateOutput } from "@/stores/output-store"
import { hydrateSongPrefs } from "@/stores/song-store"
import { hydrateDesks } from "@/desks/store"
import { bibleActions } from "@/hooks/use-bible"
import { initStageSync } from "@/lib/stage-sync"
import { startEngine } from "@/engine"
import { notify } from "@/engine/notify"
import { transcription } from "@/engine/transcription"
import { applyMode } from "@/lib/mode"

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
// Stop it on boot, then hydrate persisted state. Until that stop is
// confirmed, Start and Test mic stay locked and the island offers the stop again.
transcription
  .stopAll()
  .then(() =>
    Promise.all([
      hydrateSettings(),
      hydrateBibleStore(),
      hydrateBroadcastThemes(),
      hydrateSchedule(),
      hydrateMedia(),
      hydratePresentations(),
      hydratePresentationThemes(),
      // A reload keeps the backend's NDI feeds, so ask which still run.
      hydrateNdi().then(readNdiFeeds),
      hydrateOutput(),
      hydrateSongPrefs(),
      hydrateDesks(),
    ]),
  )
  .then(() => initBiblePersistence())
  .then(() => initStageSync())
  .finally(() => {
    // Rendered synchronously, so the window paints before the engine starts.
    // A part that fails to start is reported on the island.
    flushSync(() =>
      root.render(
        <StrictMode>
          <ErrorBoundary>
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
