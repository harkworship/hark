import { createRoot } from "react-dom/client"

import "./index.css"
import { startFileDropGuard } from "@/engine/file-drop"
import { boot } from "@/lib/boot"
import { applyMode } from "@/lib/mode"

applyMode()

// A file dropped outside a drop target would open in the window and replace
// Hark. Boot can wait on the backend, so the guard starts before it, once.
startFileDropGuard()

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

void boot(root)
