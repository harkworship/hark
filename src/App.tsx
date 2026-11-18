import { Toaster } from "sonner"
import { Dashboard } from "@/components/layout/dashboard"
import { KeyPrompts } from "@/components/key-prompts"
import { PresentationEditor } from "@/components/lazy"
import { ShortcutsOverlay } from "@/components/shortcuts-overlay"

export function App() {
  return (
    <>
      <Dashboard />
      <PresentationEditor />
      <ShortcutsOverlay />
      <KeyPrompts />
      <Toaster position="bottom-right" />
    </>
  )
}

export default App
