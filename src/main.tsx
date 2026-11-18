import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { invoke } from "@tauri-apps/api/core"

import "./index.css"
import App from "./App.tsx"
import { LiveOutputView } from "@/components/broadcast/live-output-view.tsx"
import { StageDisplayView } from "@/components/broadcast/stage-display-view.tsx"
import { ErrorBoundary } from "@/components/error-boundary.tsx"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { TooltipProvider } from "@/components/ui/tooltip.tsx"
import { hydrateSettings } from "@/stores/settings-store"
import { hydrateBibleStore, initBiblePersistence } from "@/stores/bible-store"
import { hydrateBroadcastThemes } from "@/stores/broadcast-store"
import { hydrateSchedule } from "@/stores/schedule-store"
import { hydrateMedia } from "@/stores/media-store"
import { hydratePresentations, hydratePresentationThemes } from "@/stores/presentation-store"
import { hydrateNdi } from "@/stores/ndi-store"
import { hydrateOutput } from "@/stores/output-store"
import { hydrateSongPrefs } from "@/stores/song-store"
import { initStageSync } from "@/lib/stage-sync"

// Dev-only: expose key stores for automated verification drives (CDP). The
// stores are module-scoped, so headless tests can't reach them through the DOM;
// this hook lets a driver seed state (e.g. fake transcript segments). Stripped
// from production builds by the DEV guard.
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

// The live-output (projector) and stage-display windows load this same entry
// with `?view=output` / `?view=stage`. Render the fullscreen view instead of the
// full control app — they pull their content from the Rust backend, so they need
// no store hydration.
const view = new URLSearchParams(window.location.search).get("view")

if (view === "output") {
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <LiveOutputView />
      </ErrorBoundary>
    </StrictMode>,
  )
} else if (view === "stage") {
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <StageDisplayView />
      </ErrorBoundary>
    </StrictMode>,
  )
} else {
  // Webview reloads do NOT restart the Rust backend, so any STT pipeline left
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
      ]),
    )
    .then(() => initBiblePersistence())
    .then(() => initStageSync())
    .finally(() => {
      root.render(
        <StrictMode>
          <ErrorBoundary>
            <ThemeProvider defaultTheme="dark">
              <TooltipProvider>
                <App />
              </TooltipProvider>
            </ThemeProvider>
          </ErrorBoundary>
        </StrictMode>,
      )
    })
}
