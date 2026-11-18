import { Dashboard } from "@/components/layout/dashboard"
import { KeyPrompts } from "@/components/key-prompts"
import { PresentationEditor } from "@/components/lazy"
import { BiblePicker } from "@/components/search/bible-picker"
import { Finder } from "@/components/search/finder"
import { ShortcutsOverlay } from "@/components/shortcuts-overlay"

export function App() {
  return (
    <>
      <Dashboard />
      <PresentationEditor />
      <Finder />
      <BiblePicker />
      <ShortcutsOverlay />
      <KeyPrompts />
    </>
  )
}

export default App
