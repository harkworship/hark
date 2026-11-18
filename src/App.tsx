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
    </>
  )
}

export default App
