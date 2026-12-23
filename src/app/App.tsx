import { Dashboard } from "@/components/layout/dashboard"
import { KeyPrompts } from "@/components/key-prompts"
import { SlidesStudio } from "@/components/lazy"
import { BiblePicker } from "@/components/search/bible-picker"
import { Finder } from "@/components/search/finder"
import { LibraryWindow } from "@/components/search/library-window"
import { ShortcutsOverlay } from "@/components/shortcuts-overlay"

export function App() {
  return (
    <>
      <Dashboard />
      <SlidesStudio />
      <Finder />
      <BiblePicker />
      <LibraryWindow />
      <ShortcutsOverlay />
      <KeyPrompts />
    </>
  )
}

export default App
