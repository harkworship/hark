import { useEffect } from "react"
import { Dashboard } from "@/components/layout/dashboard"
import { useScheduleKeys } from "@/hooks/use-schedule-keys"
import { usePptxAutoRefresh } from "@/hooks/use-presentations"
import { TutorialOverlay } from "@/components/tutorial/tutorial-overlay"
import { ShortcutsOverlay } from "@/components/shortcuts-overlay"
import { PresentationEditor } from "@/components/presentation/presentation-editor"
import { Toaster } from "sonner"

export function App() {
  // Remote control (OSC / HTTP) disabled for now — re-add `useRemoteControl()`
  // (import from "@/hooks/use-remote-control") to restore it.
  useScheduleKeys()
  usePptxAutoRefresh()

  // Desktop app: suppress the browser's right-click menu (keep it on editable
  // text fields so copy/paste still works).
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return
      e.preventDefault()
    }
    window.addEventListener("contextmenu", onCtx)
    return () => window.removeEventListener("contextmenu", onCtx)
  }, [])

  return (
    <>
      <Dashboard />
      <PresentationEditor />
      <TutorialOverlay />
      <ShortcutsOverlay />
      <Toaster position="bottom-right" />
    </>
  )
}

export default App
