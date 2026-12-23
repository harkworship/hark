import "./index.css"
import { startFileDropGuard } from "@/engine/file-drop"
import { applyMode } from "@/lib/mode"

applyMode()

// A file or link dropped outside a drop target would open in the window and
// replace Hark. Boot can wait on the backend, so the guard starts before it, once.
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

// The app's code loads after the loader has painted once. Its first run can
// hold the page for a second or more on a cold Windows launch, and the logo
// only fades in during that time if a frame landed before it. The timer covers
// a window that starts hidden, where animation frames never come.
let started = false
function start() {
  if (started) return
  started = true
  Promise.all([import("react-dom/client"), import("@/lib/boot")])
    .then(([{ createRoot }, { boot }]) => boot(createRoot(document.getElementById("root")!)))
    .catch((e: unknown) => {
      // Only a damaged install gets here. Say so instead of loading forever.
      console.error("[startup] the app did not load", e)
      const line = document.querySelector("#boot p")
      if (line) line.textContent = "Hark did not start. Close it and open it again."
    })
}
requestAnimationFrame(() => setTimeout(start))
setTimeout(start, 100)
